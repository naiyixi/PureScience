// Tool-table export: the rows the Settings → Token usage table already shows, written as CSV.
//
// Two rules carried over from the other exports in this repository:
//
//  1. **No new channel**: the file goes through the existing `file:save-blob` bridge (the main process
//     opens the save dialog and writes the bytes). A CSV is plain text and needs no capability of its own.
//  2. **The bytes are the renderer's own**: `renderToolUsageCsv` is a pure function, and the export
//     driver writes exactly what it returns (prefixed with a BOM so a spreadsheet reads UTF-8 names).
//     Nothing is re-typed downstream, so a test that pins the text pins the file.
//
// A missing bridge is a named outcome (`no-bridge`), not a silent failure: the caller must be able to say
// that nothing was written and why.

import type { SaveBlobFileResult } from '../../../../shared/file-save'
import { localDateKey, type TokenUsagePeriod } from './token-usage-analytics'
import type { ToolUsageRow } from './tool-usage-analytics'

const BASE_COLUMNS = [
  'tool',
  'surface',
  'server',
  'calls',
  'failed',
  'unfinished',
  'median_duration_ms',
  'p95_duration_ms',
  'sessions',
  'last_used_at'
] as const

// A cell that starts with one of these is a formula in spreadsheet software. Tool names come from
// providers (and MCP servers), not from us, so a leading apostrophe keeps the text text.
const FORMULA_PREFIX = /^[=+\-@\t\r]/

const csvCell = (value: string | number | undefined): string => {
  if (value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  let text = value
  if (FORMULA_PREFIX.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/**
 * Header plus one line per row. Column names are stable English identifiers (not translated): a CSV
 * header is what a script keys on, and a translated header would differ by locale for the same file.
 * `dayKeys` is the same 30-day local axis the table's sparkline uses, oldest first.
 */
export const renderToolUsageCsv = (
  rows: readonly ToolUsageRow[],
  dayKeys: readonly string[]
): string => {
  const header = [...BASE_COLUMNS, ...dayKeys.map((key) => `calls_${key}`)]
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) {
    lines.push(
      [
        row.tool,
        row.surface,
        row.server ?? '',
        row.calls,
        row.failed,
        row.unfinished,
        row.medianDurationMs,
        row.p95DurationMs,
        row.sessions,
        row.lastUsedAt > 0 ? new Date(row.lastUsedAt).toISOString() : undefined,
        ...dayKeys.map((_, index) => row.dailyCalls[index] ?? 0)
      ]
        .map(csvCell)
        .join(',')
    )
  }
  return `${lines.join('\n')}\n`
}

export type ToolUsageCsvSave = (request: {
  suggestedName: string
  mimeType: string
  data: ArrayBuffer
}) => Promise<SaveBlobFileResult>

export type ToolUsageCsvExportResult = {
  saved: boolean
  /** The name the save dialog was offered — returned whether or not it was accepted. */
  fileName: string
  rows: number
  /** No `window.api.saveBlobFile` bridge in this window: nothing was attempted. */
  reason?: 'no-bridge'
  filePath?: string
  refused?: 'approval-denied'
}

// The period is part of the name because the rows are period-filtered: two exports a day apart with
// different periods must not overwrite the same file.
export const toolUsageCsvFileName = (period: TokenUsagePeriod, now: number): string =>
  `tool-usage-${period}-${localDateKey(now)}.csv`

export const exportToolUsageCsv = async ({
  rows,
  dayKeys,
  period,
  now = Date.now(),
  saveBlobFile
}: {
  rows: readonly ToolUsageRow[]
  dayKeys: readonly string[]
  period: TokenUsagePeriod
  now?: number
  saveBlobFile?: ToolUsageCsvSave
}): Promise<ToolUsageCsvExportResult> => {
  const fileName = toolUsageCsvFileName(period, now)
  const bridge =
    saveBlobFile ??
    (typeof window === 'undefined'
      ? undefined
      : (window.api?.saveBlobFile?.bind(window.api) as ToolUsageCsvSave | undefined))
  if (!bridge) return { saved: false, fileName, rows: rows.length, reason: 'no-bridge' }

  const text = renderToolUsageCsv(rows, dayKeys)
  // BOM first: without it a spreadsheet opens UTF-8 CSV as the system's legacy code page and every
  // tool name outside ASCII turns to mojibake.
  const data = new TextEncoder().encode(`\uFEFF${text}`)
  const result = await bridge({ suggestedName: fileName, mimeType: 'text/csv', data: data.buffer })
  return {
    saved: result.saved,
    fileName,
    rows: rows.length,
    ...(result.filePath ? { filePath: result.filePath } : {}),
    ...(result.refused ? { refused: result.refused } : {})
  }
}
