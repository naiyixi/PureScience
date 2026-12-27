import { describe, expect, it } from 'vitest'
import type { AcpRuntimeEvent } from '../../shared/acp'
import { CancellationToken } from '../agent-runtime/cancellation'
import type { TurnEvent } from '../agent-runtime/types'
import { runBuiltinTurn, type BuiltinTurnAgent } from './builtin-turn-runner'

// The built-in runtime has to appear in the conversation as an ordinary turn, so these assertions are about
// the event contract the renderer already consumes — not about PureBio-agent's internals.

type Published = Omit<AcpRuntimeEvent, 'id' | 'timestamp'>

const scripted = (events: TurnEvent[]): BuiltinTurnAgent => ({
  async *run() {
    for (const event of events) yield event
  }
})

const collect = async (
  events: TurnEvent[],
  promptText = 'go'
): Promise<{ published: Published[]; result: Awaited<ReturnType<typeof runBuiltinTurn>> }> => {
  const published: Published[] = []
  const result = await runBuiltinTurn({
    sessionId: 'session-1',
    promptText,
    agent: scripted(events),
    publish: (event) => published.push(event)
  })
  return { published, result }
}

describe('runBuiltinTurn', () => {
  it('publishes assistant text as message events and returns the whole text', async () => {
    const { published, result } = await collect([
      { kind: 'text-delta', turn: 1, text: '前半' },
      { kind: 'text-delta', turn: 1, text: '后半' },
      { kind: 'run-finished', runId: 'r1', turns: 1, at: 0 }
    ])

    expect(published.map((event) => event.kind)).toEqual(['message', 'message'])
    expect(published[0]).toMatchObject({ role: 'assistant', text: '前半', sessionId: 'session-1' })
    expect(result).toMatchObject({ text: '前半后半', stopReason: 'end_turn', toolCalls: 0 })
  })

  it('publishes a tool call twice: started, then finished with a bounded output', async () => {
    const { published, result } = await collect([
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-1', name: 'read', arguments: { path: 'a.ts' } },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-1', name: 'read', ok: true, text: 'x'.repeat(9_000) }
      }
    ])

    expect(published).toHaveLength(2)
    expect(published[0]).toMatchObject({
      kind: 'tool',
      title: 'read',
      providerToolName: 'read',
      status: 'in_progress'
    })
    expect(published[1]).toMatchObject({
      kind: 'tool',
      title: 'read',
      providerToolName: 'read',
      status: 'completed'
    })
    // The transcript keeps an excerpt, not a 9 KB file.
    expect(String(published[1]!.rawOutput)).toHaveLength(4_000)
    expect(result.toolCalls).toBe(1)
  })

  it('names each built-in tool by its own name, not one family label for every call', async () => {
    // Every built-in call used to publish `providerToolName: 'purebio'` (the runtime's family label).
    // The tool-usage table groups by that field first, so every built-in tool collapsed into one row
    // whatever actually ran. Two reads of different tools must stay two names.
    const { published } = await collect([
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-a', name: 'read', arguments: { path: 'a.ts' } },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-a', name: 'read', ok: true, text: 'ok' }
      },
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-b', name: 'list', arguments: { path: '.' } },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-b', name: 'list', ok: true, text: 'a.ts' }
      }
    ])

    expect(published.map((event) => event.providerToolName)).toEqual([
      'read',
      'read',
      'list',
      'list'
    ])
    expect(published.map((event) => event.title)).toEqual(['read', 'read', 'list', 'list'])
  })

  it('marks a failed tool as failed rather than hiding it', async () => {
    const { published } = await collect([
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-2', name: 'verify', arguments: {} },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-2', name: 'verify', ok: false, text: 'eslint: 2 errors' }
      }
    ])

    expect(published[1]).toMatchObject({ status: 'failed', level: 'warning' })
  })

  it('surfaces a failure as a prompt-failed error event and keeps the text', async () => {
    const { published, result } = await collect([
      { kind: 'text-delta', turn: 1, text: '部分回答' },
      {
        kind: 'failure',
        at: 0,
        failure: {
          kind: 'provider',
          name: 'ProviderError',
          message: 'rate limited',
          retryable: true
        }
      }
    ])

    expect(published.at(-1)).toMatchObject({
      kind: 'error',
      level: 'error',
      title: 'Prompt failed',
      text: 'rate limited',
      providerError: true
    })
    expect(result.failure).toBe('rate limited')
    expect(result.text).toBe('部分回答')
  })

  it("carries the provider's own words in the failure text, not just its verdict", async () => {
    const { published, result } = await collect([
      {
        kind: 'failure',
        at: 0,
        failure: {
          kind: 'provider',
          name: 'PureBio-agent',
          message: 'PureBio-agent answered HTTP 400',
          detail: '{\n  "error": {"message": "This model\'s maximum context length is 65536 tokens"}\n}',
          retryable: false
        }
      }
    ])

    // The body is folded onto one line and appended, so the sentence the vendor sent is what the reader and
    // the persisted session.error keep (measured 2026-12-27: only the verdict was kept, and a 400 was
    // undiagnosable).
    expect(published.at(-1)).toMatchObject({
      kind: 'error',
      text:
        'PureBio-agent answered HTTP 400 — { "error": {"message": "This model\'s maximum context length ' +
        'is 65536 tokens"} }',
      providerError: true
    })
    expect(result.failure).toContain('maximum context length')
  })

  it('bounds a huge provider error body instead of pasting it whole', async () => {
    const { result } = await collect([
      {
        kind: 'failure',
        at: 0,
        failure: {
          kind: 'provider',
          name: 'ProviderError',
          message: 'Provider answered HTTP 502',
          detail: 'x'.repeat(5_000),
          retryable: true
        }
      }
    ])

    const failure = result.failure ?? ''
    expect(failure.startsWith('Provider answered HTTP 502 — ')).toBe(true)
    expect(failure.length).toBeLessThan(520)
    expect(failure.endsWith('…')).toBe(true)
  })

  it('reports cancellation as cancelled, not as a completed turn', async () => {
    const { result } = await collect([{ kind: 'cancelled', at: 0, stage: 'model stream' }])

    expect(result.stopReason).toBe('cancelled')
  })

  it('hands the stop token to the agent instead of keeping it at the runner', async () => {
    // The token has to reach whatever is actually streaming. If the runner swallowed it, a stop would
    // still look accepted while the provider kept producing text.
    const token = new CancellationToken()
    let seen: CancellationToken | undefined
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      token,
      publish: () => {},
      agent: {
        async *run(_input, options) {
          seen = options?.token
          yield { kind: 'text-delta', turn: 1, text: 'ok' }
        }
      }
    })

    expect(seen).toBe(token)
    expect(result.stopReason).toBe('end_turn')
  })

  it('passes no options object when the caller has no stop control', async () => {
    // Tests and one-shot runs build the same agent type; they must not be forced to invent a token.
    let received: unknown = 'not called'
    await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      publish: () => {},
      agent: {
        async *run(_input, options) {
          received = options
          yield { kind: 'ended' } as never
        }
      }
    })

    expect(received).toEqual({})
  })

  it('publishes compaction so the reader sees why context changed', async () => {
    const { published } = await collect([{ kind: 'compacted', at: 0, reason: 'budget' }])

    expect(published[0]).toMatchObject({
      kind: 'compaction',
      status: 'completed',
      compactionReason: 'automatic',
      text: 'budget'
    })
    // A built-in compaction already finished inside the turn; an in-progress lifecycle would read as
    // the session being idle mid-turn.
    expect(published.some((event) => event.status === 'in_progress')).toBe(false)
  })

  it('sums the provider’s per-step usage into one whole-turn total', async () => {
    // A tool round is a second model step, so a two-step turn reports twice; the message carries one line.
    const { published, result } = await collect([
      { kind: 'text-delta', turn: 1, text: 'checking' },
      {
        kind: 'usage',
        turn: 1,
        usage: { inputTokens: 120, outputTokens: 30, cachedInputTokens: 100 }
      },
      {
        kind: 'usage',
        turn: 2,
        usage: { inputTokens: 200, outputTokens: 40, cachedInputTokens: 150 }
      }
    ])

    expect(result.turnUsage).toEqual({
      inputTokens: 320,
      cacheTokens: 250,
      outputTokens: 70,
      turnCount: 2
    })
    // The per-step chunks must not reach the transcript as their own events — one answer, one usage line.
    expect(published.map((event) => event.kind)).toEqual(['message'])
  })

  it('carries each step’s reported tokens on the calls that step proposed, with the call count', async () => {
    // The vendor reports per request, so a step that proposed two calls was one request. Both calls
    // carry the step's totals and `stepCalls: 2`; the reader divides instead of inventing a number.
    const { published } = await collect([
      { kind: 'turn-started', turn: 1, at: 0 },
      {
        kind: 'usage',
        turn: 1,
        usage: { inputTokens: 120, outputTokens: 30, cachedInputTokens: 100 }
      },
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-1', name: 'read', arguments: { path: 'a.ts' } },
        stepCalls: 2
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-1', name: 'read', ok: true, text: 'a' }
      },
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-2', name: 'list', arguments: { path: '.' } },
        stepCalls: 2
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-2', name: 'list', ok: true, text: 'b' }
      },
      { kind: 'turn-started', turn: 2, at: 0 },
      { kind: 'usage', turn: 2, usage: { inputTokens: 200, outputTokens: 40 } },
      {
        kind: 'tool-started',
        turn: 2,
        call: { id: 'call-3', name: 'verify', arguments: {} },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 2,
        result: { callId: 'call-3', name: 'verify', ok: true, text: 'ok' }
      },
      { kind: 'turn-started', turn: 3, at: 0 },
      { kind: 'usage', turn: 3, usage: { inputTokens: 50, outputTokens: 5 } },
      { kind: 'text-delta', turn: 3, text: 'done' }
    ])

    const started = published.filter(
      (event) => event.kind === 'tool' && event.status === 'in_progress'
    )
    const finished = published.filter(
      (event) => event.kind === 'tool' && event.status === 'completed'
    )
    expect(started.map((event) => event.toolCallId)).toEqual(['call-1', 'call-2', 'call-3'])
    expect(started[0]?.toolStepTokens).toEqual({
      inputTokens: 120,
      outputTokens: 30,
      cacheTokens: 100,
      stepCalls: 2
    })
    expect(started[1]?.toolStepTokens).toEqual(started[0]?.toolStepTokens)
    // A step that reported no cache tokens does not get a zero one: the field is simply absent.
    expect(started[2]?.toolStepTokens).toEqual({
      inputTokens: 200,
      outputTokens: 40,
      stepCalls: 1
    })
    // The outcome event carries the result, not a second copy of the attribution.
    expect(finished.every((event) => event.toolStepTokens === undefined)).toBe(true)
    // The final answer step proposed no call, so its 50/5 reaches the turn total only.
    expect(published.filter((event) => event.toolStepTokens !== undefined)).toHaveLength(3)
  })

  it('leaves the attribution off when the step reported no usage, or only half of it', async () => {
    const { published } = await collect([
      { kind: 'turn-started', turn: 1, at: 0 },
      { kind: 'usage', turn: 1, usage: { inputTokens: 90, outputTokens: 10 } },
      {
        kind: 'tool-started',
        turn: 1,
        call: { id: 'call-1', name: 'read', arguments: {} },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 1,
        result: { callId: 'call-1', name: 'read', ok: true, text: 'a' }
      },
      { kind: 'turn-started', turn: 2, at: 0 },
      // No usage event at all for this step: it must not inherit turn 1's 90/10.
      {
        kind: 'tool-started',
        turn: 2,
        call: { id: 'call-2', name: 'list', arguments: {} },
        stepCalls: 1
      },
      {
        kind: 'tool-finished',
        turn: 2,
        result: { callId: 'call-2', name: 'list', ok: true, text: 'b' }
      },
      { kind: 'turn-started', turn: 3, at: 0 },
      // Completion tokens only — a vendor that never sends input tokens is unknown, not 0 in.
      { kind: 'usage', turn: 3, usage: { outputTokens: 12 } },
      {
        kind: 'tool-started',
        turn: 3,
        call: { id: 'call-3', name: 'verify', arguments: {} },
        stepCalls: 1
      }
    ])

    const started = published.filter(
      (event) => event.kind === 'tool' && event.status === 'in_progress'
    )
    expect(started).toHaveLength(3)
    expect(started[0]?.toolStepTokens).toEqual({ inputTokens: 90, outputTokens: 10, stepCalls: 1 })
    expect(started[1]?.toolStepTokens).toBeUndefined()
    expect(started[2]?.toolStepTokens).toBeUndefined()
  })

  it('records which model answered alongside the totals', async () => {
    // The panel groups by model, so the model has to travel with the numbers. It comes from the agent the
    // composition built for this turn, not from whatever the settings say when the panel is opened later.
    const attributed: BuiltinTurnAgent = {
      usageAttribution: { provider: 'builtin', model: 'deepseek-chat' },
      async *run() {
        yield { kind: 'usage', turn: 1, usage: { inputTokens: 10, outputTokens: 5 } }
      }
    }
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent: attributed,
      publish: () => {}
    })

    expect(result.turnUsage).toEqual({
      inputTokens: 10,
      cacheTokens: 0,
      outputTokens: 5,
      turnCount: 1,
      provider: 'builtin',
      model: 'deepseek-chat'
    })
  })

  it('leaves the model unnamed when the caller has none to give', async () => {
    const { result } = await collect([
      { kind: 'usage', turn: 1, usage: { inputTokens: 1, outputTokens: 2 } }
    ])

    expect(result.turnUsage).toBeDefined()
    expect('model' in (result.turnUsage ?? {})).toBe(false)
    expect('provider' in (result.turnUsage ?? {})).toBe(false)
  })

  it('leaves usage absent when the provider reports none, rather than recording zero', async () => {
    const { result } = await collect([{ kind: 'run-finished', runId: 'r1', turns: 1, at: 0 }])

    expect(result.turnUsage).toBeUndefined()
    expect('turnUsage' in result).toBe(false)
  })

  it('does not invent the half a vendor never reports', async () => {
    // Completion tokens alone cannot be turned into a total: `0 in / 45 out` would read as free input.
    const { result } = await collect([{ kind: 'usage', turn: 1, usage: { outputTokens: 45 } }])

    expect(result.turnUsage).toBeUndefined()
  })
})
