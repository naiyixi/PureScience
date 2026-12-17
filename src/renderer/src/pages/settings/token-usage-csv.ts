// Model-table and daily-activity exports: the rows the Settings → Token usage tables already show,
// written as CSV through the same shared escaping rule, BOM and save bridge as the tool table.
//
// Column names are stable English identifiers (not translated) and the numbers are the raw counts,
// not the locale-formatted strings the tables display — a CSV is read by a spreadsheet, not by eye.

import {
  localDateKey,
  type TokenUsageDailyPoint,
  type TokenUsageModelPoint,
  type TokenUsagePeriod
} from './token-usage-analytics'
import {
  renderCsv,
  writeCsvFile,
  type CsvExportResult,
  type CsvFileSave,
  type CsvValue
} from './csv-export'

const MODEL_COLUMNS = [
  'model',
  'provider',
  'turns',
  'input_tokens',
  'cache_tokens',
  'output_tokens',
  'total_tokens'
] as const

const DAILY_COLUMNS = [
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
] as const

const modelRows = (models: readonly TokenUsageModelPoint[]): CsvValue[][] =>
  models.map((point) => [
    point.model,
    point.provider ?? '',
    point.turns,
    point.inputTokens,
    point.cacheTokens,
    point.outputTokens,
    point.totalTokens
  ])

const dailyRows = (days: readonly TokenUsageDailyPoint[]): CsvValue[][] =>
  days.map((point) => [
    point.dateKey,
    point.inputTokens,
    point.cacheTokens,
    point.outputTokens,
    point.totalTokens,
    point.newConversations,
    point.newProjects,
    point.newArtifacts,
    point.runs,
    point.toolCalls
  ])

/** One line per attributed model, exactly the rows of the model table. */
export const renderModelUsageCsv = (models: readonly TokenUsageModelPoint[]): string =>
  renderCsv(MODEL_COLUMNS, modelRows(models))

/** One line per local day on the heatmap's 30-day axis, oldest first, every metric as its own column. */
export const renderDailyActivityCsv = (days: readonly TokenUsageDailyPoint[]): string =>
  renderCsv(DAILY_COLUMNS, dailyRows(days))

export type TokenUsageCsvSave = CsvFileSave
export type TokenUsageCsvExportResult = CsvExportResult

// The model rows are period-filtered, so the period is part of the name.
export const modelUsageCsvFileName = (period: TokenUsagePeriod, now: number): string =>
  `model-usage-${period}-${localDateKey(now)}.csv`

// The daily activity window is the fixed 30-day axis, independent of the period selector.
export const dailyActivityCsvFileName = (now: number): string =>
  `daily-activity-${localDateKey(now)}.csv`

export const exportModelUsageCsv = async ({
  models,
  period,
  now = Date.now(),
  saveBlobFile
}: {
  models: readonly TokenUsageModelPoint[]
  period: TokenUsagePeriod
  now?: number
  saveBlobFile?: TokenUsageCsvSave
}): Promise<TokenUsageCsvExportResult> =>
  writeCsvFile({
    fileName: modelUsageCsvFileName(period, now),
    header: MODEL_COLUMNS,
    rows: modelRows(models),
    saveBlobFile
  })

export const exportDailyActivityCsv = async ({
  days,
  now = Date.now(),
  saveBlobFile
}: {
  days: readonly TokenUsageDailyPoint[]
  now?: number
  saveBlobFile?: TokenUsageCsvSave
}): Promise<TokenUsageCsvExportResult> =>
  writeCsvFile({
    fileName: dailyActivityCsvFileName(now),
    header: DAILY_COLUMNS,
    rows: dailyRows(days),
    saveBlobFile
  })
