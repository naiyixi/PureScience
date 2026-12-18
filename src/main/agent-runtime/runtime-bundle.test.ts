import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  loadPureBioRuntimeBundle,
  parsePureBioRuntimeBundleManifest,
  pureBioRuntimeSha256Hex,
  verifyPureBioRuntimeBundle,
  PUREBIO_RUNTIME_BUNDLE_ENTRY,
  PUREBIO_RUNTIME_BUNDLE_MANIFEST,
  PUREBIO_RUNTIME_BUNDLE_NAME,
  PUREBIO_RUNTIME_BUNDLE_SCHEMA
} from './runtime-bundle'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const FIXTURE_ENTRY = [
  "'use strict'",
  "exports.PUREBIO_AGENT_NAME = 'PureBio-agent'",
  "exports.DEFAULT_PUREBIO_SYSTEM_PROMPT = 'fixture prompt'",
  "exports.createPureBioAgent = (options) => ({ name: 'PureBio-agent', run: () => options })",
  ''
].join('\n')

const manifestFor = (
  entry: Buffer,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  schema: PUREBIO_RUNTIME_BUNDLE_SCHEMA,
  name: PUREBIO_RUNTIME_BUNDLE_NAME,
  version: '9.9.9',
  entry: PUREBIO_RUNTIME_BUNDLE_ENTRY,
  sha256: pureBioRuntimeSha256Hex(entry),
  bytes: entry.length,
  exports: ['createPureBioAgent', 'PUREBIO_AGENT_NAME', 'DEFAULT_PUREBIO_SYSTEM_PROMPT'],
  modules: 3,
  ...overrides
})

const writeBundle = async (
  entry = Buffer.from(FIXTURE_ENTRY, 'utf8'),
  manifestOverrides: Record<string, unknown> = {}
): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'ps-purebio-bundle-'))
  roots.push(directory)
  await writeFile(join(directory, PUREBIO_RUNTIME_BUNDLE_ENTRY), entry)
  await writeFile(
    join(directory, PUREBIO_RUNTIME_BUNDLE_MANIFEST),
    JSON.stringify(manifestFor(entry, manifestOverrides))
  )
  return directory
}

describe('PureBio runtime bundle manifest', () => {
  it('rejects manifests that would point the loader at something else', () => {
    const entry = Buffer.from(FIXTURE_ENTRY, 'utf8')
    expect(parsePureBioRuntimeBundleManifest(manifestFor(entry, { schema: 2 }))).toMatchObject({
      ok: false,
      reason: 'manifest-schema'
    })
    expect(parsePureBioRuntimeBundleManifest(manifestFor(entry, { name: 'other' }))).toMatchObject({
      ok: false,
      reason: 'manifest-name'
    })
    expect(
      parsePureBioRuntimeBundleManifest(manifestFor(entry, { version: '../evil' }))
    ).toMatchObject({ ok: false, reason: 'manifest-version' })
    expect(parsePureBioRuntimeBundleManifest(manifestFor(entry, { version: 'a/b' }))).toMatchObject(
      {
        ok: false,
        reason: 'manifest-version'
      }
    )
    expect(
      parsePureBioRuntimeBundleManifest(manifestFor(entry, { entry: '../evil.cjs' }))
    ).toMatchObject({ ok: false, reason: 'manifest-entry' })
    expect(parsePureBioRuntimeBundleManifest(manifestFor(entry, { sha256: 'abc' }))).toMatchObject({
      ok: false,
      reason: 'manifest-sha256-field'
    })
    expect(parsePureBioRuntimeBundleManifest(manifestFor(entry, { bytes: 0 }))).toMatchObject({
      ok: false,
      reason: 'manifest-bytes-field'
    })
    expect(
      parsePureBioRuntimeBundleManifest(manifestFor(entry, { exports: ['createPureBioAgent'] }))
    ).toMatchObject({ ok: false, reason: 'manifest-invalid' })
    expect(parsePureBioRuntimeBundleManifest('nope')).toMatchObject({
      ok: false,
      reason: 'manifest-invalid'
    })
  })
})

describe('verifyPureBioRuntimeBundle', () => {
  it('accepts a bundle whose bytes match its manifest', async () => {
    const directory = await writeBundle()
    const verified = await verifyPureBioRuntimeBundle(directory)
    expect(verified).toMatchObject({
      ok: true,
      manifest: { name: 'purebio-agent', version: '9.9.9' }
    })
  })

  it('refuses same-length tampering by sha256', async () => {
    const directory = await writeBundle()
    const tampered = Buffer.from(FIXTURE_ENTRY.replace('PureBio-agent', 'PureBio-agenX'), 'utf8')
    expect(tampered.length).toBe(Buffer.byteLength(FIXTURE_ENTRY))
    await writeFile(join(directory, PUREBIO_RUNTIME_BUNDLE_ENTRY), tampered)
    await expect(verifyPureBioRuntimeBundle(directory)).resolves.toMatchObject({
      ok: false,
      reason: 'entry-sha256-mismatch'
    })
  })

  it('refuses a truncated download by byte count before hashing', async () => {
    const directory = await writeBundle()
    await writeFile(join(directory, PUREBIO_RUNTIME_BUNDLE_ENTRY), Buffer.from('short', 'utf8'))
    await expect(verifyPureBioRuntimeBundle(directory)).resolves.toMatchObject({
      ok: false,
      reason: 'entry-bytes-mismatch'
    })
  })

  it('names a missing manifest and a missing entry separately', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'ps-purebio-empty-'))
    roots.push(empty)
    await expect(verifyPureBioRuntimeBundle(empty)).resolves.toMatchObject({
      ok: false,
      reason: 'manifest-missing'
    })

    const directory = await writeBundle()
    await rm(join(directory, PUREBIO_RUNTIME_BUNDLE_ENTRY))
    await expect(verifyPureBioRuntimeBundle(directory)).resolves.toMatchObject({
      ok: false,
      reason: 'entry-missing'
    })
  })
})

describe('loadPureBioRuntimeBundle', () => {
  it('loads the verified factory and reports the pinned version and hash', async () => {
    const directory = await writeBundle()
    const loaded = await loadPureBioRuntimeBundle(directory)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.runtime.version).toBe('9.9.9')
    expect(loaded.runtime.sha256).toBe(pureBioRuntimeSha256Hex(Buffer.from(FIXTURE_ENTRY, 'utf8')))
    expect(loaded.runtime.agentName).toBe('PureBio-agent')
    const agent = loaded.runtime.createPureBioAgent({} as never)
    expect(agent.name).toBe('PureBio-agent')
  })

  it('refuses a verified bundle that lacks a required export', async () => {
    const entry = Buffer.from("'use strict'\nexports.createPureBioAgent = () => ({})\n", 'utf8')
    const directory = await writeBundle(entry)
    await expect(loadPureBioRuntimeBundle(directory)).resolves.toMatchObject({
      ok: false,
      reason: 'exports-missing'
    })
  })

  it('refuses a verified bundle that throws while loading', async () => {
    const entry = Buffer.from("'use strict'\nthrow new Error('boom')\n", 'utf8')
    const directory = await writeBundle(entry)
    await expect(loadPureBioRuntimeBundle(directory)).resolves.toMatchObject({
      ok: false,
      reason: 'load-failed'
    })
  })
})
