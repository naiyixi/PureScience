import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify
} from 'node:crypto'

import { strToU8, strFromU8 } from 'fflate'
import { z } from 'zod'

import {
  SESSION_PACKAGE_MANIFEST_PATH,
  type SessionPackageManifest
} from '../../shared/session-package'

// Signing for session packages.
//
// The integrity check next door answers "do these bytes match the record". This answers a different and
// strictly stronger question: "was this record written by the person named in it, and has any part of it been
// altered since". A package can be perfectly intact and still be a forgery of someone else's work.
//
// What a valid signature does NOT claim: that the results are correct, or that they would reproduce. It claims
// authorship and non-alteration of the manifest — nothing more, and the vocabulary used here says so.

export const SIGNATURE_FILE_NAME = 'signature.json'
const FORMAT_VERSION = 1
// Domain separation: a signature over a session manifest must not be replayable as a signature over anything
// else this app signs (the marketplace root, for one).
const SIGNING_DOMAIN = 'purescience/session-package/v1'

export const signatureSchema = z.object({
  formatVersion: z.literal(FORMAT_VERSION),
  algorithm: z.literal('ed25519'),
  // Fingerprint of the public key, so a package can be recognised as "signed by the same author" without
  // carrying the whole key around.
  keyId: z.string().min(1).max(128),
  publicKey: z.string().min(1).max(2_048),
  signature: z.string().min(1).max(2_048),
  signedAt: z.string().min(1).max(64),
  signer: z.object({
    name: z.string().min(1).max(200),
    // Free-form, but never inferred: an installation cannot know who is sitting in front of it.
    identifier: z.string().max(200).optional()
  })
})

export type SessionPackageSignature = z.infer<typeof signatureSchema>

export type PackageSigner = {
  keyId: string
  publicKeyBase64: string
  privateKeyPem: string
  signerName: string
  identifier?: string
}

// Canonical JSON: sorted keys, no insignificant whitespace. Signer and verifier must agree byte for byte, and
// `JSON.stringify` does not promise key order.
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export const keyIdFor = (publicKeyBase64: string): string =>
  createHash('sha256').update(Buffer.from(publicKeyBase64, 'base64')).digest('hex').slice(0, 32)

// What the signature covers. Per-file hashes are included so that re-ordering or dropping an entry is a
// signature failure rather than something the reader has to notice.
export const signaturePayload = (
  manifest: Pick<SessionPackageManifest, 'formatVersion' | 'exportedAt' | 'app' | 'entries'>,
  signature: Pick<SessionPackageSignature, 'keyId' | 'signedAt' | 'signer'>
): Buffer => {
  const body = canonicalJson({
    domain: SIGNING_DOMAIN,
    formatVersion: manifest.formatVersion,
    exportedAt: manifest.exportedAt,
    app: { version: manifest.app?.version ?? '' },
    entries: (manifest.entries ?? []).map((entry) => ({
      path: entry.path,
      sha256: entry.sha256,
      bytes: entry.bytes,
      omitted: entry.omitted === true
    })),
    signedAt: signature.signedAt,
    signer: { name: signature.signer.name, identifier: signature.signer.identifier ?? null },
    keyId: signature.keyId
  })
  return Buffer.from(body, 'utf8')
}

export const createPackageSigner = (options: {
  signerName: string
  identifier?: string
  // Supplied in tests, and for an install that keeps its key in the OS keystore.
  privateKeyPem?: string
}): PackageSigner => {
  const privateKeyPem =
    options.privateKeyPem ??
    generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const key = createPrivateKey(privateKeyPem)
  const publicKeyBase64 = createPublicKey(key)
    .export({ type: 'spki', format: 'der' })
    .toString('base64')
  return {
    keyId: keyIdFor(publicKeyBase64),
    publicKeyBase64,
    privateKeyPem,
    signerName: options.signerName,
    ...(options.identifier === undefined ? {} : { identifier: options.identifier })
  }
}

export const signSessionManifest = (
  manifest: Pick<SessionPackageManifest, 'formatVersion' | 'exportedAt' | 'app' | 'entries'>,
  signer: PackageSigner,
  options: { signedAt?: Date } = {}
): SessionPackageSignature => {
  const draft = {
    keyId: signer.keyId,
    signedAt: (options.signedAt ?? new Date()).toISOString(),
    signer: {
      name: signer.signerName,
      ...(signer.identifier === undefined ? {} : { identifier: signer.identifier })
    }
  }

  const signature = sign(
    null,
    signaturePayload(manifest, draft),
    createPrivateKey(signer.privateKeyPem)
  ).toString('base64')

  return {
    formatVersion: FORMAT_VERSION,
    algorithm: 'ed25519',
    keyId: signer.keyId,
    publicKey: signer.publicKeyBase64,
    signature,
    signedAt: draft.signedAt,
    signer: draft.signer
  }
}

