import { app } from 'electron'
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'
import { autoUpdater, CancellationToken } from 'electron-updater'

import { APP } from '../../shared/app-config'
import { formatBytes, type UpdateStatus } from '../../shared/update'
import { startDiagnosticOperation, type DiagnosticOperation } from '../diagnostics/operation'
import { diagnosticErrorFields, type Logger } from '../logger'
import { DEFAULT_DOWNLOAD_STALL_MS } from '../net/resilient-download'
import { createUpdateCacheMaintenance, type InstallMarkerWriter } from './cache-maintenance'
import { fetchManifest } from './manifest'
import { describeUpdateFailureReason } from './failure-reason'
import { describeInstallGateRefusal, type InstallGate, type UpdateStrategy } from './strategy'
import type { ApplicationEventMap } from '../application-events'
import { broadcastToRenderers } from '../renderer-broadcast'
import { markApplicationShutdownTrigger } from '../application-shutdown-trigger'

type UpdateBroadcast = <Channel extends 'update:status' | 'update:progress'>(
  channel: Channel,
  payload: ApplicationEventMap[Channel]
) => void

const NOOP_LOGGER: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {}
}

// The slice of electron-updater's CancellationToken we drive: pass it to downloadUpdate() so the
// in-flight HTTP download can be aborted, and read `cancelled` to distinguish a user cancel from a
// real download failure.
export interface MinimalCancellationToken {
  readonly cancelled: boolean
  cancel(): void
}

// Structural subset of electron-updater's autoUpdater we depend on, so tests can inject a fake without
// pulling a real Electron runtime.
export interface MinimalAutoUpdater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: string, listener: (...args: unknown[]) => void): unknown
  checkForUpdates(): Promise<unknown>
  // Set at runtime for the GitHub retry: the packaged app's feed comes from app-update.yml, which this
  // replaces when that feed cannot be reached.
  setFeedURL?(config: unknown): void
  downloadUpdate(cancellationToken?: MinimalCancellationToken): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export type ElectronUpdaterDeps = {
  updater?: MinimalAutoUpdater
  currentVersion?: string
  platform?: NodeJS.Platform
  arch?: string
  broadcast?: UpdateBroadcast
  // Factory for the per-download cancellation token; defaults to electron-updater's CancellationToken.
  // Injectable so tests can drive cancel() without the real class.
  createCancellationToken?: () => MinimalCancellationToken
  // CDN manifest the release notes are read from (same version.json the installer flow uses).
  // Injectable for tests; defaults to the public stable manifest.
  fetchImpl?: typeof fetch
  manifestUrl?: string
  // Pre-install backend-shutdown gate, fixed when the strategy is constructed.
  installGate?: InstallGate
  // U3: records the install handoff in electron-updater's cache directory so the next launch (the new
  // version) can prove the install landed and purge the downloaded package. Injectable; the default
  // resolves the packaged app-update.yml, and is inert when there is no Electron runtime (unit tests).
  updateCache?: InstallMarkerWriter
  // Diagnostics sink for update lifecycle operations; defaults to a no-op so unit tests stay quiet.
  log?: Logger
  // Marks the app lifecycle handoff immediately before quitAndInstall. Injectable for tests.
  markUpdateShutdown?: () => () => void
  // 3.3：装之前先把退路备好（备份安装目录 + 标记 + 独立监管进程）。返回 false = 备份没做成，
  // 这次更新**不进行** —— 装一个坏了没退路的版本，比不更新更糟。
  prepareRollback?: (fromVersion: string, toVersion: string) => boolean
  // How long the provider query may stay unanswered before the check reports a named failure instead of
  // keeping the UI in `checking` forever (electron-updater has no timeout of its own). Injectable for tests.
  checkBudgetMs?: number
  // Applies the GitHub Releases feed to the updater, used as a one-shot retry when the configured feed
  // cannot be reached. Injectable so tests can drive the retry without electron-updater.
  applyGithubFeed?: () => void | Promise<void>
  // How long the transfer may go without a new byte before it is stopped and named a stall. Defaults to
  // the installer download path's number so the two paths cannot disagree; injectable for tests.
  downloadStallMs?: number
  // How many transfer attempts one download() may spend. Two by default: a stalled transfer costs the
  // user nothing but the stalled window when the app restarts it for them, while more attempts would
  // hide a network that is genuinely down behind a dialog that keeps promising progress.
  downloadAttempts?: number
  // True when an x64 process is running under Rosetta 2 on Apple Silicon; false when definitively not;
  // undefined when the probe could not determine it. Electron-updater detects this via
  // sysctl.proc_translated and selects the arm64 artifact, so we must match that to show the correct
  // pre-download size. When undefined, the strategy omits size rather than risking the wrong arch.
  isRosetta?: () => boolean | undefined
}

// Detects whether an x64 process is running under Rosetta 2 on Apple Silicon. Electron-updater's
// MacUpdater.filterFilesForArch uses the same sysctl key to pick the arm64 entry, so we must match
// it to show the correct pre-download size. Prefers Electron's app.runningUnderARM64Translation — a
// definitive boolean — when available; falls back to sysctl only when the Electron property is absent
// (e.g. test without Electron). Returns undefined only when the sysctl fallback is inconclusive.
const defaultIsRosetta = (): boolean | undefined => {
  try {
    // Electron's property is a definitive boolean — return it directly without falling through.
    if (typeof app?.runningUnderARM64Translation === 'boolean') {
      return app.runningUnderARM64Translation
    }
  } catch {
    // app not available (test without Electron)
  }
  try {
    const result = spawnSync('sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' })
    const value = result.stdout?.trim()
    if (value === '1') return true
    if (value === '0') return false
  } catch {
    // sysctl failed — can't determine
  }
  return undefined
}

