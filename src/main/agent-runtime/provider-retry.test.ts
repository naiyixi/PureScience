import { describe, expect, it, vi } from 'vitest'
import { OpenAiCompatibleProvider, nextRetryDelayMs, parseRetryAfterMs } from './openai-provider'
import { CancellationToken } from './cancellation'
import type { ProviderDelta } from './types'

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

const okStream = (): Response =>
  new Response(
    streamOf([
      sse({ content: 'recovered' }),
      sse({}, { finish_reason: 'stop' }),
      'data: [DONE]\n\n'
    ]),
    { status: 200 }
  )

const providerWith = (
  fetchImpl: typeof fetch,
  overrides: Record<string, unknown> = {}
): OpenAiCompatibleProvider =>
  new OpenAiCompatibleProvider({
    name: 'test-vendor',
    baseUrl: 'https://vendor.example/v1',
    model: 'test-model',
    apiKey: 'sk-test',
    fetchImpl,
    // Tests never wait a real second: the delay formula is checked on its own below.
    retryBaseDelayMs: 5,
    ...overrides
  })

const collect = async (
  provider: OpenAiCompatibleProvider,
  token = new CancellationToken()
): Promise<ProviderDelta[]> => {
  const deltas: ProviderDelta[] = []
  for await (const delta of provider.stream({ messages: [], tools: [] }, token)) deltas.push(delta)
  return deltas
}

describe('provider retry with backoff', () => {
  it('retries a 429 and finishes the turn once the vendor recovers', async () => {
    const fetchImpl = vi.fn(async () => {
      if ((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls.length === 1) {
        return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })
      }
      return okStream()
    })

    const deltas = await collect(providerWith(fetchImpl as unknown as typeof fetch))

    expect(deltas.filter((delta) => delta.kind === 'retry')).toEqual([
      { kind: 'retry', attempt: 1, delayMs: 1000, reason: expect.stringContaining('HTTP 429') }
    ])
    expect(deltas.filter((delta) => delta.kind === 'text')).toEqual([
      { kind: 'text', text: 'recovered' }
    ])
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(2)
  })

  it('retries a 503 and recovers within the default budget', async () => {
    const fetchImpl = vi.fn(async () => {
      const calls = (fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls.length
      return calls < 3 ? new Response('unavailable', { status: 503 }) : okStream()
    })

    const deltas = await collect(providerWith(fetchImpl as unknown as typeof fetch))

    expect(deltas.filter((delta) => delta.kind === 'retry').map((d) => d.attempt ?? 0)).toEqual([
      1, 2
    ])
    expect(deltas.some((delta) => delta.kind === 'text' && delta.text === 'recovered')).toBe(true)
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(3)
  })

  it('gives up after maxRetries and surfaces the vendor error', async () => {
    const fetchImpl = vi.fn(async () => new Response('still down', { status: 503 }))

    const failure = await collect(
      providerWith(fetchImpl as unknown as typeof fetch, { maxRetries: 2 })
    ).catch((error: unknown) => error)

    expect(failure).toMatchObject({ kind: 'provider', retryable: true })
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(3)
  })

  it('does not retry once a delta has already been yielded', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(streamOf([sse({ content: 'partial' })]), { status: 200 })
    )

    const failure = await collect(providerWith(fetchImpl as unknown as typeof fetch)).catch(
      (error: unknown) => error
    )

    // The stream ended without a finish reason (retryable by itself), but text already reached the UI, so a
    // second attempt would duplicate it.
    expect(failure).toMatchObject({ kind: 'transport', retryable: true })
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(1)
  })

  it('stops waiting for a retry immediately when the token is cancelled', async () => {
    const token = new CancellationToken()
    const fetchImpl = vi.fn(async () => {
      // A long Retry-After: if the cancel did not clear the wait, this test would sit for seconds.
      return new Response('slow down', { status: 429, headers: { 'retry-after': '30' } })
    })
    const provider = providerWith(fetchImpl as unknown as typeof fetch)

    const started = Date.now()
    const running = collect(provider, token).catch((error: unknown) => error)
    setTimeout(() => token.cancel('user pressed stop'), 20)
    const failure = await running
    const elapsed = Date.now() - started

    expect(failure).toMatchObject({ kind: 'cancel' })
    expect(elapsed).toBeLessThan(1_500)
    expect((fetchImpl as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(1)
  })

  it('parses Retry-After in seconds and as an HTTP-date, and ignores junk', () => {
    expect(parseRetryAfterMs('2')).toBe(2000)
    expect(parseRetryAfterMs('0.5')).toBe(500)
    const future = new Date(Date.now() + 5000).toUTCString()
    const parsed = parseRetryAfterMs(future)
    expect(parsed).toBeGreaterThan(1000)
    expect(parsed).toBeLessThanOrEqual(5000)
    expect(parseRetryAfterMs('soon')).toBeUndefined()
    expect(parseRetryAfterMs(null)).toBeUndefined()
  })

  it('backs off exponentially with jitter and honours a bounded Retry-After', () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const base = 1000 * 2 ** attempt
      const delay = nextRetryDelayMs(attempt, undefined, 1000)
      expect(delay).toBeGreaterThanOrEqual(base)
      expect(delay).toBeLessThan(base + 250)
    }
    expect(nextRetryDelayMs(0, 2500, 1000)).toBe(2500)
    expect(nextRetryDelayMs(0, 999_999, 1000)).toBe(30_000)
  })
})
