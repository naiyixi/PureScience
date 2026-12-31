// Failure classification for a routine tick, so the settings card can name the cause instead of
// printing a bare error string the reader has to decode (S5-B, plan §S5 item 2).
//
// Deliberately a pure function on the recorded `RoutineTickResult.error` text: the scheduler records
// whatever sentence the dispatcher threw (`Owning session no longer exists.`, provider errors such as
// `402 Insufficient Balance`, fetch timeouts, ENOENT on a removed working folder). The classifier only
// picks which short label names the cause; the original sentence stays available as the detail.

export type RoutineFailureKind =
  'session' | 'balance' | 'timeout' | 'directory' | 'rateLimit' | 'auth' | 'network' | 'unknown'

const PATTERNS: ReadonlyArray<readonly [Exclude<RoutineFailureKind, 'unknown'>, RegExp]> = [
  // Ordered widest-to-narrowest is not the rule here: each pattern names a distinct cause, so order
  // only matters where two could match the same sentence (e.g. a 402 that also says "rate limit").
  ['session', /owning session|session (no longer|not) (exists|found)|session not found/i],
  [
    'balance',
    /insufficient balance|insufficient_quota|quota (exceeded|exhausted)|余额不足|额度不足/i
  ],
  ['rateLimit', /rate[ -]?limit|too many requests|\b429\b/i],
  ['auth', /\b401\b|\b403\b|unauthori[sz]ed|invalid api key|authentication/i],
  ['timeout', /timed out|timeout|ETIMEDOUT|deadline/i],
  [
    'directory',
    /ENOENT|no such file or directory|directory (not found|does not exist)|not a directory/i
  ],
  ['network', /ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN|ENOTFOUND|socket hang up|network/i]
]

export const classifyRoutineFailure = (message: string | undefined): RoutineFailureKind => {
  const text = message ?? ''
  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(text)) return kind
  }
  return 'unknown'
}

// The one-line detail shown beside the label. Server and OS sentences are kept verbatim (only the
// whitespace collapsed and the tail clipped) — rewording them would hide the sentence a reader would
// paste into a search box or a bug report.
export const routineFailureDetail = (message: string | undefined, limit = 160): string => {
  const collapsed = (message ?? '').replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  return collapsed.length > limit ? `${collapsed.slice(0, limit)}…` : collapsed
}

// i18n key per kind. The renderer passes this to `t()`; unknown kinds get a generic label plus the
// verbatim detail.
export const routineFailureKey = (kind: RoutineFailureKind): string =>
  kind === 'unknown'
    ? 'settings.routineFailUnknown'
    : `settings.routineFail${kind[0].toUpperCase()}${kind.slice(1)}`
