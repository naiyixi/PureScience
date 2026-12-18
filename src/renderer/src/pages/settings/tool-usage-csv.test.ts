import { describe, expect, it, vi } from 'vitest'

import { localDateKey } from './token-usage-analytics'
import type { ToolUsageRow } from './tool-usage-analytics'
import { exportToolUsageCsv, renderToolUsageCsv, toolUsageCsvFileName } from './tool-usage-csv'

const dayKeys = (now: number): string[] =>
  Array.from({ length: 30 }, (_, index) => {
    const date = new Date(now)
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - (29 - index))
    return localDateKey(date.getTime())
  })

const row = (overrides: Partial<ToolUsageRow> = {}): ToolUsageRow => ({
  tool: 'shell',
  surface: 'builtin',
  calls: 3,
  failed: 1,
  unfinished: 0,
  medianDurationMs: 100,
  p95DurationMs: 240,
  lastUsedAt: Date.UTC(2026, 11, 16, 12, 0, 0),
  sessions: 2,
  dailyCalls: Array.from({ length: 30 }, (_, index) => (index === 29 ? 2 : index === 28 ? 1 : 0)),
  ...overrides
})

describe('renderToolUsageCsv', () => {
  it('writes a stable header with one calls column per local day, then one line per row', () => {
    const keys = dayKeys(Date.UTC(2026, 11, 16, 12))
    const csv = renderToolUsageCsv([row()], keys)
    const lines = csv.trimEnd().split('\n')

    expect(lines.length).toBe(2)
    expect(lines[0].split(',')).toEqual([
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
      'last_used_at',
      ...keys.map((key) => `calls_${key}`)
    ])
    const cells = lines[1].split(',')
    expect(cells.slice(0, 12)).toEqual([
      'shell',
      'builtin',
      '',
      '3',
      '',
      '',
      '1',
      '0',
      '100',
      '240',
      '2',
      '2026-12-16T12:00:00.000Z'
    ])
    // The 30 daily cells line up with the day axis, oldest first: yesterday 1, today 2.
    const daily = cells.slice(12)
    expect(daily.length).toBe(30)
    expect(daily[28]).toBe('1')
    expect(daily[29]).toBe('2')
    expect(csv.endsWith('\n')).toBe(true)
  })

  it('leaves a missing duration empty instead of inventing a zero', () => {
    const keys = dayKeys(Date.UTC(2026, 11, 16, 12))
    const csv = renderToolUsageCsv(
      [
        row({
          medianDurationMs: undefined,
          p95DurationMs: undefined,
          failed: 0,
          surface: 'mcp',
          server: 'purescience_chemistry'
        })
      ],
      keys
    )
    const cells = csv.trimEnd().split('\n')[1].split(',')
    expect(cells.slice(0, 12)).toEqual([
      'shell',
      'mcp',
      'purescience_chemistry',
      '3',
      '',
      '',
      '0',
      '0',
      '',
      '',
      '2',
      '2026-12-16T12:00:00.000Z'
    ])
  })

  it('writes the attributed tokens and leaves them empty when no step reported any', () => {
    const keys = dayKeys(Date.UTC(2026, 11, 16, 12))
    const csv = renderToolUsageCsv(
      [row({ tool: 'read', inputTokens: 120, outputTokens: 30 }), row({ tool: 'list' })],
      keys
    )
    const lines = csv.trimEnd().split('\n')
    const reported = lines[1].split(',')
    const unreported = lines[2].split(',')
    expect(reported.slice(4, 6)).toEqual(['120', '30'])
    expect(unreported.slice(4, 6)).toEqual(['', ''])
  })

  it('quotes names that carry commas or quotes and defuses a formula-leading name', () => {
    const keys = dayKeys(Date.UTC(2026, 11, 16, 12))
    const csv = renderToolUsageCsv(
      [row({ tool: 'mcp__server,"quoted"' }), row({ tool: '=HYPERLINK("http://example.com")' })],
      keys
    )
    const lines = csv.trimEnd().split('\n')
    expect(lines[1].startsWith('"mcp__server,""quoted"""')).toBe(true)
    expect(lines[2].startsWith('"\'=HYPERLINK(""http://example.com"")"')).toBe(true)
  })
})

describe('exportToolUsageCsv', () => {
  it('names the file after the period and the local day', () => {
    expect(toolUsageCsvFileName('30-days', Date.UTC(2026, 11, 16, 12))).toBe(
      `tool-usage-30-days-${localDateKey(Date.UTC(2026, 11, 16, 12))}.csv`
    )
    expect(toolUsageCsvFileName('week', Date.UTC(2026, 11, 16, 12))).toContain('tool-usage-week-')
  })

  it('reports no-bridge without a save bridge and writes nothing', async () => {
    const result = await exportToolUsageCsv({
      rows: [row()],
      dayKeys: dayKeys(Date.UTC(2026, 11, 16, 12)),
      period: '30-days',
      now: Date.UTC(2026, 11, 16, 12)
    })
    expect(result.saved).toBe(false)
    expect(result.reason).toBe('no-bridge')
    expect(result.fileName).toBe(
      `tool-usage-30-days-${localDateKey(Date.UTC(2026, 11, 16, 12))}.csv`
    )
  })

  it('sends the BOM-prefixed rendering as text/csv and reports the saved path', async () => {
    const now = Date.UTC(2026, 11, 16, 12)
    const keys = dayKeys(now)
    const saveBlobFile = vi.fn().mockResolvedValue({ saved: true, filePath: '/tmp/out.csv' })
    const result = await exportToolUsageCsv({
      rows: [row()],
      dayKeys: keys,
      period: 'week',
      now,
      saveBlobFile
    })

    expect(result).toEqual({
      saved: true,
      fileName: `tool-usage-week-${localDateKey(now)}.csv`,
      rows: 1,
      filePath: '/tmp/out.csv'
    })
    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0][0]
    expect(request.suggestedName).toBe(result.fileName)
    expect(request.mimeType).toBe('text/csv')
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(request.data)
    expect(text.startsWith('\uFEFF')).toBe(true)
    expect(text.slice(1)).toBe(renderToolUsageCsv([row()], keys))
  })

  it('does not claim a file when the dialog was cancelled', async () => {
    const saveBlobFile = vi.fn().mockResolvedValue({ saved: false, refused: 'approval-denied' })
    const result = await exportToolUsageCsv({
      rows: [row()],
      dayKeys: dayKeys(Date.UTC(2026, 11, 16, 12)),
      period: '30-days',
      now: Date.UTC(2026, 11, 16, 12),
      saveBlobFile
    })
    expect(result.saved).toBe(false)
    expect(result.refused).toBe('approval-denied')
  })
})
