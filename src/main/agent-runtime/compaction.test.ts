import { describe, expect, it } from 'vitest'
import { compactTranscript, DEFAULT_COMPACTION_POLICY, type TranscriptEntry } from './compaction'

// The old budget was 48,000 characters (~12k tokens): a research turn folded three times in seven minutes
// while the selected model carried a 1M-token window. The default has to stay a safety valve for small
// windows, not a knee-jerk fold for any real task.
describe('default compaction policy', () => {
  it('keeps the default character budget large enough for a full research transcript', () => {
    expect(DEFAULT_COMPACTION_POLICY.maxCharacters).toBeGreaterThanOrEqual(200_000)
  })
})

const entry = (
  turn: number,
  role: TranscriptEntry['role'],
  text: string,
  extra: Partial<TranscriptEntry> = {}
): TranscriptEntry => ({ turn, role, text, ...extra })

// Plain assistant turns, one per turn number.
const turns = (count: number, size = 100): TranscriptEntry[] =>
  Array.from({ length: count }, (_, index) => entry(index + 1, 'assistant', 'x'.repeat(size)))

// Turns that each carry a tool call and its result.
const toolTurns = (count: number, size = 50): TranscriptEntry[] =>
  Array.from({ length: count }, (_, index) => [
    entry(index + 1, 'assistant', 'c'.repeat(size), { toolName: 'read' }),
    entry(index + 1, 'tool', 'r'.repeat(size), { toolName: 'read' })
  ]).flat()

describe('transcript compaction', () => {
  it('leaves a transcript that fits completely alone', () => {
    const result = compactTranscript([entry(1, 'user', 'hi'), entry(1, 'assistant', 'hello')], {
      maxCharacters: 1_000
    })

    expect(result.status).toBe('within-budget')
    expect(result.entries).toHaveLength(2)
    expect(result.folded).toEqual([])
  })

  it('folds oldest turns first and stops as soon as it fits', () => {
    const result = compactTranscript(turns(10, 100), { maxCharacters: 600, keepTailTurns: 2 })

    expect(result.status).toBe('compacted')
    // The summary line counts against the budget as well.
    expect(result.charactersAfter).toBeLessThanOrEqual(600)
    // Not everything was thrown away: folding more than needed would discard usable context.
    expect(result.folded.length).toBeLessThan(8)
    expect(result.folded[0].turn).toBe(1)
  })

  it('keeps the last turns verbatim even when they are the largest', () => {
    const result = compactTranscript(
      [...turns(6, 10), entry(7, 'user', 'the most recent question')],
      {
        maxCharacters: 600,
        keepTailTurns: 1
      }
    )

    expect(result.entries.some((item) => item.text === 'the most recent question')).toBe(true)
    expect(result.folded.some((item) => item.turn === 7)).toBe(false)
  })

  it('never folds a pinned instruction', () => {
    const entries = [
      entry(1, 'user', 'ALWAYS write the file in UTF-8', { pinned: true }),
      ...turns(8, 200)
    ]
    const result = compactTranscript(entries, { maxCharacters: 900, keepTailTurns: 1 })

    expect(
      result.entries.some((item) => item.text.includes('ALWAYS write the file in UTF-8'))
    ).toBe(true)
    expect(result.folded.some((item) => item.turn === 1)).toBe(false)
  })

  it('says what it folded and how much', () => {
    const result = compactTranscript(toolTurns(10, 50), { maxCharacters: 400, keepTailTurns: 1 })

    expect(result.summary).toContain('folded')
    expect(result.summary).toContain('message(s)')
    expect(result.summary).toContain('tool result(s)')
    expect(result.summary).toContain('kept pinned instructions')
    expect(result.charactersBefore).toBeGreaterThan(result.charactersAfter)
  })

  it('folds a tool call together with its result, never one without the other', () => {
    const entries = [
      entry(1, 'assistant', 'c'.repeat(300), { toolName: 'read' }),
      entry(1, 'tool', 'r'.repeat(300), { toolName: 'read' }),
      ...turns(4, 50)
    ]
    const result = compactTranscript(entries, { maxCharacters: 400, keepTailTurns: 1 })

    const survivedCall = result.entries.some(
      (item) => item.role === 'assistant' && item.toolName === 'read'
    )
    const survivedResult = result.entries.some(
      (item) => item.role === 'tool' && item.toolName === 'read'
    )

    expect(survivedCall).toBe(survivedResult)
    expect(result.folded.some((item) => item.turn === 1)).toBe(true)
  })

  it('refuses to pretend it compacted when only pinned text and the tail remain', () => {
    const entries = [
      entry(1, 'user', 'p'.repeat(500), { pinned: true }),
      entry(2, 'user', 'q'.repeat(500))
    ]

    expect(() => compactTranscript(entries, { maxCharacters: 100, keepTailTurns: 1 })).toThrow(
      /nothing can be folded/
    )
  })

  it('flags a transcript that is still over budget after folding everything foldable', () => {
    const entries = [
      entry(1, 'assistant', 'a'.repeat(20)),
      entry(2, 'assistant', 'q'.repeat(2_000))
    ]

    const result = compactTranscript(entries, { maxCharacters: 100, keepTailTurns: 1 })

    expect(result.status).toBe('compacted')
    expect(result.folded.map((item) => item.turn)).toEqual([1])
    expect(result.overBudgetAfterCompaction).toBe(true)
  })
})
