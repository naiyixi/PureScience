import { describe, expect, it } from 'vitest'
import {
  AgentRuntime,
  BUDGET_SPENT_NOTICE,
  REPEAT_FAILURE_NOTICE,
  REPEAT_SUCCESS_NOTICE,
  REPEAT_TIMEOUT_NOTICE
} from './turn-loop'
import { ToolRegistry, type GateDecision, type ToolGate, type ToolSpec } from './tool-registry'
import { CancellationToken } from './cancellation'
import type { AgentMessage, ProviderAdapter, ProviderDelta, ToolResult, TurnEvent } from './types'

const allowGate: ToolGate = {
  authorize: async (): Promise<GateDecision> => ({ decision: 'allow' })
}

const scripted = (script: ProviderDelta[][]): ProviderAdapter => {
  let index = 0
  return {
    name: 'scripted',
    async *stream() {
      const deltas = script[Math.min(index, script.length - 1)]
      index += 1
      for (const delta of deltas) yield delta
    }
  }
}

const collect = async (events: AsyncGenerator<TurnEvent>): Promise<TurnEvent[]> => {
  const listed: TurnEvent[] = []
  for await (const event of events) listed.push(event)
  return listed
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

type Call = { id: string; name: string; arguments: Record<string, unknown> }

const toolTurn = (calls: Call[]): ProviderDelta[] => [
  ...calls.map((call): ProviderDelta => ({ kind: 'tool-call', call })),
  { kind: 'done', stopReason: 'tool-calls' }
]

const answerTurn = (text = 'done'): ProviderDelta[] => [
  { kind: 'text', text },
  { kind: 'done', stopReason: 'end' }
]

// A tool that sleeps for its own duration, records when it was in flight, and answers with its label.
const timedTool = (
  name: string,
  delayMs: number,
  log: { starts: string[]; ends: string[]; inFlight: number; maxInFlight: number },
  options: { concurrencySafe?: boolean; label?: string } = {}
): ToolSpec => ({
  name,
  description: `sleeps ${delayMs} ms`,
  ...(options.concurrencySafe === true ? { concurrencySafe: true } : {}),
  run: async () => {
    log.starts.push(`${name}@${Date.now()}`)
    log.inFlight += 1
    log.maxInFlight = Math.max(log.maxInFlight, log.inFlight)
    await sleep(delayMs)
    log.inFlight -= 1
    log.ends.push(`${name}@${Date.now()}`)
    return options.label ?? name
  }
})

describe('turn loop read-only concurrency', () => {
  it('overlaps four concurrencySafe calls, is faster than serial, and keeps event/message order', async () => {
    const registry = new ToolRegistry(allowGate)
    const log = { starts: [] as string[], ends: [] as string[], inFlight: 0, maxInFlight: 0 }
    // Slowest first: completion order is the reverse of call order, so an out-of-order write-back would show.
    registry.register(timedTool('read_a', 90, log, { concurrencySafe: true }))
    registry.register(timedTool('read_b', 70, log, { concurrencySafe: true }))
    registry.register(timedTool('read_c', 50, log, { concurrencySafe: true }))
    registry.register(timedTool('read_d', 30, log, { concurrencySafe: true }))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([
          { id: 'c1', name: 'read_a', arguments: {} },
          { id: 'c2', name: 'read_b', arguments: {} },
          { id: 'c3', name: 'read_c', arguments: {} },
          { id: 'c4', name: 'read_d', arguments: {} }
        ]),
        answerTurn()
      ]),
      registry
    })

    let messages: readonly AgentMessage[] = []
    const startedAt = Date.now()
    const events = await collect(
      runtime.run('read four things', { onMessages: (m) => (messages = m) })
    )
    const elapsed = Date.now() - startedAt

    expect(log.maxInFlight).toBe(4)
    // Serial would be 90+70+50+30 = 240 ms; with four in flight the batch costs the slowest one (~90 ms).
    expect(elapsed).toBeLessThan(230)

    const finished = events.filter((event) => event.kind === 'tool-finished')
    expect(finished.map((event) => event.result.callId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(finished.map((event) => event.result.text)).toEqual([
      'read_a',
      'read_b',
      'read_c',
      'read_d'
    ])
    const toolMessages = messages.filter((message) => message.role === 'tool')
    expect(toolMessages.map((message) => message.toolCallId)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(toolMessages.map((message) => message.text)).toEqual([
      'read_a',
      'read_b',
      'read_c',
      'read_d'
    ])
  })

  it('serializes a write between reads: no overlap across the unsafe call', async () => {
    const registry = new ToolRegistry(allowGate)
    const log = { starts: [] as string[], ends: [] as string[], inFlight: 0, maxInFlight: 0 }
    registry.register(timedTool('read_one', 30, log, { concurrencySafe: true }))
    registry.register(timedTool('write_one', 30, log))
    registry.register(timedTool('read_two', 30, log, { concurrencySafe: true }))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([
          { id: 'c1', name: 'read_one', arguments: {} },
          { id: 'c2', name: 'write_one', arguments: {} },
          { id: 'c3', name: 'read_two', arguments: {} }
        ]),
        answerTurn()
      ]),
      registry
    })

    await collect(runtime.run('mixed calls'))

    // maxInFlight never exceeds 1: the write breaks the run, so the two reads around it cannot overlap.
    expect(log.maxInFlight).toBe(1)
    const order = log.starts.map((entry) => entry.split('@')[0])
    expect(order).toEqual(['read_one', 'write_one', 'read_two'])
  })

  it('only treats concurrencySafe tools as safe, and does not cap nothing', () => {
    const registry = new ToolRegistry(allowGate)
    registry.register(timedTool('plain', 0, { starts: [], ends: [], inFlight: 0, maxInFlight: 0 }))
    registry.register(
      timedTool(
        'safe',
        0,
        { starts: [], ends: [], inFlight: 0, maxInFlight: 0 },
        { concurrencySafe: true }
      )
    )
    expect(registry.concurrencySafe('plain')).toBe(false)
    expect(registry.concurrencySafe('safe')).toBe(true)
    expect(registry.concurrencySafe('unknown')).toBe(false)
  })

  it('caps a long run of safe calls at four in flight', async () => {
    const registry = new ToolRegistry(allowGate)
    const log = { starts: [] as string[], ends: [] as string[], inFlight: 0, maxInFlight: 0 }
    for (let index = 0; index < 8; index += 1) {
      registry.register(timedTool(`read_${index}`, 25, log, { concurrencySafe: true }))
    }
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn(
          Array.from({ length: 8 }, (_, index) => ({
            id: `c${index}`,
            name: `read_${index}`,
            arguments: {}
          }))
        ),
        answerTurn()
      ]),
      registry
    })

    await collect(runtime.run('eight reads'))

    expect(log.maxInFlight).toBe(4)
  })

  it('propagates a cancel into concurrent calls', async () => {
    const registry = new ToolRegistry(allowGate)
    const log = { starts: [] as string[], ends: [] as string[], inFlight: 0, maxInFlight: 0 }
    registry.register(timedTool('slow_a', 200, log, { concurrencySafe: true }))
    registry.register(timedTool('slow_b', 200, log, { concurrencySafe: true }))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([
          { id: 'c1', name: 'slow_a', arguments: {} },
          { id: 'c2', name: 'slow_b', arguments: {} }
        ]),
        answerTurn()
      ]),
      registry
    })
    const token = new CancellationToken()
    const events: TurnEvent[] = []
    const run = (async () => {
      for await (const event of runtime.run('two slow reads', { token })) events.push(event)
    })()
    setTimeout(() => token.cancel('stop'), 20)
    await run

    // The token abort lands on the dispatch guard, so the run ends as cancelled rather than after 400 ms.
    expect(events.some((event) => event.kind === 'cancelled')).toBe(true)
  })
})

