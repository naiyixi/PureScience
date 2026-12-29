import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { test } from '../fixtures/electron-app'

/**
 * PB-10 follow-up: after the UI de-AI P0 typography change (every text-[8px]…text-[11.5px] became
 * text-xs / 12px, 601 places), the evidence doc left one open item: "真窗口溢出复测". This spec is that
 * probe, kept as a gate: at the two reachable window widths (1280x800 and the app's own minimum 1100x800)
 * it asserts (a) no text-bearing leaf renders below 12px and (b) no leaf is clipped, spills out of its
 * bordered box, or crosses the viewport edge. Surfaces: conversation, Files, Settings (every nav panel),
 * and the New project dialog. Messages follow the same detector categories as docs/evidence/
 * 2026-12-27-ui-surface-survey-round2.md.
 */

type Issue = { kind: string; detail: string }

const SCAN = (selector: string): { issues: Issue[]; leaves: number; texts: number } => {
  const root = document.querySelector(selector)
  if (!root) return { issues: [{ kind: 'missing-root', detail: selector }], leaves: 0, texts: 0 }
  const issues: Issue[] = []
  const all = Array.from(root.querySelectorAll('*'))
  let leaves = 0
  let texts = 0
  const describe = (el: Element): string => {
    const cls = (el.getAttribute('class') ?? '').slice(0, 60)
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `<${el.tagName.toLowerCase()} class="${cls}"> "${text}"`
  }
  for (const el of all) {
    const tag = el.tagName.toLowerCase()
    if (
      ['script', 'style', 'svg', 'path', 'canvas', 'img', 'input', 'textarea', 'select'].includes(
        tag
      )
    )
      continue
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    // sr-only helpers (1x1 box + clip rect / clip-path) are for screen readers, not visible text.
    if ((style.clip && style.clip !== 'auto') || (style.clipPath && style.clipPath !== 'none'))
      continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const ownText = Array.from(el.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 0
    )
    if (!ownText) continue
    texts += 1
    const fontSize = parseFloat(style.fontSize)
    if (fontSize < 12) issues.push({ kind: 'tiny-font', detail: `${fontSize}px | ${describe(el)}` })
    const selfClipped =
      ['hidden', 'clip'].includes(style.overflowX) || ['hidden', 'clip'].includes(style.overflowY)
    const ellipsis =
      style.textOverflow === 'ellipsis' ||
      (style as unknown as { webkitLineClamp?: string }).webkitLineClamp !== 'none'
    if (selfClipped) {
      const clippedX = el.scrollWidth > el.clientWidth + 1
      const clippedY = el.scrollHeight > el.clientHeight + 1
      if ((clippedX || clippedY) && !ellipsis) {
        issues.push({
          kind: 'clipped',
          detail: `${el.clientWidth}x${el.clientHeight} vs ${el.scrollWidth}x${el.scrollHeight} | ${describe(el)}`
        })
      }
      if (ellipsis) continue
    }
    // over-box: a text range wider than the nearest bordered/rounded ancestor box.
    let box: Element | null = el.parentElement
    while (box && box !== root.parentElement) {
      const bs = getComputedStyle(box)
      const bordered =
        parseFloat(bs.borderTopWidth) > 0 ||
        parseFloat(bs.borderLeftWidth) > 0 ||
        parseFloat(bs.borderRadius) > 0
      if (bordered && box.getBoundingClientRect().width > 0) break
      box = box.parentElement
    }
    if (box && box !== root.parentElement) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const textRect = range.getBoundingClientRect()
      const boxRect = box.getBoundingClientRect()
      if (
        textRect.width > 0 &&
        (textRect.right > boxRect.right + 1 || textRect.left < boxRect.left - 1)
      ) {
        issues.push({
          kind: 'over-box',
          detail: `text ${Math.round(textRect.left)}..${Math.round(textRect.right)} vs box ${Math.round(boxRect.left)}..${Math.round(boxRect.right)} | ${describe(el)}`
        })
      }
    }
    if (rect.right > window.innerWidth + 1 || rect.left < -1) {
      issues.push({
        kind: 'beyond-viewport-x',
        detail: `left ${Math.round(rect.left)} right ${Math.round(rect.right)} viewport ${window.innerWidth} | ${describe(el)}`
      })
    }
    leaves += 1
  }
  return { issues, leaves, texts }
}

