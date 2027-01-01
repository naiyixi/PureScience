import { expect } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '../fixtures/electron-app'

// Real-window zh copy sweep for S4 (docs/plan-2026-12-31-v3.2.8-stability-ui-and-deepseek-harness.md §S4).
//
// The static guard (`scripts/check-ui-copy-guard.mjs`) reads JSX source; this case reads what the app
// actually shows. In the Chinese UI it walks every settings panel and looks for a run of four or more
// ASCII words — the shape an untranslated English sentence has — while tolerating names that stay Latin
// in every language (PureScience, Claude Code, GitHub, model/endpoint names, paths, CLI commands).
//
// Before S4 (measured 2026-12-31 with the same walk): the General panel showed "System / Light / Dark",
// the data-root warning and the CLI PATH hint were plain English, and the licensing panel exposed
// `endpoint_register`.

/** Four-plus ASCII words in a row; names and tokens are filtered below. */
const ENGLISH_RUN = /[A-Za-z][A-Za-z'’-]*(?:[\s,.;:!?]+[A-Za-z][A-Za-z'’-]*){3,}/g

/** Names, commands and identifiers that are legitimately Latin in the Chinese UI. */
const ALLOWED_SNIPPETS = [
  'PureScience',
  'Claude Code',
  'Claude',
  'GitHub',
  'DeepSeek',
  'Anthropic',
  'OpenAI',
  'MCP',
  'Dock',
  'Endpoint',
  'IdentityFile',
  'ssh-agent',
  'xychart',
  'y-axis',
  'bar/line',
  'PATH',
  '~/.ssh/config',
  '~/.claude',
  '$SCRATCH',
  '.ipynb'
]

const stripAllowed = (text: string): string =>
  ALLOWED_SNIPPETS.reduce((acc, name) => acc.split(name).join(' '), text)

/**
 * Panels whose body is external catalogue data (skill manifests, connector descriptions shipped with the
 * app) — those arrive as English data, not UI copy this sweep speaks for.
 */
const DATA_PANELS = ['技能', '连接器']

/** The legal copyright line stays as the company wrote it. */
const COPYRIGHT = /©\s*\d{4}\s+ZEROLINK\. All rights reserved\./

test('the Chinese settings UI shows no hardcoded English sentence in any panel', async ({
  app
}) => {
  test.setTimeout(300_000)
  await app.completeOnboarding()
  const page = await app.configureFakeAgent()
  await page.evaluate(() => window.localStorage.setItem('purescience-language', 'zh'))
  await page.reload()
  await page.waitForTimeout(900)
  await app.setMainWindowSize({ width: 1280, height: 800 }, { belowMinimum: false })
  await page.waitForTimeout(250)

  if (!(await page.getByRole('dialog', { name: /设置/ }).isVisible())) {
    await page
      .getByRole('button', { name: /^(模型设置|设置|Model settings|Settings)$/ })
      .first()
      .click()
  }
  const settings = page.getByRole('dialog', { name: /设置/ })
  await expect(settings).toBeVisible()

  const nav = settings.getByRole('navigation', { name: /设置/ })
  const buttons = nav.locator('button')
  const count = await buttons.count()
  const findings: Array<{ panel: string; snippet: string }> = []
  let panelsChecked = 0
  let generalShot = false

  for (let index = 0; index < count; index += 1) {
    const button = buttons.nth(index)
    const label = ((await button.textContent()) ?? '').trim()
    if (!label || (await button.isDisabled())) continue
    await button.click()
    await page.waitForTimeout(350)
    panelsChecked += 1
    const text = await page.evaluate(() => {
      const scroll = document.querySelector<HTMLElement>('[data-slot="settings-content-scroll"]')
      return scroll?.innerText ?? ''
    })
    if (label.includes('通用') && !generalShot) {
      await page.screenshot({ path: 'docs/evidence/2026-12-31-s4-zh-general.png' })
      generalShot = true
    }
    if (DATA_PANELS.includes(label)) continue
    for (const match of text.replace(COPYRIGHT, ' ').matchAll(ENGLISH_RUN)) {
      const snippet = stripAllowed(match[0])
      // After removing the allowed names a snippet may be left with identifiers/paths only.
      const words = snippet.match(/[A-Za-z][A-Za-z'’-]{2,}/g) ?? []
      if (words.length >= 3) findings.push({ panel: label, snippet: match[0].trim() })
    }
  }

  const perPanel: Record<string, number> = {}
  for (const finding of findings) perPanel[finding.panel] = (perPanel[finding.panel] ?? 0) + 1
  console.log(`[s4] panels=${panelsChecked} findings=${findings.length}`, JSON.stringify(perPanel))
  // Optional dump for a local sweep; kept behind an env dir so the spec writes no fixed /tmp path.
  const dumpDir = process.env.PURESCIENCE_E2E_COPY_DUMP
  if (dumpDir) {
    await mkdir(dumpDir, { recursive: true })
    await writeFile(join(dumpDir, 's4-zh-findings.json'), JSON.stringify(findings, null, 1))
  }
  await mkdir('docs/evidence', { recursive: true }).catch(() => undefined)
  expect(panelsChecked, 'settings panels walked').toBeGreaterThanOrEqual(15)
  expect(findings, JSON.stringify(findings, null, 2)).toEqual([])
})
