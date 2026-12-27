import { expect } from '@playwright/test'
import { join } from 'node:path'
import { test } from './fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from './fixtures/spec-environment'

/**
 * P22-余 closure reading: an install whose source cannot be reached must not be silence.
 *
 * The "offline machine" condition is produced by `fixtures/offline-install-transport.cjs`, loaded
 * into the Electron main process through the harness' `PURESCIENCE_E2E_MAIN_REQUIRE` hook (an `-r` on
 * Electron's own argv): every outbound http/https request for a non-loopback host fails at once with
 * `getaddrinfo ENOTFOUND <host>`, the same error a machine with no DNS answer produces. Loopback is
 * untouched, so the e2e harness keeps working. NODE_OPTIONS cannot carry it — Playwright deletes
 * NODE_OPTIONS from the child environment before spawning Electron. Why a transport seam instead of a
 * sandbox: the installer talks to the registries over Node's `https.get` (not Chromium), and Electron
 * refuses to start inside a second seatbelt sandbox.
 *
 * What is asserted, in order:
 *   1. feedback appears on the install control within a couple of seconds of picking the source
 *      (the button turns into its installing label plus a progress row whose phase label is shown
 *      before any registry can answer);
 *   2. when both registries fail, the card renders a named error (role=alert) instead of staying mute.
 *
 * Reading recorded in docs/evidence/2026-12-27-p22-offline-install-feedback.md.
 */
const TRANSPORT = join(process.cwd(), 'e2e', 'fixtures', 'offline-install-transport.cjs')
const HOST_LOG = join(process.cwd(), 'test-results', 'offline-install-hosts.log')

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_MAIN_REQUIRE: TRANSPORT,
    PS_OFFLINE_SIM_LOG: HOST_LOG,
    // No resolver answers for 1.5 s — the wait a machine with no DNS sees, and the window in which the
    // in-flight UI has to be showing something other than a dead button.
    PS_OFFLINE_SIM_DELAY_MS: '1500'
  })
})

test.afterAll(() => restoreEnvironment())

test('an unreachable install source shows progress at once and then names the failure', async ({
  app
}) => {
  const page = await app.completeOnboarding()

  // The home screen's settings entry is labelled "Model settings"; the workspace rail's is "Settings".
  await page.getByRole('button', { name: 'Model settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'Agent', exact: true })
    .click()

  const install = settings.getByRole('button', { name: 'Install Codex' })
  await expect(install).toBeVisible({ timeout: 60_000 })
  await install.click()
  // The source menu is portalled at the page root (it has to clear the z-60 repair dialog), so it is
  // matched on the page, not inside the Settings dialog.
  await page.getByRole('menuitem', { name: /App-managed download/ }).click()

  const pickedAt = Date.now()
  await expect(install).toContainText('Installing', { timeout: 5_000 })
  const feedbackMs = Date.now() - pickedAt

  // The progress row names its phase before the first registry attempt can conclude.
  await expect(settings.getByRole('progressbar').first()).toBeVisible({ timeout: 5_000 })

  // Silence is the defect; the failure has to arrive as a sentence on the card.
  const alert = settings.getByRole('alert').first()
  await expect(alert).toBeVisible({ timeout: 120_000 })
  const message = (await alert.innerText()).trim()
  expect(message.length).toBeGreaterThan(0)
  console.log(
    `[offline-install] feedback in ${feedbackMs} ms; alert="${message}" (host log: ${HOST_LOG})`
  )

  await page.screenshot({
    path: 'docs/evidence/media/2026-12-27-offline-codex-install-error.png'
  })
})
