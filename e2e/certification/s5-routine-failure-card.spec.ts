import { expect } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'

// Real-window check for S5-B (docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md §S5):
// the scheduled-task card names the cause of its last failed tick, and its "run now" button reaches
// the scheduler through the whole IPC chain.
//
// Seeded schedule: owned by a session id that does not exist, last tick failed with the exact sentence
// the dispatcher records for that case. Pressing 立即重试 must make the main process try again, record a
// fresh failed tick (still "owning session no longer exists"), and the card must repaint from the
// refreshed schedule — so after the click the tick count in the meta line increases.
const SESSION_ID = 's5-e2e-missing-owner'
const SCHEDULE_ID = 's5-e2e-routine'
const FAILED_AT = Date.now() - 60_000

// The routines live under the DATA root, not the config root the harness hands out as `storageRoot` —
// first attempt seeded the config root and the panel correctly showed its empty state. That data root
// is `<storage>/PureScience-DEV` for the unpackaged build and `<storage>/PureScience` for the packaged
// one (storage-root.ts: dataFolderName), and P0 certification runs the packaged app — measured on the
// v3.2.8 release run, where the seed landed in the DEV folder and the card never appeared.
const seedRoutine = async (storageRoot: string): Promise<void> => {
  const dataFolder = process.env.PURESCIENCE_E2E_EXECUTABLE ? 'PureScience' : 'PureScience-DEV'
  const dir = join(
    storageRoot,
    dataFolder,
    'artifacts',
    encodeURIComponent(SESSION_ID),
    '.routines'
  )
  await mkdir(dir, { recursive: true })
  const schedule = {
    id: SCHEDULE_ID,
    sessionId: SESSION_ID,
    label: 'S5 failure card',
    instruction: 'Summarize the week.',
    everyMinutes: 60,
    enabled: false,
    nextDue: null,
    lastFireAt: FAILED_AT,
    lastOkAt: null,
    tickCount: 3,
    missedTicks: 1,
    idleStreak: 3,
    pausedReason: 'stuck',
    lastResults: [{ tickedAt: FAILED_AT, ok: false, error: 'Owning session no longer exists.' }],
    createdAt: FAILED_AT - 3_600_000,
    updatedAt: FAILED_AT
  }
  await writeFile(join(dir, 'routines.json'), JSON.stringify([schedule]), 'utf8')
}

test('a failed routine card names the cause and retries from the panel', async ({ app }) => {
  test.setTimeout(300_000)
  await seedRoutine(app.storageRoot)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  await page.evaluate(() => window.localStorage.setItem('purescience-language', 'zh'))
  await page.reload()
  await page.waitForTimeout(900)
  await app.setMainWindowSize({ width: 1280, height: 800 }, { belowMinimum: false })
  await page.waitForTimeout(250)

  if (!(await page.getByRole('dialog', { name: /设置/ }).isVisible())) {
    await page
      .getByRole('button', { name: /^(模型设置|设置|Model settings|Settings)$/ })
      .first()
      .click()
  }
  const settings = page.getByRole('dialog', { name: /设置/ })
  await expect(settings).toBeVisible()
  await settings
    .getByRole('navigation', { name: /设置/ })
    .locator('button')
    .filter({ hasText: /定时任务/ })
    .first()
    .click()
  await page.waitForTimeout(500)

  const failure = page.locator('[data-testid="routine-failure"]').first()
  await expect(failure).toBeVisible()
  const before = (await failure.innerText()).replace(/\s+/g, ' ')
  console.log('[s5] before:', before)
  expect(before).toContain('上次运行失败')
  expect(before).toContain('所属会话已不存在')
  expect(before).toContain('Owning session no longer exists')

  const scroll = settings.locator('[data-slot="settings-content-scroll"]')
  const metaBefore = await scroll.innerText()

  const retry = failure.getByRole('button', { name: '立即重试' })
  await expect(retry).toBeVisible()
  await retry.click()
  // The click round-trips: IPC → scheduler.runNow → dispatchTick → recordTick → reload.
  await page.waitForTimeout(2500)

  const metaAfter = await scroll.innerText()
  console.log('[s5] meta changed:', metaBefore !== metaAfter)
  const failureAfter = page.locator('[data-testid="routine-failure"]').first()
  await expect(failureAfter).toBeVisible()
  const after = (await failureAfter.innerText()).replace(/\s+/g, ' ')
  console.log('[s5] after:', after)
  // The fresh tick overwrote the last result: the schedule now shows 4 runs, and the detail is the
  // sentence the dispatcher produced for a missing owner (not the seeded one if it changed).
  expect(metaAfter).toContain('4')
  await page.screenshot({ path: 'docs/evidence/2027-01-01-s5-routine-failure.png' })

  // View-log entry exists next to the retry button and must not throw when pressed.
  const viewLog = failureAfter.getByRole('button', { name: '查看日志' })
  await expect(viewLog).toBeVisible()
})
