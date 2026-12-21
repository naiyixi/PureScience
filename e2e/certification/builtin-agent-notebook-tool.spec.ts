import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// The throwaway E2E storage root provisions a default Python that carries no RDKit; the chemistry
// reading (like chemistry-tools.spec.ts) points the resolver at the developer machine's managed
// environment when it exists. Without one the tool must say RDKit is unavailable rather than invent
// numbers, and that reported cause is what the assertion reads.
const CHEM_PYTHON = join(
  homedir(),
  '.purescience',
  'runtime',
  'envs',
  'default-python',
  'bin',
  'python3'
)
const HAS_CHEM_PYTHON = existsSync(CHEM_PYTHON)
let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  if (HAS_CHEM_PYTHON) {
    restoreEnvironment = scopeEnvironmentToThisSpec({ PURESCIENCE_CHEM_PYTHON: CHEM_PYTHON })
  }
})

test.afterAll(() => {
  restoreEnvironment()
})

// Real-window acceptance for the built-in (PureBio-agent) runtime's notebook tool.
//
// Before this, a built-in turn on the four-framework comparison task called three file tools and wrote
// its answer from memory; the other frameworks called `notebook_execute` many times and left notebook
// cells behind. The bridge (`src/main/acp/builtin-notebook-bridge.ts`) hands the built-in runtime the
// app's own notebook MCP server over stdio, and `runtime-composition.ts` passes its tools as
// `extraTools`. This spec produces the reading from a real Electron window: the stub provider proposes
// one `notebook_execute` call (a stub is used because no vendor emits a fixed call on demand), the app's
// own notebook MCP server and Python kernel run it, the result goes back to the model, and the cell is
// readable both in the window and in the persisted notebook state.

const PROMPT = '用笔记本执行 print(1 + 1)，然后告诉我结果。'
const FINAL = '笔记本里的结果是 2。'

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

type StubCall = {
  id: string
  code?: string
  name?: string
  arguments?: Record<string, unknown>
}

const startNotebookStub = async (
  calls: StubCall[] = [{ id: 'call-notebook-1', code: 'print(1 + 1)' }],
  answers: string[] = [FINAL]
): Promise<ProbeServer> => {
  const requests: Array<{ body: string }> = []
  let freshPrompts = 0
  let answered = 0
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

      // Title/summary requests carry no tools; answer them as plain text.
      if (tools.length === 0) {
        answer('ok')
        return
      }
      // Second request of a turn: the tool result is the last message.
      if (last?.role === 'tool') {
        answer(answers[answered] ?? FINAL)
        answered += 1
        return
      }
      freshPrompts += 1
      const call = calls[freshPrompts - 1]
      if (!call) {
        answer('ok')
        return
      }
      frame({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: call.id,
                  type: 'function',
                  function: {
                    name: call.name ?? 'notebook_execute',
                    arguments: JSON.stringify(call.arguments ?? { code: call.code ?? '' })
                  }
                }
              ]
            }
          }
        ]
      })
      frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The notebook stub did not bind.')
  return { server, port: address.port, requests: () => requests }
}

const agentTurns = (posted: Array<{ body: string }>): ProbeBody[] =>
  posted
    .map((entry) => {
      try {
        return JSON.parse(entry.body) as ProbeBody
      } catch {
        return undefined
      }
    })
    .filter((body): body is ProbeBody => (body?.tools?.length ?? 0) > 0)

// The notebook tool only runs against a provisioned Python environment; on a fresh E2E data root the
// first call otherwise lands in the middle of the managed-runtime download. With
// PURESCIENCE_RUNTIME_PACK_CACHE set the verified archive is reused instead of transferred per test.
const provisionPython = async (page: import('@playwright/test').Page): Promise<void> => {
  await page
    .evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: {
          notebookEnv: {
            provision: (language: 'python') => Promise<void>
            getStatus: () => Promise<{ pythonReady?: boolean }>
          }
        }
      }
      const status = await bridge.api.notebookEnv.getStatus()
      if (status.pythonReady) return
      try {
        await bridge.api.notebookEnv.provision('python')
      } catch {
        // The poll below reads the authoritative state.
      }
    })
    .catch(() => undefined)
  await expect
    .poll(
      async () =>
        page
          .evaluate(async () => {
            const bridge = globalThis as unknown as {
              api: { notebookEnv: { getStatus: () => Promise<{ pythonReady?: boolean }> } }
            }
            return (await bridge.api.notebookEnv.getStatus()).pythonReady === true
          })
          .catch(() => false),
      { timeout: 600_000, intervals: [1_000, 2_000, 3_000] }
    )
    .toBe(true)
}

