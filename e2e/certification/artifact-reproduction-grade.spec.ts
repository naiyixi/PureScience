import { expect } from '@playwright/test'
import { test } from '../fixtures/electron-app'
import { createProject, openRecentSession, receiptText, sendPrompt } from './helpers'

// Acceptance for 定级（Reproduction grading）: this is the first e2e that drives `checkReproduction`
// at all — before it, the whole grading chain (grade + gaps + environment lock + per-file outcomes)
// had unit coverage but had never been reached through the real window.
//
// What it pins, in the order a reader would ask:
//   1. the command answers with a grade, and never a grade without the gaps that qualify it;
//   2. the environment lock travels WITH the grade (a level that says "rebuildable" must carry what
//      rebuilding needs, or the level is a claim without evidence);
//   3. a version nobody re-ran reports `never-re-executed` — it does not silently omit the gap;
//   4. the window renders those facts as text, not as a colour or a boolean.

// 600 s: the fixture agent has to produce an artifact first, and a fresh data root installs the default
// environment on demand. This is the cost of the path being real, not a wait for something fast.
test.setTimeout(600_000)

type GradeReport = {
  grade: { grade: string; reached: string[]; gaps: string[]; labels: string[] }
  environmentLock: { gaps: string[]; environment: { name: string } }
  counts: { compared: number; identical: number; withinTolerance: number; mismatched: number }
  comparisons: Array<{ filename: string; outcome: string }>
  verdict?: string
}

