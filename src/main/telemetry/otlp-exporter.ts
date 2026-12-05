// OTLP/HTTP (JSON) export — the only place in the app that speaks the wire protocol.
//
// Why this shape: a self-hosted collector is the acceptance surface for tracing, and the OTLP/HTTP
// JSON mapping is a plain POST, so the desktop app does not need an OpenTelemetry SDK dependency
// (the dependency would also pull a second, competing context propagation model into the main
// process). The exporter is deliberately dull: buffer finished spans, POST one resourceSpans body,
// drop on failure. Tracing must never be able to fail a turn — every error path here is a no-op with
// a counter, and the timer is unref'd so an idle exporter cannot keep the process alive.

export type TelemetrySpanKind = 'internal' | 'client'

export type TelemetryAttributeValue = string | number | boolean

export type TelemetrySpan = {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: TelemetrySpanKind
  startTimeMs: number
  endTimeMs: number
  // Undefined values are dropped while encoding: a missing attribute is honest, a placeholder is not.
  attributes: Record<string, TelemetryAttributeValue | undefined>
  status: 'ok' | 'error'
  // Short, app-authored text (a tool status / stop reason). Never prompt or tool payload text.
  statusMessage?: string
}

export type OtlpResource = {
  serviceName: string
  attributes?: Record<string, TelemetryAttributeValue>
}

const SPAN_KIND_CODES: Record<TelemetrySpanKind, number> = { internal: 1, client: 3 }

const attributeValue = (value: TelemetryAttributeValue): Record<string, unknown> => {
  if (typeof value === 'boolean') return { boolValue: value }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  return { stringValue: value }
}

const encodeAttributes = (
  attributes: Record<string, TelemetryAttributeValue | undefined>
): Array<{ key: string; value: Record<string, unknown> }> =>
  Object.entries(attributes)
    .filter((entry): entry is [string, TelemetryAttributeValue] => entry[1] !== undefined)
    .map(([key, value]) => ({ key, value: attributeValue(value) }))

const unixNano = (milliseconds: number): string => `${Math.round(milliseconds)}000000`

// Exported so the JSON mapping is pinned by a test instead of discovered when a collector rejects it.
export const toOtlpPayload = (
  spans: readonly TelemetrySpan[],
  resource: OtlpResource
): Record<string, unknown> => ({
  resourceSpans: [
    {
      resource: {
        attributes: encodeAttributes({
          'service.name': resource.serviceName,
          ...(resource.attributes ?? {})
        })
      },
      scopeSpans: [
        {
          scope: { name: 'purescience.telemetry', attributes: [] },
          spans: spans.map((span) => ({
            traceId: span.traceId,
            spanId: span.spanId,
            ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
            name: span.name,
            kind: SPAN_KIND_CODES[span.kind],
            startTimeUnixNano: unixNano(span.startTimeMs),
            endTimeUnixNano: unixNano(span.endTimeMs),
            attributes: encodeAttributes(span.attributes),
            status: span.status === 'error' ? { code: 2 } : { code: 1 },
            ...(span.statusMessage ? { statusMessage: { stringValue: span.statusMessage } } : {})
          }))
        }
      ]
    }
  ]
})

export type OtlpExporterDeps = {
  fetchImpl?: typeof fetch
  setIntervalImpl?: (handler: () => void, ms: number) => unknown
  clearIntervalImpl?: (handle: unknown) => void
  onDrop?: (reason: 'http-status' | 'network', detail: string) => void
}

export type OtlpExporterOptions = {
  tracesUrl: string
  resource: OtlpResource
  // Small enough that a turn's spans reach the collector while the turn is still on screen.
  maxBatch?: number
  flushIntervalMs?: number
  requestTimeoutMs?: number
  deps?: OtlpExporterDeps
}

export type OtlpExporter = {
  record: (span: TelemetrySpan) => void
  flush: () => Promise<void>
  dispose: () => void
  pending: () => number
}

const DEFAULT_MAX_BATCH = 128
const DEFAULT_FLUSH_INTERVAL_MS = 500
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000

export const createOtlpExporter = (options: OtlpExporterOptions): OtlpExporter => {
  const fetchImpl = options.deps?.fetchImpl ?? fetch
  const setIntervalImpl =
    options.deps?.setIntervalImpl ?? ((handler: () => void, ms: number) => setInterval(handler, ms))
  const clearIntervalImpl =
    options.deps?.clearIntervalImpl ??
    ((handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>))
  const maxBatch = options.maxBatch ?? DEFAULT_MAX_BATCH
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS

  let queue: TelemetrySpan[] = []
  let inFlight: Promise<void> | undefined
  let disposed = false
  // One line per exporter, not per span: a collector that is down would otherwise fill the log.
  let failureReported = false

  const send = async (batch: TelemetrySpan[]): Promise<void> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
    try {
      const response = await fetchImpl(options.tracesUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(toOtlpPayload(batch, options.resource)),
        signal: controller.signal
      })
      if (!response.ok) {
        if (!failureReported) {
          failureReported = true
          options.deps?.onDrop?.('http-status', `${response.status}`)
        }
      }
    } catch (error) {
      if (!failureReported) {
        failureReported = true
        options.deps?.onDrop?.('network', error instanceof Error ? error.name : 'unknown')
      }
    } finally {
      clearTimeout(timer)
    }
  }

  const flush = async (): Promise<void> => {
    if (inFlight) await inFlight
    const batch = queue
    queue = []
    if (batch.length === 0) return
    inFlight = send(batch).finally(() => {
      inFlight = undefined
    })
    await inFlight
  }

  const timerHandle = setIntervalImpl(() => {
    void flush()
  }, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS)
  // A telemetry timer must never be the reason the app's event loop stays awake.
  if (typeof (timerHandle as { unref?: () => void }).unref === 'function') {
    ;(timerHandle as { unref: () => void }).unref()
  }

  return {
    record: (span) => {
      if (disposed) return
      queue.push(span)
      if (queue.length >= maxBatch) void flush()
    },
    flush,
    dispose: () => {
      disposed = true
      clearIntervalImpl(timerHandle)
      void flush()
    },
    pending: () => queue.length
  }
}
