import { readdirSync, statSync } from 'node:fs'

import {
  assessExplicitLockRestore,
  parseExplicitLock,
  type ExplicitLockRestore
} from '../../shared/environment-lock-explicit'
import { normalizeExplicitLock } from './micromamba'
import { envPrefix, pythonBin, rBin } from './runtime-paths'

// Exporting an environment as a lock someone else can rebuild from.
//
// The whole point is that it is produced from the environment that IS on this machine — `micromamba list
// --explicit --md5` reads the installed prefix and prints the exact tarball URLs and checksums. Nothing here
// writes a package list from memory: a lock that names what we think was installed would be a nicer looking
// lie than no lock at all.
//
// Refusals are states, not exceptions: the caller (and the screen) has to be able to say *why* an export did
// not happen — no micromamba, no interpreter in that environment, an empty result — instead of a generic
// failure. `micromamba-missing` in particular is the honest answer on a machine where the runtime was never
// provisioned, and it is not the same thing as "this environment is broken".

export type EnvironmentLockExportRequest = {
  name: string
  /** Tried in order. A named environment may exist for one language and not the other. */
  languages: readonly ('python' | 'r')[]
}

export type EnvironmentLockExportResult =
  | {
      status: 'exported'
      /** The `@EXPLICIT` lock, byte for byte what micromamba printed (minus its banner lines). */
      lockText: string
      language: 'python' | 'r'
      prefix: string
      packageCount: number
      /** What this machine already holds — the assessment an importer would compute on arrival. */
      restore: ExplicitLockRestore
      exportedAt: string
    }
  | {
      status: 'unavailable'
      reason:
        'micromamba-missing' | 'no-environment' | 'no-interpreter' | 'empty-lock' | 'malformed-lock'
      detail: string
      /** Prefixes that were found but could not be exported, so the message can name them. */
      attempted?: Array<{ language: 'python' | 'r'; prefix: string }>
    }

export type EnvironmentLockExportDeps = {
  /** The runtime root this machine's environments live under. */
  runtimeRoot: string
  platform?: NodeJS.Platform
  /** Resolved micromamba binary, or undefined when this installation has none. */
  resolveMicromamba: () => string | undefined
  /** Runs `micromamba list --explicit --md5` and returns stdout. Injected so tests never spawn a process. */
  capture: (argv: string[]) => Promise<string>
  /** Reads the shared package cache's file names. Injected for the same reason. */
  listCachedFiles: () => Promise<string[]>
  now?: () => Date
}

const interpreterFor = (prefix: string, language: 'python' | 'r'): string =>
  language === 'python' ? pythonBin(prefix) : rBin(prefix)

/**
 * The first line of a listing that is neither a comment, the marker, nor a package URL — or undefined when
 * the listing is made only of those. Used to separate "this environment has no packages" from "micromamba
 * printed something we cannot read": normalization keeps only package lines, so both would otherwise arrive
 * as an empty lock and be reported as the first when the second is what happened.
 */
