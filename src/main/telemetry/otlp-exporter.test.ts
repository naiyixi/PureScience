import { describe, expect, it, vi } from 'vitest'

import { createOtlpExporter, toOtlpPayload, type TelemetrySpan } from './otlp-exporter'

const span = (overrides: Partial<TelemetrySpan> = {}): TelemetrySpan => ({
  traceId: 'a'.repeat(32),
  spanId: 'b'.repeat(16),
  name: 'acp.turn',
  kind: 'internal',
  startTimeMs: 1_000,
  endTimeMs: 1_500,
  attributes: { 'purescience.turn.tools': 2 },
  status: 'ok',
  ...overrides
})

type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> }

const fakeFetch = (
  responses: Array<{ ok: boolean; status: number } | Error> = []
): { impl: typeof fetch; calls: Call[] } => {
  const calls: Call[] = []
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      headers: init.headers as Record<string, string>
    })
    const next = responses.shift()
    if (!next) return { ok: true, status: 200 }
    if (next instanceof Error) throw next
    return next
  }) as unknown as typeof fetch
  return { impl, calls }
}

const quietTimers = (): {
  set: (handler: () => void) => { unref: () => void }
  clear: () => void
  tick: () => void
} => {
  const pending: Array<() => void> = []
  return {
    set: (handler: () => void) => {
      pending.push(handler)
      return { unref: () => undefined }
    },
    clear: () => undefined,
    tick: () => pending.forEach((handler) => handler())
  }
}

describe('OTLP/HTTP JSON mapping', () => {
  it('writes the resourceSpans shape a collector expects, with nano timestamps and code-mapped status', () => {
    const payload = toOtlpPayload([span({ status: 'error', statusMessage: 'tool failed' })], {
      serviceName: 'purescience-desktop'
    })
    const resourceSpans = (payload.resourceSpans as Array<Record<string, unknown>>)[0]
    const resource = resourceSpans.resource as { attributes: Array<Record<string, unknown>> }
    expect(resource.attributes).toEqual([
      { key: 'service.name', value: { stringValue: 'purescience-desktop' } }
    ])
    const scopeSpans = (resourceSpans.scopeSpans as Array<Record<string, unknown>>)[0]
    const encoded = (scopeSpans.spans as Array<Record<string, unknown>>)[0]
    expect(encoded).toMatchObject({
      traceId: 'a'.repeat(32),
      spanId: 'b'.repeat(16),
      name: 'acp.turn',
      kind: 1,
      startTimeUnixNano: '1000000000',
      endTimeUnixNano: '1500000000',
      status: { code: 2 },
      statusMessage: { stringValue: 'tool failed' }
    })
    expect(encoded.attributes).toEqual([
      { key: 'purescience.turn.tools', value: { intValue: '2' } }
    ])
  })

  it('drops undefined attributes instead of writing placeholders', () => {
    const payload = toOtlpPayload(
      [
        span({
          attributes: {
            'gen_ai.request.model': undefined,
            'gen_ai.usage.input_tokens': 12,
            'purescience.model.span_basis': 'turn-usage'
          }
        })
      ],
      { serviceName: 'purescience-desktop' }
    )
    const resourceSpans = (payload.resourceSpans as Array<Record<string, unknown>>)[0]
    const scopeSpans = (resourceSpans.scopeSpans as Array<Record<string, unknown>>)[0]
    const encoded = (scopeSpans.spans as Array<Record<string, unknown>>)[0]
    expect(encoded.attributes).toEqual([
      { key: 'gen_ai.usage.input_tokens', value: { intValue: '12' } },
      { key: 'purescience.model.span_basis', value: { stringValue: 'turn-usage' } }
    ])
  })
})

