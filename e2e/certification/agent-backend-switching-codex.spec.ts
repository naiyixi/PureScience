import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// N10 矩阵读数的那一格 Codex：切换在 OpenCode 与 Codex 之间走 Settings → Agent 的卡片 + 确认框，
// 切到 Codex 后回合要真的由 Codex 那条后端答完并落盘成 `codex`，切回 OpenCode 之后原后端不回归。
//
// Codex 与 OpenCode / CodeBuddy 不同：它不是 PATH 上的一个二进制，而是应用托管的「一对」——
// `<storageRoot>/codex-managed/adapter/dist/index.js`（应用自己 spawn 的 JS 入口）与
// `<storageRoot>/codex-managed/codex/vendor/<target>/bin/codex`（经 CODEX_PATH 钉住的本地 CLI）。
// 夹具在 opt-in（PURESCIENCE_E2E_FAKE_CODEX=1）时把这对写进本用例自己的存储根：适配器入口先把
// 角色置为 codex 再交给同一个 ACP 夹具（见 e2e/fixtures/fake-opencode.mjs），所以 ACP 协议面
// （initialize / session/new，含 Codex 权限映射要的三种 mode）全部由真窗口里的应用自己走。
//
// Windows 跳过（具名）：假的本地 Codex CLI 是 shell 脚本，`codex.exe` 在 Windows 上不可 spawn。

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FAKE_CODEX: '1',
    PURESCIENCE_E2E_FRAMEWORK_OVERRIDE: '0',
    PURESCIENCE_E2E_UNIQUE_SESSION_IDS: '1'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

const ROUTED_PROMPT = 'List the routed MCP servers.'
const OPENCODE_BASELINE_PROMPT = `${ROUTED_PROMPT} (opencode baseline)`
const CODEX_PROMPT = `${ROUTED_PROMPT} (codex turn)`
const OPENCODE_AGAIN_PROMPT = `${ROUTED_PROMPT} (opencode again)`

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
  // A streamed reply can still be re-rendering when the node first matches: wait for its text to
  // settle rather than reading innerText once (a single read came back empty under load).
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

test.describe('agent backend switching: Codex', () => {
  test.skip(
    process.platform === 'win32',
    'The fake app-managed Codex CLI is a shell script; Windows cannot spawn a codex.exe stub (named gap, N10).'
  )

  test('switches from OpenCode to the app-managed Codex adapter and back without regressing either', async ({
    app
  }) => {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // 1) OpenCode baseline: a fresh session reaches the fake external agent and is persisted as opencode.
    const opencodeBaseline = await askInFreshConversation(
      page,
      OPENCODE_BASELINE_PROMPT,
      'Codex switch baseline'
    )
    console.log(`[backend-switch-codex] opencode: ${opencodeBaseline}`)
    expect(opencodeBaseline).toContain('Routed servers:')
    await expectSessionFramework(page, OPENCODE_BASELINE_PROMPT, 'opencode')

    // 2) Re-detect finds the managed Codex pair in this spec's storage root; the card asks to confirm
    //    and confirming stores the codex framework.
    await openAgentSettings(page)
    await page.getByRole('button', { name: 'Re-detect', exact: true }).click()
    const codexCard = page.getByRole('radio', { name: 'Use Codex', exact: true })
    await expect(codexCard).toBeVisible({ timeout: 90_000 })
    await expect(codexCard).toBeEnabled({ timeout: 90_000 })
    await codexCard.click()
    await confirmSwitch(page)
    await expect(codexCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await closeSettings(page)

    // 3) Codex turn: the reply comes through the managed adapter (which reports its codex role in the
    //    fixture log) and the session is attributed to codex, not to the previous backend.
    const codexReply = await askInFreshConversation(page, CODEX_PROMPT, 'Codex switch codex')
    console.log(`[backend-switch-codex] codex: ${codexReply}`)
    expect(codexReply).toContain('Routed servers:')
    await expectSessionFramework(page, CODEX_PROMPT, 'codex')

    // 4) Back to OpenCode: the card switch asks to confirm (the stored framework is codex) and a turn
    //    must reach the OpenCode fixture again.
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
      'Codex switch opencode again'
    )
    console.log(`[backend-switch-codex] opencode again: ${opencodeAgain}`)
    expect(opencodeAgain).toContain('Routed servers:')
    await expectSessionFramework(page, OPENCODE_AGAIN_PROMPT, 'opencode')

    // 5) The three sessions still carry their own framework id after the round trip.
    const matrix = {
      opencodeBaseline: await frameworksForMarker(page, OPENCODE_BASELINE_PROMPT),
      codex: await frameworksForMarker(page, CODEX_PROMPT),
      opencodeAgain: await frameworksForMarker(page, OPENCODE_AGAIN_PROMPT)
    }
    console.log(`[backend-switch-codex] matrix: ${JSON.stringify(matrix)}`)
    expect(matrix).toEqual({
      opencodeBaseline: ['opencode'],
      codex: ['codex'],
      opencodeAgain: ['opencode']
    })
  })
})