const firstUnreadableLine = (raw: string): string | undefined =>
  raw
    .split('\n')
    .map((line) => line.trim())
    .find(
      (line) =>
        line !== '' && line !== '@EXPLICIT' && !line.startsWith('#') && !/^https?:\/\//iu.test(line)
    )

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export const exportEnvironmentLock = async (
  deps: EnvironmentLockExportDeps,
  request: EnvironmentLockExportRequest
): Promise<EnvironmentLockExportResult> => {
  const micromamba = deps.resolveMicromamba()
  if (!micromamba) {
    return {
      status: 'unavailable',
      reason: 'micromamba-missing',
      detail:
        'no micromamba binary is available on this machine, so an installed environment cannot be listed'
    }
  }

  const attempted: Array<{ language: 'python' | 'r'; prefix: string }> = []
  let sawEnvironment = false

  for (const language of request.languages) {
    const prefix = envPrefix(deps.runtimeRoot, request.name, deps.platform)
    if (!isDirectory(prefix)) continue
    sawEnvironment = true
    if (!isFile(interpreterFor(prefix, language))) continue
    attempted.push({ language, prefix })

    let raw: string
    try {
      raw = await deps.capture([
        micromamba,
        '--no-rc',
        'list',
        '--prefix',
        prefix,
        '--explicit',
        '--md5'
      ])
    } catch (error) {
      return {
        status: 'unavailable',
        reason: 'malformed-lock',
        detail: error instanceof Error ? error.message : String(error),
        attempted
      }
    }

    const lockText = normalizeExplicitLock(raw)
    const parsed = parseExplicitLock(lockText)
    if (!parsed.ok) {
      const unreadable = parsed.problem === 'empty' ? firstUnreadableLine(raw) : undefined
      return {
        status: 'unavailable',
        reason:
          unreadable === undefined
            ? parsed.problem === 'empty'
              ? 'empty-lock'
              : 'malformed-lock'
            : 'malformed-lock',
        detail:
          unreadable === undefined
            ? parsed.detail
            : `micromamba printed a line this exporter cannot read: ${unreadable.slice(0, 120)}`,
        attempted
      }
    }

    const cached = new Set(await deps.listCachedFiles().catch(() => []))
    return {
      status: 'exported',
      lockText,
      language,
      prefix,
      packageCount: parsed.entries.length,
      restore: assessExplicitLockRestore(parsed.entries, cached),
      exportedAt: (deps.now?.() ?? new Date()).toISOString()
    }
  }

  return {
    status: 'unavailable',
    reason: sawEnvironment ? 'no-interpreter' : 'no-environment',
    detail: sawEnvironment
      ? `the environment "${request.name}" exists but has no interpreter yet`
      : `no environment named "${request.name}" exists under this runtime root`,
    ...(attempted.length === 0 ? {} : { attempted })
  }
}

/**
 * The package-cache file names, read from the shared cache directory **and its protocol subdirectories**.
 *
 * Why the walk: micromamba stores tarballs where their URL says they came from — `pkgs/https/<host>/
 * <channel>/<subdir>/<name>.conda` — while the app seeds bundles flat as `pkgs/<name>.conda`. Reading only
 * the top level therefore reports "0 cached, 498 missing" on a machine that physically holds every tarball
 * (measured: 1168 `.conda` files under `pkgs/https/` against 3 top-level entries). Since this list is what
 * decides `offlineRestorable`, a top-level-only read turns a provable rebuild into a refusal.
 *
 * Bounded and fail-soft: fixed depth, no symlink following, any unreadable directory just ends that branch.
 */
export const listCachedPackageFiles = (pkgsCacheDir: string): string[] => {
  const found = new Set<string>()
  const visit = (dir: string, depth: number): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      // A symlink is neither followed nor counted: the cache must be readable on its own.
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        // pkgs/<protocol>/<host>/<channel>/<subdir>/<file> is the deepest layout in use; one spare level.
        if (depth < 7) visit(`${dir}/${entry.name}`, depth + 1)
        continue
      }
      if (entry.isFile()) found.add(entry.name)
    }
  }
  visit(pkgsCacheDir, 0)
  return [...found]
}

export type ExplicitLockAssessment =
  | {
      status: 'assessed'
      total: number
      cached: number
      missing: string[]
      offlineRestorable: boolean
    }
  | { status: 'refused'; reason: 'empty' | 'malformed'; detail: string }

/**
 * The pre-flight an importer can run *before* creating anything: how many tarballs this lock names, how many
 * of them are already in the local cache, and — the part that decides the outcome on an offline machine —
 * exactly which ones would have to be downloaded.
 *
 * It answers only that. It does not promise the environment will work, because that depends on the packages
 * themselves, which no lock inspection can tell you.
 */
export const assessLockText = async (
  deps: Pick<EnvironmentLockExportDeps, 'listCachedFiles'>,
  lockText: string
): Promise<ExplicitLockAssessment> => {
  const parsed = parseExplicitLock(lockText)
  if (!parsed.ok) return { status: 'refused', reason: parsed.problem, detail: parsed.detail }
  const cached = new Set(await deps.listCachedFiles().catch(() => []))
  const restore = assessExplicitLockRestore(parsed.entries, cached)
  return { status: 'assessed', ...restore }
}
