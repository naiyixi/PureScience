/*
 * Issue #32's acceptance line has two halves that the earlier readings did not cover together:
 * "a long session (>= 30 turns) triggers a compaction and still continues" and "the usage numbers are
 * visible in the existing UI and match the reported counts".
 *
 * The compaction reading so far fired on the character budget after eight turns, and the usage reading
 * covered a single turn. This spec drives 31 real prompts through the built-in runtime in the real window:
 * one warm-up turn (so the session has a workspace), then 30 turns that each read a 9,000-character file.
 * In the late twenties the transcript crosses the 240,000-character budget, older read outputs are elided
 * (the elision markers must appear in the request the provider received, and the oldest sentinel must be
 * gone), and the remaining turns keep answering — the session does not stop at the compaction.
 *
 * Every answer from the stub provider carries a usage frame with fixed counts, so the numbers the reader
 * sees can be checked against the stub's own arithmetic: 61 model steps (1 + 30 x 2), each reporting
 * STEP_INPUT / STEP_OUTPUT. The last turn's popover shows that turn's numbers; the Settings Token usage
 * table's row for the model shows the sum across the session; and the persisted transcript's turnUsage
 * totals agree with both.
 *
 * The provider is a stub because no vendor will report fixed counts on demand; everything between the
 * request the app sends and the numbers the UI shows is the app's own code.
 */

import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { createProject, openRecentSession } from './helpers'

const TURNS = 30
// 30 reads of 9,000 characters = ~270,000 characters, past the 240,000-character policy budget, so
// the early read outputs have to be elided mid-session while the remaining turns keep answering.
const FILE_CHARS = 9_000
const STEP_INPUT = 137
const STEP_OUTPUT = 19
const SENTINEL = (index: number): string => `SENTINEL-FILE-${index}-`
// The tail marker makes 'the bytes are gone' checkable now that an elide marker keeps a 200-character
// preview (PB-10): the preview carries the file's opening, never its end. Bracketed so file 1's marker is
// not a substring of file 11's.
const endSentinel = (index: number): string => `[END-OF-FILE-${index}]`
const fileBody = (index: number): string =>
  `${SENTINEL(index)}${'Q'.repeat(FILE_CHARS)}\n${endSentinel(index)}\n`

type ProbeBody = {
  stream?: boolean
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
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

const startLongSessionProvider = async (): Promise<ProbeServer> => {
  const requests: ProbeBody[] = []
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
      // The app also drives its automatic reviewer through the active provider (its tools include
      // submit_findings). Those requests are answered without tools and without usage, and stay out of
      // the recorded list: they are neither this conversation nor part of its token sums.
      const isReviewer = body.includes('submit_findings')

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      const usageFrame = (): void => {
        frame({
          choices: [],
          usage: {
            prompt_tokens: STEP_INPUT,
            completion_tokens: STEP_OUTPUT,
            total_tokens: STEP_INPUT + STEP_OUTPUT
          }
        })
      }
      const answer = (text: string, withUsage = true): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        if (withUsage) usageFrame()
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
        usageFrame()
        response.write('data: [DONE]\n\n')
        response.end()
      }

      if (isReviewer) {
        answer('no findings to submit.', false)
        return
      }
      requests.push(parsed)

      // A title or summary request carries no tool list; answer it so this probe cannot be mistaken for
      // a turn, and report no usage for it (the app does not attribute usage to those requests).
      if (tools.length === 0) {
        answer('ok', false)
        return
      }

      // The turn's second step carries the tool result: answer it, do not ask for another tool.
      if (last?.role === 'tool') {
        answer(`turn ${freshPrompts - 1} complete.`)
        return
      }

      freshPrompts += 1
      if (freshPrompts === 1) {
        answer('warm up ok.')
        return
      }
      const fileIndex = freshPrompts - 1
      callTool(`call-read-${fileIndex}`, 'read', { path: `file-${fileIndex}.txt` })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('The long-session probe did not bind.')
  return { server, port: address.port, requests: () => requests }
}

const stepRequests = (requests: ProbeBody[]): ProbeBody[] =>
  requests.filter((body) => (body.tools?.length ?? 0) > 0)

const bodyText = (body: ProbeBody): string =>
  (body.messages ?? []).map((message) => contentText(message.content)).join('\n')

test.setTimeout(900_000)

