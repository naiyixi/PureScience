import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the built-in runtime's tool round (N5/N6, #28/#29).
//
// What earlier readings did not show: a built-in turn had only been observed answering with text. The tool
// loop — the model proposes a call, the app's own tool executes it against a real directory, the result goes
// back to the model as a `tool` message, and a failed call names why — had unit coverage but no reading from
// a packaged-style window. This spec produces that reading.
//
// The provider is a stub because no real vendor will emit a fixed tool call on demand; everything between
// the request and the rendered row is the app's own code. Two calls:
//
//   1. `write agent-note.csv` succeeds. The bytes are then read from the session's own workspace directory
//      in the test process and compared with what the tool claimed to write — the "real data" half.
//   2. `read missing-note.csv` fails. The reason the model receives, and the row the reader opens, must name
//      the path and the errno — not just a category.
//
// The workspace is the app's own per-session folder (`…/workspaces/<sessionId>`); this spec reads it from
// the runtime's own state and never writes into the user's home.

const CSV = 'condition,value\ncontrol,1\ntreated,2\n'
const FILE_NAME = 'agent-note.csv'
const FINAL_WROTE = 'The write tool put the CSV in the workspace.'
const FINAL_FAILURE = 'The read failed, and the tool said why.'
const PROMPT_WRITE = 'Write the table into this workspace.'
const PROMPT_READ = 'Read missing-note.csv for me.'

type ProbeServer = {
  server: Server
  port: number
  requests: () => Array<{ body: string }>
}

type ProbeBody = {
  stream?: boolean
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
}

const startToolProvider = async (): Promise<ProbeServer> => {
  const requests: Array<{ body: string }> = []
  let freshPrompts = 0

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

      // Only an agent turn carries a tool list. A title or summary request is answered with plain text so
      // this probe cannot be mistaken for a turn — the app may issue such requests on the same provider.
      if (tools.length === 0) {
        answer('ok')
        return
      }

      // A tool result is the turn's second request: answer it instead of asking for another tool.
      if (last?.role === 'tool') {
        const failed = typeof last.content === 'string' && last.content.startsWith('[tool]')
        answer(failed ? FINAL_FAILURE : FINAL_WROTE)
        return
      }

      freshPrompts += 1
      if (freshPrompts === 1) {
        callTool('call-write-1', 'write', { path: FILE_NAME, content: CSV })
        return
      }
      callTool('call-read-1', 'read', { path: 'missing-note.csv' })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The tool probe did not bind.')
  return { server, port: address.port, requests: () => requests }
}

const toolTurns = (posted: Array<{ body: string }>): ProbeBody[] =>
  posted
    .map((entry) => {
      try {
        return JSON.parse(entry.body) as ProbeBody
      } catch {
        return undefined
      }
    })
    .filter((body): body is ProbeBody => (body?.tools?.length ?? 0) > 0)

const revealToolRows = async (page: import('playwright').Page): Promise<void> => {
  if ((await page.locator('[data-testid="tool-chip"]').count()) > 0) return
  const header = page.locator('[data-testid="tool-group-header"]').first()
  if ((await header.count()) === 0) return
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
}

// The detail panel belongs to one row. Reading the last visible panel keeps the assertion on the tool that
// just ran, without depending on how many earlier rows the transcript keeps.
const readLastToolDetails = async (page: import('playwright').Page): Promise<string> => {
  const panels = page.locator('[data-testid="tool-details"]')
  const count = await panels.count()
  if (count === 0) return ''
  return ((await panels.nth(count - 1).textContent()) ?? '').replace(/\s+/g, ' ').trim()
}

const openLastToolRow = async (
  page: import('playwright').Page
): Promise<{ row: string; details: string }> => {
  await revealToolRows(page)
  const chips = page.locator('[data-testid="tool-chip"]')
  await expect(chips.first()).toBeVisible({ timeout: 30_000 })
  const last = chips.nth((await chips.count()) - 1)
  if ((await last.getAttribute('aria-expanded')) === 'false') await last.click()
  const row = ((await last.innerText()) ?? '').replace(/\s+/g, ' ').trim()
  return { row, details: await readLastToolDetails(page) }
}

test.setTimeout(240_000)

