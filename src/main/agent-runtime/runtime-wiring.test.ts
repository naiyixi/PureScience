import { describe, expect, it } from 'vitest'
import { createTranscriptCompactor } from './compaction'
import { OpenAiStreamAssembler } from './openai-sse'
import { AgentRuntime } from './turn-loop'
import { ToolRegistry } from './tool-registry'
import type { AgentMessage, ProviderAdapter, ProviderDelta, TurnEvent } from './types'
import { UsageLedger } from './usage'

// Wiring tests: the pieces exist in isolation elsewhere in this directory. These check that usage and
// compaction actually reach the turn loop, because a counter nobody reads is not accounting.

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

describe('usage reaches the ledger through the loop', () => {
  it('records a reported sample and echoes it as an event', async () => {
    const ledger = new UsageLedger()
    const runtime = new AgentRuntime({
      provider: scripted([
        [
          { kind: 'text', text: 'done' },
          { kind: 'usage', usage: { inputTokens: 120, outputTokens: 40, cachedInputTokens: 100 } },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry: new ToolRegistry({ authorize: async () => ({ decision: 'allow' }) }),
      ledger,
      model: 'deepseek-v4'
    })

    const events = await collect(runtime)

    const usageEvents = events.filter((event) => event.kind === 'usage')
    expect(usageEvents).toHaveLength(1)
    expect(ledger.snapshot()).toMatchObject({
      inputTokens: 120,
      outputTokens: 40,
      cachedInputTokens: 100
    })
    expect(ledger.snapshot().byModel[0].key).toBe('scripted/deepseek-v4')
  })

  it('records nothing when the provider reports nothing, rather than recording zero', async () => {
    const ledger = new UsageLedger()
    const runtime = new AgentRuntime({
      provider: scripted([
        [
          { kind: 'text', text: 'hi' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry: new ToolRegistry({ authorize: async () => ({ decision: 'allow' }) }),
      ledger
    })

    await collect(runtime)

    expect(ledger.snapshot()).toMatchObject({ turns: 0, unreportedTurns: 0 })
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
})
