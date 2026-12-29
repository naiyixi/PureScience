/*
 * A long conversation gets compacted before it is sent — and the receipt describes what was actually sent.
 *
 * What this protects: the built-in runtime compacts a transcript only when it holds 80 messages. A session
 * that reads a handful of large files blows a provider's context long before that (the vendor answers 400,
 * and the app calls it a prompt failure), and the eliding half of the policy never ran on a real
 * transcript at all: tool messages carried the call id, the compactor read it as the tool's name, and no
 * result ever matched a tool that can be called again. The adapter then rebuilt the request from the
 * *un-compacted* messages, so even when eliding computed, the bytes went out anyway.
 *
 * The reading is the request body the provider received: after twelve 23,000-character reads the next prompt
 * must arrive under the 240,000-character budget, carrying `[elided read output: …]` where the oldest results
 * were, and the newest result verbatim. The provider is a stub because no vendor reports "here is exactly
 * what you sent me"; it answers from the body it got.
 */

import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Three quarters of a megabyte? No — twelve reads of 23,000 characters: ~276,000 characters, past the
// 240,000-character policy budget, so the oldest results have to be elided (and two of them, or the
// transcript would still sit above the budget).
const FILE_CHARS = 23_000
const FILES = 12
const SENTINEL = (index: number): string => `SENTINEL-FILE-${index}-` + 'z'.repeat(24)
// The tail marker is what makes 'the bytes are gone' checkable now that an elide marker keeps a 200-character
// preview: the preview carries the file's opening (SENTINEL), never its end.
// Bracketed so file 1's marker cannot be found inside file 11's (`[END-OF-FILE-1]` is not a substring of
// `[END-OF-FILE-11]`, while `END-OF-FILE-1` is).
const endSentinel = (index: number): string => `[END-OF-FILE-${index}]`
const fileBody = (index: number): string =>
  `${SENTINEL(index)}\n${'A'.repeat(FILE_CHARS)}\n${endSentinel(index)}\n`
const FIRST_PROMPT = 'Start by listing the workspace.'
const QUESTION = 'Which files have you read so far?'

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

// One `list`, then one `read` per file; after that the model is answered without a tool call so the last
// prompt measures the transcript, not another round trip.
const startCompactionProvider = async (): Promise<ProbeServer> => {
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
      requests.push(parsed)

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

      // A title or summary request carries no tool list; answer it so this probe cannot be mistaken for
      // a turn.
      if (tools.length === 0) {
        answer('ok')
        return
      }

      // The turn's second request carries the tool result: answer it, do not ask for another tool.
      if (last?.role === 'tool') {
        const result = contentText(last.content)
        answer(result.startsWith('[tool]') ? `tool failed: ${result.slice(0, 120)}` : 'read done')
        return
      }

      freshPrompts += 1
      if (freshPrompts === 1) {
        callTool('call-list-1', 'list', { path: '.' })
        return
      }
      const fileIndex = freshPrompts - 1
      if (fileIndex <= FILES) {
        callTool(`call-read-${fileIndex}`, 'read', { path: `big-${fileIndex}.txt` })
        return
      }
      answer(`I read ${FILES} files.`)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The compaction probe did not bind.')
  return { server, port: address.port, requests: () => requests }
}

const turnRequests = (requests: ProbeBody[]): ProbeBody[] =>
  requests.filter((body) => (body.tools?.length ?? 0) > 0)

const bodyText = (body: ProbeBody): string =>
  (body.messages ?? []).map((message) => contentText(message.content)).join('\n')

test.setTimeout(900_000)

test('a transcript that outgrows the budget is compacted before it is sent', async ({ app }) => {
  const probe = await startCompactionProvider()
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
    await createProject(page, 'Built-in compaction')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const send = async (prompt: string, expected: string, index: number): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
      await expect(bodies.nth(index)).toContainText(expected, { timeout: 150_000 })
      await page.waitForTimeout(500)
    }

    // --- turn 1: a listing, so the session has a workspace this test can write into -------------------
    await send(FIRST_PROMPT, 'read done', 0)

    const sessionCwd = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { acp: { getState: () => Promise<{ cwd: string }> } }
      }
      const state = await bridge.api.acp.getState()
      return state.cwd
    })
    for (let index = 1; index <= FILES; index += 1) {
      await writeFile(join(sessionCwd, `big-${index}.txt`), fileBody(index), 'utf8')
    }
    console.log(`[compaction] cwd=${sessionCwd} files=${FILES} chars=${FILE_CHARS}`)

    // --- turns 2..7: six reads, ~66,000 characters of tool output in the conversation ----------------
    for (let index = 1; index <= FILES; index += 1) {
      await send(`Read big-${index}.txt and tell me when you are done.`, 'read done', index)
    }

    const beforeQuestion = turnRequests(probe.requests())
    // Two requests per read (the call, then its result). By the third read the first file's bytes are in
    // the history verbatim — the state that would be sent as-is if nothing compacted.
    expect(beforeQuestion.length).toBeGreaterThanOrEqual(5)
    expect(bodyText(beforeQuestion[4]!)).toContain(SENTINEL(1))
    console.log(`[compaction] third read body characters: ${bodyText(beforeQuestion[4]!).length}`)

    // --- turn 8: the budget is crossed, so this request must arrive compacted -------------------------
    await send(QUESTION, `I read ${FILES} files.`, FILES + 1)

    const turns = turnRequests(probe.requests())
    const question = turns[turns.length - 1]!
    const text = bodyText(question)
    console.log(`[compaction] question body characters: ${text.length}`)
    console.log(
      `[compaction] elided markers: ${(text.match(/\[elided read output/g) ?? []).length}`
    )

    // The budget is what the policy enforces (240,000 characters); the request must be under it.
    expect(text.length).toBeLessThan(240_000)
    // The oldest results were replaced by a marker that says the tool can be called again.
    expect(text).toContain('[elided read output')
    expect(text).toContain('call read again to see it')
    // ...and the bytes really are gone from the request, not just from the receipt. The marker keeps a
    // 200-character preview (PB-10), so the opening sentinel may appear once inside that preview; the end of
    // the file must not appear at all.
    expect(text.match(new RegExp(SENTINEL(1), 'g')) ?? []).toHaveLength(1)
    expect(text.match(new RegExp(SENTINEL(2), 'g')) ?? []).toHaveLength(1)
    expect(text).not.toContain(endSentinel(1))
    expect(text).not.toContain(endSentinel(2))
    expect(text).toContain(endSentinel(FILES))
    // The most recent result is still verbatim: recency is where the model's working state lives.
    expect(text).toContain(SENTINEL(FILES))
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