describe('turn loop repeat-failure notice', () => {
  const failing = (name: string): ToolSpec => ({
    name,
    description: 'always fails',
    run: async () => {
      throw new Error('boom')
    }
  })

  it('adds the runtime notice on the third identical failure and not before', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register(failing('flaky'))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'flaky', arguments: { q: 'x', n: 1 } }]),
        toolTurn([{ id: 'c2', name: 'flaky', arguments: { n: 1, q: 'x' } }]),
        toolTurn([{ id: 'c3', name: 'flaky', arguments: { q: 'x', n: 1 } }]),
        answerTurn()
      ]),
      registry
    })

    const events = await collect(runtime.run('retry the same call'))
    const results = events
      .filter((event) => event.kind === 'tool-finished')
      .map((event) => event.result)

    expect(results).toHaveLength(3)
    expect(results[0]!.text).not.toContain(REPEAT_FAILURE_NOTICE)
    expect(results[1]!.text).not.toContain(REPEAT_FAILURE_NOTICE)
    expect(results[2]!.text).toContain(REPEAT_FAILURE_NOTICE)
    expect(results[2]!.text).toMatch(
      /\[runtime notice: this tool call has failed 3 times with identical arguments; stop repeating it, change strategy, inspect inputs, or ask the user\]$/
    )
  })

  it('resets the window when the arguments differ or a call succeeds', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register(failing('flaky'))
    registry.register({
      name: 'fine',
      description: 'succeeds',
      run: async () => 'ok'
    })
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'flaky', arguments: { q: 'x' } }]),
        toolTurn([{ id: 'c2', name: 'flaky', arguments: { q: 'x' } }]),
        toolTurn([{ id: 'c3', name: 'flaky', arguments: { q: 'y' } }]),
        toolTurn([{ id: 'c4', name: 'flaky', arguments: { q: 'y' } }]),
        toolTurn([{ id: 'c5', name: 'fine', arguments: {} }]),
        toolTurn([{ id: 'c6', name: 'flaky', arguments: { q: 'y' } }]),
        toolTurn([{ id: 'c7', name: 'flaky', arguments: { q: 'y' } }]),
        answerTurn()
      ]),
      registry
    })

    const events = await collect(runtime.run('mixed failures'))
    const results = events
      .filter((event) => event.kind === 'tool-finished')
      .map((event) => event.result)

    // c1..c2 = 2 in a row; c3 changes args (1); c4 = 2; c5 succeeds (window resets); c6 = 1; c7 = 2.
    expect(results.every((result) => !result.text.includes(REPEAT_FAILURE_NOTICE))).toBe(true)
  })

  it('counts an empty successful result as a failure for the window', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'silent',
      description: 'returns nothing',
      run: async () => ''
    })
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'silent', arguments: { path: 'a' } }]),
        toolTurn([{ id: 'c2', name: 'silent', arguments: { path: 'a' } }]),
        toolTurn([{ id: 'c3', name: 'silent', arguments: { path: 'a' } }]),
        answerTurn()
      ]),
      registry
    })

    const events = await collect(runtime.run('empty results'))
    const results = events
      .filter((event) => event.kind === 'tool-finished')
      .map((event) => event.result)
    expect(results[2]!.text).toContain(REPEAT_FAILURE_NOTICE)
  })
})

