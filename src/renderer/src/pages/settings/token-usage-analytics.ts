import {
  isHiddenControlMessage,
  isHumanUserMessage,
  type PersistedChatMessage,
  type PersistedChatSession
} from '../../../../shared/session-persistence'
import type { PersistedAgentFrame } from '../../../../shared/conversation-graph'
import type { Project } from '../../../../shared/projects'

export type TokenUsagePeriod = 'today' | 'week' | '30-days' | 'all'

export type TokenUsageHeatmapMetric =
  | 'totalTokens'
  | 'inputTokens'
  | 'outputTokens'
  | 'cacheTokens'
  | 'newConversations'
  | 'newProjects'
  | 'newArtifacts'
  | 'runs'
  | 'toolCalls'

// One attributed run: a root agent frame with the tokens it consumed directly plus the tokens of
// every descendant frame (sub-agent delegations, reviewers) so a run's real cost is visible.
export type TokenUsageRun = {
  frameId: string
  kind: 'root' | 'reviewer' | 'delegate' | 'compatibility'
  parentFrameId?: string
  startedAt: number
  agentName?: string
  inputTokens: number
  cacheTokens: number
  outputTokens: number
  totalTokens: number
  subRunCount: number
  subRunTokens: number
}

export type TokenUsageDailyPoint = {
  dateKey: string
  dayStart: number
  inputTokens: number
  cacheTokens: number
  outputTokens: number
  totalTokens: number
  newConversations: number
  newProjects: number
  newArtifacts: number
  runs: number
  toolCalls: number
}

type TokenUsageEvent = {
  timestamp: number
  inputTokens: number
  cacheTokens: number
  outputTokens: number
  rootRunUsage: boolean
  // Who answered, when the persisted turn recorded it. Absent for the CLI adapters, which report totals
  // without naming the backend that served them.
  provider?: string
  model?: string
}

// One model's share of the period. The ledger of record is the transcript itself (each agent message
// carries its own `turnUsage`), so this is derived rather than kept in a second place that could drift.
export type TokenUsageModelPoint = {
  key: string
  model: string
  provider?: string
  turns: number
  inputTokens: number
  cacheTokens: number
  outputTokens: number
  totalTokens: number
}

// Turns in the period whose figures arrived without a model name — the CLI adapters report totals
// without naming the backend that served them. Counted instead of bucketed under a model called
// "unknown", which would read as a real model the user could select. The whole split is kept (not
// just the total) so an export can state the same figures the table's footnote does.
export type TokenUsageUnattributedTurns = {
  turns: number
  inputTokens: number
  cacheTokens: number
  outputTokens: number
  totalTokens: number
}

export type TokenUsageModelBreakdown = {
  models: readonly TokenUsageModelPoint[]
  unattributed: TokenUsageUnattributedTurns
}

export type TokenUsageAnalytics = {
  now: number
  last30Days: readonly TokenUsageDailyPoint[]
  sessionCreatedAt: readonly number[]
  projectCreatedAt: readonly number[]
  artifactCreatedAt: readonly number[]
  runsAt: readonly number[]
  usageEvents: readonly TokenUsageEvent[]
  runs: readonly TokenUsageRun[]
  totalArtifacts: number
}

export type TokenUsageSummary = {
  inputTokens: number
  cacheTokens: number
  outputTokens: number
  totalTokens: number
  cacheShare: number | null
  totalSessions: number
  newConversations: number
  totalProjects: number
  newProjects: number
  totalArtifacts: number
  newArtifacts: number
  totalRuns: number
  newRuns: number
  reportedRuns: number
}

const finiteNonNegative = (value: number): number =>
  Number.isFinite(value) && value > 0 ? value : 0

