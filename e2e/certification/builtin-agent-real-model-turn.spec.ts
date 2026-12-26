import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// Post-release reading for the 3.2.5 built-in runtime fix (`docs/evidence/2026-12-25-v3.2.5-fixes.md` §1/§6):
// the user's report was that a real PureBio task "stopped halfway". The 240,000-character budget and the
// 200-round cap were changed with stub-provider certification (`builtin-agent-compaction` /
// `builtin-agent-long-session`), which measures the budget contract; this spec measures the other half —
// a REAL DeepSeek model driving the built-in runtime through a tool round to a finished answer inside the
// windowed product:
//
//   1. the notebook tool call lands and the notebook entry appears (the tool round really ran);
//   2. the final answer is rendered on screen;
//   3. the turn really ENDS — the composer's cancel button is gone and the send button is back, so the run
//      is not left hanging the way the reported task was;
//   4. the executed cell is persisted in the session notebook.
//
// Real model, no stub: skips loudly without DEEPSEEK_API_KEY.
//
//   set -a; . ~/.hermes/.env; set +a
//   npx playwright test e2e/certification/builtin-agent-real-model-turn.spec.ts --workers=1

const API_KEY = process.env.DEEPSEEK_API_KEY
const BASE_URL = process.env.PURESCIENCE_E2E_REAL_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.PURESCIENCE_E2E_REAL_MODEL ?? 'deepseek-chat'

test.skip(
  API_KEY === undefined || API_KEY.length === 0,
  'No DEEPSEEK_API_KEY in the environment — a real-model reading cannot be faked, so this run is skipped rather than stubbed.'
)

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FRAMEWORK_OVERRIDE: '0',
    PURESCIENCE_E2E_UNIQUE_SESSION_IDS: '1'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

const PROMPT =
  '请用会话笔记本工具（notebook_execute，Python 内核）执行 print(1 + 1)，' +
  '让这次执行留在会话笔记本里，然后只回复结果数字。'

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
        // the poll below reads the authoritative state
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

test.setTimeout(900_000)

test('a real-model built-in turn runs a tool round, answers, and ends on its own', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await provisionPython(page)

  await page.evaluate(
    async ({ baseUrl, model, key, providerName }) => {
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
        model,
        key
      })
      await bridge.api.settings.setActiveProvider({ id: existing.id, model })
      await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
      // full: this spec is about the built-in runtime finishing a real turn, not the approval card.
      await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
    },
    { baseUrl: BASE_URL, model: MODEL, key: API_KEY!, providerName: 'Electron E2E provider' }
  )

  page = await app.restart()
  await provisionPython(page)
  await createProject(page, 'Built-in real-model turn')
  await page.bringToFront()

  await page.locator('[data-perf="composer-input"]').fill(PROMPT)
  await page.locator('[data-perf="composer-send"]').first().click()

  const notebookButton = page.getByRole('button', { name: 'Open notebook', exact: true })
  await expect(notebookButton).toBeVisible({ timeout: 300_000 })

  const body = page.locator('[data-slot="assistant-message-body"]').last()
  await expect(body).not.toHaveText('', { timeout: 300_000 })
  await expect
    .poll(async () => ((await body.innerText().catch(() => '')) ?? '').trim().length, {
      timeout: 300_000,
      intervals: [2_000]
    })
    .toBeGreaterThan(0)

  // The turn ends on its own: the composer's cancel button is replaced by the send button again.
  await expect
    .poll(
      async () => await page.locator('[data-perf="composer-send"]').first().isVisible().catch(() => false),
      { timeout: 300_000, intervals: [2_000] }
    )
    .toBe(true)
  const answer = ((await body.innerText()) ?? '').replace(/\s+/g, ' ').trim()
  console.log(`[builtin-real] answer on screen: ${answer.slice(0, 200)}`)
  expect(answer).toMatch(/2|二/)

  await notebookButton.click()
  const cells = page.getByTestId('notebook-cell')
  await expect(cells.first()).toBeVisible({ timeout: 60_000 })
  await expect
    .poll(async () => ((await cells.first().innerText().catch(() => '')) ?? '').includes('in flight'), {
      timeout: 90_000
    })
    .toBe(false)
  const cellText = ((await cells.first().innerText()) ?? '').replace(/\s+/g, ' ')
  console.log(`[builtin-real] cell: ${cellText.slice(0, 300)}`)
  expect(cellText).toContain('2')

  const executed = await page.evaluate(async (marker) => {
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
      | { id?: string; projectId?: string }
      | undefined
    if (!session?.id || !session.projectId) return -1
    const state = await bridge.api.notebook.state({
      projectId: session.projectId,
      sessionId: session.id
    })
    return (state.cells ?? []).length
  }, PROMPT)
  console.log(`[builtin-real] persisted cells: ${executed}`)
  expect(executed).toBeGreaterThan(0)
})
