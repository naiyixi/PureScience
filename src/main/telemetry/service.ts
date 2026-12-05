// Process-wide telemetry sink: configuration from the environment, one exporter, one span tracker.
//
// Configuration is environment-only for now on purpose. The settings surface for tracing would land
// in `src/main/settings/**`, so a toggle there would be a second, competing configuration path while
// that area is being rewritten; the env contract below is the same one a self-hosted collector
// operator uses, and it is documented in docs/telemetry.md. When tracing becomes a product setting,
// this module stays the seam: `configureRuntimeTelemetry` is already the injection point.
//
// Fail-open is a hard rule: the tracer runs inside the event publication path, so any throw here
// would break a turn. Every public function swallows and counts instead of propagating.

import { createOtlpExporter, type OtlpExporter, type TelemetrySpan } from './otlp-exporter'
import { createRuntimeSpanTracker, type RuntimeSpanTracker } from './runtime-spans'

export const OTLP_URL_ENV = 'PURESCIENCE_OTLP_TRACES_URL'
export const OTLP_STANDARD_TRACES_ENV = 'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'
export const OTLP_STANDARD_BASE_ENV = 'OTEL_EXPORTER_OTLP_ENDPOINT'

type Env = Record<string, string | undefined>

const trimmed = (value: string | undefined): string | undefined => {
  const candidate = value?.trim()
  return candidate ? candidate : undefined
}

// Returns the full traces endpoint, or undefined when tracing is not configured.
// Only http(s) is accepted: a file:// or unix:// "endpoint" would silently export nothing.
export const resolveOtlpTracesUrl = (env: Env): string | undefined => {
  const explicit = trimmed(env[OTLP_URL_ENV])
  if (explicit) return normalise(explicit)
  const standard = trimmed(env[OTLP_STANDARD_TRACES_ENV])
  if (standard) return normalise(standard)
  const base = trimmed(env[OTLP_STANDARD_BASE_ENV])
  if (base) return normalise(base)
  return undefined
}

const normalise = (raw: string): string | undefined => {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  const path = parsed.pathname.replace(/\/+$/, '')
  // A base endpoint ("http://collector:4318") grows the spec's signal path; an endpoint that already
  // names /v1/traces is used verbatim.
  parsed.pathname = path.endsWith('/v1/traces') ? path : `${path}/v1/traces`
  return parsed.toString()
}

export type RuntimeTelemetry = {
  observe: (event: Parameters<RuntimeSpanTracker['observe']>[0]) => void
  forget: (sessionId: string) => void
  flush: () => Promise<void>
  dispose: () => void
}

export type RuntimeTelemetryDeps = {
  fetchImpl?: typeof fetch
  now?: () => number
  nextId?: (bytes: number) => string
  onDrop?: (reason: 'http-status' | 'network', detail: string) => void
}

export const createRuntimeTelemetry = (
  tracesUrl: string,
  deps: RuntimeTelemetryDeps = {}
): RuntimeTelemetry => {
  const exporter: OtlpExporter = createOtlpExporter({
    tracesUrl,
    resource: { serviceName: 'purescience-desktop' },
    deps: {
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.onDrop ? { onDrop: deps.onDrop } : {})
    }
  })
  const emit = (span: TelemetrySpan): void => {
    try {
      exporter.record(span)
    } catch {
      // Recording is the last point where a tracing bug can still take the app down.
    }
  }
  const tracker = createRuntimeSpanTracker({
    emit,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.nextId ? { nextId: deps.nextId } : {})
  })
  return {
    observe: (event) => {
      try {
        tracker.observe(event)
      } catch {
        // See above: never propagate out of the publication path.
      }
    },
    forget: (sessionId) => {
      try {
        tracker.forget(sessionId)
      } catch {
        // A stale turn lost from the trace is better than a close path that throws.
      }
    },
    flush: () => exporter.flush(),
    dispose: () => exporter.dispose()
  }
}

// undefined = "not resolved yet", null = "resolved and disabled". The distinction lets a test install
// a fake sink before the first event without the environment ever being consulted.
let current: RuntimeTelemetry | null | undefined

export const resolveRuntimeTelemetry = (env: Env = process.env): RuntimeTelemetry | null => {
  if (current === undefined) {
    const url = resolveOtlpTracesUrl(env)
    current = url
      ? createRuntimeTelemetry(url, {
          onDrop: (reason, detail) => {
            // Deliberately quiet: a down collector is an operator problem, not an app error. One line
            // per process is enough to make it diagnosable without filling the user's log.
            console.warn(`[telemetry] span export dropped (${reason}: ${detail})`)
          }
        })
      : null
  }
  return current
}

export const configureRuntimeTelemetry = (telemetry: RuntimeTelemetry | null): void => {
  current = telemetry
}

export const resetRuntimeTelemetryForTests = (): void => {
  current?.dispose()
  current = undefined
}

// Called from the single runtime-event publication point. Safe to call when tracing is off.
export const observeRuntimeEvent = (event: Parameters<RuntimeSpanTracker['observe']>[0]): void => {
  try {
    resolveRuntimeTelemetry()?.observe(event)
  } catch {
    // The tracer sits inside event publication: a tracing failure must degrade to no tracing.
  }
}

// Called when a connection closes and its sessions are being disposed: a turn that was open can no
// longer report a terminal event, so export it now. Without this the tracker would keep the turn
// until the process exits — and a reconnected session reusing the id would close that stale span
// against the next prompt's wall clock.
export const forgetRuntimeSessions = (sessionIds: readonly string[]): void => {
  try {
    const telemetry = resolveRuntimeTelemetry()
    if (!telemetry) return
    for (const sessionId of sessionIds) telemetry.forget(sessionId)
  } catch {
    // Close paths run during teardown: they must not fail because of tracing.
  }
}
