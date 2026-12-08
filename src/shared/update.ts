// Cross-process update types and pure helpers. No Electron/Node I/O so both main and renderer import it.

export type PlatformDownload = { url: string; size: number; sha256: string }

export type UpdateManifest = {
  version: string
  releaseDate: string
  // Release notes: a plain string (legacy) or { zh, en } keyed by interface language.
  notes: string | Record<string, string>
  downloads: Record<string, PlatformDownload>
}

export type UpdateState =
  'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'applying' | 'error'

// Why an update failed, in a closed vocabulary the interface can translate.
//
// The status carries two strings on purpose and they answer different questions:
//   * `error` keeps the raw sentence the updater produced (`read ECONNRESET`, `net::ERR_NAME_NOT_RESOLVED`).
//     It is what a reader needs to report a failure, and it is deliberately kept OUT of the log — see
//     `UpdateManifestError`'s note in main.
//   * `errorReason` says which of a handful of things happened, so the dialog can put a sentence in the
//     reader's own language in front of that detail instead of leading with an internal token.
// Closed on both sides: main classifies into these literals (or leaves the field off), and the renderer
// has one dictionary key per literal — no free text crosses the boundary.
export type UpdateFailureReason =
  | 'dns'
  | 'offline'
  | 'network-changed'
  | 'timeout'
  | 'refused'
  | 'reset'
  | 'tls'
  | 'http'
  // The bytes arrived but did not match the digest the manifest pins. Distinct from every transport
  // reason above: the network was fine, and the file was refused — telling the reader "unknown cause"
  // here hides the one fact they need (nothing was installed).
  | 'integrity'
  | 'unknown'

// The single status the main process broadcasts and the renderer store mirrors.
export type UpdateStatus = {
  state: UpdateState
  current: string
  latest?: string
  notes?: string | Record<string, string>
  download?: PlatformDownload
  progress?: number // 0-100 while downloading
  downloadedBytes?: number // bytes received so far while downloading
  totalBytes?: number // total installer size in bytes
  // Full progress detail (speed/ETA/reconnect) mirrored from the last update:progress broadcast so
  // the dialog can render the shared DownloadProgressLine.
  downloadProgress?: import('./download-progress').DownloadProgress
  localPath?: string // set when state === 'ready'
  error?: string
  // Set when main could name the cause; absent for failures main already phrases as a sentence
  // (install-gate refusals, a failed rollback backup) and for callers that never classified.
  errorReason?: UpdateFailureReason
  // How the renderer applies a ready update: open the downloaded installer (mac manual reinstall) or
  // restart into an in-place electron-updater install (win/linux). Set by the active strategy.
  applyKind?: 'installer' | 'restart'
}

// DownloadProgress now lives in download-progress.ts as a superset (adds phase/bytesPerSecond/
// etaSeconds/attempt). Re-exported here so existing importers of this module keep working.
export type { DownloadProgress } from './download-progress'

export type AppInfo = { name: string; version: string; copyright: string }

// Numeric dotted-version compare. Missing components count as 0, so '1.0' === '1.0.0'. Non-numeric
// components (e.g. pre-release tags) degrade to 0 — adequate for the simple x.y.z release manifest.
export const compareVersions = (a: string, b: string): -1 | 0 | 1 => {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

export const isNewer = (latest: string, current: string): boolean =>
  compareVersions(latest, current) > 0

// Maps the host to its manifest download key. Linux prefers the deb; selectDownload falls back to
// the AppImage when the deb is absent.
export const platformDownloadKey = (platform: NodeJS.Platform, arch: string): string | null => {
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
  if (platform === 'win32') return 'win-x64'
  if (platform === 'linux') return 'linux-x64-deb'
  return null
}

export const selectDownload = (
  manifest: UpdateManifest,
  platform: NodeJS.Platform,
  arch: string
): PlatformDownload | null => {
  const key = platformDownloadKey(platform, arch)
  if (key && manifest.downloads[key]) return manifest.downloads[key]
  if (platform === 'linux' && manifest.downloads['linux-x64-appimage']) {
    return manifest.downloads['linux-x64-appimage']
  }
  return null
}

// Formats a byte count into a human-readable string (e.g. 1234567 → "1.2 MB"). Uses 1024-based
// binary units, matching the convention most desktop OSes show for file/download sizes.
//
// `locale` (an i18n language id, e.g. 'de') only changes the DECIMAL SEPARATOR — "1.5 MB" vs
// "1,5 MB" — because that is all a reader notices differ. Omitted, the historical dot form is kept so
// every existing caller (main process logs, progress lines) is unchanged.
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'] as const

const formatByteValue = (value: number, locale: string | undefined, digits: number): string => {
  if (!locale) return value.toFixed(digits)
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  }).format(value)
}

export const formatBytes = (bytes: number, locale?: string): string => {
  if (bytes < 1024) return `${bytes} B`
  let value = bytes
  let unitIndex = 0
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${formatByteValue(value, locale, 1)} ${BYTE_UNITS[unitIndex]}`
}
