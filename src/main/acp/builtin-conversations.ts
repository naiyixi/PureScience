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
//  * The tail is bounded by messages AND by characters: one long tool round is allowed to be big, a session
//    that ran all night (or 200 messages padded with megabyte tool outputs) is not. Trim from the front,
//    and never start the history on a message that answers a call the model can no longer see — an orphan
//    `tool` message is worse than a shorter history.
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
// Characters of message payload a session's conversation may hold, across all kept messages. A message
// count alone does not bound memory: one tool round can return a megabyte of text and 200 of those is
// hundreds of MB of live strings per session, multiplied by every session in the map (the main-process
// heap peaked at ~2 GB during long tool-heavy sessions on the 8.5 GB developer machine). 2M characters
// is a few hundred thousand tokens of context — far more than the 200-message tail usually holds — so
// ordinary sessions are untouched; only a tail padded with huge tool outputs gets cut, and always from
// the front (oldest first), on a turn boundary.
export const DEFAULT_BUILTIN_CONVERSATION_CHARS = 2_000_000

// Rough payload size of one message: its text plus the serialized arguments of any tool calls. Good
// enough for a memory budget — it must not allocate the serialized message just to weigh it.
const messageChars = (message: AgentMessage): number => {
  let chars = message.text.length
  for (const call of message.toolCalls ?? []) {
    chars += call.name.length + JSON.stringify(call.arguments ?? {}).length
  }
  return chars
}

/**
 * Cuts the conversation down to its last `limit` messages and its last `maxChars` characters without
 * leaving a hole. Kept as one function because the two cuts answer the same question — where may a
 * history start — and both must land on a turn boundary.
 *
 * A history that starts on a `tool` message tells the model about a result whose call it cannot see, and
 * the vendor refuses the whole request: `HTTP 400 — Messages with role 'tool' must be a response to a
 * preceding message with 'tool_calls'` (measured 2026-12-28, session efe09996, where one prompt of 107
 * tool rounds left 229 messages and the 200-message tail began on a tool result; the reviewer's correction
 * turn then died before its first reply). So the cut walks forward to the next turn boundary: a `user`
 * message, or the `assistant` message that opened a tool round (its results follow it, so that history is
 * answerable — an assistant-first tail is accepted by the provider, as the compaction path already sends
 * one). Walking only to the next `user` message was the bug: a single long prompt has no second user
 * message at all, so the walk ran off the end and the fallback took the raw slice.
 */
const trimToAnswerableTail = (
  messages: readonly AgentMessage[],
  limit: number,
  maxChars: number
): AgentMessage[] => {
  let start = Math.max(0, messages.length - limit)
  if (Number.isFinite(maxChars)) {
    const withinLimit = messages.length <= limit
    let used = 0
    let budgetStart = messages.length
    for (let index = messages.length - 1; index >= start; index -= 1) {
      const size = messageChars(messages[index] as AgentMessage)
      // The newest message is always kept, even when it alone is larger than the budget: dropping it
      // would forget the turn that just ran.
      if (budgetStart < messages.length && used + size > maxChars) break
      used += size
      budgetStart = index
    }
    if (withinLimit && budgetStart === 0) return [...messages]
    start = Math.max(start, budgetStart)
  } else if (messages.length <= limit) {
    return [...messages]
  }
  while (
    start < messages.length &&
    messages[start]?.role !== 'user' &&
    messages[start]?.role !== 'assistant'
  ) {
    start += 1
  }
  // Nothing answerable left (a tail of nothing but tool results): an empty history is shorter, not wrong.
  return start >= messages.length ? [] : messages.slice(start)
}

export const createBuiltinConversations = (
  sessions: number = DEFAULT_BUILTIN_CONVERSATION_SESSIONS,
  messages: number = DEFAULT_BUILTIN_CONVERSATION_MESSAGES,
  maxChars: number = DEFAULT_BUILTIN_CONVERSATION_CHARS
): BuiltinConversations => {
  const stored = new Map<string, { root: string; messages: AgentMessage[] }>()
  const bound = Math.max(1, Math.round(sessions))
  const limit = Math.max(1, Math.round(messages))
  const charBudget = maxChars > 0 ? maxChars : Number.POSITIVE_INFINITY

  const forSession = (sessionId: string, root: string): BuiltinConversation => {
    const existing = stored.get(sessionId)
    if (existing && existing.root === root) {
      // Re-insert: Map iteration order is insertion order, and eviction takes the front.
      stored.delete(sessionId)
      stored.set(sessionId, existing)
      return {
        history: () => [...existing.messages],
        replace: (next) => {
          existing.messages = trimToAnswerableTail(next, limit, charBudget)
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
        entry.messages = trimToAnswerableTail(next, limit, charBudget)
      }
    }
  }

  return { forSession, size: () => stored.size }
}