const toolResultText = (posted: Array<{ body: string }>, callId: string): string => {
  for (const turn of agentTurns(posted)) {
    const last = turn.messages?.[turn.messages.length - 1]
    if (last?.role === 'tool' && last.tool_call_id === callId) {
      return typeof last.content === 'string' ? last.content : ''
    }
  }
  return ''
}

test.setTimeout(900_000)

test('a built-in turn runs notebook_execute in the real notebook and leaves a cell behind', async ({
  app
}) => {
  const stub = await startNotebookStub()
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
        // full: this spec is about the notebook tool round, not the approval card (that is covered
        // by builtin-agent-permission.spec.ts).
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${stub.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await provisionPython(page)
    await createProject(page, 'Built-in notebook turn')
    await page.bringToFront()

    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    // The notebook entry appears in the composer status bar once the first notebook call lands. The
    // turn is not over yet: wait for the final answer before reading the second request, or the
    // assertion races the tool round (the first run read one request and failed on that race).
    const notebookButton = page.getByRole('button', { name: 'Open notebook', exact: true })
    await expect(notebookButton).toBeVisible({ timeout: 300_000 })
    await expect(
      page.locator('[data-slot="assistant-message-body"]').filter({ hasText: FINAL }).first()
    ).toBeVisible({ timeout: 180_000 })

    const turns = agentTurns(stub.requests())
    expect(turns.length).toBeGreaterThanOrEqual(2)
    const toolNames = (turns[0]?.tools ?? []).map((tool) => tool.function?.name)
    console.log(`[builtin-notebook] tool names offered: ${(toolNames ?? []).sort().join(',')}`)
    expect(toolNames).toEqual(expect.arrayContaining(['notebook_execute', 'notebook_state']))
    // The allowlist must not leak the shell tool that duplicates built-in `shell`.
    expect(toolNames).not.toContain('bash_execute')

    const second = turns[1]!
    const toolMessage = second.messages?.[second.messages.length - 1]
    expect(toolMessage?.role).toBe('tool')
    expect(toolMessage?.tool_call_id).toBe('call-notebook-1')
    const toolText = typeof toolMessage?.content === 'string' ? toolMessage.content : ''
    console.log(`[builtin-notebook] result to the model: ${toolText.slice(0, 400)}`)
    expect(toolText).toContain('stdout')
    expect(toolText).toMatch(/2\\n|"result":\s*"?2/)

    await notebookButton.click()
    const cells = page.getByTestId('notebook-cell')
    await expect(cells.first()).toBeVisible({ timeout: 60_000 })
    await expect
      .poll(
        async () =>
          (
            await cells
              .first()
              .innerText()
              .catch(() => '')
          ).includes('in flight'),
        { timeout: 90_000 }
      )
      .toBe(false)
    const cellText = (await cells.first().innerText()).replace(/\s+/g, ' ')
    console.log(`[builtin-notebook] cell: ${cellText.slice(0, 300)}`)
    expect(cellText).toContain('print(1 + 1)')
    expect(cellText).toContain('2')

    const persistedCells = await page.evaluate(async (marker) => {
      const bridge = globalThis as unknown as {
        api: {
          sessions: { loadAll: () => Promise<{ sessions: unknown[] }> }
          notebook: {
            state: (request: {
              projectId: string
              sessionId: string
            }) => Promise<{ cells?: unknown[] }>
          }
        }
      }
      const result = await bridge.api.sessions.loadAll()
      const session = result.sessions.find((item) => JSON.stringify(item).includes(marker)) as
        { id?: string; projectId?: string } | undefined
      if (!session?.id || !session.projectId) return -1
      const state = await bridge.api.notebook.state({
        projectId: session.projectId,
        sessionId: session.id
      })
      return (state.cells ?? []).length
    }, PROMPT)
    console.log(`[builtin-notebook] persisted cells: ${persistedCells}`)
    expect(persistedCells).toBeGreaterThan(0)
  } finally {
    stub.server.close()
  }
})

// The same tool on the app's default `ask` profile: the capability mapping makes notebook_execute an
// execution capability, so the call must stop at the approval card; Deny must refuse with the named
// reason and leave no notebook behind, Approve runs the cell and its output appears.
test('a built-in notebook call on the ask profile stops at the approval card, and both answers are read back', async ({
  app
}) => {
  const DENIED_FINAL = '第一回合被拒绝了。'
  const ALLOWED_FINAL = '第二回合算出 42。'
  const stub = await startNotebookStub(
    [
      { id: 'call-notebook-deny', code: 'print(1 + 1)' },
      { id: 'call-notebook-allow', code: 'print(6 * 7)' }
    ],
    [DENIED_FINAL, ALLOWED_FINAL]
  )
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
      { baseUrl: `http://127.0.0.1:${stub.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await provisionPython(page)
    await createProject(page, 'Built-in notebook ask')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const allow = page.locator('[data-testid="allow-primary"]')
    const deny = page.locator('[data-testid="deny-button"]')
    const ask = async (prompt: string): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
    }

    // --- turn 1: ask tier → card names the notebook call → Deny refuses and no notebook appears -------
    await ask('用笔记本算一下 1+1。')
    await expect(allow).toBeVisible({ timeout: 120_000 })
    const card = page.locator('.shadow-dialog').filter({ has: allow })
    const cardText = ((await card.innerText()) ?? '').replace(/\s+/g, ' ')
    console.log(`[builtin-notebook] ask card: ${cardText.slice(0, 240)}`)
    expect(cardText).toContain('notebook_execute')
    await expect(deny).toBeVisible()
    await deny.click()
    await expect(bodies.nth(0)).toContainText(DENIED_FINAL, { timeout: 120_000 })

    const deniedText = toolResultText(stub.requests(), 'call-notebook-deny')
    console.log(`[builtin-notebook] denied result to the model: ${deniedText.slice(0, 240)}`)
    expect(deniedText).toMatch(/declin|denied/i)
    expect(deniedText).toContain('nothing was run')
    await page.waitForTimeout(1_500)
    expect(await page.getByRole('button', { name: 'Open notebook', exact: true }).count()).toBe(0)

    // --- turn 2: the same call approved → the cell runs and shows its output -------------------------
    await ask('再算一次 6*7。')
    await expect(allow).toBeVisible({ timeout: 120_000 })
    await allow.click()
    await expect(bodies.nth(1)).toContainText(ALLOWED_FINAL, { timeout: 180_000 })

    const notebookButton = page.getByRole('button', { name: 'Open notebook', exact: true })
    await expect(notebookButton).toBeVisible({ timeout: 120_000 })
    await notebookButton.click()
    const cells = page.getByTestId('notebook-cell')
    await expect(cells.first()).toBeVisible({ timeout: 60_000 })
    await expect
      .poll(
        async () =>
          (
            await cells
              .first()
              .innerText()
              .catch(() => '')
          ).includes('in flight'),
        { timeout: 90_000 }
      )
      .toBe(false)
    const cellText = (await cells.first().innerText()).replace(/\s+/g, ' ')
    console.log(`[builtin-notebook] ask cell: ${cellText.slice(0, 300)}`)
    expect(cellText).toContain('print(6 * 7)')
    expect(cellText).toContain('42')
  } finally {
    stub.server.close()
  }
})

// The chemistry MCP server (RDKit) is bridged the same way as the notebook: the built-in runtime gets
// chem_descriptors / chem_substructure / chem_similarity, gated by the global chemistry switch, and a
// real call computes benzene's formula and molecular weight instead of the model recalling them.
test('a built-in turn calls chem_descriptors through the bridged chemistry server and reads RDKit numbers', async ({
  app
}) => {
  const FINAL_CHEM = '苯是 C6H6，分子量 78.114。'
  const stub = await startNotebookStub(
    [{ id: 'call-chem-1', name: 'chem_descriptors', arguments: { smiles: 'c1ccccc1' } }],
    [FINAL_CHEM]
  )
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
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${stub.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    // No Python provisioning here: the throwaway env has no RDKit, and an existing managed interpreter
    // would win over PURESCIENCE_CHEM_PYTHON (see builtin-notebook-bridge / runtime-composition).
    await createProject(page, 'Built-in chemistry turn')
    await page.bringToFront()

    await page.locator('[data-perf="composer-input"]').fill('用 RDKit 算一下苯的分子式与分子量。')
    await page.locator('[data-perf="composer-send"]').first().click()
    await expect(
      page.locator('[data-slot="assistant-message-body"]').filter({ hasText: FINAL_CHEM }).first()
    ).toBeVisible({ timeout: 180_000 })

    const turns = agentTurns(stub.requests())
    expect(turns.length).toBeGreaterThanOrEqual(2)
    const toolNames = (turns[0]?.tools ?? []).map((tool) => tool.function?.name)
    console.log(`[builtin-chem] tool names offered: ${(toolNames ?? []).sort().join(',')}`)
    expect(toolNames).toEqual(
      expect.arrayContaining(['chem_descriptors', 'chem_substructure', 'chem_similarity'])
    )
    const result = toolResultText(stub.requests(), 'call-chem-1')
    console.log(`[builtin-chem] result to the model: ${result.slice(0, 400)}`)
    if (HAS_CHEM_PYTHON) {
      expect(result).toContain('C6H6')
      expect(result).toContain('78.114')
    } else {
      expect(result).toContain('RDKit is not available')
    }
  } finally {
    stub.server.close()
  }
})
