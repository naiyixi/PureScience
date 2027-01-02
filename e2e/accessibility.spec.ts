import { expect } from '@playwright/test'
import type { AxeResults } from 'axe-core'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Page } from 'playwright'
import { test } from './fixtures/electron-app'
import { createProject, sendPrompt } from './certification/helpers'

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

type SkippedText = { selector: string; text: string; reason: string }

// #79: a skip is "not judged", so the instrument now says which nodes it did not judge and why,
// instead of dropping them silently and letting a green line mean "clean" when it meant "unmeasured".
const lowContrastText = async (
  page: Page
): Promise<{ offenders: LowContrastText[]; skipped: SkippedText[]; judged: number }> =>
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
    // Tailwind v4 writes colours as `oklab(…)`/`oklch(…)` in computed styles, which the rgb pattern
    // cannot read — every such node used to be dropped before it was judged, which is how "0 offenders"
    // could coexist with "most of the text never measured". Paint it on a 1×1 canvas instead: the
    // browser does the conversion, and `CSS.supports` guards the fallback so an unparseable value
    // cannot silently read as black.
    const probe = document.createElement('canvas')
    probe.width = 1
    probe.height = 1
    const probeContext = probe.getContext('2d', { willReadFrequently: true })
    const parseColor = (value: string): [number, number, number, number] | null => {
      const direct = parse(value)
      if (direct) return direct
      if (!probeContext || !globalThis.CSS?.supports?.('color', value)) return null
      probeContext.clearRect(0, 0, 1, 1)
      probeContext.fillStyle = value
      probeContext.fillRect(0, 0, 1, 1)
      const data = probeContext.getImageData(0, 0, 1, 1).data
      return [data[0], data[1], data[2], data[3] / 255]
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
    const skipped: Array<{ selector: string; text: string; reason: string }> = []
    // Which nodes actually reached a ratio. Without it "0 below AA, 0 skipped" is also what a surface
    // with no text at all prints, so a green line could not be told apart from an empty one.
    let judged = 0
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
      const note = (reason: string): void => {
        skipped.push({ selector: describe(node), text: ownText.slice(0, 40), reason })
      }
      if (style.visibility === 'hidden') {
        note('visibility: hidden')
        continue
      }
      if (Number(style.opacity) < 0.35) {
        note(`opacity ${style.opacity} < 0.35`)
        continue
      }

      const color = parseColor(style.color)
      if (!color) {
        note(`colour not in rgb form: ${style.color}`)
        continue
      }
      // A fully transparent span paints nothing: pdf.js keeps its selectable text layer that way on
      // top of the canvas glyphs. Judging its colour would judge a ghost, so it is named, not scored.
      if (color[3] === 0) {
        note('fully transparent text (paints nothing)')
        continue
      }

      let background: [number, number, number, number] | null = null
      let gradient = false
      let cursor: Element | null = node
      while (cursor && !background) {
        const cursorStyle = window.getComputedStyle(cursor)
        if (cursorStyle.backgroundImage !== 'none') {
          gradient = true
          break
        }
        const parsed = parseColor(cursorStyle.backgroundColor)
        if (parsed && parsed[3] >= 0.999) background = parsed
        cursor = cursor.parentElement
      }
      if (!background) {
        note(gradient ? 'gradient/image background' : 'no opaque ancestor background')
        continue
      }

      const fontSize = Number.parseFloat(style.fontSize)
      const fontWeight = Number.parseInt(style.fontWeight, 10)
      const minimum = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5
      // Text is often written with an alpha (`text-muted-foreground/70`), which used to be dropped as
      // "not judged". Compositing it over the background is what the reader actually sees, so it is
      // judged on that value instead — one layer only; ancestor `opacity` is not composited here.
      const effective: [number, number, number, number] =
        color[3] >= 1
          ? color
          : [
              color[0] * color[3] + background[0] * (1 - color[3]),
              color[1] * color[3] + background[1] * (1 - color[3]),
              color[2] * color[3] + background[2] * (1 - color[3]),
              1
            ]
      const ratio = contrast(effective, background)
      judged += 1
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
    return { offenders: found, skipped, judged }
  })

