import { describe, expect, it } from 'vitest'

import { createBuiltinConversations } from './builtin-conversations'
import type { AgentMessage } from '../agent-runtime/types'

const message = (role: AgentMessage['role'], text: string, toolCallId?: string): AgentMessage => ({
  id: `${role}-${text}`,
  role,
  text,
  ...(toolCallId === undefined ? {} : { toolCallId }),
  createdAt: 0
})

describe('built-in conversations', () => {
  it('starts empty, keeps what the turn produced, and hands it back on the next prompt', () => {
    const conversations = createBuiltinConversations()
    const conversation = conversations.forSession('s1', '/work')

    expect(conversation.history()).toEqual([])

    conversation.replace([message('user', 'first question'), message('assistant', 'first answer')])

    // A second lookup for the same session and root is the same conversation — this is the whole point: the
    // turn that will read it is a different object from the one that wrote it.
    expect(conversations.forSession('s1', '/work').history()).toEqual([
      message('user', 'first question'),
      message('assistant', 'first answer')
    ])
  })

  it('starts a new conversation when the workspace root changed', () => {
    const conversations = createBuiltinConversations()
    conversations.forSession('s1', '/work').replace([message('user', 'hello from work')])

    // Tool results name paths relative to the root they ran in; replaying them under another root would
    // describe files the model never touched.
    expect(conversations.forSession('s1', '/other').history()).toEqual([])
    expect(conversations.size()).toBe(1)
  })

  it('keeps the tail bounded and never starts on a message that answers an unseen call', () => {
    const conversations = createBuiltinConversations(4, 4)
    const conversation = conversations.forSession('s1', '/work')

    conversation.replace([
      message('user', 'turn one'),
      message('assistant', 'answer one'),
      message('user', 'turn two'),
      {
        id: 'assistant-call',
        role: 'assistant',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'a.txt' } }],
        createdAt: 0
      },
      message('tool', 'tool output', 'call-1'),
      message('assistant', 'answer two')
    ])

    const kept = conversation.history()
    expect(kept.length).toBeLessThanOrEqual(4)
    // The naive tail (assistant with calls, tool, assistant) would start on a message whose request is
    // gone; trimming forward keeps the kept messages answerable from the top.
    expect(kept[0]?.role).toBe('user')
    const callIds = new Set(kept.flatMap((entry) => (entry.toolCalls ?? []).map((call) => call.id)))
    for (const entry of kept) {
      if (entry.role === 'tool') expect(callIds.has(entry.toolCallId ?? '')).toBe(true)
    }
  })

  it('forgets the least recently used session, not the one that just asked', () => {
    const conversations = createBuiltinConversations(2, 10)
    conversations.forSession('a', '/work').replace([message('user', 'a')])
    conversations.forSession('b', '/work').replace([message('user', 'b')])

    // Touching `a` makes `b` the oldest, so the third session evicts `b`.
    expect(conversations.forSession('a', '/work').history()).toHaveLength(1)
    conversations.forSession('c', '/work').replace([message('user', 'c')])

    expect(conversations.size()).toBe(2)
    expect(conversations.forSession('a', '/work').history()).toEqual([message('user', 'a')])
    expect(conversations.forSession('b', '/work').history()).toEqual([])
  })

  it('hands out a copy, so a caller cannot mutate the stored history', () => {
    const conversations = createBuiltinConversations()
    const conversation = conversations.forSession('s1', '/work')
    conversation.replace([message('user', 'keep me')])

    const history = conversation.history()
    history.length = 0

    expect(conversation.history()).toHaveLength(1)
  })
})
