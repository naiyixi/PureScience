// Verifies and loads a downloaded PureBio-agent runtime bundle.
//
// The bundle is produced by `scripts/build-purebio-runtime.mjs`: one CommonJS file exporting the factory the
// composition root already calls (`createPureBioAgent`) plus the manifest that pins its bytes. This module is
// the only place that reads those bytes: it checks the manifest's schema/name/entry/exports and then the
// sha256 and length of the entry file *before* anything is required, so a truncated download, a partial
// write, or a swapped file is a named refusal instead of a crash inside the agent loop.
//
// What sha256 from the manifest does NOT prove: that the bytes came from us. The manifest travels beside the
// file; someone who can replace both can also replace a matching hash. That is why the installer records the
// sha256 it was given by the release it fetched (a future signed manifest is the same seam, not a new one).
import * as nodeCrypto from 'node:crypto'
import * as nodeFs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import type { PureBioAgent, PureBioAgentOptions } from './assemble'

export const PUREBIO_RUNTIME_BUNDLE_SCHEMA = 1
export const PUREBIO_RUNTIME_BUNDLE_NAME = 'purebio-agent'
export const PUREBIO_RUNTIME_BUNDLE_ENTRY = 'purebio-agent.cjs'
export const PUREBIO_RUNTIME_BUNDLE_MANIFEST = 'manifest.json'
export const PUREBIO_RUNTIME_REQUIRED_EXPORTS = [
  'createPureBioAgent',
  'PUREBIO_AGENT_NAME',
  'DEFAULT_PUREBIO_SYSTEM_PROMPT'
] as const

export type PureBioRuntimeBundleManifest = {
  schema: number
  name: string
  version: string
  entry: string
  sha256: string
  bytes: number
  exports: string[]
  modules?: number
}

export type PureBioRuntimeBundleFailureReason =
  | 'manifest-missing'
  | 'manifest-unreadable'
  | 'manifest-invalid'
  | 'manifest-schema'
  | 'manifest-name'
  | 'manifest-version'
  | 'manifest-entry'
  | 'manifest-sha256-field'
  | 'manifest-bytes-field'
  | 'entry-missing'
  | 'entry-bytes-mismatch'
  | 'entry-sha256-mismatch'
  | 'load-failed'
  | 'exports-missing'

export type PureBioRuntimeBundleFailure = {
  ok: false
  reason: PureBioRuntimeBundleFailureReason
  detail: string
}

export type PureBioRuntimeBundleVerification =
  | { ok: true; manifest: PureBioRuntimeBundleManifest; entryPath: string }
  | PureBioRuntimeBundleFailure

export type PureBioRuntimeFactory = (options: PureBioAgentOptions) => PureBioAgent

export type LoadedPureBioRuntimeBundle = {
  version: string
  sha256: string
  entryPath: string
  createPureBioAgent: PureBioRuntimeFactory
  agentName: string
  defaultSystemPrompt: string
}

export type PureBioRuntimeBundleLoadResult =
  { ok: true; runtime: LoadedPureBioRuntimeBundle } | PureBioRuntimeBundleFailure

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const pureBioRuntimeSha256Hex = (bytes: Uint8Array | string): string =>
  nodeCrypto.createHash('sha256').update(bytes).digest('hex')

// Parses a manifest value without trusting its types; every field that decides what gets required is checked
// here so a wrong manifest can never point the loader at a different file name than the one described.
export const parsePureBioRuntimeBundleManifest = (
  value: unknown
): { ok: true; manifest: PureBioRuntimeBundleManifest } | PureBioRuntimeBundleFailure => {
  if (!isRecord(value)) {
    return { ok: false, reason: 'manifest-invalid', detail: 'manifest.json is not an object' }
  }
  if (value.schema !== PUREBIO_RUNTIME_BUNDLE_SCHEMA) {
    return {
      ok: false,
      reason: 'manifest-schema',
      detail: `manifest schema ${String(value.schema)} is not ${PUREBIO_RUNTIME_BUNDLE_SCHEMA}`
    }
  }
  if (value.name !== PUREBIO_RUNTIME_BUNDLE_NAME) {
    return {
      ok: false,
      reason: 'manifest-name',
      detail: `manifest name ${JSON.stringify(value.name)} is not ${PUREBIO_RUNTIME_BUNDLE_NAME}`
    }
  }
  // The version becomes both a URL path segment and a directory name, so it must be one safe path segment:
  // never `..`, never a separator, never empty. Refused here so no later join can climb out of runtimeRoot.
  if (typeof value.version !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._-]*$/u.test(value.version)) {
    return {
      ok: false,
      reason: 'manifest-version',
      detail: `manifest version ${JSON.stringify(value.version)} is not one safe path segment`
    }
  }
  if (value.entry !== PUREBIO_RUNTIME_BUNDLE_ENTRY) {
    return {
      ok: false,
      reason: 'manifest-entry',
      detail: `manifest entry ${JSON.stringify(value.entry)} is not ${PUREBIO_RUNTIME_BUNDLE_ENTRY}`
    }
  }
  if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(value.sha256)) {
    return {
      ok: false,
      reason: 'manifest-sha256-field',
      detail: 'manifest sha256 is not a 64-character lowercase hex string'
    }
  }
  if (typeof value.bytes !== 'number' || !Number.isInteger(value.bytes) || value.bytes <= 0) {
    return {
      ok: false,
      reason: 'manifest-bytes-field',
      detail: 'manifest bytes is not a positive integer'
    }
  }
  const exportsValue = value.exports
  if (
    !Array.isArray(exportsValue) ||
    !PUREBIO_RUNTIME_REQUIRED_EXPORTS.every((name) => exportsValue.includes(name))
  ) {
    return {
      ok: false,
      reason: 'manifest-invalid',
      detail: `manifest exports must include ${PUREBIO_RUNTIME_REQUIRED_EXPORTS.join(', ')}`
    }
  }
  const manifest: PureBioRuntimeBundleManifest = {
    schema: PUREBIO_RUNTIME_BUNDLE_SCHEMA,
    name: PUREBIO_RUNTIME_BUNDLE_NAME,
    version: value.version,
    entry: PUREBIO_RUNTIME_BUNDLE_ENTRY,
    sha256: value.sha256,
    bytes: value.bytes,
    exports: exportsValue.filter((item): item is string => typeof item === 'string'),
    ...(typeof value.modules === 'number' ? { modules: value.modules } : {})
  }
  return { ok: true, manifest }
}

