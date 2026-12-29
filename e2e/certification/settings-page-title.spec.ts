import { expect } from '@playwright/test'
import { test } from '../fixtures/electron-app'

/**
 * Real-window gate for the Settings page-level title.
 *
 * Measured 2026-12-29: the native settings pane carries a 26px in-content title above the rows,
 * while ours only had the panel name at 14px inside the 56px header bar
 * (docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md, P2-BENCH-3). Now the header bar
 * reads "Settings" and the panel name is a 22px sticky title at the top of the content column; the
 * five cards that used to repeat their own name (Knowledge, Credentials, Goals, Memory, Token usage)
 * lead with their description instead.
 */

test('Settings shows the panel name as a 22px page title in the content area', async ({ app }) => {
  test.setTimeout(180_000)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  await app.setMainWindowSize({ width: 1100, height: 800 })

  await page
    .getByRole('button', { name: /^(Model settings|Settings)$/ })
    .first()
    .click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible()

  const title = settings.locator('[data-slot="settings-page-title"]')
  const measure = async (): Promise<{ text: string; fontSize: string; position: string }> =>
    title.evaluate((element) => {
      const heading = element.querySelector('h2') ?? element
      const style = getComputedStyle(heading)
      return {
        text: (element.textContent ?? '').trim(),
        fontSize: style.fontSize,
        position: getComputedStyle(element).position
      }
    })

  // Default panel (Model): 22px sticky title, header bar reads "Settings".
  await expect(title).toHaveText('Model')
  const model = await measure()
  expect(model.fontSize).toBe('22px')
  expect(model.position).toBe('sticky')
  await expect(settings.getByRole('heading', { level: 2, name: 'Settings' }).first()).toBeVisible()

  // Switching panels moves the title; the cards that used to repeat their own name no longer do.
  const nav = settings.getByRole('navigation', { name: 'Settings' })
  for (const label of ['Knowledge', 'Credentials', 'Goals and readings', 'Memory', 'Token usage']) {
    await nav.getByRole('button', { name: label, exact: true }).click()
    await expect(title).toHaveText(label)
    const duplicates = await settings
      .locator('[data-slot="settings-content-scroll"] h2')
      .evaluateAll(
        (headings, name) =>
          headings
            .filter((heading) => !heading.closest('[data-slot="settings-page-title"]'))
            .filter((heading) => (heading.textContent ?? '').trim() === name).length,
        label
      )
    expect(duplicates, `${label} card must not repeat its page title`).toBe(0)
  }

  // A sub-view swaps the page title for the breadcrumb in the header bar.
  await nav.getByRole('button', { name: 'Model', exact: true }).click()
  await expect(title).toHaveText('Model')
  await settings.getByRole('button', { name: 'Add provider' }).click()
  await expect(title).toHaveCount(0)

  await nav.getByRole('button', { name: 'Knowledge', exact: true }).click()
  await expect(title).toHaveText('Knowledge')

  const captureDir = process.env.PS_CAPTURE_DIR
  if (captureDir) await page.screenshot({ path: `${captureDir}/settings-page-title-knowledge.png` })
})
