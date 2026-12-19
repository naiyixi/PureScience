import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// N10 矩阵读数的最后一格 Claude Code：切换在 OpenCode 与 Claude Code 之间走 Settings → Agent 的
// 卡片 + 确认框，切过去之后回合要真的由 Claude Code 那条后端答完并落盘成 `claude-code`，切回
// OpenCode 之后原后端也不回归。
//
// Claude Code 与 OpenCode / CodeBuddy / Codex 都不同：它既不是 PATH 上的 ACP 二进制（PATH 上的
// `claude` 只是原生 CLI，检测读它的 `--version`），也不是应用托管的二进制对 —— 应用 spawn 的是
// 打包在 node_modules 里的 JS 入口 `@agentclientprotocol/claude-agent-acp/dist/index.js`
// （Electron-as-Node）。夹具在 opt-in（PURESCIENCE_E2E_FAKE_CLAUDE=1）时做两件事：
//   1. 往 fake-agent-bin 里写一个只答 `--version` 的 `claude` 桩，让 Re-detect 找得到它；
//   2. 把应用的 E2E 入口接缝（PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY）指向
//      e2e/fixtures/fake-claude-agent-acp.mjs —— 它只置共享 ACP 夹具的角色为 claude-code 再导入，
//      所以 initialize / session/new / prompt 全部走同一份 ACP 协议实现。
// 另外 claude-code 只吃 Anthropic 端点（framework.supportedApiTypes = ['anthropic']），而
// configureFakeAgent 建的是 OpenAI 端点提供方：切到 Claude Code 前先建一个 Anthropic 端点提供方并
// 设为激活，切回 OpenCode 前再恢复原来的提供方。
//
// Windows 跳过（具名）：假 claude 桩是 shell 脚本，Windows 不能直接 spawn 它。

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FAKE_CLAUDE: '1',
    PURESCIENCE_E2E_FRAMEWORK_OVERRIDE: '0',
    PURESCIENCE_E2E_UNIQUE_SESSION_IDS: '1'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

const ROUTED_PROMPT = 'List the routed MCP servers.'
const OPENCODE_BASELINE_PROMPT = `${ROUTED_PROMPT} (opencode baseline)`
const CLAUDE_PROMPT = `${ROUTED_PROMPT} (claude code turn)`
const OPENCODE_AGAIN_PROMPT = `${ROUTED_PROMPT} (opencode again)`
const OPENCODE_PROVIDER_NAME = 'Electron E2E provider'
const CLAUDE_PROVIDER_NAME = 'Electron E2E claude provider'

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

// Points the active provider at the Anthropic-endpoint fixture provider (Claude Code only speaks
// /v1/messages) or back at the OpenAI-endpoint one configureFakeAgent created.
const activateProvider = async (
  page: import('@playwright/test').Page,
  providerName: string,
  model: string
): Promise<void> => {
  await page.evaluate(
    async ({ name, providerModel, clue }) => {
      const bridge = globalThis as unknown as {
        api: {
          settings: {
            getSettings: () => Promise<{
              providers: Array<{ id: string; name: string; model?: string }>
            }>
            upsertProvider: (request: {
              apiEndpoints: ['anthropic']
              baseUrl: string
              key: string
              model: string
              name: string
              type: 'custom'
            }) => Promise<{ providers: Array<{ id: string; name: string }> }>
            setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
          }
        }
      }
      if (name === clue) {
        await bridge.api.settings.upsertProvider({
          type: 'custom',
          name,
          apiEndpoints: ['anthropic'],
          baseUrl: 'http://127.0.0.1:9',
          model: providerModel,
          key: 'e2e-key'
        })
      }
      const snapshot = await bridge.api.settings.getSettings()
      const provider = snapshot.providers.find((item) => item.name === name)
      if (!provider) throw new Error(`The E2E provider ${name} was not persisted.`)
      await bridge.api.settings.setActiveProvider({ id: provider.id, model: providerModel })
    },
    { name: providerName, providerModel: model, clue: CLAUDE_PROVIDER_NAME }
  )
}

