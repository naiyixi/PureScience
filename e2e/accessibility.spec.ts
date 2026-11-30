import { expect } from '@playwright/test'
import type { AxeResults } from 'axe-core'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Page } from 'playwright'
import { test } from './fixtures/electron-app'

const AXE_PATH = resolve(process.cwd(), 'node_modules/axe-core/axe.min.js')
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

type BlockingViolation = {
  id: string
  impact: string | null
  help: string
  nodes: Array<{ html: string; target: unknown }>
}

const expectNoBlockingViolations = async (page: Page, surface: string): Promise<void> => {
  const axeSource = await readFile(AXE_PATH, 'utf8')
  await page.evaluate(axeSource)
  const results = (await page.evaluate(async (tags) => {
    const axe = (
      globalThis as unknown as {
        axe: { run: (context: Document, options: unknown) => Promise<unknown> }
      }
    ).axe

    return axe.run(document, { runOnly: { type: 'tag', values: tags } })
  }, WCAG_TAGS)) as AxeResults
  const blocking = results.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map<BlockingViolation>(({ id, impact, help, nodes }) => ({
      id,
      impact: impact ?? null,
      help,
      nodes: nodes.map(({ html, target }) => ({ html, target }))
    }))

  expect(blocking, `${surface} has blocking axe violations`).toEqual([])
}

// axe's colour-contrast rule answers "no violations" for text whose background it cannot resolve (a
// translucent layer, a gradient, a composited overlay) — which is the shape of this app's surfaces. On
// the dark theme it reported nothing while `text-300` sat at 3.01 against `bg-300`, so the rule alone
// cannot be the evidence for #76. This walks the painted text instead: computed colour, the first opaque
// ancestor background, the real ratio — the reading the issue asks for, and the one that fails when the
// tokens regress.
type LowContrastText = {
  selector: string
  text: string
  color: string
  background: string
  ratio: number
  fontSize: number
  fontWeight: number
}

const lowContrastText = async (page: Page): Promise<LowContrastText[]> =>
  page.evaluate(() => {
    const parse = (value: string): [number, number, number, number] | null => {
      const match = /rgba?\(([^)]+)\)/.exec(value)
      if (!match) return null
      const parts = match[1]
        .split(/[,\s/]+/)
        .filter((part) => part.length > 0)
        .map((part) => Number.parseFloat(part))
      if (parts.length < 3 || parts.some(Number.isNaN)) return null
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1]
    }
    const channel = (value: number): number => {
      const v = value / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    const luminance = ([r, g, b]: [number, number, number, number]): number =>
      0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    const contrast = (
      a: [number, number, number, number],
      b: [number, number, number, number]
    ): number => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (high + 0.05) / (low + 0.05)
    }
    const describe = (node: Element): string => {
      const cls = node.getAttribute('class')
      return `${node.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).slice(0, 3).join('.') : ''}`
    }

    const found: LowContrastText[] = []
    for (const node of Array.from(document.querySelectorAll('body *'))) {
      // Only elements painting their own text: wrappers inherit a colour and would double-count.
      const ownText = Array.from(node.childNodes)
        .filter((child) => child.nodeType === Node.TEXT_NODE)
        .map((child) => child.textContent?.trim() ?? '')
        .join(' ')
        .trim()
      if (!ownText) continue
      const rect = node.getBoundingClientRect()
      if (rect.width < 1 || rect.height < 1) continue
      const style = window.getComputedStyle(node)
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.35) continue

      const color = parse(style.color)
      if (!color) continue

      let background: [number, number, number, number] | null = null
      let cursor: Element | null = node
      while (cursor && !background) {
        const cursorStyle = window.getComputedStyle(cursor)
        if (cursorStyle.backgroundImage !== 'none') break
        const parsed = parse(cursorStyle.backgroundColor)
        if (parsed && parsed[3] >= 0.999) background = parsed
        cursor = cursor.parentElement
      }
      if (!background) continue

      const fontSize = Number.parseFloat(style.fontSize)
      const fontWeight = Number.parseInt(style.fontWeight, 10)
      const minimum = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5
      const ratio = contrast(color, background)
      if (ratio + 0.001 < minimum) {
        found.push({
          selector: describe(node),
          text: ownText.slice(0, 40),
          color: style.color,
          background: `rgb(${background
            .slice(0, 3)
            .map((value) => Math.round(value))
            .join(' ')})`,
          ratio: Math.round(ratio * 100) / 100,
          fontSize,
          fontWeight
        })
      }
    }
    return found
  })

