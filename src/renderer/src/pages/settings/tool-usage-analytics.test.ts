import { describe, expect, it } from 'vitest'

import type { PersistedChatSession } from '../../../../shared/session-persistence'
import { buildToolUsageAnalytics, toolActivityName } from './tool-usage-analytics'

const activity = (overrides: Record<string, unknown>): Record<string, unknown> => ({
  id: 'a1',
  kind: 'tool',
  title: 'chem_descriptors',
  status: 'completed',
  sortIndex: 0,
  eventIds: [],
  providerToolName: 'chem_descriptors',
  createdAt: 1_000,
  updatedAt: 1_200,
  agentFrameId: 'frame-root',
  messageBranchId: 'b1',
  promptMessageId: 'm1',
  runtimeSegmentId: 'seg1',
  ...overrides
})

const session = (id: string, activities: Record<string, unknown>[]): PersistedChatSession =>
  ({
    id,
    title: id,
    createdAt: 0,
    updatedAt: 0,
    messages: [],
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
    }
  }) as unknown as PersistedChatSession

describe('buildToolUsageAnalytics', () => {
  it('counts calls per tool and keeps failures separate from successes', () => {
    const analytics = buildToolUsageAnalytics([
      session('s1', [
        activity({ id: 'a1' }),
        activity({ id: 'a2' }),
        activity({ id: 'a3', status: 'failed', updatedAt: 5_000 })
      ])
    ])

    const row = analytics.rows.find((candidate) => candidate.tool === 'chem_descriptors')
    expect(row?.calls).toBe(3)
    expect(row?.failed).toBe(1)
    expect(analytics.totalCalls).toBe(3)
    expect(analytics.failedCalls).toBe(1)
  })

  it('reports the median of finished calls and leaves unfinished ones out of it', () => {
    // Durations 200 / 400 / 600 → median 400. The running call would drag an average to 150 and make a slow
    // tool look fine, which is why it is excluded rather than counted as zero.
    const analytics = buildToolUsageAnalytics([
      session('s1', [
        activity({ id: 'a1', createdAt: 1_000, updatedAt: 1_200 }),
        activity({ id: 'a2', createdAt: 1_000, updatedAt: 1_400 }),
        activity({ id: 'a3', createdAt: 1_000, updatedAt: 1_600 }),
        activity({ id: 'a4', status: 'in_progress', createdAt: 1_000, updatedAt: 1_000 })
      ])
    ])

    const row = analytics.rows[0]
    expect(row.medianDurationMs).toBe(400)
    expect(row.calls).toBe(4)
    expect(row.unfinished).toBe(1)
  })

  it('separates app-owned MCP tools from built-in ones by the name prefix', () => {
    const analytics = buildToolUsageAnalytics([
      session('s1', [
        activity({ id: 'a1', providerToolName: 'purescience_chemistry__chem_similarity' }),
        activity({ id: 'a2', providerToolName: 'shell' })
      ])
    ])

    const mcp = analytics.rows.find((row) => row.tool === 'purescience_chemistry__chem_similarity')
    const builtin = analytics.rows.find((row) => row.tool === 'shell')
    expect(mcp?.surface).toBe('mcp')
    expect(mcp?.server).toBe('purescience_chemistry')
    expect(builtin?.surface).toBe('builtin')
    expect(builtin?.server).toBeUndefined()
  })

  it('drops calls outside the period instead of counting them at the edge', () => {
    const analytics = buildToolUsageAnalytics(
      [
        session('s1', [
          activity({ id: 'a1', createdAt: 500, updatedAt: 600 }),
          activity({ id: 'a2', createdAt: 5_000, updatedAt: 5_100 })
        ])
      ],
      { periodStart: 1_000, now: 10_000 }
    )

    expect(analytics.totalCalls).toBe(1)
    expect(analytics.rows[0].calls).toBe(1)
    // The tool was still known: an empty table after filtering must be able to explain itself.
    expect(analytics.knownTools).toBe(1)
  })

  it('ranks by calls, not by recency, and reads distinct sessions', () => {
    const analytics = buildToolUsageAnalytics([
      session('s1', [
        activity({ id: 'a1', providerToolName: 'shell' }),
        activity({ id: 'a2', providerToolName: 'shell', createdAt: 2_000 }),
        activity({ id: 'a3', providerToolName: 'read', createdAt: 9_000 })
      ]),
      session('s2', [activity({ id: 'b1', providerToolName: 'shell', createdAt: 3_000 })])
    ])

    expect(analytics.rows[0].tool).toBe('shell')
    expect(analytics.rows[0].calls).toBe(3)
    expect(analytics.rows[0].sessions).toBe(2)
    expect(analytics.rows[1].tool).toBe('read')
    expect(analytics.rows[1].sessions).toBe(1)
  })

  it('keeps a 30-day daily series per tool on the same local-day axis as the heatmap', () => {
    const now = new Date(2026, 11, 17, 12, 0, 0).getTime()
    const at = (dayOffset: number): number => new Date(2026, 11, 17 + dayOffset, 9, 0, 0).getTime()
    const analytics = buildToolUsageAnalytics(
      [
        session('s1', [
          activity({ id: 'a1', createdAt: at(0), updatedAt: at(0) + 100 }),
          activity({ id: 'a2', createdAt: at(0), updatedAt: at(0) + 100 }),
          activity({ id: 'a3', createdAt: at(-1), updatedAt: at(-1) + 100 }),
          activity({ id: 'a4', createdAt: at(-29), updatedAt: at(-29) + 100 }),
          activity({ id: 'a5', createdAt: at(-30), updatedAt: at(-30) + 100 }),
          activity({ id: 'a6', createdAt: at(1), updatedAt: at(1) + 100 })
        ])
      ],
      { now, periodStart: new Date(2026, 11, 17, 0, 0, 0).getTime() }
    )

    const row = analytics.rows[0]
    expect(row.dailyCalls).toHaveLength(30)
    // The axis ends today: 29 is today, 28 yesterday, 0 is 29 days ago.
    expect(row.dailyCalls[29]).toBe(2)
    expect(row.dailyCalls[28]).toBe(1)
    expect(row.dailyCalls[0]).toBe(1)
    // The series spans the 30-day window regardless of the period filter (today = 2 calls).
    expect(row.dailyCalls.reduce((total, count) => total + count, 0)).toBe(4)
    expect(row.calls).toBe(2)
  })

  it('cuts the daily series to the period window so the bars sum to the calls column', () => {
    const now = new Date(2026, 11, 17, 12, 0, 0).getTime() // Thursday
    const at = (dayOffset: number): number => new Date(2026, 11, 17 + dayOffset, 9, 0, 0).getTime()
    const sessions = [
      session('s1', [
        activity({ id: 'a1', createdAt: at(0), updatedAt: at(0) + 100 }),
        activity({ id: 'a2', createdAt: at(0), updatedAt: at(0) + 100 }),
        activity({ id: 'a3', createdAt: at(-1), updatedAt: at(-1) + 100 }),
        activity({ id: 'a4', createdAt: at(-3), updatedAt: at(-3) + 100 }),
        activity({ id: 'a5', createdAt: at(-4), updatedAt: at(-4) + 100 })
      ])
    ]
    const todayStart = new Date(2026, 11, 17, 0, 0, 0).getTime()
    const mondayStart = new Date(2026, 11, 14, 0, 0, 0).getTime()

    const today = buildToolUsageAnalytics(sessions, {
      now,
      periodStart: todayStart,
      trendDays: 1
    })
    expect(today.trendDays).toBe(1)
    expect(today.rows[0].dailyCalls).toEqual([2])
    expect(today.rows[0].calls).toBe(2)

    // Monday 12-14 … Thursday 12-17: the Sunday call drops out of both series and count.
    const week = buildToolUsageAnalytics(sessions, {
      now,
      periodStart: mondayStart,
      trendDays: 4
    })
    expect(week.trendDays).toBe(4)
    expect(week.rows[0].dailyCalls).toEqual([1, 0, 1, 2])
    expect(week.rows[0].dailyCalls.reduce((total, count) => total + count, 0)).toBe(
      week.rows[0].calls
    )
    expect(week.rows[0].calls).toBe(4)
  })

  it('clamps the trend window to the 30-day axis the panel keeps', () => {
    const narrow = buildToolUsageAnalytics([], { trendDays: 0 })
    const wide = buildToolUsageAnalytics([], { trendDays: 90 })
    expect(narrow.trendDays).toBe(1)
    expect(wide.trendDays).toBe(30)
  })

  it('reports how many tools the row limit cut, so a 20-row table is not read as the whole period', () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      activity({ id: `a${index}`, providerToolName: `tool_${String(index).padStart(2, '0')}` })
    )

    const limited = buildToolUsageAnalytics([session('s1', many)])
    expect(limited.rows).toHaveLength(20)
    expect(limited.matchedTools).toBe(25)

    const complete = buildToolUsageAnalytics([session('s1', many)], {
      limit: Number.POSITIVE_INFINITY
    })
    expect(complete.rows).toHaveLength(25)
    expect(complete.matchedTools).toBe(25)
  })

  it('splits a step’s reported tokens across the calls that step proposed, and rounds once per row', () => {
    const analytics = buildToolUsageAnalytics([
      session('s1', [
        // One step proposed three calls: read twice and list once. The 120/30 step total is shared.
        activity({
          id: 'a1',
          providerToolName: 'read',
          toolStepTokens: { inputTokens: 120, outputTokens: 30, stepCalls: 3 }
        }),
        activity({
          id: 'a2',
          providerToolName: 'read',
          toolStepTokens: { inputTokens: 120, outputTokens: 30, stepCalls: 3 }
        }),
        activity({
          id: 'a3',
          providerToolName: 'list',
          toolStepTokens: { inputTokens: 120, outputTokens: 30, stepCalls: 3 }
        }),
        // A later single-call step reports its own totals.
        activity({
          id: 'a4',
          providerToolName: 'read',
          toolStepTokens: { inputTokens: 10, outputTokens: 5, stepCalls: 1 }
        })
      ])
    ])

    const read = analytics.rows.find((candidate) => candidate.tool === 'read')
    const list = analytics.rows.find((candidate) => candidate.tool === 'list')
    // read: 2 × (120/3) + 10 = 90 input, 2 × (30/3) + 5 = 25 output.
    expect(read?.inputTokens).toBe(90)
    expect(read?.outputTokens).toBe(25)
    // list: one third of the shared step → 40 / 10.
    expect(list?.inputTokens).toBe(40)
    expect(list?.outputTokens).toBe(10)
  })

  it('leaves the token fields absent when no step reported usage — unknown, not zero', () => {
    const analytics = buildToolUsageAnalytics([
      session('s1', [
        activity({ id: 'a1', providerToolName: 'read' }),
        activity({
          id: 'a2',
          providerToolName: 'list',
          toolStepTokens: { inputTokens: 60, outputTokens: 12, stepCalls: 2 }
        })
      ])
    ])

    const read = analytics.rows.find((candidate) => candidate.tool === 'read')
    expect(read).toBeDefined()
    expect(read?.inputTokens).toBeUndefined()
    expect(read?.outputTokens).toBeUndefined()
    expect('inputTokens' in (read ?? {})).toBe(false)
  })

  it('trusts the provider name over the display title, and falls back when it is absent', () => {
    expect(toolActivityName(activity({}) as never)).toBe('chem_descriptors')
    expect(
      toolActivityName(activity({ providerToolName: undefined, title: 'Running tests' }) as never)
    ).toBe('Running tests')
  })
})