const scan = async (page: Page, label: string, selector: string, sink: string[]): Promise<void> => {
  const result = await page.evaluate(SCAN, selector)
  console.log(
    `[typo] ${label} leaves=${result.leaves} texts=${result.texts} issues=${result.issues.length}`
  )
  sink.push(
    `[typo] ${label} leaves=${result.leaves} texts=${result.texts} issues=${result.issues.length}`
  )
  for (const issue of result.issues.slice(0, 16)) {
    console.log(`[typo]   ${issue.kind} | ${issue.detail}`)
    sink.push(`[typo]   ${issue.kind} | ${issue.detail}`)
  }
  if (result.issues.length === 0) return
  const tiny = result.issues.filter((i) => i.kind === 'tiny-font')
  const layout = result.issues.filter((i) => i.kind !== 'tiny-font')
  // Report, don't throw on a single surface; the assertion comes after all surfaces are collected.
  sink.push(`[typo]   (tiny=${tiny.length} layout=${layout.length})`)
}

const createProject = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'New project' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await dialog.getByLabel('Name').fill('Typography overflow survey')
  await dialog.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { name: 'New conversation' })).toBeVisible()
}

test('typography gate: >=12px text and no clipped/over-box/beyond-viewport leaves at 1280 and 1100', async ({
  app
}) => {
  test.setTimeout(240_000)
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page)
  await page
    .getByRole('textbox', { name: 'Ask anything' })
    .fill('Summarize the deterministic fixture.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(
    page
      .getByRole('region', { name: 'Conversation' })
      .getByText('Deterministic reply: Summarize the deterministic fixture.', { exact: true })
  ).toBeVisible()

  const sink: string[] = []
  for (const width of [1280, 1100]) {
    await app.setMainWindowSize({ width, height: 800 })
    await page.waitForTimeout(250)
    await scan(page, `${width} conversation`, '[role="main"], main', sink)
    await page.getByRole('button', { name: 'Files', exact: true }).click()
    await page.waitForTimeout(200)
    await scan(page, `${width} files`, '[role="main"], main', sink)

    // Home (project list) + New project dialog
    await page.getByRole('button', { name: 'All projects' }).click()
    await page.waitForTimeout(200)
    await scan(page, `${width} home`, '[role="main"], main', sink)
    await page.getByRole('button', { name: 'New project' }).click()
    await expect(page.getByRole('dialog', { name: 'New project' })).toBeVisible()
    await scan(page, `${width} new-project-dialog`, '[role="dialog"]', sink)
    await page.keyboard.press('Escape')

    // Settings dialog: every navigation panel.
    await page
      .getByRole('button', { name: /^(Model settings|Settings)$/ })
      .first()
      .click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings).toBeVisible()
    const nav = settings.getByRole('navigation', { name: 'Settings' })
    const names = await nav.getByRole('button').allTextContents()
    for (const name of names) {
      const label = name.trim()
      if (!label) continue
      await nav.getByRole('button', { name: label, exact: true }).click()
      await page.waitForTimeout(120)
      await scan(page, `${width} settings/${label}`, '[role="dialog"]', sink)
    }
    await settings.getByRole('button', { name: 'Close settings' }).click()
    // Back to the project session for the next width: the sidebar project button returns to the workspace.
    await page
      .getByRole('button', { name: /Typography overflow survey/ })
      .first()
      .click()
    await page
      .getByRole('button', { name: /Session status/ })
      .first()
      .click()
    await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible()
  }
  console.log(sink.join('\n'))

  const tiny = sink.filter((line) => line.includes('tiny-font'))
  const layout = sink.filter(
    (line) =>
      line.includes('clipped') ||
      line.includes('over-box') ||
      line.includes('beyond-viewport-x') ||
      line.includes('missing-root')
  )
  expect(tiny, `tiny-font findings:\n${tiny.join('\n')}`).toEqual([])
  expect(layout, `layout findings:\n${layout.join('\n')}`).toEqual([])
})
