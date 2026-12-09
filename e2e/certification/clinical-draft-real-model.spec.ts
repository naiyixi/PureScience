import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// P18's remaining cell: every earlier reading of 「技能 → 成稿」 used the E2E fixture as the model, so the
// draft that came back was the template file itself. The sentence "a real model read the skill body and
// wrote prose" was explicitly out of scope in `skill-to-draft.spec.ts`. This spec crosses exactly that
// boundary and nothing else: the provider is a real OpenAI-compatible endpoint, the turn is a real one, and
// the assertions are about what a real model produced from the skill.
//
// It skips when no key is present **and says so**: a stub would measure nothing here, and a green run
// against a stub would be a false claim about P18.
//
// Run it with:
//   set -a; . ~/.hermes/.env; set +a
//   npx playwright test e2e/certification/clinical-draft-real-model.spec.ts

const API_KEY = process.env.DEEPSEEK_API_KEY
const BASE_URL = process.env.PURESCIENCE_E2E_REAL_BASE_URL ?? 'https://api.deepseek.com'
const MODEL = process.env.PURESCIENCE_E2E_REAL_MODEL ?? 'deepseek-chat'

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

// The ask is deliberately structural, not a full document: this spec measures whether the model can SEE the
// skill (its chapters and placeholders). A first attempt asked for 600 characters of prose and the turn
// exceeded the app's request budget; a shorter, checkable ask measures the same thing without burying the
// reading in a timeout.
// Pinned to ONE template on purpose: the skill ships four (方案 / 伦理 / 统计分析计划 / 病例系列) and asking
// for "the template's chapters" without naming one is ambiguous — a real model said so, correctly, and
// answered with a plan instead of a list.
// Scope is bounded on purpose. Asking for all 16 chapters measured 703 characters and stopped after six —
// the model was working inside a turn budget, not dodging the work. Writing the first four chapters IS the
// claim P18 makes ("a real model writes from the skill"), and it is checkable: those four titles must appear
// by name, with the template's own placeholders kept.
const PROMPT =
  '用「中文临床文档模板」技能里的 templates/01-protocol.md（临床研究方案）：按它的原文，写这份方案的**前四章**，' +
  '章标题用模板里的原话，每章 3 到 5 句，保留该章出现的 {{var:…}} 与 {{cite:…}} 占位符，不要写后面的章节。'

test.skip(
  API_KEY === undefined || API_KEY.length === 0,
  'No DEEPSEEK_API_KEY in the environment — a real-model reading cannot be faked, so this run is skipped rather than stubbed.'
)

// The chip existing in the window and the chip travelling with the request are two different facts: two runs
// of this spec had the chip on screen and an empty `forcedSkillIds` on the wire (no `builtin turn skill
// presentation` line at all), and the model then went looking for files instead of writing. Count the
// telemetry line before and after the turn so a lost chip fails here, named, instead of as a short answer.
const presentationCount = (): number => {
  const dir = resolve(process.cwd(), 'test-results', 'app-process')
  try {
    return (
      readdirSync(dir)
        .filter((name) => name.includes('clinical-dra'))
        .map((name) => readFileSync(join(dir, name), 'utf8'))
        .join('\n')
        .split('builtin turn skill presentation').length - 1
    )
  } catch {
    return 0
  }
}

test.setTimeout(420_000)