// Reads manifest.json + the entry file and checks both the length and the sha256 against the manifest. The
// entry name is the manifest constant, never a path taken from the manifest.
export const verifyPureBioRuntimeBundle = async (
  directory: string
): Promise<PureBioRuntimeBundleVerification> => {
  const manifestPath = join(directory, PUREBIO_RUNTIME_BUNDLE_MANIFEST)
  let manifestText: string
  try {
    manifestText = await nodeFs.readFile(manifestPath, 'utf8')
  } catch (error) {
    const missing =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT'
    return missing
      ? {
          ok: false,
          reason: 'manifest-missing',
          detail: `no ${PUREBIO_RUNTIME_BUNDLE_MANIFEST} in ${directory}`
        }
      : {
          ok: false,
          reason: 'manifest-unreadable',
          detail: error instanceof Error ? error.message : String(error)
        }
  }
  let parsedValue: unknown
  try {
    parsedValue = JSON.parse(manifestText) as unknown
  } catch (error) {
    return {
      ok: false,
      reason: 'manifest-invalid',
      detail: `manifest json: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  const parsed = parsePureBioRuntimeBundleManifest(parsedValue)
  if (!parsed.ok) return parsed

  const entryPath = join(directory, PUREBIO_RUNTIME_BUNDLE_ENTRY)
  let entryBytes: Buffer
  try {
    entryBytes = await nodeFs.readFile(entryPath)
  } catch (error) {
    return {
      ok: false,
      reason: 'entry-missing',
      detail: `no ${PUREBIO_RUNTIME_BUNDLE_ENTRY}: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  if (entryBytes.length !== parsed.manifest.bytes) {
    return {
      ok: false,
      reason: 'entry-bytes-mismatch',
      detail: `entry is ${entryBytes.length} B, manifest says ${parsed.manifest.bytes} B`
    }
  }
  const actualSha256 = pureBioRuntimeSha256Hex(entryBytes)
  if (actualSha256 !== parsed.manifest.sha256) {
    return {
      ok: false,
      reason: 'entry-sha256-mismatch',
      detail: `entry sha256 ${actualSha256} does not match manifest ${parsed.manifest.sha256}`
    }
  }
  return { ok: true, manifest: parsed.manifest, entryPath }
}

// Verification first, then `require`. The export check happens on the loaded object so a valid-hash bundle that
// forgot the factory (a wrong build) is refused by name instead of failing later inside a turn.
export const loadPureBioRuntimeBundle = async (
  directory: string
): Promise<PureBioRuntimeBundleLoadResult> => {
  const verified = await verifyPureBioRuntimeBundle(directory)
  if (!verified.ok) return verified

  let loaded: unknown
  try {
    const requireFromBundle = createRequire(verified.entryPath)
    loaded = requireFromBundle(verified.entryPath) as unknown
  } catch (error) {
    return {
      ok: false,
      reason: 'load-failed',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
  if (!isRecord(loaded)) {
    return { ok: false, reason: 'exports-missing', detail: 'bundle did not export an object' }
  }
  const createPureBioAgent = loaded.createPureBioAgent
  if (typeof createPureBioAgent !== 'function') {
    return {
      ok: false,
      reason: 'exports-missing',
      detail: 'bundle does not export createPureBioAgent'
    }
  }
  const agentName = loaded.PUREBIO_AGENT_NAME
  if (typeof agentName !== 'string') {
    return {
      ok: false,
      reason: 'exports-missing',
      detail: 'bundle does not export PUREBIO_AGENT_NAME'
    }
  }
  const defaultSystemPrompt = loaded.DEFAULT_PUREBIO_SYSTEM_PROMPT
  if (typeof defaultSystemPrompt !== 'string') {
    return {
      ok: false,
      reason: 'exports-missing',
      detail: 'bundle does not export DEFAULT_PUREBIO_SYSTEM_PROMPT'
    }
  }
  return {
    ok: true,
    runtime: {
      version: verified.manifest.version,
      sha256: verified.manifest.sha256,
      entryPath: verified.entryPath,
      createPureBioAgent: createPureBioAgent as PureBioRuntimeFactory,
      agentName,
      defaultSystemPrompt
    }
  }
}