export type SignatureVerdict =
  | { valid: true; signer: SessionPackageSignature['signer']; signedAt: string; keyId: string }
  | {
      valid: false
      // Named, because "invalid signature" tells a reader nothing about whether to distrust the package or the
      // parser.
      reason: 'malformed' | 'key-mismatch' | 'payload-changed' | 'unsupported'
      detail: string
    }

export const verifySessionManifestSignature = (
  manifest: Pick<SessionPackageManifest, 'formatVersion' | 'exportedAt' | 'app' | 'entries'>,
  raw: unknown
): SignatureVerdict => {
  const parsed = signatureSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      valid: false,
      reason: 'malformed',
      detail: parsed.error.issues[0]?.message ?? 'not a signature'
    }
  }
  const signature = parsed.data

  // The key id is recomputed from the key in the package. Without this, a package could swap in a different
  // key and signature pair and keep claiming the first author's id.
  const derivedKeyId = keyIdFor(signature.publicKey)
  if (derivedKeyId !== signature.keyId) {
    return {
      valid: false,
      reason: 'key-mismatch',
      detail: `keyId ${signature.keyId} does not match the public key in the package (${derivedKeyId})`
    }
  }

  let ok = false
  try {
    ok = verify(
      null,
      signaturePayload(manifest, signature),
      createPublicKey({
        key: Buffer.from(signature.publicKey, 'base64'),
        format: 'der',
        type: 'spki'
      }),
      Buffer.from(signature.signature, 'base64')
    )
  } catch (error) {
    return {
      valid: false,
      reason: 'unsupported',
      detail: error instanceof Error ? error.message : 'signature could not be checked'
    }
  }

  return ok
    ? {
        valid: true,
        signer: signature.signer,
        signedAt: signature.signedAt,
        keyId: signature.keyId
      }
    : {
        valid: false,
        reason: 'payload-changed',
        detail: 'the manifest no longer matches what was signed'
      }
}

// Package-level: the signature travels as one more file in the archive, so a reader that only has the bytes can
// answer "who wrote this" without trusting anything the sender says outside the file.
//
// The signature covers the manifest's *semantic* content (canonical JSON), not its indentation: a tool that
// reformats the manifest while keeping every field identical has not altered the record. A changed hash, a
// dropped file, or a re-ordered entry list all invalidate it.
export const signSessionPackageFiles = (
  files: ReadonlyMap<string, Uint8Array>,
  signer: PackageSigner,
  options: { signedAt?: Date } = {}
): { files: Map<string, Uint8Array>; signature: SessionPackageSignature } => {
  const manifest = readManifest(files)
  const signature = signSessionManifest(manifest, signer, options)
  const next = new Map(files)
  next.set(SIGNATURE_FILE_NAME, strToU8(`${JSON.stringify(signature, null, 2)}\n`))
  return { files: next, signature }
}

export type PackageSignatureVerdict =
  | { status: 'unsigned' }
  | { status: 'valid'; signer: SessionPackageSignature['signer']; signedAt: string; keyId: string }
  | { status: 'invalid'; reason: string; detail: string }

export const verifySessionPackageFiles = (
  files: ReadonlyMap<string, Uint8Array>
): PackageSignatureVerdict => {
  const raw = files.get(SIGNATURE_FILE_NAME)
  if (!raw) return { status: 'unsigned' }

  const manifest = readManifest(files)

  let parsed: unknown
  try {
    parsed = JSON.parse(strFromU8(raw))
  } catch (error) {
    return {
      status: 'invalid',
      reason: 'malformed',
      detail: error instanceof Error ? error.message : 'signature.json is not JSON'
    }
  }

  const verdict = verifySessionManifestSignature(manifest, parsed)
  return verdict.valid
    ? { status: 'valid', signer: verdict.signer, signedAt: verdict.signedAt, keyId: verdict.keyId }
    : { status: 'invalid', reason: verdict.reason, detail: verdict.detail }
}

const readManifest = (files: ReadonlyMap<string, Uint8Array>): SessionPackageManifest => {
  const bytes = files.get(SESSION_PACKAGE_MANIFEST_PATH)
  if (!bytes) {
    throw new Error(`package has no ${SESSION_PACKAGE_MANIFEST_PATH}; there is nothing to sign`)
  }
  return JSON.parse(strFromU8(bytes)) as SessionPackageManifest
}