test('a real model reads the clinical skill and writes a draft with the template’s own chapters', async ({
  app
}) => {
  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  const headings = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim())
  expect(headings.length).toBeGreaterThanOrEqual(10)

  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  // Point the ACTIVE provider at a real endpoint. Same channel the settings window uses; the key travels
  // from the process environment into the renderer and is never printed.
  await page.evaluate(
    async ({ baseUrl, model, key, providerName }) => {
      const bridge = globalThis as unknown as {
        api: {
          settings: {
            getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
            upsertProvider: (request: unknown) => Promise<unknown>
            setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
            setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
          }
        }
      }
      const settings = await bridge.api.settings.getSettings()
      const existing = (settings.providers ?? []).find((item) => item.name === providerName)
      if (!existing) throw new Error('The E2E provider is not in the settings view.')
      await bridge.api.settings.upsertProvider({
        id: existing.id,
        type: 'custom',
        name: providerName,
        apiEndpoints: ['openai'],
        baseUrl,
        model,
        key
      })
      await bridge.api.settings.setActiveProvider({ id: existing.id, model })
      await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
    },
    { baseUrl: BASE_URL, model: MODEL, key: API_KEY!, providerName: 'Electron E2E provider' }
  )

  page = await app.restart()
  await createProject(page, 'Clinical draft, real model')

  const composer = page.getByRole('textbox', { name: 'Ask anything' })
  await composer.click()
  await page.keyboard.type(PROMPT)
  // The `/` trigger only fires at a word boundary: without the trailing space the string is just text.
  await page.keyboard.type(' ')
  await page.keyboard.type('/')

  const popup = page.getByRole('listbox', { name: 'Skill suggestions' })
  await expect(popup).toBeVisible({ timeout: 30_000 })
  const option = popup.getByRole('option').filter({ hasText: '中文临床文档模板' })
  await expect(option).toBeVisible()
  await option.click()
  await expect(page.locator('[data-skill-id="zh-clinical-documents"]')).toHaveCount(1)

  const presentationsBefore = presentationCount()
  await page.getByRole('button', { name: 'Send message' }).click()

  // Named failure instead of a mysterious short answer: if the pick never reaches main, this stops here.
  await expect.poll(presentationCount, { timeout: 90_000 }).toBeGreaterThan(presentationsBefore)

  // A real turn: no fixture answering. Read back EVERY assistant body, not just the last one — measured
  // 2026-12-09: the last node held a 374-character fragment that ended mid-sentence ("…草稿结构清单 —"),
  // so "the model wrote little" was my reader, not the model. The turn's prose can be split across nodes.
  const bodies = page.locator('[data-slot="assistant-message-body"]')
  const readDraft = async (): Promise<string> =>
    (await bodies.allInnerTexts().catch(() => [] as string[])).join('\n').trim()
  await expect
    .poll(async () => (await readDraft()).length, { timeout: 300_000 })
    .toBeGreaterThan(400)
  const streamed = await readDraft()

  // Read it back from the re-mounted transcript, not from the streaming DOM: three runs measured 223 / 374 /
  // 435 characters that each ended mid-sentence, which says more about when the reader looked than about
  // what the model wrote. A restart re-mounts the persisted messages.
  page = await app.restart()
  await page.waitForTimeout(3_000)
  const draft = (await readDraft()) || streamed
  console.log(`[p18-real] streamed=${streamed.length} persisted=${draft.length}`)
  // A model paraphrases headings ("一、方案基本信息" for "## 一、方案基本信息"), so compare on the text
  // with punctuation, numbering separators and spacing removed: this measures whether the chapter is
  // present, not whether the model retyped the markdown.
  const normalizeHeading = (value: string): string =>
    value.replace(/^[\d一二三四五六七八九十]+[、.．)）\s]+/, '').replace(/[\s\p{P}\p{S}]/gu, '')
  const haystack = normalizeHeading(draft)
  const matched = headings.filter((heading) => {
    const needle = normalizeHeading(heading)
    return needle.length > 2 && haystack.includes(needle)
  })
  const placeholders = [...draft.matchAll(/\{\{(?:var|cite):[^}]+\}\}/g)].length

  console.log(`[p18-real] model=${MODEL} base=${BASE_URL}`)
  console.log(
    `[p18-real] chars=${draft.length} placeholders=${placeholders} chapters=${matched.length}/${headings.length}`
  )
  console.log(`[p18-real] chapters matched: ${matched.slice(0, 8).join(' | ')}`)
  console.log(`[p18-real] head: ${draft.slice(0, 200).replace(/\s+/g, ' ')}`)

  expect(draft.length).toBeGreaterThan(400)
  // The four chapters asked for must appear by the template's own names — this is what separates "the model
  // saw the skill" from "the model wrote a plausible protocol". Before the skill reached it, this was 0.
  console.log(`[p18-real] first four titles present: ${matched.slice(0, 4).join(' | ')}`)
  expect(matched.length).toBeGreaterThanOrEqual(4)
  expect(placeholders).toBeGreaterThan(0)
})
