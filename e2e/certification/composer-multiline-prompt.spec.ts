/*
 * A multi-line prompt reaches the agent whole.
 *
 * Measured 2026-12-28 in a real window (PB-7 T6 run): a three-line prompt was delivered as its first
 * line only. The composer is a contenteditable whose doc is read by `domToDoc`; when the browser holds
 * the following lines in <div>/<p> blocks or behind <br> (Playwright's fill, a browser-managed
 * multiline insert, Shift+Enter), those element children carry no mention attribute and were skipped.
 * The unit now maps block elements and <br> to newlines; this spec measures the end result — what the
 * provider request body actually contained, read from the stub server rather than from an internal store.
 *
 * Stub provider, no vendor key: answers each turn with a fixed sentence after recording the body.
 * Run `npm run build:e2e` first; Playwright loads out/main/index.js.
 */

import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

type ProbeBody = {
  stream?: boolean
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown }>
}

type ProbeServer = {
  server: Server
  port: number
  requests: () => ProbeBody[]
}

const contentText = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && 'text' in part
          ? String((part as { text: unknown }).text)
          : ''
      )
      .join('')
  }
  return ''
}

const lastUserText = (body: ProbeBody): string => {
  const messages = body.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') return contentText(messages[index]?.content)
  }
  return ''
}

const startStubProvider = async (): Promise<ProbeServer> => {
  const requests: ProbeBody[] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      let parsed: ProbeBody
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ProbeBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      requests.push(parsed)
      const tools = parsed.tools ?? []
      // A title or summary request carries no tool list; answer it so it cannot be mistaken for a turn.
      const text = tools.length === 0 ? 'ok' : 'MULTI-LINE-OK'
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`
      )
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The stub provider did not bind.')
  return { server, port: address.port, requests: () => requests }
}

const turnRequests = (requests: ProbeBody[]): ProbeBody[] =>
  requests.filter((body) => (body.tools?.length ?? 0) > 0)

const PASTED = 'line-1 第一行\nline-2 第二行\nline-3 第三行'

test.setTimeout(300_000)

test('a three-line prompt and a Shift+Enter prompt both reach the provider whole', async ({
  app
}) => {
  const probe = await startStubProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (request: unknown) => Promise<unknown>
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
    await createProject(page, 'Composer multiline prompt')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const send = async (index: number): Promise<void> => {
      await page.locator('[data-perf="composer-send"]').first().click()
      await expect(bodies.nth(index)).toContainText('MULTI-LINE-OK', { timeout: 120_000 })
      await page.waitForTimeout(800)
    }

    // --- turn 1: three lines inserted the way a fill / browser-managed multiline insert does --------
    await page.locator('[data-perf="composer-input"]').fill(PASTED)
    await send(0)

    const firstTurns = turnRequests(probe.requests())
    expect(firstTurns.length).toBe(1)
    const firstUser = lastUserText(firstTurns[0]!)
    console.log(`[multiline] turn 1 user message: ${JSON.stringify(firstUser)}`)
    expect(firstUser).toContain('line-1 第一行')
    expect(firstUser).toContain('line-2 第二行')
    expect(firstUser).toContain('line-3 第三行')
    expect(firstUser.indexOf('line-1')).toBeLessThan(firstUser.indexOf('line-2'))
    expect(firstUser.indexOf('line-2')).toBeLessThan(firstUser.indexOf('line-3'))

    // The user's own bubble shows the last line too, not just the first.
    await expect(page.getByRole('log')).toContainText('line-3 第三行')

    // --- turn 2: typed by hand with Shift+Enter (the browser's own newline path) ---------------------
    const input = page.locator('[data-perf="composer-input"]')
    await input.click()
    await input.fill('typed-1')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('typed-2')
    await send(1)

    const turns = turnRequests(probe.requests())
    expect(turns.length).toBe(2)
    const secondUser = lastUserText(turns[1]!)
    console.log(`[multiline] turn 2 user message: ${JSON.stringify(secondUser)}`)
    expect(secondUser).toContain('typed-1')
    expect(secondUser).toContain('typed-2')
    expect(secondUser.indexOf('typed-1')).toBeLessThan(secondUser.indexOf('typed-2'))
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