describe('OTLP exporter', () => {
  it('posts a batch as application/json and empties the buffer', async () => {
    const { impl, calls } = fakeFetch()
    const timers = quietTimers()
    const exporter = createOtlpExporter({
      tracesUrl: 'http://127.0.0.1:4318/v1/traces',
      resource: { serviceName: 'purescience-desktop' },
      deps: { fetchImpl: impl, setIntervalImpl: timers.set, clearIntervalImpl: timers.clear }
    })
    exporter.record(span())
    expect(exporter.pending()).toBe(1)
    await exporter.flush()
    expect(exporter.pending()).toBe(0)
    expect(calls[0].url).toBe('http://127.0.0.1:4318/v1/traces')
    expect(calls[0].headers['content-type']).toBe('application/json')
    const resourceSpans = (calls[0].body.resourceSpans as Array<Record<string, unknown>>)[0]
    const scopeSpans = (resourceSpans.scopeSpans as Array<Record<string, unknown>>)[0]
    expect((scopeSpans.spans as unknown[]).length).toBe(1)
  })

  it('sends when the batch is full, without waiting for the timer', async () => {
    const { impl, calls } = fakeFetch()
    const timers = quietTimers()
    const exporter = createOtlpExporter({
      tracesUrl: 'http://collector:4318/v1/traces',
      resource: { serviceName: 'purescience-desktop' },
      maxBatch: 2,
      deps: { fetchImpl: impl, setIntervalImpl: timers.set, clearIntervalImpl: timers.clear }
    })
    exporter.record(span())
    expect(calls.length).toBe(0)
    exporter.record(span())
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.length).toBe(1)
    expect(exporter.pending()).toBe(0)
  })

  it('flushes on the interval so a turn reaches the collector while it is still on screen', async () => {
    const { impl, calls } = fakeFetch()
    const timers = quietTimers()
    createOtlpExporter({
      tracesUrl: 'http://collector:4318/v1/traces',
      resource: { serviceName: 'purescience-desktop' },
      deps: { fetchImpl: impl, setIntervalImpl: timers.set, clearIntervalImpl: timers.clear }
    }).record(span())
    timers.tick()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.length).toBe(1)
  })

  it('reports a dropped batch once, not once per span, and keeps accepting spans', async () => {
    const { impl } = fakeFetch([{ ok: false, status: 503 }, new Error('ECONNREFUSED')])
    const onDrop = vi.fn()
    const timers = quietTimers()
    const exporter = createOtlpExporter({
      tracesUrl: 'http://collector:4318/v1/traces',
      resource: { serviceName: 'purescience-desktop' },
      deps: {
        fetchImpl: impl,
        onDrop,
        setIntervalImpl: timers.set,
        clearIntervalImpl: timers.clear
      }
    })
    exporter.record(span())
    await exporter.flush()
    exporter.record(span())
    await exporter.flush()
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith('http-status', '503')
    expect(exporter.pending()).toBe(0)
  })

  it('never rejects when the collector is unreachable', async () => {
    const { impl } = fakeFetch([new Error('ECONNREFUSED')])
    const timers = quietTimers()
    const exporter = createOtlpExporter({
      tracesUrl: 'http://collector:4318/v1/traces',
      resource: { serviceName: 'purescience-desktop' },
      deps: { fetchImpl: impl, setIntervalImpl: timers.set, clearIntervalImpl: timers.clear }
    })
    exporter.record(span())
    await expect(exporter.flush()).resolves.toBeUndefined()
  })

  it('stops the timer and takes one last batch on dispose', async () => {
    const { impl, calls } = fakeFetch()
    const clear = vi.fn()
    const exporter = createOtlpExporter({
      tracesUrl: 'http://collector:4318/v1/traces',
      resource: { serviceName: 'purescience-desktop' },
      deps: { fetchImpl: impl, setIntervalImpl: quietTimers().set, clearIntervalImpl: clear }
    })
    exporter.record(span())
    exporter.dispose()
    expect(clear).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(calls.length).toBe(1)
    exporter.record(span())
    expect(exporter.pending()).toBe(0)
  })
})
