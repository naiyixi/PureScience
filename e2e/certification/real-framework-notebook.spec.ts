import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// The open item from `docs/evidence/2026-12-18-hermes-deepseek-harness-mcp.md`: a real Hermes and a real
// DeepSeek Harness session inside the windowed product. The probe showed the MCP hand-over works over the
// transport each framework accepts (Hermes: Streamable HTTP with its Authorization header; DeepSeek
// Harness: stdio). This spec measures the product half of that claim: switch the framework in
// Settings → Agent, run one real-model turn that asks for the session notebook, and read back both
// surfaces the user reported missing — the notebook entry that appears with the first notebook call, and
// the executed cell (the execution record) inside it — then confirm the session is attributed to the
// framework that ran it.
//
// Real model, real binaries: skips loudly without DEEPSEEK_API_KEY (a stub would measure nothing here).
//
//   set -a; . ~/.hermes/.env; set +a
//   npx playwright test e2e/certification/real-framework-notebook.spec.ts --workers=1

const API_KEY = process.env.DEEPSEEK_API_KEY
const BASE_URL = process.env.PURESCIENCE_E2E_REAL_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.PURESCIENCE_E2E_REAL_MODEL ?? 'deepseek-chat'

test.skip(
  API_KEY === undefined || API_KEY.length === 0,
  'No DEEPSEEK_API_KEY in the environment — a real-framework reading cannot be faked, so this run is skipped rather than stubbed.'
)

// The suite-wide override forces `PURESCIENCE_AGENT_FRAMEWORK=opencode` so no spec depends on which
// runtime the machine happens to have installed. This one switches frameworks through Settings that the
// stored selection must win; unique session ids keep the two frameworks' turn documents apart.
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

type FrameworkCase = {
  id: 'hermes' | 'deepseek-harness'
  cardName: string
  marker: string
}

const CASES: FrameworkCase[] = [
  { id: 'hermes', cardName: 'Use Hermes', marker: 'Hermes notebook turn' },
  {
    id: 'deepseek-harness',
    cardName: 'Use DeepSeek Harness',
    marker: 'DeepSeek Harness notebook turn'
  }
]

// The notebook tool only runs against a provisioned Python environment; on a fresh E2E data root the first
// notebook call otherwise lands in the middle of the managed-runtime download (observed: the model's
// notebook_execute came back failed with the pane still on 「Preparing Python environment」). Provision it
// first through the app's own channel and wait for pythonReady. With PURESCIENCE_RUNTIME_PACK_CACHE set
// (see the run script) the verified archive is reused instead of transferred per test.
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
        // the poll below reads the authoritative state; a thrown provision is reported through it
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

for (const testCase of CASES) {
  test(`${testCase.id}: a real session uses the notebook and leaves an execution record`, async ({
    app
  }) => {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await provisionPython(page)

    // Point the ACTIVE provider at the real endpoint and let tool calls execute (the approval gate has its
    // own spec; here a parked card would say nothing about the notebook). Same settings channels the
    // settings window uses; the key travels from the process environment and is never printed.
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
        await bridge.api.settings.setBuiltinAgent({ enabled: false, percent: 0 })
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: BASE_URL, model: MODEL, key: API_KEY!, providerName: 'Electron E2E provider' }
    )

    // Switch to the real framework through Settings → Agent: Re-detect finds the installed binary, the
    // card asks to confirm, confirming stores the framework for new sessions.
    // Saving the provider settings reloads the window, which shows the splash again: wait for the shell's
    // gear (the home header carries it) before opening Settings → Agent.
    const settingsButton = page.getByRole('button', { name: 'Settings' }).first()
    await expect(settingsButton).toBeVisible({ timeout: 120_000 })
    await settingsButton.click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings).toBeVisible({ timeout: 30_000 })
    const navigation = settings.getByRole('navigation', { name: 'Settings' })
    await navigation.getByRole('button', { name: 'Agent', exact: true }).click()
    await settings.getByRole('button', { name: 'Re-detect', exact: true }).click()
    const card = settings.getByRole('radio', { name: testCase.cardName, exact: true })
    await expect(card).toBeVisible({ timeout: 120_000 })
    await card.click()
    const dialog = page.getByRole('alertdialog')
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByRole('button', { name: 'Switch', exact: true }).click()
      await expect(dialog).toBeHidden({ timeout: 60_000 })
    }
    await expect(card).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
    await settings.getByRole('button', { name: 'Close settings' }).click()

    await createProject(page, testCase.marker)
    await page.getByRole('textbox', { name: 'Ask anything' }).fill(PROMPT)
    await page.getByRole('button', { name: 'Send message' }).click()

    // The first notebook call promotes the entry into the composer status bar — the surface the user
    // reported missing for both frameworks.
    const notebookButton = page.getByRole('button', { name: 'Open notebook', exact: true })
    await expect(notebookButton).toBeVisible({ timeout: 300_000 })

    // Opening it shows the executed cell and its output (the execution record).
    await notebookButton.click()
    const cells = page.getByTestId('notebook-cell')
    await expect(cells.first()).toBeVisible({ timeout: 60_000 })
    // The cell is created when the call starts; wait for its run to finish before reading it.
    await expect
      .poll(
        async () =>
          (
            await cells
              .first()
              .innerText()
              .catch(() => '')
          ).includes('in flight'),
        {
          timeout: 90_000
        }
      )
      .toBe(false)
    const cellText = await cells.first().innerText()
    expect(cellText.length).toBeGreaterThan(0)
    console.log(`[real-framework] ${testCase.id} notebook cell: ${cellText.replace(/\s+/g, ' ')}`)

    // Attribution: the session document is recorded under the framework that ran it.
    const frameworks = await page.evaluate(async (needle) => {
      const bridge = globalThis as unknown as {
        api: { sessions: { loadAll: () => Promise<{ sessions: unknown[] }> } }
      }
      const result = await bridge.api.sessions.loadAll()
      return result.sessions
        .filter((session) => JSON.stringify(session).includes(needle))
        .map(
          (session) => (session as { agentFrameworkId?: string }).agentFrameworkId ?? 'unrecorded'
        )
    }, PROMPT)
    console.log(`[real-framework] ${testCase.id} attribution: ${JSON.stringify(frameworks)}`)
    expect(frameworks).toEqual([testCase.id])

    // The executed cell is on disk in the session notebook too (the model's own call, not a UI replay).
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
        { id?: string; projectId?: string } | undefined
      if (!session?.id || !session.projectId) return -1
      const state = await bridge.api.notebook.state({
        projectId: session.projectId,
        sessionId: session.id
      })
      return (state.cells ?? []).length
    }, PROMPT)
    console.log(`[real-framework] ${testCase.id} persisted cells: ${executed}`)
    expect(executed).toBeGreaterThan(0)
  })
}
