// Downloads and installs the PureBio-agent runtime bundle published on our own host.
//
// Flow (all failures are named; nothing is written before the bytes are verified):
//   1. GET <base>/latest.json — the channel's manifest (version + sha256 + byte length).
//   2. GET <base>/<version>/purebio-agent.cjs while capping how many bytes we will read.
//   3. Compare length and sha256 with the manifest; a mismatch never reaches disk.
//   4. Write the entry + manifest.json into a `.staging-<id>` directory, verify it with the bundle verifier,
//      then move it into place as `<runtimeRoot>/purebio/<version>/` and record `installed.json` (which pins
//      the source URL and the digest this install was fetched with — the manifest beside the file cannot
//      vouch for itself, see runtime-bundle.ts).
//
// Layout under runtimeRoot:
//   purebio/installed.json              {schema:1, version, sha256, bytes, installedAt, source}
//   purebio/<version>/purebio-agent.cjs
//   purebio/<version>/manifest.json
import * as nodeCrypto from 'node:crypto'
import * as nodeFs from 'node:fs/promises'
import { join } from 'node:path'

import { compareVersions } from '../../shared/update'

import {
  parsePureBioRuntimeBundleManifest,
  pureBioRuntimeSha256Hex,
  verifyPureBioRuntimeBundle,
  type PureBioRuntimeBundleManifest,
  PUREBIO_RUNTIME_BUNDLE_ENTRY,
  PUREBIO_RUNTIME_BUNDLE_MANIFEST
} from './runtime-bundle'

export const PUREBIO_RUNTIME_DEFAULT_BASE_URL = 'https://purescience.work/download/purebio-agent'
// Explicit channel override: an E2E lane or a private mirror can point the same installer at another host
// without a rebuild. Unset/blank keeps the published channel.
export const PUREBIO_RUNTIME_BASE_URL_ENV = 'PURESCIENCE_PUREBIO_RUNTIME_BASE_URL'
export const PUREBIO_RUNTIME_INDEX_FILE = 'latest.json'
export const PUREBIO_RUNTIME_INSTALL_MARKER = 'installed.json'
export const PUREBIO_RUNTIME_INSTALL_SCHEMA = 1
export const PUREBIO_RUNTIME_INDEX_BYTES_LIMIT = 64 * 1024
export const PUREBIO_RUNTIME_ENTRY_BYTES_LIMIT = 4 * 1024 * 1024
export const PUREBIO_RUNTIME_TIMEOUT_MS = 20_000

// The download channel for this process: the published base URL unless PURESCIENCE_PUREBIO_RUNTIME_BASE_URL
// names another host (trailing slashes dropped so URL joins stay single-slashed).
export const resolvePureBioRuntimeBaseUrl = (env: NodeJS.ProcessEnv = process.env): string => {
  const override = env[PUREBIO_RUNTIME_BASE_URL_ENV]?.trim()
  return override !== undefined && override !== ''
    ? override.replace(/\/+$/u, '')
    : PUREBIO_RUNTIME_DEFAULT_BASE_URL
}

export type PureBioRuntimeInstallMarker = {
  schema: number
  version: string
  sha256: string
  bytes: number
  installedAt: number
  source: string
}

export type PureBioRuntimeInstallFailureReason =
  | 'index-unreachable'
  | 'index-invalid'
  | 'entry-unreachable'
  | 'entry-too-large'
  | 'entry-bytes-mismatch'
  | 'entry-sha256-mismatch'
  | 'verify-failed'
  | 'io-failed'
  | 'channel-not-newer'

export type PureBioRuntimeInstallFailure = {
  ok: false
  reason: PureBioRuntimeInstallFailureReason
  detail: string
}

export type PureBioRuntimeInstallResult =
  | {
      ok: true
      version: string
      sha256: string
      directory: string
      installedAt: number
      source: string
    }
  | PureBioRuntimeInstallFailure

export type PureBioRuntimeInstallState =
  | { status: 'not-installed' }
  | {
      status: 'installed'
      version: string
      sha256: string
      directory: string
      installedAt: number
      source: string
    }
  | { status: 'invalid'; reason: string; detail: string }

