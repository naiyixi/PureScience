import { expect } from '@playwright/test'
import { test } from '../fixtures/electron-app'

// Real-window layout gates for S3 (docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md §S3).
//
// Measured 2026-12-31 on the packaged app before these fixes:
//   • Third-Party Licenses dialog (640 px tall): the Radix ScrollArea viewport grew to 4,216 px, 77 elements
//     painted past the rounded bottom and `elementFromPoint` over the Close button landed on the license
//     list; all 21 `<pre>` entries reported scrollHeight > clientHeight (text clipped by `max-h-40`).
//   • settings panels: `p-5` panels got 8/12/12 px padding from a stylesheet override, and the `divide-y`
//     panels (Scheduled tasks, Local models, Network, Remote control, Archived) started 1 px inside the
//     card edge (the 24 px margin, no padding).
//
// The two cases below hold the fixed geometry: every settings panel card keeps ≥ 12 px between its border
// box and any visible content on all four sides, and the licenses dialog keeps its body inside its own box
// with a hit-testable Close button and unclipped license text — at both 1280×800 and 1024×768.

const SIZES = [
  { width: 1280, height: 800 },
  { width: 1024, height: 768 }
] as const

const openSettings = async (
  page: import('playwright').Page
): Promise<ReturnType<import('playwright').Page['getByRole']>> => {
  if (!(await page.getByRole('dialog', { name: /^(Settings|设置)$/ }).isVisible())) {
    await page
      .getByRole('button', { name: /^(Model settings|Settings|模型设置|设置)$/ })
      .first()
      .click()
  }
  const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
  await expect(settings).toBeVisible()
  return settings
}

test('every settings panel card keeps ≥12 px padding around its content at 1280×800 and 1024×768', async ({
  app
}) => {
  test.setTimeout(300_000)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()

  const failures: string[] = []
  let panelsChecked = 0

  for (const size of SIZES) {
    await app.setMainWindowSize(size, { belowMinimum: size.width < 1100 })
    await page.waitForTimeout(250)
    const settings = await openSettings(page)
    const nav = settings.getByRole('navigation', { name: /^(Settings|设置)$/ })
    const buttons = nav.locator('button')
    const count = await buttons.count()
    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index)
      const label = ((await button.textContent()) ?? '').trim()
      if (!label || (await button.isDisabled())) continue
      await button.click()
      await page.waitForTimeout(350)
      panelsChecked += 1
      const readings = await page.evaluate(() => {
        const scroll = document.querySelector<HTMLElement>('[data-slot="settings-content-scroll"]')
        if (!scroll) return { error: 'no settings scroll container' }
        const title = scroll.querySelector<HTMLElement>('[data-slot="settings-page-title"]')
        const panel = title?.nextElementSibling as HTMLElement | null
        if (!panel) return { error: 'no panel element after the title' }
        const card = panel.getBoundingClientRect()
        const minGap = { left: 9999, right: 9999, top: 9999, bottom: 9999 }
        const offenders: Array<{ tag: string; text: string; gaps: Record<string, number> }> = []
        for (const element of panel.querySelectorAll<HTMLElement>('*')) {
          const style = getComputedStyle(element)
          if (style.display === 'none' || style.visibility === 'hidden') continue
          if (style.position === 'absolute' || style.position === 'fixed') continue
          const rect = element.getBoundingClientRect()
          if (rect.width === 0 || rect.height === 0) continue
          const text = (element.textContent ?? '').trim()
          const interactive = ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A'].includes(
            element.tagName
          )
          const leafText = element.children.length === 0 && text.length > 0
          if (!interactive && !leafText) continue
          const gaps = {
            left: Math.round(rect.left - card.left),
            right: Math.round(card.right - rect.right),
            top: Math.round(rect.top - card.top),
            bottom: Math.round(card.bottom - rect.bottom)
          }
          for (const key of ['left', 'right', 'top', 'bottom'] as const) {
            if (gaps[key] < minGap[key]) minGap[key] = gaps[key]
          }
          if (Object.values(gaps).some((gap) => gap < 12)) {
            offenders.push({
              tag: element.tagName,
              text: text.slice(0, 26),
              gaps
            })
          }
        }
        return {
          cardWidth: Math.round(card.width),
          minGap,
          offenders: offenders.slice(0, 4),
          offenderCount: offenders.length,
          horizontalOverflow: scroll.scrollWidth - scroll.clientWidth
        }
      })
      if ('error' in readings && readings.error) {
        failures.push(`${size.width}x${size.height} ${label}: ${readings.error}`)
        continue
      }
      const report = readings as {
        minGap: Record<string, number>
        offenderCount: number
        offenders: Array<{ tag: string; text: string; gaps: Record<string, number> }>
        horizontalOverflow: number
      }
      if (
        report.minGap.left < 12 ||
        report.minGap.right < 12 ||
        report.minGap.top < 12 ||
        report.minGap.bottom < 12 ||
        report.horizontalOverflow > 1
      ) {
        failures.push(
          `${size.width}x${size.height} ${label}: minGap=${JSON.stringify(report.minGap)} hOverflow=${report.horizontalOverflow} offenders=${JSON.stringify(report.offenders)}`
        )
      }
    }
  }

  expect(panelsChecked).toBeGreaterThanOrEqual(46)
  console.log(`[s3] panels checked: ${panelsChecked} across ${SIZES.length} window sizes`)
  expect(failures, failures.join('\n')).toEqual([])
})

