import { expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// N35 前半的真窗口读数：化学工具走 **HTTP 传输**（应用自己的 MCP http host），不是 stdio 子进程。
//
// 现有 `chemistry-tools.spec.ts` 在 OpenCode 夹具（stdio）下真窗口跑通；HTTP 那一半此前只有单测
// 的 parity 证据（`mcp-http-host.test.ts` / `session-capability-owner` 的 http 分支）。这里把真窗口
// 那半边补上：Claude Code 夹具声明 `acceptsHttpMcp`，所以应用把会话能力放到 http host 上；夹具
// （`e2e/fixtures/fake-opencode.mjs`）新增了 http 传输的 MCP 客户端分支，连接应用给的 `url` + 认证头，
// 列出三个化学工具并调 `chem_descriptors`（苯的真实 RDKit 读数）。
//
// 读数里两个事实缺一不可：
//   1. `Routed transports: … purescience_chemistry=http …` —— 交付给 agent 的是 http 形态；
//   2. `Chemistry tools: chem_descriptors,chem_similarity,chem_substructure; benzene C6H6 78.114`
//      —— 通过那个 http 端点真的连上、列出工具、算出数字（不是「配置里有」）。
//
// Windows 跳过（具名）：假 claude 桩是 shell 脚本，Windows 不能直接 spawn 它（与 N10 Claude Code 格同一缺口）。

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
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FAKE_CLAUDE: '1',
    PURESCIENCE_E2E_FRAMEWORK_OVERRIDE: '0',
    PURESCIENCE_E2E_UNIQUE_SESSION_IDS: '1',
    ...(HAS_CHEM_PYTHON ? { PURESCIENCE_CHEM_PYTHON: CHEM_PYTHON } : {})
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

const CLAUDE_PROVIDER_NAME = 'Electron E2E chemistry http provider'

// Claude Code only speaks the Anthropic endpoint; make an Anthropic-endpoint provider active before
// switching the card (same move as the N10 Claude Code spec, kept local so this spec stands alone).
const activateAnthropicProvider = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.evaluate(
    async ({ name, clue }) => {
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
            }) => Promise<unknown>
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
          model: 'e2e-chem-http-model',
          key: 'e2e-key'
        })
      }
      const snapshot = await bridge.api.settings.getSettings()
      const provider = snapshot.providers.find((item) => item.name === name)
      if (!provider) throw new Error(`The E2E provider ${name} was not persisted.`)
      await bridge.api.settings.setActiveProvider({ id: provider.id, model: 'e2e-chem-http-model' })
    },
    { name: CLAUDE_PROVIDER_NAME, clue: CLAUDE_PROVIDER_NAME }
  )
}

const switchToClaudeCode = async (page: import('@playwright/test').Page): Promise<void> => {
  await activateAnthropicProvider(page)
  // The home view calls this gear "Model settings"; inside a workspace it is "Settings".
  await page
    .getByRole('button', { name: 'Settings', exact: true })
    .or(page.getByRole('button', { name: 'Model settings', exact: true }))
    .first()
    .click()
  await page.getByRole('button', { name: 'Agent', exact: true }).click()
  await page.getByRole('button', { name: 'Re-detect', exact: true }).click()
  const claudeCard = page.getByRole('radio', { name: 'Use Claude Agent', exact: true })
  await expect(claudeCard).toBeVisible({ timeout: 90_000 })
  await expect(claudeCard).toBeEnabled({ timeout: 90_000 })
  await claudeCard.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible({ timeout: 30_000 })
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(claudeCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
  await page.getByRole('button', { name: 'Close settings' }).click()
}

const sendPrompt = async (page: import('@playwright/test').Page, prompt: string): Promise<void> => {
  await page.getByRole('textbox', { name: 'Ask anything' }).fill(prompt)
  await page.getByRole('button', { name: 'Send message' }).click()
}

test.setTimeout(420_000)

test.describe('chemistry tools over the HTTP MCP transport', () => {
  test.skip(
    process.platform === 'win32',
    'The fake claude detection stub is a shell script; Windows cannot spawn it (named gap, N10).'
  )

  test('a Claude Code session is handed chemistry over http and really calls it', async ({
    app
  }) => {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await createProject(page, 'Chemistry http probe')
    await switchToClaudeCode(page)

    await sendPrompt(page, 'List the routed MCP transports.')
    const transports = page.getByText(/^Routed transports: /).last()
    await expect(transports).toBeVisible({ timeout: 120_000 })
    const transportsText = await transports.innerText()
    console.log(`[chemistry-http] ${transportsText}`)
    expect(transportsText).toContain('purescience_chemistry=http')
    expect(transportsText).not.toContain('purescience_chemistry=stdio')

    await sendPrompt(page, 'Verify the chemistry tools.')
    const reply = page.getByText(/^Chemistry tools:/).last()
    await expect(reply).toBeVisible({ timeout: 180_000 })
    const text = await reply.innerText()
    console.log(`[chemistry-http] ${text}`)

    expect(text).toContain('chem_descriptors')
    expect(text).toContain('chem_similarity')
    expect(text).toContain('chem_substructure')
    if (HAS_CHEM_PYTHON) {
      // 苯的真实 RDKit 数字经由 http 端点算出来：分子式 C6H6、分子量 78.114。
      expect(text).toContain('C6H6')
      expect(text).toContain('78.114')
    } else {
      console.log(
        '[chemistry-http] no interpreter with rdkit on this machine — asserting the reported cause'
      )
      expect(text).toContain('RDKit is not available')
    }
  })
})