const expectNoLowContrastText = async (page: Page, surface: string): Promise<void> => {
  const offenders = await lowContrastText(page)
  console.log(`[a11y-contrast] ${surface}: ${offenders.length} text node(s) below AA`)
  for (const entry of offenders.slice(0, 12)) {
    console.log(
      `[a11y-contrast]   ${entry.ratio} (${entry.fontSize}px/${entry.fontWeight}) ${entry.selector} "${entry.text}"`
    )
  }
  expect(offenders, `${surface} has text below AA contrast`).toEqual([])
}

const waitForFiniteAnimations = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    const animations = document
      .getAnimations()
      .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
    await Promise.allSettled(animations.map((animation) => animation.finished))
  })
}

test('has no blocking accessibility violations in startup and home surfaces', async ({ app }) => {
  await expect(app.page.locator('#onboarding-introduction-title')).toBeVisible()
  await expectNoBlockingViolations(app.page, 'Onboarding')

  const page = await app.completeOnboarding()
  await expect(page.getByRole('region', { name: 'Projects' })).toBeVisible()
  await expectNoBlockingViolations(page, 'Home')
})

test('has no blocking accessibility violations in core dialog and workspace surfaces', async ({
  app
}) => {
  const page = await app.completeOnboarding()

  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await expect(projectDialog).toBeVisible()
  await expectNoBlockingViolations(page, 'New project dialog')

  await projectDialog.getByLabel('Name').fill('Accessible Electron project')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  await expectNoBlockingViolations(page, 'Workspace')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'General', exact: true })
    .click()
  await expect(settings.getByRole('heading', { name: 'Appearance' })).toBeVisible()
  await expectNoBlockingViolations(page, 'Settings')
})

test('has no blocking accessibility violations in permission and file preview states', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await projectDialog.getByLabel('Name').fill('Accessible dynamic states')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()

  const composer = page.getByRole('textbox', { name: 'Ask anything' })
  await composer.fill('Request fixture permission.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Write fixture output', { exact: true })).toBeVisible()
  await waitForFiniteAnimations(page)
  try {
    await expectNoBlockingViolations(page, 'Permission request')
  } finally {
    await page.getByRole('button', { name: 'Deny', exact: true }).click()
  }
  await expect(page.getByText('Fixture permission denied.', { exact: true })).toBeVisible()

  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: 'accessible-preview.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Accessible preview\n\nRendered in the file dialog.')
  })
  await expect(
    page.getByRole('button', { name: 'Remove attachment accessible-preview.md' })
  ).toBeVisible()
  await composer.fill('Preview the attached file.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Deterministic reply:', { exact: false })).toBeVisible()

  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.getByRole('button', { name: 'Preview uploaded file accessible-preview.md' }).click()
  const preview = page.getByRole('dialog', { name: 'Preview accessible-preview.md' })
  await expect(preview).toBeVisible()
  await waitForFiniteAnimations(page)
  await expectNoBlockingViolations(page, 'File preview dialog')
})