test('Third-Party Licenses dialog keeps the list inside the dialog and the Close button reachable', async ({
  app
}) => {
  test.setTimeout(240_000)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()

  for (const size of SIZES) {
    await app.setMainWindowSize(size, { belowMinimum: size.width < 1100 })
    await page.waitForTimeout(250)
    const settings = await openSettings(page)
    const nav = settings.getByRole('navigation', { name: /^(Settings|设置)$/ })
    await nav.getByRole('button', { name: 'General', exact: true }).click()
    await page.waitForTimeout(350)
    const licenseButton = page
      .locator('[data-slot="settings-content-scroll"] button')
      .filter({ hasText: /licens/i })
      .first()
    await licenseButton.scrollIntoViewIfNeeded()
    await licenseButton.click()
    await page.waitForTimeout(900)

    const geometry = await page.evaluate(() => {
      const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).at(-1)
      if (!dialog) return { error: 'no dialog' }
      const box = dialog.getBoundingClientRect()
      const close = Array.from(dialog.querySelectorAll<HTMLElement>('button')).find((button) =>
        /close/i.test(button.textContent ?? '')
      )
      if (!close) return { error: 'no Close button in the licenses dialog' }
      const closeBox = close.getBoundingClientRect()
      const hit = document.elementFromPoint(
        closeBox.left + closeBox.width / 2,
        closeBox.top + closeBox.height / 2
      )
      const clippedBy = (element: HTMLElement, rect: DOMRect): boolean => {
        let parent = element.parentElement
        while (parent && parent !== dialog.parentElement) {
          const style = getComputedStyle(parent)
          const overflow = `${style.overflow} ${style.overflowY} ${style.overflowX}`
          if (/(hidden|scroll|auto|clip)/.test(overflow)) {
            const parentBox = parent.getBoundingClientRect()
            if (rect.bottom > parentBox.bottom + 0.5 || rect.top < parentBox.top - 0.5) return true
          }
          parent = parent.parentElement
        }
        return false
      }
      const escaping = Array.from(dialog.querySelectorAll<HTMLElement>('*')).filter((element) => {
        const rect = element.getBoundingClientRect()
        if (rect.width === 0 || rect.height === 0) return false
        const past = rect.bottom > box.bottom + 0.5 || rect.right > box.right + 0.5
        return past && !clippedBy(element, rect)
      })
      const pres = Array.from(dialog.querySelectorAll<HTMLElement>('pre'))
      const clippedPres = pres.filter((pre) => pre.scrollHeight - pre.clientHeight > 1)
      const body = dialog.querySelector<HTMLElement>('.overflow-y-auto')
      return {
        dialogHeight: Math.round(box.height),
        viewportHeight: window.innerHeight,
        closeInsideDialog: closeBox.bottom <= box.bottom && closeBox.top >= box.top,
        closeHitTest: hit !== null && (hit === close || close.contains(hit)),
        escaping: escaping.length,
        escapingSamples: escaping.slice(0, 3).map((element) => ({
          tag: element.tagName,
          cls: element.className.slice(0, 48),
          text: (element.textContent ?? '').trim().slice(0, 24)
        })),
        preCount: pres.length,
        clippedPreCount: clippedPres.length,
        bodyScrolls: body ? body.scrollHeight > body.clientHeight : null
      }
    })
    console.log(`[s3] licenses dialog ${size.width}x${size.height}`, JSON.stringify(geometry))
    if ('error' in geometry && geometry.error) {
      throw new Error(`${size.width}x${size.height}: ${geometry.error}`)
    }
    const reading = geometry as {
      dialogHeight: number
      viewportHeight: number
      closeInsideDialog: boolean
      closeHitTest: boolean
      escaping: number
      escapingSamples: unknown
      preCount: number
      clippedPreCount: number
    }
    expect(reading.dialogHeight, 'dialog fits in the window').toBeLessThanOrEqual(
      reading.viewportHeight
    )
    expect(reading.closeInsideDialog, 'Close button sits inside the dialog').toBe(true)
    expect(reading.closeHitTest, 'Close button centre is not covered').toBe(true)
    expect(reading.escaping, JSON.stringify(reading.escapingSamples)).toBe(0)
    expect(reading.preCount).toBeGreaterThan(0)
    expect(reading.clippedPreCount, 'no license entry is clipped').toBe(0)

    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
  }
})

