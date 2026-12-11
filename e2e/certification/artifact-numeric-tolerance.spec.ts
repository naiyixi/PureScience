import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'

import { test } from '../fixtures/electron-app'
import { createProject, receiptText, sendPrompt } from './helpers'

// Acceptance for P10-余（数值容差的可达性）: before this existed, the engine could compare two numeric
// files within a declared tolerance, but nothing in the product could ever ask it to — `numeric` was
// unreachable from the window, so every shipped comparison was a byte comparison.
//
// What this pins, in the order a reader would ask:
//   1. the declaration is made IN the window (mode + tolerance inputs), not defaulted by the app;
//   2. the folder the person picked is listed by the main process and compared file by file, with the
//      same name as the recorded Version — so the comparison is about that Version's output;
//   3. `within-tolerance` is a distinct word from `identical`, and the largest deviation is on screen;
//   4. tightening the same run to a zero tolerance turns the same pair into `content differs` — the
//      number came from the declaration, not from the file being "close enough" by luck.
//
// 300 s: the fixture has to produce the artifact first (a real MCP write through the app's own artifact
// server); nothing here re-executes a recipe, because the point is the comparison against a folder the
// person produced elsewhere.
test.setTimeout(420_000)

// Every value is written with the same width, and the moved one keeps its width too: a byte-length
// difference would be reported as `size differs` before any numeric comparison could run, which would
// measure the comparator's size guard instead of its tolerance.
const RECORDED = [
  '12.5000000',
  '3.2500000',
  '0.1250000',
  '48.0000000',
  '7.0625000',
  '99.5000000',
  '2.5000000',
  '16.0000000'
]
// One value moved by ~2e-9 relative: inside a declared relative tolerance of 1e-6, outside a zero one.
const RERUN_INDEX = 3
const RERUN = [...RECORDED.slice(0, RERUN_INDEX), '47.9999999', ...RECORDED.slice(RERUN_INDEX + 1)]