describe('turn loop repeat-timeout short circuit (PB-14)', () => {
  // A tool whose failure text names a timeout, the way fetch reports it: `AbortSignal.timeout` shows up
  // as `TimeoutError — The operation was aborted due to timeout` inside the failure text, not as a
  // registry `timeout` kind. Counts how many times it was actually dispatched.
  const timedOutFetch = (name: string, calls: { count: number }): ToolSpec => ({
    name,
    description: 'times out',
    run: async () => {
      calls.count += 1
      throw new Error('fetch timed out after 25000 ms')
    }
  })

  it('answers an identical call after a timeout from that failure instead of waiting again', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(timedOutFetch('fetch', calls))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'fetch', arguments: { url: 'https://x.test/slow' } }]),
        toolTurn([{ id: 'c2', name: 'fetch', arguments: { url: 'https://x.test/slow' } }]),
        answerTurn()
      ]),
      registry
    })

    const events = await collect(runtime.run('fetch the same slow url twice'))
    const results = events
      .filter((event) => event.kind === 'tool-finished')
      .map((event) => event.result)

    expect(calls.count).toBe(1)
    expect(results).toHaveLength(2)
    expect(results[1]!.ok).toBe(false)
    expect(results[1]!.text).toContain('fetch timed out after 25000 ms')
    expect(results[1]!.text).toContain(REPEAT_TIMEOUT_NOTICE)
    // The same result carries through to the transcript the model reads.
    const toolMessages = events.filter((event) => event.kind === 'tool-finished')
    expect(toolMessages[1]!.kind === 'tool-finished' && toolMessages[1]!.result.callId).toBe('c2')
  })

  it('still dispatches the call when the arguments change or the timeout was not the last call', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(timedOutFetch('fetch', calls))
    registry.register({
      name: 'list_files',
      description: 'succeeds',
      run: async () => 'a.txt'
    })
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'fetch', arguments: { url: 'https://x.test/slow' } }]),
        // Different URL: a new request, so it runs.
        toolTurn([{ id: 'c2', name: 'fetch', arguments: { url: 'https://x.test/other' } }]),
        // Another tool succeeded in between: the timeout record no longer applies.
        toolTurn([{ id: 'c3', name: 'list_files', arguments: {} }]),
        toolTurn([{ id: 'c4', name: 'fetch', arguments: { url: 'https://x.test/other' } }]),
        answerTurn()
      ]),
      registry
    })

    const events = await collect(runtime.run('mixed after timeout'))
    const results = events
      .filter((event) => event.kind === 'tool-finished')
      .map((event) => event.result)

    expect(calls.count).toBe(3)
    expect(results.filter((result) => result.text.includes(REPEAT_TIMEOUT_NOTICE))).toHaveLength(0)
  })

  it('recognises the registry timeout kind too (a tool that never answers)', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register({
      name: 'hang',
      description: 'never answers',
      defaultTimeoutMs: 10,
      run: async () => {
        calls.count += 1
        await sleep(200)
        return 'late'
      }
    })
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'hang', arguments: {} }]),
        toolTurn([{ id: 'c2', name: 'hang', arguments: {} }]),
        answerTurn()
      ]),
      registry
    })

    const events = await collect(runtime.run('hang twice'))
    const results = events
      .filter((event) => event.kind === 'tool-finished')
      .map((event) => event.result)

    expect(calls.count).toBe(1)
    expect(results[0]!.text).toContain('exceeded 10 ms')
    expect(results[1]!.text).toContain(REPEAT_TIMEOUT_NOTICE)
  })
})

