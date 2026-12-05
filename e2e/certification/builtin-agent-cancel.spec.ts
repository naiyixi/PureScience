import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the built-in runtime's stop control.
//
// Measured on 2026-12-02: the stop control on a session running on PureBio-agent was a no-op — the reply
// kept streaming, because `cancelPrompt` only knew how to ask an ACP connection to stop and a built-in
// turn has none. This spec drives the real window: a provider the spec itself serves over HTTP streams
// slowly, the reader presses the same control a user presses, and three things are read back afterwards
// — the HTTP stream is aborted, the running control disappears, and no further text lands in the body.
//
// The provider is a stub because no real vendor will stream on demand; everything between the click and
// the socket is the app's own code.

const PROMPT = 'Stream a long answer slowly.'

type ProbeServer = {
  server: Server
  port: number
  state: () => { requests: number; aborted: number; chunksWritten: number }
}

const startStreamingProvider = async (): Promise<ProbeServer> => {
  let requests = 0
  let aborted = 0
  let chunksWritten = 0

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    requests += 1
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    })
    const write = (text: string): void => {
      chunksWritten += 1
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
    }
    write('Starting the long answer. ')
    const timer = setInterval(() => write('still writing. '), 200)
    request.on('close', () => {
      clearInterval(timer)
      // A reader stopping the run must reach the socket. `writableEnded` separates a client abort from
      // the server finishing its own response.
      if (!response.writableEnded) aborted += 1
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The probe server did not bind.')
  return { server, port: address.port, state: () => ({ requests, aborted, chunksWritten }) }
}

test.setTimeout(240_000)

test('the stop control ends a built-in turn and aborts the provider stream', async ({ app }) => {
  const probe = await startStreamingProvider()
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
    await createProject(page, 'Built-in stop probe')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    // The turn is really on the built-in runtime when the probe itself received the request and the first
    // chunk is on screen.
    await expect.poll(() => probe.state().requests, { timeout: 60_000 }).toBeGreaterThan(0)
    await expect(bodies.first()).toContainText('Starting the long answer.', { timeout: 60_000 })
    const before = await bodies.first().innerText()

    const stop = page.locator('[data-testid="composer-running-control-slot"] button')
    await expect(stop).toBeVisible({ timeout: 30_000 })
    await stop.click()

    await expect.poll(() => probe.state().aborted, { timeout: 60_000 }).toBeGreaterThan(0)
    await expect(stop).toHaveCount(0, { timeout: 60_000 })

    const settled = await bodies.first().innerText()
    await page.waitForTimeout(1_500)
    const later = await bodies.first().innerText()

    const reading = probe.state()
    console.log(
      `[builtin-stop] requests=${reading.requests} aborted=${reading.aborted} ` +
        `chunks=${reading.chunksWritten} before=${before.length} settled=${settled.length} later=${later.length}`
    )

    // 1. the socket really closed: the provider was not merely ignored;
    // 2. the turn settled: the running control is gone instead of staying up;
    // 3. streaming stopped: no chunk arrived after the stop.
    expect(reading.aborted).toBeGreaterThan(0)
    expect(later).toBe(settled)
    expect(later.startsWith(before)).toBe(true)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
