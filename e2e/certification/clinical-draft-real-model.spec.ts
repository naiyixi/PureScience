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

// Named on purpose: the session's cwd is a workspace under the app's data root, not the repo, so the test
// has to read the exact name it asked for rather than glob for any markdown file.
const DRAFT_FILE = '研究方案-全文.md'

// Two turns, two facts.
//
// Turn one (below) asks for four chapters in the transcript: it measures whether the model can SEE the
// skill — its chapter names and placeholders — without depending on file writes.
// Pinned to ONE template on purpose: the skill ships four (方案 / 伦理 / 统计分析计划 / 病例系列) and asking
// for "the template's chapters" without naming one is ambiguous — a real model said so, correctly, and
// answered with a plan instead of a list.
//
// Turn two (the second test) asks for all sixteen chapters saved as a file. An earlier reading of this ask
// (703 characters, six chapters, 2026-12-09) was read as "the model runs out of turn budget"; a probe on
// 2026-12-11 showed the turn was actually parked on an approval card for the file write, with nobody to
// click it. Under the `full` permission tier the same ask finishes in six turns and the model verifies its
// own file (`== count == 16`, placeholders `70 / 70`). So turn two is not a stretch: it is the ask that was
// blocked by a gate. `full` is set explicitly and the session's own profile is asserted, so a run that
// silently falls back to `ask` fails here rather than timing out.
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
            setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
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
      // Since the 12-10 tier change the default is `ask`, which is correct for users but wrong for this
      // measurement: a model that runs `shell` to look around parks on an approval card nobody clicks, and
      // the 59-character transcript that follows says nothing about whether it saw the skill. The approval
      // gate has its own spec (`builtin-agent-permission.spec.ts`); this one measures skill reading, so it
      // runs on the tier where tool calls execute.
      await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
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

// ---------------------------------------------------------------------------------------------------------
// Turn two: all sixteen chapters, written to a file in the session's own workspace.
//
// The file is the claim, not the transcript. The probe measured exactly this and found the draft in
// `storage/PureScience-DEV/workspaces/<session>/研究方案-全文.md`, while the transcript held 876 characters —
// reading the transcript and calling it "truncated" was a reader mistake. So this test takes the session's
// `cwd` from `sessions.loadAll()` and reads the file there; a transcript-only pass cannot satisfy it.
//
// `full` is not "give the test a pass": the write tool is gated by the permission tier, the probe showed the
// default tier parks the turn on an approval card with no one to click it, and the product's own
// `setDefaultPermissionProfile` is the path a user takes when they do not want to be asked each time.
// ---------------------------------------------------------------------------------------------------------

const FULL_PROMPT =
  '用「中文临床文档模板」技能里的 templates/01-protocol.md（临床研究方案）：按它的原文，把这份方案的**全部 16 章**写成一份完整文档，' +
  `保存为工作区里的 ${DRAFT_FILE}。章标题用模板里的原话，每章 2 到 3 句，保留各章出现的 {{var:…}} 与 {{cite:…}} 占位符，不要省略任何一章。`

