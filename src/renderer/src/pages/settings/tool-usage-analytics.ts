import type {
  PersistedChatSession,
  PersistedToolActivity
} from '../../../../shared/session-persistence'
import { localDateKey, recentLocalDayStarts } from './token-usage-analytics'

// Tool-level accounting, derived from what the app already persists rather than from a new ledger.
//
// The transcript has carried every tool call (`providerToolName`, status, createdAt/updatedAt) since the
// conversation graph landed, so a per-tool ledger read from those rows cannot drift from what the user saw
// on screen — a second write path would be one more place to lose a call silently.
export type ToolUsageRow = {
  /** Grouping key: the provider's own tool name, so `chem_descriptors` does not merge with a title variant. */
  tool: string
  /** `mcp:<server>` when the name carries the app's MCP prefix, `builtin` otherwise. */
  surface: 'mcp' | 'builtin'
  server?: string
  calls: number
  failed: number
  /** Calls that never reached a terminal status; excluded from the duration statistics. */
  unfinished: number
  medianDurationMs?: number
  p95DurationMs?: number
  lastUsedAt: number
  /** Distinct sessions that called it — one session hammering a tool is not the same as many sessions. */
  sessions: number
  /**
   * Calls per local day over the last 30 days, oldest first — the same day axis as the daily
   * activity heatmap (`recentLocalDayStarts`). Independent of the period filter, like the heatmap,
   * so a "today" view still shows the tool's month shape.
   */
  dailyCalls: readonly number[]
}

const DAILY_WINDOW_DAYS = 30
const EMPTY_DAILY_CALLS: readonly number[] = Object.freeze(
  new Array<number>(DAILY_WINDOW_DAYS).fill(0)
)

export type ToolUsageAnalytics = {
  rows: ToolUsageRow[]
  totalCalls: number
  failedCalls: number
  /** Every tool name seen at all, before the period filter — so an empty table can say why it is empty. */
  knownTools: number
  /**
   * Ranked tools that passed the period and `minCalls` filters, before `limit` cut the list. The table
   * shows `rows.slice(0, limit)` and an export that wants every tool needs this number to say so —
   * without it a 20-row cut is indistinguishable from a period that only had 20 tools.
   */
  matchedTools: number
}

export type ToolUsageOptions = {
  /** Inclusive lower bound on the call's createdAt. */
  periodStart?: number
  now?: number
  /** Rows below this call count are dropped; the table is ranked by calls, so long tails dilute it. */
  minCalls?: number
  limit?: number
}

// A tool call older than this in wall-clock terms is a clock skew artefact, not a duration.
const MAX_PLAUSIBLE_DURATION_MS = 6 * 60 * 60 * 1000

const MCP_NAME_SEPARATOR = '__'

const percentile = (sorted: readonly number[], fraction: number): number | undefined => {
  if (sorted.length === 0) return undefined
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index]
}

const median = (sorted: readonly number[]): number | undefined => {
  if (sorted.length === 0) return undefined
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle]
  return Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

export const toolActivityName = (activity: PersistedToolActivity): string => {
  const providerName = activity.providerToolName?.trim()
  if (providerName) return providerName
  const kind = activity.toolKind?.trim()
  if (kind) return kind
  return activity.title.trim() || 'unknown'
}

const classifySurface = (tool: string): Pick<ToolUsageRow, 'surface' | 'server'> => {
  const separator = tool.indexOf(MCP_NAME_SEPARATOR)
  if (separator > 0 && separator < tool.length - MCP_NAME_SEPARATOR.length) {
    return { surface: 'mcp', server: tool.slice(0, separator) }
  }
  return { surface: 'builtin' }
}

type Accumulator = {
  calls: number
  failed: number
  unfinished: number
  durations: number[]
  lastUsedAt: number
  sessionIds: Set<string>
}

