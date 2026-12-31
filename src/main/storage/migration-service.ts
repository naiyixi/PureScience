import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync, readdirSync, type Dirent } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import {
  dataRootForPicked,
  isPathInsideOrEqual,
  resolveConfigRoot,
  samePath
} from '../storage-root'
import {
  copyAndVerify,
  deleteSources,
  type MigrationProgress,
  type MigrationResult
} from './data-migration'
import {
  MIGRATION_MARKER_FILENAME,
  newToken,
  readMigrationMarker,
  removeMigrationMarker,
  scanInventory,
  writeMigrationMarker,
  type MigrationMarker
} from './migration-marker'
import { waitForDataRootWriters } from './migration-state'
import { DEFAULT_MAX_ENV_RELATIVE_PATH, PACK_PATH_BUDGET_FILE } from '../notebook/bundle-manifest'
import { windowsDefaultEnvPrefixReserve } from '../notebook/runtime-paths'
import { RELOCATABLE_DATA_DIRS } from './data-directories'
import {
  validateProvenanceMigrationState,
  type StaleProvenanceEvidence
} from './provenance-migration-validation'
import { disconnectProjectDbClient } from '../projects/prisma-client'
import { createLogger, type Logger } from '../logger'
import { startDiagnosticOperation } from '../diagnostics/operation'

export { DATA_ROOT_DIRS } from './data-directories'

// Session workspaces contain user files and cloned repositories, so they move with artifacts,
// notebooks, and uploads. runtime/ is intentionally excluded because its environments can contain
// hardcoded absolute paths, so it is rebuilt on demand at the new root. See design §17.
export const MIGRATED_DIRS = RELOCATABLE_DATA_DIRS

export type ValidateResult = { ok: true } | { ok: false; error: string }

// Classification of a candidate data root relative to the current one. 'move' = empty and
// writable, safe for the copy-in migration engine. 'adopt' = already holds our data (a prior
// migration, or the user's own pre-existing folder) - the pointer should switch to it as-is,
// never be moved into. 'invalid' carries a user-facing reason.
export type DataRootKind = 'move' | 'adopt' | 'invalid'
export type DataRootSuggestion = { parent: string; dataRoot: string }
export type ClassifyResult = {
  kind: DataRootKind
  error?: string
  /** See DataRootInspection.blocked — 'spaced-path' when the derived path holds whitespace. */
  blocked?: 'spaced-path'
  /** See DataRootInspection.spacedVolume. */
  spacedVolume?: string
  /** See DataRootInspection.suggestion — the nearest space-free ancestor, when one exists. */
  suggestion?: DataRootSuggestion
  /** See DataRootInspection.unfinishedMove — the marker's own state, read for the caller to act on. */
  unfinishedMove?: { status: 'copying' | 'verified' }
}

// Windows' historical MAX_PATH. Long-path opt-outs exist but aren't something we can rely on across
// every tool a user's Python/R environment might shell out to, so the app guards against it directly.
const WINDOWS_MAX_USABLE_PATH = 259
// Headroom reserved for the app's deepest nested paths (artifacts/notebooks/runtime) under the root.
// Keep the migration guard aligned with the physical default prefix selected by runtime-paths plus
// the longest linked package path. Logical names deliberately do not participate in this budget.
const WINDOWS_ENV_PREFIX_RESERVE = windowsDefaultEnvPrefixReserve()

export const maxManagedEnvRelativePath = (dataRoot: string): number => {
  let maximum = DEFAULT_MAX_ENV_RELATIVE_PATH
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const child = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(child)
      } else if (entry.isFile() && entry.name === PACK_PATH_BUDGET_FILE) {
        try {
          const value = JSON.parse(readFileSync(child, 'utf8')) as { maxEnvRelativePath?: unknown }
          if (
            typeof value.maxEnvRelativePath === 'number' &&
            Number.isSafeInteger(value.maxEnvRelativePath) &&
            value.maxEnvRelativePath > 0
          ) {
            maximum = Math.max(maximum, value.maxEnvRelativePath)
          }
        } catch {
          // Ignore malformed residue and retain the conservative supported-pack fallback.
        }
      }
    }
  }
  walk(join(dataRoot, 'runtime', 'packs'))
  return maximum
}

// Optional injectable deps for classifyDataRoot, so its write probe can be exercised in tests without
// depending on platform-specific filesystem permission semantics (chmod is a POSIX-only no-op on
// Windows).
type ClassifyDataRootDeps = { canWrite?: (dir: string) => Promise<boolean> }

