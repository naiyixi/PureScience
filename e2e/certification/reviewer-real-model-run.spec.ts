import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// The last open cell of `docs/evidence/2026-12-25-v3.2.5-fixes.md` §6: a review that actually reaches a
// conclusion with a REAL model. The two existing reviewer specs plant rows or use the fake agent, so
// neither measures the failure the user reported (a Review row stuck `running` for hours, or the
// reviewer stopping without submitting findings).
//
// Here: real DeepSeek model, real Hermes framework (the path the field review took), one real turn, then
// a manual review through the app's own channel; the reading is the Review row's lifecycle turning
// `complete` with its verdict, plus the elapsed time. Auto-review stays off so nothing races the
// manual run.
//
// Real model, no stub: skips loudly without DEEPSEEK_API_KEY.
//
//   set -a; . ~/.hermes/.env; set +a
//   npx playwright test e2e/certification/reviewer-real-model-run.spec.ts --workers=1

const API_KEY = process.env.DEEPSEEK_API_KEY
const BASE_URL = process.env.PURESCIENCE_E2E_REAL_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.PURESCIENCE_E2E_REAL_MODEL ?? 'deepseek-chat'

test.skip(
  API_KEY === undefined || API_KEY.length === 0,
  'No DEEPSEEK_API_KEY in the environment — a real-model reviewer reading cannot be faked, so this run is skipped rather than stubbed.'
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

// No tool call here: this spec is about the reviewer reaching a conclusion, not about the notebook. A
// plain answer round is the shortest real turn the reviewer can audit.
const PROMPT = '请只回复一个数字：2。'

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

type SessionLike = {
  id?: string
  projectId?: string
  messages?: Array<{ id?: string; role?: string }>
}

test.setTimeout(1_500_000)

test('a real-model turn is reviewed to a conclusion by the real reviewer', async ({ app }) => {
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
      await bridge.api.settings.setBuiltinAgent({ enabled: false, percent: 0 })
      await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
    },
    { baseUrl: BASE_URL, model: MODEL, key: API_KEY!, providerName: 'Electron E2E provider' }
  )

  // Switch to Hermes through Settings → Agent (the framework the field review ran on).
  const settingsButton = page.getByRole('button', { name: 'Settings' }).first()
  await expect(settingsButton).toBeVisible({ timeout: 120_000 })
  await settingsButton.click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible({ timeout: 30_000 })
  const navigation = settings.getByRole('navigation', { name: 'Settings' })
  await navigation.getByRole('button', { name: 'Agent', exact: true }).click()
  await settings.getByRole('button', { name: 'Re-detect', exact: true }).click()
  const card = settings.getByRole('radio', { name: 'Use Hermes', exact: true })
  await expect(card).toBeVisible({ timeout: 120_000 })
  await card.click()
  const dialog = page.getByRole('alertdialog')
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole('button', { name: 'Switch', exact: true }).click()
    await expect(dialog).toBeHidden({ timeout: 60_000 })
  }
  await expect(card).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 })
  await settings.getByRole('button', { name: 'Close settings' }).click()

  await createProject(page, 'Reviewer real-model run')
  await page.getByRole('textbox', { name: 'Ask anything' }).fill(PROMPT)
  await page.getByRole('button', { name: 'Send message' }).click()

  const answerBody = page.locator('[data-slot="assistant-message-body"]').last()
  await expect(answerBody).toHaveText(/\S/, { timeout: 600_000 })
  await expect
    .poll(
      async () =>
        await page
          .locator('[data-perf="composer-send"]')
          .first()
          .isVisible()
          .catch(() => false),
      { timeout: 600_000, intervals: [2_000] }
    )
    .toBe(true)
  console.log(
    `[reviewer-real] turn answer: ${(((await answerBody.innerText()) ?? '') as string).replace(/\s+/g, ' ').slice(0, 120)}`
  )

  const target = await page.evaluate(async (marker) => {
    const bridge = globalThis as unknown as {
      api: { sessions: { loadAll: () => Promise<{ sessions: unknown[] }> } }
    }
    const result = await bridge.api.sessions.loadAll()
    const session = result.sessions.find((item) => JSON.stringify(item).includes(marker)) as
      SessionLike | undefined
    const messages = session?.messages ?? []
    const lastAgent = [...messages].reverse().find((message) => message.role === 'agent')
    return {
      sessionId: session?.id ?? '',
      projectId: session?.projectId ?? '',
      turnMessageId: lastAgent?.id ?? ''
    }
  }, PROMPT)
  console.log(`[reviewer-real] target: ${JSON.stringify(target)}`)
  expect(target.sessionId).not.toBe('')
  expect(target.turnMessageId).not.toBe('')

  const startedAt = Date.now()
  // A review can already be in flight: the turn that just ended may have started its own auto review
  // (measured: this spec's manual call answered `already-in-flight`). Follow whichever review the
  // session has, and only ask for one when there is none.
  const existing = await page.evaluate(
    async ({ projectId, appSessionId }) => {
      const bridge = globalThis as unknown as {
        api: {
          reviewer: {
            getForSession: (request: {
              projectId: string
              appSessionId: string
            }) => Promise<Array<{ lifecycle?: string }>>
          }
        }
      }
      const reviews = await bridge.api.reviewer.getForSession({ projectId, appSessionId })
      return reviews.map((review) => review.lifecycle ?? 'unknown')
    },
    { projectId: target.projectId, appSessionId: target.sessionId }
  )
  console.log(`[reviewer-real] existing reviews: ${JSON.stringify(existing)}`)
  if (existing.length === 0) {
    const started = await page.evaluate(
      async ({ request }) => {
        const bridge = globalThis as unknown as {
          api: {
            reviewer: { run: (payload: unknown) => Promise<{ started?: boolean; reason?: string }> }
          }
        }
        return await bridge.api.reviewer.run(request)
      },
      { request: { ...target, mainSessionId: target.sessionId, model: MODEL, origin: 'manual' } }
    )
    console.log(`[reviewer-real] run result: ${JSON.stringify(started)}`)
    expect(started.started).toBe(true)
  }

  await expect
    .poll(
      async () =>
        page.evaluate(
          async ({ projectId, appSessionId }) => {
            const bridge = globalThis as unknown as {
              api: {
                reviewer: {
                  getForSession: (request: { projectId: string; appSessionId: string }) => Promise<
                    Array<{
                      lifecycle?: string
                      outcome?: string | null
                      errorMessage?: string
                      checks?: unknown[]
                      stale?: boolean
                    }>
                  >
                }
              }
            }
            const reviews = await bridge.api.reviewer.getForSession({ projectId, appSessionId })
            const latest = reviews[0]
            if (!latest) return 'none'
            const detail = `${latest.lifecycle}|${latest.outcome ?? '-'}|${latest.checks?.length ?? 0}|${(latest.errorMessage ?? '').slice(0, 160)}`
            return detail
          },
          { projectId: target.projectId, appSessionId: target.sessionId }
        ),
      { timeout: 900_000, intervals: [5_000] }
    )
    .toMatch(/^(complete|error)\|/)

  const outcome = await page.evaluate(
    async ({ projectId, appSessionId }) => {
      const bridge = globalThis as unknown as {
        api: {
          reviewer: {
            getForSession: (request: { projectId: string; appSessionId: string }) => Promise<
              Array<{
                lifecycle?: string
                outcome?: string | null
                errorMessage?: string
                checks?: unknown[]
                reviewerLog?: unknown[]
              }>
            >
          }
        }
      }
      const reviews = await bridge.api.reviewer.getForSession({ projectId, appSessionId })
      const latest = reviews[0]
      return {
        lifecycle: latest?.lifecycle ?? 'none',
        outcome: latest?.outcome ?? null,
        errorMessage: (latest?.errorMessage ?? '').slice(0, 200),
        checks: latest?.checks?.length ?? 0,
        logEntries: latest?.reviewerLog?.length ?? 0
      }
    },
    { projectId: target.projectId, appSessionId: target.sessionId }
  )
  const seconds = Math.round((Date.now() - startedAt) / 1000)
  console.log(`[reviewer-real] review finished in ${seconds}s: ${JSON.stringify(outcome)}`)
  expect(outcome.lifecycle).toBe('complete')
})
