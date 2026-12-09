import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the built-in runtime's token accounting (N9, #32).
//
// The gap this closes was measured, not guessed: the provider adapter parsed a `usage` frame, but it never
// asked the vendor to send one (`stream_options.include_usage`); the turn runner had no `usage` branch; and
// the stop event carried no totals. So every built-in message read "usage unavailable" even when the vendor
// had reported numbers — the chain was broken in three places at once.
//
// This spec serves an OpenAI-compatible stream from the spec itself, answers with a real usage frame, and
// reads back three things: the request the app sent (did it ask?), the numbers the reader sees (are they the
// vendor's?), and the message's usage affordance (does the UI say "available" rather than "unavailable").
//
// The provider is a stub because no real vendor will report a fixed count on demand; everything between the
// request and the rendered number is the app's own code.

const PROMPT = 'Answer briefly so the usage line has a count to report.'
const REPORTED_INPUT = 1234
const REPORTED_OUTPUT = 56

type ProbeServer = {
  server: Server
  port: number
  requests: () => Array<{ body: string }>
}

const startUsageProvider = async (): Promise<ProbeServer> => {
  const requests: Array<{ body: string }> = []

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    // The body is what answers "did the app ask the vendor for a usage chunk"; it is not rewritten here.
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requests.push({ body: Buffer.concat(chunks).toString('utf8') })
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      frame({ choices: [{ delta: { content: 'Measured answer.' } }] })
      frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
      // OpenAI's shape: the totals arrive on their own frame with an empty `choices` array.
      frame({
        choices: [],
        usage: {
          prompt_tokens: REPORTED_INPUT,
          completion_tokens: REPORTED_OUTPUT,
          total_tokens: REPORTED_INPUT + REPORTED_OUTPUT
        }
      })
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The probe server did not bind.')
  return { server, port: address.port, requests: () => requests }
}

test.setTimeout(240_000)

test('a built-in turn asks for the vendor’s token counts and shows the reported numbers', async ({
  app
}) => {
  const probe = await startUsageProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // Point the active provider at the probe and switch new sessions onto the built-in runtime. Both go
    // through the app's own settings channel — nothing is written to settings.json by hand.
    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (request: unknown) => Promise<{
                providers: Array<{ id: string; name: string }>
              }>
              setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
              setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
            }
          }
        }
        const settings = await bridge.api.settings.getSettings()
        const existing = (settings.providers ?? []).find((item) => item.name === providerName)
        if (!existing) throw new Error('The E2E provider is not in the settings view.')
        await bridge.api.settings.upsertProvider({
          id: existing.id,
          type: 'custom',
          name: providerName,
          apiEndpoints: ['openai'],
          baseUrl,
          model: 'probe-model',
          key: 'probe-key'
        })
        await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'probe-model' })
        await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Built-in usage probe')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    await expect(bodies.first()).toContainText('Measured answer.', { timeout: 90_000 })

    // 1. The app asked the vendor for the counts. Without this field an OpenAI-compatible stream ends at
    //    `[DONE]` and reports nothing, whatever the vendor would have been willing to send.
    const posted = probe.requests()
    expect(posted.length).toBeGreaterThan(0)
    const sentBody = JSON.parse(posted[0]!.body) as {
      stream?: boolean
      stream_options?: { include_usage?: boolean }
    }
    expect(sentBody.stream).toBe(true)
    expect(sentBody.stream_options).toEqual({ include_usage: true })

    // 2. The reader's usage affordance says "available" — the unavailable label is a different string, so
    //    this is the same distinction the panel makes between a measured turn and an unmeasured one.
    const usage = page.locator('[data-slot="turn-token-usage"] button').last()
    await expect(usage).toBeVisible({ timeout: 30_000 })
    const label = await usage.getAttribute('aria-label')
    expect(label).toBe('Token usage for this response')

    // 3. The numbers are the vendor's, not a placeholder. Opened the way a reader opens it.
    await usage.click()
    const popover = page.locator('[data-slot="turn-token-usage-popover"]')
    await expect(popover).toBeVisible()
    const reading = await popover.innerText()
    console.log(
      `[builtin-usage] request stream_options=${JSON.stringify(sentBody.stream_options)} aria="${label}" ` +
        `popover="${reading.replace(/\n+/g, ' | ')}"`
    )
    // Label and value sit in separate cells, so the pair is matched across the whitespace between them.
    expect(reading).toMatch(/Input\s+1,234/)
    expect(reading).toMatch(/Output\s+56/)
    await expect(popover.locator('[data-slot="turn-token-usage-total"]')).toContainText('1,290')
    // One model step produced this answer, and the panel says so instead of leaving the count blank.
    await expect(popover.locator('[data-slot="turn-token-usage-turn-count"]')).toContainText('1')

    // 4. The model that answered travels with the numbers into the transcript (not just into this popover),
    //    so a later reader can say which model spent them — even after the app restarts or the settings
    //    move to another model.
    const attribution = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: {
          sessions: {
            loadAll: () => Promise<{
              sessions: Array<{
                messages: Array<{
                  role: string
                  turnUsage?: { model?: string; provider?: string }
                }>
              }>
            }>
          }
        }
      }
      const read = async (): Promise<Array<{ model?: string; provider?: string }>> => {
        const result = await bridge.api.sessions.loadAll()
        return result.sessions.flatMap((session) =>
          session.messages
            .filter((message) => message.role === 'agent' && message.turnUsage)
            .map((message) => ({
              model: message.turnUsage?.model,
              provider: message.turnUsage?.provider
            }))
        )
      }
      // The transcript is flushed on its own save tick, so poll rather than sampling once: a single early
      // read would fail for a reason that has nothing to do with the attribution being written.
      const deadline = Date.now() + 20_000
      let rows = await read()
      while (!rows.some((row) => row.model) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        rows = await read()
      }
      return rows
    })
    console.log(`[builtin-usage] persisted attribution=${JSON.stringify(attribution)}`)
    expect(attribution).toContainEqual({ model: 'probe-model', provider: 'builtin' })

    // 5. The usage panel groups by that label — the surface N9 left without a reader.
    await page.getByRole('button', { name: 'Settings' }).first().click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Token usage' })
      .click()
    const modelRow = settings.locator(
      '[data-slot="token-usage-model-table"] tr[data-model="probe-model"]'
    )
    await expect(modelRow).toBeVisible({ timeout: 30_000 })
    await expect(modelRow).toContainText('1,234')
    console.log(
      `[builtin-usage] panel row="${(await modelRow.innerText()).replace(/\n+/g, ' | ')}"`
    )
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
