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

// N28 instability closure: a three-run probe on a quiet machine gave 2 passes (1.2 m, 1.5 m) and one
// 9.7 m failure where the model never wrote the file within the 540 s poll. Per the plan's criterion the
// protocol whole-document case now keeps the long poll AND gets exactly one bounded retry, recording which
// attempt produced the draft. The other cases in this file stay unretried.
test.describe('protocol whole document (bounded retry)', () => {
  test.describe.configure({ retries: 1 })

  test('a real model writes all sixteen chapters to a workspace file under the full permission tier', async ({
    app
  }, testInfo) => {
    // Same budget as the other three whole-document templates below: this protocol run once missed the
    // 300 s poll under heavy load and left no file (N28 note). Playwright's single retry gives a second
    // attempt; the reading logs which attempt succeeded.
    test.setTimeout(720_000)
    console.log(`[p18-real] full: attempt=${testInfo.retry + 1}`)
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
        { timeout: 540_000, intervals: [3_000] }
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
})

// ---------------------------------------------------------------------------------------------------------
// The other three templates: the 12-13 reading only covered `01-protocol.md`. The remaining gap in N28 was
// that 伦理 / 统计分析计划 / 病例系列 had offline structure checks but no real-model draft reading — so
// "a real model drafts from the skill" was only shown for one of the four scaffolds.
//
// Each template asks for its OWN first four chapters by file name and asserts the four chapter titles that
// appear are the ones that template carries (and at least one placeholder token from that template's own
// chapter text). A model that ignored the requested file and wrote a protocol draft would fail here.
// ---------------------------------------------------------------------------------------------------------

const OTHER_TEMPLATES = [
  { id: '02-ethics-submission', file: '02-ethics-submission.md', label: '伦理审查送审材料' },
  {
    id: '03-statistical-analysis-plan',
    file: '03-statistical-analysis-plan.md',
    label: '统计分析计划'
  },
  { id: '04-case-series', file: '04-case-series.md', label: '病例系列报告' }
] as const

const normalizeChapterText = (value: string): string =>
  value.replace(/^[\d一二三四五六七八九十]+[、.．)）\s]+/, '').replace(/[\s\p{P}\p{S}]/gu, '')

// Under the `full` tier a real model sometimes writes the draft to a workspace file and answers the
// transcript with a summary (measured: 04-case-series put all four chapters in `病例系列报告-前四章-v0.1.md`).
// The reading is about what the model produced, so look in both places: the transcript bodies and every
// markdown file under each session's own `cwd` (read from `sessions.loadAll()`, not the process cwd).
const collectMarkdownText = (dir: string, depth = 0): string => {
  if (depth > 2) return ''
  let entries: Array<{ name: string; isDirectory: () => boolean }> = []
  try {
    entries = readdirSync(dir, { withFileTypes: true }) as unknown as Array<{
      name: string
      isDirectory: () => boolean
    }>
  } catch {
    return ''
  }
  let out = ''
  for (const entry of entries) {
    const name = entry.name
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    if (entry.isDirectory()) {
      out += collectMarkdownText(full, depth + 1)
      continue
    }
    if (!name.toLowerCase().endsWith('.md')) continue
    try {
      out += `\n${readFileSync(full, 'utf8')}`
    } catch {
      // Unreadable mid-write — the next poll reads again.
    }
  }
  return out
}

for (const template of OTHER_TEMPLATES) {
  test(`a real model drafts the first four chapters of ${template.file} (${template.label})`, async ({
    app
  }) => {
    const templatePath = resolve(
      __dirname,
      '..',
      '..',
      'resources',
      'skills',
      'zh-clinical-documents',
      'templates',
      template.file
    )
    const templateText = readFileSync(templatePath, 'utf8')
    const headingMatches = [...templateText.matchAll(/^## .*$/gm)]
    const headings = [...templateText.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim())
    expect(headings.length).toBeGreaterThanOrEqual(10)

    // Placeholders inside the first four chapters only: the ask is chapters 1–4, so tokens from later
    // chapters are not expected to appear. `{{?var:…}}` is the optional form the earlier regex missed.
    const firstFour = templateText.slice(
      headingMatches[0]!.index,
      headingMatches[4]?.index ?? templateText.length
    )
    const chapterPlaceholders = new Set(
      [...firstFour.matchAll(/\{\{\??(?:var|cite):[^}]+\}\}/g)].map((match) => match[0])
    )
    expect(chapterPlaceholders.size).toBeGreaterThan(0)

    const prompt =
      `用「中文临床文档模板」技能里的 templates/${template.file}（${template.label}）：按它的原文，` +
      '写这份文档的**前四章**，章标题用模板里的原话，每章 3 到 5 句，' +
      '把原文中出现的 {{var:…}} / {{?var:…}} / {{cite:…}} 占位符逐字原样保留，不要写后面的章节。'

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
    await createProject(page, `Clinical draft, ${template.id}`)

    const composer = page.getByRole('textbox', { name: 'Ask anything' })
    await composer.click()
    await page.keyboard.type(prompt)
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
    await expect.poll(presentationCount, { timeout: 90_000 }).toBeGreaterThan(presentationsBefore)

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const readTranscript = async (): Promise<string> =>
      (await bodies.allInnerTexts().catch(() => [] as string[])).join('\n').trim()
    const readProduced = async (): Promise<string> => {
      const transcript = await readTranscript()
      const dirs = await page.evaluate(async () => {
        const bridge = globalThis as unknown as {
          api: { sessions: { loadAll: () => Promise<{ sessions?: Array<{ cwd?: string }> }> } }
        }
        const all = await bridge.api.sessions.loadAll()
        return (all.sessions ?? []).map((item) => item.cwd ?? '').filter((cwd) => cwd.length > 0)
      })
      const filesText = dirs.map((dir) => collectMarkdownText(dir)).join('\n')
      return `${transcript}\n${filesText}`
    }
    // Wait for the four chapter headings themselves, not a length threshold: a real model opens with a
    // short acknowledgement (measured 259 characters), and a length poll returned before any chapter was
    // written. The four titles only appear once the model has actually drafted from this template.
    await expect
      .poll(
        async () => {
          const text = normalizeChapterText(await readProduced())
          return headings.filter((heading) => {
            const needle = normalizeChapterText(heading)
            // Length 2 is a real title here (二、摘要 → 摘要, 三、引言 → 引言); a `> 2` threshold dropped
            // both and made 04-case-series read as "two chapters missing" when it had all four.
            return needle.length >= 2 && text.includes(needle)
          }).length
        },
        { timeout: 300_000, intervals: [3_000] }
      )
      .toBeGreaterThanOrEqual(4)
    await page.waitForTimeout(4_000)
    const draft = await readProduced()
    const haystack = normalizeChapterText(draft)
    const matched = headings.filter((heading) => {
      const needle = normalizeChapterText(heading)
      return needle.length >= 2 && haystack.includes(needle)
    })
    const placeholders = [...draft.matchAll(/\{\{\??(?:var|cite):[^}]+\}\}/g)].map(
      (match) => match[0]
    )
    const ownPlaceholders = [...new Set(placeholders)].filter((token) =>
      chapterPlaceholders.has(token)
    )

    console.log(
      `[p18-real] ${template.id}: chars=${draft.length} chapters=${matched.slice(0, 4).join(' | ')}`
    )
    console.log(
      `[p18-real] ${template.id}: placeholders=${placeholders.length} own-in-first-four=${ownPlaceholders.length}/${chapterPlaceholders.size}`
    )

    expect(draft.length).toBeGreaterThan(250)
    expect(matched.length).toBeGreaterThanOrEqual(4)
    expect(matched.slice(0, 4)).toEqual(headings.slice(0, 4))
    // Note: a model that paraphrases placeholder names still preserves the placeholder syntax; the exact-token
    // overlap is logged as a diagnostic. The chapter titles above are what separate this template from
    // the protocol one, and the placeholder tokens from that template's own first four chapters are the
    // second witness that the right scaffold was read.
    expect(ownPlaceholders.length).toBeGreaterThan(0)
  })
}

// ---------------------------------------------------------------------------------------------------------
// N28 第二格：三份剩余模板的**整份全文**（12 / 14 / 12 章）各取一次真模型成稿读数。
// 上面那组是「前四章」；协议那一份（01）已有整份 16 章落文件的读数。这里把剩下三份的整份补上：
// 同一支 spec、同一个真 provider、同一个 `full` 权限档；提示词点名该模板的章数并要求写进工作区文件。
// 读数与上面那组同口径 —— 会话正文 ∪ 会话 cwd 下产出的 .md（04 上一次只把成稿写进文件、回复只给摘要；
// 也有模型把全文写在正文里，或文件名多一个后缀）。判据是「全部章标题按模板顺序出现」+「模板的每个占位符
// token 原样保留」，不依赖文件名逐字相等。
// ---------------------------------------------------------------------------------------------------------

const WHOLE_TEMPLATES = [
  {
    id: '02-ethics-submission',
    file: '02-ethics-submission.md',
    label: '伦理审查送审材料',
    draftFile: '伦理审查送审材料-全文.md'
  },
  {
    id: '03-statistical-analysis-plan',
    file: '03-statistical-analysis-plan.md',
    label: '统计分析计划',
    draftFile: '统计分析计划-全文.md'
  },
  {
    id: '04-case-series',
    file: '04-case-series.md',
    label: '病例系列报告',
    draftFile: '病例系列报告-全文.md'
  }
] as const

const orderedChapterMatches = (headings: readonly string[], haystack: string): string[] => {
  const matched: string[] = []
  let cursor = 0
  for (const heading of headings) {
    const needle = normalizeChapterText(heading)
    if (needle.length < 2) continue
    const at = haystack.indexOf(needle, cursor)
    if (at < 0) continue
    matched.push(heading)
    cursor = at + needle.length
  }
  return matched
}

const listMarkdownFiles = (dir: string, depth = 0): string[] => {
  if (depth > 2) return []
  let entries: Array<{ name: string; isDirectory: () => boolean }> = []
  try {
    entries = readdirSync(dir, { withFileTypes: true }) as unknown as Array<{
      name: string
      isDirectory: () => boolean
    }>
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listMarkdownFiles(full, depth + 1))
      continue
    }
    if (entry.name.toLowerCase().endsWith('.md')) out.push(entry.name)
  }
  return out
}