// Default broadcast pushes to every live window (mirrors service.ts). Never runs in unit tests, which
// inject their own broadcast.
const defaultBroadcast: UpdateBroadcast = (channel, payload) =>
  broadcastToRenderers(channel, payload)

// Coerce electron-updater's releaseNotes (string | {note}[] | null) to a plain string for the dialog.
const notesToString = (notes: unknown): string => {
  if (typeof notes === 'string') return notes
  if (Array.isArray(notes)) {
    return notes
      .map((n) =>
        n && typeof n === 'object' && 'note' in n ? String((n as { note: unknown }).note) : ''
      )
      .join('\n')
  }
  return ''
}

// A file entry in electron-updater's UpdateInfo.files array.
type UpdateFeedFile = { url?: string; size?: number }

// The file extension electron-updater downloads for each platform (the auto-update artifact, not the
// CDN manifest's installer entry): ZIP on macOS, NSIS .exe on Windows, AppImage on Linux.
const PLATFORM_ARTIFACT_EXT: Record<string, string> = {
  darwin: '.zip',
  win32: '.exe',
  linux: '.AppImage'
}

// Architecture tokens that appear in electron-updater artifact filenames for each platform.
const PLATFORM_ARCH_TOKENS: Record<string, string[]> = {
  darwin: ['arm64', 'x64'],
  win32: ['x64', 'arm64'],
  linux: ['x64', 'arm64']
}

// Extracts the auto-update artifact size from the updater feed's files list. Matches both the platform's
// expected extension AND the current architecture token (e.g. `-arm64` or `-x64` in the URL), because
// production feeds carry per-arch entries (macOS latest-mac.yml lists both arm64 and x64 ZIPs). When
// multiple files match (ambiguous), returns undefined rather than risking the wrong size.
const extractArtifactSize = (
  files: UpdateFeedFile[] | undefined,
  platform: NodeJS.Platform,
  arch: string
): number | undefined => {
  if (!files || files.length === 0) return undefined
  const targetExt = PLATFORM_ARTIFACT_EXT[platform]
  if (!targetExt) return files.find((f) => f.size != null)?.size
  const archToken = PLATFORM_ARCH_TOKENS[platform]?.find((token) => arch.includes(token))
  if (archToken) {
    // Match both extension and arch token — the exact artifact electron-updater will download.
    const matches = files.filter(
      (f) => f.size != null && f.url?.endsWith(targetExt) && f.url?.includes(archToken)
    )
    if (matches.length === 1) return matches[0].size
    // Ambiguous (0 or 2+ matches) — don't risk showing the wrong size.
    if (matches.length > 1) return undefined
  }
  // No arch token to disambiguate (or no matching file): fall back to a single unambiguous extension match.
  const extMatches = files.filter((f) => f.size != null && f.url?.endsWith(targetExt))
  if (extMatches.length === 1) return extMatches[0].size
  // Still ambiguous or no extension match: try any file with a size, but only if there's exactly one.
  const sized = files.filter((f) => f.size != null)
  if (sized.length === 1) return sized[0].size
  return undefined
}

// electron-updater refuses to check when the app is unpackaged and has no dev update config. That is a
// build-configuration state, not an unreachable feed, so it must not trigger the GitHub retry.
// A provider request that never settles leaves the whole check pending: measured on a macOS runner, the
// app's own startup check sat at phase `query-provider` with elapsedMs=0 and had still not answered two
// minutes later, so the window kept saying "checking" and the drill could only report "nothing came back".
// electron-updater has no timeout of its own, so the budget lives here.
const DEFAULT_CHECK_BUDGET_MS = 20_000

// One transfer, plus one restart after a stall. Bounded on purpose: the second attempt gives a flaky
// link the chance the 38-minute silent stream never had, and stopping at two keeps a network that is
// really down from turning the dialog into a progress bar that never finishes.
const DEFAULT_DOWNLOAD_ATTEMPTS = 2

// A transfer that died mid-stream can be restarted by the same budget above: the socket was reset, the
// network changed under it, or the socket timed out — none of those says anything about the bytes, so a
// second attempt on a fresh connection is a real second chance. Field reading that set this list (2.32.0,
// three failed `update-download` operations in the app's own log): one was `connection-reset` after 53
// minutes, and the other two were stalls, which the stall watchdog now stops at 60 s. Two categories are
// deliberately absent — `dns`/`connection-refused`, where a restart in 0 ms cannot fix an unreachable
// feed, and the catch-all `network`, which the classifier also hands to ECONNREFUSED and ENETUNREACH, so
// retrying it would retry a configuration failure as if it were a socket death.
export const RETRYABLE_TRANSFER_FAILURES: readonly string[] = [
  'connection-reset',
  'network-changed',
  'network-timeout'
]

export const isRetryableTransferFailure = (category: string): boolean =>
  RETRYABLE_TRANSFER_FAILURES.includes(category)

