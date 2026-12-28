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
  /**
   * Ends the turn that is currently streaming: the next assistant chunk of the same turn key opens a
   * NEW segment instead of extending the message that was just finalized.
   *
   * Measured on a real window 2026-12-28 (PB-8): the reviewer's [Auditor] correction turn runs under
   * the provenance Prompt of the turn it corrects (the durable graph has no Prompt of its own for it,
   * see reviewer/orchestrator.ts), so its built-in runtime events carry the SAME promptMessageId as the
   * reply they correct. Without a turn boundary after `stop`, the correction reply merged into the
   * original agent message (same streamId), the fix loop's wait for "a new agent message" saw
   * `newMessages: 0` after 561 polls, refused a stale re-review, and left the finding `unaddressed`.
   */
  breakTurn: (sessionId: string) => void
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
    breakTurn: (sessionId) => {
      const current = open.get(sessionId)
      // Move the cursor past the segment that just finished while keeping the same turn key: the next
      // chunk under that key must not resolve to the finalized message's stream id again. A different
      // turn key adopt()s index 1 as usual.
      if (current) {
        open.set(sessionId, { turnKey: current.turnKey, index: current.index + 1 })
      }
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
