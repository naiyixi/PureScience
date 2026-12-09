// The conversation outlives a turn.
//
// The built-in runtime is assembled per turn: `createPureBioAgent` runs once and is dropped. So an agent
// that kept its own message list would forget everything the moment the answer is rendered — the second
// prompt would arrive with no memory of the first, and the model would re-ask what the user just said. That
// is not a model limitation, it is a missing seam: `AgentRuntime.run` has accepted `history` all along, and
// nothing ever passed any.
//
// Three rules, each of which is a way this could go wrong instead:
//  * A session's workspace root is part of the key. Tool results name paths relative to the root they ran
//    in; replaying them against another root would describe files the model never touched. A changed root
//    starts a new conversation.
//  * The tail is bounded by messages, not by turns: one long tool round is allowed to be big, a session
//    that ran all night is not. Trim from the front, and never start the history on a message that answers
//    a call the model can no longer see — an orphan `tool` message is worse than a shorter history.
//  * The map is bounded by sessions, least recently used first: a session that has not asked for a turn in
//    a while is the right thing to forget. Forgetting costs context, never user data on disk.

import type { AgentMessage } from '../agent-runtime/types'

export type BuiltinConversation = {
  /** What the next prompt starts from. Never contains a system message — the assembler owns that. */
  history: () => AgentMessage[]
  /** Replaces the stored conversation with what the run actually saw and produced. */
  replace: (messages: readonly AgentMessage[]) => void
}

export type BuiltinConversations = {
  /** The conversation for this session, or a fresh one when the session is new or its root changed. */
  forSession: (sessionId: string, root: string) => BuiltinConversation
  /** How many sessions currently hold a conversation — for the test that proves the bound. */
  size: () => number
}

export const DEFAULT_BUILTIN_CONVERSATION_SESSIONS = 32
export const DEFAULT_BUILTIN_CONVERSATION_MESSAGES = 200

/**
 * Cuts the conversation down to its last `limit` messages without leaving a hole.
 *
 * A history that starts on an assistant message carrying tool calls, or on a `tool` message, tells the
 * model about a call whose result (or whose request) is not there. Dropping forward to the first user
 * message keeps every kept message answerable.
 */
const trimToAnswerableTail = (messages: readonly AgentMessage[], limit: number): AgentMessage[] => {
  if (messages.length <= limit) return [...messages]
  let start = messages.length - limit
  while (start < messages.length && messages[start]?.role !== 'user') start += 1
  // No user message in the tail at all (a single very long turn): keep the tail as it is rather than
  // returning an empty history — the run that produced it is the only context available.
  return start >= messages.length ? messages.slice(messages.length - limit) : messages.slice(start)
}

export const createBuiltinConversations = (
  sessions: number = DEFAULT_BUILTIN_CONVERSATION_SESSIONS,
  messages: number = DEFAULT_BUILTIN_CONVERSATION_MESSAGES
): BuiltinConversations => {
  const stored = new Map<string, { root: string; messages: AgentMessage[] }>()
  const bound = Math.max(1, Math.round(sessions))
  const limit = Math.max(1, Math.round(messages))

  const forSession = (sessionId: string, root: string): BuiltinConversation => {
    const existing = stored.get(sessionId)
    if (existing && existing.root === root) {
      // Re-insert: Map iteration order is insertion order, and eviction takes the front.
      stored.delete(sessionId)
      stored.set(sessionId, existing)
      return {
        history: () => [...existing.messages],
        replace: (next) => {
          existing.messages = trimToAnswerableTail(next, limit)
        }
      }
    }
    const entry = { root, messages: [] as AgentMessage[] }
    stored.delete(sessionId)
    stored.set(sessionId, entry)
    while (stored.size > bound) {
      const oldest = stored.keys().next().value
      if (oldest === undefined) break
      stored.delete(oldest)
    }
    return {
      history: () => [...entry.messages],
      replace: (next) => {
        entry.messages = trimToAnswerableTail(next, limit)
      }
    }
  }

  return { forSession, size: () => stored.size }
}
