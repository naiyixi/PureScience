import { describe, expect, it } from 'vitest'
import { AgentRuntime } from './turn-loop'
import { ToolRegistry, type GateDecision, type ToolGate } from './tool-registry'
import { CancellationToken } from './cancellation'
import type { ProviderAdapter, ProviderDelta, TurnEvent } from './types'

const allowGate: ToolGate = {
  authorize: async (): Promise<GateDecision> => ({ decision: 'allow' })
}

// A provider that replays a scripted list of deltas per call, so the loop is exercised without a model.
const scriptedProvider = (
  script: ProviderDelta[][],
  onDelta?: (delta: ProviderDelta) => void
): ProviderAdapter => {
  let callIndex = 0
  return {
    name: 'scripted',
    async *stream() {
      const deltas = script[Math.min(callIndex, script.length - 1)]
      callIndex += 1
      for (const delta of deltas) {
        onDelta?.(delta)
        yield delta
      }
    }
  }
}

const collect = async (events: AsyncGenerator<TurnEvent>): Promise<TurnEvent[]> => {
  const collected: TurnEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

const kinds = (events: TurnEvent[]): string[] => events.map((event) => event.kind)

const echoTool = (registry: ToolRegistry): void => {
  registry.register({
    name: 'echo',
    description: 'returns its input',
    requiredArguments: ['value'],
    run: async (arguments_) => `echo:${String(arguments_.value)}`
  })
}

describe('AgentRuntime turn loop', () => {
  it('answers in one turn and closes the run', async () => {
    const registry = new ToolRegistry(allowGate)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'text', text: 'hello' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry
    })

    const events = await collect(runtime.run('say hello'))

    expect(kinds(events)).toEqual([
      'run-started',
      'turn-started',
      'text-delta',
      'turn-finished',
      'run-finished'
    ])
    const finished = events.at(-1)
    expect(finished).toMatchObject({ kind: 'run-finished', turns: 1 })
  })

  it('runs the tool the model asked for, then answers on the next turn', async () => {
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
          { kind: 'done', stopReason: 'tool-calls' }
        ],
        [
          { kind: 'text', text: 'done' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry
    })

    const events = await collect(runtime.run('echo x'))

    const toolFinished = events.find((event) => event.kind === 'tool-finished')
    expect(toolFinished).toMatchObject({
      kind: 'tool-finished',
      result: { ok: true, text: 'echo:x' }
    })
    expect(events.at(-1)).toMatchObject({ kind: 'run-finished', turns: 2 })
  })

  it('reports how many calls the step proposed on each tool-started event', async () => {
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
          { kind: 'tool-call', call: { id: 'c2', name: 'echo', arguments: { value: 'y' } } },
          { kind: 'done', stopReason: 'tool-calls' }
        ],
        [
          { kind: 'tool-call', call: { id: 'c3', name: 'echo', arguments: { value: 'z' } } },
          { kind: 'done', stopReason: 'tool-calls' }
        ],
        [
          { kind: 'text', text: 'done' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry
    })

    const events = await collect(runtime.run('echo three things'))

    const started = events.filter((event) => event.kind === 'tool-started')
    expect(started.map((event) => (event.kind === 'tool-started' ? event.call.id : ''))).toEqual([
      'c1',
      'c2',
      'c3'
    ])
    expect(
      started.map((event) => (event.kind === 'tool-started' ? event.stepCalls : undefined))
    ).toEqual([2, 2, 1])
  })

  it('turns a denied tool into a result the model can read', async () => {
    const registry = new ToolRegistry({
      authorize: async () => ({ decision: 'deny', reason: 'the folder was never granted' })
    })
    echoTool(registry)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
          { kind: 'done', stopReason: 'tool-calls' }
        ],
        [
          { kind: 'text', text: 'understood' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry
    })

    const events = await collect(runtime.run('echo x'))

    const toolFinished = events.find((event) => event.kind === 'tool-finished')
    expect(toolFinished).toMatchObject({
      kind: 'tool-finished',
      result: { ok: false, failure: { kind: 'permission' } }
    })
    // The transcript still closes: a denied tool is not the end of the run.
    expect(events.at(-1)).toMatchObject({ kind: 'run-finished', turns: 2 })
  })

  it('reports an unknown tool as a failed result instead of throwing', async () => {
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'tool-call', call: { id: 'c1', name: 'nope', arguments: {} } },
          { kind: 'done', stopReason: 'tool-calls' }
        ],
        [
          { kind: 'text', text: 'ok' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry: new ToolRegistry(allowGate)
    })

    const events = await collect(runtime.run('call something unknown'))

    const result = events.find((event) => event.kind === 'tool-finished')
    expect(result).toMatchObject({ kind: 'tool-finished', result: { ok: false } })
    if (result?.kind === 'tool-finished') expect(result.result.text).toContain('unknown tool')
  })

  it('stops before running tools when the run is cancelled mid-stream', async () => {
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const token = new CancellationToken()
    // Cancel exactly where a user would: the model has finished proposing a tool and the tool has not run.
    // The cancel lands after the last delta is consumed (the code after the final yield runs when the
    // loop asks for the next value), which is the window between "model finished" and "tools start".
    const provider: ProviderAdapter = {
      name: 'cancelling',
      async *stream() {
        yield { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } }
        yield { kind: 'done', stopReason: 'tool-calls' }
        token.cancel('user pressed stop')
      }
    }
    const runtime = new AgentRuntime({ provider, registry })

    const events = await collect(runtime.run('echo x', { token }))

    expect(kinds(events)).toContain('cancelled')
    expect(kinds(events)).not.toContain('tool-started')
    expect(events.find((event) => event.kind === 'cancelled')).toMatchObject({
      kind: 'cancelled',
      stage: 'tool start'
    })
  })

  it('names the stream as the interrupted stage when cancelled while text is arriving', async () => {
    const registry = new ToolRegistry(allowGate)
    const token = new CancellationToken()
    const provider = scriptedProvider(
      [
        [
          { kind: 'text', text: 'partial' },
          { kind: 'done', stopReason: 'end' }
        ]
      ],
      (delta) => {
        if (delta.kind === 'text') token.cancel('user pressed stop')
      }
    )
    const runtime = new AgentRuntime({ provider, registry })

    const events = await collect(runtime.run('hello', { token }))

    expect(events.find((event) => event.kind === 'cancelled')).toMatchObject({
      kind: 'cancelled',
      stage: 'model stream (turn 1)'
    })
  })

  it('reports a provider failure by its own name, with secrets redacted', async () => {
    const provider: ProviderAdapter = {
      name: 'broken',
      // eslint-disable-next-line require-yield
      async *stream() {
        throw new TypeError('401 unauthorized for sk-abcdef1234567890')
      }
    }
    const runtime = new AgentRuntime({ provider, registry: new ToolRegistry(allowGate) })

    const events = await collect(runtime.run('hello'))

    const failure = events.find((event) => event.kind === 'failure')
    expect(failure).toBeDefined()
    if (failure?.kind === 'failure') {
      expect(failure.failure.name).toContain('TypeError')
      expect(JSON.stringify(failure.failure)).not.toContain('sk-abcdef1234567890')
    }
  })

  it('keeps a research turn going past the old 24-turn ceiling', async () => {
    // Measured 2026-12-25: three built-in sessions stopped mid-task after ~7 minutes with 26–29 tool
    // activities and no answer, because the default ceiling was 24 turns. A research pass needs far more
    // tool rounds than a chat reply; the default must not cut it off at the old number.
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const toolTurn: ProviderDelta[] = [
      { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
      { kind: 'done', stopReason: 'tool-calls' }
    ]
    const script: ProviderDelta[][] = Array.from({ length: 25 }, () => toolTurn)
    script.push([
      { kind: 'text', text: 'final answer' },
      { kind: 'done', stopReason: 'end' }
    ])
    const runtime = new AgentRuntime({ provider: scriptedProvider(script), registry })

    const events = await collect(runtime.run('long research'))

    expect(events.filter((event) => event.kind === 'failure')).toHaveLength(0)
    const finished = events.at(-1)
    expect(finished).toMatchObject({ kind: 'run-finished', turns: 26 })
  })

  it('does not compact a research-sized transcript before it approaches the window', async () => {
    // The old defaults compacted at 80 messages (≈26 tool rounds) and 48k characters — three folds inside
    // one 7-minute research turn. A 45-round run is 91 messages and must stay verbatim.
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const toolTurn: ProviderDelta[] = [
      { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
      { kind: 'done', stopReason: 'tool-calls' }
    ]
    const script: ProviderDelta[][] = Array.from({ length: 45 }, () => toolTurn)
    script.push([
      { kind: 'text', text: 'final answer' },
      { kind: 'done', stopReason: 'end' }
    ])
    let compactions = 0
    const runtime = new AgentRuntime({
      provider: scriptedProvider(script),
      registry,
      compactor: {
        compact: async (messages) => {
          compactions += 1
          return { messages, compacted: true, reason: 'test compactor' }
        }
      }
    })

    const events = await collect(runtime.run('long research'))

    expect(compactions).toBe(0)
    expect(events.some((event) => event.kind === 'compacted')).toBe(false)
  })

  it('names the turn limit instead of looping forever', async () => {
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
          { kind: 'done', stopReason: 'tool-calls' }
        ]
      ]),
      registry,
      maxTurns: 2
    })

    const events = await collect(runtime.run('loop'))

    const failure = events.find((event) => event.kind === 'failure')
    expect(failure).toMatchObject({ kind: 'failure', failure: { kind: 'protocol' } })
    if (failure?.kind === 'failure') expect(failure.failure.message).toContain('turn limit')
  })

  it('compacts before asking the model again, and says so', async () => {
    const registry = new ToolRegistry(allowGate)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'text', text: 'ok' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry,
      contextLimitMessages: 2,
      compactor: {
        compact: async (messages) => ({
          messages: messages.slice(-1),
          compacted: true,
          reason: 'older turns summarized'
        })
      }
    })

    const events = await collect(
      runtime.run('continue', {
        history: [
          { id: 'h1', role: 'user', text: 'a', createdAt: 0 },
          { id: 'h2', role: 'assistant', text: 'b', createdAt: 0 }
        ]
      })
    )

    expect(events.find((event) => event.kind === 'compacted')).toMatchObject({
      kind: 'compacted',
      reason: 'older turns summarized'
    })
  })

  it('compacts on characters too, so one big transcript does not have to wait for 80 messages', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls: number[] = []
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'text', text: 'ok' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry,
      // Default message budget is 80; this transcript holds three messages and still crosses the line.
      contextLimitCharacters: 40,
      compactor: {
        compact: async (messages) => {
          calls.push(messages.length)
          return { messages: messages.slice(-1), compacted: true }
        }
      }
    })

    const events = await collect(
      runtime.run('continue', {
        history: [
          { id: 'h1', role: 'user', text: 'x'.repeat(30), createdAt: 0 },
          {
            id: 'h2',
            role: 'tool',
            text: 'y'.repeat(30),
            toolCallId: 'c1',
            toolName: 'read',
            createdAt: 0
          }
        ]
      })
    )

    expect(calls).toEqual([3])
    const compacted = events.find((event) => event.kind === 'compacted')
    expect(compacted).toBeDefined()
    // The reason names what crossed the line: reporting the post-compaction message count made a
    // character-triggered fold indistinguishable from a message-count one.
    if (compacted?.kind === 'compacted') expect(compacted.reason).toContain('character(s)')
  })

  it('leaves size alone when no character budget was given', async () => {
    const registry = new ToolRegistry(allowGate)
    let compacted = false
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'text', text: 'ok' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry,
      compactor: {
        compact: async (messages) => {
          compacted = true
          return { messages, compacted: true }
        }
      }
    })

    await collect(
      runtime.run('continue', {
        history: [{ id: 'h1', role: 'user', text: 'x'.repeat(200_000), createdAt: 0 }]
      })
    )

    expect(compacted).toBe(false)
  })

  it('sends the history it was handed as the prefix of the next request', async () => {
    const registry = new ToolRegistry(allowGate)
    const seen: string[][] = []
    const provider: ProviderAdapter = {
      name: 'recording',
      async *stream(request) {
        seen.push(request.messages.map((message) => `${message.role}:${message.text}`))
        yield { kind: 'text', text: 'second answer' }
        yield { kind: 'done', stopReason: 'end' }
      }
    }
    const runtime = new AgentRuntime({ provider, registry })

    await collect(
      runtime.run('second question', {
        history: [
          { id: 'h1', role: 'user', text: 'first question', createdAt: 0 },
          { id: 'h2', role: 'assistant', text: 'first answer', createdAt: 0 }
        ]
      })
    )

    expect(seen[0]).toEqual([
      'user:first question',
      'assistant:first answer',
      'user:second question'
    ])
  })

  it('hands back every message of the run, tool results included', async () => {
    const registry = new ToolRegistry(allowGate)
    echoTool(registry)
    const runtime = new AgentRuntime({
      provider: scriptedProvider([
        [
          { kind: 'tool-call', call: { id: 'c1', name: 'echo', arguments: { value: 'x' } } },
          { kind: 'done', stopReason: 'tool-calls' }
        ],
        [
          { kind: 'text', text: 'done' },
          { kind: 'done', stopReason: 'end' }
        ]
      ]),
      registry
    })

    let handedBack: readonly { role: string; text: string; toolCallId?: string }[] = []
    await collect(
      runtime.run('echo x', {
        onMessages: (messages) => {
          handedBack = messages
        }
      })
    )

    // The tool result is part of the conversation: a next prompt that cannot see what the tool answered
    // would re-run the same call to find out.
    expect(handedBack.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:echo x',
      'assistant:',
      'tool:echo:x',
      'assistant:done'
    ])
    expect(handedBack.find((message) => message.role === 'tool')?.toolCallId).toBe('c1')
  })

  it('hands back the question it was asked even when the run is cancelled mid-answer', async () => {
    const registry = new ToolRegistry(allowGate)
    const token = new CancellationToken()
    const provider = scriptedProvider(
      [
        [
          { kind: 'text', text: 'partial answer' },
          { kind: 'done', stopReason: 'end' }
        ]
      ],
      (delta) => {
        if (delta.kind === 'text') token.cancel('user pressed stop')
      }
    )
    const runtime = new AgentRuntime({ provider, registry })

    let handedBack: readonly { role: string; text: string }[] = []
    await collect(
      runtime.run('hello', {
        token,
        onMessages: (messages) => {
          handedBack = messages
        }
      })
    )

    // Only what the user actually said is replayed. A half-streamed answer is not a completed turn: putting
    // it in history would hand the next prompt a truncated reply as though the model had finished it.
    expect(handedBack.map((message) => `${message.role}:${message.text}`)).toEqual(['user:hello'])
  })
})