describe('turn loop message ids across runs (PB-16)', () => {
  // The app assembles a runtime per turn and passes the previous run's messages back as `history`
  // (builtin-conversations.ts). A per-instance counter restarted at rt-1 every turn, so twelve turns
  // produced four distinct ids for 48 messages and the compactor's id-keyed lookup paired each tool result
  // with the wrong assistant call (measured 2026-12-29 in the built-in compaction certification spec).
  it('gives every message in a multi-turn session a distinct id even when each run builds its own runtime', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'read',
      description: 'reads',
      reobtainable: true,
      run: async (arguments_): Promise<string> => `contents of ${String(arguments_.path)}`
    })
    const messagesFor = async (
      runtime: AgentRuntime,
      prompt: string,
      history: AgentMessage[]
    ): Promise<AgentMessage[]> => {
      let next: AgentMessage[] = history
      for await (const event of runtime.run(prompt, {
        history,
        onMessages: (messages) => {
          next = [...messages]
        }
      })) {
        void event
      }
      return next
    }

    let history: AgentMessage[] = []
    for (let turn = 1; turn <= 3; turn += 1) {
      const runtime = new AgentRuntime({
        provider: scripted([
          toolTurn([
            { id: `call-read-${turn}`, name: 'read', arguments: { path: `big-${turn}.txt` } }
          ]),
          answerTurn('read done')
        ]),
        registry
      })
      history = await messagesFor(runtime, `Read big-${turn}.txt`, history)
    }

    const ids = history.map((message) => message.id)
    expect(ids.length).toBeGreaterThanOrEqual(12)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

// PB-20 (2026-12-30): a repeat of a successful read whose result is still in the transcript is answered
// with a pointer. Measured on run pb18-full-2026-12-30 T5: 7 of 64 calls repeated an identical
// full-text fetch, 22% of all result characters were the same article twice, and the transcript is resent
// on every step.
describe('repeat of a successful read', () => {
  const doc = (
    name: string,
    calls: { count: number },
    body: string,
    extra: Partial<ToolSpec> = {}
  ): ToolSpec => ({
    name,
    description: 'returns a document',
    concurrencySafe: true,
    reobtainable: true,
    run: async (arguments_) => {
      calls.count += 1
      return `${String(arguments_.id)}:${body}`
    },
    ...extra
  })

  const resultsOf = (events: TurnEvent[]): ToolResult[] =>
    events.filter((event) => event.kind === 'tool-finished').map((event) => event.result)

  it('points at the earlier result instead of re-injecting the same document', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(doc('read_doc', calls, 'D'.repeat(5_000)))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'read_doc', arguments: { id: 'article-1' } }]),
        toolTurn([{ id: 'c2', name: 'read_doc', arguments: { id: 'article-1' } }]),
        answerTurn()
      ]),
      registry
    })

    const results = resultsOf(await collect(runtime.run('read it twice')))

    expect(calls.count).toBe(1)
    expect(results).toHaveLength(2)
    expect(results[1]!.text).toContain(REPEAT_SUCCESS_NOTICE)
    // The body is not injected a second time: the pointer is a line, not five thousand characters.
    expect(results[1]!.text.length).toBeLessThan(500)
    expect(results[1]!.text).not.toContain('D'.repeat(200))
    expect(results[1]!.meta?.repeatOf).toBe('c1')
  })

  it('runs again after a tool that is not reobtainable, because the earlier read may be stale', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(doc('read_doc', calls, 'D'.repeat(5_000)))
    registry.register({
      name: 'write_doc',
      description: 'mutates',
      run: async () => 'written'
    })
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'read_doc', arguments: { id: 'article-1' } }]),
        toolTurn([{ id: 'c2', name: 'write_doc', arguments: { id: 'article-1' } }]),
        toolTurn([{ id: 'c3', name: 'read_doc', arguments: { id: 'article-1' } }]),
        answerTurn()
      ]),
      registry
    })

    const results = resultsOf(await collect(runtime.run('read, write, read')))
    const reads = results.filter((result) => result.name === 'read_doc')

    expect(calls.count).toBe(2)
    expect(reads.every((result) => !result.text.includes(REPEAT_SUCCESS_NOTICE))).toBe(true)
  })

  it('runs again once compaction has replaced the earlier result with a marker', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(doc('read_doc', calls, 'D'.repeat(5_000)))
    const compactor = {
      async compact(messages: AgentMessage[]) {
        return {
          compacted: true,
          reason: 'test fold',
          messages: messages.map((message) =>
            message.role === 'tool'
              ? { ...message, text: '[tool result elided by compaction]' }
              : message
          )
        }
      }
    }
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'read_doc', arguments: { id: 'article-1' } }]),
        toolTurn([{ id: 'c2', name: 'read_doc', arguments: { id: 'article-1' } }]),
        answerTurn()
      ]),
      registry,
      compactor,
      contextLimitMessages: 2
    })

    const results = resultsOf(await collect(runtime.run('read after a fold')))

    expect(calls.count).toBe(2)
    expect(results[1]!.text).not.toContain(REPEAT_SUCCESS_NOTICE)
  })

  it('leaves small results, different arguments and non-reobtainable tools alone', async () => {
    const registry = new ToolRegistry(allowGate)
    const small = { count: 0 }
    const big = { count: 0 }
    const live = { count: 0 }
    registry.register(doc('small_doc', small, 'tiny'))
    registry.register(doc('big_doc', big, 'D'.repeat(5_000)))
    registry.register(doc('live_query', live, 'L'.repeat(5_000), { reobtainable: false }))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'small_doc', arguments: { id: 'a' } }]),
        toolTurn([{ id: 'c2', name: 'small_doc', arguments: { id: 'a' } }]),
        toolTurn([{ id: 'c3', name: 'big_doc', arguments: { id: 'a' } }]),
        toolTurn([{ id: 'c4', name: 'big_doc', arguments: { id: 'b' } }]),
        toolTurn([{ id: 'c5', name: 'live_query', arguments: { id: 'a' } }]),
        toolTurn([{ id: 'c6', name: 'live_query', arguments: { id: 'a' } }]),
        answerTurn()
      ]),
      registry
    })

    const results = resultsOf(await collect(runtime.run('mixed repeats')))

    expect(small.count).toBe(2)
    expect(big.count).toBe(2)
    expect(live.count).toBe(2)
    expect(results.filter((result) => result.text.includes(REPEAT_SUCCESS_NOTICE))).toHaveLength(0)
  })
})

