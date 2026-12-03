import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { loadOrCreateSigningIdentity } from '../session-package/identity'
import { createCaseBundleSigner } from './bundle-signing'
import { exportCaseBundle } from './export-bundle'
import { importCaseBundle } from './import-bundle'

// The composition `ipc.ts` wires for the export button: this install's own identity signs the bundle, and the
// importer on the other side verifies it. Kept as one test because the failure this guards against is not in
// either half — it is the two halves being wired together wrongly, which makes every bundle this app writes
// refuse to import on any machine, including the one that wrote it.
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'case-identity-test-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('a bundle exported by this install', () => {
  it('verifies back with the same identity, so an export is importable where it was made', async () => {
    const { identity } = await loadOrCreateSigningIdentity({
      dataRoot: join(root, 'identity'),
      signerName: 'able'
    })
    const signer = createCaseBundleSigner({
      signerName: identity.signerName,
      ...(identity.identifier === undefined ? {} : { identifier: identity.identifier }),
      privateKeyPem: identity.privateKeyPem
    })

    const source = join(root, 'report.md')
    await writeFile(source, '# export me\n', 'utf8')

    const exported = await exportCaseBundle({
      caseName: 'own install',
      domain: 'structure',
      destinationDir: join(root, 'out'),
      files: [{ name: 'report.md', sourcePath: source }],
      signer
    })
    expect(exported.ok).toBe(true)
    if (!exported.ok) return

    const imported = await importCaseBundle(exported.bundleDir)
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.bundle.verification).toMatchObject({
      status: 'verified',
      signer: { name: 'able' },
      keyId: identity.keyId
    })
  })

  it('reuses the stored key rather than minting a second one on the next export', async () => {
    const dataRoot = join(root, 'identity')
    const first = await loadOrCreateSigningIdentity({ dataRoot, signerName: 'able' })
    const second = await loadOrCreateSigningIdentity({ dataRoot, signerName: 'able' })
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.identity.keyId).toBe(first.identity.keyId)
  })
})
