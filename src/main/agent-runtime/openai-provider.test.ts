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
      const error = await collect(providerWith(fetchImpl as unknown as typeof fetch)).catch(
        (e: unknown) => e
      )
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
