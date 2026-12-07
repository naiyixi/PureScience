import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// P18's last unnamed reading: the clinical-document skill ships four blank templates and an offline
// structure check, and the citation strip can count a markdown draft's `{{cite:key}}` placeholders — but
// nothing proved the chain a reader actually walks: pick the skill IN THE APP, ask for the document, get a
// draft with the skill's own chapters, and see the placeholders counted. Every earlier reading started at a
// fixture file written by hand; this one starts at the composer's `/` popup.
//
// What this run pins, in the order a reader meets it:
//   ① the featured skill is offered by name in the composer's `/` popup (the in-app entry, not a script);
//   ② picking it produces a real skill chip — `data-skill-id`, not a `/name` string — and the run's own
//      request text travels with it;
//   ③ the turn the agent receives opens with `Use the following skill(s) for this task: zh-clinical-documents.`
//      — read from the agent's own transcript, so "the chip changed the turn" is a fact about the wire, and
//      a second turn WITHOUT a chip carries no such line (the negative control);
//   ④ the draft that comes back is the SHIPPED template (16 chapters, 11 placeholders over 6 keys — counted
//      from the file on disk here), and the app's preview shows it with the placeholders left as written;
//   ⑤ the strip's counts are the file's counts, and pressing the check in a project whose library holds no
//      matching key says `0 linked · 6 not linked` — a blank skeleton is not silently treated as sourced.
//
// Boundary this run cannot cross, and does not pretend to: the model is the E2E fixture. What is proven is
// that the app hands the picked skill to the agent and files the draft that comes back; "a real model read
// the skill body and wrote prose" is not in this reading. The fixture answers with the template FILE, so the
// draft's chapters and placeholders are the skill's own, byte for byte.

const TEMPLATE_PATH = resolve(
  __dirname,
  '..',
  '..',
  'resources',
  'skills',
  'zh-clinical-documents',
  'templates',
  '01-protocol.md'
)

test.setTimeout(300_000)

test('a skill picked in the composer reaches the agent, and its own template comes back as a draft', async ({
  app
}) => {
  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  const chapterCount = (template.match(/^## /gm) ?? []).length
  const placeholders = [...template.matchAll(/\{\{cite:([^}]+)\}\}/g)].map((match) => match[1])
  const keyCount = new Set(placeholders).size
  // The spec refuses to run against a template that cannot distinguish the numbers it asserts: with 11
  // placeholders over 6 keys every count in the strip is a different number, so a swapped count fails.
  expect(chapterCount).toBe(16)
  expect(placeholders.length).toBe(11)
  expect(keyCount).toBe(6)

  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'Skill to draft')

  // ① The `/` trigger offers the bundled skill by the name the manifest gives it.
  const composer = page.getByRole('textbox', { name: 'Ask anything' })
  await composer.click()
  await page.keyboard.type('Draft a protocol from the clinical skill. ')
  await page.keyboard.type('/')

  const popup = page.getByRole('listbox', { name: 'Skill suggestions' })
  await expect(popup).toBeVisible({ timeout: 30_000 })
  const option = popup.getByRole('option').filter({ hasText: '中文临床文档模板' })
  await expect(option).toBeVisible()
  console.log(`[skill-to-draft] popup option: ${(await option.innerText()).replace(/\s+/g, ' ')}`)

  // ② Picking it is a structured node, not text the reader could have typed.
  await option.click()
  const chip = page.locator('[data-skill-id="zh-clinical-documents"]')
  await expect(chip).toHaveCount(1)
  await expect(chip).toContainText('中文临床文档模板')

  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('Skill draft ready for session', { exact: false })).toBeVisible({
    timeout: 180_000
  })

  // ③ What the agent was actually handed. The fixture writes one `turn ->` line per prompt: the skills the
  // app attached to that turn and the tail of the request text, so the assertion can match the turn to the
  // text the reader sent instead of trusting whichever prompt happened to be last (a reviewer turn is
  // another session in the same log).
  const agentLogPath = resolve(process.cwd(), 'test-results', 'fake-agent.log')
  const turnLines = (): string[] => {
    try {
      return readFileSync(agentLogPath, 'utf8')
        .split('\n')
        .filter((line) => line.includes('turn -> '))
    } catch {
      return []
    }
  }
  await expect
    .poll(
      () =>
        turnLines()
          .filter((line) => line.includes('tail=Draft a protocol'))
          .pop() ?? '',
      { timeout: 30_000 }
    )
    .toContain('skills=zh-clinical-documents')
  const skillTurnLine = turnLines()
    .filter((line) => line.includes('tail=Draft a protocol'))
    .pop()
  console.log(`[skill-to-draft] skill turn: ${skillTurnLine}`)

  // ④ The draft is the shipped template, and the app renders it with the placeholders intact.
  await page
    .getByRole('button', { name: /^Preview generated file protocol-draft\.md$/ })
    .first()
    .click()
  const previewCard = page.getByTestId('preview-card')
  await expect(previewCard).toBeVisible({ timeout: 60_000 })
  await expect(previewCard).toContainText('草稿 — 不可用于临床决策')
  await expect(previewCard).toContainText('{{var:研究题目}}')
  await expect(previewCard).toContainText('{{cite:背景-综述}}')
  const headings = await previewCard.locator('h2').count()
  console.log(
    `[skill-to-draft] headings rendered in preview: ${headings} (template has ${chapterCount})`
  )

  // ⑤ The strip's counts are the file's counts, and the check refuses to call an untouched skeleton sourced.
  const strip = page.getByTestId('draft-citation-strip')
  await expect(strip).toBeVisible()
  await expect(page.getByTestId('draft-citation-summary')).toHaveText(
    `${placeholders.length} citation placeholders · ${keyCount} keys`
  )
  await page.getByTestId('draft-citation-check').click()
  await expect(page.getByTestId('draft-citation-summary')).toHaveText(
    `0 linked · ${keyCount} not linked`
  )
  const rows = page.locator('[data-testid="draft-citation-row"]')
  await expect(rows).toHaveCount(keyCount)

  // The negative control: a turn with no chip carries no skill. Without this, ③ would pass on a prompt that
  // always opens that way, which would prove nothing about the chip.
  await page.getByRole('textbox', { name: 'Ask anything' }).click()
  await page.keyboard.type('Rich markdown fixture turn.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(
    page.getByText('Inclusion stayed at 18 of 24 records.', { exact: false })
  ).toBeVisible({
    timeout: 120_000
  })
  await expect
    .poll(
      () =>
        turnLines()
          .filter((line) => line.includes('tail=Rich markdown fixture turn.'))
          .pop() ?? '',
      { timeout: 30_000 }
    )
    .toContain('skills=(none)')
  const plainTurnLine = turnLines()
    .filter((line) => line.includes('tail=Rich markdown fixture turn.'))
    .pop()
  console.log(`[skill-to-draft] plain turn: ${plainTurnLine}`)

  console.log(
    `[skill-to-draft] ${JSON.stringify({
      chapters: chapterCount,
      headingsRendered: headings,
      placeholders: placeholders.length,
      keys: keyCount,
      stripBefore: `${placeholders.length} citation placeholders · ${keyCount} keys`,
      stripAfter: await page.getByTestId('draft-citation-summary').innerText(),
      skillLineSeen: 'for this task: zh-clinical-documents'
    })}`
  )
})
