#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// A minimal OTLP/HTTP (JSON) span receiver — the "self-hosted collector" used for the tracing
// reading, and a way for anyone to watch what the app exports without installing a collector.
//
// It implements only what the app sends: POST /v1/traces with a JSON resourceSpans body. Spans are
// appended to a JSONL file (one line per span, with the resource attributes flattened) and a one-line
// summary is printed per request.
//
//   node scripts/otlp-span-collector.mjs [port] [outfile]
//
// Then point the app at it:
//   PURESCIENCE_OTLP_TRACES_URL=http://127.0.0.1:4318 npm run dev
//
// Real collectors (otelcol, Jaeger, Tempo, an OTLP gateway) accept the same payload; this script
// exists so the acceptance reading does not depend on pulling a container image.
import { appendFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 4318)
const outfile = process.argv[3] ?? 'otlp-spans.jsonl'

const flattenAttributes = (attributes) => {
  const out = {}
  for (const { key, value } of attributes ?? []) {
    if (!value || typeof value !== 'object') continue
    if ('stringValue' in value) out[key] = value.stringValue
    else if ('intValue' in value) out[key] = Number(value.intValue)
    else if ('doubleValue' in value) out[key] = value.doubleValue
    else if ('boolValue' in value) out[key] = value.boolValue
  }
  return out
}

writeFileSync(outfile, '')

const server = createServer((request, response) => {
  if (request.method !== 'POST' || !request.url?.startsWith('/v1/traces')) {
    response.writeHead(404).end()
    return
  }
  const chunks = []
  request.on('data', (chunk) => chunks.push(chunk))
  request.on('end', () => {
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const spans = []
      for (const resourceSpans of payload.resourceSpans ?? []) {
        const resource = flattenAttributes(resourceSpans.resource?.attributes)
        for (const scopeSpans of resourceSpans.scopeSpans ?? []) {
          for (const span of scopeSpans.spans ?? []) {
            spans.push({
              traceId: span.traceId,
              spanId: span.spanId,
              parentSpanId: span.parentSpanId,
              name: span.name,
              kind: span.kind,
              startTimeUnixNano: span.startTimeUnixNano,
              endTimeUnixNano: span.endTimeUnixNano,
              attributes: flattenAttributes(span.attributes),
              status: span.status?.code,
              service: resource['service.name']
            })
          }
        }
      }
      for (const span of spans) appendFileSync(outfile, `${JSON.stringify(span)}\n`)
      const kinds = spans.reduce((counts, span) => {
        const bucket = span.name.startsWith('tool.')
          ? 'tool'
          : span.name.startsWith('gen_ai.chat')
            ? 'model'
            : 'turn'
        counts[bucket] = (counts[bucket] ?? 0) + 1
        return counts
      }, {})
      console.log(
        `received ${spans.length} span(s) ${JSON.stringify(kinds)} → ${outfile} (${spans.map((span) => span.name).join(', ')})`
      )
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    } catch (error) {
      console.error(`bad payload: ${error instanceof Error ? error.message : String(error)}`)
      response.writeHead(400).end()
    }
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`OTLP/HTTP span collector on http://127.0.0.1:${port}/v1/traces → ${outfile}`)
})