// All the bytes arrived and then the file was gone. electron-updater verifies the artifact it just
// wrote, so an `ENOENT` at that point means something outside this process removed it (a cache cleaner,
// a system sweep, a disk that filled and got emptied) — not that the feed or the network is wrong, and
// not that the configuration is. A fresh attempt is the only thing that can fix it, and the bytes that
// already arrived cannot be reused (electron-updater deletes its temp file on failure).
//
// Field reading (installed 3.1.1, 2026-12-10): `update-download` reported `downloadedBytes: 296870891`
// of `296870891` after `transfer=719991ms`, then failed with `errorCategory: not-found`. The retry budget
// was 2 and went unspent, because `not-found` reads like a broken path; the user re-ran the download by
// hand two hours later and it finished. Progress is what separates the two shapes: an `ENOENT` before a
// single byte is a path that does not exist (retrying it just wastes the budget), while one after bytes
// arrived is an artifact that vanished under a working transfer.
const LOST_ARTIFACT_CATEGORY = 'not-found'

export const lostArtifactAfterProgress = (
  category: string,
  sample: { bytes: number } | undefined
): boolean => category === LOST_ARTIFACT_CATEGORY && (sample?.bytes ?? 0) > 0

// The diagnosable part of a missing-file failure, without the path. `missingFile` is the basename only:
// the row has to answer "which file disappeared" in the next real-machine reading, and a home directory
// in the log answers that no better than `temp-PureScience-3.2.0-arm64-mac.zip` does.
export const vanishedArtifactFields = (
  error: unknown
): { errorCode?: string; missingFile?: string } => {
  try {
    if (typeof error !== 'object' || error === null) return {}
    const code = (error as { code?: unknown }).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return {}
    const path = (error as { path?: unknown }).path
    if (typeof path !== 'string' || path === '') return { errorCode: code }
    return { errorCode: code, missingFile: basename(path) }
  } catch {
    return {}
  }
}

class UpdateCheckTimeout extends Error {
  constructor(budgetMs: number) {
    super(`The update check did not answer within ${budgetMs} ms`)
    this.name = 'UpdateCheckTimeout'
  }
}

// The last thing the transfer told us: how many bytes arrived, out of how many, and when the newest one
// landed. Used for both the stall sentence and the suffix on any other transfer failure.
export type DownloadSample = { bytes: number; total: number; stalledMs: number }

// A transfer that stopped producing bytes and one that is merely slow are indistinguishable in the status
// object until a number is put on them: the field log carried a 2,283 s `update-download` that ended as
// `network` and never said how far it got, so nobody could tell a dead socket from a 296 MB file on a slow
// line — and the dialog sat in `downloading` for the whole 38 minutes. electron-updater owns its own HTTP
// download and has no stall budget, so an interrupted stream waits for the socket to error or waits
// forever. This applies the same rule (and the same number) the installer download path already uses —
// no new byte for DEFAULT_DOWNLOAD_STALL_MS means stalled — and says where it stopped.
export const describeDownloadStall = (sample: DownloadSample): string => {
  const seconds = Math.max(1, Math.round(sample.stalledMs / 1000))
  const reached =
    sample.bytes > 0
      ? sample.total > 0
        ? ` — it had reached ${formatBytes(sample.bytes)} of ${formatBytes(sample.total)} (${Math.min(99, Math.round((sample.bytes / sample.total) * 100))}%)`
        : ` — it had received ${formatBytes(sample.bytes)}`
      : ''
  return `The update download received no data for ${seconds} s${reached}. Nothing was installed; retry when the connection is back.`
}

// A transfer that failed for another reason still owes the reader its progress: "the connection was
// reset" after 2 MB and after 290 MB are different problems for the user to react to.
export const withDownloadProgress = (message: string, sample: DownloadSample): string => {
  if (sample.bytes <= 0) return message
  const reached =
    sample.total > 0
      ? `${formatBytes(sample.bytes)} of ${formatBytes(sample.total)}`
      : formatBytes(sample.bytes)
  return `${message} (stopped at ${reached})`
}

const NO_FEED_CONFIGURED = /not packed|dev update config|dev-app-update/i

// In-place auto-update strategy: wraps electron-updater for true download + restart on win/linux and
// on signed stable macOS (Squirrel.Mac). Emits the same UpdateStatus shape as UpdateService, always
// stamped applyKind:'restart'. Opt-in: autoDownload and autoInstallOnAppQuit are disabled so nothing
// downloads/installs without a user action.
export class ElectronUpdaterStrategy implements UpdateStrategy {
  private readonly updater: MinimalAutoUpdater
  private readonly currentVersion: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly broadcast: UpdateBroadcast
  private readonly fetchImpl?: typeof fetch
  private readonly manifestUrl: string
  private readonly checkBudgetMs: number
  private readonly log: Logger
  private readonly createCancellationToken: () => MinimalCancellationToken
  // The token for the current download, held so cancel() can abort it. Cleared once download() settles.
  private downloadToken?: MinimalCancellationToken
  // The current download()'s lifecycle promise, resolved only after the underlying downloadUpdate has
  // fully settled. A retry awaits this so it never reuses electron-updater's still-live downloadPromise
  // (which ignores a fresh token — see AppUpdater.downloadUpdate) or races an aborted download's cleanup.
  private downloadLifecycle?: Promise<void>
  // Monotonic id per started download; the finally only clears downloadLifecycle when it is still the
  // latest, so an older (drained) download can't clear a newer one's lifecycle.
  private downloadGeneration = 0
  private downloadOperation?: DiagnosticOperation
  // Newest byte count the transfer reported, and when it landed. The stall watchdog is re-armed on every
  // progress event, so it measures "no new data", never "slow overall".
  private downloadSample?: { bytes: number; total: number; at: number }
  private downloadStallTimer?: ReturnType<typeof setTimeout>
  // Set when the watchdog (not the socket) ended the transfer, so the catch path cannot overwrite the
  // stall sentence with the abort's own message.
  private downloadStallFailure?: Error
  private readonly downloadStallMs: number
  // What the attempt currently in flight wants a stall to mean (retry vs name the failure). Kept here so a
  // progress event can re-arm the watchdog without knowing which attempt armed it.
  private downloadStallHandler?: () => void
  // Transfer attempts one download() may spend (see DEFAULT_DOWNLOAD_ATTEMPTS).
  private readonly downloadAttempts: number
  private status: UpdateStatus
  private applying = false
  private installerStarted = false
  private pendingInstallRollback?: () => void
  // In-flight manifest notes fetch for the current update, awaited by check() so the returned
  // status reflects the hydrated notes.
  private notesHydration?: Promise<void>
  // Pre-install backend-shutdown gate, owned immutably for the strategy lifetime.
  private readonly installGate?: InstallGate
  // Owner of the electron-updater cache bookkeeping (U3): records the handoff, and lets the startup
  // sweep purge the package once the install demonstrably landed.
  private readonly updateCache: InstallMarkerWriter
  private readonly markUpdateShutdown: () => () => void
  private readonly prepareRollback:
    ((fromVersion: string, toVersion: string) => boolean) | undefined
  private readonly applyGithubFeed: () => void | Promise<void>
  // Whether a GitHub retry is even possible: the real autoUpdater can switch feeds, while a test double
  // or a stripped-down updater may not expose setFeedURL.
  private readonly canSwitchFeed: boolean
  // One retry per strategy lifetime is enough: the configured feed and the GitHub feed carry the same
  // artifacts, so if both are unreachable the network (not the feed choice) is the problem and a
  // repeated retry would only delay the error the user needs to see.
  private feedFallbackUsed = false