const expectNoLowContrastText = async (page: Page, surface: string): Promise<void> => {
  const { offenders, skipped, judged } = await lowContrastText(page)
  console.log(
    `[a11y-contrast] ${surface}: ${judged} text node(s) judged, ${offenders.length} below AA, ${skipped.length} skipped (not judged)`
  )
  if (judged === 0)
    console.log(`[a11y-contrast]   nothing judged on this surface — the green proves no text`)
  for (const entry of skipped.slice(0, 12)) {
    console.log(`[a11y-contrast]   skipped: ${entry.reason} ${entry.selector} "${entry.text}"`)
  }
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
  // This one walks eight surfaces and performs a reload in the middle, so it is four times longer than any
  // other test here. On 2026-12-02 (job 142933835407) its first attempt hit the suite's 120 s cap on a busy
  // runner and only the retry finished — which reads as "flaky" while nothing was actually wrong. The cap
  // is raised for this test alone so a slow machine cannot be mistaken for a contrast regression.
  test.setTimeout(240_000)
  let page = await app.completeOnboarding()
  await expect(page.getByRole('region', { name: 'Projects' })).toBeVisible()

  // Through the real control a reader uses, not by writing localStorage: the assertion is about the
  // window this app paints, so the switch has to be the app's own.
  await page.getByRole('button', { name: /^Theme:/ }).click()
  await page.getByRole('menuitem', { name: /Dark/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('button', { name: /^Theme: Dark/ })).toBeVisible()
  // The theme switch flips the `dark` class at once, but the themed colours then cross-fade for 300 ms
  // (`transition-colors duration-300` on the surface buttons). axe and the contrast walk read computed
  // colours, so sampling mid-fade reads an interpolated pair: on the macOS arm64 runner the home search
  // field was measured between its light and dark colours and reported `color-contrast` on
  // "Search sessions and artifacts…" (Nightly 53207256604, a11y job 1.6 min: 1 failed / 8 passed),
  // while the same build passed twice before. Wait for the finite transitions to settle first.
  await waitForFiniteAnimations(page)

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

// #79: the surfaces #76 left without a reading, measured in the dark theme with the same instrument.
// Both are reached through the product's own write path — the fixture agent writes a real PDF through the
// artifact tool, and the provenance fixture runs a real Bash cell through the notebook MCP and promotes
// the notebook pane on its own — so the text sampled here is the product's output, not the test's.
test('has no blocking accessibility violations in the dark data surfaces', async ({ app }) => {
  let page = await app.completeOnboarding()
  await expect(page.getByRole('region', { name: 'Projects' })).toBeVisible()
  await page.getByRole('button', { name: /^Theme:/ }).click()
  await page.getByRole('menuitem', { name: /Dark/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  page = await app.configureFakeAgent()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await createProject(page, 'Dark data surfaces')

  // PDF preview: opened the way a reader opens it, from the generated-file card in the transcript.
  await sendPrompt(page, 'Create a region drawing PDF.', 'Region PDF ready for session', 90_000)
  await page.getByRole('button', { name: 'Preview generated file region-evidence.pdf' }).click()
  await expect(page.locator('[data-slot="pdf-region-toggle"]')).toBeVisible({ timeout: 60_000 })
  await waitForFiniteAnimations(page)
  await expectNoBlockingViolations(page, 'PDF preview (dark)')
  await expectNoLowContrastText(page, 'PDF preview (dark)')

  // The preview stage keeps one tab per surface, so the notebook is activated the way a reader does it.
  // Notebook: a real run leaves a recorded cell with its output and receipt, and the pane promotes itself.
  await sendPrompt(
    page,
    'Create a provenance artifact.',
    'Artifact provenance verified for session',
    120_000
  )
  const pane = page.getByTestId('kernel-notebook-pane')
  await expect(pane).toBeAttached({ timeout: 60_000 })
  const notebookTab = page.getByRole('tab', { name: 'Notebook', exact: true })
  await expect(notebookTab).toBeVisible({ timeout: 60_000 })
  if (!(await pane.isVisible())) await notebookTab.click()
  await expect(pane).toBeVisible({ timeout: 30_000 })
  await expect(pane.getByTestId('notebook-cell').first()).toBeVisible()
  await waitForFiniteAnimations(page)
  await expectNoBlockingViolations(page, 'Notebook pane (dark)')
  await expectNoLowContrastText(page, 'Notebook pane (dark)')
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
