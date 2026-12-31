// Publishes every committed Session save to main-process listeners.
//
// S1 (2026-12-31): the reviewer's fix loop waited for its correction turn to reach durable storage by
// reloading the Session every 50 ms for up to 30 s (`waitForCorrectionAgentMessage`). That is a question
// asked 600 times about a fact that changes once — and on 2026-12-31 three such waits gave up with
// `agent-message-incomplete` under a 17 s event-loop stall while the write was still queued. The write
// itself is the answer: `SessionPersistenceCoordinator.saveSession` knows the instant the JSON is
// durable, so it says so here and the wait reacts to it instead of guessing with a timer.
//
// Kept dependency-free (one map, no logger) so both the persistence coordinator and the reviewer
// orchestrator can import it without forming a cycle. Listeners are per Session id, and a listener
// that throws is swallowed: a diagnostic subscription must never fail a save that already landed.

import type { PersistedChatSession } from '../../shared/session-persistence'

type SavedSessionListener = (session: PersistedChatSession) => void

const listeners = new Map<string, Set<SavedSessionListener>>()

export const publishSessionSaved = (session: PersistedChatSession): void => {
  const set = listeners.get(session.id)
  if (!set) return
  for (const listener of [...set]) {
    try {
      listener(session)
    } catch {
      // A listener is an observer; its failure is not the save's.
    }
  }
}

export const subscribeSessionSaved = (
  sessionId: string,
  listener: SavedSessionListener
): (() => void) => {
  let set = listeners.get(sessionId)
  if (!set) {
    set = new Set()
    listeners.set(sessionId, set)
  }
  const owned = set
  owned.add(listener)
  return () => {
    owned.delete(listener)
    if (owned.size === 0 && listeners.get(sessionId) === owned) listeners.delete(sessionId)
  }
}
