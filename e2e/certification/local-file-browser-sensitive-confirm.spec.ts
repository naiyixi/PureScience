import { expect } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from '../fixtures/electron-app'

/**
 * Real-window gate for the LocalFileBrowser sensitive-path confirmation.
 *
 * Before this change the browser asked through window.confirm — browser chrome that the renderer
 * cannot localize or theme, and that blocks the page while it is open. The folder/file entries under
 * "This computer" now route that prompt through an in-app AlertDialog (same chrome and focus restore
 * as the other confirmations). This spec drives the real window at the app's minimum width:
 *   - navigate the address bar to a temp folder holding .ssh/ and .env,
 *   - opening .ssh shows the in-app dialog (and window.confirm is trapped so any native prompt throws),
 *   - Cancel keeps the listing on the temp folder,
 *   - confirming .ssh navigates into it (marker file visible),
 *   - .env uses the file wording.
 * Measured 2026-12-29 for the UI de-AI P2 follow-up.
 */

test('LocalFileBrowser confirms sensitive paths in an in-app dialog', async ({ app }) => {
  test.setTimeout(180_000)
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-local-browser-'))
  fs.mkdirSync(path.join(fixtureRoot, '.ssh'))
  fs.writeFileSync(path.join(fixtureRoot, '.ssh', 'inside-ssh.txt'), 'marker\n')
  fs.writeFileSync(path.join(fixtureRoot, '.env'), 'SECRET=1\n')
  try {
    await app.completeOnboarding()
    const page = await app.configureFakeAgent()
    await app.setMainWindowSize({ width: 1100, height: 800 })
    await page.getByRole('button', { name: 'New project' }).click()
    const dialog = page.getByRole('dialog', { name: 'New project' })
    await dialog.getByLabel('Name').fill('Local browser confirmation')
    await dialog.getByRole('button', { name: 'Create project' }).click()
    await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()

    await page.getByRole('button', { name: 'Files', exact: true }).click()
    await expect(page.getByTestId('files-view')).toBeVisible()
    // Switch the source picker to "This computer". A fresh project has no SSH hosts; the local
    // machine is the last radio in the menu (it sits after any session options, before remote hosts).
    await page.getByRole('button', { name: 'Filter project files' }).click()
    await expect(page.getByText('This computer', { exact: true }).first()).toBeVisible()
    await page.getByRole('menuitemradio').last().click()

    const browser = page.getByLabel('Local file browser')
    await expect(browser).toBeVisible()
    // Trap the legacy prompt: if any code path still reached window.confirm, this page error fires.
    await page.evaluate(() => {
      window.confirm = () => {
        throw new Error('window.confirm must not be used for sensitive paths')
      }
    })

    const address = browser.getByLabel('Directory path')
    // Wait for the mount-time Home listing before typing: a still-pending home load would resolve
    // after Enter and snap the field back to Home.
    await expect(address).toHaveValue(os.homedir())
    await expect(browser.getByRole('listbox', { name: 'Directory contents' })).toBeVisible()
    const realRoot = fs.realpathSync(fixtureRoot)
    // Three spellings of one directory: the path as typed (Windows: os.tmpdir() hands out the 8.3 short
    // form RUNNER~1), node's realpathSync, and its native (long-name) twin. Measured on run 52687894677:
    // the app resolves Enter's path to the long name (C:\Users\runneradmin\...) while node's
    // realpathSync still answered with the short one, so an exact toHaveValue(realRoot) failed on Windows
    // only. Either spelling proves the field landed on this directory; the listing below is the substance.
    const resolvedSpellings = [fixtureRoot, realRoot, fs.realpathSync.native(fixtureRoot)]
    const spellings = (relative = ''): string[] =>
      resolvedSpellings.map((base) => path.join(base, relative))
    await address.fill(fixtureRoot)
    await expect.poll(async () => spellings().includes(await address.inputValue())).toBe(true)
    await address.press('Enter')
    await expect.poll(async () => spellings().includes(await address.inputValue())).toBe(true)
    const listing = browser.getByRole('listbox', { name: 'Directory contents' })
    await expect(listing.getByText('.ssh', { exact: true })).toBeVisible()

    // Sensitive folder → in-app dialog; cancel leaves us in the fixture root.
    await listing.getByText('.ssh', { exact: true }).click()
    const confirmDialog = page.getByTestId('local-sensitive-confirm')
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog).toContainText('Open a sensitive location?')
    await expect(confirmDialog).toContainText('".ssh" may contain credentials or secrets.')

    // Caution mark above the title and 40px actions (P2-BENCH-4, measured 2026-12-29). Sizes come
    // from the layout box (offsetWidth/offsetHeight) so the open zoom-in transform cannot skew them.
    const icon = confirmDialog.getByTestId('local-sensitive-confirm-icon')
    const geometry = await icon.evaluate((element) => {
      const box = element as HTMLElement
      const rect = element.getBoundingClientRect()
      const heading = element.nextElementSibling?.getBoundingClientRect()
      return {
        w: box.offsetWidth,
        h: box.offsetHeight,
        aboveTitle: heading ? rect.bottom <= heading.top : false
      }
    })
    expect(geometry).toEqual({ w: 40, h: 40, aboveTitle: true })
    const actionHeights = await Promise.all(
      ['local-sensitive-cancel', 'local-sensitive-confirm-action'].map((id) =>
        page.getByTestId(id).evaluate((element) => (element as HTMLElement).offsetHeight)
      )
    )
    expect(actionHeights).toEqual([40, 40])

    const captureDir = process.env.PS_CAPTURE_DIR
    if (captureDir) await page.screenshot({ path: `${captureDir}/sensitive-confirm-dialog.png` })
    await page.getByTestId('local-sensitive-cancel').click()
    await expect(confirmDialog).toBeHidden()
    await expect(listing.getByText('.ssh', { exact: true })).toBeVisible()

    // Confirm navigates into .ssh and shows its contents.
    await listing.getByText('.ssh', { exact: true }).click()
    await page.getByTestId('local-sensitive-confirm-action').click()
    await expect(listing.getByText('inside-ssh.txt', { exact: true })).toBeVisible()
    await expect.poll(async () => spellings('.ssh').includes(await address.inputValue())).toBe(true)

    // Back to the root for the file wording.
    await address.fill(realRoot)
    await address.press('Enter')
    await listing.getByText('.env', { exact: true }).click()
    await expect(confirmDialog).toBeVisible()
    await expect(confirmDialog).toContainText('".env" may contain credentials or secrets.')
    await expect(confirmDialog).toContainText('Open it anyway?')
    await page.getByTestId('local-sensitive-cancel').click()
    await expect(confirmDialog).toBeHidden()
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
  }
})