// #76: the dark theme is a setting a reader can actually choose, so the same blocking bar has to hold in
// it. The light-only flows never touched these tokens — a green light window said nothing about the dark
// one, which is why this runs as its own test rather than one more assertion inside the light flows.
test('has no blocking accessibility violations in the dark theme', async ({ app }) => {
  let page = await app.completeOnboarding()
  await expect(page.getByRole('region', { name: 'Projects' })).toBeVisible()

  // Through the real control a reader uses, not by writing localStorage: the assertion is about the
  // window this app paints, so the switch has to be the app's own.
  await page.getByRole('button', { name: /^Theme:/ }).click()
  await page.getByRole('menuitem', { name: /Dark/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('button', { name: /^Theme: Dark/ })).toBeVisible()

  await expectNoBlockingViolations(page, 'Home (dark)')
  await expectNoLowContrastText(page, 'Home (dark)')

  // The reload this helper performs is the closest thing to a restart the app allows here: if the theme
  // did not survive it, every surface below would be measured in light and the reading would be a lie.
  page = await app.configureFakeAgent()
  await expect(page.locator('html')).toHaveClass(/dark/)

  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await expect(projectDialog).toBeVisible()
  await expectNoBlockingViolations(page, 'New project dialog (dark)')
  await expectNoLowContrastText(page, 'New project dialog (dark)')
  await projectDialog.getByLabel('Name').fill('Dark accessible project')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  await expectNoBlockingViolations(page, 'Workspace (dark)')
  await expectNoLowContrastText(page, 'Workspace (dark)')

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'General', exact: true })
    .click()
  await expect(settings.getByRole('heading', { name: 'Appearance' })).toBeVisible()
  await expectNoBlockingViolations(page, 'Settings (dark)')
  await expectNoLowContrastText(page, 'Settings (dark)')
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()

  // The two dynamic surfaces #76 names: a permission request and a file preview, both dark.
  const composer = page.getByRole('textbox', { name: 'Ask anything' })
  await composer.fill('Request fixture permission.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Write fixture output', { exact: true })).toBeVisible()
  await waitForFiniteAnimations(page)
  try {
    await expectNoBlockingViolations(page, 'Permission request (dark)')
    await expectNoLowContrastText(page, 'Permission request (dark)')
  } finally {
    await page.getByRole('button', { name: 'Deny', exact: true }).click()
  }
  await expect(page.getByText('Fixture permission denied.', { exact: true })).toBeVisible()

  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: 'dark-accessible-preview.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Dark preview\n\nRendered in the file dialog, dark theme.')
  })
  await composer.fill('Preview the attached file.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Deterministic reply:', { exact: false })).toBeVisible()

  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page
    .getByRole('button', { name: 'Preview uploaded file dark-accessible-preview.md' })
    .click()
  const preview = page.getByRole('dialog', { name: 'Preview dark-accessible-preview.md' })
  await expect(preview).toBeVisible()
  await waitForFiniteAnimations(page)
  await expectNoBlockingViolations(page, 'File preview dialog (dark)')
  await expectNoLowContrastText(page, 'File preview dialog (dark)')
})

// #73 的第三条验收：权限请求卡能用键盘完成一次真实审批。
// 两件事一起证：① 同意按钮**自身可聚焦**（Tab 能到达它——不可聚焦等于键盘与读屏用户都点不到）；
// ② Enter 走的是产品真审批路径（假 agent 收得到答复并继续），不是测试直接改状态。
test('permission request can be approved with Tab and Enter', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await projectDialog.getByLabel('Name').fill('Keyboard approval')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()

  await page.getByRole('textbox', { name: 'Ask anything' }).fill('Request fixture permission.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Write fixture output', { exact: true })).toBeVisible()

  const allow = page.getByRole('button', { name: 'Allow once', exact: true })
  await expect(allow).toBeVisible()

  // Bounded Tab walk: "unreachable" fails the assertion below instead of hanging the spec.
  let presses = 0
  let reached = false
  while (presses < 40 && !reached) {
    await page.keyboard.press('Tab')
    presses += 1
    reached = await allow.evaluate((node) => node === document.activeElement)
  }
  expect(reached, `Allow once was not reachable by Tab within 40 presses`).toBe(true)
  console.log(`[a11y-keyboard] reached Allow once after ${presses} Tab presses`)

  await page.keyboard.press('Enter')
  await expect(page.getByText('Fixture permission allowed.', { exact: true })).toBeVisible()
})

// The keyboard-closure contract: every surface a keyboard opens takes focus when it opens, closes on
// Escape, and hands focus back to where it came from instead of dropping it on the body.
test('keyboard-opened surfaces close on Escape and hand focus back', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  const opener = page.getByRole('button', { name: /Search sessions and artifacts/ })
  // Reach it the way a keyboard user does — a mouse click does not necessarily park focus there.
  await opener.focus()
  await page.keyboard.press('Enter')
  const palette = page.getByTestId('global-search-dialog')
  await expect(palette).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  // Focus goes back to the control that opened it rather than to the body.
  await expect(opener).toBeFocused()

  const bell = page.getByRole('button', { name: /^Messages/ })
  await bell.focus()
  await page.keyboard.press('Enter')
  await expect(bell).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(bell).toHaveAttribute('aria-expanded', 'false')
  await expect(bell).toBeFocused()

  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await projectDialog.getByLabel('Name').fill('Keyboard closure project')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()

  const composer = page.getByRole('textbox', { name: 'Ask anything' })
  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: 'keyboard-closure.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Keyboard closure\n\nShift+F10 target.')
  })
  await composer.fill('Preview the attached file.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Deterministic reply:', { exact: false })).toBeVisible()

  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.getByRole('button', { name: 'Preview uploaded file keyboard-closure.md' }).click()
  const modalPreview = page.getByRole('dialog', { name: 'Preview keyboard-closure.md' })
  await expect(modalPreview).toBeVisible()
  await page.getByRole('button', { name: 'Close preview of keyboard-closure.md' }).click()
  await expect(modalPreview).toBeHidden()

  // The workbench panel is the surface whose file-actions menu was pointer-only.
  await page
    .getByRole('button', { name: /keyboard-closure\.md/ })
    .first()
    .click()
  const card = page.locator('[data-testid="preview-card"]')
  await expect(card).toBeVisible()
  await card.focus()
  // Shift+F10 is the right-click equivalent: this menu had no keyboard route at all.
  await page.keyboard.press('Shift+F10')
  const menu = page.locator('[role="menu"]')
  await expect(menu).toBeVisible()
  expect(await page.evaluate(() => document.activeElement?.getAttribute('role') ?? 'missing')).toBe(
    'menuitem'
  )
})

