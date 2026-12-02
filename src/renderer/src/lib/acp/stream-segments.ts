// Assistant text from adapters that never send a `messageId` is coalesced here.
//
// Measured 2026-12-01 on this machine's real sessions: hermes stored 226 messages for one turn with a
// median of 2 characters, deepseek-harness stored 1257 messages totalling 2436 characters. Every chunk
// became its own message because the fallback stream id was the *event* id — unique per chunk — so
// nothing ever merged. `messageId` is optional in the ACP schema and those two adapters simply omit it;
// claude-code sends one, which is why its transcripts stayed coherent.
//
// A turn is keyed by `promptMessageId` (falling back to `runId`, then the session). Within a turn the
// text is one stream until a *new* tool call arrives: text written before and after a tool card must
// stay in two messages, otherwise the card lands after text that was written later. Tool *updates*
// repeat the same `toolCallId` and must not rotate the segment, or a single slow tool would shred the
// reply into one message per progress tick.
export type AssistantSegment = { turnKey: string; index: number; lastToolCallId?: string }

export interface AssistantTextIdentity {
  promptMessageId?: string
  runId?: string
}

export interface AssistantToolIdentity extends AssistantTextIdentity {
  toolCallId?: string
}

export interface AssistantSegmentTracker {
  /** Stream id for an assistant chunk that carries no `messageId`. */
  streamIdFor: (sessionId: string, event: AssistantTextIdentity) => string
  /** Ends the open segment when a tool call that has not been seen before starts. */
  noteToolActivity: (sessionId: string, event: AssistantToolIdentity) => void
  /** Drops bookkeeping for a session (turn finished, session closed). */
  forget: (sessionId: string) => void
}

export const assistantTurnKey = (sessionId: string, event: AssistantTextIdentity): string =>
  event.promptMessageId ?? event.runId ?? sessionId

export const assistantSegmentStreamId = (turnKey: string, index: number): string =>
  `${turnKey}#assistant-${index}`

export const createAssistantSegmentTracker = (): AssistantSegmentTracker => {
  const open = new Map<string, AssistantSegment>()

  const adopt = (sessionId: string, turnKey: string): AssistantSegment => {
    const current = open.get(sessionId)
    if (current && current.turnKey === turnKey) return current
    const next: AssistantSegment = { turnKey, index: 1 }
    open.set(sessionId, next)
    return next
  }

  return {
    streamIdFor: (sessionId, event) => {
      const turnKey = assistantTurnKey(sessionId, event)
      const current = adopt(sessionId, turnKey)
      return assistantSegmentStreamId(turnKey, current.index)
    },
    noteToolActivity: (sessionId, event) => {
      const turnKey = assistantTurnKey(sessionId, event)
      const current = adopt(sessionId, turnKey)
      const toolCallId = event.toolCallId
      // Updates for the tool already open keep the segment: only a genuinely new call splits the text.
      if (toolCallId !== undefined && toolCallId === current.lastToolCallId) return
      open.set(sessionId, {
        turnKey,
        index: current.index + 1,
        ...(toolCallId ? { lastToolCallId: toolCallId } : {})
      })
    },
    forget: (sessionId) => {
      open.delete(sessionId)
    }
  }
}