// Real write probe (create + delete a temp file) instead of only fs.access(W_OK): access() checks
// POSIX bits but NOT macOS TCC (Documents/Desktop/Downloads/external & network volumes) or read-only
// mounts, so a folder can look writable yet reject the actual write.
const defaultCanWrite = async (dir: string): Promise<boolean> => {
  try {
    const probePath = join(dir, `.purescience-write-test-${randomUUID()}`)
    await writeFile(probePath, '')
    await rm(probePath, { force: true })
    return true
  } catch {
    return false
  }
}

// A directory that exists only to hold other things (filesystem roots, the volume/user mount
// containers): never a sensible "use this instead" suggestion — "/Volumes" is not a data location.
const isContainerDirectory = (candidate: string): boolean => {
  if (candidate === '/' || candidate === homedir()) return true
  if (
    ['/Volumes', '/Users', '/home', '/private', '/tmp', '/var', '/opt', '/mnt'].includes(candidate)
  ) {
    return true
  }
  return /^\/(?:run\/)?media(\/[^/]+)?$/.test(candidate)
}

// The mounted disk whose own name carries the whitespace, when there is one: macOS mounts at
// /Volumes/<name>, Linux removable media at /media/<user>/<name> or /run/media/<user>/<name>. Naming
// it lets the surface say "rename this disk" — the one fix the user can do from Finder.
const spacedVolumeName = (absolute: string): string | undefined => {
  const mac = /^\/Volumes\/([^/]+)(?:\/|$)/.exec(absolute)
  if (mac && /\s/.test(mac[1])) return mac[1]
  const linux = /^\/(?:run\/)?media\/[^/]+\/([^/]+)(?:\/|$)/.exec(absolute)
  if (linux && /\s/.test(linux[1])) return linux[1]
  return undefined
}

// Walks up from the picked folder to the nearest ancestor whose derived data root has no
// whitespace. Bounded by the container rules above, so a volume named "My Passport" yields no
// suggestion rather than "/Volumes". Skips an ancestor that would point back at the current root.
const suggestSpaceFreeParent = (
  parent: string,
  currentDataRoot: string
): DataRootSuggestion | undefined => {
  let candidate = dirname(resolve(parent))
  for (let hops = 0; hops < 32; hops += 1) {
    const up = dirname(candidate)
    if (candidate === up) return undefined
    if (isContainerDirectory(candidate)) return undefined
    if (!/\s/.test(candidate)) {
      const dataRoot = dataRootForPicked(candidate)
      if (!samePath(dataRoot, resolve(currentDataRoot))) return { parent: candidate, dataRoot }
    }
    candidate = up
  }
  return undefined
}

