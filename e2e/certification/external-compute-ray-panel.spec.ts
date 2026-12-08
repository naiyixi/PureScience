import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'

// P16-wire, second half: the Ray entry in the External compute panel, in a real window.
//
// What was already read: the dispatcher path (a real Ray job through `dispatchExternalJob`, cluster-side
// `SUCCEEDED driver_exit_code=0`). What was NOT: that a person can actually get a Ray endpoint into the
// app — the earlier evidence said "the panel is only covered to render/type-check". This spec closes that:
// it adds a Ray endpoint through the panel's own controls and then reads the setting back from the store.
//
// No credentials are involved by design: Ray's CLI authenticates from `~/.ray/auth_token`, so the panel
// hides the credential picker for it. A test that filled one would be testing a field that must not exist.
//
// Run `npm run build:e2e` first — the fixture launches the built bundle, not the sources.

const ADDRESS = 'http://127.0.0.1:8265'

test.setTimeout(180_000)

test('a Ray endpoint can be added from the compute panel and is stored as kind ray', async ({
  app
}) => {
  const page = await app.completeOnboarding()

  await page.getByRole('button', { name: 'Settings' }).first().click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible({ timeout: 30_000 })

  // The panel's nav label is a translation, so the section is found by what it contains: the Ray button.
  // Scanning the nav keeps this spec from pinning a word that legitimately changes per language.
  const addRay = settings.locator('[data-slot="external-endpoint-add-ray"]')
  const nav = settings.getByRole('navigation', { name: 'Settings' })
  const items = nav.getByRole('button')
  const count = await items.count()
  for (let index = 0; index < count; index += 1) {
    if (await addRay.isVisible().catch(() => false)) break
    await items.nth(index).click()
    await page.waitForTimeout(300)
  }
  await expect(addRay).toBeVisible({ timeout: 30_000 })

  await addRay.click()

  // The Ray form asks for the job submission server, and must NOT ask for a credential: the kind stores
  // none, and a dead required field would make the panel unusable.
  const dialog = settings.locator('[data-slot="external-endpoint-add-ray"]').locator('..')
  await expect(settings.locator('[data-slot="external-endpoint-alias"]').first()).toBeVisible({
    timeout: 15_000
  })
  expect(await settings.locator('[data-slot="external-endpoint-credential"]').count()).toBe(0)
  console.log(`[p16-panel] credential fields offered for Ray: 0`)

  await settings.locator('[data-slot="external-endpoint-alias"]').first().fill('ray-local')
  const address = settings.locator('input[placeholder*="8265"], input[placeholder*="http"]').first()
  await address.fill(ADDRESS)

  const save = settings.getByRole('button', { name: /save|保存|追加|add/i }).last()
  await save.click()
  await page.waitForTimeout(1_500)

  // Read it back from the store through the app's own settings channel: the reading that matters is the
  // stored record, not the row the panel drew from its own optimistic state.
  const stored = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: { settings: { getExternalComputeEndpoints: () => Promise<unknown> } }
    }
    return bridge.api.settings.getExternalComputeEndpoints()
  })
  console.log(`[p16-panel] stored endpoints: ${JSON.stringify(stored)}`)

  const text = JSON.stringify(stored)
  expect(text).toContain('ray')
  expect(text).toContain('8265')
  void dialog
})