// PB-21 (2026-12-30): the instruction text has said "no more than 12 fetch calls per question" since PB-10,
// and measured on run pb18-full-2026-12-30 the T6 answer made 39, 27 and 18. A tool that declares
// maxCallsPerRun is now refused by the loop past that count.
describe('per-run call budget', () => {
  const resultsOf = (events: TurnEvent[]): ToolResult[] =>
    events.filter((event) => event.kind === 'tool-finished').map((event) => event.result)

  const counting = (name: string, limit: number, calls: { count: number }): ToolSpec => ({
    name,
    description: 'counted tool',
    concurrencySafe: true,
    maxCallsPerRun: limit,
    run: async () => {
      calls.count += 1
      return 'ok'
    }
  })

  it('refuses calls past the declared budget instead of dispatching them', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(counting('web_get', 2, calls))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([{ id: 'c1', name: 'web_get', arguments: { url: 'https://a.example' } }]),
        toolTurn([{ id: 'c2', name: 'web_get', arguments: { url: 'https://b.example' } }]),
        toolTurn([{ id: 'c3', name: 'web_get', arguments: { url: 'https://c.example' } }]),
        toolTurn([{ id: 'c4', name: 'web_get', arguments: { url: 'https://d.example' } }]),
        answerTurn()
      ]),
      registry
    })

    const results = resultsOf(await collect(runtime.run('fetch a lot')))

    expect(calls.count).toBe(2)
    expect(results).toHaveLength(4)
    expect(results.slice(0, 2).every((result) => result.ok)).toBe(true)
    expect(results[2]!.ok).toBe(false)
    expect(results[2]!.text).toContain(BUDGET_SPENT_NOTICE)
    expect(results[3]!.text).toContain('web_get: 2 call(s) allowed per question')
    expect(results[3]!.failure?.name).toBe('BudgetSpent')
  })

  it('counts calls in one parallel batch against the same limit', async () => {
    const registry = new ToolRegistry(allowGate)
    const calls = { count: 0 }
    registry.register(counting('web_get', 3, calls))
    const runtime = new AgentRuntime({
      provider: scripted([
        toolTurn([
          { id: 'c1', name: 'web_get', arguments: { url: 'https://a.example' } },
          { id: 'c2', name: 'web_get', arguments: { url: 'https://b.example' } },
          { id: 'c3', name: 'web_get', arguments: { url: 'https://c.example' } },
          { id: 'c4', name: 'web_get', arguments: { url: 'https://d.example' } }
        ]),
        answerTurn()
      ]),
      registry
    })

    const results = resultsOf(await collect(runtime.run('four at once')))

    expect(calls.count).toBe(3)
    expect(results.filter((result) => result.ok)).toHaveLength(3)
    expect(results[3]!.text).toContain(BUDGET_SPENT_NOTICE)
  })

  it('leaves tools that declare no budget, and other runs, untouched', async () => {
    const registry = new ToolRegistry(allowGate)
    const counted = { count: 0 }
    const uncounted = { count: 0 }
    registry.register(counting('web_get', 1, counted))
    registry.register({
      name: 'free_get',
      description: 'no limit',
      concurrencySafe: true,
      run: async () => {
        uncounted.count += 1
        return 'ok'
      }
    })
    const turns = (): ProviderDelta[][] => [
      toolTurn([{ id: 'c1', name: 'web_get', arguments: { url: 'https://a.example' } }]),
      toolTurn([{ id: 'c2', name: 'web_get', arguments: { url: 'https://b.example' } }]),
      toolTurn([{ id: 'c3', name: 'free_get', arguments: { url: 'https://c.example' } }]),
      toolTurn([{ id: 'c4', name: 'free_get', arguments: { url: 'https://d.example' } }]),
      answerTurn()
    ]
    const runtime = new AgentRuntime({ provider: scripted([...turns(), ...turns()]), registry })

    const first = resultsOf(await collect(runtime.run('run one')))
    const second = resultsOf(await collect(runtime.run('run two')))

    expect(counted.count).toBe(2)
    expect(uncounted.count).toBe(4)
    expect(first.filter((result) => result.text.includes(BUDGET_SPENT_NOTICE))).toHaveLength(1)
    // The budget is per run: the second run gets its own single web_get call.
    expect(second.filter((result) => result.text.includes(BUDGET_SPENT_NOTICE))).toHaveLength(1)
    expect(second[0]!.ok).toBe(true)
  })
})