  constructor(deps: ElectronUpdaterDeps = {}) {
    this.updater = deps.updater ?? (autoUpdater as unknown as MinimalAutoUpdater)
    this.currentVersion = deps.currentVersion ?? app?.getVersion?.() ?? '0.0.0'
    this.platform = deps.platform ?? process.platform
    // Resolve the effective arch: an x64 app under Rosetta on Apple Silicon downloads the arm64
    // artifact (electron-updater does the same), so promote x64 → arm64 to match the correct size.
    const rawArch = deps.arch ?? process.arch
    let arch = rawArch
    if (this.platform === 'darwin' && rawArch === 'x64') {
      const rosetta = (deps.isRosetta ?? defaultIsRosetta)()
      if (rosetta === true) {
        arch = 'arm64'
      } else if (rosetta === undefined) {
        // Can't determine Rosetta status — electron-updater might still pick arm64. Blank the arch
        // token so extractArtifactSize sees a multi-arch feed as ambiguous and omits the size.
        arch = ''
      }
    }
    this.arch = arch
    this.broadcast = deps.broadcast ?? defaultBroadcast
    this.fetchImpl = deps.fetchImpl
    this.checkBudgetMs = deps.checkBudgetMs ?? DEFAULT_CHECK_BUDGET_MS
    this.downloadStallMs = deps.downloadStallMs ?? DEFAULT_DOWNLOAD_STALL_MS
    this.downloadAttempts = Math.max(
      1,
      Math.floor(deps.downloadAttempts ?? DEFAULT_DOWNLOAD_ATTEMPTS)
    )
    this.manifestUrl = deps.manifestUrl ?? APP.update.manifestUrl
    this.log = deps.log ?? NOOP_LOGGER
    this.createCancellationToken = deps.createCancellationToken ?? (() => new CancellationToken())
    this.installGate = deps.installGate
    // A default instance keeps `apply()` self-contained: it writes the "install pending" marker for the
    // version handed to the installer, which the next launch's sweep reads to decide the purge.
    this.updateCache = deps.updateCache ?? createUpdateCacheMaintenance({ log: this.log })
    this.markUpdateShutdown =
      deps.markUpdateShutdown ?? (() => markApplicationShutdownTrigger('update'))
    this.prepareRollback = deps.prepareRollback
    this.applyGithubFeed =
      deps.applyGithubFeed ??
      (() =>
        this.updater.setFeedURL?.({
          provider: 'github',
          owner: APP.githubOwner,
          repo: APP.githubRepo
        }))
    this.canSwitchFeed =
      deps.applyGithubFeed !== undefined || typeof this.updater.setFeedURL === 'function'
    this.status = { state: 'idle', current: this.currentVersion, applyKind: 'restart' }

    this.updater.autoDownload = false
    this.updater.autoInstallOnAppQuit = false
    this.subscribe()
  }