// Classifies a candidate data root against the current one. `parent` is a directory the user
// picked; the app derives the data root from it (`dataRootForPicked`) rather than
// letting the user point directly at the data root itself. Never throws: any unexpected fs error
// (missing dir, permission denied) is mapped to an 'invalid' result with a user-facing message.
export const classifyDataRoot = async (
  parent: string,
  currentDataRoot: string,
  deps: ClassifyDataRootDeps = {}
): Promise<ClassifyResult> => {
  const resolvedParent = resolve(parent)
  const current = resolve(currentDataRoot)
  const target = dataRootForPicked(parent)

  // Reject control characters on every platform (near-impossible from the OS picker, but the New
  // location field also accepts typed input). Spaces are handled per-platform below: allowed on
  // Windows (profile paths routinely contain them, e.g. C:\Users\John Doe, and it has no shebangs),
  // but rejected on macOS/Linux where a spaced path breaks conda/venv console scripts. Non-ASCII
  // letters (accented, CJK) are allowed everywhere.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(target)) {
    return {
      kind: 'invalid',
      error: 'Choose a folder whose path has no control characters.'
    }
  }

  if (samePath(target, current)) {
    return { kind: 'invalid', error: 'The new location is the same as the current one.' }
  }
  if (isPathInsideOrEqual(current, target)) {
    return { kind: 'invalid', error: 'Choose a location outside the current data folder.' }
  }

  // On macOS/Linux, a spaced path can break conda/venv: Unix shebang lines (#!/path/bin/python)
  // can't contain a space, so pip/conda console scripts become unrunnable. Unlike the rest of this
  // module's warnings-that-don't-block, this is a hard rejection there. Windows has no shebangs and
  // routinely has spaced profile paths (C:\Users\John Doe), so spaces are allowed there.
  // The rejection carries WHY (`blocked`) plus a way out when one exists: the nearest space-free
  // ancestor (`suggestion`, e.g. the drive root above a folder whose own name carries the space) or
  // the disk whose name holds the space (`spacedVolume`) — a hard "no" with no next step left a
  // Chinese-language user staring at a disabled button, on an exFAT drive whose folder was only
  // named with a trailing space.
  if (process.platform !== 'win32' && /\s/.test(target)) {
    const volume = spacedVolumeName(resolvedParent)
    const suggestion = suggestSpaceFreeParent(resolvedParent, current)
    return {
      kind: 'invalid',
      error:
        "Choose a folder whose path has no spaces — Python or R environments can't run reliably from a spaced path on macOS or Linux.",
      blocked: 'spaced-path',
      ...(volume === undefined ? {} : { spacedVolume: volume }),
      ...(suggestion === undefined ? {} : { suggestion })
    }
  }

  // Windows' MAX_PATH (260 chars) applies to the full path of every file the app creates, not just
  // the root itself — a root that already eats most of the budget leaves no room for anything nested
  // under artifacts/notebooks/runtime. Reject early, before any fs access, so the failure is a clear
  // upfront message instead of a cryptic ENAMETOOLONG mid-migration or mid-notebook-run.
  if (process.platform === 'win32') {
    const windowsNestedReserve =
      WINDOWS_ENV_PREFIX_RESERVE + maxManagedEnvRelativePath(currentDataRoot)
    if (target.length + windowsNestedReserve > WINDOWS_MAX_USABLE_PATH) {
      return {
        kind: 'invalid',
        error:
          "This location's path is too long for Windows. Choose a folder closer to the drive root so your files stay within Windows' 260-character path limit."
      }
    }
  }

  try {
    const info = await stat(resolvedParent)

    if (!info.isDirectory()) {
      return { kind: 'invalid', error: 'The selected folder does not exist.' }
    }
  } catch {
    return { kind: 'invalid', error: 'The selected folder does not exist.' }
  }

  // Probing here surfaces TCC-denied, read-only, and out-of-space cases up front with a clear
  // message, before any migration starts (rather than failing mid-copy with a cryptic error).
  const canWrite = deps.canWrite ?? defaultCanWrite
  if (!(await canWrite(resolvedParent))) {
    return {
      kind: 'invalid',
      error:
        "PureScience can't write to this folder. Make sure you have permission to it — on macOS, grant access when prompted, or pick a folder inside your home directory."
    }
  }

  // Look one level into the existing target to classify it (design §21.5). Classify by USER data
  // only (MIGRATED_DIRS = artifacts/notebooks/uploads/workspaces) — `runtime/` is rebuildable,
  // NOT user data, so it is ignored entirely: it counts neither as "our data" (→ adopt) nor as
  // foreign content (→ invalid). Without this, a leftover runtime/ (e.g. after a prior move that
  // excludes runtime) would make a data-less folder look adoptable and silently switch to an empty
  // workspace.
  //   - contains any migrated user-data dir -> adopt (looks like our data; recovery/reuse).
  //     "Any", not "all": a real data folder can lack some (no uploads yet, etc.).
  //   - empty, OR holds only runtime/ -> move: safe to populate.
  //   - has other non-data content (foreign files/dirs) -> invalid: a folder that merely shares the
  //     name; adopting would show an empty workspace and populating would pollute the user's dir.
  try {
    const targetStat = await stat(target)
    if (!targetStat.isDirectory()) {
      return { kind: 'invalid', error: 'The selected folder is not usable.' }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { kind: 'move' }
    return { kind: 'invalid', error: 'The selected folder is not usable.' }
  }

  let entries: Dirent[]
  try {
    entries = await readdir(target, { withFileTypes: true })
  } catch {
    return { kind: 'invalid', error: 'The selected folder is not usable.' }
  }

  // A marker means this folder is an in-progress/uncommitted staging copy from a migration that never
  // finished (e.g. a crash). Never adopt it — that would bypass the commit gate and switch to a possibly
  // incomplete snapshot — and never populate over it; the user must finish or discard that move first.
  if (entries.some((entry) => entry.name === MIGRATION_MARKER_FILENAME)) {
    // The marker carries the move's own state, so the caller can offer to finish or discard it —
    // including after a restart, when nothing is left in memory. An unreadable marker still counts as
    // unfinished (default 'copying'): the folder is not usable, and only discarding is safe.
    const marker = await readMigrationMarker(target)
    return {
      kind: 'invalid',
      error:
        'This folder holds an unfinished data move. Finish or discard that move before using it here.',
      unfinishedMove: { status: marker?.status ?? 'copying' }
    }
  }

  const looksLikeOurData = entries.some(
    (entry) => entry.isDirectory() && (MIGRATED_DIRS as readonly string[]).includes(entry.name)
  )
  if (looksLikeOurData) return { kind: 'adopt' }

  // runtime/ doesn't count as content: a folder holding only runtime (or nothing) is treated as empty.
  const meaningfulEntries = entries.filter((entry) => entry.name !== 'runtime')
  if (meaningfulEntries.length === 0) return { kind: 'move' }

  return {
    kind: 'invalid',
    error: 'A different folder named PureScience already exists here. Choose another location.'
  }
}