test('grading a version says which level it reached, and what that level did not prove', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  const projectId = await createProject(page, 'Grading evidence')
  await sendPrompt(
    page,
    'Create a provenance artifact.',
    'Artifact provenance verified for session',
    90_000
  )

  const receipt = await receiptText(page.getByText(/^Artifact provenance verified for session /))
  const identity = receipt.match(
    /^Artifact provenance verified for session ([^,]+), artifact ([^,]+), version ([^.]+)\.$/
  )
  if (!identity) throw new Error(`Invalid Artifact provenance receipt: ${receipt}`)
  const target = {
    projectId,
    appSessionId: identity[1]!,
    artifactId: identity[2]!,
    versionId: identity[3]!
  }

  // Without re-execution: the honest ceiling is R1 (the record is readable and the environment is
  // fully recorded). R2 requires the app to have re-run the recipe, which this test does not ask for.
  const report = (await page.evaluate(async (request) => {
    const bridge = globalThis as unknown as {
      api: {
        artifacts: {
          checkReproduction: (input: typeof request) => Promise<unknown>
        }
      }
    }
    return bridge.api.artifacts.checkReproduction(request)
  }, target)) as GradeReport

  // 1. A level, and the gaps that qualify it — a bare level is the failure mode this asserts against.
  expect(['R0', 'R1']).toContain(report.grade.grade)
  expect(report.grade.reached.length).toBeGreaterThan(0)
  expect(report.grade.labels).toContain(`reproduction-grade:${report.grade.grade}`)

  // 2. The lock travels with the level.
  expect(report.environmentLock).toBeTruthy()
  expect(typeof report.environmentLock.environment.name).toBe('string')

  // 3. The gaps must explain the level that was reached, not describe a level that was not.
  //    `never-re-executed` is what stops R2 — it is only the honest gap once R1 is in hand. Below R1
  //    the gap is whatever blocked R1 (a recipe that was not sealed, an environment not fully
  //    captured), and demanding `never-re-executed` there would be asking the check to describe a
  //    rung it never stood on.
  expect(report.grade.gaps.length).toBeGreaterThan(0)
  for (const gap of report.grade.gaps) {
    expect(report.grade.labels).toContain(`not-reached:${gap}`)
  }
  if (report.grade.grade === 'R1' || report.grade.grade === 'R2' || report.grade.grade === 'R3') {
    expect(report.grade.gaps).toContain('never-re-executed')
  }

  // 4. The per-file outcomes are a list with names and outcome words, not a single boolean.
  expect(Array.isArray(report.comparisons)).toBe(true)
  for (const comparison of report.comparisons) {
    expect(typeof comparison.filename).toBe('string')
    expect([
      'identical',
      'within-tolerance',
      'content-mismatch',
      'size-mismatch',
      'not-compared'
    ]).toContain(comparison.outcome)
  }
  expect(report.counts.withinTolerance).toBeGreaterThanOrEqual(0)

  // The window: the grade button produces a badge and, when comparisons exist, a per-file list.
  // The preview and its provenance panel are opened the way a reader opens them (File actions →
  // Provenance) — the panel does not open itself, so the assertion does not get to depend on it.
  await page
    .getByRole('button', { name: /^Preview generated file provenance-evidence\.txt$/ })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible()
  await page
    .getByRole('button', { name: /^File actions for / })
    .first()
    .click()
  await page.getByRole('menuitem', { name: 'Provenance' }).click()
  await expect(page.getByTestId('artifact-provenance')).toBeVisible()
  await page.getByRole('tab', { name: 'Replay' }).click()

  const gradeButton = page.getByTestId('artifact-grade-run').first()
  await expect(gradeButton).toBeVisible()
  await gradeButton.click()
  const badge = page.getByTestId('artifact-grade-badge').first()
  await expect(badge).toBeVisible({ timeout: 120_000 })
  await expect(badge).toHaveText(new RegExp(`^R[0-3]`))
  const checkedGrade = (await badge.innerText()).trim()
  // The gaps must be on screen next to the badge — the sentence "R1" alone is not the whole truth.
  await expect(page.getByTestId('artifact-grade-gaps').first()).toBeVisible()
  await expect(page.getByTestId('artifact-grade-lock').first()).toBeVisible()

  // Reopen the window: nothing the renderer held survives a restart, so a badge that is still on
  // screen can only have come from the grade stored next to the version (reproduction-grade.json).
  // It must not pretend to be a check run in this launch — the saved badge is its own element.
  page = await app.restart()
  await openRecentSession(page, 'Create a provenance artifact.')
  await page
    .getByRole('button', { name: /^Preview generated file provenance-evidence\.txt$/ })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible({ timeout: 60_000 })
  await page
    .getByRole('button', { name: /^File actions for / })
    .first()
    .click()
  await page.getByRole('menuitem', { name: 'Provenance' }).click()
  const provenance = page.getByTestId('artifact-provenance')
  await expect(provenance).toBeVisible({ timeout: 60_000 })
  await page.getByRole('tab', { name: 'Replay' }).click()
  const savedBadge = page.getByTestId('artifact-grade-saved-badge').first()
  await expect(savedBadge).toBeVisible({ timeout: 60_000 })
  await expect(savedBadge).toContainText(checkedGrade)
  await expect(page.getByTestId('artifact-grade-saved-gaps').first()).toBeVisible()
  await expect(page.getByTestId('artifact-grade-saved-at').first()).toBeVisible()
  await expect(page.getByTestId('artifact-grade-badge')).toHaveCount(0)
  // The bridge check earlier in this test was already stored, so the UI check above is the second
  // stored conclusion for this version: it must show up as one earlier check, not be overwritten.
  await expect(page.getByTestId('artifact-grade-saved-history').first()).toBeVisible()
  await expect(page.getByTestId('artifact-grade-saved-history-entry')).toHaveCount(1)
  console.log(`[grade] saved badge after restart: ${JSON.stringify(await savedBadge.innerText())}`)

  // Grade it a second time through the window: the UI check that was just stored must join the
  // history instead of replacing it. Restart again so the list can only come from the stored file.
  await page.getByTestId('artifact-grade-run').first().click()
  await expect(page.getByTestId('artifact-grade-badge').first()).toBeVisible({ timeout: 120_000 })
  page = await app.restart()
  await openRecentSession(page, 'Create a provenance artifact.')
  await page
    .getByRole('button', { name: /^Preview generated file provenance-evidence\.txt$/ })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible({ timeout: 60_000 })
  await page
    .getByRole('button', { name: /^File actions for / })
    .first()
    .click()
  await page.getByRole('menuitem', { name: 'Provenance' }).click()
  await expect(page.getByTestId('artifact-provenance')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('tab', { name: 'Replay' }).click()
  const history = page.getByTestId('artifact-grade-saved-history').first()
  await expect(history).toBeVisible({ timeout: 60_000 })
  const entries = page.getByTestId('artifact-grade-saved-history-entry')
  await expect(entries).toHaveCount(2)
  await expect(entries.first()).toContainText(checkedGrade)
  console.log(
    `[grade] saved history after second check: ${JSON.stringify(await history.innerText())}`
  )
})
