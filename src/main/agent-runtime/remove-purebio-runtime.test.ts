import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { readInstalledPureBioRuntime, removePureBioRuntime } from './runtime-installer'

// Removing the downloaded runtime: the Settings card's "Remove" returns the app to the not-installed
// state — the whole `purebio` tree goes (marker and every version directory), nothing beside it does.
const roots: string[] = []

const makeRuntimeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'ps-purebio-remove-'))
  roots.push(root)
  return root
}

const seedDownloadedTree = async (root: string): Promise<void> => {
  const installDir = join(root, 'purebio')
  for (const version of ['3.1.0', '3.2.1']) {
    await mkdir(join(installDir, version), { recursive: true })
    await writeFile(join(installDir, version, 'purebio-agent.cjs'), '// entry\n', 'utf8')
  }
  await writeFile(
    join(installDir, 'installed.json'),
    JSON.stringify({
      schema: 1,
      version: '3.2.1',
      sha256: 'a'.repeat(64),
      bytes: 8,
      installedAt: 1
    }),
    'utf8'
  )
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('removePureBioRuntime', () => {
  it('removes the marker and every version directory, and the runtime reads as not installed', async () => {
    const root = await makeRuntimeRoot()
    await seedDownloadedTree(root)
    expect((await readInstalledPureBioRuntime(root)).status).not.toBe('not-installed')

    const result = await removePureBioRuntime(root)
    expect(result).toEqual({ ok: true, removed: true })

    await expect(stat(join(root, 'purebio'))).rejects.toThrow()
    expect((await readInstalledPureBioRuntime(root)).status).toBe('not-installed')
  })

  it('leaves sibling runtime directories alone', async () => {
    const root = await makeRuntimeRoot()
    await seedDownloadedTree(root)
    await mkdir(join(root, 'opencode'), { recursive: true })
    await writeFile(join(root, 'opencode', 'keep.txt'), 'keep', 'utf8')

    await removePureBioRuntime(root)

    expect((await stat(join(root, 'opencode', 'keep.txt'))).isFile()).toBe(true)
  })

  it('is a success with removed:false when nothing is installed, and stays not installed', async () => {
    const root = await makeRuntimeRoot()

    const result = await removePureBioRuntime(root)

    expect(result).toEqual({ ok: true, removed: false })
    expect((await readInstalledPureBioRuntime(root)).status).toBe('not-installed')
  })
})
