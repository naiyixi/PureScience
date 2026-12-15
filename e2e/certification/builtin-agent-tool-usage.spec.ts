import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the tool dims of usage accounting on the built-in runtime (N36).
//
// The ledger said the tool-usage table had only been rendered in a jsdom container, never in the packaged
// window. Writing this reading also surfaced the reason it would not have been worth much: every built-in
// tool call published `providerToolName: 'purebio'` — the runtime's family label — and the table groups
// by that field first. So `write` and `read` collapsed into one `purebio` row whatever actually ran.
// The runner now names the tool itself, and this spec reads the consequence end to end:
//   1. the model asks for `write`, then `read`, against the app's own workspace;
//   2. the persisted session graph carries one activity per tool with that tool's own name;
//   3. Settings → Token usage shows one row per tool, with the calls each tool really made.
//
// The provider is a loopback stub because no vendor emits a fixed tool sequence on demand; everything
// between the request and the rendered row is the app's own code.

const WRITE_ID = 'call-write-1'
const READ_ID = 'call-read-1'
const FINAL_TEXT = 'Wrote the note and read it back.'
const FILE_NAME = 'notes.txt'
const FILE_TEXT = 'alpha\n'

type ProbeServer = {
  server: Server
  port: number
  requests: () => Array<{ body: string }>
}

type ProbeBody = {
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
}

const startToolProvider = async (): Promise<ProbeServer> => {
  const requests: Array<{ body: string }> = []

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ body })
      let parsed: ProbeBody
      try {
        parsed = JSON.parse(body) as ProbeBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      const messages = parsed.messages ?? []
      const tools = parsed.tools ?? []
      const last = messages[messages.length - 1]

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      const answer = (text: string): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }
      const callTool = (id: string, name: string, args: Record<string, unknown>): void => {
        frame({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args) }
                  }
                ]
              }
            }
          ]
        })
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }

      // Title/summary requests carry no tool list; answer them with plain text.
      if (tools.length === 0) {
        answer('ok')
        return
      }
      if (last?.role === 'tool') {
        if (last.tool_call_id === WRITE_ID) {
          callTool(READ_ID, 'read', { path: FILE_NAME })
          return
        }
        answer(FINAL_TEXT)
        return
      }
      callTool(WRITE_ID, 'write', { path: FILE_NAME, content: FILE_TEXT })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The tool usage probe did not bind.')
  return { server, port: address.port, requests: () => requests }
}

test.setTimeout(240_000)

test('a built-in turn’s tools each get their own row in the usage panel', async ({ app }) => {
  const probe = await startToolProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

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
              setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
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
        // This spec reads the accounting, not the approval tier: run on `full` so the write is not a
        // card (`builtin-agent-permission.spec.ts` owns that path on the default `ask`).
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Built-in tool usage probe')
    await page.bringToFront()

    await page.locator('[data-perf="composer-input"]').fill('Write a note then read it back.')
    await page.locator('[data-perf="composer-send"]').first().click()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await expect(bodies.first()).toContainText(FINAL_TEXT, { timeout: 90_000 })

    // 1. The persisted session graph names the tool that ran — there must be one activity per tool and
    //    neither may read `purebio` (the old family label the table collapsed them into).
    const activities = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: {
          sessions: {
            loadAll: () => Promise<{
              sessions: Array<{
                conversationGraph?: {
                  activities?: Array<{
                    kind?: string
                    title?: string
                    providerToolName?: string
                    status?: string
                  }>
                }
              }>
            }>
          }
        }
      }
      const read = async (): Promise<
        Array<{ kind?: string; title?: string; providerToolName?: string; status?: string }>
      > => {
        const result = await bridge.api.sessions.loadAll()
        return result.sessions.flatMap((session) =>
          (session.conversationGraph?.activities ?? []).filter(
            (activity) => activity.kind === 'tool'
          )
        )
      }
      const deadline = Date.now() + 20_000
      let rows = await read()
      while (rows.length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        rows = await read()
      }
      return rows
    })
    console.log(`[builtin-tool-usage] persisted activities=${JSON.stringify(activities)}`)
    const names = activities.map((activity) => activity.providerToolName).filter(Boolean)
    expect(names).toContain('write')
    expect(names).toContain('read')
    expect(names).not.toContain('purebio')

    // 2. Settings → Token usage lists one row per tool with the calls each really made.
    await page.getByRole('button', { name: 'Settings' }).first().click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Token usage' })
      .click()
    const rows = settings.locator('[data-slot="tool-usage-row"]')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })
    const rendered = await rows.allInnerTexts()
    console.log(
      `[builtin-tool-usage] panel rows=${JSON.stringify(rendered.map((text) => text.replace(/\s+/g, ' ').trim()))}`
    )
    expect(rendered.join('\n')).toContain('write')
    expect(rendered.join('\n')).toContain('read')
    expect(rendered.join('\n')).not.toContain('purebio')
    const writeRow = rows.filter({ hasText: 'write' }).first()
    const readRow = rows.filter({ hasText: 'read' }).first()
    // Calls and sessions for each tool: one call, one session, no failure across the success path.
    expect((await writeRow.innerText()).replace(/\s+/g, ' ')).toMatch(/write\s+1\s+—/)
    expect((await writeRow.innerText()).replace(/\s+/g, ' ')).toMatch(/\s1\s/)
    expect((await readRow.innerText()).replace(/\s+/g, ' ')).toMatch(/read\s+1\s+—/)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
