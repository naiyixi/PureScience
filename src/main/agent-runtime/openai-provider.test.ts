import { describe, expect, it, vi } from 'vitest'
import { OpenAiCompatibleProvider, toOpenAiMessages } from './openai-provider'
import { CancellationToken } from './cancellation'
import type { AgentMessage, ProviderDelta } from './types'

const streamOf = (chunks: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
}

const sse = (delta: unknown, extra: Record<string, unknown> = {}): string =>
  `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`

const collect = async (
  provider: OpenAiCompatibleProvider,
  token = new CancellationToken()
): Promise<ProviderDelta[]> => {
  const deltas: ProviderDelta[] = []
  for await (const delta of provider.stream({ messages: [], tools: [] }, token)) deltas.push(delta)
  return deltas
}

const providerWith = (
  fetchImpl: typeof fetch,
  overrides: Record<string, unknown> = {}
): OpenAiCompatibleProvider =>
  new OpenAiCompatibleProvider({
    name: 'test-vendor',
    baseUrl: 'https://vendor.example/v1/',
    model: 'test-model',
    apiKey: 'sk-test',
    fetchImpl,
    ...overrides
  })

describe('OpenAiCompatibleProvider', () => {
  it('streams text and a finish reason from a single response body', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          streamOf([
            sse({ content: 'hi' }),
            sse({}, { finish_reason: 'stop' }),
            'data: [DONE]\n\n'
          ]),
          {
            status: 200
          }
        )
    )
    const deltas = await collect(providerWith(fetchImpl as unknown as typeof fetch))

    expect(deltas).toEqual([
      { kind: 'text', text: 'hi' },
      { kind: 'done', stopReason: 'end' }
    ])
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    expect(url).toBe('https://vendor.example/v1/chat/completions')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test')
  })

  it('reassembles a frame split across transport chunks', async () => {
    const body = sse({ content: 'split' })
    const midpoint = Math.floor(body.length / 2)
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          streamOf([
            body.slice(0, midpoint),
            body.slice(midpoint),
            sse({}, { finish_reason: 'stop' })
          ]),
          {
            status: 200
          }
        )
    )

    const deltas = await collect(providerWith(fetchImpl as unknown as typeof fetch))

    expect(deltas[0]).toEqual({ kind: 'text', text: 'split' })
  })

  it('names the vendor and status on a rejected key, and keeps the body readable', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('{"error":"invalid api key sk-live1234567890"}', { status: 401 })
    )

    const failure = await collect(providerWith(fetchImpl as unknown as typeof fetch)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ kind: 'provider', retryable: false })
    if (failure instanceof Error) expect(failure.message).toContain('HTTP 401')
    expect(JSON.stringify(failure)).not.toContain('sk-live1234567890')
  })

  it('marks 429 and 5xx retryable, 400 not', async () => {
    const at = async (status: number): Promise<{ retryable: unknown }> => {
      const fetchImpl = vi.fn(async () => new Response('nope', { status }))
      const error = await collect(
        providerWith(fetchImpl as unknown as typeof fetch, { maxRetries: 0 })
      ).catch((e: unknown) => e)
      return error as { retryable: unknown }
    }
    expect((await at(429)).retryable).toBe(true)
    expect((await at(503)).retryable).toBe(true)
    expect((await at(400)).retryable).toBe(false)
  })

  it('refuses to look successful when the vendor streams nothing usable', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(streamOf(['<html>gateway timeout</html>']), { status: 200 })
    )

    const failure = await collect(providerWith(fetchImpl as unknown as typeof fetch)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ kind: 'protocol' })
    if (failure instanceof Error) expect(failure.message).toContain('nothing usable')
  })

  it('reports a truncated stream instead of returning a short answer as if it were complete', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(streamOf([sse({ content: 'cut' })]), { status: 200 })
    )

    const failure = await collect(providerWith(fetchImpl as unknown as typeof fetch)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ kind: 'transport', retryable: true })
  })

  it('asks the vendor for a usage chunk, because a stream without it reports no tokens at all', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf([sse({ content: 'hi' }), sse({}, { finish_reason: 'stop' })]), {
          status: 200
        })
    )

    await collect(providerWith(fetchImpl as unknown as typeof fetch))

    const [, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    const body = JSON.parse(String(init.body)) as { stream_options?: { include_usage?: boolean } }
    expect(body.stream_options).toEqual({ include_usage: true })
  })

  it('drops the field and retries when a vendor rejects stream_options by name', async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const asked = /stream_options/.test(String(init.body))
      if (asked) {
        return new Response(
          '{"error":{"message":"Unrecognized request argument supplied: stream_options"}}',
          { status: 400 }
        )
      }
      return new Response(streamOf([sse({ content: 'hi' }), sse({}, { finish_reason: 'stop' })]), {
        status: 200
      })
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const deltas = await collect(providerWith(fetchImpl as unknown as typeof fetch))

      expect(deltas[0]).toEqual({ kind: 'text', text: 'hi' })
      const calls = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock
        .calls
      expect(calls).toHaveLength(2)
      expect(String(calls[0]![1].body)).toContain('stream_options')
      expect(String(calls[1]![1].body)).not.toContain('stream_options')
      // The fallback has to leave a trace: a turn whose usage is unknown should be explainable later.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('rejected stream_options'))
    } finally {
      warn.mockRestore()
    }
  })

  // H3: a request without an output budget inherits a vendor-side default, and a long generate_plan JSON
  // was cut mid-arguments there (`{ __unparsed_arguments }`, 33 blind re-sends in 68 sessions, 2027-01-02).
  it('states an output budget on every request and honours a configured one', async () => {
    const ok = vi.fn(
      async () =>
        new Response(streamOf([sse({ content: 'hi' }), sse({}, { finish_reason: 'stop' })]), {
          status: 200
        })
    )
    await collect(providerWith(ok as unknown as typeof fetch))
    const body = JSON.parse(
      String((ok as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]![1].body)
    ) as { max_tokens?: number }
    expect(body.max_tokens).toBe(8192)

    const configured = vi.fn(
      async () =>
        new Response(streamOf([sse({ content: 'hi' }), sse({}, { finish_reason: 'stop' })]), {
          status: 200
        })
    )
    await collect(providerWith(configured as unknown as typeof fetch, { maxTokens: 4096 }))
    const configuredBody = JSON.parse(
      String(
        (configured as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]![1]
          .body
      )
    ) as { max_tokens?: number }
    expect(configuredBody.max_tokens).toBe(4096)
  })

  it('drops max_tokens and retries when a vendor rejects the field by name', async () => {
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const asked = /max_tokens/.test(String(init.body))
      if (asked) {
        return new Response(
          '{"error":{"message":"Unsupported parameter: max_tokens is not supported with this model"}}',
          { status: 400 }
        )
      }
      return new Response(streamOf([sse({ content: 'hi' }), sse({}, { finish_reason: 'stop' })]), {
        status: 200
      })
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const deltas = await collect(providerWith(fetchImpl as unknown as typeof fetch))

      expect(deltas[0]).toEqual({ kind: 'text', text: 'hi' })
      const calls = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock
        .calls
      expect(calls).toHaveLength(2)
      expect(String(calls[0]![1].body)).toContain('max_tokens')
      expect(String(calls[1]![1].body)).not.toContain('max_tokens')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('rejected max_tokens'))
    } finally {
      warn.mockRestore()
    }
  })

  it('still surfaces a 400 that does not name the field instead of retrying it', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('{"error":{"message":"model not found"}}', { status: 400 })
    )

    const failure = await collect(providerWith(fetchImpl as unknown as typeof fetch)).catch(
      (error: unknown) => error
    )

    expect(failure).toMatchObject({ kind: 'provider', retryable: false })
    if (failure instanceof Error) expect(failure.message).toContain('HTTP 400')
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(1)
  })

  it('turns an aborted request into a cancel, not a network error', async () => {
    const token = new CancellationToken()
    const fetchImpl = vi.fn(
      async (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
    )
    const provider = providerWith(fetchImpl as unknown as typeof fetch)
    const running = collect(provider, token)
    token.cancel('user pressed stop')

    await expect(running).rejects.toMatchObject({ kind: 'cancel' })
  })

  it('sends the argument schema of every tool to the vendor', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(streamOf([sse({ content: 'ok' }), sse({}, { finish_reason: 'stop' })]), {
          status: 200
        })
    )
    const provider = providerWith(fetchImpl as unknown as typeof fetch)
    const schema = {
      type: 'object',
      properties: { title: { type: 'string' }, status: { type: 'string', enum: ['completed'] } },
      required: ['title', 'status']
    }
    for await (const delta of provider.stream(
      {
        messages: [],
        tools: [
          { name: 'update_step_status', description: 'records a step', parameters: schema },
          { name: 'list', description: 'lists files' }
        ]
      },
      new CancellationToken()
    )) {
      if (delta.kind === 'done') break
    }

    const [, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]
    const body = JSON.parse(String(init.body)) as {
      tools: Array<{ type: string; function: { name: string; parameters?: unknown } }>
    }
    expect(body.tools[0]?.function.parameters).toEqual(schema)
    // A tool with no declared schema still sends an object schema rather than omitting the field: several
    // OpenAI-compatible vendors reject a function tool without `parameters`.
    expect(body.tools[1]?.function.parameters).toEqual({ type: 'object', properties: {} })
  })
})

describe('toOpenAiMessages', () => {
  it('carries assistant tool calls and answers them by id', () => {
    const messages: AgentMessage[] = [
      { id: '1', role: 'user', text: 'read a.csv', createdAt: 0 },
      {
        id: '2',
        role: 'assistant',
        text: '',
        createdAt: 0,
        toolCalls: [{ id: 'c1', name: 'read', arguments: { path: 'a.csv' } }]
      },
      { id: '3', role: 'tool', text: 'ok', toolCallId: 'c1', createdAt: 0 }
    ]

    expect(toOpenAiMessages(messages)).toEqual([
      { role: 'user', content: 'read a.csv' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a.csv"}' } }
        ]
      },
      { role: 'tool', content: 'ok', tool_call_id: 'c1' }
    ])
  })
})