// The other half of the dialog-focus sweep: `useDialogFocusRestore` is wired into every dialog that is
// opened from page state (no Radix Trigger) and the coverage guard keeps that list honest — this checks the
// behaviour a keyboard user actually feels, through the real entry points those dialogs have. Closing has to
// put focus back on the control that opened the dialog, not on <body>.
test('dialogs opened from page state hand focus back to their opener', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  // A project first: the rail (and its Settings button) belongs to the workspace surface.
  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await projectDialog.getByLabel('Name').fill('Focus return project')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()

  // The settings surface: a rail button opens it, Escape closes it. Without the restore this is the dialog
  // that stranded a keyboard user at the top of the document.
  const railSettings = page.getByRole('button', { name: 'Settings', exact: true })
  await railSettings.focus()
  await page.keyboard.press('Enter')
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(railSettings).toBeFocused()

  // The workspace file preview: a file-row button opens it, its own close button closes it.
  await page.locator('input[type="file"][multiple]').setInputFiles({
    name: 'focus-return.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Focus return\n\nPreview me.')
  })
  await page.getByRole('textbox', { name: 'Ask anything' }).fill('Preview the attached file.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Deterministic reply:', { exact: false })).toBeVisible()

  await page.getByRole('button', { name: 'Files', exact: true }).click()
  const previewOpener = page.getByRole('button', { name: 'Preview uploaded file focus-return.md' })
  await previewOpener.click()
  const preview = page.getByRole('dialog', { name: 'Preview focus-return.md' })
  await expect(preview).toBeVisible()
  await page.getByRole('button', { name: 'Close preview of focus-return.md' }).click()
  await expect(preview).toBeHidden()
  await expect(previewOpener).toBeFocused()
})

// The AlertDialog side of the same sweep: `AlertDialog.Content` renders with role="alertdialog" and needed the
// same restore. Measured on the packaged app before wiring it: Escape and the dialog's own Cancel button both
// left `document.activeElement` on <body> while the button that opened it was still connected.
test('alert dialogs hand focus back to their opener as well', async ({ app }) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  await page.getByRole('button', { name: 'New project' }).click()
  const projectDialog = page.getByRole('dialog', { name: 'New project' })
  await projectDialog.getByLabel('Name').fill('Alert dialog focus project')
  await projectDialog.getByRole('button', { name: 'Create project' }).click()

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Storage', exact: true }).click()

  const change = page.getByRole('button', { name: 'Change location' })
  await change.focus()
  await page.keyboard.press('Enter')
  const warn = page.getByRole('alertdialog')
  await expect(warn).toBeVisible()

  // The dialog focuses its own Cancel button on open, so Enter activates it: closing this way has to hand focus
  // back to the button that opened it. Escape is deliberately not the assertion path here — measured on the
  // packaged app it also dismisses the Settings dialog underneath, which unmounts the opener, so there is no
  // control left to return to (whether the inner layer should absorb Escape is tracked separately).
  await page.keyboard.press('Enter')
  await expect(warn).toBeHidden()
  await expect(change).toBeFocused()

  // Escape with this confirm open used to dismiss the Settings surface underneath as well: Radix listens for the
  // key on the document, so both layers reacted to one press. The nested layer has to absorb it and the opener
  // takes focus back — this packaged-app test is the lock for that (jsdom does not reproduce the double dismissal).
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await change.focus()
  await page.keyboard.press('Enter')
  await expect(warn).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(warn).toBeHidden()
  await expect(settings).toBeVisible()
  await expect(change).toBeFocused()
})
