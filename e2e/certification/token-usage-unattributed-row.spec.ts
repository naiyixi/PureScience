import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, type Locator } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// N36 real-window reading for the `(unattributed)` summary line of the model table export.
//
// The line was pinned by unit + render tests only: in a real window the only way a turn reports
// tokens without naming a model is an ACP backend whose adapter does not attach a model label —
// Claude Code is one (`claudeCodeTurnAdapter` → `toAcpTurnTokenUsage`, input/cache/output only).
// The fake `claude-agent-acp` entry fixture (the same one the N10 Claude Code switch spec uses)
// lets the real window drive that backend, and the shared ACP fixture reports a per-turn usage
// frame only when asked (`PURESCIENCE_E2E_PROMPT_USAGE="1200,340"` → input,output tokens).
//
// It reads four things in one run:
//   1. the persisted session message carries `turnUsage` with no model name (the app's own document);
//   2. Settings → Token usage renders no model rows but shows the "N turn(s) recorded tokens without a
//      model name (X)" line;
//   3. the model table still offers Export CSV, and the file it writes is one `(unattributed)` line
//      whose token columns are the reported usage — with the native save dialog the only stub;
//   4. the daily activity export for the same day carries the same token total (period total = file row).
//
// Windows skipped (named): the fake `claude` detection stub is a shell script Windows cannot spawn.

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FAKE_CLAUDE: '1',
    PURESCIENCE_E2E_FRAMEWORK_OVERRIDE: '0',
    PURESCIENCE_E2E_UNIQUE_SESSION_IDS: '1',
    PURESCIENCE_E2E_PROMPT_USAGE: '1200,340'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

const PROMPT = 'List the routed MCP servers. (unattributed usage turn)'
const PROVIDER_NAME = 'Electron E2E claude provider'
const REPO_MODEL = 'e2e-claude-model'
// The two numbers the ACP fixture reports per turn.
const REPORTED_INPUT = 1200
const REPORTED_OUTPUT = 340
const REPORTED_TOTAL = REPORTED_INPUT + REPORTED_OUTPUT

