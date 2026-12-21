import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject, sendPrompt } from './helpers'

// Real-window geometry check for the five workspace chrome layout defects the user reported:
//
//   1. dragging the preview pane left pushed the composer's Send button past the card border;
//   2. with the side chat open, the preview toggle sat on the side chat's close button;
//   3. with many preview tabs, the last tab's close button sat under the side-chat toggle;
//   4. with the preview collapsed (or the side chat open), the side-chat toggle sat on the
//      conversation header's "Link folders" button;
//   5. the three chrome buttons were not laid out as one aligned group.
//
// The render suite pins the classes; this spec measures the real boxes in a real window: the toggles
// live in `workspace-top-controls`, the preview tab strip and the conversation header reserve its
// width, the cluster steps left of the open side chat, and the composer toolbar wraps instead of
// overflowing the card. Every assertion is a rect comparison, not a class name.

interface Box {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

const box = async (
  locator: ReturnType<import('@playwright/test').Page['locator']>
): Promise<Box> => {
  const rect = await locator.first().boundingBox()
  if (!rect) throw new Error('element has no bounding box')
  return {
    left: rect.x,
    right: rect.x + rect.width,
    top: rect.y,
    bottom: rect.y + rect.height,
    width: rect.width,
    height: rect.height
  }
}

const overlaps = (a: Box, b: Box, tolerance = 1): boolean =>
  a.left < b.right - tolerance &&
  b.left < a.right - tolerance &&
  a.top < b.bottom - tolerance &&
  b.top < a.bottom - tolerance

test.setTimeout(240_000)

test('workspace chrome controls stay aligned and never cover panel controls, and the composer keeps Send inside its card', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'Chrome layout evidence')
  await sendPrompt(
    page,
    'Create a provenance artifact.',
    'Artifact provenance verified for session',
    90_000
  )

  await page
    .getByRole('button', { name: /^Preview generated file / })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible({ timeout: 30_000 })

  const cluster = page.getByTestId('workspace-top-controls')
  const previewToggle = page.getByTestId('workspace-preview-toggle')
  const sideChatToggle = page.getByTestId('workspace-side-chat-toggle')
  const topBar = page.getByTestId('preview-panel-top-bar')
  const tabList = topBar.getByRole('tablist')
  await expect(cluster).toBeVisible()
  await expect(previewToggle).toBeVisible()

  // ── 1. preview open, side chat closed: toggles are one aligned group, tab strip stops before it
  const workspaceRight = await page.evaluate(() => {
    const root = document.querySelector('main > div')
    return root ? root.getBoundingClientRect().right : window.innerWidth
  })
  const clusterBox = await box(cluster)
  const previewToggleBox = await box(previewToggle)
  const sideChatToggleBox = await box(sideChatToggle)
  const topBarBox = await box(topBar)
  const tabListBox = await box(tabList)

  console.log(
    `[chrome] cluster=${JSON.stringify(clusterBox)} topBar=${JSON.stringify(topBarBox)} tabList=${JSON.stringify(tabListBox)}`
  )

  // One cluster at the top-right of the workspace (8px right inset from the workspace box; main has a
  // 10px outer padding), the two toggles on the same row, 4px apart.
  expect(Math.abs(workspaceRight - clusterBox.right - 8)).toBeLessThanOrEqual(2)
  expect(Math.abs(previewToggleBox.top - sideChatToggleBox.top)).toBeLessThanOrEqual(1)
  expect(Math.abs(previewToggleBox.height - sideChatToggleBox.height)).toBeLessThanOrEqual(1)
  expect(sideChatToggleBox.left - previewToggleBox.right).toBeGreaterThanOrEqual(3)
  expect(sideChatToggleBox.left - previewToggleBox.right).toBeLessThanOrEqual(6)
  // The tab strip (and therefore the last tab's close button) ends before the cluster starts.
  expect(tabListBox.right).toBeLessThanOrEqual(clusterBox.left + 1)
  expect(overlaps(clusterBox, tabListBox)).toBe(false)
  // The top bar begins on the same row as the cluster (both at the panel group's top edge).
  expect(Math.abs(topBarBox.top - clusterBox.top)).toBeLessThanOrEqual(2)

  // ── 2. side chat open: cluster steps left of the panel; nothing lands on the panel's close button
  await sideChatToggle.click()
  const sideChatPanel = page.getByTestId('side-chat-panel')
  await expect(sideChatPanel).toBeVisible()
  const sideChatClose = sideChatPanel.getByRole('button', { name: 'Close', exact: true })

  const openState = await page.evaluate(() => {
    const root = document.querySelector('main > div') as HTMLElement | null
    return root ? root.style.getPropertyValue('--side-chat-panel') : ''
  })
  expect(openState).toBe('20rem')