export type InstallPureBioRuntimeOptions = {
  runtimeRoot: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
  // Set by background refreshes (never by an explicit Settings install, which must stay a repair path):
  // refuse the channel when it does not serve a strictly newer version than this one. Measured
  // 2026-12-30: e2e seeded the 3.2.7 bundle built for this run, the refresh fetched the channel's
  // 3.2.6 (an older bundle whose elision marker has no `Preview:`), and the compaction e2e read the
  // downgraded marker. A refresh that overwrites a newer bundle is a regression, not an update.
  installedVersion?: string
}

const errorDetail = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const pureBioInstallDir = (runtimeRoot: string): string => join(runtimeRoot, 'purebio')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Reads at most `limit` bytes from a fetch Response body; returns a named failure once the cap is crossed so a
// server that ignores Content-Length cannot make us hold an unbounded buffer.
const readLimitedBytes = async (
  response: Response,
  limit: number
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: 'too-large' | 'read-failed'; detail: string }
> => {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null && Number(contentLength) > limit) {
    return {
      ok: false,
      reason: 'too-large',
      detail: `content-length ${contentLength} exceeds ${limit} B`
    }
  }
  const body = response.body
  if (!body) {
    try {
      const buffer = new Uint8Array(await response.arrayBuffer())
      if (buffer.byteLength > limit) {
        return {
          ok: false,
          reason: 'too-large',
          detail: `body is ${buffer.byteLength} B, limit ${limit} B`
        }
      }
      return { ok: true, bytes: buffer }
    } catch (error) {
      return { ok: false, reason: 'read-failed', detail: errorDetail(error) }
    }
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > limit) {
          await reader.cancel().catch(() => undefined)
          return { ok: false, reason: 'too-large', detail: `body exceeds ${limit} B` }
        }
        chunks.push(value)
      }
    }
  } catch (error) {
    return { ok: false, reason: 'read-failed', detail: errorDetail(error) }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: merged }
}

const fetchWithTimeout = async (
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number
): Promise<Response> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { signal: controller.signal, redirect: 'follow' })
  } finally {
    clearTimeout(timer)
  }
}

const parseInstallMarker = (
  value: unknown
): { ok: true; marker: PureBioRuntimeInstallMarker } | { ok: false; detail: string } => {
  if (!isRecord(value)) return { ok: false, detail: 'installed.json is not an object' }
  if (value.schema !== PUREBIO_RUNTIME_INSTALL_SCHEMA) {
    return {
      ok: false,
      detail: `installed.json schema ${String(value.schema)} is not ${PUREBIO_RUNTIME_INSTALL_SCHEMA}`
    }
  }
  if (typeof value.version !== 'string' || value.version.trim() === '') {
    return { ok: false, detail: 'installed.json version is missing' }
  }
  if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(value.sha256)) {
    return { ok: false, detail: 'installed.json sha256 is not a 64-character lowercase hex string' }
  }
  if (typeof value.bytes !== 'number' || !Number.isInteger(value.bytes) || value.bytes <= 0) {
    return { ok: false, detail: 'installed.json bytes is not a positive integer' }
  }
  if (typeof value.installedAt !== 'number' || !Number.isFinite(value.installedAt)) {
    return { ok: false, detail: 'installed.json installedAt is not a number' }
  }
  if (typeof value.source !== 'string' || value.source.trim() === '') {
    return { ok: false, detail: 'installed.json source is missing' }
  }
  return {
    ok: true,
    marker: {
      schema: PUREBIO_RUNTIME_INSTALL_SCHEMA,
      version: value.version,
      sha256: value.sha256,
      bytes: value.bytes,
      installedAt: value.installedAt,
      source: value.source
    }
  }
}

