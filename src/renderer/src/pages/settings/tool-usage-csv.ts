// Tool-table export: the rows the Settings → Token usage table already shows, written as CSV.
//
// The escaping rule, the BOM and the `file:save-blob` bridge live in `csv-export.ts`, shared with
// the model and daily-activity exports so all three tables agree byte for byte on how a cell is
// quoted. The bytes are the renderer's own: `renderToolUsageCsv` is a pure function, and the export
// driver writes exactly what it returns.

import { localDateKey, type TokenUsagePeriod } from './token-usage-analytics'
import type { ToolUsageRow } from './tool-usage-analytics'
import {
  renderCsv,
  writeCsvFile,
  type CsvExportResult,
  type CsvFileSave,
  type CsvValue
} from './csv-export'

const BASE_COLUMNS = [
  'tool',
  'surface',
  'server',
  'calls',
  // Tokens the proposing model step reported, allocated per call (step total / calls in that step).
  // Empty cells when the runtime reported no per-step usage for that call — unknown, not zero.
  'input_tokens',
  'output_tokens',
  'failed',
  'unfinished',
  'median_duration_ms',
  'p95_duration_ms',
  'sessions',
  'last_used_at'
] as const

// One shape for both the text and the driver: `dayKeys` is the same 30-day local axis the table's
// sparkline uses, oldest first.
const toolUsageTable = (
  rows: readonly ToolUsageRow[],
  dayKeys: readonly string[]
): { header: string[]; rows: CsvValue[][] } => ({
  header: [...BASE_COLUMNS, ...dayKeys.map((key) => `calls_${key}`)],
  rows: rows.map((row) => [
    row.tool,
    row.surface,
    row.server ?? '',
    row.calls,
    row.inputTokens,
    row.outputTokens,
    row.failed,
    row.unfinished,
    row.medianDurationMs,
    row.p95DurationMs,
    row.sessions,
    row.lastUsedAt > 0 ? new Date(row.lastUsedAt).toISOString() : undefined,
    ...dayKeys.map((_, index) => row.dailyCalls[index] ?? 0)
  ])
})

export const renderToolUsageCsv = (
  rows: readonly ToolUsageRow[],
  dayKeys: readonly string[]
): string => {
  const table = toolUsageTable(rows, dayKeys)
  return renderCsv(table.header, table.rows)
}

export type ToolUsageCsvSave = CsvFileSave
export type ToolUsageCsvExportResult = CsvExportResult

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
  const table = toolUsageTable(rows, dayKeys)
  return writeCsvFile({
    fileName: toolUsageCsvFileName(period, now),
    header: table.header,
    rows: table.rows,
    saveBlobFile
  })
}
