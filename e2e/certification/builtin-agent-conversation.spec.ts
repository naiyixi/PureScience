/*
 * A second prompt sees the first one — the conversation is not the agent's.
 *
 * What this protects: the built-in runtime is assembled per turn (`createPureBioAgent` runs once and is
 * dropped when the answer is rendered). Until this unit nothing passed `history` into `AgentRuntime.run`,
 * so the second prompt arrived with a message list that started at the second question. The model could not
 * have answered "what did I just tell you" even if it wanted to; the window looked like a model with no
 * memory, and the cause was a missing production caller.
 *
 * The provider here is a stub because no vendor will answer a probe honestly: it answers the second prompt
 * *from the request body it received*. If the first exchange is in that body it replies with the codeword;
 * if it is not, it says so in plain words. That makes the rendered sentence the reading — not an assertion
 * about an internal store.
 *
 * Two prompts, one session, no tool calls: everything between the composer and the request body is the
 * app's own code. Run `npm run build:e2e` first; Playwright loads out/main/index.js.
 */

import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

const CODEWORD = 'ORCHID-42'
const FIRST_PROMPT = 'Remember this codeword for later: ORCHID-42.'
const SECOND_PROMPT = 'What was the codeword I gave you?'
// The two answers are different sentences on purpose: which one the window shows tells the reader whether
// the request carried the first exchange, without opening the request log.
const FIRST_ANSWER = `Noted — the codeword is ${CODEWORD}.`
const ANSWER_WITH_HISTORY = `Earlier you told me the codeword is ${CODEWORD}.`
const ANSWER_WITHOUT_HISTORY = 'I have no record of any codeword in this conversation.'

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

const startConversationProvider = async (): Promise<ProbeServer> => {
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
      const answer = (text: string): void => {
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
      }

      // A title or summary request carries no tool list; answer it so this probe cannot be mistaken for a turn.
      if (tools.length === 0) {
        answer('ok')
        return
      }

      // Everything before the last user message is the history the app chose to send. This is the whole
      // question the spec asks: did the first question and its answer survive the turn boundary?
      const lastUser = (() => {
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          if (messages[index]?.role === 'user') return index
        }
        return -1
      })()
      const history = lastUser === -1 ? [] : messages.slice(0, lastUser)
      const sawFirstQuestion = history.some(
        (message) => message.role === 'user' && contentText(message.content).includes(FIRST_PROMPT)
      )
      const sawFirstAnswer = history.some(
        (message) => message.role === 'assistant' && contentText(message.content).includes(CODEWORD)
      )

      if (sawFirstQuestion && sawFirstAnswer) {
        answer(ANSWER_WITH_HISTORY)
        return
      }
      if (lastUser >= 0 && contentText(messages[lastUser]?.content).includes(FIRST_PROMPT)) {
        answer(FIRST_ANSWER)
        return
      }
      answer(ANSWER_WITHOUT_HISTORY)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('The conversation probe did not bind.')
  return { server, port: address.port, requests: () => requests }
}

const turnRequests = (requests: ProbeBody[]): ProbeBody[] =>
  requests.filter((body) => (body.tools?.length ?? 0) > 0)

const roles = (body: ProbeBody): string[] =>
  (body.messages ?? []).map(
    (message) => `${message.role}:${contentText(message.content).slice(0, 40)}`
  )

test.setTimeout(300_000)

test('a second prompt carries the first exchange — and the window says so in words', async ({
  app
}) => {
  const probe = await startConversationProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // Same wiring as the tool-turn spec: the probe is the active provider, new sessions use the built-in
    // runtime. Both go through the app's own settings channel.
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
    await createProject(page, 'Built-in conversation')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const send = async (prompt: string, expected: string, index: number): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
      await expect(bodies.nth(index)).toContainText(expected, { timeout: 150_000 })
      await page.waitForTimeout(1_000)
    }

    // --- turn 1: the codeword goes in, an answer comes back ------------------------------------------
    await send(FIRST_PROMPT, CODEWORD, 0)
    const afterFirst = turnRequests(probe.requests())
    expect(afterFirst.length).toBe(1)
    console.log(`[conversation] turn 1 roles: ${roles(afterFirst[0]!).join(' | ')}`)
    expect(
      (afterFirst[0]!.messages ?? []).filter((message) => message.role === 'system')
    ).toHaveLength(1)

    // --- turn 2: a new agent, a new request; the reading is in its body ------------------------------
    await send(SECOND_PROMPT, ANSWER_WITH_HISTORY, 1)

    const turns = turnRequests(probe.requests())
    expect(turns.length).toBe(2)
    const second = turns[1]!
    console.log(`[conversation] turn 2 roles: ${roles(second).join(' | ')}`)

    const messages = second.messages ?? []
    // The first exchange is in the request the second turn made. This is the defect the unit closes: before
    // it, this list started at the second question.
    const userTexts = messages
      .filter((message) => message.role === 'user')
      .map((message) => contentText(message.content))
    expect(userTexts).toContain(FIRST_PROMPT)
    expect(userTexts).toContain(SECOND_PROMPT)
    const assistantTexts = messages
      .filter((message) => message.role === 'assistant')
      .map((message) => contentText(message.content))
    expect(assistantTexts.join('\n')).toContain(CODEWORD)

    // The system prompt is the run's identity, not conversation: one per request, and the stored history
    // must not have accumulated one copy per prompt.
    expect(messages.filter((message) => message.role === 'system')).toHaveLength(1)

    // The rendered sentence is the same fact from the user's side — the stub only says this when the first
    // exchange was in the body it received.
    await expect(bodies.nth(1)).toContainText(CODEWORD)
    const secondTurnText = ((await bodies.nth(1).textContent()) ?? '').replace(/\s+/g, ' ').trim()
    console.log(`[conversation] second answer on screen: ${secondTurnText}`)
    expect(secondTurnText).toContain(ANSWER_WITH_HISTORY)
    expect(secondTurnText).not.toContain(ANSWER_WITHOUT_HISTORY)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
