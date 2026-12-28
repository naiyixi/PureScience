import { describe, expect, it } from 'vitest'

import { createAssistantSegmentTracker } from './stream-segments'

describe('assistant segment tracker', () => {
  it('keeps one stream id for every chunk of a turn', () => {
    const tracker = createAssistantSegmentTracker()
    const turn = { promptMessageId: 'prompt-1' }

    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-1')
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-1')
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-1')
  })

  it('starts a new stream for a new turn', () => {
    const tracker = createAssistantSegmentTracker()
    expect(tracker.streamIdFor('session-1', { promptMessageId: 'prompt-1' })).toBe(
      'prompt-1#assistant-1'
    )
    expect(tracker.streamIdFor('session-1', { promptMessageId: 'prompt-2' })).toBe(
      'prompt-2#assistant-1'
    )
  })

  it('falls back to the run id and then the session when a turn has no prompt id', () => {
    const tracker = createAssistantSegmentTracker()
    expect(tracker.streamIdFor('session-1', { runId: 'run-9' })).toBe('run-9#assistant-1')
    expect(tracker.streamIdFor('session-2', {})).toBe('session-2#assistant-1')
  })

  it('rotates once per new tool call and ignores repeated updates for the same call', () => {
    const tracker = createAssistantSegmentTracker()
    const turn = { promptMessageId: 'prompt-1' }
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-1')

    tracker.noteToolActivity('session-1', { ...turn, toolCallId: 'call-1' })
    tracker.noteToolActivity('session-1', { ...turn, toolCallId: 'call-1' })
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-2')

    tracker.noteToolActivity('session-1', { ...turn, toolCallId: 'call-2' })
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-3')
  })

  it('does not rotate the live turn because of a late tool event from an earlier turn', () => {
    const tracker = createAssistantSegmentTracker()
    tracker.streamIdFor('session-1', { promptMessageId: 'prompt-2' })

    tracker.noteToolActivity('session-1', { promptMessageId: 'prompt-1', toolCallId: 'call-1' })

    expect(tracker.streamIdFor('session-1', { promptMessageId: 'prompt-2' })).toBe(
      'prompt-2#assistant-1'
    )
  })

  it('forgets a session on request', () => {
    const tracker = createAssistantSegmentTracker()
    tracker.streamIdFor('session-1', { promptMessageId: 'prompt-1' })
    tracker.noteToolActivity('session-1', { promptMessageId: 'prompt-1', toolCallId: 'call-1' })

    tracker.forget('session-1')

    expect(tracker.streamIdFor('session-1', { promptMessageId: 'prompt-1' })).toBe(
      'prompt-1#assistant-1'
    )
  })

  it('opens a new segment after breakTurn even for the same promptMessageId (PB-8 correction turn)', () => {
    const tracker = createAssistantSegmentTracker()
    const turn = { promptMessageId: 'prompt-1' }
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-1')
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-1')

    // `stop` ends the turn; the reviewer's [Auditor] correction carries the same provenance prompt id.
    tracker.breakTurn('session-1')
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-2')
    expect(tracker.streamIdFor('session-1', turn)).toBe('prompt-1#assistant-2')

    // A different turn key still starts at its own index 1.
    expect(tracker.streamIdFor('session-1', { promptMessageId: 'prompt-2' })).toBe(
      'prompt-2#assistant-1'
    )
  })
})
