import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the second half of N8: the conversation's permission profile on the
// built-in runtime.
//
// Measured on 2026-12-10: `createScopedWorkspaceGate` only fenced paths, so `ask` and `full-access` were
// the same thing on this path — a built-in turn wrote files and ran commands without ever asking. The
// profile picker existed in the composer and changed nothing here. This spec drives the real window on
// the app's own default profile (`ask`) and reads back the three things a person can see:
//
//   1. the approval card is on screen, carrying the call it is about (the file name);
//   2. Deny refuses — the file is absent from the session's workspace and the model is told why;
//   3. Approve runs the same call — the file's bytes are on disk and the model is told what happened.
//      A `read` afterwards must NOT ask: the tier is narrow, not unpoliced.
//
// The provider is a stub because no vendor will script a tool call on demand; everything between the
// click and the file is the app's own code.

const FILE_NAME = 'agent-note.csv'
const CSV = 'sample,value\nalpha,1\nbeta,2\n'

const PROMPT_WRITE_DENIED = 'Write the CSV, please.'
const PROMPT_WRITE_ALLOWED = 'Write the CSV again, please.'
const PROMPT_READ = 'Read the CSV back.'

type ProbeBody = {
  messages?: Array<{
    role?: string
    content?: unknown
    tool_call_id?: string
    tool_calls?: Array<{ id?: string; function?: { name?: string } }>
  }>
  tools?: Array<{ function?: { name?: string } }>
}

type ProbeServer = {
  server: Server
  port: number
  requests: () => Array<{ body: string }>
}

