import { describe, expect, it } from 'vitest'
import type { SessionPackageManifest } from '../../shared/session-package'
import { strFromU8, strToU8 } from 'fflate'
import {
  SIGNATURE_FILE_NAME,
  canonicalJson,
  createPackageSigner,
  keyIdFor,
  signSessionManifest,
  signSessionPackageFiles,
  verifySessionManifestSignature,
  verifySessionPackageFiles
} from './signing'
import { SESSION_PACKAGE_MANIFEST_PATH } from '../../shared/session-package'

const manifest = (): SessionPackageManifest =>
  ({
    formatVersion: 3,
    mode: 'full',
    exportedAt: '2026-11-29T10:00:00.000Z',
    app: { version: '2.33.12' },
    session: { id: 's1', title: 'EGFR dossier', projectId: 'p1' },
    counts: { files: 2, entries: 2, bytes: 120, omitted: 0 },
    entries: [
      { path: 'transcript.jsonl', sha256: 'a'.repeat(64), bytes: 100 },
      { path: 'figures/t790m.png', sha256: 'b'.repeat(64), bytes: 20 }
    ],
    assertion: { kind: 'record-integrity' }
  }) as unknown as SessionPackageManifest

const signer = (): ReturnType<typeof createPackageSigner> =>
  createPackageSigner({ signerName: 'Able', identifier: 'able@lab.example' })

describe('session package signing', () => {
  it('signs a manifest and verifies it', () => {
    const signature = signSessionManifest(manifest(), signer(), {
      signedAt: new Date('2026-11-29T10:05:00Z')
    })

    const verdict = verifySessionManifestSignature(manifest(), signature)

    expect(verdict.valid).toBe(true)
    if (verdict.valid) {
      expect(verdict.signer).toEqual({ name: 'Able', identifier: 'able@lab.example' })
      expect(verdict.signedAt).toBe('2026-11-29T10:05:00.000Z')
    }
  })

  it('fails when one entry hash is changed by a single character', () => {
    const signature = signSessionManifest(manifest(), signer())
    const tampered = manifest()
    tampered.entries[0].sha256 = `${'a'.repeat(63)}c`

    const verdict = verifySessionManifestSignature(tampered, signature)

    expect(verdict.valid).toBe(false)
    if (!verdict.valid) expect(verdict.reason).toBe('payload-changed')
  })

  it('fails when an entry is dropped from the record', () => {
    const signature = signSessionManifest(manifest(), signer())
    const tampered = manifest()
    tampered.entries = [tampered.entries[0]]

    expect(verifySessionManifestSignature(tampered, signature).valid).toBe(false)
  })

  it('fails when entries are re-ordered but nothing else changes', () => {
    const signature = signSessionManifest(manifest(), signer())
    const tampered = manifest()
    tampered.entries = [tampered.entries[1], tampered.entries[0]]

    expect(verifySessionManifestSignature(tampered, signature).valid).toBe(false)
  })

  it('fails when the session title is changed — anything a reader is asked to believe is signed', () => {
    // 这条是回归用例：早期版本只签 {formatVersion, exportedAt, app, entries}，于是两个不同会话可以
    // 带着同一个签名（标题、计数、读数都在签名之外），签完还能被改名、改统计而依然"有效"。
    const signature = signSessionManifest(manifest(), signer())
    const retitled = manifest()
    retitled.session = { ...retitled.session, title: 'a different study' }

    expect(verifySessionManifestSignature(retitled, signature).valid).toBe(false)
  })

  it('fails when the counts or readings are edited after signing', () => {
    const signature = signSessionManifest(manifest(), signer())
    const recounted = manifest()
    recounted.counts = { ...recounted.counts, files: 99 }

    expect(verifySessionManifestSignature(recounted, signature).valid).toBe(false)
  })

  it('fails when the claimed author is changed', () => {
    const signature = signSessionManifest(manifest(), signer())
    const forged = { ...signature, signer: { name: 'Someone else' } }

    expect(verifySessionManifestSignature(manifest(), forged).valid).toBe(false)
  })

  it('refuses a key id that does not belong to the key in the package', () => {
    const signature = signSessionManifest(manifest(), signer())
    const swapped = { ...signature, keyId: keyIdFor('bm90LWEta2V5') }

    const verdict = verifySessionManifestSignature(manifest(), swapped)

    expect(verdict.valid).toBe(false)
    if (!verdict.valid) expect(verdict.reason).toBe('key-mismatch')
  })

  it('does not accept signature bytes lifted from another key over the same manifest', () => {
    const signed = signSessionManifest(manifest(), signer())
    const other = signSessionManifest(
      manifest(),
      createPackageSigner({ signerName: signed.signer.name })
    )

    expect(signed.publicKey).not.toBe(other.publicKey)

    const verdict = verifySessionManifestSignature(manifest(), {
      ...signed,
      signature: other.signature
    })

    expect(verdict.valid).toBe(false)
    if (!verdict.valid) expect(verdict.reason).toBe('payload-changed')
  })

  it('reports malformed signatures by name instead of throwing', () => {
    const verdict = verifySessionManifestSignature(manifest(), { algorithm: 'rsa' })

    expect(verdict).toMatchObject({ valid: false, reason: 'malformed' })
  })

  it('produces canonical JSON independent of key order', () => {
    expect(canonicalJson({ b: 1, a: [3, { d: 4, c: 5 }] })).toBe('{"a":[3,{"c":5,"d":4}],"b":1}')
  })

  it('derives a stable key id from the public key', () => {
    const one = signer()
    expect(keyIdFor(one.publicKeyBase64)).toBe(one.keyId)
    expect(one.keyId).toHaveLength(32)
  })
})

