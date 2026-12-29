import { expect } from '@playwright/test'
import { test } from '../fixtures/electron-app'

/**
 * Real-window gate for the Settings navigation row height.
 *
 * Measured 2026-12-29: the native settings sidebar and the reference preferences list both use
 * 32px rows, while ours were 28px (docs/evidence/2026-12-29-p2-mature-product-live-benchmark.md,
 * P2-BENCH-2). The rows are now h-8 (32px). This spec reads the rendered height of every nav
 * button in the real window at the app's minimum width.
 */

test('Settings navigation rows render at 32px in the real window', async ({ app }) => {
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
  const nav = settings.getByRole('navigation', { name: 'Settings' })
  await expect(nav).toBeVisible()

  // Every panel entry is an `li > button`; the nav's search field (and its clear affordance) is
  // not a row and must not be measured here.
  const rows = await nav.locator('li > button').evaluateAll((buttons) =>
    buttons.map((button) => ({
      label: (button.textContent ?? '').trim(),
      height: Math.round(button.getBoundingClientRect().height)
    }))
  )

  expect(rows.length).toBeGreaterThan(10)
  const offSpec = rows.filter((row) => row.height !== 32)
  expect(offSpec).toEqual([])

  // The nav list is longer than the rail now that rows are taller; it must scroll inside the
  // dialog rather than push the dialog itself taller.
  const navScrollable = await nav.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1
  )
  expect(navScrollable).toBe(true)

  const captureDir = process.env.PS_CAPTURE_DIR
  if (captureDir) await page.screenshot({ path: `${captureDir}/settings-nav-rows.png` })
})