const startToolProvider = async (): Promise<ProbeServer> => {
  const posted: Array<{ body: string }> = []
  let freshPrompts = 0

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    let body = ''
    request.on('data', (chunk) => {
      body += String(chunk)
    })
    request.on('end', () => {
      posted.push({ body })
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

      // Title and summary requests carry no tool list; answer them so this probe is never mistaken for a turn.
      if (tools.length === 0) {
        answer('ok')
        return
      }
      // The turn's second request carries the tool result: answer instead of asking for another tool.
      if (last?.role === 'tool') {
        answer(`turn ${freshPrompts} done`)
        return
      }

      freshPrompts += 1
      const prompt = messages
        .slice()
        .reverse()
        .find((message) => message.role === 'user')
      const text = typeof prompt?.content === 'string' ? prompt.content : ''
      if (text.includes('Read the CSV')) {
        callTool(`call-read-${freshPrompts}`, 'read', { path: FILE_NAME })
        return
      }
      callTool(`call-write-${freshPrompts}`, 'write', { path: FILE_NAME, content: CSV })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The permission probe did not bind.')
  return { server, port: address.port, requests: () => posted }
}

const probeTurns = (posted: Array<{ body: string }>): ProbeBody[] =>
  posted
    .map((entry) => {
      try {
        return JSON.parse(entry.body) as ProbeBody
      } catch {
        return undefined
      }
    })
    .filter((body): body is ProbeBody => (body?.tools?.length ?? 0) > 0)

// Look the result up by call id: a title request or a retry would otherwise shift a positional index.
const toolResultText = (turns: ProbeBody[], callId: string): string => {
  for (const turn of turns) {
    const last = turn.messages?.[turn.messages.length - 1]
    if (last?.role === 'tool' && last.tool_call_id === callId) {
      return typeof last.content === 'string' ? last.content : ''
    }
  }
  return ''
}

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

test.setTimeout(300_000)

test("a built-in turn on the 'ask' profile stops at the card, and both answers are read back", async ({
  app
}) => {
  const probe = await startToolProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // Both settings go through the app's own channel — nothing is written to settings.json by hand.
    // `ask` is already the default; naming it here is what makes the reading about the profile the spec
    // means, rather than about whatever a previous run left behind.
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
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'ask' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Built-in permission profile')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const allow = page.locator('[data-testid="allow-primary"]')
    const deny = page.locator('[data-testid="deny-button"]')
    const ask = async (prompt: string): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
    }
    const sessionCwd = async (): Promise<string> =>
      page.evaluate(async () => {
        const bridge = globalThis as unknown as {
          api: { acp: { getState: () => Promise<{ cwd: string }> } }
        }
        const state = await bridge.api.acp.getState()
        return state.cwd
      })

    // --- turn 1: the profile is `ask`, so the write must stop at a card — and Deny must refuse ---------
    await ask(PROMPT_WRITE_DENIED)
    await expect(allow).toBeVisible({ timeout: 90_000 })
    const card = page.locator('.shadow-dialog').filter({ has: allow })
    const cardText = ((await card.innerText()) ?? '').replace(/\s+/g, ' ')
    console.log(`[permission] card on screen: ${cardText.slice(0, 240)}`)
    // The card must name the call it is about — a generic "allow?" is not a question a reader can answer.
    expect(cardText).toContain(FILE_NAME)
    await expect(deny).toBeVisible()

    await deny.click()
    await expect(bodies.nth(0)).toContainText('turn 1 done', { timeout: 120_000 })

    const cwdAfterDeny = await sessionCwd()
    const afterDeny = probeTurns(probe.requests())
    const declinedText = toolResultText(afterDeny, 'call-write-1')
    console.log(`[permission] denied result to the model: ${declinedText.slice(0, 240)}`)
    // What the model receives is the refusal itself, with a named reason — not an empty string, which a
    // model reads as "it worked".
    expect(declinedText).toContain('write')
    expect(declinedText).toMatch(/declin|denied/i)
    expect(declinedText).toContain('nothing was run')
    console.log(
      `[permission] file after deny: exists=${String(await exists(join(cwdAfterDeny, FILE_NAME)))}`
    )
    expect(await exists(join(cwdAfterDeny, FILE_NAME))).toBe(false)

    // --- turn 2: the same call, approved — the bytes must land on disk --------------------------------
    await ask(PROMPT_WRITE_ALLOWED)
    // The second turn asks again: `ask` is per call, not "always allow" (that is the `full` profile).
    await expect(allow).toBeVisible({ timeout: 90_000 })
    await allow.click()
    await expect(bodies.nth(1)).toContainText('turn 2 done', { timeout: 120_000 })
    await page.waitForTimeout(1_000)
    await expect
      .poll(async () => exists(join(cwdAfterDeny, FILE_NAME)), { timeout: 60_000 })
      .toBe(true)
    const onDisk = await readFile(join(cwdAfterDeny, FILE_NAME), 'utf8')
    console.log(
      `[permission] approved write: bytes=${Buffer.byteLength(onDisk)} equals="${String(onDisk === CSV)}"`
    )
    expect(onDisk).toBe(CSV)

    const afterAllow = probeTurns(probe.requests())
    const wroteText = toolResultText(afterAllow, 'call-write-2')
    console.log(`[permission] approved result to the model: ${wroteText.slice(0, 240)}`)
    expect(wroteText).toContain(`wrote ${Buffer.byteLength(CSV)} bytes`)
    expect(wroteText).toContain(FILE_NAME)

    // --- turn 3: a read never asks — the tier is narrow, not unpoliced --------------------------------
    await ask(PROMPT_READ)
    // No card: the read cleared before it reached the broker. Read this before waiting on the body, so a
    // tier that asked here fails on the missing assertion rather than on a timeout.
    await page.waitForTimeout(3_000)
    expect(await allow.count()).toBe(0)
    await expect(bodies.nth(2)).toContainText('turn 3 done', { timeout: 120_000 })
    const readText = toolResultText(probeTurns(probe.requests()), 'call-read-3')
    console.log(`[permission] read result to the model: ${readText.slice(0, 240)}`)
    expect(readText).toContain('alpha,1')
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
