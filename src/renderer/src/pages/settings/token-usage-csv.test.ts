import { describe, expect, it, vi } from 'vitest'

import {
  localDateKey,
  type TokenUsageDailyPoint,
  type TokenUsageModelPoint
} from './token-usage-analytics'
import {
  dailyActivityCsvFileName,
  exportDailyActivityCsv,
  exportModelUsageCsv,
  modelUsageCsvFileName,
  renderDailyActivityCsv,
  renderModelUsageCsv
} from './token-usage-csv'

const NOW = new Date(2026, 11, 17, 10, 0, 0).getTime()

const model = (overrides: Partial<TokenUsageModelPoint> = {}): TokenUsageModelPoint => ({
  key: 'builtin:deepseek-chat',
  model: 'deepseek-chat',
  provider: 'builtin',
  turns: 3,
  inputTokens: 1200,
  cacheTokens: 400,
  outputTokens: 60,
  totalTokens: 1660,
  ...overrides
})

const day = (overrides: Partial<TokenUsageDailyPoint> = {}): TokenUsageDailyPoint => ({
  dateKey: '2026-12-17',
  dayStart: new Date(2026, 11, 17).getTime(),
  inputTokens: 1000,
  cacheTokens: 200,
  outputTokens: 300,
  totalTokens: 1500,
  newConversations: 2,
  newProjects: 1,
  newArtifacts: 4,
  runs: 5,
  toolCalls: 7,
  ...overrides
})

describe('renderModelUsageCsv', () => {
  it('writes one line per model with a stable header and raw counts', () => {
    const csv = renderModelUsageCsv([
      model(),
      model({
        key: 'openai:gpt-4.1-mini',
        model: 'gpt-4.1-mini',
        provider: 'openai',
        turns: 1,
        inputTokens: 300,
        cacheTokens: 0,
        outputTokens: 40,
        totalTokens: 340
      })
    ])
    const lines = csv.trimEnd().split('\n')

    expect(lines.length).toBe(3)
    expect(lines[0]).toBe(
      'model,provider,turns,input_tokens,cache_tokens,output_tokens,total_tokens'
    )
    expect(lines[1]).toBe('deepseek-chat,builtin,3,1200,400,60,1660')
    expect(lines[2]).toBe('gpt-4.1-mini,openai,1,300,0,40,340')
    expect(csv.endsWith('\n')).toBe(true)
  })

  it('leaves a missing provider empty instead of inventing one', () => {
    const csv = renderModelUsageCsv([model({ provider: undefined })])
    expect(csv.trimEnd().split('\n')[1]).toBe('deepseek-chat,,3,1200,400,60,1660')
  })

  it('escapes separators and defuses a model name that would read as a formula', () => {
    const csv = renderModelUsageCsv([
      model({ model: 'acme, "pro"', provider: undefined }),
      model({ key: 'x', model: '=SUM(A1:A9)' })
    ])
    const lines = csv.trimEnd().split('\n')
    expect(lines[1]).toContain('"acme, ""pro"""')
    expect(lines[2].startsWith("'=SUM(A1:A9)")).toBe(true)
  })

  // Turns whose backend reported no model name are a footnote under the table; in the file they are
  // one summary line, last, under a sentinel no model id can be — never a row that reads as a model.
  it('appends one summary line for turns with no model name, so the token total reconciles', () => {
    const csv = renderModelUsageCsv([model()], {
      turns: 2,
      inputTokens: 1200,
      cacheTokens: 0,
      outputTokens: 340,
      totalTokens: 1540
    })
    const lines = csv.trimEnd().split('\n')

    expect(lines).toHaveLength(3)
    expect(lines[1]).toBe('deepseek-chat,builtin,3,1200,400,60,1660')
    expect(lines[2]).toBe('(unattributed),,2,1200,0,340,1540')
    const tokenColumn = lines.slice(1).map((line) => Number(line.split(',')[6]))
    expect(tokenColumn.reduce((sum, value) => sum + value, 0)).toBe(1660 + 1540)
  })

  it('adds no summary line when the period had no unattributed turns', () => {
    const zero = { turns: 0, inputTokens: 0, cacheTokens: 0, outputTokens: 0, totalTokens: 0 }
    expect(renderModelUsageCsv([model()], zero)).toBe(renderModelUsageCsv([model()]))
    expect(renderModelUsageCsv([model()], zero).trimEnd().split('\n')).toHaveLength(2)
  })
})