const startOfLocalDay = (timestamp: number): number => {
  const date = new Date(timestamp)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

const addLocalDays = (timestamp: number, days: number): number => {
  const date = new Date(timestamp)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

export const localDateKey = (timestamp: number): string => {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

// The same 30 local days the daily heatmap plots, oldest first. Shared so a per-tool daily series
// lands on the same day axis as the heatmap instead of inventing its own window.
export const recentLocalDayStarts = (now: number, days: number = 30): number[] => {
  const today = startOfLocalDay(now)
  return Array.from({ length: days }, (_, index) => addLocalDays(today, index - (days - 1)))
}

export const periodStart = (now: number, period: TokenUsagePeriod): number => {
  const today = startOfLocalDay(now)
  if (period === 'today') return today
  if (period === '30-days') return addLocalDays(today, -29)
  if (period === 'all') return Number.NEGATIVE_INFINITY

  const weekday = new Date(today).getDay()
  return addLocalDays(today, -(weekday === 0 ? 6 : weekday - 1))
}

// The trend sparkline follows the selected period instead of always plotting 30 days: a "today"
// view whose call count is 3 next to a 30-day shape summing to 60 reads as one number contradicting
// the other. `all` is still bounded by the 30-day axis the panel keeps (`last30Days`).
export const trendWindowDays = (now: number, period: TokenUsagePeriod): number => {
  const today = startOfLocalDay(now)
  if (period === 'today') return 1
  if (period === 'week') {
    const weekday = new Date(today).getDay()
    // Monday = 1 … Saturday = 6, Sunday closes the week at 7 days.
    return weekday === 0 ? 7 : weekday
  }
  return 30
}

const isInPeriod = (timestamp: number, start: number, now: number): boolean =>
  Number.isFinite(timestamp) && timestamp >= start && timestamp <= now

const usageTimestamp = (message: PersistedChatMessage): number =>
  message.completedAt ?? message.updatedAt ?? message.createdAt

const createEmptyDailyPoint = (dayStart: number): TokenUsageDailyPoint => ({
  dateKey: localDateKey(dayStart),
  dayStart,
  inputTokens: 0,
  cacheTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  newConversations: 0,
  newProjects: 0,
  newArtifacts: 0,
  runs: 0,
  toolCalls: 0
})

export const buildTokenUsageAnalytics = (
  sessions: readonly PersistedChatSession[],
  now: number = Date.now(),
  projects: readonly Project[] = []
): TokenUsageAnalytics => {
  const sessionCreatedAt: number[] = []
  const projectCreatedAt = projects.map((project) => project.createdAt)
  const runsAt: number[] = []
  const toolCallAt: number[] = []
  const usageEvents: TokenUsageEvent[] = []
  const artifactIds = new Set<string>()
  const persistedArtifactCreatedAt = new Map<string, number>()
  const associatedArtifactCreatedAt = new Map<string, number>()

  for (const session of sessions) {
    sessionCreatedAt.push(session.createdAt)
    for (const artifact of session.artifacts ?? []) {
      artifactIds.add(artifact.id)
      const createdAt = artifact.mtimeMs
      if (createdAt !== undefined && Number.isFinite(createdAt) && createdAt >= 0) {
        persistedArtifactCreatedAt.set(artifact.id, createdAt)
      }
    }

    const graph = session.conversationGraph
    // Tool calls are read from the same conversation-graph activities the per-tool table reads
    // (`buildToolUsageAnalytics`), so a 30-day window's daily series sums to that table's totalCalls.
    for (const activity of graph?.activities ?? []) {
      if (activity.kind !== 'tool' || !Number.isFinite(activity.createdAt)) continue
      toolCallAt.push(activity.createdAt)
    }
    const messages: ReadonlyArray<{
      message: PersistedChatMessage
      isRootMessage: boolean
    }> = graph
      ? graph.messages.map((message) => ({
          message,
          isRootMessage: message.agentFrameId === graph.rootFrameId
        }))
      : session.messages.map((message) => ({ message, isRootMessage: true }))

    for (const { message, isRootMessage } of messages) {
      const associationTimestamp = message.completedAt ?? message.createdAt
      for (const artifactId of message.artifactIds ?? []) {
        const existingTimestamp = associatedArtifactCreatedAt.get(artifactId)
        if (
          Number.isFinite(associationTimestamp) &&
          associationTimestamp >= 0 &&
          (existingTimestamp === undefined || associationTimestamp < existingTimestamp)
        ) {
          associatedArtifactCreatedAt.set(artifactId, associationTimestamp)
        }
      }

      if (isRootMessage && isHumanUserMessage(message) && !isHiddenControlMessage(message)) {
        runsAt.push(message.createdAt || session.createdAt)
      }

      if (message.role !== 'agent' || !message.turnUsage) continue

      const inputTokens = finiteNonNegative(message.turnUsage.inputTokens)
      const cacheTokens = finiteNonNegative(message.turnUsage.cacheTokens)
      const outputTokens = finiteNonNegative(message.turnUsage.outputTokens)
      usageEvents.push({
        timestamp: usageTimestamp(message),
        inputTokens,
        cacheTokens,
        outputTokens,
        rootRunUsage: isRootMessage,
        ...(message.turnUsage.provider ? { provider: message.turnUsage.provider } : {}),
        ...(message.turnUsage.model ? { model: message.turnUsage.model } : {})
      })
    }
  }

  // Per-run attribution: group agent-message usage by agent frame. A root frame's run rolls up the
  // tokens of every descendant frame (delegates/reviewers) so each run shows its true cost.
  const frameById = new Map<string, PersistedAgentFrame>()
  for (const session of sessions) {
    for (const frame of session.conversationGraph?.frames ?? []) frameById.set(frame.id, frame)
  }
  const ownUsageByFrame = new Map<string, { input: number; cache: number; output: number }>()
  for (const session of sessions) {
    for (const message of session.conversationGraph?.messages ?? []) {
      if (message.role !== 'agent' || !message.turnUsage || !message.agentFrameId) continue
      const current = ownUsageByFrame.get(message.agentFrameId) ?? { input: 0, cache: 0, output: 0 }
      current.input += finiteNonNegative(message.turnUsage.inputTokens)
      current.cache += finiteNonNegative(message.turnUsage.cacheTokens)
      current.output += finiteNonNegative(message.turnUsage.outputTokens)
      ownUsageByFrame.set(message.agentFrameId, current)
    }
  }
  const runs: TokenUsageRun[] = []
  const parentOf = new Map<string, string | undefined>()
  for (const frame of frameById.values()) {
    const parentId = frame.kind === 'root' ? undefined : frame.parentFrameId
    parentOf.set(frame.id, parentId)
  }
  const subtreeTokens = (
    frameId: string,
    count: { n: number }
  ): { input: number; cache: number; output: number } => {
    let input = 0
    let cache = 0
    let output = 0
    for (const [id, parentId] of parentOf) {
      if (parentId !== frameId) continue
      const own = ownUsageByFrame.get(id) ?? { input: 0, cache: 0, output: 0 }
      count.n += 1
      input += own.input
      cache += own.cache
      output += own.output
      const deeper = subtreeTokens(id, count)
      input += deeper.input
      cache += deeper.cache
      output += deeper.output
    }
    return { input, cache, output }
  }
  for (const frame of frameById.values()) {
    const own = ownUsageByFrame.get(frame.id) ?? { input: 0, cache: 0, output: 0 }
    const sub = { n: 0 }
    const rolled = subtreeTokens(frame.id, sub)
    runs.push({
      frameId: frame.id,
      kind: frame.kind,
      ...(frame.parentFrameId ? { parentFrameId: frame.parentFrameId } : {}),
      startedAt: frame.createdAt,
      ...(frame.agentName ? { agentName: frame.agentName } : {}),
      inputTokens: own.input,
      cacheTokens: own.cache,
      outputTokens: own.output,
      totalTokens: own.input + own.cache + own.output,
      subRunCount: sub.n,
      subRunTokens: rolled.input + rolled.cache + rolled.output
    })
  }
  // Sessions without a conversation graph: synthesize one root run from their agent-message usage.
  for (const session of sessions) {
    if (session.conversationGraph) continue
    let input = 0
    let cache = 0
    let output = 0
    for (const message of session.messages) {
      if (message.role !== 'agent' || !message.turnUsage) continue
      input += finiteNonNegative(message.turnUsage.inputTokens)
      cache += finiteNonNegative(message.turnUsage.cacheTokens)
      output += finiteNonNegative(message.turnUsage.outputTokens)
    }
    runs.push({
      frameId: session.id,
      kind: 'root',
      startedAt: session.createdAt,
      inputTokens: input,
      cacheTokens: cache,
      outputTokens: output,
      totalTokens: input + cache + output,
      subRunCount: 0,
      subRunTokens: 0
    })
  }
  runs.sort((a, b) => a.startedAt - b.startedAt)

  const artifactCreatedAt = Array.from(artifactIds).flatMap((artifactId) => {
    const timestamp =
      persistedArtifactCreatedAt.get(artifactId) ?? associatedArtifactCreatedAt.get(artifactId)
    return timestamp === undefined ? [] : [timestamp]
  })

  const last30Days = recentLocalDayStarts(now).map(createEmptyDailyPoint)
  const dailyByKey = new Map(last30Days.map((point) => [point.dateKey, point]))

  for (const timestamp of sessionCreatedAt) {
    const point = dailyByKey.get(localDateKey(timestamp))
    if (point && timestamp <= now) point.newConversations += 1
  }

  for (const timestamp of projectCreatedAt) {
    const point = dailyByKey.get(localDateKey(timestamp))
    if (point && timestamp <= now) point.newProjects += 1
  }

  for (const timestamp of artifactCreatedAt) {
    const point = dailyByKey.get(localDateKey(timestamp))
    if (point && timestamp <= now) point.newArtifacts += 1
  }

  for (const timestamp of runsAt) {
    const point = dailyByKey.get(localDateKey(timestamp))
    if (point && timestamp <= now) point.runs += 1
  }

  for (const timestamp of toolCallAt) {
    const point = dailyByKey.get(localDateKey(timestamp))
    if (point && timestamp <= now) point.toolCalls += 1
  }

  for (const event of usageEvents) {
    const point = dailyByKey.get(localDateKey(event.timestamp))
    if (!point || event.timestamp > now) continue
    point.inputTokens += event.inputTokens
    point.cacheTokens += event.cacheTokens
    point.outputTokens += event.outputTokens
    point.totalTokens += event.inputTokens + event.cacheTokens + event.outputTokens
  }

  return {
    now,
    last30Days,
    sessionCreatedAt,
    projectCreatedAt,
    artifactCreatedAt,
    runsAt,
    usageEvents,
    runs,
    totalArtifacts: artifactIds.size
  }
}

export const selectTokenUsageSummary = (
  analytics: TokenUsageAnalytics,
  period: TokenUsagePeriod
): TokenUsageSummary => {
  const start = periodStart(analytics.now, period)
  const usageEvents = analytics.usageEvents.filter((event) =>
    isInPeriod(event.timestamp, start, analytics.now)
  )
  const inputTokens = usageEvents.reduce((total, event) => total + event.inputTokens, 0)
  const cacheTokens = usageEvents.reduce((total, event) => total + event.cacheTokens, 0)
  const outputTokens = usageEvents.reduce((total, event) => total + event.outputTokens, 0)
  const cacheDenominator = inputTokens + cacheTokens
  const futureArtifactCount = analytics.artifactCreatedAt.filter(
    (timestamp) => timestamp > analytics.now
  ).length
  const totalArtifactsThroughNow = analytics.totalArtifacts - futureArtifactCount

  return {
    inputTokens,
    cacheTokens,
    outputTokens,
    totalTokens: inputTokens + cacheTokens + outputTokens,
    cacheShare: cacheDenominator > 0 ? cacheTokens / cacheDenominator : null,
    totalSessions: analytics.sessionCreatedAt.filter((timestamp) => timestamp <= analytics.now)
      .length,
    newConversations: analytics.sessionCreatedAt.filter((timestamp) =>
      isInPeriod(timestamp, start, analytics.now)
    ).length,
    totalProjects: analytics.projectCreatedAt.filter((timestamp) => timestamp <= analytics.now)
      .length,
    newProjects: analytics.projectCreatedAt.filter((timestamp) =>
      isInPeriod(timestamp, start, analytics.now)
    ).length,
    totalArtifacts: totalArtifactsThroughNow,
    newArtifacts:
      period === 'all'
        ? totalArtifactsThroughNow
        : analytics.artifactCreatedAt.filter((timestamp) =>
            isInPeriod(timestamp, start, analytics.now)
          ).length,
    totalRuns: analytics.runsAt.filter((timestamp) => timestamp <= analytics.now).length,
    newRuns: analytics.runsAt.filter((timestamp) => isInPeriod(timestamp, start, analytics.now))
      .length,
    reportedRuns: usageEvents.filter((event) => event.rootRunUsage).length
  }
}

// Groups a period's recorded turns by the model that answered them. Only turns whose persisted usage
// carried a model name land in a row; the rest are reported as a tally, because inventing an "unknown"
// row would look like a model choice the user never made, and borrowing the session's current model
// would credit an earlier model's spend to whatever is selected today.
export const selectTokenUsageByModel = (
  analytics: TokenUsageAnalytics,
  period: TokenUsagePeriod
): TokenUsageModelBreakdown => {
  const start = periodStart(analytics.now, period)
  const byKey = new Map<string, TokenUsageModelPoint>()
  const unattributed: TokenUsageUnattributedTurns = {
    turns: 0,
    inputTokens: 0,
    cacheTokens: 0,
    outputTokens: 0,
    totalTokens: 0
  }

  for (const event of analytics.usageEvents) {
    if (!isInPeriod(event.timestamp, start, analytics.now)) continue
    const totalTokens = event.inputTokens + event.cacheTokens + event.outputTokens
    if (!event.model) {
      unattributed.turns += 1
      unattributed.inputTokens += event.inputTokens
      unattributed.cacheTokens += event.cacheTokens
      unattributed.outputTokens += event.outputTokens
      unattributed.totalTokens += totalTokens
      continue
    }
    const key = `${event.provider ?? ''}/${event.model}`
    const point = byKey.get(key) ?? {
      key,
      model: event.model,
      ...(event.provider ? { provider: event.provider } : {}),
      turns: 0,
      inputTokens: 0,
      cacheTokens: 0,
      outputTokens: 0,
      totalTokens: 0
    }
    point.turns += 1
    point.inputTokens += event.inputTokens
    point.cacheTokens += event.cacheTokens
    point.outputTokens += event.outputTokens
    point.totalTokens += totalTokens
    byKey.set(key, point)
  }

  const models = Array.from(byKey.values()).sort(
    (left, right) => right.totalTokens - left.totalTokens || left.model.localeCompare(right.model)
  )
  return { models, unattributed }
}

export const tokenUsageMetricValue = (
  point: TokenUsageDailyPoint,
  metric: TokenUsageHeatmapMetric
): number => point[metric]