test('the notifications hint does not leave a lone character on its last line at 1024×768 (zh)', async ({
  app
}) => {
  test.setTimeout(240_000)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  // The orphan character was reported in the Chinese UI ("打开任 / 务。"); drive that locale explicitly
  // rather than trusting the runner's system language.
  await page.evaluate(() => window.localStorage.setItem('purescience-language', 'zh'))
  await page.reload()
  await page.waitForTimeout(800)

  for (const size of SIZES) {
    await app.setMainWindowSize(size, { belowMinimum: size.width < 1100 })
    await page.waitForTimeout(250)
    const settings = await openSettings(page)
    const nav = settings.getByRole('navigation', { name: /设置|Settings/ })
    await nav
      .getByRole('button', { name: /通用|General/, exact: false })
      .first()
      .click()
    await page.waitForTimeout(350)
    const hint = page.locator('[data-slot="settings-content-scroll"]').getByText(/点击通知会把/)
    await hint.first().scrollIntoViewIfNeeded()
    const reading = await hint.first().evaluate((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0)
      const style = getComputedStyle(element)
      return {
        lineCount: rects.length,
        lineWidths: rects.map((rect) => Math.round(rect.width)),
        fontSize: parseFloat(style.fontSize)
      }
    })
    console.log(`[s3] notifications hint ${size.width}x${size.height}`, JSON.stringify(reading))
    expect(reading.lineCount).toBeGreaterThan(0)
    const lastLineWidth = reading.lineWidths[reading.lineWidths.length - 1]
    // Three CJK glyphs wide is the bar: a lone character (or two) means the line broke badly.
    expect(
      lastLineWidth,
      `last line ${lastLineWidth}px of ${reading.lineCount} lines ${JSON.stringify(reading.lineWidths)}`
    ).toBeGreaterThanOrEqual(reading.fontSize * 3 * 0.9)
  }
})
