import { expect, type Page } from '@playwright/test'
import { test } from '../fixtures/electron-app'

/**
 * Real-window gate for the Home project list filter and sort controls.
 *
 * Measured 2026-12-29 against the reference home list, which has an in-page filter and an order
 * control while ours had neither (docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md,
 * P2-BENCH-1). This spec drives the real window at the app's minimum width:
 *   - creates three projects through the New project dialog, returning Home between them,
 *   - the default order is most-recent-activity first (the last created project leads),
 *   - typing narrows the list, clearing restores it,
 *   - an unmatched query prints the query and shows no rows,
 *   - the order select sorts by name both ways, case-insensitively.
 */

const createProject = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  await page.getByRole('button', { name: 'All projects', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
}

test('Home project list filters by text and sorts by name in the real window', async ({ app }) => {
  test.setTimeout(180_000)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  await app.setMainWindowSize({ width: 1100, height: 800 })

  await createProject(page, 'Zeta bench')
  await createProject(page, 'Beta analysis')
  await createProject(page, 'alpha notes')

  const names = page.getByTestId('home-project-name')
  const query = page.getByLabel('Filter projects…')
  const sort = page.getByTestId('home-projects-sort')

  // Default order is the activity order: the most recently created project leads.
  await expect(names).toHaveText(['alpha notes', 'Beta analysis', 'Zeta bench'])
  await expect(sort).toHaveValue('activity')

  await query.fill('beta')
  await expect(names).toHaveText(['Beta analysis'])

  await query.fill('')
  await expect(names).toHaveText(['alpha notes', 'Beta analysis', 'Zeta bench'])

  await query.fill('zzz')
  await expect(names).toHaveCount(0)
  await expect(page.getByTestId('home-projects-no-match')).toContainText('zzz')

  await query.fill('')
  await sort.selectOption('name-asc')
  // Case-insensitive: "alpha notes" leads although 'a' sorts after 'B' in code units.
  await expect(names).toHaveText(['alpha notes', 'Beta analysis', 'Zeta bench'])

  // Evidence capture for the benchmark record only (never writes during normal runs).
  const captureDir = process.env.PS_CAPTURE_DIR
  if (captureDir) await page.screenshot({ path: `${captureDir}/home-projects-filter-sort.png` })

  await sort.selectOption('name-desc')
  await expect(names).toHaveText(['Zeta bench', 'Beta analysis', 'alpha notes'])

  await sort.selectOption('activity')
  await expect(names).toHaveText(['alpha notes', 'Beta analysis', 'Zeta bench'])
})
