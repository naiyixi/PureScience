import { describe, expect, it } from 'vitest'
import { createTranscriptCompactor } from './compaction'
import { OpenAiStreamAssembler } from './openai-sse'
import { AgentRuntime } from './turn-loop'
import { ToolRegistry } from './tool-registry'
import type { AgentMessage, ProviderAdapter, ProviderDelta, TurnEvent } from './types'

// Wiring tests: the pieces exist in isolation elsewhere in this directory. These check that usage and
// compaction actually reach the turn loop. Accounting travels on the event stream alone — the caller puts
// the numbers on the turn's message, which is what the panel and the exported record read.

const scripted = (turns: ProviderDelta[][]): ProviderAdapter => ({
  name: 'scripted',
  async *stream(): AsyncIterable<ProviderDelta> {
    for (const deltas of turns) {
      for (const delta of deltas) yield delta
    }
  }
})

const collect = async (runtime: AgentRuntime, input = 'go'): Promise<TurnEvent[]> => {
  const events: TurnEvent[] = []
  for await (const event of runtime.run(input)) events.push(event)
  return events
}

describe('usage reaches the caller through the loop', () => {
  it('echoes a reported sample on the event stream with the numbers the provider sent', async () => {
    const runtime = new AgentRuntime({
      provider: scripted([
        [
          { kind: 'text', text: 'done' },
          { kind: 'usage', usage: { inputTokens: 120, outputTokens: 40, cachedInputTokens: 100 } },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry: new ToolRegistry({ authorize: async () => ({ decision: 'allow' }) })
    })

    const events = await collect(runtime)

    const usageEvents = events.filter((event) => event.kind === 'usage')
    expect(usageEvents).toHaveLength(1)
    expect(usageEvents[0]).toEqual({
      kind: 'usage',
      turn: 1,
      usage: { inputTokens: 120, outputTokens: 40, cachedInputTokens: 100 }
    })
  })

  it('emits no usage event when the provider reports nothing, rather than a zero', async () => {
    const runtime = new AgentRuntime({
      provider: scripted([
        [
          { kind: 'text', text: 'hi' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry: new ToolRegistry({ authorize: async () => ({ decision: 'allow' }) })
    })

    const events = await collect(runtime)

    expect(events.some((event) => event.kind === 'usage')).toBe(false)
  })
})

describe('openai usage frame', () => {
  it('reads usage and cached tokens from the final frame that carries no choice', () => {
    const assembler = new OpenAiStreamAssembler()

    const translation = assembler.accept(
      JSON.stringify({
        choices: [],
        usage: {
          prompt_tokens: 1_000,
          completion_tokens: 250,
          prompt_tokens_details: { cached_tokens: 800 }
        }
      })
    )

    expect(translation.deltas).toContainEqual({
      kind: 'usage',
      usage: { inputTokens: 1_000, outputTokens: 250, cachedInputTokens: 800 }
    })
  })

  it('emits no usage delta when the frame has no usage', () => {
    const assembler = new OpenAiStreamAssembler()

    const translation = assembler.accept(JSON.stringify({ choices: [{ delta: { content: 'x' } }] }))

    expect(translation.deltas.some((delta) => delta.kind === 'usage')).toBe(false)
  })
})

describe('transcript compactor adapter', () => {
  const message = (role: AgentMessage['role'], text: string, id: string): AgentMessage => ({
    id,
    role,
    text,
    createdAt: 1
  })

  it('leaves a short conversation untouched and says it did not compact', async () => {
    const compactor = createTranscriptCompactor({ maxCharacters: 10_000 })
    const messages = [message('user', 'hi', 'm1'), message('assistant', 'hello', 'm2')]

    const result = await compactor.compact(messages)

    expect(result.compacted).toBe(false)
    expect(result.messages).toHaveLength(2)
  })

  // Measured 2026-12-29 (PB-16, real window): the app handed back ids that restarted every turn (48
  // messages, 4 distinct ids). Eliding rewrites the entries and the adapter rebuilds messages from them; an
  // id-keyed lookup paired every rebuilt entry with the last message of that id, so each assistant message
  // left the window carrying the newest call's arguments. Elide-only (no fold) keeps every message, which is
  // what makes the per-message pairing observable.
  it('keeps each message paired with its own tool call when the caller repeats message ids', async () => {
    const messages: AgentMessage[] = []
    for (let turn = 1; turn <= 6; turn += 1) {
      messages.push(
        { id: 'u', role: 'user', text: `read ${turn}`, createdAt: 1 },
        {
          id: 'a',
          role: 'assistant',
          text: '',
          toolCalls: [{ id: `call-${turn}`, name: 'read', arguments: { path: `big-${turn}.txt` } }],
          createdAt: 1
        },
        {
          id: 't',
          role: 'tool',
          text: `${'x'.repeat(700)}${turn}`,
          toolCallId: `call-${turn}`,
          toolName: 'read',
          createdAt: 1
        }
      )
    }
    const reobtainable = (toolName: string): boolean => toolName === 'read'
    const policy = { reobtainable }

    const result = await createTranscriptCompactor({
      maxCharacters: 3_000,
      keepTailTurns: 1,
      elideToolOutputCharacters: 40,
      ...policy
    }).compact(messages)

    expect(result.compacted).toBe(true)
    const assistants = result.messages.filter((message) => message.toolCalls !== undefined)
    expect(assistants.map((message) => message.toolCalls?.[0]?.arguments)).toEqual(
      [1, 2, 3, 4, 5, 6].map((turn) => ({ path: `big-${turn}.txt` }))
    )
    const toolMessages = result.messages.filter((message) => message.role === 'tool')
    expect(toolMessages.map((message) => message.toolCallId)).toEqual(
      [1, 2, 3, 4, 5, 6].map((turn) => `call-${turn}`)
    )
  })

  it('folds old turns into a system summary and keeps the recent ones', async () => {
    const compactor = createTranscriptCompactor({ maxCharacters: 400, keepTailTurns: 1 })
    const messages = [
      message('user', 'u'.repeat(200), 'm1'),
      message('assistant', 'a'.repeat(200), 'm2'),
      message('user', 'u'.repeat(200), 'm3'),
      message('assistant', 'latest answer', 'm4')
    ]

    const result = await compactor.compact(messages)

    expect(result.compacted).toBe(true)
    expect(result.messages[0].role).toBe('system')
    expect(result.messages[0].text).toContain('folded')
    expect(result.messages.some((entry) => entry.text === 'latest answer')).toBe(true)
    expect(result.reason).toContain('folded')
  })

  it('keeps system messages when folding, because they are the user standing instructions', async () => {
    const compactor = createTranscriptCompactor({ maxCharacters: 300, keepTailTurns: 1 })
    const messages = [
      message('system', 'never delete files', 'm0'),
      message('user', 'u'.repeat(200), 'm1'),
      message('assistant', 'a'.repeat(200), 'm2'),
      message('assistant', 'latest', 'm3')
    ]

    const result = await compactor.compact(messages)

    expect(result.messages.some((entry) => entry.text === 'never delete files')).toBe(true)
  })

  // A tool message used to carry only the call id, and the adapter read that as the tool's name — so no
  // result ever matched a re-obtainable tool and eliding never ran on a real transcript. These two cases
  // pin both halves: with the name it elides, without it falls back to folding rather than pretending.
  it('elides a large tool result when the message names the tool', async () => {
    const compactor = createTranscriptCompactor({
      maxCharacters: 2_000,
      keepTailTurns: 1,
      elideToolOutputCharacters: 100
    })
    const messages: AgentMessage[] = [
      { id: 'm1', role: 'user', text: 'read the table', createdAt: 1 },
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        toolCalls: [{ id: 'call-9', name: 'read', arguments: {} }],
        createdAt: 1
      },
      {
        id: 'm3',
        role: 'tool',
        text: 'r'.repeat(5_000),
        toolCallId: 'call-9',
        toolName: 'read',
        createdAt: 1
      },
      { id: 'm4', role: 'assistant', text: 'that is the table', createdAt: 1 },
      { id: 'm5', role: 'user', text: 'and now?', createdAt: 1 }
    ]

    const result = await compactor.compact(messages)

    expect(result.compacted).toBe(true)
    const marker = result.messages.find((entry) => entry.text.includes('[elided read output'))
    expect(marker).toBeDefined()
    expect(marker?.text).toContain('call read again')
    expect(result.messages.some((entry) => entry.text.length >= 5_000)).toBe(false)
    expect(result.reason).toContain('elided')
  })

  it('folds instead of eliding when the tool message does not name its tool', async () => {
    const compactor = createTranscriptCompactor({
      maxCharacters: 2_000,
      keepTailTurns: 1,
      elideToolOutputCharacters: 100
    })
    const messages: AgentMessage[] = [
      { id: 'm1', role: 'user', text: 'read the table', createdAt: 1 },
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        toolCalls: [{ id: 'call-9', name: 'shell', arguments: {} }],
        createdAt: 1
      },
      { id: 'm3', role: 'tool', text: 'r'.repeat(5_000), toolCallId: 'call-9', createdAt: 1 },
      { id: 'm4', role: 'assistant', text: 'that is the table', createdAt: 1 },
      { id: 'm5', role: 'user', text: 'and now?', createdAt: 1 }
    ]

    const result = await compactor.compact(messages)

    expect(result.compacted).toBe(true)
    expect(result.messages.some((entry) => entry.text.includes('[elided'))).toBe(false)
    expect(result.reason).toContain('folded')
  })
})