describe('package-level signing', () => {
  const files = (): Map<string, Uint8Array> => {
    const map = new Map<string, Uint8Array>()
    map.set(SESSION_PACKAGE_MANIFEST_PATH, strToU8(JSON.stringify(manifest(), null, 2)))
    map.set('transcript.jsonl', strToU8('{"role":"user"}\n'))
    return map
  }

  it('writes a signature file that a reader with only the bytes can check', () => {
    const signed = signSessionPackageFiles(files(), signer())

    expect(signed.files.has(SIGNATURE_FILE_NAME)).toBe(true)
    expect(verifySessionPackageFiles(signed.files)).toMatchObject({
      status: 'valid',
      signer: { name: 'Able', identifier: 'able@lab.example' }
    })
  })

  it('calls an unsigned package unsigned rather than invalid', () => {
    expect(verifySessionPackageFiles(files())).toEqual({ status: 'unsigned' })
  })

  it('fails when the manifest bytes are edited inside the package', () => {
    const signed = signSessionPackageFiles(files(), signer())
    const tampered = new Map(signed.files)
    const edited = JSON.parse(strFromU8(signed.files.get(SESSION_PACKAGE_MANIFEST_PATH)!))
    edited.entries[0].sha256 = 'f'.repeat(64)
    tampered.set(SESSION_PACKAGE_MANIFEST_PATH, strToU8(JSON.stringify(edited, null, 2)))

    const verdict = verifySessionPackageFiles(tampered)

    expect(verdict.status).toBe('invalid')
    if (verdict.status === 'invalid') expect(verdict.reason).toBe('payload-changed')
  })

  it('still verifies when the manifest is merely reformatted', () => {
    const signed = signSessionPackageFiles(files(), signer())
    const reformatted = new Map(signed.files)
    reformatted.set(SESSION_PACKAGE_MANIFEST_PATH, strToU8(JSON.stringify(manifest())))

    expect(verifySessionPackageFiles(reformatted).status).toBe('valid')
  })

  it('refuses to sign a package with no manifest', () => {
    const empty = new Map<string, Uint8Array>()

    expect(() => signSessionPackageFiles(empty, signer())).toThrow(/nothing to sign/)
  })
})