// The MOVE gate for the copy-in migration engine: ok only for a target classified 'move'. A
// target that already contains our data is no longer silently treated as invalid - it is the
// adopt case (see classifyDataRoot/storage:inspect-data-root) - but the engine itself must still
// never copy into a non-empty target, so it keeps its own rejection message here.
export const validateNewDataRoot = async (
  parent: string,
  currentDataRoot: string
): Promise<ValidateResult> => {
  const result = await classifyDataRoot(parent, currentDataRoot)

  if (result.kind === 'move') return { ok: true }
  if (result.kind === 'adopt') {
    return {
      ok: false,
      error: 'The selected folder already contains PureScience data. Pick an empty folder.'
    }
  }

  return { ok: false, error: result.error ?? 'The selected folder is not usable.' }
}

// A post-move `setDataRoot` failure is distinguishable from an ordinary migration failure: the
// data already lives at the target, so the caller needs a different recovery message and must not
// treat this like a retryable pre-move failure.
export type MigrationOutcome =
  MigrationResult | { ok: false; error: string; switchoverFailed: true }

// runtime/ is not copied wholesale (env prefixes and mutable inventory-cache keys bake absolute
// paths), but its pkgs cache IS relocatable inert data — copied so envs can be rebuilt offline at the
// new root from their exported locks. Immutable Environment manifests are copied separately because
// Notebook and Artifact provenance reference them by checksum. Nested paths are intentional:
// copyAndVerify mirrors `from/<dir>` → `to/<dir>`.
const RUNTIME_PKGS_DIR = join('runtime', 'pkgs')
export const RUNTIME_ENVIRONMENT_MANIFESTS_DIR = join(
  'runtime',
  'provenance',
  'environment-manifests'
)
const RUNTIME_ENVIRONMENT_INVENTORY_DIR = join('runtime', 'provenance', 'environment-inventory')
// The SQLite authority stays under the fixed config root. Keep the filename exported for migration
// validation/tests, but never put it in the relocatable data-root copy/delete set.
export const PROJECT_DATABASE_FILE = 'purescience.db'
const BASE_MIGRATION_DIRS = [...MIGRATED_DIRS, RUNTIME_ENVIRONMENT_MANIFESTS_DIR]

const defaultValidateProvenanceState = (dataRoot: string): Promise<StaleProvenanceEvidence[]> =>
  // Stale evidence is collected structurally at the production call site (not only logged inside the
  // validator) so a later step can hand it to the migration result and show it to the user.
  (async () => {
    const stale: StaleProvenanceEvidence[] = []
    await validateProvenanceMigrationState(dataRoot, resolveConfigRoot(), (evidence) => {
      console.warn('[provenance] stale evidence', evidence)
      stale.push(evidence)
    })
    return stale
  })()

type MigrationInventory = NonNullable<MigrationMarker['inventory']>

const sameInventory = (left: MigrationInventory, right: MigrationInventory): boolean =>
  left.fileCount === right.fileCount &&
  left.totalBytes === right.totalBytes &&
  left.digest === right.digest &&
  left.dirs.length === right.dirs.length &&
  left.dirs.every((dir, index) => dir === right.dirs[index])

type MigrationCopyDeps = {
  currentDataRoot: string
  logger?: Logger
  diagnosticCorrelationId?: string
  runtime: { disconnect: () => Promise<unknown> }
  // Return ignored (awaited only), so kept as Promise<unknown> — mirrors runtime.disconnect above and
  // stays compatible with both the real service (now returns { reaped }) and void test fakes.
  notebook: { shutdownAll: () => Promise<unknown> }
  // Releases the shared SQLite authority connection before migration validation opens its dedicated
  // checkpoint client. Injectable so ordering remains testable without module-level state.
  disconnectProjectDb?: () => Promise<void>
  // Exports each conda env under the old runtime to an @EXPLICIT lock at the new root (offline
  // reconstruction bundle). Returns the env names preserved; [] when nothing could be exported.
  // Injectable/optional so tests and non-notebook contexts skip it. Best-effort (must not throw).
  exportRuntimeLocks?: (fromDataRoot: string, toDataRoot: string) => Promise<string[]>
  // Injectable for tests; defaults to the real ./data-migration engine function.
  copyAndVerify?: (opts: {
    from: string
    to: string
    dirs: string[]
    signal: AbortSignal
    onProgress: (p: MigrationProgress) => void
    forceCopy?: boolean
  }) => Promise<MigrationResult>
  // Returns stale-but-intact evidence (older builds wrote it) when the implementation reports any; `void`
  // stays acceptable so injected test doubles keep working.
  validateProvenanceState?: (root: string) => Promise<StaleProvenanceEvidence[] | void>
}