test('a real model writes all sixteen chapters to a workspace file under the full permission tier', async ({
  app
}) => {
  const template = readFileSync(TEMPLATE_PATH, 'utf8')
  const headings = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim())
  expect(headings.length).toBe(16)
  const templatePlaceholders = new Set(
    [...template.matchAll(/\{\{(?:var|cite):[^}]+\}\}/g)].map((match) => match[0])
  )

  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  await page.evaluate(
    async ({ baseUrl, model, key, providerName }) => {
      const bridge = globalThis as unknown as {
        api: {
          settings: {
            getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
            upsertProvider: (request: unknown) => Promise<unknown>
            setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
            setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
            setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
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
      await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
    },
    { baseUrl: BASE_URL, model: MODEL, key: API_KEY!, providerName: 'Electron E2E provider' }
  )

  page = await app.restart()
  await createProject(page, 'Clinical draft, sixteen chapters')

  const composer = page.getByRole('textbox', { name: 'Ask anything' })
  await composer.click()
  await page.keyboard.type(FULL_PROMPT)
  await page.keyboard.type(' ')
  await page.keyboard.type('/')

  const popup = page.getByRole('listbox', { name: 'Skill suggestions' })
  await expect(popup).toBeVisible({ timeout: 30_000 })
  const option = popup.getByRole('option').filter({ hasText: '中文临床文档模板' })
  await expect(option).toBeVisible()
  await option.click()
  await expect(page.locator('[data-skill-id="zh-clinical-documents"]')).toHaveCount(1)

  await page.getByRole('button', { name: 'Send message' }).click()

  // Read the session list for its `cwd`; the write tool resolves relative paths against it, and it is NOT
  // the process cwd (measured: `研究方案-全文.md exists=false` under the repo root). The tier is asserted
  // from the persisted session too, so "full was requested" and "full is in force" are one fact.
  //
  // Pick the session that OWNS the file, not the newest session: `updatedAt` is not present on every record
  // (measured: a fresh session came back without it, the sort fell back to an older session, and the file
  // poll then watched the wrong workspace while the model wrote 5,516 bytes into the right one).
  let draftPath = ''
  let sessionCwd = ''
  let sessionProfile = ''
  await expect
    .poll(
      async () => {
        const sessions = await page.evaluate(async () => {
          const bridge = globalThis as unknown as {
            api: {
              sessions: {
                loadAll: () => Promise<{
                  sessions?: Array<{
                    id?: string
                    cwd?: string
                    permissionProfile?: string
                    updatedAt?: number
                  }>
                }>
              }
            }
          }
          const all = await bridge.api.sessions.loadAll()
          return (all.sessions ?? []).map((item) => ({
            id: item.id,
            cwd: item.cwd,
            permissionProfile: item.permissionProfile
          }))
        })
        let best = { path: '', cwd: '', profile: '', length: 0 }
        for (const session of sessions) {
          if (!session.cwd) continue
          const candidate = join(session.cwd, DRAFT_FILE)
          try {
            const length = readFileSync(candidate, 'utf8').length
            if (length > best.length) {
              best = {
                path: candidate,
                cwd: session.cwd,
                profile: session.permissionProfile ?? '',
                length
              }
            }
          } catch {
            // Not written yet (or this session never got the turn) — keep polling.
          }
        }
        draftPath = best.path
        sessionCwd = best.cwd
        sessionProfile = best.profile
        return best.length
      },
      { timeout: 300_000, intervals: [3_000] }
    )
    .toBeGreaterThan(3_000)

  const content = readFileSync(draftPath, 'utf8')
  const normalizedDraft = content.replace(/[\s\p{P}\p{S}]/gu, '')
  const chapterTitles = [...content.matchAll(/^## (.+)$/gm)].map((match) =>
    match[1]!.replace(/[\s\p{P}\p{S}]/gu, '')
  )
  const missingChapters = headings.filter(
    (heading) => !normalizedDraft.includes(heading.replace(/[\s\p{P}\p{S}]/gu, ''))
  )
  const draftPlaceholders = new Set(
    [...content.matchAll(/\{\{(?:var|cite):[^}]+\}\}/g)].map((match) => match[0])
  )
  const missingPlaceholders = [...templatePlaceholders].filter(
    (placeholder) => !draftPlaceholders.has(placeholder)
  )

  console.log(`[p18-real] full: session=${sessionCwd} profile=${sessionProfile}`)
  console.log(
    `[p18-real] full: bytes=${Buffer.byteLength(content, 'utf8')} chars=${content.length} h2=${chapterTitles.length} placeholders=${draftPlaceholders.size}/${templatePlaceholders.size}`
  )
  console.log(`[p18-real] full: h2 titles: ${chapterTitles.join(' | ')}`)
  if (missingChapters.length > 0)
    console.log(`[p18-real] full: missing chapters: ${missingChapters.join(' | ')}`)
  if (missingPlaceholders.length > 0)
    console.log(`[p18-real] full: missing placeholders: ${missingPlaceholders.join(' | ')}`)

  expect(sessionProfile).toBe('full')
  // Sixteen, counted on the file's own `## ` lines — not "sixteen titles appear somewhere in the prose".
  expect(chapterTitles.length).toBe(16)
  expect(missingChapters).toEqual([])
  // The template's placeholders are the part a reader must fill in later; dropping them silently would make
  // the draft look finished. All 66 distinct tokens must survive.
  expect(missingPlaceholders).toEqual([])
  expect(draftPlaceholders.size).toBeGreaterThanOrEqual(66)
})
