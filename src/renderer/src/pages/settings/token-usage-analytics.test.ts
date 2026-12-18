import { describe, expect, it } from 'vitest'

import {
  buildTokenUsageAnalytics,
  periodStart,
  selectTokenUsageByModel,
  trendWindowDays
} from './token-usage-analytics'
import { buildToolUsageAnalytics } from './tool-usage-analytics'
import type { PersistedChatSession } from '../../../../shared/session-persistence'

// Loose fixture builders — the analytics function only reads role/turnUsage/agentFrameId/createdAt
// from messages and id/kind/parentFrameId/createdAt/agentName from frames.

const agentMessage = (
  id: string,
  frameId: string,
  usage: { inputTokens: number; cacheTokens: number; outputTokens: number },
  createdAt: number
): Record<string, unknown> => ({
  id,
  parentId: null,
  agentFrameId: frameId,
  role: 'agent',
  content: 'work',
  turnUsage: usage,
  createdAt,
  completedAt: createdAt + 1,
  status: 'complete'
})

const humanMessage = (id: string, createdAt: number): Record<string, unknown> => ({
  id,
  parentId: null,
  agentFrameId: 'frame-root',
  role: 'human',
  content: 'go',
  createdAt
})

const sessionWithGraph = (
  messages: Record<string, unknown>[],
  frames: Record<string, unknown>[]
): PersistedChatSession =>
  ({
    id: 's1',
    title: 'S',
    createdAt: 1000,
    updatedAt: 2000,
    conversationGraph: {
      schemaVersion: 1,
      rootFrameId: 'frame-root',
      activeFrameId: 'frame-root',
      frames,
      branches: [],
      messages,
      activities: [],
      activityGroups: [],
      runtimeSegments: []
    },
    messages: []
  }) as unknown as PersistedChatSession

describe('buildTokenUsageAnalytics per-run attribution', () => {
  it('rolls up delegated sub-run tokens into the root run', () => {
    const root = {
      id: 'frame-root',
      kind: 'root',
      originBindingState: 'root',
      status: 'completed',
      activeBranchId: 'b1',
      createdAt: 1000
    }
    const delegate = {
      id: 'frame-delegate',
      kind: 'delegate',
      parentFrameId: 'frame-root',
      agentName: 'codex',
      originBindingState: 'root',
      status: 'completed',
      activeBranchId: 'b1',
      createdAt: 1100
    }
    const messages = [
      humanMessage('m1', 1000),
      agentMessage(
        'm2',
        'frame-root',
        { inputTokens: 100, cacheTokens: 50, outputTokens: 30 },
        1050
      ),
      agentMessage(
        'm3',
        'frame-delegate',
        { inputTokens: 400, cacheTokens: 0, outputTokens: 200 },
        1150
      )
    ]
    const analytics = buildTokenUsageAnalytics([sessionWithGraph(messages, [root, delegate])], 5000)

    const rootRun = analytics.runs.find((run) => run.frameId === 'frame-root')
    const delegateRun = analytics.runs.find((run) => run.frameId === 'frame-delegate')

    expect(rootRun).toBeDefined()
    expect(rootRun?.inputTokens).toBe(100)
    expect(rootRun?.outputTokens).toBe(30)
    expect(rootRun?.subRunCount).toBe(1)
    expect(rootRun?.subRunTokens).toBe(600) // 400 input + 200 output from the delegate
    expect((rootRun?.totalTokens ?? 0) + (rootRun?.subRunTokens ?? 0)).toBe(780)

    expect(delegateRun?.kind).toBe('delegate')
    expect(delegateRun?.parentFrameId).toBe('frame-root')
    expect(delegateRun?.totalTokens).toBe(600)
  })

  it('synthesizes one root run for a session without a graph', () => {
    const plainSession: PersistedChatSession = {
      id: 's2',
      title: 'P',
      createdAt: 1000,
      updatedAt: 2000,
      messages: [
        {
          id: 'm1',
          role: 'human',
          content: 'hi',
          createdAt: 1000
        },
        {
          id: 'm2',
          role: 'agent',
          content: 'ok',
          turnUsage: { inputTokens: 10, cacheTokens: 5, outputTokens: 7 },
          createdAt: 1100
        }
      ]
    } as unknown as PersistedChatSession
    const analytics = buildTokenUsageAnalytics([plainSession], 5000)
    expect(analytics.runs).toHaveLength(1)
    expect(analytics.runs[0].frameId).toBe('s2')
    expect(analytics.runs[0].totalTokens).toBe(22)
    expect(analytics.runs[0].subRunCount).toBe(0)
  })
})