  const sideChatPanelBox = await box(sideChatPanel)
  const sideChatCloseBox = await box(sideChatClose)
  const clusterOpenBox = await box(cluster)
  const previewToggleOpenBox = await box(previewToggle)
  console.log(
    `[chrome] open: cluster=${JSON.stringify(clusterOpenBox)} panel=${JSON.stringify(sideChatPanelBox)} close=${JSON.stringify(sideChatCloseBox)}`
  )
  // The cluster sits completely left of the panel (0.5rem gap), so its buttons cannot cover the
  // panel header's Close button (before: preview toggle at right-2 sat exactly on it).
  expect(clusterOpenBox.right).toBeLessThanOrEqual(sideChatPanelBox.left - 3)
  expect(overlaps(clusterOpenBox, sideChatPanelBox)).toBe(false)
  expect(overlaps(previewToggleOpenBox, sideChatCloseBox)).toBe(false)
  expect(overlaps(clusterOpenBox, sideChatCloseBox)).toBe(false)
  // The panel's Close button stays inside the panel's own header row.
  expect(sideChatCloseBox.right).toBeLessThanOrEqual(sideChatPanelBox.right)
  expect(sideChatCloseBox.left).toBeGreaterThanOrEqual(sideChatPanelBox.left)

  // ── 3. preview collapsed while side chat open: the conversation header's "Link folders" button is not covered
  await previewToggle.click()
  await expect(page.getByTestId('preview-card')).toBeHidden({ timeout: 15_000 })
  const folderButton = page
    .getByTestId('conversation-header')
    .getByRole('button', { name: 'Link folders', exact: true })
  await expect(folderButton).toBeVisible()
  const folderBox = await box(folderButton)
  const clusterCollapsedBox = await box(cluster)
  const sideChatToggleCollapsedBox = await box(sideChatToggle)
  console.log(
    `[chrome] preview collapsed: folder=${JSON.stringify(folderBox)} cluster=${JSON.stringify(clusterCollapsedBox)}`
  )
  expect(folderBox.right).toBeLessThanOrEqual(clusterCollapsedBox.left - 2)
  expect(overlaps(folderBox, clusterCollapsedBox)).toBe(false)
  expect(overlaps(folderBox, sideChatToggleCollapsedBox)).toBe(false)

  // ── close the side chat: the cluster returns to the right edge
  await sideChatClose.click()
  await expect(sideChatPanel).toHaveCount(0)
  const rootInsetAfterClose = await page.evaluate(() => {
    const root = document.querySelector('main > div') as HTMLElement | null
    return root ? root.style.getPropertyValue('--side-chat-panel') : ''
  })
  expect(rootInsetAfterClose).toBe('0rem')

  // ── 4. drag the preview pane wide (leftwards): center column narrows, Send stays inside the card
  await previewToggle.click()
  await expect(page.getByTestId('preview-card')).toBeVisible({ timeout: 15_000 })
  const handle = page.locator('[aria-label="Resize right panel"]')
  await expect(handle).toBeVisible()
  const handleBox = await box(handle)
  const gripX = handleBox.left + handleBox.width / 2
  const gripY = handleBox.top + handleBox.height / 2
  await page.mouse.move(gripX, gripY)
  await page.mouse.down()
  await page.mouse.move(gripX - 420, gripY, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(400)

  const composerProbe = await page.evaluate(() => {
    const send = document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')
    if (!send) return null
    const form = send.closest('form')
    const toolbar = send.parentElement
    if (!form || !toolbar) return null
    const f = form.getBoundingClientRect()
    const s = send.getBoundingClientRect()
    const t = toolbar.getBoundingClientRect()
    const childrenOverflow = [...toolbar.children].some((child) => {
      const r = child.getBoundingClientRect()
      return r.right > f.right + 0.5 || r.left < f.left - 0.5
    })
    return {
      form: { left: f.left, right: f.right, width: f.width },
      send: { left: s.left, right: s.right, top: s.top, bottom: s.bottom },
      toolbar: {
        left: t.left,
        right: t.right,
        width: t.width,
        scrollWidth: toolbar.scrollWidth,
        clientWidth: toolbar.clientWidth
      },
      wrapped: toolbar.getBoundingClientRect().height > 40,
      childrenOverflow
    }
  })
  expect(composerProbe).not.toBeNull()
  const probe = composerProbe!
  console.log(`[chrome] composer after drag: ${JSON.stringify(probe)}`)

  // The Send button is inside the card's border on the right (was: pushed past the border / clipped).
  expect(probe.send.right).toBeLessThanOrEqual(probe.form.right - 2)
  expect(probe.send.left).toBeGreaterThanOrEqual(probe.form.left)
  expect(probe.toolbar.right).toBeLessThanOrEqual(probe.form.right + 0.5)
  // No toolbar child spills past the card and the toolbar itself does not scroll horizontally.
  expect(probe.childrenOverflow).toBe(false)
  expect(probe.toolbar.scrollWidth).toBeLessThanOrEqual(probe.toolbar.clientWidth + 1)
  // The column really did get narrow enough to exercise the wrap path (logged for the evidence note).
  expect(probe.form.width).toBeLessThan(720)
})
