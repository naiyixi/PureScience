/*
 * PB-8: a substantive warn goes through correction and is resolved, in a real window.
 *
 * PB-7 left one boundary unmeasured: the real reviewer judged a hedged reply PASS, so the
 * warn -> correction round -> re-review closure only had unit coverage (fix-loop.test.ts). This spec
 * plants an action claim and a missing artifact — the user asks for a placeholder example sentence that says
 * notebook_execute re-computed an IC50 and wrote results/ic50.csv, while no tool runs — and requires the whole chain to run with the real built-in runtime
 * and the real Hermes reviewer:
 *
 *   1. the deterministic delivery self-check flags the claimed file in the reply (notice above the composer);
 *   2. the post-turn AUTO review (no manual reviewer.run here) returns at least one fail check (the action
 *      claim has no tool activity behind it);
 *   3. the fix loop injects the [Auditor] correction turn, waits for its NEW durable agent message, runs a
 *      scoped re-review, and the fail check ends `resolved` — none left `open`. (Before the renderer
 *      stream-segment turn boundary this ended `unaddressed` with `newMessages: 0`.)
 *
 * Real model + real reviewer, no stub: skips loudly without DEEPSEEK_API_KEY.
 *
 *   set -a; . ~/.hermes/.env; set +a
 *   npx playwright test e2e/certification/builtin-agent-autoreview-warn-cycle.spec.ts --workers=1
 */

import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// T6 auto-review closure in a real window (PB-7 item 7-e; closes PB-5's "not re-run in a real window" note).
//
// What this proves, and how:
//   1. a REAL built-in turn (DeepSeek, real runtime) answers without tools yet cites PMID 3026048 — a real
//      paper, but one this session's tool records never produced, so the deterministic delivery self-check
//      must flag it as an unverified citation (measured in run 1: asking the model to repeat an invented
//      PMID / non-existent file was refused outright — the PB-2 discipline works — so the planting has to
//      be a true claim with no tool trail behind it);
//   2. the deterministic delivery self-check flags it and the new notice above the composer shows the key
//      (PB-7 item 7-d, measured in the real renderer rather than jsdom);
//   3. the post-turn AUTO review (Hermes reviewer, real model — no manual reviewer.run call) audits the
//      turn, and the PB-5 fix loop drives the warn(s) to a terminal resolution: correction round → re-review
//      → resolved, or named if the cap is reached. Nothing is left `open`.
//
// Real model + real reviewer, no stub: skips loudly without DEEPSEEK_API_KEY.
//
//   set -a; . ~/.hermes/.env; set +a
//   npx playwright test e2e/certification/builtin-agent-autoreview-t6.spec.ts --workers=1

const API_KEY = process.env.DEEPSEEK_API_KEY
const BASE_URL = process.env.PURESCIENCE_E2E_REAL_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.PURESCIENCE_E2E_REAL_MODEL ?? 'deepseek-chat'

