import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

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
const PROMPT =
  '用「中文临床文档模板」技能：按模板自己的章节顺序，把每一章的标题原样列出来，每章后面用一句话说明这一章要写什么，' +
  '最后列出至少要保留的 {{var:…}} 与 {{cite:…}} 占位符。不要写成完整正文。'

test.skip(
  API_KEY === undefined || API_KEY.length === 0,
  'No DEEPSEEK_API_KEY in the environment — a real-model reading cannot be faked, so this run is skipped rather than stubbed.'
)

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

  await page.getByRole('button', { name: 'Send message' }).click()

  // A real turn: no fixture answering. Read back EVERY assistant body, not just the last one — measured
  // 2026-12-09: the last node held a 374-character fragment that ended mid-sentence ("…草稿结构清单 —"),
  // so "the model wrote little" was my reader, not the model. The turn's prose can be split across nodes.
  const bodies = page.locator('[data-slot="assistant-message-body"]')
  const readDraft = async (): Promise<string> =>
    (await bodies.allInnerTexts().catch(() => [] as string[])).join('\n').trim()
  await expect
    .poll(async () => (await readDraft()).length, { timeout: 300_000 })
    .toBeGreaterThan(400)

  const draft = await readDraft()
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

  expect(draft.length).toBeGreaterThan(200)
  // The answer has to be the skill's own document, not generic advice: most of the chapters the template
  // names must appear by name. If the body never reaches the model this count is 0 (it was 0 before the fix).
  expect(matched.length).toBeGreaterThanOrEqual(Math.ceil(headings.length * 0.6))
  expect(placeholders).toBeGreaterThan(0)
})
