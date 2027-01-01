import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { expect, type Locator, type Page } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the exports and the period-following trend column of Settings → Token
// usage (N36). The jsdom render tests already pinned the strings; this one presses the real buttons
// in the packaged window and reads the files the app itself wrote to disk. Only the native save
// dialog is stubbed (the fixture's one seam) — the export calculation, the CSV rendering, the IPC
// channel and the write are the app's own code.
//
// It reads four things in one run:
//   1. the tool table's trend column follows the selected period (30 days → 30 bars, Today → 1 bar,
//      This week → one bar per weekday so far), instead of a fixed 30-day axis beside a period-filtered
//      calls count;
//   2. Export CSV on the tool table writes every ranked row, with one `calls_<local day>` column per
//      day of the selected period;
//   3. Export CSV on the model table writes the raw counts (not the locale-formatted strings);
//   4. Export CSV on daily activity writes the 30-day axis, today's row carrying the tool calls.
//   5. the tool table's `input_tokens` / `output_tokens` columns carry the step's reported totals
//      (each call takes step total / calls in that step) and survive to the CSV the app writes.
//
// The provider is a loopback stub: it answers a fixed tool sequence (write → read) and reports one
// usage frame per model step, which is what puts the turn's tokens into the model table.

const WRITE_ID = 'call-write-1'
const READ_ID = 'call-read-1'
const FINAL_TEXT = 'Wrote the note and read it back.'
const FILE_NAME = 'notes.txt'
const FILE_TEXT = 'alpha\n'
const MODEL = 'probe-model'
// Each model step reports the same usage sample so the expected totals are a multiple of the number
// of steps the probe actually answered — no magic number copied from a log.
const STEP_INPUT_TOKENS = 12
const STEP_OUTPUT_TOKENS = 3

type ProbeServer = {
  server: Server
  port: number
  toolRequests: () => number
}

type ProbeBody = {
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
}

const startToolProvider = async (): Promise<ProbeServer> => {
  let toolRequests = 0

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      let parsed: ProbeBody
      try {
        parsed = JSON.parse(body) as ProbeBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      const messages = parsed.messages ?? []
      const tools = parsed.tools ?? []
      const last = messages[messages.length - 1]
      const withTools = tools.length > 0
      if (withTools) toolRequests += 1

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      // Only the built-in turn's own steps report usage; a title/summary request (no tool list) must
      // not add tokens to the model row this spec checks.
      const reportUsage = (): void => {
        if (!withTools) return
        frame({
          choices: [],
          usage: {
            prompt_tokens: STEP_INPUT_TOKENS,
            completion_tokens: STEP_OUTPUT_TOKENS,
            total_tokens: STEP_INPUT_TOKENS + STEP_OUTPUT_TOKENS
          }
        })
      }
      const answer = (text: string): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        reportUsage()
        response.write('data: [DONE]\n\n')
        response.end()
      }
      const callTool = (id: string, name: string, args: Record<string, unknown>): void => {
        frame({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args) }
                  }
                ]
              }
            }
          ]
        })
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
        reportUsage()
        response.write('data: [DONE]\n\n')
        response.end()
      }

      if (tools.length === 0) {
        answer('ok')
        return
      }
      if (last?.role === 'tool') {
        if (last.tool_call_id === WRITE_ID) {
          callTool(READ_ID, 'read', { path: FILE_NAME })
          return
        }
        answer(FINAL_TEXT)
        return
      }
      callTool(WRITE_ID, 'write', { path: FILE_NAME, content: FILE_TEXT })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The tool usage probe did not bind.')
  return { server, port: address.port, toolRequests: () => toolRequests }
}

