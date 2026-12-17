import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// N10 的真窗口读数：同一个应用里在 OpenCode / CodeBuddy / 内置运行时之间互切，切过去要用新的后端
// 答完并落盘成它自己的 framework id，切回来之后原后端也不能回归。
//
// 夹具要两样东西才会走到真换后端：第三个假二进制 `codebuddy`（opt-in，默认只有 opencode），以及
// 关掉套件级的 `PURESCIENCE_AGENT_FRAMEWORK=opencode` 覆盖（有这个覆盖，设置里存什么都不算数）。
// 切换全部走 Settings → Agent 的卡片与确认框；判据读两处：假 agent 复述的 `Routed servers:`（请求真的
// 到了它）与落盘会话的 `agentFrameworkId`（账本记的是哪一家）。
//
// 另：内置运行时关着时卡片本来不可点（不是「未安装」），本轮把它改成两态都可选 —— 不然只能靠 IPC 打开。

const ROUTED_PROMPT = 'List the routed MCP servers.'
const OPENCODE_BASELINE_PROMPT = `${ROUTED_PROMPT} (opencode baseline)`
const CODEBUDDY_PROMPT = `${ROUTED_PROMPT} (codebuddy turn)`
const OPENCODE_AGAIN_PROMPT = `${ROUTED_PROMPT} (opencode again)`
const BUILTIN_PROMPT = 'Answer briefly so the usage line has a count to report.'
const BUILTIN_REPLY = 'Measured answer.'

// Both switches are read from process.env by the fixture; set before the app launches.
// The values belong to this spec only — see e2e/fixtures/spec-environment.ts for why a module-scope
// assignment reaches every spec in the worker.
let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FAKE_CODEBUDDY: '1',
    PURESCIENCE_E2E_FRAMEWORK_OVERRIDE: '0',
    // One run spawns a fake agent per backend binary and again after a restart; each process would
    // otherwise restart its session counter at 1 and overwrite the session document the app already
    // saved under that id. Per-process ids keep all four turn documents in the ledger.
    PURESCIENCE_E2E_UNIQUE_SESSION_IDS: '1'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

type ProbeServer = {
  server: Server
  port: number
}

// Minimal OpenAI-compatible SSE stream for the built-in runtime turn: one content frame, a stop frame,
// a usage frame and [DONE] — the shape the built-in provider adapter parses.
const startProbeProvider = async (): Promise<ProbeServer> => {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    request.on('data', () => undefined)
    request.on('end', () => {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      frame({ choices: [{ delta: { content: BUILTIN_REPLY } }] })
      frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
      frame({
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 }
      })
      response.write('data: [DONE]\n\n')
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The probe server did not bind.')
  return { server, port: address.port }
}

type SessionDocuments = {
  sessions: { loadAll: () => Promise<{ sessions: unknown[] }> }
}

const frameworksForMarker = async (
  page: import('@playwright/test').Page,
  marker: string
): Promise<string[]> =>
  page.evaluate(async (needle) => {
    const bridge = globalThis as unknown as { api: SessionDocuments }
    const result = await bridge.api.sessions.loadAll()
    return result.sessions
      .filter((session) => JSON.stringify(session).includes(needle))
      .map((session) => {
        const record = session as { agentFrameworkId?: string }
        return record.agentFrameworkId ?? 'unrecorded'
      })
  }, marker)

const expectSessionFramework = async (
  page: import('@playwright/test').Page,
  marker: string,
  expected: string
): Promise<void> => {
  await expect
    .poll(async () => (await frameworksForMarker(page, marker)).join(','), { timeout: 30_000 })
    .toBe(expected)
}

const goToProjectsHome = async (page: import('@playwright/test').Page): Promise<void> => {
  // createProject opens the New project dialog from the projects home. After a turn the app is still
  // inside the workspace, where that button does not exist: leave through the sidebar's own
  // "All projects" control first.
  const allProjects = page.getByRole('button', { name: 'All projects', exact: true })
  if (
    await allProjects
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await allProjects.first().click()
  }
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible({ timeout: 30_000 })
}

const askInFreshConversation = async (
  page: import('@playwright/test').Page,
  prompt: string,
  expected: RegExp,
  projectName?: string
): Promise<string> => {
  if (projectName) {
    await goToProjectsHome(page)
    await createProject(page, projectName)
  } else {
    await page
      .getByRole('navigation', { name: 'Sessions' })
      .getByRole('button', { name: 'New', exact: true })
      .click()
    await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  }
  await page.getByRole('textbox', { name: 'Ask anything' }).fill(prompt)
  await page.getByRole('button', { name: 'Send message' }).click()

  const reply = page.getByText(expected).last()
  await expect(reply).toBeVisible({ timeout: 120_000 })
  return reply.innerText()
}

const openAgentSettings = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Agent', exact: true }).click()
}

const closeSettings = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.getByRole('button', { name: 'Close settings' }).click()
}

const confirmSwitch = async (page: import('@playwright/test').Page): Promise<void> => {
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
}

test.setTimeout(420_000)