test('the window grades numbers against a tolerance the person declares, not one the app guesses', async ({
  app
}, testInfo) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'Numeric tolerance')

  await sendPrompt(page, 'Write a numeric series.', 'Numeric series ready for session', 90_000)
  const receipt = await receiptText(page.getByText(/^Numeric series ready for session /))
  const identity = receipt.match(
    /^Numeric series ready for session ([^,]+), artifact ([^,]+), version ([^.]+), (\d+) bytes\.$/
  )
  if (!identity) throw new Error(`Invalid numeric series receipt: ${receipt}`)

  // The re-run: a folder this machine produced, with the same file name and one number moved.
  const rerunDir = testInfo.outputPath('re-run')
  await mkdir(rerunDir, { recursive: true })
  await writeFile(join(rerunDir, 'numeric-series.csv'), `${RERUN.join('\n')}\n`, 'utf8')

  // The preview card -> provenance -> the Replay tab, which is where grading lives.
  // The card's accessible name is the sentence the app itself writes; the dot is a literal in it, so the
  // matcher is a RegExp (a string matcher here would look for a backslash that is not in the name).
  await page
    .getByRole('button', { name: /^Preview generated file numeric-series\.csv$/ })
    .first()
    .click()
  const trailingEntry = page.getByRole('button', { name: /^Open Provenance for / })
  const actionsMenu = page.getByRole('button', { name: /^File actions for / })
  await expect(trailingEntry.or(actionsMenu).first()).toBeVisible()
  if ((await trailingEntry.count()) > 0) {
    await trailingEntry.first().click()
  } else {
    await actionsMenu.first().click()
    await page.getByRole('menuitem', { name: 'Provenance', exact: true }).click()
  }

  const panel = page.getByTestId('artifact-provenance')
  await expect(panel).toBeVisible()
  await panel.getByRole('tab', { name: 'Replay', exact: true }).click()

  // 1. The declaration is made here: numbers, with a relative tolerance of 1e-6.
  await expect(panel.getByTestId('artifact-comparison')).toBeVisible()
  await panel.getByTestId('artifact-comparison-mode-numeric').click()
  await expect(panel.getByTestId('artifact-comparison-relative')).toBeVisible()
  await panel.getByTestId('artifact-comparison-relative').fill('0.000001')
  await panel.getByTestId('artifact-comparison-absolute').fill('0')

  // 2. The folder comes from the (stubbed) native picker; the listing is the main process's.
  await app.stubOpenDirectory(rerunDir)
  await panel.getByTestId('artifact-comparison-directory').click()
  await expect(panel.getByTestId('artifact-comparison-directory-hint')).toContainText('re-run')

  // 3. Grade: within tolerance, and the largest deviation is named.
  await panel.getByTestId('artifact-grade-run').click()
  const fileLine = panel.getByTestId('artifact-grade-file').first()
  await expect(fileLine).toHaveAttribute('data-outcome', 'within-tolerance', { timeout: 120_000 })
  await expect(fileLine).toContainText('numeric-series.csv')
  await expect(fileLine).toContainText('within tolerance')
  await expect(fileLine).not.toContainText('identical')
  await expect(fileLine).toContainText(`largest deviation at #${RERUN_INDEX}`)

  // 4. The same pair with a zero tolerance is a mismatch — the word came from the declaration.
  await panel.getByTestId('artifact-comparison-relative').fill('0')
  await panel.getByTestId('artifact-grade-run').click()
  await expect(panel.getByTestId('artifact-grade-file').first()).toHaveAttribute(
    'data-outcome',
    'content-mismatch',
    { timeout: 120_000 }
  )
  await expect(panel.getByTestId('artifact-grade-file').first()).toContainText('content differs')
  await expect(panel.getByTestId('artifact-grade-file').first()).toContainText(
    `largest deviation at #${RERUN_INDEX}`
  )

  // 5. The re-run is evidence, not a transient reading: a full package carries the folder the person
  //    picked instead of claiming its outputs were unavailable. Before P11-R2a the exporter had the
  //    note and the input, and no production caller supplied the files — every full package said
  //    `reproduction-outputs-unavailable` while the check beside it had just read them.
  const destination = join(await app.createTestDirectory('reproduction-outputs'), 'numeric.science')
  const exported = await page.evaluate(
    async ({ versionId, destinationPath }) => {
      const { api } = globalThis as unknown as {
        api: {
          sessions: {
            loadAll: () => Promise<unknown>
            exportPackage: (request: {
              projectId: string
              sessionId: string
              mode: 'essential' | 'full'
              destinationPath?: string
            }) => Promise<
              | { ok: true; path: string; bytes: number; notes: readonly string[] }
              | { ok: false; error: string }
            >
          }
        }
      }
      const raw = await api.sessions.loadAll()
      const sessions = (
        Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
      ) as Array<{ id: string; title?: string; projectId?: string }>
      const session = sessions.find((candidate) =>
        (candidate.title ?? '').includes('numeric series')
      )
      if (!session) return { found: false as const, count: sessions.length }
      return {
        found: true as const,
        versionId,
        result: await api.sessions.exportPackage({
          projectId: session.projectId ?? '',
          sessionId: session.id,
          mode: 'full',
          destinationPath
        })
      }
    },
    { versionId: identity[3], destinationPath: destination }
  )
  expect(exported.found).toBe(true)
  if (!exported.found) return
  expect(exported.result.ok).toBe(true)
  if (!exported.result.ok) return
  expect(exported.result.notes).not.toContain('reproduction-outputs-unavailable')

  const entries = unzipSync(new Uint8Array(readFileSync(destination)))
  const carried = entries[`reproduction/${identity[3]}/numeric-series.csv`]
  expect(carried).toBeDefined()
  expect(carried ? strFromU8(carried) : '').toBe(`${RERUN.join('\n')}\n`)
  const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as { notes: string[] }
  expect(manifest.notes).not.toContain('reproduction-outputs-unavailable')
  console.log(
    `[p11-r2a] package carries reproduction/${identity[3]}/numeric-series.csv ` +
      `(${carried?.byteLength ?? 0} bytes), notes=${JSON.stringify(manifest.notes)}`
  )
})