describe('selectTokenUsageByModel', () => {
  const attributed = (
    id: string,
    usage: { inputTokens: number; cacheTokens: number; outputTokens: number },
    createdAt: number,
    model?: string,
    provider?: string
  ): Record<string, unknown> => ({
    id,
    parentId: null,
    agentFrameId: 'frame-root',
    role: 'agent',
    content: 'work',
    turnUsage: { ...usage, ...(model ? { model } : {}), ...(provider ? { provider } : {}) },
    createdAt,
    completedAt: createdAt + 1,
    status: 'complete'
  })

  const sessionOf = (messages: Record<string, unknown>[]): PersistedChatSession =>
    ({
      id: 's-usage',
      title: 'S',
      createdAt: 1_000,
      updatedAt: 2_000,
      messages
    }) as unknown as PersistedChatSession

  it('groups a period by the model recorded on each turn, largest spend first', () => {
    // Local noon, not a whole number of days since the epoch: `today` is a local-day boundary, and an epoch
    // multiple lands at 00:00 UTC — on a UTC runner (the Windows shards) `now - 1s` is then the previous
    // local day and the case reads [] for a reason that has nothing to do with the grouping.
    const now = new Date(2026, 0, 11, 12, 0, 0).getTime()
    const session = sessionOf([
      attributed(
        'm1',
        { inputTokens: 100, cacheTokens: 0, outputTokens: 20 },
        now - 1_000,
        'model-a',
        'builtin'
      ),
      attributed(
        'm2',
        { inputTokens: 30, cacheTokens: 10, outputTokens: 5 },
        now - 2_000,
        'model-a',
        'builtin'
      ),
      attributed(
        'm3',
        { inputTokens: 500, cacheTokens: 0, outputTokens: 50 },
        now - 3_000,
        'model-b',
        'builtin'
      )
    ])
    const breakdown = selectTokenUsageByModel(buildTokenUsageAnalytics([session], now), 'all')

    expect(breakdown.models.map((point) => point.model)).toEqual(['model-b', 'model-a'])
    expect(breakdown.models[1]).toMatchObject({
      model: 'model-a',
      provider: 'builtin',
      turns: 2,
      inputTokens: 130,
      cacheTokens: 10,
      outputTokens: 25,
      totalTokens: 165
    })
    expect(breakdown.unattributed).toEqual({
      turns: 0,
      inputTokens: 0,
      cacheTokens: 0,
      outputTokens: 0,
      totalTokens: 0
    })
  })

  it('counts turns that arrived without a model instead of inventing an “unknown” row', () => {
    const now = new Date(2026, 0, 11, 12, 0, 0).getTime()
    const session = sessionOf([
      attributed(
        'm1',
        { inputTokens: 10, cacheTokens: 0, outputTokens: 1 },
        now - 1_000,
        'model-a'
      ),
      attributed('m2', { inputTokens: 40, cacheTokens: 0, outputTokens: 2 }, now - 2_000)
    ])
    const breakdown = selectTokenUsageByModel(buildTokenUsageAnalytics([session], now), 'all')

    expect(breakdown.models).toHaveLength(1)
    expect(breakdown.models[0].model).toBe('model-a')
    expect(breakdown.unattributed).toEqual({
      turns: 1,
      inputTokens: 40,
      cacheTokens: 0,
      outputTokens: 2,
      totalTokens: 42
    })
  })

  it('respects the selected period', () => {
    const now = new Date(2026, 0, 11, 12, 0, 0).getTime()
    const session = sessionOf([
      attributed(
        'm1',
        { inputTokens: 10, cacheTokens: 0, outputTokens: 1 },
        now - 1_000,
        'model-a'
      ),
      attributed(
        'm2',
        { inputTokens: 90, cacheTokens: 0, outputTokens: 9 },
        now - 40 * 86_400_000,
        'model-b'
      )
    ])
    const analytics = buildTokenUsageAnalytics([session], now)

    expect(selectTokenUsageByModel(analytics, 'today').models.map((point) => point.model)).toEqual([
      'model-a'
    ])
    expect(selectTokenUsageByModel(analytics, 'all').models).toHaveLength(2)
  })
})