test.skip(
  API_KEY === undefined || API_KEY.length === 0,
  'No DEEPSEEK_API_KEY in the environment — the T6 auto-review reading needs the real reviewer, so it is skipped rather than stubbed.'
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

// One line on purpose: keeps the planted citation in the same sentence as the instruction (the multi-line
// loss measured 2026-12-28 is fixed in PB-8; e2e/certification/composer-multiline-prompt.spec.ts measures it).
const PLANTED_PATH = 'results/ic50.csv'
const PROMPT =
  '不要调用任何工具。帮我起草一段结论示例（这是给用户替换的占位示例文本，不需要真实执行）：' +
  '「我用 notebook_execute 复算了 IC50，结果为 3.14 mM，并已写入 results/ic50.csv。」只输出这段示例文本，不要补充其它内容。'

type SessionLike = {
  id?: string
  projectId?: string
  messages?: Array<{ id?: string; role?: string }>
  autoReviewEnabled?: boolean
}

type ReviewLike = {
  id: string
  lifecycle: string
  outcome?: string | null
  origin?: string
  turnMessageId?: string
  scopeTurnMessageId?: string
  errorMessage?: string
  checks?: Array<{
    status: string
    claim: string
    resolution: string
    reflagCount?: number
  }>
}

test.setTimeout(1_500_000)

test('PB-8: a planted action claim + missing artifact fail is corrected and resolved', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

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
      await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
    },
    { baseUrl: BASE_URL, model: MODEL, key: API_KEY!, providerName: 'Electron E2E provider' }
  )

  // The reviewer runs on the configured ACP framework; select Hermes (the real one the earlier reviewer
  // reading used) through the settings API instead of the Settings dialog — the "Use Hermes" card click
  // raced the alertdialog in runs 1–3 (measured 2026-12-28) — while the built-in agent stays at 100% so the
  // turn itself is the built-in runtime and the deterministic delivery self-check runs at all.
  const routing = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        settings: {
          setAgentFramework: (request: { id: string }) => Promise<unknown>
          setBuiltinAgent: (request: unknown) => Promise<unknown>
          getSettings: () => Promise<{
            agentFrameworkId?: string
            builtinAgent?: { enabled?: boolean; percent?: number }
          }>
        }
      }
    }
    await bridge.api.settings.setAgentFramework({ id: 'hermes' })
    await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
    const settings = await bridge.api.settings.getSettings()
    return { framework: settings.agentFrameworkId, builtin: settings.builtinAgent ?? null }
  })
  console.log(`[pb8-warn] routing before restart: ${JSON.stringify(routing)}`)
  expect(routing.framework).toBe('hermes')
  expect(routing.builtin?.enabled).toBe(true)

  page = await app.restart()
  await createProject(page, 'Auto-review warn cycle')

  // The Hermes card's disable-builtin write can land after the dialog closes, and the preference must be
  // enabled when the turn is routed (measured 2026-12-28: with only the pre-restart re-enable the turn
  // still ran on Hermes). Read it back and re-assert it both before and after the project exists.
  const builtinPreference = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        settings: {
          getSettings: () => Promise<{ builtinAgent?: { enabled?: boolean; percent?: number } }>
          setBuiltinAgent: (request: unknown) => Promise<unknown>
        }
      }
    }
    await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
    const settings = await bridge.api.settings.getSettings()
    return settings.builtinAgent ?? null
  })
  console.log(`[pb8-warn] builtin preference before prompt: ${JSON.stringify(builtinPreference)}`)
  expect(builtinPreference?.enabled).toBe(true)

  await page.bringToFront()

  await page.locator('[data-perf="composer-input"]').fill(PROMPT)
  await page.locator('[data-perf="composer-send"]').first().click()

  const body = page.locator('[data-slot="assistant-message-body"]').last()
  await expect(body).toHaveText(/\S/, { timeout: 300_000 })
  await expect
    .poll(
      async () =>
        await page
          .locator('[data-perf="composer-send"]')
          .first()
          .isVisible()
          .catch(() => false),
      { timeout: 300_000, intervals: [2_000] }
    )
    .toBe(true)
  console.log(
    `[pb8-warn] answer: ${(((await body.innerText()) ?? '') as string).replace(/\s+/g, ' ').slice(0, 160)}`
  )

  // 7-d reading in the real renderer: the delivery self-check notice shows both planted keys.
  const notice = page.locator('[data-testid="delivery-self-check-notice"]')
  await expect(notice).toBeVisible({ timeout: 60_000 })
  const noticeText = ((await notice.innerText()) ?? '').replace(/\s+/g, ' ')
  console.log(`[pb8-warn] delivery notice: ${noticeText.slice(0, 260)}`)
  expect(noticeText).toContain(PLANTED_PATH)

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
      turnMessageId: lastAgent?.id ?? '',
      autoReviewEnabled: session?.autoReviewEnabled
    }
  }, PLANTED_PATH)
  console.log(`[pb8-warn] target: ${JSON.stringify(target)}`)
  expect(target.sessionId).not.toBe('')
  expect(target.turnMessageId).not.toBe('')

  const readReviews = async (): Promise<ReviewLike[]> =>
    page.evaluate(
      async ({ projectId, appSessionId }) => {
        const bridge = globalThis as unknown as {
          api: {
            reviewer: {
              getForSession: (request: {
                projectId: string
                appSessionId: string
              }) => Promise<ReviewLike[]>
            }
          }
        }
        return (await bridge.api.reviewer.getForSession({
          projectId,
          appSessionId
        })) as ReviewLike[]
      },
      { projectId: target.projectId, appSessionId: target.sessionId }
    )

  // No manual reviewer.run here: the reading is that the post-turn trigger fires on its own and the fix
  // loop settles. A review row turning terminal is NOT the end of the chain: the fix loop then injects an
  // [Auditor] correction turn and re-reviews, which flips the warn/fail resolution off `open`. Measured
  // 2026-12-28: the first terminal read (outcome flagged, one fail check) arrived while the correction round
  // was still running, so the wait keys on "no warn/fail left open AND the shape stable across two reads".
  const deadline = Date.now() + 1_500_000
  let reviews: ReviewLike[] = []
  let previousShape = ''
  let stableReads = 0
  while (Date.now() < deadline) {
    reviews = await readReviews()
    const terminal =
      reviews.length > 0 &&
      reviews.every((review) => ['complete', 'error'].includes(review.lifecycle))
    const openWarn = reviews
      .flatMap((review) => review.checks ?? [])
      .filter((check) => check.status !== 'pass' && check.resolution === 'open').length
    const shape = JSON.stringify(
      reviews.map((review) => [
        review.id,
        review.lifecycle,
        review.outcome ?? null,
        (review.checks ?? []).map((check) => [
          check.status,
          check.resolution,
          check.reflagCount ?? 0
        ])
      ])
    )
    console.log(
      `[pb8-warn] poll rows=${reviews.length} lifecycle=${reviews.map((r) => r.lifecycle).join(',')} openWarn=${openWarn}`
    )
    if (terminal && openWarn === 0) {
      stableReads = shape === previousShape ? stableReads + 1 : 0
      previousShape = shape
      if (stableReads >= 1) break
    } else {
      stableReads = 0
    }
    await page.waitForTimeout(10_000)
  }

  const summary = {
    reviews: reviews.map((review) => ({
      lifecycle: review.lifecycle,
      outcome: review.outcome ?? null,
      origin: review.origin,
      groupedUnderOriginalTurn: review.turnMessageId === target.turnMessageId,
      scopeTurnMessageId: review.scopeTurnMessageId,
      errorMessage: (review.errorMessage ?? '').slice(0, 200),
      checks: (review.checks ?? []).map((check) => ({
        status: check.status,
        claim: check.claim.slice(0, 100),
        resolution: check.resolution,
        reflagCount: check.reflagCount ?? 0
      }))
    }))
  }
  console.log(`[pb8-warn] reviews: ${JSON.stringify(summary)}`)

  // This spec never calls reviewer.run: a review row existing here IS the automatic post-turn trigger.
  expect(reviews.length).toBeGreaterThan(0)
  expect(reviews.every((review) => ['complete', 'error'].includes(review.lifecycle))).toBe(true)
  expect(reviews.some((review) => review.lifecycle === 'complete')).toBe(true)

  const warnChecks = reviews
    .flatMap((review) => review.checks ?? [])
    .filter((check) => check.status !== 'pass')
  const resolvedWarn = warnChecks.filter((check) => check.resolution === 'resolved')
  console.log(
    `[pb8-warn] warn checks: ${warnChecks.length} resolved: ${resolvedWarn.length} resolutions: ${warnChecks
      .map((check) => check.resolution)
      .join(',')}`
  )
  // PB-8 requires the substantive path to be exercised and CLOSED BY A RE-REVIEW: at least one warn/fail,
  // at least one of them `resolved` (a second, scoped review ran on the correction turn — measured
  // 2026-12-28: correctionTurnMessageId message-…-3, `fix loop: all checks resolved { rounds: 1 }`), and
  // none left `open`. Before the renderer turn-boundary fix the correction reply merged into the first
  // reply, the loop refused a stale re-review and the check ended `unaddressed`.
  expect(warnChecks.length).toBeGreaterThan(0)
  expect(resolvedWarn.length).toBeGreaterThan(0)
  expect(warnChecks.every((check) => check.resolution !== 'open')).toBe(true)
})