const goToProjectsHome = async (page: import('@playwright/test').Page): Promise<void> => {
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
  projectName: string
): Promise<string> => {
  await goToProjectsHome(page)
  await createProject(page, projectName)
  await page.getByRole('textbox', { name: 'Ask anything' }).fill(prompt)
  await page.getByRole('button', { name: 'Send message' }).click()

  const reply = page.getByText(/^Routed servers: /).last()
  await expect(reply).toBeVisible({ timeout: 120_000 })
  let text = ''
  await expect
    .poll(async () => (text = await reply.innerText()), { timeout: 60_000 })
    .toContain('Routed servers:')
  return text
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

test.describe('agent backend switching: Claude Code', () => {
  test.skip(
    process.platform === 'win32',
    'The fake claude detection stub is a shell script; Windows cannot spawn it (named gap, N10).'
  )

  test('switches from OpenCode to Claude Code and back without regressing either', async ({
    app
  }) => {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // 1) OpenCode baseline: a fresh session reaches the fake external agent and is persisted as opencode.
    const opencodeBaseline = await askInFreshConversation(
      page,
      OPENCODE_BASELINE_PROMPT,
      'Claude switch baseline'
    )
    console.log(`[backend-switch-claude] opencode: ${opencodeBaseline}`)
    expect(opencodeBaseline).toContain('Routed servers:')
    await expectSessionFramework(page, OPENCODE_BASELINE_PROMPT, 'opencode')

    // 2) Claude Code only accepts an Anthropic endpoint: switch the active provider before the card
    //    switch, then Re-detect finds the fake `claude` on PATH and the card asks to confirm.
    await activateProvider(page, CLAUDE_PROVIDER_NAME, 'e2e-claude-model')
    await openAgentSettings(page)
    await page.getByRole('button', { name: 'Re-detect', exact: true }).click()
    const claudeCard = page.getByRole('radio', { name: 'Use Claude Agent', exact: true })
    await expect(claudeCard).toBeVisible({ timeout: 90_000 })
    await expect(claudeCard).toBeEnabled({ timeout: 90_000 })
    await claudeCard.click()
    await confirmSwitch(page)
    await expect(claudeCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await closeSettings(page)

    // 3) Claude Code turn: the reply comes through the fake ACP entry (which reports its claude-code
    //    role in the fixture log) and the session is attributed to claude-code.
    const claudeReply = await askInFreshConversation(page, CLAUDE_PROMPT, 'Claude switch claude')
    console.log(`[backend-switch-claude] claude-code: ${claudeReply}`)
    expect(claudeReply).toContain('Routed servers:')
    await expectSessionFramework(page, CLAUDE_PROMPT, 'claude-code')

    // 4) Back to OpenCode with the original OpenAI-endpoint provider: the card switch asks to
    //    confirm and a turn must reach the OpenCode fixture again.
    await activateProvider(page, OPENCODE_PROVIDER_NAME, 'e2e-model')
    await openAgentSettings(page)
    const opencodeCard = page.getByRole('radio', { name: 'Use OpenCode', exact: true })
    await expect(opencodeCard).toBeVisible({ timeout: 30_000 })
    await opencodeCard.click()
    await confirmSwitch(page)
    await expect(opencodeCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await closeSettings(page)

    const opencodeAgain = await askInFreshConversation(
      page,
      OPENCODE_AGAIN_PROMPT,
      'Claude switch opencode again'
    )
    console.log(`[backend-switch-claude] opencode again: ${opencodeAgain}`)
    expect(opencodeAgain).toContain('Routed servers:')
    await expectSessionFramework(page, OPENCODE_AGAIN_PROMPT, 'opencode')

    // 5) The three sessions still carry their own framework id after the round trip.
    const matrix = {
      opencodeBaseline: await frameworksForMarker(page, OPENCODE_BASELINE_PROMPT),
      claude: await frameworksForMarker(page, CLAUDE_PROMPT),
      opencodeAgain: await frameworksForMarker(page, OPENCODE_AGAIN_PROMPT)
    }
    console.log(`[backend-switch-claude] matrix: ${JSON.stringify(matrix)}`)
    expect(matrix).toEqual({
      opencodeBaseline: ['opencode'],
      claude: ['claude-code'],
      opencodeAgain: ['opencode']
    })
  })
})