  private subscribe(): void {
    this.updater.on('checking-for-update', () => this.setStatus({ state: 'checking' }))
    this.updater.on('update-available', (info) => {
      const i = info as { version?: string; releaseNotes?: unknown; files?: UpdateFeedFile[] }
      const totalBytes = extractArtifactSize(i.files, this.platform, this.arch)
      this.setStatus({
        state: 'available',
        latest: i.version,
        notes: notesToString(i.releaseNotes),
        ...(totalBytes != null ? { totalBytes } : {})
      })
      // electron-updater's *.yml feed carries no release notes, so the dialog would only get a
      // GitHub link. Hydrate the notes from the CDN manifest (the same version.json the installer
      // flow reads) so the "What's new" section renders in-app.
      if (i.version) this.notesHydration = this.hydrateNotes(i.version)
    })
    this.updater.on('update-not-available', (info) => {
      const i = info as { version?: string }
      this.setStatus({ state: 'up-to-date', latest: i.version })
    })
    this.updater.on('download-progress', (p) => {
      const info = p as {
        percent?: number
        transferred?: number
        total?: number
        bytesPerSecond?: number
      }
      const percent = Math.round(info.percent ?? 0)
      const transferred = info.transferred ?? this.status.downloadedBytes ?? 0
      // Preserve the known artifact size when the event lacks a usable total, so a progress
      // event omitting it can't clobber the size extracted at check time with 0.
      const total = info.total || this.status.totalBytes || 0
      // electron-updater's own progress events only ever describe the attempt in flight, so they are all
      // attempt 0; a restart this strategy performs is announced separately as `restarting` (see
      // download()) and this phase then carries the new attempt's bytes.
      this.broadcast('update:progress', {
        phase: 'downloading',
        percent,
        transferred,
        total,
        bytesPerSecond: info.bytesPerSecond ?? 0,
        attempt: 0
      })
      this.setStatus({
        ...this.status,
        state: 'downloading',
        progress: percent,
        downloadedBytes: transferred,
        totalBytes: total
      })
      // A byte arrived: the gap the watchdog measures starts over. Only while a download this strategy
      // owns is in flight — a late event from an abandoned transfer must not resurrect the timer.
      this.downloadSample = { bytes: transferred, total, at: Date.now() }
      this.rearmDownloadStall()
    })
    this.updater.on('update-downloaded', () => {
      this.setStatus({ ...this.status, state: 'ready', progress: 100 })
    })
    this.updater.on('error', (err) => {
      if (this.applying && !this.installerStarted) return
      if (this.installerStarted) {
        this.pendingInstallRollback?.()
        this.pendingInstallRollback = undefined
        const operation = startDiagnosticOperation(this.log, {
          operation: 'update-installer',
          fields: { strategy: 'in-place' }
        })
        operation.phase('handoff')
        operation.fail(err, { result: 'error' })
      }
      this.applying = false
      this.installerStarted = false
      this.setStatus({
        ...this.status,
        state: 'error',
        error: err instanceof Error ? err.message : 'Update error',
        errorReason: describeUpdateFailureReason(err)
      })
    })
  }

  // Always re-stamps current + applyKind so every broadcast status is self-consistent regardless of
  // which event produced it.
  private setStatus(partial: Partial<UpdateStatus>): void {
    if (this.applying && partial.state !== 'applying') return
    this.status = {
      ...partial,
      state: partial.state ?? this.status.state,
      current: this.currentVersion,
      applyKind: 'restart'
    }
    this.broadcast('update:status', this.status)
  }

  getStatus(): UpdateStatus {
    return this.status
  }

  // Fetch the CDN manifest and, when it matches the offered update and actually carries notes,
  // merge them into the current status. Any failure (network, parse, version drift) leaves the
  // GitHub-link fallback in place — notes are best-effort and never block the update.
  private async hydrateNotes(version: string): Promise<void> {
    try {
      const manifest = await fetchManifest(this.manifestUrl, this.fetchImpl)
      if (manifest.version === version && manifest.notes && this.status.latest === version) {
        this.setStatus({ ...this.status, notes: manifest.notes })
      }
    } catch {
      // Keep the fallback that links out to the GitHub release.
    }
  }

  async check(): Promise<UpdateStatus> {
    if (this.applying) return this.status
    const operation = startDiagnosticOperation(this.log, {
      operation: 'update-check',
      fields: { strategy: 'in-place' }
    })
    operation.phase('query-provider')
    try {
      await this.queryProvider()
    } catch (error) {
      if (error instanceof UpdateCheckTimeout) {
        // A timeout is not "the feed was unreachable", so the GitHub retry would only spend a second
        // budget on the same silence. Name what happened and let the user retry by hand.
        this.setStatus({ state: 'error', error: error.message, errorReason: 'timeout' })
        operation.fail(error, { result: 'timeout' })
        await this.notesHydration
        return this.status
      }
      // The configured feed comes from app-update.yml and points at the CDN mirror, whose publish job is
      // a manual dispatch. A missing mirror must not cost the installed base its update prompt: the same
      // artifacts are published to GitHub Releases, so retry there once before reporting a failure.
      const recovered = await this.retryOnGithubFeed(operation, error)
      if (!recovered) {
        this.setStatus({
          state: 'error',
          error: error instanceof Error ? error.message : 'Update check failed',
          errorReason: describeUpdateFailureReason(error)
        })
        operation.fail(error, { result: 'error' })
      }
    }
    // Wait for the notes fetch triggered by update-available so the returned status carries them.
    await this.notesHydration
    if (this.status.state === 'error') {
      operation.fail(new Error('Updater check failed'), { result: 'error' })
    } else {
      operation.complete({ result: this.status.state })
    }
    return this.status
  }

