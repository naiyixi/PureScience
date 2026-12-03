import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

import { z } from 'zod'

import type { CaseBundleManifest } from '../../shared/case-bundle'
import { canonicalJson, keyIdFor } from '../session-package/signing'

// Signing for case bundles.
//
// The checksum reconciliation next door answers "do these bytes match the manifest". That catches a corrupt copy
// and a truncated one, and it catches nothing at all when the manifest is rewritten to match: a bundle is one
// directory a stranger hands you, so the checksums and the file list that vouches for them arrive together.
// This module answers the different question — "was this manifest written by the person it names, and has any
// part of it changed since" — and it is the same Ed25519 scheme session packages use, under its own domain so a
// signature over one kind of document can never be replayed as a signature over the other.
//
// What a valid signature does NOT claim: that the case reproduces, or that its numbers are right. Those are the
// ladder's claims, and they are made on evidence of a different kind.

export const CASE_BUNDLE_SIGNATURE_NAME = 'signature.json'
const FORMAT_VERSION = 1
const SIGNING_DOMAIN = 'purescience/case-bundle/v1'

export const caseBundleSignatureSchema = z.object({
  formatVersion: z.literal(FORMAT_VERSION),
  algorithm: z.literal('ed25519'),
  keyId: z.string().min(1).max(128),
  publicKey: z.string().min(1).max(2_048),
  signature: z.string().min(1).max(2_048),
  signedAt: z.string().min(1).max(64),
  signer: z.object({
    name: z.string().min(1).max(200),
    // Free-form, never inferred: an installation cannot know who is sitting in front of it.
    identifier: z.string().max(200).optional()
  })
})

export type CaseBundleSignature = z.infer<typeof caseBundleSignatureSchema>

export type CaseBundleSigner = {
  keyId: string
  publicKeyBase64: string
  privateKeyPem: string
  signerName: string
  identifier?: string
}

// The signature covers the ENTIRE manifest. A version that signed a chosen subset would let everything outside
// that subset — the case name, the domain, the file list itself — be rewritten after signing and still verify.
export const caseBundleSignaturePayload = (
  manifest: CaseBundleManifest,
  signature: Pick<CaseBundleSignature, 'keyId' | 'signedAt' | 'signer'>
): Buffer =>
  Buffer.from(
    canonicalJson({
      domain: SIGNING_DOMAIN,
      manifest,
      signedAt: signature.signedAt,
      signer: {
        name: signature.signer.name,
        identifier: signature.signer.identifier ?? null
      },
      keyId: signature.keyId
    }),
    'utf8'
  )

export const createCaseBundleSigner = (options: {
  signerName: string
  identifier?: string
  privateKeyPem: string
}): CaseBundleSigner => {
  const key = createPrivateKey(options.privateKeyPem)
  const publicKeyBase64 = createPublicKey(key)
    .export({ type: 'spki', format: 'der' })
    .toString('base64')
  return {
    keyId: keyIdFor(publicKeyBase64),
    publicKeyBase64,
    privateKeyPem: options.privateKeyPem,
    signerName: options.signerName,
    ...(options.identifier === undefined ? {} : { identifier: options.identifier })
  }
}

export const signCaseBundleManifest = (
  manifest: CaseBundleManifest,
  signer: CaseBundleSigner,
  options: { signedAt?: Date } = {}
): CaseBundleSignature => {
  const draft: CaseBundleSignature = {
    formatVersion: FORMAT_VERSION,
    algorithm: 'ed25519',
    keyId: signer.keyId,
    publicKey: signer.publicKeyBase64,
    signature: '',
    signedAt: (options.signedAt ?? new Date()).toISOString(),
    signer: {
      name: signer.signerName,
      ...(signer.identifier === undefined ? {} : { identifier: signer.identifier })
    }
  }
  const signature = sign(
    null,
    caseBundleSignaturePayload(manifest, draft),
    createPrivateKey(signer.privateKeyPem)
  ).toString('base64')
  return { ...draft, signature }
}

export type CaseBundleSignatureCheck =
  | { ok: true; signature: CaseBundleSignature }
  | { ok: false; problem: 'malformed' | 'mismatch'; detail: string }

// Verification never trusts anything the signature file says about itself except where it is needed to check
// the signature: the key travels with the document (self-signed), so `keyId` is re-derived from the key rather
// than believed, and a signature file whose keyId disagrees with its own key is refused as malformed.
export const verifyCaseBundleSignature = (
  manifest: CaseBundleManifest,
  raw: unknown
): CaseBundleSignatureCheck => {
  const parsed = caseBundleSignatureSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      problem: 'malformed',
      detail: parsed.error.issues
        .map((issue) => issue.message)
        .slice(0, 3)
        .join('; ')
    }
  }
  const signature = parsed.data

  const derivedKeyId = keyIdFor(signature.publicKey)
  if (derivedKeyId !== signature.keyId) {
    return {
      ok: false,
      problem: 'malformed',
      detail: `keyId ${signature.keyId} does not belong to the key it carries`
    }
  }

  let ok = false
  try {
    ok = verify(
      null,
      caseBundleSignaturePayload(manifest, signature),
      createPublicKey({
        key: Buffer.from(signature.publicKey, 'base64'),
        format: 'der',
        type: 'spki'
      }),
      Buffer.from(signature.signature, 'base64')
    )
  } catch (cause) {
    return {
      ok: false,
      problem: 'malformed',
      detail: cause instanceof Error ? cause.message : String(cause)
    }
  }

  if (!ok) {
    return {
      ok: false,
      problem: 'mismatch',
      detail: `the manifest is not the document key ${signature.keyId} signed`
    }
  }
  return { ok: true, signature }
}