// Reads the installed marker and re-verifies the bundle it points at. A marker that points at bytes which no
// longer match is reported as `invalid` (with the bundle verifier's reason) rather than as installed.
export const readInstalledPureBioRuntime = async (
  runtimeRoot: string
): Promise<PureBioRuntimeInstallState> => {
  const baseDir = pureBioInstallDir(runtimeRoot)
  const markerPath = join(baseDir, PUREBIO_RUNTIME_INSTALL_MARKER)
  let text: string
  try {
    text = await nodeFs.readFile(markerPath, 'utf8')
  } catch (error) {
    const missing =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT'
    if (missing) return { status: 'not-installed' }
    return { status: 'invalid', reason: 'marker-unreadable', detail: errorDetail(error) }
  }
  let markerValue: unknown
  try {
    markerValue = JSON.parse(text) as unknown
  } catch (error) {
    return { status: 'invalid', reason: 'marker-invalid', detail: errorDetail(error) }
  }
  const marker = parseInstallMarker(markerValue)
  if (!marker.ok) return { status: 'invalid', reason: 'marker-invalid', detail: marker.detail }

  const directory = join(baseDir, marker.marker.version)
  const verified = await verifyPureBioRuntimeBundle(directory)
  if (!verified.ok) {
    return { status: 'invalid', reason: verified.reason, detail: verified.detail }
  }
  if (verified.manifest.sha256 !== marker.marker.sha256) {
    return {
      status: 'invalid',
      reason: 'marker-sha-mismatch',
      detail: `installed.json pins ${marker.marker.sha256} but the bundle's manifest says ${verified.manifest.sha256}`
    }
  }
  return {
    status: 'installed',
    version: marker.marker.version,
    sha256: marker.marker.sha256,
    directory,
    installedAt: marker.marker.installedAt,
    source: marker.marker.source
  }
}