const localDateKey = (timestamp: number): string => {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

// The same window `trendWindowDays(now, 'week')` defines: Monday = 1 … Sunday = 7.
const weekTrendDays = (timestamp: number): number => {
  const weekday = new Date(timestamp).getDay()
  return weekday === 0 ? 7 : weekday
}

const readCsv = async (
  path: string
): Promise<{ bom: boolean; header: string[]; rows: string[][]; lines: string[] }> => {
  const raw = await readFile(path, 'utf8')
  const bom = raw.startsWith('\uFEFF')
  const text = bom ? raw.slice(1) : raw
  const lines = text.split('\n').filter((line) => line.length > 0)
  const [headerLine, ...rowLines] = lines
  const split = (line: string): string[] => line.split(',')
  return { bom, header: split(headerLine ?? ''), rows: rowLines.map(split), lines }
}

test.setTimeout(240_000)

// The Token usage panel reads the session catalog once when it mounts (`sessions.loadAll()`), so it can
// only count a turn whose message — with its `turnUsage` — has already been written to disk. On the CI
// runners the panel was opened while the finished turn's final message was still being persisted, and
// the snapshot it read held the human message but not the agent's usage: "Token totals are available
// for 0 of 1 runs", Total tokens 0, model table empty (v3.2.8, windows-x64 and macos-arm64 alike).
const usagePersisted = (page: Page): Promise<boolean> =>
  page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        sessions: {
          loadAll: () => Promise<{
            sessions: Array<{
              messages?: Array<{ role: string; turnUsage?: { inputTokens?: number } }>
            }>
          }>
        }
      }
    }
    const { sessions } = await bridge.api.sessions.loadAll()
    return sessions.some((session) =>
      (session.messages ?? []).some(
        (message) => message.role === 'agent' && (message.turnUsage?.inputTokens ?? 0) > 0
      )
    )
  })