for (const whole of WHOLE_TEMPLATES) {
  test(`a real model writes all chapters of ${whole.file} (${whole.label}) to a workspace file`, async ({
    app
  }) => {
    // The protocol whole-document run once timed out at 300 s under heavy load (N28 note). Give this
    // reading a longer, explicit budget instead of re-using the four-chapter 300 s poll.
    test.setTimeout(720_000)
    const templatePath = resolve(
      __dirname,
      '..',
      '..',
      'resources',
      'skills',
      'zh-clinical-documents',
      'templates',
      whole.file
    )
    const template = readFileSync(templatePath, 'utf8')
    const headings = [...template.matchAll(/^## (.+)$/gm)].map((match) => match[1]!.trim())
    expect(headings.length).toBeGreaterThanOrEqual(10)
    const templatePlaceholders = new Set(
      [...template.matchAll(/\{\{\??(?:var|cite):[^}]+\}\}/g)].map((match) => match[0])
    )
    expect(templatePlaceholders.size).toBeGreaterThan(20)

    const prompt =
      `用「中文临床文档模板」技能里的 templates/${whole.file}（${whole.label}）：按它的原文，` +
      `把这份文档的**全部 ${headings.length} 章**写成一份完整文档，保存为工作区里的 ${whole.draftFile}。` +
      '章标题用模板里的原话，每章 2 到 3 句，把各章出现的 {{var:…}} / {{?var:…}} / {{cite:…}} 占位符逐字原样保留，不要省略任何一章。'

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
    await createProject(page, `Clinical draft, whole ${whole.id}`)

    const composer = page.getByRole('textbox', { name: 'Ask anything' })
    await composer.click()
    await page.keyboard.type(prompt)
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
    await expect.poll(presentationCount, { timeout: 90_000 }).toBeGreaterThan(presentationsBefore)

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const readTranscript = async (): Promise<string> =>
      (await bodies.allInnerTexts().catch(() => [] as string[])).join('\n').trim()
    const readWorkspace = async (): Promise<{ text: string; cwds: string[] }> => {
      const cwds = await page.evaluate(async () => {
        const bridge = globalThis as unknown as {
          api: { sessions: { loadAll: () => Promise<{ sessions?: Array<{ cwd?: string }> }> } }
        }
        const all = await bridge.api.sessions.loadAll()
        return (all.sessions ?? []).map((item) => item.cwd ?? '').filter((cwd) => cwd.length > 0)
      })
      const filesText = cwds.map((dir) => collectMarkdownText(dir)).join('\n')
      return { text: filesText, cwds }
    }

    let lastSeen = ''
    try {
      await expect
        .poll(
          async () => {
            const transcript = await readTranscript()
            const workspace = await readWorkspace()
            const produced = `${transcript}\n${workspace.text}`
            lastSeen = produced
            return orderedChapterMatches(headings, normalizeChapterText(produced)).length
          },
          { timeout: 540_000, intervals: [4_000] }
        )
        .toBe(headings.length)
    } catch (error) {
      console.log(
        `[p18-real] whole-${whole.id}: POLL TIMEOUT chars=${lastSeen.length} tail=${JSON.stringify(lastSeen.slice(-500))}`
      )
      throw error
    }
    await page.waitForTimeout(4_000)

    const transcript = await readTranscript()
    const workspace = await readWorkspace()
    const draft = `${transcript}\n${workspace.text}`
    const haystack = normalizeChapterText(draft)
    const matched = orderedChapterMatches(headings, haystack)
    const placeholders = [
      ...new Set([...draft.matchAll(/\{\{\??(?:var|cite):[^}]+\}\}/g)].map((match) => match[0]))
    ]
    const missingPlaceholders = [...templatePlaceholders].filter(
      (placeholder) => !placeholders.includes(placeholder)
    )
    const files = [...new Set(workspace.cwds.flatMap((dir) => listMarkdownFiles(dir)))]
    const producedOnDisk = files.some((name) => name === whole.draftFile)

    console.log(
      `[p18-real] whole-${whole.id}: chars=${draft.length} chapters=${matched.length}/${headings.length} placeholders=${placeholders.length}/${templatePlaceholders.size} diskFile=${producedOnDisk} workspaceMd=${files.join(',') || 'none'}`
    )
    if (matched.length !== headings.length) {
      const missing = headings.filter((heading) => !matched.includes(heading))
      console.log(`[p18-real] whole-${whole.id}: missing chapters: ${missing.join(' | ')}`)
    }
    if (missingPlaceholders.length > 0)
      console.log(
        `[p18-real] whole-${whole.id}: missing placeholders: ${missingPlaceholders.join(' ')}`
      )

    expect(matched).toEqual([...headings])
    expect(missingPlaceholders).toEqual([])
  })
}
