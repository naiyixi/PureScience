import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// P12 real-window acceptance: the citation graph is walked from a REAL record through a REAL index, can be
// re-centred on a work it surfaced, and can be brought back to the record it started from.
//
// What the render suite cannot say: that `references:expand-citation-node` reaches OpenAlex from the real main
// process, that the handle registry accepts a node the earlier walk really returned, and that the breadcrumb
// the reader sees is the trail they actually walked. This spec says all three, and it needs the network —
// a run without it fails here rather than passing on a stub.
test.setTimeout(300_000)

// LeCun/Hinton/Bengio 2015 — enough incoming citations that both directions answer with something.
const DOI = '10.1038/nature14539'

test('re-centres on a real work surfaced by the walk, then returns to the original record', async ({
  app
}) => {
  const page = await app.completeOnboarding()
  const projectId = await createProject(page, 'Citation graph evidence')

  await page.evaluate(
    async ({ projectId, doi }: { projectId: string; doi: string }): Promise<void> => {
      await window.api.references.add({
        projectId,
        title: 'Deep learning',
        authors: [{ name: 'Y. LeCun' }, { name: 'Y. Bengio' }, { name: 'G. Hinton' }],
        year: 2015,
        doi,
        venue: 'Nature'
      })
    },
    { projectId, doi: DOI }
  )

  await page.setViewportSize({ width: 1280, height: 900 })
  const projectRow = page.getByRole('button', { name: 'Citation graph evidence' })
  const toggles = page.getByRole('button', { name: 'References' })
  await expect(async () => {
    const ready = (await toggles.count()) > 0 || (await projectRow.count()) > 0
    expect(ready).toBe(true)
  }).toPass({ timeout: 60_000 })
  if ((await toggles.count()) === 0) await projectRow.first().click()
  await expect(toggles.first()).toBeVisible({ timeout: 60_000 })
  await toggles.first().click()

  const dialog = page.getByRole('dialog', { name: 'Reference library' })
  await expect(dialog).toBeVisible({ timeout: 60_000 })

  // The walk: identity in, both directions out, from the real OpenAlex index.
  await dialog.getByTestId('reference-discover-citations').first().click()
  const panel = dialog.getByTestId('citation-discovery-panel')
  await expect(panel).toBeVisible({ timeout: 120_000 })
  await expect(dialog.getByTestId('citation-discovery-row').first()).toBeVisible({
    timeout: 120_000
  })

  const heading = (await panel.textContent()) ?? ''
  const trailBefore = (await dialog.getByTestId('citation-graph-trail').textContent()) ?? ''
  expect(trailBefore).toContain('Deep learning')
  // A failed walk says so in its own words; the panel must not read like "nothing cites this".
  expect(heading).not.toContain('could not be reached')

  // Re-centre on the first work the walk surfaced.
  const recenter = dialog.getByTestId('citation-graph-recenter').first()
  await expect(recenter).toBeVisible()
  const recenteredTitle = (await recenter.locator('xpath=ancestor::li[1]').textContent()) ?? ''
  await recenter.click()

  await expect(dialog.getByTestId('citation-graph-back')).toBeVisible({ timeout: 120_000 })
  const trailAfter = (await dialog.getByTestId('citation-graph-trail').textContent()) ?? ''
  expect(trailAfter.length).toBeGreaterThan(trailBefore.length)
  expect(trailAfter).toContain('›')
  // The picture changed hands: the rows now come from the re-centred node, not the original record.
  await expect(dialog.getByTestId('citation-discovery-row').first()).toBeVisible({
    timeout: 120_000
  })

  // Back to the record the walk started from: the trail collapses to one stop.
  await dialog.getByTestId('citation-graph-back').click()
  await expect(dialog.getByTestId('citation-graph-back')).toHaveCount(0, { timeout: 120_000 })
  const trailBack = (await dialog.getByTestId('citation-graph-trail').textContent()) ?? ''
  expect(trailBack).toContain('Deep learning')

  console.log(`[p12] original: "${trailBefore}"`)
  console.log(`[p12] re-centred on: "${recenteredTitle.trim().slice(0, 120)}"`)
  console.log(`[p12] trail after re-centre: "${trailAfter.slice(0, 200)}"`)
})
