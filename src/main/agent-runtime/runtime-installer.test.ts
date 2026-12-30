import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  installPureBioRuntime,
  readInstalledPureBioRuntime,
  resolvePureBioRuntimeBaseUrl,
  PUREBIO_RUNTIME_BASE_URL_ENV,
  PUREBIO_RUNTIME_DEFAULT_BASE_URL,
  PUREBIO_RUNTIME_INSTALL_MARKER
} from './runtime-installer'
import { loadPureBioRuntimeBundle, pureBioRuntimeSha256Hex } from './runtime-bundle'

const FIXTURE_ENTRY = [
  "'use strict'",
  "exports.PUREBIO_AGENT_NAME = 'PureBio-agent'",
  "exports.DEFAULT_PUREBIO_SYSTEM_PROMPT = 'fixture prompt'",
  "exports.createPureBioAgent = (options) => ({ name: 'PureBio-agent', run: () => options })",
  ''
].join('\n')

type FixtureServer = {
  baseUrl: string
  setEntry(bytes: Buffer): void
  setStatus(path: string, status: number | undefined): void
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const startServer = async (entry: Buffer): Promise<FixtureServer> => {
  // The index is minted once from the original bytes; `setEntry` changes only what the entry route serves, so
  // tampering/truncation on the wire is measured against the manifest the client actually read.
  const manifestBytes = entry
  let currentEntry = entry
  const statusOverrides = new Map<string, number>()
  const manifest = (): Record<string, unknown> => ({
    schema: 1,
    name: 'purebio-agent',
    version: '1.2.3',
    entry: 'purebio-agent.cjs',
    sha256: pureBioRuntimeSha256Hex(manifestBytes),
    bytes: manifestBytes.length,
    exports: ['createPureBioAgent', 'PUREBIO_AGENT_NAME', 'DEFAULT_PUREBIO_SYSTEM_PROMPT'],
    modules: 3
  })
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? '').split('?')[0]
    const override = statusOverrides.get(path)
    if (override !== undefined) {
      response.writeHead(override, { 'content-type': 'text/plain' })
      response.end('forced')
      return
    }
    if (path === '/latest.json') {
      const body = Buffer.from(JSON.stringify(manifest()), 'utf8')
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length })
      response.end(body)
      return
    }
    if (path === '/1.2.3/purebio-agent.cjs') {
      response.writeHead(200, { 'content-length': currentEntry.length })
      response.end(currentEntry)
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (typeof address !== 'object' || address === null) throw new Error('server did not bind')
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  )
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    setEntry: (bytes) => {
      currentEntry = bytes
    },
    setStatus: (path, status) => {
      if (status === undefined) statusOverrides.delete(path)
      else statusOverrides.set(path, status)
    }
  }
}

const makeRuntimeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'ps-purebio-install-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('installPureBioRuntime', () => {
  it('downloads, verifies, installs, and the installed bundle loads', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()

    const result = await installPureBioRuntime({
      runtimeRoot,
      baseUrl: server.baseUrl,
      now: () => 4242
    })
    expect(result).toMatchObject({ ok: true, version: '1.2.3', installedAt: 4242 })

    const state = await readInstalledPureBioRuntime(runtimeRoot)
    expect(state).toMatchObject({ status: 'installed', version: '1.2.3', source: server.baseUrl })
    if (state.status !== 'installed') return
    const loaded = await loadPureBioRuntimeBundle(state.directory)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.runtime.version).toBe('1.2.3')
    expect(loaded.runtime.createPureBioAgent({} as never).name).toBe('PureBio-agent')

    const marker = JSON.parse(
      await readFile(join(runtimeRoot, 'purebio', PUREBIO_RUNTIME_INSTALL_MARKER), 'utf8')
    ) as { sha256: string }
    expect(marker.sha256).toBe(pureBioRuntimeSha256Hex(entryBytes))
  })

  it('a refresh told what is installed refuses a channel that is not newer and writes nothing', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()

    // Same version and an older channel both lose to the bundle already on disk: measured 2026-12-30,
    // a background refresh fetched the channel's 3.2.6 over the e2e-seeded 3.2.7 and the compaction
    // marker lost its `Preview:`.
    for (const installedVersion of ['1.2.3', '1.2.4']) {
      const refused = await installPureBioRuntime({
        runtimeRoot,
        baseUrl: server.baseUrl,
        installedVersion
      })
      expect(refused).toMatchObject({ ok: false, reason: 'channel-not-newer' })
      expect(await readInstalledPureBioRuntime(runtimeRoot)).toEqual({ status: 'not-installed' })
      expect(await readdir(runtimeRoot)).toEqual([])
    }

    const newer = await installPureBioRuntime({
      runtimeRoot,
      baseUrl: server.baseUrl,
      installedVersion: '1.2.2'
    })
    expect(newer).toMatchObject({ ok: true, version: '1.2.3' })
  })

  it('refuses a same-length tampered entry by sha256 and writes nothing', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()
    const tampered = Buffer.from(FIXTURE_ENTRY.replace('PureBio-agent', 'PureBio-agenX'), 'utf8')
    expect(tampered.length).toBe(entryBytes.length)
    server.setEntry(tampered)

    const result = await installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl })
    expect(result).toMatchObject({ ok: false, reason: 'entry-sha256-mismatch' })
    await expect(readInstalledPureBioRuntime(runtimeRoot)).resolves.toEqual({
      status: 'not-installed'
    })
    const entries = await readdir(join(runtimeRoot, 'purebio')).catch(() => [])
    expect(entries.filter((name) => name === '1.2.3' || name.startsWith('.staging-'))).toEqual([])
  })

  it('refuses a truncated entry by byte count before hashing', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()
    server.setEntry(entryBytes.subarray(0, entryBytes.length - 1))

    const result = await installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl })
    expect(result).toMatchObject({ ok: false, reason: 'entry-bytes-mismatch' })
    await expect(readInstalledPureBioRuntime(runtimeRoot)).resolves.toEqual({
      status: 'not-installed'
    })
  })

  it('names unreachable index and entry separately', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()

    server.setStatus('/latest.json', 503)
    await expect(
      installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl })
    ).resolves.toMatchObject({
      ok: false,
      reason: 'index-unreachable'
    })
    server.setStatus('/latest.json', undefined)
    server.setStatus('/1.2.3/purebio-agent.cjs', 404)
    await expect(
      installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl })
    ).resolves.toMatchObject({
      ok: false,
      reason: 'entry-unreachable'
    })
  })

  it('refuses an index that advertises a version escaping the runtime root', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await fetch(input, init)
      if (String(input).endsWith('/latest.json')) {
        const manifest = (await response.clone().json()) as Record<string, unknown>
        manifest.version = '../evil'
        return new Response(JSON.stringify(manifest), { status: 200 })
      }
      return response
    }
    await expect(
      installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl, fetchImpl })
    ).resolves.toMatchObject({ ok: false, reason: 'index-invalid' })
  })

  it('refuses an oversized entry body without buffering it', async () => {
    const runtimeRoot = await makeRuntimeRoot()
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await fetch(input, init)
      if (String(input).endsWith('purebio-agent.cjs')) {
        return new Response('tiny', { status: 200, headers: { 'content-length': '99999999' } })
      }
      return response
    }
    await expect(
      installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl, fetchImpl })
    ).resolves.toMatchObject({ ok: false, reason: 'entry-too-large' })
  })
})

describe('readInstalledPureBioRuntime', () => {
  it('reports a tampered installed bundle as invalid instead of installed', async () => {
    const entryBytes = Buffer.from(FIXTURE_ENTRY, 'utf8')
    const server = await startServer(entryBytes)
    const runtimeRoot = await makeRuntimeRoot()
    const result = await installPureBioRuntime({ runtimeRoot, baseUrl: server.baseUrl })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    await writeFile(
      join(result.directory, 'purebio-agent.cjs'),
      Buffer.from(FIXTURE_ENTRY.replace('PureBio-agent', 'PureBio-agenX'), 'utf8')
    )
    await expect(readInstalledPureBioRuntime(runtimeRoot)).resolves.toMatchObject({
      status: 'invalid',
      reason: 'entry-sha256-mismatch'
    })
  })

  it('reads no marker as not installed', async () => {
    const runtimeRoot = await makeRuntimeRoot()
    await expect(readInstalledPureBioRuntime(runtimeRoot)).resolves.toEqual({
      status: 'not-installed'
    })
  })
})

describe('resolvePureBioRuntimeBaseUrl', () => {
  it('uses the published channel when the override is absent or blank', () => {
    expect(resolvePureBioRuntimeBaseUrl({})).toBe(PUREBIO_RUNTIME_DEFAULT_BASE_URL)
    expect(resolvePureBioRuntimeBaseUrl({ [PUREBIO_RUNTIME_BASE_URL_ENV]: '   ' })).toBe(
      PUREBIO_RUNTIME_DEFAULT_BASE_URL
    )
  })

  it('uses the override with trailing slashes dropped', () => {
    expect(
      resolvePureBioRuntimeBaseUrl({ [PUREBIO_RUNTIME_BASE_URL_ENV]: ' http://127.0.0.1:4123/// ' })
    ).toBe('http://127.0.0.1:4123')
    expect(
      resolvePureBioRuntimeBaseUrl({ [PUREBIO_RUNTIME_BASE_URL_ENV]: 'http://127.0.0.1:4123' })
    ).toBe('http://127.0.0.1:4123')
  })
})