  // The provider query with a budget. `checkForUpdates()` is raced rather than wrapped: electron-updater
  // cannot be cancelled, so the promise it returns keeps running after we stop waiting for it — the caller
  // gets a named failure instead of an indefinitely pending check.
  private async queryProvider(): Promise<void> {
    let timer: NodeJS.Timeout | undefined
    const budget = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new UpdateCheckTimeout(this.checkBudgetMs)),
        this.checkBudgetMs
      )
    })
    try {
      await Promise.race([this.updater.checkForUpdates(), budget])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  // Retries the check once against the GitHub Releases feed, returning true when that produced a status
  // the user can act on. Skips the retry when electron-updater has no feed at all (an unpackaged build
  // without a dev update config — a build-configuration state, not an unreachable feed) and keeps the
  // FIRST error when the retry fails too: it names the feed this install is actually configured against.
  private async retryOnGithubFeed(
    operation: DiagnosticOperation,
    error: unknown
  ): Promise<boolean> {
    if (this.feedFallbackUsed || !this.canSwitchFeed) return false
    const message = error instanceof Error ? error.message : String(error)
    if (NO_FEED_CONFIGURED.test(message)) return false
    this.feedFallbackUsed = true
    try {
      await this.applyGithubFeed()
      operation.phase('query-provider-github')
      await this.updater.checkForUpdates()
      this.log.info('update: configured feed unreachable, retried on the GitHub feed')
      return true
    } catch {
      return false
    }
  }

  // Re-arms the transfer's stall watchdog: it fires when no new byte has arrived for downloadStallMs.
  // Called when the transfer starts and again on every progress event, so the budget always measures the
  // gap since the newest byte rather than total elapsed time (a slow-but-moving 296 MB download must not
  // be killed; a dead socket must not wait forever).
  //
  // The timer only decides that the transfer stopped; what that means is the caller's `onExpire`: the
  // last attempt names the failure on the status and the diagnostic line, while an attempt that still has
  // a retry left must not flash an error the app clears by itself a moment later.
  private armDownloadStall(token: MinimalCancellationToken, onExpire: () => void): void {
    this.disarmDownloadStall()
    this.downloadStallHandler = onExpire
    this.downloadStallTimer = setTimeout(() => {
      this.downloadStallTimer = undefined
      if (token.cancelled) return
      const sample = this.downloadSample
      const error = new Error(
        describeDownloadStall({
          bytes: sample?.bytes ?? 0,
          total: sample?.total ?? 0,
          stalledMs: this.downloadStallMs
        })
      )
      error.name = 'UpdateDownloadStall'
      // The classifier reads `code`: without one the line would say `errorCategory: "object"`, which is the
      // classifier falling through, not a category. A transfer that received nothing is a timeout.
      ;(error as { code?: string }).code = 'ETIMEDOUT'
      this.downloadStallFailure = error
      // Report first, then abort. The status broadcast is what the dialog renders, and the operation line
      // carries the byte counts; a stream that ignores the token must not also swallow the reason.
      onExpire()
      token.cancel()
    }, this.downloadStallMs)
    // A pending transfer must not keep the process alive after the window closes.
    this.downloadStallTimer.unref?.()
  }

  // Re-arms with the newest byte's timestamp, keeping whatever the current attempt decided a stall means.
  // Only while a download this strategy owns is in flight — a late event from an abandoned transfer must
  // not resurrect the timer.
  private rearmDownloadStall(): void {
    const token = this.downloadToken
    const handler = this.downloadStallHandler
    if (!token || !handler) return
    this.armDownloadStall(token, handler)
  }

  private disarmDownloadStall(): void {
    if (!this.downloadStallTimer) return
    clearTimeout(this.downloadStallTimer)
    this.downloadStallTimer = undefined
  }

  async download(): Promise<UpdateStatus> {
    // An active download is in flight; ignore repeat clicks / concurrent renderers. Starting a second
    // would overwrite downloadToken and orphan the first (cancel() could no longer stop it). This guard
    // and the token claim below are synchronous so a racing download()/cancel() sees a consistent slot.
    if (this.applying || this.downloadToken) return this.status

    const operation = startDiagnosticOperation(this.log, {
      operation: 'update-download',
      fields: { strategy: 'in-place' }
    })
    this.downloadOperation = operation

    // A just-cancelled download may still be settling: cancel() returns before electron-updater's
    // underlying downloadPromise rejects. downloadUpdate() reuses that live promise and ignores a fresh
    // token while it exists (see AppUpdater.downloadUpdate), so a retry must first drain it. Capture it
    // and await it INSIDE the new lifecycle — awaiting here (before claiming the token) would defer a
    // microtask and let a concurrent download() slip past the guard.
    const previous = this.downloadLifecycle
    const generation = ++this.downloadGeneration
    const token = this.createCancellationToken()
    this.downloadToken = token
    this.downloadStallFailure = undefined
    this.downloadSample = {
      bytes: this.status.downloadedBytes ?? 0,
      total: this.status.totalBytes ?? 0,
      at: Date.now()
    }
    this.setStatus({ ...this.status, state: 'downloading', progress: 0, downloadedBytes: 0 })

    const lifecycle = (async () => {
      let activeToken = token
      try {
        // Let the prior cancelled download's promise clear (and its cleanup finish) before starting.
        // Swallow its outcome — it is owned by its own lifecycle.
        if (previous) {
          operation.phase('wait-for-previous')
          await previous.catch(() => {})
        }
        // A cancel() during the drain means never start this download.
        if (activeToken.cancelled) return
        const attempts = this.downloadAttempts
        for (let attempt = 1; ; attempt++) {
          if (activeToken.cancelled) return
          this.downloadStallFailure = undefined
          // The stall window measures the gap since the newest byte of THIS attempt: a restart starts with
          // none, so taking the previous attempt's count would arm the watchdog on a stale timestamp.
          this.downloadSample = {
            bytes: attempt === 1 ? (this.status.downloadedBytes ?? 0) : 0,
            total: this.status.totalBytes ?? 0,
            at: Date.now()
          }
          operation.phase(attempt === 1 ? 'transfer' : 'transfer-restart')
          if (attempt > 1) {
            // electron-updater deletes its temp file on any failure (AppUpdater.executeDownload calls
            // removeFileIfAny), so this attempt starts from zero. Say that, rather than reusing the
            // installer path's "resuming", which really does continue with a Range request.
            this.broadcast('update:progress', {
              phase: 'restarting',
              transferred: 0,
              total: this.status.totalBytes,
              percent: 0,
              bytesPerSecond: 0,
              // Same meaning as the installer path's: how many retries have already been spent.
              attempt: attempt - 1
            })
            this.setStatus({
              ...this.status,
              state: 'downloading',
              progress: 0,
              downloadedBytes: 0,
              error: undefined
            })
          }
          this.armDownloadStall(activeToken, () => {
            const sample = this.downloadSample
            if (attempt < attempts) {
              // Retryable: name it in the log (the next real-machine reading has to show the retries
              // happened) and let the loop restart the transfer. No status error — the dialog keeps
              // showing the restarting line instead of an error the app is about to clear.
              this.log.warn('update download stalled; restarting the transfer', {
                attempt,
                attempts,
                stalledMs: this.downloadStallMs,
                downloadedBytes: sample?.bytes ?? 0,
                totalBytes: sample?.total ?? 0
              })
              return
            }
            const stall = this.downloadStallFailure ?? new Error('The update download stalled')
            this.setStatus({ ...this.status, state: 'error', error: stall.message })
            this.downloadOperation?.fail(stall, {
              result: 'error',
              reason: 'stalled',
              stalledMs: this.downloadStallMs,
              downloadedBytes: sample?.bytes ?? 0,
              totalBytes: sample?.total ?? 0,
              ...(attempts > 1 ? { attempts, attemptsUsed: attempt } : {})
            })
          })
          try {
            await this.updater.downloadUpdate(activeToken)
            if (this.status.state === 'error') {
              operation.fail(new Error('Updater download failed'), { result: 'error' })
            } else {
              operation.complete({ result: this.status.state })
            }
            return
          } catch (error) {
            const stall = this.downloadStallFailure
            this.disarmDownloadStall()
            if (stall && attempt < attempts) {
              // Fresh token so cancel() can stop the attempt that is about to start. electron-updater has
              // already rejected (and dropped its promise and temp file) by the time we get here.
              activeToken = this.createCancellationToken()
              this.downloadToken = activeToken
              continue
            }
            if (stall) return
            // A user cancel rejects downloadUpdate too; cancel() has already reset the status to
            // 'available', so leave it untouched here.
            if (activeToken.cancelled) return
            // Same budget as a stall, for the failures a fresh socket can actually fix (see
            // RETRYABLE_TRANSFER_FAILURES). Named in the log so the next real-machine reading can show the
            // restart happened instead of inferring it from a shorter failure.
            if (attempt < attempts) {
              const failureCategory = diagnosticErrorFields(error).errorCategory
              const failedSample = this.downloadSample
              const lostArtifact = lostArtifactAfterProgress(failureCategory, failedSample)
              if (isRetryableTransferFailure(failureCategory) || lostArtifact) {
                this.log.warn(
                  lostArtifact
                    ? 'update download lost its artifact after the transfer finished; restarting it'
                    : 'update download failed mid-transfer; restarting the transfer',
                  {
                    attempt,
                    attempts,
                    errorCategory: failureCategory,
                    downloadedBytes: failedSample?.bytes ?? 0,
                    totalBytes: failedSample?.total ?? 0,
                    lastProgressAgoMs: failedSample ? Date.now() - failedSample.at : 0,
                    ...vanishedArtifactFields(error)
                  }
                )
                activeToken = this.createCancellationToken()
                this.downloadToken = activeToken
                continue
              }
            }
            const sample = this.downloadSample
            const message = error instanceof Error ? error.message : 'Download failed'
            this.setStatus({
              state: 'error',
              error: withDownloadProgress(message, {
                bytes: sample?.bytes ?? 0,
                total: sample?.total ?? 0,
                stalledMs: sample ? Date.now() - sample.at : 0
              }),
              errorReason: describeUpdateFailureReason(error)
            })
            operation.fail(error, {
              result: 'error',
              downloadedBytes: sample?.bytes ?? 0,
              totalBytes: sample?.total ?? 0,
              lastProgressAgoMs: sample ? Date.now() - sample.at : 0,
              // Only meaningful once a restart was spent: without it a failed line after a restart reads
              // exactly like a first-attempt failure.
              ...(attempts > 1 && attempt > 1 ? { attempts, attemptsUsed: attempt } : {}),
              // Which file went missing, when that is what failed — a 12-minute transfer that ends in
              // `not-found` cannot be diagnosed from the category alone.
              ...vanishedArtifactFields(error)
            })
            return
          }
        }
      } catch (error) {
        // Anything thrown outside the per-attempt handling (draining the previous lifecycle, a reporter):
        // surface it once and never let the lifecycle reject, which would poison the next download()'s drain.
        if (!activeToken.cancelled) {
          const sample = this.downloadSample
          const message = error instanceof Error ? error.message : 'Download failed'
          this.setStatus({
            state: 'error',
            error: withDownloadProgress(message, {
              bytes: sample?.bytes ?? 0,
              total: sample?.total ?? 0,
              stalledMs: sample ? Date.now() - sample.at : 0
            }),
            errorReason: describeUpdateFailureReason(error)
          })
          operation.fail(error, { result: 'error' })
        }
      } finally {
        this.disarmDownloadStall()
        this.downloadStallFailure = undefined
        this.downloadStallHandler = undefined
        if (this.downloadToken === activeToken) this.downloadToken = undefined
        if (this.downloadOperation === operation) this.downloadOperation = undefined
      }
    })()
    this.downloadLifecycle = lifecycle
    try {
      await lifecycle
    } finally {
      if (this.downloadGeneration === generation) this.downloadLifecycle = undefined
    }
    return this.status
  }

  // Aborts the in-flight electron-updater download by cancelling its token and resets the status to
  // 'available' so the UI leaves the downloading state. Does not clear downloadLifecycle: the next
  // download() awaits it so it never reuses the still-settling (cancelled) downloadPromise. No-op when
  // nothing is downloading.
  async cancel(): Promise<UpdateStatus> {
    if (this.applying) return this.status
    // A user cancel is not a stall: stop the watchdog before the token so the abort's rejection is read as
    // "cancelled" (status back to available) rather than reported as a named transfer failure.
    this.disarmDownloadStall()
    this.downloadToken?.cancel()
    this.downloadToken = undefined
    if (this.status.state === 'downloading') {
      this.setStatus({ ...this.status, state: 'available', progress: undefined })
    }
    this.downloadOperation?.cancel({ reason: 'user' })
    return this.status
  }

  // Triggered by the user's "Restart to update" click once the download is ready. On Windows,
  // isSilent=true bypasses the assisted NSIS wizard and isForceRunAfter=true relaunches into the new
  // version. Other updaters ignore isSilent.
  async apply(): Promise<UpdateStatus> {
    // Claim the update synchronously so repeat clicks or concurrent renderers cannot start a second
    // teardown/install. The broadcast also gives the renderer immediate feedback during the shutdown
    // gate, which can take up to 15 seconds on Windows.
    if (this.applying) return this.status
    this.applying = true
    this.installerStarted = false
    this.setStatus({ ...this.status, state: 'applying' })

    const operation = startDiagnosticOperation(this.log, {
      operation: 'update-apply',
      fields: { strategy: 'in-place' }
    })

    // Stop the agent + notebook process trees BEFORE handing off to the installer. Its uninstall step
    // deletes the running app's files, and on Windows an executable/DLL still mapped by a background
    // child (agent CLI, python kernel, conda) is locked — the classic "Failed to uninstall old
    // application files" error. If the teardown is degraded (budget elapsed, or taskkill fell back and
    // may have left grandchildren), refuse the install rather than fail mid-uninstall: the gate is
    // non-latching, so the app stays usable and the user can retry (fewer live processes next time).
    if (this.installGate) {
      operation.phase('install-gate')
      let readiness: Awaited<ReturnType<InstallGate>>
      try {
        readiness = await this.installGate()
      } catch (error) {
        this.log.error('update install gate failed', error)
        this.applying = false
        this.setStatus({
          ...this.status,
          state: 'error',
          // Named cause, not a silent no-op: the teardown itself threw, so nothing was replaced.
          error:
            'The background-process teardown failed, so the update was not installed. Please try again.'
        })
        operation.fail(error, { result: 'error' })
        return this.status
      }
      if (!this.applying) {
        operation.cancel({ reason: 'apply-interrupted' })
        return this.status
      }
      if (!readiness.completed || !readiness.reaped) {
        // The refusal names the cause AND the backend whose teardown was incomplete (see
        // describeInstallGateRefusal) — a silent refusal was issue #17's U2 complaint.
        const refusal = describeInstallGateRefusal(readiness)
        this.log.error('update install gate refused', {
          reason: refusal.reason,
          readiness
        })
        this.applying = false
        this.setStatus({ ...this.status, state: 'error', error: refusal.message })
        operation.fail(new Error('Install gate refused'), {
          reason: refusal.reason,
          gateCompleted: readiness.completed,
          processTreesReaped: readiness.reaped,
          gateStepRuntime: readiness.steps?.runtime ?? 'unknown',
          gateStepNotebook: readiness.steps?.notebook ?? 'unknown'
        })
        return this.status
      }
      this.log.info('update install gate cleared; proceeding to quitAndInstall')
    }

    operation.phase('install')
    // U3: record the version being handed to the installer INSIDE electron-updater's cache directory.
    // The next launch (the new version) compares it with its own version: only when the running version
    // is at least this one has the install demonstrably landed, and only then is the downloaded package
    // purged. Best-effort — a marker write must never block an install the user already asked for; a
    // missing marker costs the cleanup, never the install.
    await this.updateCache.markInstallPending(this.status.latest ?? this.currentVersion)
    // 退路优先于安装：备份失败就不装。这一步不写进 installGate（那是「能不能装」的判定），
    // 而是「装了能不能退」——两者都不是可选项。
    const toVersion = this.status.latest ?? this.currentVersion
    if (this.prepareRollback && !this.prepareRollback(this.currentVersion, toVersion)) {
      await this.updateCache.clearInstallPending()
      this.applying = false
      this.installerStarted = false
      this.setStatus({
        ...this.status,
        state: 'error',
        error:
          'Update cancelled: the current installation could not be backed up, so a failed update could not be rolled back.'
      })
      return this.status
    }

    const rollbackTrigger = this.markUpdateShutdown()
    this.pendingInstallRollback = rollbackTrigger
    this.installerStarted = true
    try {
      this.updater.quitAndInstall(true, true)
    } catch (error) {
      rollbackTrigger()
      // The handoff never started, so no install is pending: drop the claim the marker just made.
      await this.updateCache.clearInstallPending()
      this.pendingInstallRollback = undefined
      this.applying = false
      this.installerStarted = false
      this.setStatus({
        ...this.status,
        state: 'error',
        error: error instanceof Error ? error.message : 'Could not start the update installer.',
        errorReason: describeUpdateFailureReason(error)
      })
      operation.fail(error, { result: 'error' })
      return this.status
    }
    operation.complete({ result: 'handoff-requested' })
    return this.status
  }
}