test('a thirty-turn built-in session compacts and keeps answering, and its usage adds up', async ({
  app
}) => {
  const probe = await startLongSessionProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (
                request: unknown
              ) => Promise<{ providers: Array<{ id: string; name: string }> }>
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
    await createProject(page, 'Built-in long session')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const composer = page.locator('[data-perf="composer-input"]')
    const sendButton = page.locator('[data-perf="composer-send"]').first()
    const send = async (prompt: string, expected: string): Promise<void> => {
      await composer.fill(prompt)
      await expect(sendButton).toBeEnabled({ timeout: 90_000 })
      await sendButton.click()
      await expect(bodies.filter({ hasText: expected })).toHaveCount(1, { timeout: 150_000 })
    }

    // --- turn 0: a warm-up answer with no tool call, so the session has a workspace to write into ---
    await send('Say hello before we start.', 'warm up ok.')

    const sessionCwd = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { acp: { getState: () => Promise<{ cwd: string }> } }
      }
      const state = await bridge.api.acp.getState()
      return state.cwd
    })
    for (let index = 1; index <= TURNS; index += 1) {
      await writeFile(join(sessionCwd, `file-${index}.txt`), fileBody(index), 'utf8')
    }
    console.log(`[long-session] cwd=${sessionCwd} turns=${TURNS} fileChars=${FILE_CHARS}`)

    // --- turns 1..30: each reads its own 2,000-character file, so the transcript crosses the budget ---
    for (let index = 1; index <= TURNS; index += 1) {
      await send(
        `Read file-${index}.txt and reply with the turn number.`,
        `turn ${index} complete.`
      )
    }

    const steps = stepRequests(probe.requests())
    const texts = steps.map(bodyText)
    // 1 warm-up step + 2 model steps per read turn (the call, then its result).
    expect(steps.length).toBe(1 + TURNS * 2)

    // --- compaction really happened on the way, and the bytes it claimed to remove are gone ---
    const firstElided = texts.findIndex((text) => text.includes('[elided read output'))
    expect(firstElided).toBeGreaterThan(0)
    // The session kept answering after the compaction: there are requests after it, and the last answer
    // reached the page (the last turn's assertion above already proved the reply landed).
    expect(steps.length - 1 - firstElided).toBeGreaterThanOrEqual(2)

    const lastText = texts[texts.length - 1]!
    console.log(
      `[long-session] steps=${steps.length} firstElidedStep=${firstElided} ` +
        `lastBodyChars=${lastText.length} elidedMarkers=${(lastText.match(/\[elided read output/g) ?? []).length}`
    )
    expect(lastText.length).toBeLessThan(240_000)
    expect(lastText).toContain('[elided read output')
    expect(lastText).toContain('call read again to see it')
    // The elided files' bytes are gone: their openings survive only inside the marker's preview, and their
    // ends not at all. The newest file is still verbatim.
    // A 30-turn session folds as well as elides, so the elided file's opening may be gone entirely; what
    // must hold is that it never appears verbatim more than the marker's one preview can carry.
    expect((lastText.match(new RegExp(SENTINEL(1), 'g')) ?? []).length).toBeLessThanOrEqual(1)
    expect((lastText.match(new RegExp(SENTINEL(2), 'g')) ?? []).length).toBeLessThanOrEqual(1)
    expect(lastText).not.toContain(endSentinel(1))
    expect(lastText).not.toContain(endSentinel(2))
    expect(lastText).toContain(endSentinel(TURNS))
    // What the compaction receipt said was elided: every step response carried a usage frame.
    console.log(
      `[long-session] lastRequest stream_options=${JSON.stringify(probe.requests().at(-1)?.stream)}`
    )

    // --- the compaction is also said out loud on the page, not only in the request body ---
    const compactionNotice = page.getByTestId('context-compacted-notice')
    await expect(compactionNotice).toBeVisible({ timeout: 30_000 })
    const noticeText = (await compactionNotice.innerText()).replace(/\s+/g, ' ').trim()
    console.log(`[long-session] compactionNotice="${noticeText}"`)
    expect(noticeText).toContain('Context compacted')
    expect(noticeText).toMatch(/Last compacted at/)

    // --- usage: the last turn's popover shows that turn's two steps -----------------------------------
    const usageButton = page.locator('[data-slot="turn-token-usage"] button').last()
    await expect(usageButton).toBeVisible({ timeout: 30_000 })
    await usageButton.click()
    const popover = page.locator('[data-slot="turn-token-usage-popover"]')
    await expect(popover).toBeVisible()
    const reading = await popover.innerText()
    console.log(`[long-session] lastTurnPopover="${reading.replace(/\n+/g, ' | ')}"`)
    const turnInput = STEP_INPUT * 2
    const turnOutput = STEP_OUTPUT * 2
    expect(reading).toMatch(new RegExp(`Input\\s+${turnInput.toLocaleString('en-US')}`))
    expect(reading).toMatch(new RegExp(`Output\\s+${turnOutput.toLocaleString('en-US')}`))
    await expect(popover.locator('[data-slot="turn-token-usage-turn-count"]')).toContainText('2')
    await page.keyboard.press('Escape')

    // --- usage: persisted turnUsage totals agree with the provider's own arithmetic ---------------
    const persisted = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: {
          sessions: {
            loadAll: () => Promise<{
              sessions: Array<{
                title: string
                compaction?: { count?: number; lastAt?: number }
                messages: Array<{
                  role: string
                  turnUsage?: { inputTokens?: number; outputTokens?: number; model?: string }
                }>
              }>
            }>
          }
        }
      }
      const read = async (): Promise<{
        count: number
        inputTokens: number
        outputTokens: number
        models: string[]
        title: string
        compactionCount: number
        compactionLastAt: number
      }> => {
        const result = await bridge.api.sessions.loadAll()
        const session = result.sessions[0]
        const rows = result.sessions.flatMap((session) =>
          session.messages.filter((message) => message.role === 'agent' && message.turnUsage)
        )
        return {
          count: rows.length,
          inputTokens: rows.reduce((sum, row) => sum + (row.turnUsage?.inputTokens ?? 0), 0),
          outputTokens: rows.reduce((sum, row) => sum + (row.turnUsage?.outputTokens ?? 0), 0),
          models: [...new Set(rows.map((row) => row.turnUsage?.model ?? ''))],
          title: session?.title ?? '',
          compactionCount: session?.compaction?.count ?? 0,
          compactionLastAt: session?.compaction?.lastAt ?? 0
        }
      }
      const deadline = Date.now() + 20_000
      let snapshot = await read()
      while ((snapshot.count < 31 || snapshot.compactionCount < 1) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        snapshot = await read()
      }
      return snapshot
    })
    console.log(`[long-session] persisted=${JSON.stringify(persisted)}`)
    expect(persisted.count).toBe(1 + TURNS)
    expect(persisted.models).toEqual(['probe-model'])
    expect(persisted.inputTokens).toBe(steps.length * STEP_INPUT)
    expect(persisted.outputTokens).toBe(steps.length * STEP_OUTPUT)
    // The compaction note is on the document, not only in the renderer: it has a count and a moment.
    expect(persisted.compactionCount).toBeGreaterThanOrEqual(1)
    expect(persisted.compactionLastAt).toBeGreaterThan(0)
    expect(noticeText).toContain(`Context compacted ${persisted.compactionCount}×`)

    // --- usage: the Settings Token usage table's row for the model is the sum -----------------------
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
    const rowText = await modelRow.innerText()
    const expectedInput = steps.length * STEP_INPUT
    const expectedOutput = steps.length * STEP_OUTPUT
    const expectedTotal = expectedInput + expectedOutput
    console.log(`[long-session] settingsRow="${rowText.replace(/\n+/g, ' | ')}"`)
    expect(rowText.split('\t')).toEqual([
      'probe-model',
      String(1 + TURNS),
      expectedInput.toLocaleString('en-US'),
      '0',
      expectedOutput.toLocaleString('en-US'),
      expectedTotal.toLocaleString('en-US')
    ])

    // --- the notice survives a restart, because it is read back off the session document ----------
    page = await app.restart()
    await openRecentSession(page, persisted.title)
    const reopenedNotice = page.getByTestId('context-compacted-notice')
    await expect(reopenedNotice).toBeVisible({ timeout: 60_000 })
    const reopenedText = (await reopenedNotice.innerText()).replace(/\s+/g, ' ').trim()
    console.log(`[long-session] reopenedNotice="${reopenedText}"`)
    expect(reopenedText).toBe(noticeText)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