const localDateKey = (timestamp: number): string => {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

const readCsv = async (
  path: string
): Promise<{ bom: boolean; header: string[]; rows: string[][]; lines: string[] }> => {
  const raw = await readFile(path, 'utf8')
  const bom = raw.startsWith('\uFEFF')
  const text = bom ? raw.slice(1) : raw
  const lines = text.split('\n').filter((line) => line.length > 0)
  const [headerLine, ...rowLines] = lines
  const split = (line: string): string[] => line.split(',')
  return { bom, header: split(headerLine ?? ''), rows: rowLines.map(split), lines }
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

const activateAnthropicProvider = async (
  page: import('@playwright/test').Page,
  providerName: string,
  model: string
): Promise<void> => {
  await page.evaluate(
    async ({ name, providerModel }) => {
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
      const snapshot = await bridge.api.settings.getSettings()
      if (!snapshot.providers.some((item) => item.name === name)) {
        await bridge.api.settings.upsertProvider({
          type: 'custom',
          name,
          apiEndpoints: ['anthropic'],
          baseUrl: 'http://127.0.0.1:9',
          model: providerModel,
          key: 'e2e-key'
        })
      }
      const after = await bridge.api.settings.getSettings()
      const provider = after.providers.find((item) => item.name === name)
      if (!provider) throw new Error(`The E2E provider ${name} was not persisted.`)
      await bridge.api.settings.setActiveProvider({ id: provider.id, model: providerModel })
    },
    { name: providerName, providerModel: model }
  )
}

const openAgentSettings = async (page: import('@playwright/test').Page): Promise<void> => {
  // Project home exposes the gear as "Model settings"; the workspace header labels it "Settings".
  const homeGear = page.getByRole('button', { name: 'Model settings', exact: true })
  if (
    await homeGear
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await homeGear.first().click()
  } else {
    await page.getByRole('button', { name: 'Settings' }).first().click()
  }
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

type PersistedUsage = {
  inputTokens?: number
  cacheTokens?: number
  outputTokens?: number
  model?: string
}

const turnUsageForMarker = async (
  page: import('@playwright/test').Page,
  marker: string
): Promise<PersistedUsage[]> =>
  page.evaluate(async (needle) => {
    const bridge = globalThis as unknown as {
      api: { sessions: { loadAll: () => Promise<{ sessions: unknown[] }> } }
    }
    const result = await bridge.api.sessions.loadAll()
    const rows: PersistedUsage[] = []
    const sessionText = (session: unknown): string => JSON.stringify(session)
    for (const session of result.sessions) {
      if (!sessionText(session).includes(needle)) continue
      const record = session as {
        messages?: Array<{ role?: string; turnUsage?: PersistedUsage }>
        conversationGraph?: { messages?: Array<{ role?: string; turnUsage?: PersistedUsage }> }
      }
      const messages = record.conversationGraph?.messages ?? record.messages ?? []
      for (const message of messages) {
        if (message.role !== 'agent' || !message.turnUsage) continue
        rows.push(message.turnUsage)
      }
    }
    return rows
  }, marker)

test.setTimeout(420_000)

test.describe('token usage: the (unattributed) model export row', () => {
  test.skip(
    process.platform === 'win32',
    'The fake claude detection stub is a shell script; Windows cannot spawn it (named gap, N36/N10).'
  )

  test('a Claude Code turn reports usage without a model name and the export carries the summary row', async ({
    app
  }) => {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // 1) Point the active provider at an Anthropic endpoint (Claude Code only speaks /v1/messages),
    //    then switch to Claude Code through the app's own Settings → Agent card.
    await activateAnthropicProvider(page, PROVIDER_NAME, REPO_MODEL)
    await openAgentSettings(page)
    await page.getByRole('button', { name: 'Re-detect', exact: true }).click()
    const claudeCard = page.getByRole('radio', { name: 'Use Claude Agent', exact: true })
    await expect(claudeCard).toBeEnabled({ timeout: 90_000 })
    await claudeCard.click()
    await confirmSwitch(page)
    await expect(claudeCard).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await closeSettings(page)

    // 2) One turn through the fake claude-agent-acp entry; the fixture reports 1200 in / 340 out.
    await goToProjectsHome(page)
    await createProject(page, 'Unattributed usage probe')
    await page.getByRole('textbox', { name: 'Ask anything' }).fill(PROMPT)
    await page.getByRole('button', { name: 'Send message' }).click()
    const reply = page.getByText(/^Routed servers: /).last()
    await expect(reply).toBeVisible({ timeout: 120_000 })
    await expect
      .poll(async () => reply.innerText(), { timeout: 60_000 })
      .toContain('Routed servers:')

    // 3) The app's own persisted document carries the usage and names no model.
    let usages: PersistedUsage[] = []
    await expect
      .poll(async () => (usages = await turnUsageForMarker(page, PROMPT)).length, {
        timeout: 60_000
      })
      .toBeGreaterThanOrEqual(1)
    console.log(`[unattributed-row] persisted turnUsage=${JSON.stringify(usages)}`)
    const usage = usages[0]
    expect(usage.inputTokens).toBe(REPORTED_INPUT)
    expect(usage.outputTokens).toBe(REPORTED_OUTPUT)
    expect(usage.model).toBeUndefined()

    // 4) Settings → Token usage: no model rows, the "without a model name" line, and the export entry.
    await page.getByRole('button', { name: 'Settings' }).first().click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Token usage' })
      .click()
    const panel = settings.locator('[data-slot="token-usage-panel"]')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    const periodButton = (name: string): Locator =>
      panel.getByRole('group', { name: 'Time range' }).getByRole('button', { name, exact: true })
    await periodButton('Today').click()

    await expect(panel.locator('[data-slot="token-usage-model-table"]')).toHaveCount(0)
    await expect(panel.locator('[data-slot="token-usage-model-empty"]')).toBeVisible({
      timeout: 30_000
    })
    const unattributedLine = panel.locator('[data-slot="token-usage-model-unattributed"]')
    await expect(unattributedLine).toBeVisible()
    const note = (await unattributedLine.innerText()).trim()
    console.log(`[unattributed-row] footnote=${JSON.stringify(note)}`)
    expect(note).toContain('1 turn(s) recorded tokens without a model name')
    expect(note).toContain('1,540')

    // 5) Export CSV: the button is offered with no model rows, and the file holds the summary line.
    const today = localDateKey(Date.now())
    const exportDir = await app.createTestDirectory('token-usage-unattributed')
    const modelPath = join(exportDir, 'model-today.csv')
    await app.stubSaveDialog(modelPath)
    const modelExport = panel.locator('[data-slot="model-usage-export"]')
    await expect(modelExport).toBeVisible({ timeout: 20_000 })
    await modelExport.click()
    const modelStatus = panel.locator('[data-slot="model-usage-export-status"]')
    await expect(modelStatus).toBeVisible({ timeout: 20_000 })
    const modelStatusText = (await modelStatus.innerText()).trim()
    console.log(`[unattributed-row] model status=${JSON.stringify(modelStatusText)}`)
    expect(modelStatusText).toBe(`Saved 1 rows to model-usage-today-${today}.csv`)
    const modelCsv = await readCsv(modelPath)
    console.log(`[unattributed-row] model csv=${JSON.stringify(modelCsv.rows)}`)
    expect(modelCsv.bom).toBe(true)
    expect(modelCsv.header).toEqual([
      'model',
      'provider',
      'turns',
      'input_tokens',
      'cache_tokens',
      'output_tokens',
      'total_tokens'
    ])
    expect(modelCsv.rows).toEqual([
      [
        '(unattributed)',
        '',
        '1',
        String(REPORTED_INPUT),
        '0',
        String(REPORTED_OUTPUT),
        String(REPORTED_TOTAL)
      ]
    ])

    // 6) Reconciliation with the day's own file: the daily activity export's today row carries the
    //    same token total as the model file's only row.
    const dailyPath = join(exportDir, 'daily.csv')
    await app.stubSaveDialog(dailyPath)
    await panel.locator('[data-slot="daily-activity-export"]').click()
    const dailyStatus = panel.locator('[data-slot="daily-activity-export-status"]')
    await expect(dailyStatus).toBeVisible({ timeout: 20_000 })
    const dailyCsv = await readCsv(dailyPath)
    const todayRow = dailyCsv.rows.find((row) => row[0] === today)
    console.log(`[unattributed-row] daily today=${JSON.stringify(todayRow)}`)
    expect(todayRow?.[1]).toBe(String(REPORTED_INPUT))
    expect(todayRow?.[3]).toBe(String(REPORTED_OUTPUT))
    expect(todayRow?.[4]).toBe(String(REPORTED_TOTAL))
    expect(modelCsv.rows[0][6]).toBe(todayRow?.[4])
  })
})
