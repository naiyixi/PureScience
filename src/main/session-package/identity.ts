import { createPrivateKey, createPublicKey } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { createPackageSigner, keyIdFor, type PackageSigner } from './signing'

// The machine's own signing identity: the key that makes "exported by this install" mean something.
//
// Two decisions worth naming:
//
// 1. The key is generated on first use and never sent anywhere. There is no account, no registration, no
//    server that could deny it. A shared identity service would be one more party whose compromise forges
//    every record made through it.
// 2. It lives in a file with 0600 permissions rather than the OS keychain, because exporting must also work
//    in a headless/CI environment where no keychain exists. That is a real weakening, so the file says what
//    it is and the caller is told when a new identity was created rather than silently producing one.
//    On Windows the mode is not enforced at all — the key there is protected only by the user-profile ACL.

export const SESSION_SIGNING_IDENTITY_FILE = 'session-signing.json'

export type SessionSigningIdentity = {
  version: 1
  /** Public key fingerprint, recomputed on load — a mismatch means the file was edited. */
  keyId: string
  publicKey: string
  privateKeyPem: string
  signerName: string
  identifier?: string
  createdAt: string
}

export const identityPath = (dataRoot: string): string =>
  join(dataRoot, SESSION_SIGNING_IDENTITY_FILE)

const readIdentity = async (path: string): Promise<SessionSigningIdentity> => {
  const raw = await readFile(path, 'utf8')
  const parsed = JSON.parse(raw) as SessionSigningIdentity
  if (
    parsed?.version !== 1 ||
    typeof parsed.privateKeyPem !== 'string' ||
    typeof parsed.publicKey !== 'string' ||
    typeof parsed.signerName !== 'string'
  ) {
    throw new Error(`${SESSION_SIGNING_IDENTITY_FILE} is not a signing identity`)
  }
  // The fingerprint is derived, never trusted: an edited file that pairs a new key with the old id would
  // otherwise sign under a name it no longer owns.
  const derived = keyIdFor(parsed.publicKey)
  if (derived !== parsed.keyId) {
    throw new Error(
      `${SESSION_SIGNING_IDENTITY_FILE} claims key ${parsed.keyId} but holds ${derived}`
    )
  }
  // A private key that does not match its public key would sign records nobody can verify.
  const publicFromPrivate = createPublicKey(createPrivateKey(parsed.privateKeyPem))
    .export({ type: 'spki', format: 'der' })
    .toString('base64')
  if (publicFromPrivate !== parsed.publicKey) {
    throw new Error(
      `${SESSION_SIGNING_IDENTITY_FILE} holds a private key that does not match its public key`
    )
  }
  return parsed
}

/**
 * Load this install's signing identity, creating one on first use.
 *
 * `created` is returned rather than logged: a caller that silently invents an identity the first time a user
 * exports is doing something the user did not ask for and should be able to say so.
 */
export const loadOrCreateSigningIdentity = async (options: {
  dataRoot: string
  signerName: string
  identifier?: string
  now?: () => Date
}): Promise<{ identity: SessionSigningIdentity; created: boolean }> => {
  const path = identityPath(options.dataRoot)

  try {
    return { identity: await readIdentity(path), created: false }
  } catch (error) {
    // A file that exists but does not hold a usable identity is not "missing": regenerating it would quietly
    // orphan every record already signed with the old key. Only a genuinely absent file is created here.
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') throw error
  }

  const temp = `${path}.${process.pid}.tmp`
  const signer = createIdentityMaterial(options)

  const identity: SessionSigningIdentity = {
    version: 1,
    keyId: signer.keyId,
    publicKey: signer.publicKeyBase64,
    privateKeyPem: signer.privateKeyPem,
    signerName: options.signerName,
    ...(options.identifier === undefined ? {} : { identifier: options.identifier }),
    createdAt: (options.now?.() ?? new Date()).toISOString()
  }

  await mkdir(options.dataRoot, { recursive: true })
  // Written to a temp file then renamed, and created with 0600 from the start: a world-readable private key
  // that is chmodded afterwards has still been readable for that interval.
  await writeFile(temp, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, path)
  return { identity, created: true }
}

/** Turn a stored identity into the signer object the package writer takes. */
export const signerFor = (identity: SessionSigningIdentity): PackageSigner => ({
  keyId: identity.keyId,
  publicKeyBase64: identity.publicKey,
  privateKeyPem: identity.privateKeyPem,
  signerName: identity.signerName,
  ...(identity.identifier === undefined ? {} : { identifier: identity.identifier })
})

// The key format lives in signing.ts, in exactly one place.
const createIdentityMaterial = (options: {
  signerName: string
  identifier?: string
}): PackageSigner =>
  createPackageSigner({
    signerName: options.signerName,
    ...(options.identifier === undefined ? {} : { identifier: options.identifier })
  })
