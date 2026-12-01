import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject, sendPrompt } from './helpers'

// Acceptance for the W0 baseline (§四 "超大 CSV 打开") on a real window, and for the floor label that
// reading depends on.
//
// Two claims are being measured here, and neither can be read off a unit test:
//
//  1. The preview workbench reads at most a 1 MiB window (`PREVIEW_TEXT_MAX_BYTES`) and parses at most
//     `VISIBLE_ROWS + 2` = 102 lines. If that holds, a ~7 MB / 120,000-row file must cost the same as a
//     5-row one. The two are therefore opened in **separate cold windows** (one test each): opening them
//     back to back in one session measures the renderer's lazy chunk being warm the second time, which is
//     a fact about the order, not about the file. Cold-vs-cold is the only like-for-like pair.
//  2. The row label must be a floor when the parse stopped early: `100+ rows`, never `100 rows` for a file
//     that has 120,000. The label gained a one-row existence probe (`f78f44d2a`) and until now only the
//     renderer test asserted it; this is the same sentence on a real window.
//
// The memory half of the baseline (process-tree peak) cannot be read from inside the page: it is sampled
// from outside while this spec runs (see `docs/evidence/2026-12-04-baseline.md` §四, same discipline as
// `scripts/perf/session-memory-sampler.py`).

test.setTimeout(300_000)

const ROWS_VISIBLE = 100
const COLUMNS = 6

const openPreview = async (
  page: import('playwright').Page,
  filename: string
): Promise<{ elapsedMs: number; rows: number }> => {
  const card = page
    .getByRole('button', {
      name: new RegExp(`^Preview generated file ${filename.replace('.', '\\.')}$`)
    })
    .first()
  await expect(card).toBeVisible({ timeout: 60_000 })

  const startedAt = Date.now()
  await card.click()
  const previewCard = page.getByTestId('preview-card')
  await expect(previewCard).toBeVisible({ timeout: 60_000 })
  // "Interactive" is the table the reader is meant to read: its first data row on screen. Waiting for the
  // container alone would time the shell, not the file.
  await expect(previewCard.locator('table tbody tr').first()).toBeVisible({ timeout: 60_000 })
  const elapsedMs = Date.now() - startedAt

  return { elapsedMs, rows: await previewCard.locator('table tbody tr').count() }
}

test('a 5-row CSV opens exactly, and its label carries no floor marker', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'CSV preview small')

  await sendPrompt(page, 'Create a small CSV fixture.', 'Small CSV ready for session', 90_000)
  const small = await openPreview(page, 'small-cohort.csv')
  const previewCard = page.getByTestId('preview-card')
  await expect(previewCard.locator('table tbody tr')).toHaveCount(small.rows)
  await expect(previewCard).toContainText(`${small.rows} rows`)
  await expect(previewCard).toContainText(`${COLUMNS} columns`)
  // A file that fit entirely is reported exactly: the floor marker is only for truncated reads.
  await expect(previewCard).not.toContainText(`${small.rows}+ rows`)
  console.log(
    `[csv] small file (cold): ${small.elapsedMs} ms click→table, ${small.rows} rows, exact label`
  )
})

test('a 120k-row CSV opens in the same shape, and its row label is a floor', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'CSV preview large')

  await sendPrompt(page, 'Create a large CSV fixture.', 'Large CSV ready for session', 180_000)
  const large = await openPreview(page, 'large-cohort.csv')
  const previewCard = page.getByTestId('preview-card')
  await expect(previewCard.locator('table tbody tr')).toHaveCount(ROWS_VISIBLE)
  await expect(previewCard).toContainText(`${ROWS_VISIBLE}+ rows`)
  await expect(previewCard).toContainText(`${COLUMNS} columns`)
  console.log(
    `[csv] large file (cold): ${large.elapsedMs} ms click→table, ${large.rows} rows on screen, ` +
      `label "${ROWS_VISIBLE}+ rows"`
  )
})

// The third point exists to catch the failure mode the first two cannot: a cost that starts following the file
// once the file is much larger than the parse window. It is attached as `source: {kind:'localPath'}` because a
// ~24 MB inline payload is refused by the MCP transport before the app sees it (`MCP error -32000`), which
// measures the fixture, not the preview. Same cold-window rule as the other two.
test('a 360k-row CSV attached from disk opens in the same shape', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'CSV preview huge')

  await sendPrompt(page, 'Create a huge CSV fixture.', 'Huge CSV ready for session', 300_000)
  const huge = await openPreview(page, 'huge-cohort.csv')
  const previewCard = page.getByTestId('preview-card')
  await expect(previewCard.locator('table tbody tr')).toHaveCount(ROWS_VISIBLE)
  await expect(previewCard).toContainText(`${ROWS_VISIBLE}+ rows`)
  await expect(previewCard).toContainText(`${COLUMNS} columns`)
  console.log(
    `[csv] huge file (cold, localPath source): ${huge.elapsedMs} ms click→table, ` +
      `${huge.rows} rows on screen, label "${ROWS_VISIBLE}+ rows"`
  )
})
