// Shared CSV text and save-bridge plumbing for the tables in Settings → Token usage.
//
// One escaping rule and one save path for every table export, so a model name, a tool name and a
// date key are all quoted the same way. The bytes are the renderer's own: `renderCsv` is a pure
// function and the driver writes exactly what it returns (prefixed with a BOM so a spreadsheet reads
// UTF-8 names). A missing bridge is a named outcome (`no-bridge`), never a silent failure.

import type { SaveBlobFileResult } from '../../../../shared/file-save'

export type CsvValue = string | number | undefined

// A cell that starts with one of these is a formula in spreadsheet software. Names in these tables
// come from providers and models, not from us, so a leading apostrophe keeps the text text.
const FORMULA_PREFIX = /^[=+\-@\t\r]/

export const csvCell = (value: CsvValue): string => {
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
 */
export const renderCsv = (
  header: readonly string[],
  rows: readonly (readonly CsvValue[])[]
): string => {
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) lines.push(row.map(csvCell).join(','))
  return `${lines.join('\n')}\n`
}

export type CsvFileSave = (request: {
  suggestedName: string
  mimeType: string
  data: ArrayBuffer
}) => Promise<SaveBlobFileResult>

export type CsvExportResult = {
  saved: boolean
  /** The name the save dialog was offered — returned whether or not it was accepted. */
  fileName: string
  rows: number
  /** No `window.api.saveBlobFile` bridge in this window: nothing was attempted. */
  reason?: 'no-bridge'
  filePath?: string
  refused?: 'approval-denied'
}

export const writeCsvFile = async ({
  fileName,
  header,
  rows,
  saveBlobFile
}: {
  fileName: string
  header: readonly string[]
  rows: readonly (readonly CsvValue[])[]
  saveBlobFile?: CsvFileSave
}): Promise<CsvExportResult> => {
  const bridge =
    saveBlobFile ??
    (typeof window === 'undefined'
      ? undefined
      : (window.api?.saveBlobFile?.bind(window.api) as CsvFileSave | undefined))
  if (!bridge) return { saved: false, fileName, rows: rows.length, reason: 'no-bridge' }

  const text = renderCsv(header, rows)
  // BOM first: without it a spreadsheet opens UTF-8 CSV as the system's legacy code page and every
  // name outside ASCII turns to mojibake.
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