test('token usage: trend follows the period and all three tables write real CSVs', async ({
  app
}) => {
  const probe = await startToolProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (request: unknown) => Promise<{
                providers: Array<{ id: string; name: string }>
              }>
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
          model: 'probe-model',
          key: 'probe-key'
        })
        await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'probe-model' })
        await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
        // The accounting path, not the approval path: run on `full` so the write is not a card.
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Token usage export probe')
    await page.bringToFront()

    await page.locator('[data-perf="composer-input"]').fill('Write a note then read it back.')
    await page.locator('[data-perf="composer-send"]').first().click()
    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await expect(bodies.first()).toContainText(FINAL_TEXT, { timeout: 90_000 })

    const steps = probe.toolRequests()
    console.log(`[token-usage-export] model steps answered=${steps}`)
    expect(steps).toBeGreaterThanOrEqual(2)

    // Wait for the finished turn's usage to be on disk before the panel takes its one snapshot.
    await expect.poll(() => usagePersisted(page), { timeout: 60_000 }).toBe(true)

    await page.getByRole('button', { name: 'Settings' }).first().click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('button', { name: 'Token usage' })
      .click()
    const panel = settings.locator('[data-slot="token-usage-panel"]')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    // A turn's usage rides on the persisted final message, and on the arm64 runner the panel was open
    // before that write landed (nightly 53088271966: "0 of 1 runs", Total tokens 0, model table empty,
    // then the model export never appeared). Wait for the reported run rather than assuming the race.
    await expect(
      panel.getByText('Token totals are available for 1 of 1 runs in this period.')
    ).toBeVisible({ timeout: 60_000 })

    const periodButton = (name: string): Locator =>
      panel.getByRole('group', { name: 'Time range' }).getByRole('button', { name, exact: true })
    const trendHeader = async (): Promise<string> => {
      const header = panel
        .locator('th')
        .filter({ hasText: /day trend/ })
        .first()
      return (await header.innerText()).replace(/\s+/g, ' ').trim()
    }
    const barsOf = async (row: Locator): Promise<number[]> =>
      row
        .locator('[data-slot="tool-usage-trend-bar"]')
        .evaluateAll((elements) =>
          elements.map((element) => Number(element.getAttribute('data-count') ?? '-1'))
        )
    const writeRow = (): Locator =>
      panel.locator('[data-slot="tool-usage-row"]').filter({ hasText: 'write' }).first()
    const readRow = (): Locator =>
      panel.locator('[data-slot="tool-usage-row"]').filter({ hasText: 'read' }).first()

    // --- 1. default period: 30-day axis, one bar per local day -------------------------------
    await expect(periodButton('Last 30 days')).toHaveAttribute('aria-pressed', 'true')
    await expect(writeRow()).toBeVisible({ timeout: 30_000 })
    await expect(readRow()).toBeVisible()
    expect(await trendHeader()).toBe('30-day trend')
    const monthBars = await barsOf(writeRow())
    console.log(
      `[token-usage-export] 30-days write bars=${monthBars.length} sum=${monthBars.reduce((a, b) => a + b, 0)}`
    )
    expect(monthBars).toHaveLength(30)
    expect(monthBars.reduce((sum, count) => sum + count, 0)).toBe(1)
    expect(monthBars[29]).toBe(1)
    const monthLabel = await writeRow()
      .locator('[data-slot="tool-usage-trend"]')
      .getAttribute('aria-label')
    const monthDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(
      Date.now()
    )
    console.log(`[token-usage-export] 30-days aria-label=${JSON.stringify(monthLabel)}`)
    expect(monthLabel).toBe(`1 calls in this 30-day range, peak 1 on ${monthDate}`)

    // --- 2. Export CSV on the tool table: 30 daily columns, both rows, BOM, real file ---------
    const exportDir = await app.createTestDirectory('token-usage-exports')
    const toolMonthPath = join(exportDir, 'tool-month.csv')
    await app.stubSaveDialog(toolMonthPath)
    await panel.locator('[data-slot="tool-usage-export"]').click()
    const toolStatus = panel.locator('[data-slot="tool-usage-export-status"]')
    await expect(toolStatus).toBeVisible({ timeout: 20_000 })
    const today = localDateKey(Date.now())
    const toolStatusText = (await toolStatus.innerText()).trim()
    console.log(`[token-usage-export] tool status=${JSON.stringify(toolStatusText)}`)
    expect(toolStatusText).toBe(`Saved 2 rows to tool-usage-30-days-${today}.csv`)
    const toolMonth = await readCsv(toolMonthPath)
    console.log(
      `[token-usage-export] tool csv: bom=${toolMonth.bom} columns=${toolMonth.header.length} rows=${toolMonth.rows.length}`
    )
    expect(toolMonth.bom).toBe(true)
    expect(toolMonth.header.slice(0, 12)).toEqual([
      'tool',
      'surface',
      'server',
      'calls',
      'input_tokens',
      'output_tokens',
      'failed',
      'unfinished',
      'median_duration_ms',
      'p95_duration_ms',
      'sessions',
      'last_used_at'
    ])
    expect(toolMonth.header).toHaveLength(42)
    for (const column of toolMonth.header.slice(12, 41)) {
      expect(column).toMatch(/^calls_\d{4}-\d{2}-\d{2}$/)
    }
    expect(toolMonth.header[41]).toBe(`calls_${today}`)
    expect(toolMonth.rows).toHaveLength(2)
    const writeCells = toolMonth.rows.find((row) => row[0] === 'write')
    const readCells = toolMonth.rows.find((row) => row[0] === 'read')
    expect(writeCells?.[3]).toBe('1')
    expect(readCells?.[3]).toBe('1')
    // Each tool was proposed in its own model step, which reported 12/3 tokens: the attribution is
    // the step's reported total divided by the calls that step proposed (1 here), so the cells are
    // the reported numbers themselves — not zero, and not a per-call measurement the vendor sent.
    expect(writeCells?.[4]).toBe(String(STEP_INPUT_TOKENS))
    expect(writeCells?.[5]).toBe(String(STEP_OUTPUT_TOKENS))
    expect(readCells?.[4]).toBe(String(STEP_INPUT_TOKENS))
    expect(readCells?.[5]).toBe(String(STEP_OUTPUT_TOKENS))
    expect(writeCells?.slice(12).reduce((sum, cell) => sum + Number(cell), 0)).toBe(1)
    expect(writeCells?.[41]).toBe('1')

    // --- 3. Today: header and bar count follow the period, export has one daily column --------
    await periodButton('Today').click()
    expect(await trendHeader()).toBe('1-day trend')
    const todayBars = await barsOf(writeRow())
    console.log(`[token-usage-export] today write bars=${JSON.stringify(todayBars)}`)
    expect(todayBars).toEqual([1])
    const todayLabel = await writeRow()
      .locator('[data-slot="tool-usage-trend"]')
      .getAttribute('aria-label')
    expect(todayLabel).toBe(`1 calls in this 1-day range, peak 1 on ${monthDate}`)

    const toolTodayPath = join(exportDir, 'tool-today.csv')
    await app.stubSaveDialog(toolTodayPath)
    await panel.locator('[data-slot="tool-usage-export"]').click()
    await expect(panel.locator('[data-slot="tool-usage-export-status"]')).toContainText(
      `Saved 2 rows to tool-usage-today-${today}.csv`
    )
    const toolToday = await readCsv(toolTodayPath)
    console.log(
      `[token-usage-export] today csv columns=${toolToday.header.length} header=${JSON.stringify(toolToday.header.slice(12))}`
    )
    expect(toolToday.header).toHaveLength(13)
    expect(toolToday.header[12]).toBe(`calls_${today}`)

    // --- 4. This week: one bar per weekday so far (Monday = 1 … Sunday = 7) -----------------
    const weekDays = weekTrendDays(Date.now())
    await periodButton('This week').click()
    expect(await trendHeader()).toBe(`${weekDays}-day trend`)
    const weekBars = await barsOf(writeRow())
    console.log(
      `[token-usage-export] week (${weekDays} days) write bars=${JSON.stringify(weekBars)}`
    )
    expect(weekBars).toHaveLength(weekDays)
    expect(weekBars.reduce((sum, count) => sum + count, 0)).toBe(1)
    expect(weekBars[weekDays - 1]).toBe(1)

    // --- 5. Model table export: raw counts, totals are the reported samples -------------------
    await periodButton('Today').click()
    const modelPath = join(exportDir, 'model-today.csv')
    await app.stubSaveDialog(modelPath)
    // The model table repaints after a period change; wait for its export control to be visible and
    // scrolled into place before clicking (the click alone waited 30 s on the v3.2.8 release run).
    const modelExport = panel.locator('[data-slot="model-usage-export"]')
    await expect(modelExport).toBeVisible({ timeout: 30_000 })
    await modelExport.scrollIntoViewIfNeeded()
    await modelExport.click()
    const modelStatus = panel.locator('[data-slot="model-usage-export-status"]')
    await expect(modelStatus).toBeVisible({ timeout: 20_000 })
    const modelStatusText = (await modelStatus.innerText()).trim()
    console.log(`[token-usage-export] model status=${JSON.stringify(modelStatusText)}`)
    expect(modelStatusText).toBe(`Saved 1 rows to model-usage-today-${today}.csv`)
    const modelCsv = await readCsv(modelPath)
    console.log(`[token-usage-export] model csv=${JSON.stringify(modelCsv.rows)}`)
    expect(modelCsv.header).toEqual([
      'model',
      'provider',
      'turns',
      'input_tokens',
      'cache_tokens',
      'output_tokens',
      'total_tokens'
    ])
    expect(modelCsv.rows).toHaveLength(1)
    const modelRow = modelCsv.rows[0]
    expect(modelRow[0]).toBe(MODEL)
    expect(Number(modelRow[2])).toBeGreaterThanOrEqual(1)
    expect(Number(modelRow[3])).toBe(STEP_INPUT_TOKENS * steps)
    expect(Number(modelRow[4])).toBe(0)
    expect(Number(modelRow[5])).toBe(STEP_OUTPUT_TOKENS * steps)
    expect(Number(modelRow[6])).toBe((STEP_INPUT_TOKENS + STEP_OUTPUT_TOKENS) * steps)

    // --- 6. Daily activity export: 30 rows + header, today carries both tool calls -----------
    const dailyPath = join(exportDir, 'daily.csv')
    await app.stubSaveDialog(dailyPath)
    await panel.locator('[data-slot="daily-activity-export"]').click()
    const dailyStatus = panel.locator('[data-slot="daily-activity-export-status"]')
    await expect(dailyStatus).toBeVisible({ timeout: 20_000 })
    const dailyStatusText = (await dailyStatus.innerText()).trim()
    console.log(`[token-usage-export] daily status=${JSON.stringify(dailyStatusText)}`)
    expect(dailyStatusText).toBe(`Saved 30 rows to daily-activity-${today}.csv`)
    const dailyCsv = await readCsv(dailyPath)
    console.log(
      `[token-usage-export] daily csv lines=${dailyCsv.lines.length} today=${JSON.stringify(
        dailyCsv.rows.find((row) => row[0] === today)
      )}`
    )
    expect(dailyCsv.header).toEqual([
      'date',
      'input_tokens',
      'cache_tokens',
      'output_tokens',
      'total_tokens',
      'new_conversations',
      'new_projects',
      'new_artifacts',
      'runs',
      'tool_calls'
    ])
    expect(dailyCsv.lines).toHaveLength(31)
    const todayRow = dailyCsv.rows.find((row) => row[0] === today)
    expect(todayRow).toBeDefined()
    expect(todayRow?.[1]).toBe(String(STEP_INPUT_TOKENS * steps))
    expect(todayRow?.[3]).toBe(String(STEP_OUTPUT_TOKENS * steps))
    expect(todayRow?.[4]).toBe(String((STEP_INPUT_TOKENS + STEP_OUTPUT_TOKENS) * steps))
    expect(todayRow?.[9]).toBe('2')
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