export const buildToolUsageAnalytics = (
  sessions: readonly PersistedChatSession[],
  options: ToolUsageOptions = {}
): ToolUsageAnalytics => {
  const now = options.now ?? Date.now()
  const periodStart = options.periodStart ?? Number.NEGATIVE_INFINITY
  const accumulators = new Map<string, Accumulator>()
  const dailyByTool = new Map<string, number[]>()
  const dayIndexByKey = new Map(
    recentLocalDayStarts(now, DAILY_WINDOW_DAYS).map((dayStart, index) => [
      localDateKey(dayStart),
      index
    ])
  )
  const seenTools = new Set<string>()
  let totalCalls = 0
  let failedCalls = 0

  for (const session of sessions) {
    const activities = session.conversationGraph?.activities
    if (!activities) continue
    for (const activity of activities) {
      if (activity.kind !== 'tool') continue
      const tool = toolActivityName(activity)
      seenTools.add(tool)
      if (!Number.isFinite(activity.createdAt)) continue

      // The daily series is counted before the period filter so it always spans the 30-day window,
      // mirroring the heatmap; the period filter below only decides which rows the table lists.
      const daySlot = dayIndexByKey.get(localDateKey(activity.createdAt))
      if (daySlot !== undefined && activity.createdAt <= now) {
        const series = dailyByTool.get(tool) ?? new Array<number>(DAILY_WINDOW_DAYS).fill(0)
        series[daySlot] += 1
        dailyByTool.set(tool, series)
      }

      if (activity.createdAt < periodStart || activity.createdAt > now) continue

      const accumulator =
        accumulators.get(tool) ??
        ({
          calls: 0,
          failed: 0,
          unfinished: 0,
          durations: [],
          lastUsedAt: 0,
          sessionIds: new Set<string>()
        } satisfies Accumulator)

      accumulator.calls += 1
      accumulator.lastUsedAt = Math.max(accumulator.lastUsedAt, activity.createdAt)
      accumulator.sessionIds.add(session.id)
      if (activity.status === 'failed') accumulator.failed += 1
      if (activity.status === 'completed' || activity.status === 'failed') {
        const duration = activity.updatedAt - activity.createdAt
        if (duration > 0 && duration <= MAX_PLAUSIBLE_DURATION_MS)
          accumulator.durations.push(duration)
      } else {
        accumulator.unfinished += 1
      }

      accumulators.set(tool, accumulator)
      totalCalls += 1
      if (activity.status === 'failed') failedCalls += 1
    }
  }

  const minCalls = options.minCalls ?? 1
  const limit = options.limit ?? 20
  const rows = [...accumulators.entries()]
    .filter(([, accumulator]) => accumulator.calls >= minCalls)
    .map(([tool, accumulator]): ToolUsageRow => {
      const durations = [...accumulator.durations].sort((left, right) => left - right)
      return {
        tool,
        ...classifySurface(tool),
        calls: accumulator.calls,
        failed: accumulator.failed,
        unfinished: accumulator.unfinished,
        ...(median(durations) === undefined ? {} : { medianDurationMs: median(durations) }),
        ...(percentile(durations, 0.95) === undefined
          ? {}
          : { p95DurationMs: percentile(durations, 0.95) }),
        lastUsedAt: accumulator.lastUsedAt,
        sessions: accumulator.sessionIds.size,
        dailyCalls: dailyByTool.get(tool) ?? EMPTY_DAILY_CALLS
      }
    })
    .sort(
      (left, right) =>
        right.calls - left.calls ||
        right.lastUsedAt - left.lastUsedAt ||
        left.tool.localeCompare(right.tool)
    )

  return {
    rows: rows.slice(0, limit),
    totalCalls,
    failedCalls,
    knownTools: seenTools.size,
    matchedTools: rows.length
  }
}

// Terse by design: the column is a magnitude, and a full "3.4 秒" in nine languages costs more than it adds.
export const formatToolDuration = (durationMs: number): string => {
  if (!Number.isFinite(durationMs) || durationMs < 0) return '—'
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)}s`
  const minutes = Math.floor(durationMs / 60_000)
  const seconds = Math.round((durationMs % 60_000) / 1_000)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}