test('a built-in turn writes a real file through its own tool, and a failed call says why', async ({
  app
}) => {
  const probe = await startToolProvider()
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
    await createProject(page, 'Built-in tool turn')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const send = async (prompt: string, expected: string, index: number): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
      await expect(bodies.nth(index)).toContainText(expected, { timeout: 120_000 })
      // Activities arrive per event, not per turn; let the transcript settle before reading it.
      await page.waitForTimeout(1_500)
    }

    // --- turn 1: the app asks the model with its tool set, the tool writes, the result goes back ---------
    await send(PROMPT_WRITE, FINAL_WROTE, 0)

    const turns = toolTurns(probe.requests())
    expect(turns.length).toBeGreaterThanOrEqual(2)

    const first = turns[0]!
    expect(first.stream).toBe(true)
    const toolNames = (first.tools ?? []).map((tool) => tool.function?.name)
    expect(toolNames).toEqual(
      expect.arrayContaining(['read', 'write', 'edit', 'list', 'search', 'shell'])
    )

    const second = turns[1]!
    const toolMessage = second.messages?.[second.messages.length - 1]
    expect(toolMessage?.role).toBe('tool')
    expect(toolMessage?.tool_call_id).toBe('call-write-1')
    const toolText = typeof toolMessage?.content === 'string' ? toolMessage.content : ''
    console.log(`[builtin-tool] write result to the model: ${toolText}`)
    expect(toolText).toBe(`wrote ${Buffer.byteLength(CSV)} bytes to ${FILE_NAME}`)

    // The file is real: read it from the session's own workspace, in this process, and compare the bytes.
    const sessionCwd = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { acp: { getState: () => Promise<{ cwd: string }> } }
      }
      const state = await bridge.api.acp.getState()
      return state.cwd
    })
    const onDisk = await readFile(join(sessionCwd, FILE_NAME), 'utf8')
    console.log(
      `[builtin-tool] cwd=${sessionCwd} bytes=${Buffer.byteLength(onDisk)} equals="${String(onDisk === CSV)}"`
    )
    expect(onDisk).toBe(CSV)
    expect(Buffer.byteLength(onDisk)).toBe(Buffer.byteLength(CSV))

    const wrote = await openLastToolRow(page)
    console.log(`[builtin-tool] first row: ${wrote.row}`)
    console.log(`[builtin-tool] first row detail: ${wrote.details.slice(0, 160)}`)
    expect(wrote.details).toContain(FILE_NAME)
    expect(wrote.details).toMatch(/wrote/i)
    // A successful call must not wear the failure badge — otherwise the word would say nothing.
    expect(wrote.row).not.toContain('Failed')

    // --- turn 2: a failing tool call names the path and the reason --------------------------------------
    await send(PROMPT_READ, FINAL_FAILURE, 1)

    const turnsAfter = toolTurns(probe.requests())
    expect(turnsAfter.length).toBeGreaterThanOrEqual(4)
    const afterRead = turnsAfter[3]!
    const failure = afterRead.messages?.[afterRead.messages.length - 1]
    expect(failure?.role).toBe('tool')
    const failureText = typeof failure?.content === 'string' ? failure.content : ''
    console.log(`[builtin-tool] failure to the model: ${failureText.slice(0, 200)}`)
    expect(failureText).toMatch(/^\[tool\]/)
    expect(failureText).toContain('missing-note.csv')
    expect(failureText).toMatch(/ENOENT|no such file/i)

    const failed = await openLastToolRow(page)
    console.log(`[builtin-tool] failed row: ${failed.row}`)
    console.log(`[builtin-tool] failed row detail: ${failed.details.slice(0, 200)}`)
    // The row names the tool that failed (the subtitle), its panel carries the same named reason the model
    // received, and the row itself carries the word "failed" — for a built-in activity the label is the
    // provider (`purebio`), so before this assertion existed the status was conveyed by the icon alone and a
    // reader who did not open the row could not tell a failed call from a successful one.
    expect(failed.row).toContain('read')
    expect(failed.row).toContain('Failed')
    expect(failed.details).toContain('missing-note.csv')
    expect(failed.details).toMatch(/ENOENT|no such file/i)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
