import { afterEach, describe, expect, it } from 'vitest'

import {
  OTLP_STANDARD_BASE_ENV,
  OTLP_STANDARD_TRACES_ENV,
  OTLP_URL_ENV,
  configureRuntimeTelemetry,
  forgetRuntimeSessions,
  observeRuntimeEvent,
  resetRuntimeTelemetryForTests,
  resolveOtlpTracesUrl,
  resolveRuntimeTelemetry
} from './service'

afterEach(() => {
  resetRuntimeTelemetryForTests()
})

describe('OTLP endpoint configuration', () => {
  it('is off when nothing is configured', () => {
    expect(resolveOtlpTracesUrl({})).toBeUndefined()
    expect(resolveRuntimeTelemetry({})).toBeNull()
  })

  it('appends the signal path to a base endpoint and leaves a traces endpoint alone', () => {
    expect(resolveOtlpTracesUrl({ [OTLP_STANDARD_BASE_ENV]: 'http://127.0.0.1:4318' })).toBe(
      'http://127.0.0.1:4318/v1/traces'
    )
    expect(resolveOtlpTracesUrl({ [OTLP_STANDARD_BASE_ENV]: 'http://127.0.0.1:4318/' })).toBe(
      'http://127.0.0.1:4318/v1/traces'
    )
    expect(
      resolveOtlpTracesUrl({ [OTLP_STANDARD_TRACES_ENV]: 'https://collector.example/v1/traces' })
    ).toBe('https://collector.example/v1/traces')
    expect(resolveOtlpTracesUrl({ [OTLP_URL_ENV]: 'https://collector.example/otel' })).toBe(
      'https://collector.example/otel/v1/traces'
    )
  })

  it('prefers the product-specific variable over the standard ones', () => {
    expect(
      resolveOtlpTracesUrl({
        [OTLP_URL_ENV]: 'http://explicit:4318',
        [OTLP_STANDARD_TRACES_ENV]: 'http://standard:4318/v1/traces'
      })
    ).toBe('http://explicit:4318/v1/traces')
  })

  it('refuses a non-http endpoint instead of pretending to export', () => {
    expect(resolveOtlpTracesUrl({ [OTLP_URL_ENV]: 'file:///tmp/spans.json' })).toBeUndefined()
    expect(resolveOtlpTracesUrl({ [OTLP_URL_ENV]: 'not a url' })).toBeUndefined()
    expect(resolveRuntimeTelemetry({ [OTLP_URL_ENV]: 'file:///tmp/spans.json' })).toBeNull()
  })
})

describe('runtime telemetry sink', () => {
  it('is a no-op when disabled', () => {
    configureRuntimeTelemetry(null)
    expect(() =>
      observeRuntimeEvent({ kind: 'stop', timestamp: 1, sessionId: 's', promptMessageId: 'p' })
    ).not.toThrow()
  })

  it('never lets a broken sink escape into the publication path', () => {
    configureRuntimeTelemetry({
      observe: () => {
        throw new Error('boom')
      },
      forget: () => undefined,
      flush: async () => undefined,
      dispose: () => undefined
    })
    expect(() =>
      observeRuntimeEvent({ kind: 'stop', timestamp: 1, sessionId: 's', promptMessageId: 'p' })
    ).not.toThrow()
  })

  it('closes the open turns of every session a connection close disposes', () => {
    const forgotten: string[] = []
    configureRuntimeTelemetry({
      observe: () => undefined,
      forget: (sessionId) => forgotten.push(sessionId),
      flush: async () => undefined,
      dispose: () => undefined
    })
    forgetRuntimeSessions(['a', 'b'])
    expect(forgotten).toEqual(['a', 'b'])
  })

  it('a throwing sink cannot break the connection-close path', () => {
    configureRuntimeTelemetry({
      observe: () => undefined,
      forget: () => {
        throw new Error('boom')
      },
      flush: async () => undefined,
      dispose: () => undefined
    })
    expect(() => forgetRuntimeSessions(['a'])).not.toThrow()
  })
})
