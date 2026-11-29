import { describe, expect, it } from 'vitest'
import { UsageLedger, formatTokens, usageFromReport } from './usage'

describe('usage ledger', () => {
  it('separates an unreported turn from a free one', () => {
    const ledger = new UsageLedger()
    ledger.record({
      provider: 'deepseek',
      model: 'v4',
      turn: 1,
      at: 1,
      inputTokens: 100,
      outputTokens: 50
    })
    ledger.record({ provider: 'deepseek', model: 'v4', turn: 2, at: 2 })

    const snapshot = ledger.snapshot()

    expect(snapshot.turns).toBe(2)
    expect(snapshot.unreportedTurns).toBe(1)
    expect(snapshot.byProvider[0]).toMatchObject({ key: 'deepseek', turns: 2, reportedTurns: 1 })
  })

  it('keeps per-model totals so a mid-session provider switch is visible', () => {
    const ledger = new UsageLedger()
    ledger.record({
      provider: 'deepseek',
      model: 'v4',
      turn: 1,
      at: 1,
      inputTokens: 10,
      outputTokens: 5
    })
    ledger.record({
      provider: 'zhipu',
      model: 'glm-4.6',
      turn: 2,
      at: 2,
      inputTokens: 1_000,
      outputTokens: 500
    })

    const snapshot = ledger.snapshot()

    expect(snapshot.byModel.map((slice) => slice.key)).toEqual(['zhipu/glm-4.6', 'deepseek/v4'])
    expect(snapshot.inputTokens).toBe(1_010)
    expect(snapshot.outputTokens).toBe(505)
  })

  it('adds cached input separately instead of folding it into input', () => {
    const ledger = new UsageLedger()
    ledger.record({
      provider: 'deepseek',
      model: 'v4',
      turn: 1,
      at: 1,
      inputTokens: 100,
      cachedInputTokens: 80
    })

    const snapshot = ledger.snapshot()

    expect(snapshot.inputTokens).toBe(100)
    expect(snapshot.cachedInputTokens).toBe(80)
  })

  it('hands out a snapshot that cannot mutate the ledger', () => {
    const ledger = new UsageLedger()
    ledger.record({ provider: 'deepseek', model: 'v4', turn: 1, at: 1, inputTokens: 10 })

    const first = ledger.snapshot()
    first.byProvider[0].inputTokens = 9_999

    expect(ledger.snapshot().byProvider[0].inputTokens).toBe(10)
  })

  it('says how many turns had no usage in the status line', () => {
    const ledger = new UsageLedger()
    ledger.record({
      provider: 'deepseek',
      model: 'v4',
      turn: 1,
      at: 1,
      inputTokens: 1_200,
      outputTokens: 3_400
    })
    ledger.record({ provider: 'deepseek', model: 'v4', turn: 2, at: 2 })

    const lines = ledger.summaryLines()

    expect(lines[0]).toContain('1.2k in / 3.4k out')
    expect(lines[0]).toContain('1 unreported')
  })

  it('formats small and large counts without lying about magnitude', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(1_000)).toBe('1.0k')
    expect(formatTokens(123_456)).toBe('123.5k')
  })

  it('carries only the fields the provider actually sent', () => {
    expect(usageFromReport({ inputTokens: 5 })).toEqual({ inputTokens: 5 })
    expect(usageFromReport({})).toEqual({})
  })
})