export const installPureBioRuntime = async (
  options: InstallPureBioRuntimeOptions
): Promise<PureBioRuntimeInstallResult> => {
  const baseUrl = (options.baseUrl ?? PUREBIO_RUNTIME_DEFAULT_BASE_URL).replace(/\/+$/u, '')
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? PUREBIO_RUNTIME_TIMEOUT_MS
  const now = options.now ?? ((): number => Date.now())

  // 1. The channel manifest.
  let indexResponse: Response
  try {
    indexResponse = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/${PUREBIO_RUNTIME_INDEX_FILE}`,
      timeoutMs
    )
  } catch (error) {
    return { ok: false, reason: 'index-unreachable', detail: errorDetail(error) }
  }
  if (!indexResponse.ok) {
    return {
      ok: false,
      reason: 'index-unreachable',
      detail: `GET latest.json answered HTTP ${indexResponse.status}`
    }
  }
  const indexBytes = await readLimitedBytes(indexResponse, PUREBIO_RUNTIME_INDEX_BYTES_LIMIT)
  if (!indexBytes.ok) {
    return {
      ok: false,
      reason: 'index-invalid',
      detail: `latest.json: ${indexBytes.reason}: ${indexBytes.detail}`
    }
  }
  let indexValue: unknown
  try {
    indexValue = JSON.parse(Buffer.from(indexBytes.bytes).toString('utf8')) as unknown
  } catch (error) {
    return {
      ok: false,
      reason: 'index-invalid',
      detail: `latest.json is not JSON: ${errorDetail(error)}`
    }
  }
  const parsedIndex = parsePureBioRuntimeBundleManifest(indexValue)
  if (!parsedIndex.ok) {
    return {
      ok: false,
      reason: 'index-invalid',
      detail: `${parsedIndex.reason}: ${parsedIndex.detail}`
    }
  }
  const manifest: PureBioRuntimeBundleManifest = parsedIndex.manifest

  // Never spend the download (or overwrite a newer bundle) when a refresh is told what is installed.
  if (
    options.installedVersion !== undefined &&
    compareVersions(manifest.version, options.installedVersion) <= 0
  ) {
    return {
      ok: false,
      reason: 'channel-not-newer',
      detail: `channel serves ${manifest.version}; ${options.installedVersion} is already installed`
    }
  }

  // 2. The entry bytes for the version the channel names.
  let entryResponse: Response
  try {
    entryResponse = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/${encodeURIComponent(manifest.version)}/${PUREBIO_RUNTIME_BUNDLE_ENTRY}`,
      timeoutMs
    )
  } catch (error) {
    return { ok: false, reason: 'entry-unreachable', detail: errorDetail(error) }
  }
  if (!entryResponse.ok) {
    return {
      ok: false,
      reason: 'entry-unreachable',
      detail: `GET ${PUREBIO_RUNTIME_BUNDLE_ENTRY} answered HTTP ${entryResponse.status}`
    }
  }
  const entryBytes = await readLimitedBytes(entryResponse, PUREBIO_RUNTIME_ENTRY_BYTES_LIMIT)
  if (!entryBytes.ok) {
    return {
      ok: false,
      reason: entryBytes.reason === 'too-large' ? 'entry-too-large' : 'entry-unreachable',
      detail: entryBytes.detail
    }
  }

  // 3. Size, then digest.
  if (entryBytes.bytes.byteLength !== manifest.bytes) {
    return {
      ok: false,
      reason: 'entry-bytes-mismatch',
      detail: `entry is ${entryBytes.bytes.byteLength} B, latest.json says ${manifest.bytes} B`
    }
  }
  const actualSha256 = pureBioRuntimeSha256Hex(entryBytes.bytes)
  if (actualSha256 !== manifest.sha256) {
    return {
      ok: false,
      reason: 'entry-sha256-mismatch',
      detail: `entry sha256 ${actualSha256} does not match latest.json ${manifest.sha256}`
    }
  }

  // 4. Stage → verify → move into place → record.
  const baseDir = pureBioInstallDir(options.runtimeRoot)
  const stagingDir = join(baseDir, `.staging-${nodeCrypto.randomUUID()}`)
  const targetDir = join(baseDir, manifest.version)
  const installedAt = now()
  try {
    await nodeFs.mkdir(stagingDir, { recursive: true })
    await nodeFs.writeFile(join(stagingDir, PUREBIO_RUNTIME_BUNDLE_ENTRY), entryBytes.bytes)
    await nodeFs.writeFile(
      join(stagingDir, PUREBIO_RUNTIME_BUNDLE_MANIFEST),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8'
    )
    const staged = await verifyPureBioRuntimeBundle(stagingDir)
    if (!staged.ok) {
      await nodeFs.rm(stagingDir, { recursive: true, force: true })
      return { ok: false, reason: 'verify-failed', detail: `${staged.reason}: ${staged.detail}` }
    }
    await nodeFs.rm(targetDir, { recursive: true, force: true })
    await nodeFs.rename(stagingDir, targetDir)
    const marker: PureBioRuntimeInstallMarker = {
      schema: PUREBIO_RUNTIME_INSTALL_SCHEMA,
      version: manifest.version,
      sha256: manifest.sha256,
      bytes: manifest.bytes,
      installedAt,
      source: baseUrl
    }
    await nodeFs.writeFile(
      join(baseDir, PUREBIO_RUNTIME_INSTALL_MARKER),
      `${JSON.stringify(marker, null, 2)}\n`,
      'utf8'
    )
  } catch (error) {
    await nodeFs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    return { ok: false, reason: 'io-failed', detail: errorDetail(error) }
  }

  return {
    ok: true,
    version: manifest.version,
    sha256: manifest.sha256,
    directory: targetDir,
    installedAt,
    source: baseUrl
  }
}

export type RemovePureBioRuntimeResult =
  { ok: true; removed: boolean } | { ok: false; reason: 'remove-failed'; detail: string }

// Removes the downloaded runtime — the whole `<runtimeRoot>/purebio` tree (marker and every version
// directory) — so the card returns to its not-installed state. Idempotent: having nothing to remove is a
// success with `removed: false`. A turn that arrives afterwards re-reads the state and refuses with
// `not-installed` until the user downloads again; a turn already running keeps its loaded module.
export const removePureBioRuntime = async (
  runtimeRoot: string
): Promise<RemovePureBioRuntimeResult> => {
  const dir = pureBioInstallDir(runtimeRoot)
  try {
    await nodeFs.stat(dir)
  } catch {
    return { ok: true, removed: false }
  }
  try {
    await nodeFs.rm(dir, { recursive: true, force: true })
    return { ok: true, removed: true }
  } catch (error) {
    return { ok: false, reason: 'remove-failed', detail: errorDetail(error) }
  }
}
