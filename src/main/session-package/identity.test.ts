import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { unzipSync, strToU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createSessionPackage, type SessionPackageInput } from './export'
import { loadOrCreateSigningIdentity, signerFor, SESSION_SIGNING_IDENTITY_FILE } from './identity'
import { verifySessionPackageFiles, SIGNATURE_FILE_NAME } from './signing'

const source = (): SessionPackageInput => ({
  session: { id: 's1', title: 'EGFR dossier', projectId: 'p1' },
  appVersion: '2.33.12',
  exportedAt: '2026-11-29T10:00:00.000Z',
  conversation: { messages: [{ id: 'm1', role: 'user', text: 'hi' }] },
  citations: [],
  reviewFindings: [],
  verificationRecords: []
})

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ps-identity-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('signing identity', () => {
  it('creates one on first use and keeps it afterwards', async () => {
    const first = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    const second = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })

    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.identity.keyId).toBe(first.identity.keyId)
    expect(second.identity.privateKeyPem).toBe(first.identity.privateKeyPem)
  })

  // Windows 没有 POSIX 权限位（stat 报的是 0o666 之类的掩码），这条只能在 POSIX 上判。
  it.skipIf(process.platform === 'win32')(
    'writes the private key readable only by its owner',
    async () => {
      await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })

      const mode = (await stat(join(root, SESSION_SIGNING_IDENTITY_FILE))).mode & 0o777

      // 600, not 644: a signing key that any local account can read is not an identity.
      expect(mode).toBe(0o600)
    }
  )

  it('refuses an identity file that was edited to claim another fingerprint', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    await writeFile(
      join(root, SESSION_SIGNING_IDENTITY_FILE),
      JSON.stringify({ ...identity, keyId: 'f'.repeat(32) }),
      { mode: 0o600 }
    )

    await expect(
      loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    ).rejects.toThrow(/claims key/)
  })

  it('refuses a private key that does not match its public key instead of regenerating', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    const other = await loadOrCreateSigningIdentity({
      dataRoot: join(root, 'other'),
      signerName: 'Other'
    })
    await writeFile(
      join(root, SESSION_SIGNING_IDENTITY_FILE),
      // publicKey 与 keyId 保持原样，只把私钥换成另一把：这才会被查出来。
      JSON.stringify({ ...identity, privateKeyPem: other.identity.privateKeyPem }),
      { mode: 0o600 }
    )

    await expect(
      loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    ).rejects.toThrow(/does not match/)
  })
})

describe('export signs when it is given an identity', () => {
  it('carries a signature a reader can check with only the bytes', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })

    const archive = createSessionPackage(
      { ...source(), signer: signerFor(identity) },
      'essential'
    ).archive

    const files = new Map(Object.entries(unzipSync(archive)) as [string, Uint8Array][])
    expect(files.has(SIGNATURE_FILE_NAME)).toBe(true)
    expect(verifySessionPackageFiles(files)).toMatchObject({
      status: 'valid',
      signer: { name: 'Able' }
    })
  })

  it('leaves the package unsigned when no identity is given', async () => {
    const archive = createSessionPackage(source(), 'essential').archive
    const files = new Map(Object.entries(unzipSync(archive)) as [string, Uint8Array][])

    expect(files.has(SIGNATURE_FILE_NAME)).toBe(false)
    expect(verifySessionPackageFiles(files)).toEqual({ status: 'unsigned' })
  })

  it('stays byte-identical across two exports of one session', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })

    const one = createSessionPackage(
      { ...source(), signer: signerFor(identity) },
      'essential'
    ).archive
    const two = createSessionPackage(
      { ...source(), signer: signerFor(identity) },
      'essential'
    ).archive

    // The signature's timestamp comes from exportedAt, not the clock: otherwise "the file I sent you" could
    // never be checked against "the file you got" by digest.
    expect(Buffer.from(two).equals(Buffer.from(one))).toBe(true)
  })

  it('produces a different signature for a different session', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    const signer = signerFor(identity)

    const a = createSessionPackage({ ...source(), signer }, 'essential').archive
    const b = createSessionPackage(
      { ...source(), session: { ...source().session, title: 'other' }, signer },
      'essential'
    ).archive

    const sigA = JSON.parse(
      Buffer.from(unzipSync(a)[SIGNATURE_FILE_NAME]).toString('utf8')
    ).signature
    const sigB = JSON.parse(
      Buffer.from(unzipSync(b)[SIGNATURE_FILE_NAME]).toString('utf8')
    ).signature
    expect(sigA).not.toBe(sigB)
  })

  it('does not let an edited signature file pass as signed by the same identity', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    const archive = createSessionPackage(
      { ...source(), signer: signerFor(identity) },
      'essential'
    ).archive
    const files = unzipSync(archive)
    const signature = JSON.parse(Buffer.from(files[SIGNATURE_FILE_NAME]).toString('utf8'))
    files[SIGNATURE_FILE_NAME] = strToU8(
      JSON.stringify({ ...signature, signer: { name: 'Mallory' } })
    )

    const verdict = verifySessionPackageFiles(
      new Map(Object.entries(files) as [string, Uint8Array][])
    )

    expect(verdict).toMatchObject({ status: 'invalid', reason: 'payload-changed' })
  })

  it('keeps the identity file out of the package', async () => {
    const { identity } = await loadOrCreateSigningIdentity({ dataRoot: root, signerName: 'Able' })
    const archive = createSessionPackage(
      { ...source(), signer: signerFor(identity) },
      'essential'
    ).archive
    const files = unzipSync(archive)

    // The private key must never travel with the record it signed.
    expect(Object.keys(files).some((name) => name.includes('session-signing'))).toBe(false)
    expect(Buffer.from(archive).toString('latin1')).not.toContain(
      identity.privateKeyPem.slice(30, 90)
    )
    expect(await readFile(join(root, SESSION_SIGNING_IDENTITY_FILE), 'utf8')).toContain(
      identity.keyId
    )
  })
})