test('switches between OpenCode, CodeBuddy and the built-in runtime without regressing any of them', async ({
  app
}) => {
  const probe = await startProbeProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // 1) OpenCode baseline: a fresh session reaches the fake external agent and is persisted as opencode.
    const opencodeReply = await askInFreshConversation(
      page,
      OPENCODE_BASELINE_PROMPT,
      /^Routed servers: /,
      'Backend switch baseline'
    )
    console.log(`[backend-switch] opencode: ${opencodeReply}`)
    expect(opencodeReply).toContain('Routed servers:')
    await expectSessionFramework(page, OPENCODE_BASELINE_PROMPT, 'opencode')

    // 2) Switch to CodeBuddy through Settings → Agent: re-detect finds the opt-in fake binary, the card
    //    opens the confirmation dialog and confirming stores the new framework.
    await openAgentSettings(page)
    await page.getByRole('button', { name: 'Re-detect', exact: true }).click()
    const codebuddyCard = page.getByRole('radio', { name: 'Use CodeBuddy', exact: true })
    await expect(codebuddyCard).toBeVisible({ timeout: 90_000 })
    await codebuddyCard.click()
    await confirmSwitch(page)
    await expect(codebuddyCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await closeSettings(page)

    // 3) CodeBuddy turn: reaches the same fixture through the codebuddy framework and the session is
    //    attributed to codebuddy, not to the previous backend.
    const codebuddyReply = await askInFreshConversation(
      page,
      CODEBUDDY_PROMPT,
      /^Routed servers: /,
      'Backend switch codebuddy'
    )
    console.log(`[backend-switch] codebuddy: ${codebuddyReply}`)
    expect(codebuddyReply).toContain('Routed servers:')
    await expectSessionFramework(page, CODEBUDDY_PROMPT, 'codebuddy')

    // 4) Built-in runtime: point the active provider at the local stream and switch the built-in card on
    //    from the same Agent panel (it is selectable while off, which is the behaviour this step pins).
    await openAgentSettings(page)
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
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )
    const builtinCard = page.getByRole('radio', {
      name: 'Use PureBio-agent (built-in)',
      exact: true
    })
    await expect(builtinCard).toBeVisible({ timeout: 30_000 })
    await expect(builtinCard).toHaveAttribute('aria-checked', 'false')
    await builtinCard.click()
    await expect(builtinCard).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 })
    const builtinPreference = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { settings: { getSettings: () => Promise<unknown> } }
      }
      return JSON.stringify(await bridge.api.settings.getSettings())
    })
    console.log(
      `[backend-switch] builtin preference stored=${builtinPreference.includes('"builtinAgent":{"enabled":true')}`
    )
    expect(builtinPreference).toContain('"builtinAgent":{"enabled":true')
    await closeSettings(page)

    // Restart so the provider/canary preference is read by a fresh main process, then turn.
    page = await app.restart()
    await askInFreshConversation(
      page,
      BUILTIN_PROMPT,
      new RegExp(BUILTIN_REPLY),
      'Built-in switch turn'
    )
    await expectSessionFramework(page, BUILTIN_PROMPT, 'builtin')

    // 5) Back to OpenCode: clicking an ACP card while the built-in runtime is on first switches the
    //    built-in runtime off, then asks to confirm the framework switch (the stored framework is still
    //    codebuddy, so this is a real switch). Then a turn must reach OpenCode again.
    await openAgentSettings(page)
    const builtinCardAfter = page.getByRole('radio', {
      name: 'Use PureBio-agent (built-in)',
      exact: true
    })
    const opencodeCard = page.getByRole('radio', { name: 'Use OpenCode', exact: true })
    await expect(opencodeCard).toBeVisible({ timeout: 30_000 })
    await opencodeCard.click()
    await confirmSwitch(page)
    await expect(opencodeCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await expect(builtinCardAfter).toHaveAttribute('aria-checked', 'false')
    await closeSettings(page)

    const opencodeAgain = await askInFreshConversation(
      page,
      OPENCODE_AGAIN_PROMPT,
      /^Routed servers: /,
      'Backend switch opencode again'
    )
    console.log(`[backend-switch] opencode again: ${opencodeAgain}`)
    expect(opencodeAgain).toContain('Routed servers:')
    await expectSessionFramework(page, OPENCODE_AGAIN_PROMPT, 'opencode')

    // 6) 四段的会话归属一起对账：每一段落的 agentFrameworkId 都还是它自己那一家 —— 互切之后谁也没有被改记。
    const matrix = {
      opencodeBaseline: await frameworksForMarker(page, OPENCODE_BASELINE_PROMPT),
      codebuddy: await frameworksForMarker(page, CODEBUDDY_PROMPT),
      builtin: await frameworksForMarker(page, BUILTIN_PROMPT),
      opencodeAgain: await frameworksForMarker(page, OPENCODE_AGAIN_PROMPT)
    }
    console.log(`[backend-switch] matrix: ${JSON.stringify(matrix)}`)
    const inventory = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { sessions: { loadAll: () => Promise<{ sessions: unknown[] }> } }
      }
      const result = await bridge.api.sessions.loadAll()
      return result.sessions.map((session) => {
        const record = session as {
          id?: string
          title?: string
          projectId?: string
          agentFrameworkId?: string
        }
        return `${record.projectId ?? '?'}:${record.id ?? '?'}:${record.title ?? ''}:${record.agentFrameworkId ?? '?'}`
      })
    })
    console.log(`[backend-switch] inventory: ${JSON.stringify(inventory)}`)
    expect(matrix).toEqual({
      opencodeBaseline: ['opencode'],
      codebuddy: ['codebuddy'],
      builtin: ['builtin'],
      opencodeAgain: ['opencode']
    })
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