type MigrationCommitDeps = {
  currentDataRoot: string
  logger?: Logger
  diagnosticCorrelationId?: string
  setDataRoot: (path: string) => Promise<void>
  // Marker token the IPC layer captured when THIS session's copy completed. Commit refuses unless the
  // on-disk marker still carries the same token, so a stale/foreign copy can never be committed.
  expectedToken: string
  // Injectable for tests; defaults to the real ./data-migration engine function.
  deleteSources?: (
    from: string,
    dirs: string[],
    onProgress?: (p: MigrationProgress) => void
  ) => Promise<{ deleted: string[]; failed: { dir: string; error: string }[] }>
  // Returns stale-but-intact evidence (older builds wrote it) when the implementation reports any; `void`
  // stays acceptable so injected test doubles keep working.
  validateProvenanceState?: (root: string) => Promise<StaleProvenanceEvidence[] | void>
}

// PHASE 1 (copy): validate the move parent -> interrupt running writers -> copy+verify the migrated
// dirs into `<parent>/PureScience`. NOTHING is committed here — no setDataRoot, no delete. The old
// root and settings.dataRoot are left fully intact, so this phase is entirely reversible: on
// success the new root holds a verified copy the caller can either commit (commitDataRootSwitch) or
// throw away (the caller rm's the target). On failure/cancel the partial target is rolled back by
// copyAndVerify. Never throws (validation + interrupt are wrapped; copyAndVerify never rejects).
export const runDataRootMigration = async (
  deps: MigrationCopyDeps,
  parent: string,
  runOpts: {
    signal: AbortSignal
    onProgress: (p: MigrationProgress) => void
    onVerified?: (staged: { token: string; target: string }) => void
  }
): Promise<MigrationResult> => {
  const operation = startDiagnosticOperation(deps.logger ?? createLogger('storage:migration'), {
    operation: 'data-root-copy',
    fields: { mode: 'move', correlationId: deps.diagnosticCorrelationId }
  })
  operation.phase('validate-target')
  const validation = await validateNewDataRoot(parent, deps.currentDataRoot)

  if (!validation.ok) {
    operation.fail(new Error(validation.error))
    return { ok: false, error: validation.error }
  }

  const target = dataRootForPicked(parent)

  // Stamp a 'copying' marker into the staging dir BEFORE any bytes are copied. Its presence makes a
  // half-copied target unmistakably "not committed": computeDefaultDataRoot skips a marker-bearing
  // homeDefault, and the commit gate refuses anything that isn't marked 'verified'.
  const marker: MigrationMarker = {
    version: 1,
    token: newToken(),
    source: deps.currentDataRoot,
    target,
    createdAt: Date.now(),
    status: 'copying'
  }
  operation.phase('prepare-staging')
  try {
    await mkdir(target, { recursive: true })
    // A runtime-only destination is a valid move target and may be residue from an earlier location.
    // Drop only its path-keyed mutable Environment cache before staging; keep relocatable packages,
    // exported locks, and every other rebuildable runtime file intact.
    await rm(join(target, RUNTIME_ENVIRONMENT_INVENTORY_DIR), { recursive: true, force: true })
    await writeMigrationMarker(target, marker)
  } catch (err) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(err)
    return { ok: false, error: 'Could not prepare the new data location. Please try again.' }
  }

  // Freeze in-flight writers before copying. If either interrupt fails we must NOT copy an unfrozen
  // tree — a surviving write would land outside the snapshot and be lost on the commit's delete — so
  // clean up the staging dir and abort rather than swallow the failure and press on.
  operation.phase('pause-writers')
  try {
    await deps.runtime.disconnect()
    await deps.notebook.shutdownAll()
    await (deps.disconnectProjectDb ?? disconnectProjectDbClient)()
    await waitForDataRootWriters()
  } catch (err) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(err)
    return {
      ok: false,
      error: 'Could not pause running work to copy your data safely. Please try again in a moment.'
    }
  }

  const validateProvenanceState = deps.validateProvenanceState ?? defaultValidateProvenanceState
  operation.phase('validate-source')
  try {
    await validateProvenanceState(deps.currentDataRoot)
  } catch (error) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(error)
    return {
      ok: false,
      error: `Could not verify provenance data: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  // Preserve the runtime: export each env to an offline @EXPLICIT lock at the new root, then copy the
  // (relocatable) pkgs cache alongside the user data so the envs can be rebuilt offline there. Both
  // are best-effort — a failure just leaves the new root to re-provision defaults, never blocks the
  // user-data copy. pkgs is copied only when at least one env was actually preserved.
  operation.phase('preserve-runtime')
  let preservedEnvs: string[] = []
  let runtimePreservationDegraded = false
  if (deps.exportRuntimeLocks) {
    try {
      preservedEnvs = await deps.exportRuntimeLocks(deps.currentDataRoot, target)
    } catch {
      runtimePreservationDegraded = true
    }
  }
  const migrateDirs =
    preservedEnvs.length > 0 ? [...BASE_MIGRATION_DIRS, RUNTIME_PKGS_DIR] : [...BASE_MIGRATION_DIRS]

  const doCopyAndVerify = deps.copyAndVerify ?? copyAndVerify
  let result: MigrationResult
  operation.phase('copy')
  const progressMilestones = new Set<number>()
  const reportProgress = (progress: MigrationProgress): void => {
    runOpts.onProgress(progress)
    if (!Number.isFinite(progress.copiedBytes) || !Number.isFinite(progress.totalBytes)) return
    const percent =
      progress.totalBytes <= 0
        ? 0
        : Math.max(0, Math.min(100, Math.floor((progress.copiedBytes / progress.totalBytes) * 100)))
    for (const milestone of [0, 25, 50, 75, 100]) {
      if (milestone > percent || progressMilestones.has(milestone)) continue
      progressMilestones.add(milestone)
      operation.phase('copy', {
        progressPhase: progress.phase,
        progressPercent: milestone,
        copiedBytes: Math.max(0, progress.copiedBytes),
        totalBytes: Math.max(0, progress.totalBytes)
      })
    }
  }
  try {
    result = await doCopyAndVerify({
      from: deps.currentDataRoot,
      to: target,
      dirs: migrateDirs,
      signal: runOpts.signal,
      onProgress: reportProgress
    })
  } catch (err) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(err)
    return { ok: false, error: 'Could not copy your data. Please try again.' }
  }

  if (!result.ok) {
    // Remove the whole staging dir we created (marker + anything copyAndVerify's rollback missed) so a
    // half-baked, marker-less folder can never later be mistaken for a committed data root. Safe: a
    // 'move' target only ever holds our copy plus at most a rebuildable runtime/, never user data.
    let stagingCleanupDegraded = false
    await rm(target, { recursive: true, force: true }).catch(() => {
      stagingCleanupDegraded = true
    })
    if (result.cancelled) {
      operation.cancel({ cancelRequested: true, stagingCleanupDegraded })
    } else {
      operation.fail(new Error(result.error), { stagingCleanupDegraded })
    }
    return result
  }

  if (runOpts.signal.aborted) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.cancel({ cancelRequested: true })
    return { ok: false, error: 'migration cancelled', cancelled: true }
  }

  operation.phase('verify-target')
  // Stale-but-intact evidence found in the copied root. Collected here (not only in the commit) because
  // the copy is what the completion screen reports on, so this is the outcome the user actually sees.
  const staleEvidence: StaleProvenanceEvidence[] = []
  try {
    staleEvidence.push(...((await validateProvenanceState(target)) ?? []))
  } catch (error) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(error)
    return {
      ok: false,
      error: `Could not verify provenance data: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  // Record what was staged and promote the marker to 'verified' — the only state the commit gate accepts.
  let inventory
  try {
    inventory = await scanInventory(target, migrateDirs)
  } catch (err) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(err)
    return { ok: false, error: 'Could not verify the copied data. Please run the move again.' }
  }
  if (runOpts.signal.aborted) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.cancel({ cancelRequested: true })
    return { ok: false, error: 'migration cancelled', cancelled: true }
  }
  try {
    await writeMigrationMarker(target, {
      ...marker,
      status: 'verified',
      migratedDirs: migrateDirs,
      inventory
    })
    runOpts.onVerified?.({ token: marker.token, target })
  } catch (err) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined)
    operation.fail(err)
    return { ok: false, error: 'Could not finalize the copied data. Please run the move again.' }
  }
  operation.complete({
    preservedEnvironmentCount: preservedEnvs.length,
    runtimePreservationDegraded,
    fileCount: inventory.fileCount,
    totalBytes: inventory.totalBytes
  })
  return staleEvidence.length > 0 ? { ...result, staleEvidence } : result
}

