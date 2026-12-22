import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'

// P16 Kubernetes backend, second half: the Kubernetes entry in the External compute panel, in a
// real window. The dispatcher path is covered by `job-dispatcher.k8s.integration.test.ts` against a
// real kind cluster; this spec proves a person can add the endpoint through the panel's own controls
// and that the stored record carries namespace + image and no credential (kubectl uses the user's
// kubeconfig, so no secret is stored for this kind).
//
// Run `npm run build:e2e` first — the fixture launches the built bundle, not the sources.

test.setTimeout(180_000)

test('a Kubernetes endpoint can be added from the compute panel and is stored as kind k8s', async ({
  app
}) => {
  const page = await app.completeOnboarding()

  await page.getByRole('button', { name: 'Settings' }).first().click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible({ timeout: 30_000 })

  // The panel's nav label is a translation, so scan the nav until the Kubernetes add button shows.
  const addK8s = settings.locator('[data-slot="external-endpoint-add-k8s"]')
  const nav = settings.getByRole('navigation', { name: 'Settings' })
  const items = nav.getByRole('button')
  const count = await items.count()
  for (let index = 0; index < count; index += 1) {
    if (await addK8s.isVisible().catch(() => false)) break
    await items.nth(index).click()
    await page.waitForTimeout(300)
  }
  await expect(addK8s).toBeVisible({ timeout: 30_000 })
  await addK8s.click()

  const form = settings.locator('[data-slot="external-endpoint-form-k8s"]')
  await expect(form).toBeVisible({ timeout: 15_000 })
  expect(await form.locator('[data-slot="external-endpoint-credential"]').count()).toBe(0)
  console.log('[p16-k8s-panel] credential fields offered for Kubernetes: 0')

  await form.locator('[data-slot="external-endpoint-alias"]').first().fill('k8s-kind-local')
  await form.locator('[data-slot="external-endpoint-base-url"]').first().fill('default')
  await form.locator('[data-slot="external-endpoint-image"]').first().fill('busybox:1.36')

  await form.locator('[data-slot="external-endpoint-save"]').click()
  await page.waitForTimeout(1_500)

  const stored = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: { settings: { getExternalComputeEndpoints: () => Promise<unknown> } }
    }
    return bridge.api.settings.getExternalComputeEndpoints()
  })
  console.log(`[p16-k8s-panel] stored endpoints: ${JSON.stringify(stored)}`)
  const text = JSON.stringify(stored)
  expect(text).toContain('"kind":"k8s"')
  expect(text).toContain('"baseUrl":"default"')
  expect(text).toContain('"image":"busybox:1.36"')
  expect(text).toContain('"credentialId":""')
})
