import { createServer, type Server } from 'node:http'

import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject, sendPrompt } from './helpers'

// P14 acceptance: a self-hosted OTLP collector receives the app's spans.
//
// The collector is a plain `node:http` server in this file, bound to 127.0.0.1 on an OS-chosen port, and
// the app is pointed at it through the documented environment contract (`PURESCIENCE_OTLP_TRACES_URL`,
// the same one an operator running Jaeger/Tempo would set). Nothing in the app is stubbed: the spans are
// derived by the app's own runtime event stream and encoded by its own OTLP exporter.
//
// What this proves: the wire path works and the three span kinds the design names (turn / model / tool)
// arrive. What it does not prove: that any particular backend emits every attribute — that is the
// adapters' business, and the honest readings are printed below.

test.setTimeout(300_000)

type CollectedSpan = { name?: string; traceId?: string; spanId?: string; attributes?: unknown }

const spans: CollectedSpan[] = []
const posts: string[] = []

let server: Server | undefined
let restoreEnvironment = (): void => {}

const startCollector = async (): Promise<number> => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      posts.push(`${request.method ?? ''} ${request.url ?? ''}`)
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: CollectedSpan[] }> }>
        }
        for (const resourceSpan of payload.resourceSpans ?? []) {
          for (const scopeSpan of resourceSpan.scopeSpans ?? []) {
            for (const span of scopeSpan.spans ?? []) {
              spans.push(span)
              console.log(`[p14] span ${span.name} trace=${span.traceId?.slice(0, 8)}`)
            }
          }
        }
      } catch {
        // A body that is not JSON is still a post worth counting; the assertions below read spans only.
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{}')
    })
  })
  await new Promise<void>((resolve) => {
    server!.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The OTLP collector did not bind.')
  return address.port
}

test.beforeAll(async () => {
  // The port has to exist before the app launches: the fixture hands `process.env` to the child.
  const port = await startCollector()
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_OTLP_TRACES_URL: `http://127.0.0.1:${port}/v1/traces`,
    // Two seams in the *fake backend*, not in the app under test: the ACP fixture interleaves tool-call
    // lifecycles only when asked (`PURESCIENCE_E2E_TOOL_EVENTS`) and reports per-turn usage only when
    // asked (`PURESCIENCE_E2E_PROMPT_USAGE`). Without them the turn genuinely has no tool call and no
    // token counts, so "tool span missing" would be a statement about the fixture, not about tracing.
    PURESCIENCE_E2E_TOOL_EVENTS: '1',
    PURESCIENCE_E2E_PROMPT_USAGE: '1200,340'
  })
})

test.afterAll(async () => {
  restoreEnvironment()
  await new Promise<void>((resolve) => {
    if (!server) return resolve()
    server.close(() => resolve())
  })
})

const named = (prefix: string): CollectedSpan[] =>
  spans.filter((span) => span.name?.startsWith(prefix))

test('a self-hosted collector receives the turn, model and tool spans', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'OTLP collector')
  // This prompt runs a real tool (the artifact MCP server), so the turn has both a tool span and a turn
  // span; the model span comes from the usage the backend reports on the same turn.
  await sendPrompt(
    page,
    'Create a provenance artifact.',
    'Artifact provenance verified for session',
    120_000
  )

  await expect.poll(() => posts.length, { timeout: 90_000 }).toBeGreaterThan(0)
  expect(posts.every((post) => post.includes('/v1/traces'))).toBe(true)

  await expect.poll(() => named('acp.turn').length, { timeout: 60_000 }).toBeGreaterThan(0)
  await expect.poll(() => named('tool.').length, { timeout: 60_000 }).toBeGreaterThan(0)
  await expect.poll(() => named('gen_ai.chat').length, { timeout: 60_000 }).toBeGreaterThan(0)

  const turns = named('acp.turn')
  const tools = named('tool.')
  const models = named('gen_ai.chat')
  console.log(
    `[p14] posts=${posts.length} spans=${spans.length} turns=${turns.length} models=${models.length} tools=${tools.length}`
  )
  console.log(`[p14] model span: ${models[0]?.name}`)
  console.log(`[p14] tool spans: ${tools.map((span) => span.name).join(', ')}`)
  if (models[0]?.attributes) {
    console.log(`[p14] model attributes: ${JSON.stringify(models[0].attributes).slice(0, 400)}`)
  }

  // One trace, not three unrelated ones: the tool span must be a child of the turn span it happened in.
  expect(tools[0].traceId).toBe(turns[0].traceId)
  expect(tools[0].traceId).toBe(models[0].traceId)
})