describe('renderDailyActivityCsv', () => {
  it('writes every metric as its own column, oldest line first', () => {
    const csv = renderDailyActivityCsv([
      day({ dateKey: '2026-12-16', totalTokens: 10, toolCalls: 0 }),
      day()
    ])
    const lines = csv.trimEnd().split('\n')

    expect(lines[0]).toBe(
      'date,input_tokens,cache_tokens,output_tokens,total_tokens,new_conversations,new_projects,new_artifacts,runs,tool_calls'
    )
    expect(lines[1]).toBe('2026-12-16,1000,200,300,10,2,1,4,5,0')
    expect(lines[2]).toBe('2026-12-17,1000,200,300,1500,2,1,4,5,7')
  })
})

describe('export filenames', () => {
  it('carries the period for the period-filtered model rows and the local day for both', () => {
    expect(modelUsageCsvFileName('30-days', NOW)).toBe(
      `model-usage-30-days-${localDateKey(NOW)}.csv`
    )
    expect(dailyActivityCsvFileName(NOW)).toBe(`daily-activity-${localDateKey(NOW)}.csv`)
  })
})

describe('exportModelUsageCsv / exportDailyActivityCsv', () => {
  it('writes the rendered text with a BOM through the save bridge and reports the row count', async () => {
    const saveBlobFile = vi.fn().mockResolvedValue({ saved: true, filePath: '/tmp/x.csv' })
    const result = await exportModelUsageCsv({
      models: [model(), model({ key: 'b', model: 'b' })],
      period: 'week',
      now: NOW,
      saveBlobFile
    })

    expect(result).toEqual({
      saved: true,
      fileName: `model-usage-week-${localDateKey(NOW)}.csv`,
      rows: 2,
      filePath: '/tmp/x.csv'
    })
    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0][0]
    expect(request.suggestedName).toBe(result.fileName)
    expect(request.mimeType).toBe('text/csv')
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(request.data)
    expect(text.charCodeAt(0)).toBe(0xfeff)
    expect(text.slice(1)).toBe(renderModelUsageCsv([model(), model({ key: 'b', model: 'b' })]))
  })

  it('exports the daily activity rows with the same bridge contract', async () => {
    const saveBlobFile = vi.fn().mockResolvedValue({ saved: true })
    const result = await exportDailyActivityCsv({
      days: [day()],
      now: NOW,
      saveBlobFile
    })

    expect(result).toEqual({
      saved: true,
      fileName: `daily-activity-${localDateKey(NOW)}.csv`,
      rows: 1
    })
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      saveBlobFile.mock.calls[0][0].data
    )
    expect(text.charCodeAt(0)).toBe(0xfeff)
    expect(text.slice(1)).toBe(renderDailyActivityCsv([day()]))
  })

  it('names a missing bridge instead of writing anything', async () => {
    const result = await exportDailyActivityCsv({
      days: [day()],
      now: NOW,
      saveBlobFile: undefined
    })
    // jsdom has no window.api.saveBlobFile in this test file unless a test installs one.
    expect(result).toEqual({
      saved: false,
      fileName: `daily-activity-${localDateKey(NOW)}.csv`,
      rows: 1,
      reason: 'no-bridge'
    })
  })

  it('reports a cancelled dialog as not saved and keeps the offered name', async () => {
    const saveBlobFile = vi.fn().mockResolvedValue({ saved: false })
    const result = await exportModelUsageCsv({
      models: [model()],
      period: 'today',
      now: NOW,
      saveBlobFile
    })
    expect(result).toEqual({
      saved: false,
      fileName: `model-usage-today-${localDateKey(NOW)}.csv`,
      rows: 1
    })
  })

  it('counts the unattributed summary line it wrote', async () => {
    const saveBlobFile = vi.fn().mockResolvedValue({ saved: true, filePath: '/tmp/y.csv' })
    const unattributed = {
      turns: 1,
      inputTokens: 1200,
      cacheTokens: 0,
      outputTokens: 340,
      totalTokens: 1540
    }
    const result = await exportModelUsageCsv({
      models: [model()],
      unattributed,
      period: 'today',
      now: NOW,
      saveBlobFile
    })

    expect(result.rows).toBe(2)
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      saveBlobFile.mock.calls[0][0].data
    )
    expect(text.slice(1)).toBe(renderModelUsageCsv([model()], unattributed))
    expect(text.trimEnd().split('\n').at(-1)).toBe('(unattributed),,1,1200,0,340,1540')
  })
})
