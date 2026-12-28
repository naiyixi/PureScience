import { describe, expect, it } from 'vitest'
import { compactTranscript, type TranscriptEntry } from './compaction'

// What value-aware compaction owes the caller:
//  * a large `read` (or `repo_map`/`search`/`list`) is elided before a turn is folded, because the model can
//    ask for it again;
//  * a `shell` or `verify` result is not elided — replaying a check that already happened is a different
//    claim, and a command may have had side effects;
//  * the tail turns stay verbatim, and a pinned entry is never elided;
//  * the receipt says which tool, how many characters, and that they are recoverable.

const entry = (
  role: 'user' | 'assistant' | 'tool',
  turn: number,
  text: string,
  extra: { toolName?: string; pinned?: boolean } = {}
): TranscriptEntry => ({ role, turn, text, ...extra })

const big = (characters: number): string => 'x'.repeat(characters)

describe('value-aware compaction', () => {
  it('elides a large re-obtainable tool output before folding any turn', () => {
    const result = compactTranscript(
      [
        entry('user', 1, 'please summarise the module'),
        entry('tool', 1, big(1200), { toolName: 'read' }),
        entry('assistant', 2, 'done')
      ],
      // With the 200-char preview the marker is ~320 chars, so the fixture needs an output whose removal
      // really is the cheap saving (the previous 400-char fixture no longer fits a 300-char budget).
      { maxCharacters: 700, keepTailTurns: 1, elideToolOutputCharacters: 50 }
    )

    expect(result.status).toBe('compacted')
    expect(result.folded).toEqual([])
    expect(result.elided).toEqual([{ turn: 1, toolName: 'read', characters: 1200 }])

    const toolText = result.entries.find((candidate) => candidate.role === 'tool')?.text ?? ''
    expect(toolText).toContain('[elided read output: 1200 characters')
    expect(toolText).toContain('Preview: xxx')
    expect(toolText).toContain('call read again')
    expect(result.summary).toContain('can be fetched again by calling the tool')
  })

  it('will not elide a shell result: replaying a command is not replaying a read', () => {
    const result = compactTranscript(
      [
        entry('user', 1, 'run the migration'),
        entry('tool', 1, big(400), { toolName: 'shell' }),
        entry('assistant', 2, 'done')
      ],
      { maxCharacters: 300, keepTailTurns: 1, elideToolOutputCharacters: 50 }
    )

    expect(result.elided).toEqual([])
    expect(result.folded.length).toBeGreaterThan(0)
  })

  it('leaves the verbatim tail alone, even when the big output sits there', () => {
    const result = compactTranscript(
      [
        entry('user', 1, 'open the file'),
        entry('tool', 2, big(400), { toolName: 'read' }),
        entry('assistant', 2, 'here it is')
      ],
      { maxCharacters: 300, keepTailTurns: 1, elideToolOutputCharacters: 50 }
    )

    expect(result.elided).toEqual([])
    expect(result.overBudgetAfterCompaction).toBe(true)
  })

  it('never elides a pinned entry, and says so by refusing rather than trimming it', () => {
    const pinnedTool = entry('tool', 1, big(400), { toolName: 'read', pinned: true })
    expect(() =>
      compactTranscript(
        [
          entry('user', 1, 'pinned instruction', { pinned: true }),
          pinnedTool,
          entry('assistant', 2, 'done')
        ],
        { maxCharacters: 300, keepTailTurns: 1, elideToolOutputCharacters: 50 }
      )
    ).toThrow(/nothing can be folded/i)
  })

  it('falls back to folding turns when eliding was not enough, and reports both', () => {
    const result = compactTranscript(
      [
        entry('tool', 1, big(300), { toolName: 'read' }),
        entry('tool', 2, big(300), { toolName: 'repo_map' }),
        entry('assistant', 2, 'done'),
        entry('assistant', 3, 'still here')
      ],
      { maxCharacters: 200, keepTailTurns: 1, elideToolOutputCharacters: 50 }
    )

    expect(result.elided).toHaveLength(2)
    expect(result.folded.length).toBeGreaterThan(0)
    expect(result.summary).toContain('[elided 2 large tool output(s)')
    expect(result.summary).toContain('[folded')
  })

  it('does nothing at all when the transcript already fits', () => {
    const result = compactTranscript(
      [entry('user', 1, 'hi'), entry('tool', 1, big(40), { toolName: 'read' })],
      { maxCharacters: 10_000, keepTailTurns: 1, elideToolOutputCharacters: 5 }
    )

    expect(result.status).toBe('within-budget')
    expect(result.elided).toEqual([])
  })
})