// PHASE 2 (commit): flip settings.dataRoot to the (already-copied, verified) new root, THEN delete
// the old root's migrated dirs. Order is load-bearing: setDataRoot is an atomic write, and once it
// succeeds the new root is canonical — so an interruption during the (possibly slow) delete only
// leaves harmless leftovers at the now-orphan old root, never data loss. Doing it the other way
// (delete then setDataRoot) could strand data if it crashed in between. The caller invokes this from
// the user's "Restart now" click and relaunches on { ok: true }. A setDataRoot failure is surfaced
// as switchoverFailed (copy still intact at the new root; old root untouched, app still usable).
export const commitDataRootSwitch = async (
  deps: MigrationCommitDeps,
  parent: string
): Promise<MigrationOutcome> => {
  const operation = startDiagnosticOperation(deps.logger ?? createLogger('storage:migration'), {
    operation: 'data-root-commit',
    fields: { mode: 'move', correlationId: deps.diagnosticCorrelationId }
  })
  const failResult = <T extends { ok: false; error: string }>(result: T): T => {
    operation.fail(new Error(result.error))
    return result
  }
  const target = dataRootForPicked(parent)

  // Commit gate: only ever promote a fully-staged copy whose marker matches THIS exact source→target
  // pair. This blocks committing a half-copied dir (crash mid-copy), a stale marker from an earlier
  // aborted move, or a copy staged against a different current root — any of which could delete the
  // wrong data on the delete step below.
  // Stale-but-intact evidence reported by validation. Attached to the outcome only when non-empty, so
  // existing exact-equality assertions on { ok: true } keep holding.
  const staleEvidence: StaleProvenanceEvidence[] = []

  operation.phase('recheck-inventory')
  const marker = await readMigrationMarker(target)
  if (!marker || marker.status !== 'verified') {
    return failResult({ ok: false, error: 'No completed migration copy was found to commit.' })
  }
  if (!samePath(marker.source, deps.currentDataRoot)) {
    return failResult({
      ok: false,
      error: 'The staged copy does not match your current data location.'
    })
  }
  if (!samePath(marker.target, target)) {
    return failResult({ ok: false, error: 'The staged copy is for a different destination.' })
  }
  if (!deps.expectedToken || marker.token !== deps.expectedToken) {
    return failResult({
      ok: false,
      error: 'The staged copy is from a different migration attempt.'
    })
  }
  if (!marker.inventory) {
    return failResult({ ok: false, error: 'The staged copy has no verified inventory.' })
  }

  const migratedDirs = marker.migratedDirs ?? [...MIGRATED_DIRS]
  const requiredPaths = [RUNTIME_ENVIRONMENT_MANIFESTS_DIR].filter((path) =>
    existsSync(join(deps.currentDataRoot, path))
  )
  if (requiredPaths.some((path) => !migratedDirs.includes(path))) {
    return failResult({
      ok: false,
      error: 'The staged copy does not include all required provenance data. Run the move again.'
    })
  }
  let inventories: [MigrationInventory, MigrationInventory]
  try {
    inventories = await Promise.all([
      scanInventory(deps.currentDataRoot, migratedDirs),
      scanInventory(target, migratedDirs)
    ])
  } catch (err) {
    operation.fail(err)
    return { ok: false, error: 'Could not recheck the copied data. Run the move again.' }
  }
  const [sourceInventory, targetInventory] = inventories
  if (
    !sameInventory(marker.inventory, sourceInventory) ||
    !sameInventory(marker.inventory, targetInventory)
  ) {
    return failResult({
      ok: false,
      error: 'The staged copy changed after verification. Run the move again.'
    })
  }

  const validateProvenanceState = deps.validateProvenanceState ?? defaultValidateProvenanceState
  operation.phase('validate-provenance')
  try {
    // Both roots are checked against the same fixed config-root SQLite authority. Run them in
    // sequence so two FULL WAL checkpoints cannot contend with each other and manufacture a busy
    // failure while the application is otherwise quiescent.
    staleEvidence.push(...((await validateProvenanceState(deps.currentDataRoot)) ?? []))
    staleEvidence.push(...((await validateProvenanceState(target)) ?? []))
  } catch (error) {
    operation.fail(error)
    return {
      ok: false,
      error: `Could not verify provenance data: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  operation.phase('persist-pointer')
  try {
    await deps.setDataRoot(target)
  } catch (err) {
    // Leave the marker in place: the copy stays a discardable staging dir the user can retry or throw
    // away, exactly as before the failed switch.
    operation.fail(err, { switchoverFailed: true })
    return {
      ok: false,
      error: `Your data was copied to ${target}, but the app could not finish switching over. Please try again; your current data is untouched.`,
      switchoverFailed: true
    }
  }

  // The pointer is now committed, so the target is the live root and should carry NO marker. Removal is
  // best-effort: the switch already succeeded, so a failure here must NOT fail the commit — that would
  // leave settings pointing at the new root while this process still used the old one (split brain). A
  // leftover marker is benign: discardStagedCopy refuses the live root, and computeDefaultDataRoot only
  // consults it for a legacy fallback the committed settings.dataRoot overrides anyway.
  operation.phase('cleanup-source')
  let cleanupDegraded = false
  try {
    await removeMigrationMarker(target)
  } catch {
    cleanupDegraded = true
  }

  // Clean up the old runtime too, but ONLY when the new root holds a reconstructable bundle (exported
  // env locks + the copied pkgs cache) — then the user's envs rebuild offline there and the old
  // runtime is safe to drop. Without that bundle the old runtime is left intact (orphaned, no data
  // loss) rather than deleting an un-preserved environment.
  const newRuntime = join(target, 'runtime')
  const runtimePreserved =
    existsSync(join(newRuntime, 'envs.lock')) && existsSync(join(newRuntime, 'pkgs'))
  const dirsToDelete = runtimePreserved ? [...MIGRATED_DIRS, 'runtime'] : migratedDirs

  const doDeleteSources = deps.deleteSources ?? deleteSources
  let deleteResult: Awaited<ReturnType<NonNullable<MigrationCommitDeps['deleteSources']>>>
  try {
    deleteResult = await doDeleteSources(deps.currentDataRoot, dirsToDelete)
  } catch (error) {
    operation.fail(error)
    throw error
  }
  if (deleteResult.failed.length > 0) {
    cleanupDegraded = true
  }

  operation.complete({
    cleanupDegraded,
    cleanupFailureCount: deleteResult.failed.length
  })
  return staleEvidence.length > 0 ? { ok: true, staleEvidence } : { ok: true }
}

// Throws away an uncommitted staged copy at `<parent>/PureScience` (the user chose "Keep current
// location" on the done stage). Refuses unless the target is genuinely a staging copy for the current
// root — never the live data location, and only when a marker confirms this source→target pair — so a
// misrouted parent can never rm the folder the app is actively using.
/**
 * The staged copy a picked folder holds, read from the marker ON DISK rather than from this process's
 * memory. That is what makes an unfinished move resolvable after a restart: the marker carries the same
 * source→target→token the commit and discard gates already check, so resuming is not a second, weaker
 * path. A marker describing a different source or target is a different move, and is refused.
 */
export const readStagedMoveAt = async (
  parent: string,
  currentDataRoot: string
): Promise<{ status: 'copying' | 'verified'; token: string; target: string } | undefined> => {
  const target = dataRootForPicked(parent)
  const marker = await readMigrationMarker(target)
  if (!marker) return undefined
  if (!samePath(marker.source, currentDataRoot)) return undefined
  if (!samePath(marker.target, target)) return undefined
  return { status: marker.status, token: marker.token, target: marker.target }
}

// Codes Windows uses to say "a handle still holds this file". POSIX lets an open file be unlinked, so this
// only ever fires there for permission problems — either way the answer is the same: the lock is short,
// try again, and if it persists say which file is held instead of failing on a raw fs error.
const LOCKED_FILE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

/**
 * Removes a staged copy, waiting out the short-lived handle Windows puts on a file it just read.
 *
 * The staged copy was verified by opening it (its SQLite file included). On Windows an open handle makes
 * `unlink` fail with EBUSY, which used to surface as a raw filesystem error from the discard button — the
 * removal never happened and nothing said why. A few attempts, a second apart, cover the close; the last
 * failure is reported with the code so a real lock is diagnosable.
 */
export const removeStagedCopy = async (
  target: string,
  options: { attempts?: number; delayMs?: number; remove?: (path: string) => Promise<void> } = {}
): Promise<void> => {
  const attempts = options.attempts ?? 4
  const delayMs = options.delayMs ?? 250
  const remove = options.remove ?? ((path: string) => rm(path, { recursive: true, force: true }))
  for (let attempt = 1; ; attempt += 1) {
    try {
      await remove(target)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (!LOCKED_FILE_CODES.has(code) || attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
    }
  }
}

export const discardStagedCopy = async (
  deps: { currentDataRoot: string; expectedToken: string },
  parent: string
): Promise<{ ok: boolean; error?: string }> => {
  const target = dataRootForPicked(parent)

  if (isPathInsideOrEqual(deps.currentDataRoot, target)) {
    return { ok: false, error: 'Refused: target is the current data location.' }
  }

  const marker = await readMigrationMarker(target)
  if (
    !marker ||
    marker.status !== 'verified' ||
    !samePath(marker.target, target) ||
    !samePath(marker.source, deps.currentDataRoot) ||
    !deps.expectedToken ||
    marker.token !== deps.expectedToken
  ) {
    // status must be 'verified' (never delete a dir mid-copy) and the token must match this session's
    // staged copy — a stale renderer call for another/earlier path is refused rather than obeyed.
    return { ok: false, error: 'Refused: not a completed, matching staged copy.' }
  }

  try {
    await removeStagedCopy(target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    return {
      ok: false,
      error: `Could not remove the staged copy${code ? ` (${code})` : ''}: ${
        error instanceof Error ? error.message : String(error)
      }`
    }
  }
  return { ok: true }
}