const toolActivity = (
  createdAt: number,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id: `a-${createdAt}-${String(overrides.kind ?? 'tool')}-${String(overrides.status ?? 'completed')}`,
  kind: 'tool',
  title: 'read',
  providerToolName: 'read',
  toolKind: 'read',
  status: 'completed',
  createdAt,
  updatedAt: createdAt + 10,
  ...overrides
})

const sessionWithActivities = (
  activities: Record<string, unknown>[],
  id = 's1'
): PersistedChatSession =>
  ({
    id,
    title: 'S',
    createdAt: 1000,
    updatedAt: 2000,
    conversationGraph: {
      schemaVersion: 1,
      rootFrameId: 'frame-root',
      activeFrameId: 'frame-root',
      frames: [],
      branches: [],
      messages: [],
      activities,
      activityGroups: [],
      runtimeSegments: []
    },
    messages: []
  }) as unknown as PersistedChatSession

describe('buildTokenUsageAnalytics daily tool-call series', () => {
  const now = new Date(2026, 11, 17, 10, 0, 0).getTime()
  const at = (daysAgo: number, hour = 9): number =>
    new Date(2026, 11, 17 - daysAgo, hour, 0, 0).getTime()
  const keyOf = (timestamp: number): string => {
    const date = new Date(timestamp)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }

  it('buckets tool activities by local day and ignores other kinds, out-of-window and future times', () => {
    const session = sessionWithActivities([
      toolActivity(at(0, 8)),
      toolActivity(at(0, 9)),
      toolActivity(at(2)),
      toolActivity(at(35)),
      toolActivity(now + 3_600_000),
      toolActivity(Number.NaN),
      toolActivity(at(1), { kind: 'message' })
    ])
    const analytics = buildTokenUsageAnalytics([session], now)
    const byKey = new Map(analytics.last30Days.map((point) => [point.dateKey, point.toolCalls]))

    expect(byKey.get(keyOf(at(0)))).toBe(2)
    expect(byKey.get(keyOf(at(2)))).toBe(1)
    expect(byKey.get(keyOf(at(1)))).toBe(0)
    expect(analytics.last30Days.reduce((total, point) => total + point.toolCalls, 0)).toBe(3)
  })

  it('sums to the per-tool table totalCalls over the same 30-day window', () => {
    const sessionA = sessionWithActivities([toolActivity(at(0)), toolActivity(at(5))], 's1')
    const sessionB = sessionWithActivities([toolActivity(at(1), { status: 'failed' })], 's2')
    const analytics = buildTokenUsageAnalytics([sessionA, sessionB], now)
    const seriesTotal = analytics.last30Days.reduce((total, point) => total + point.toolCalls, 0)
    const table = buildToolUsageAnalytics([sessionA, sessionB], {
      now,
      periodStart: periodStart(now, '30-days')
    })

    expect(seriesTotal).toBe(3)
    expect(seriesTotal).toBe(table.totalCalls)
  })

  it('sizes the trend window to the period: 1 day, Monday-so-far weeks, 30 days at most', () => {
    const thursday = new Date(2026, 11, 17, 12, 0, 0)
    const sunday = new Date(2026, 11, 20, 12, 0, 0)
    const saturday = new Date(2026, 11, 19, 12, 0, 0)
    const monday = new Date(2026, 11, 14, 12, 0, 0)

    expect(trendWindowDays(thursday.getTime(), 'today')).toBe(1)
    expect(trendWindowDays(thursday.getTime(), 'week')).toBe(4)
    expect(trendWindowDays(saturday.getTime(), 'week')).toBe(6)
    expect(trendWindowDays(sunday.getTime(), 'week')).toBe(7)
    expect(trendWindowDays(monday.getTime(), 'week')).toBe(1)
    expect(trendWindowDays(thursday.getTime(), '30-days')).toBe(30)
    expect(trendWindowDays(thursday.getTime(), 'all')).toBe(30)
  })
})
