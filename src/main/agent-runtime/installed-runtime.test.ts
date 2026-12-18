import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { resolvePureBioRuntime } from './installed-runtime'
import { pureBioRuntimeSha256Hex, PUREBIO_RUNTIME_BUNDLE_ENTRY } from './runtime-bundle'

const FIXTURE_ENTRY = [
  "'use strict'",
  "exports.PUREBIO_AGENT_NAME = 'PureBio-agent'",
  "exports.DEFAULT_PUREBIO_SYSTEM_PROMPT = 'fixture prompt'",
  "exports.createPureBioAgent = () => ({ name: 'PureBio-agent', run: () => undefined })",
  ''
].join('\n')

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'ps-purebio-resolve-'))
  roots.push(root)
  return root
}

const installFixture = async (runtimeRoot: string): Promise<string> => {
  const bytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
  const dir = join(runtimeRoot, 'purebio', '1.2.3')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, PUREBIO_RUNTIME_BUNDLE_ENTRY), bytes)
  const manifest = {
    schema: 1,
    name: 'purebio-agent',
    version: '1.2.3',
    entry: PUREBIO_RUNTIME_BUNDLE_ENTRY,
    sha256: pureBioRuntimeSha256Hex(bytes),
    bytes: bytes.length,
    exports: ['createPureBioAgent', 'PUREBIO_AGENT_NAME', 'DEFAULT_PUREBIO_SYSTEM_PROMPT']
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(
    join(runtimeRoot, 'purebio', 'installed.json'),
    JSON.stringify({
      schema: 1,
      version: '1.2.3',
      sha256: manifest.sha256,
      bytes: manifest.bytes,
      installedAt: 1,
      source: 'http://127.0.0.1:9'
    })
  )
  return dir
}

describe('resolvePureBioRuntime', () => {
  it('uses the bundled copy when nothing is installed', async () => {
    const runtimeRoot = await makeRoot()
    const resolved = await resolvePureBioRuntime(runtimeRoot)
    expect('runtime' in resolved && resolved.runtime.source).toBe('bundled')
    if (!('runtime' in resolved)) return
    expect(resolved.downloadedProblem).toBeUndefined()
  })

  it('fails with not-installed when the bundled fallback is turned off', async () => {
    const runtimeRoot = await makeRoot()
    await expect(
      resolvePureBioRuntime(runtimeRoot, { fallbackToBundled: false })
    ).resolves.toMatchObject({ ok: false, reason: 'not-installed' })
  })

  it('prefers a verified downloaded bundle and reports its version', async () => {
    const runtimeRoot = await makeRoot()
    await installFixture(runtimeRoot)
    const resolved = await resolvePureBioRuntime(runtimeRoot)
    if (!('runtime' in resolved)) throw new Error('expected a resolved runtime')
    expect(resolved.runtime.source).toBe('downloaded')
    expect(resolved.runtime.version).toBe('1.2.3')
    expect(resolved.runtime.createPureBioAgent({} as never).name).toBe('PureBio-agent')
  })

  it('falls back to bundled with a named problem when the installed bundle was tampered with', async () => {
    const runtimeRoot = await makeRoot()
    const dir = await installFixture(runtimeRoot)
    await writeFile(
      join(dir, PUREBIO_RUNTIME_BUNDLE_ENTRY),
      Buffer.from(FIXTURE_ENTRY.replace('PureBio-agent', 'PureBio-agenX'), 'utf8')
    )
    const resolved = await resolvePureBioRuntime(runtimeRoot)
    if (!('runtime' in resolved)) throw new Error('expected a resolved runtime')
    expect(resolved.runtime.source).toBe('bundled')
    expect(resolved.downloadedProblem?.reason).toBe('entry-sha256-mismatch')
  })
})
