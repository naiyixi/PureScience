import { parse } from 'papaparse'

import { getFileExtension } from '../../preview-support'
import { PreviewErrorCard, PreviewLoadingContent } from '../PreviewFallback'
import type { PreviewFileRendererProps } from '../preview-types'
import { usePreviewFileContent } from '../usePreviewFileContent'
import { useLanguage } from '@/i18n'

const VISIBLE_ROWS = 100
const VISIBLE_COLUMNS = 24
// One extra row past the last visible one is parsed only to answer "is there more?". Without it an
// exactly-100-row file is indistinguishable from a truncated one, and the count below has to lie in
// one of the two directions.
const ROW_PROBE = VISIBLE_ROWS + 2

const parseCsvRows = (
  content: string,
  extension: string
): { rows: string[][]; errors: string[] } => {
  const parsed = parse<string[]>(content, {
    delimiter: extension === 'tsv' ? '\t' : '',
    skipEmptyLines: true,
    preview: ROW_PROBE
  })

  return {
    rows: parsed.data.filter((row): row is string[] => Array.isArray(row)),
    errors: parsed.errors.map((error) => error.message)
  }
}

export const CsvPreviewRenderer = ({ item }: PreviewFileRendererProps): React.JSX.Element => {
  const { t } = useLanguage()
  const state = usePreviewFileContent(item)

  if (state.status === 'loading') return <PreviewLoadingContent />

  if (state.status === 'error' || state.preview.encoding !== 'utf8') {
    return (
      <PreviewErrorCard
        name={item.name}
        error={state.status === 'error' ? state.error : undefined}
        fallbackMessage={t('previewFallback.csvReadFailed')}
      />
    )
  }

  const { rows, errors } = parseCsvRows(state.preview.content, getFileExtension(item.name))
  const headers = rows[0] ?? []
  const dataRows = rows.slice(1, VISIBLE_ROWS + 1)
  const visibleHeaders = headers.slice(0, VISIBLE_COLUMNS)
  const hiddenColumnCount = Math.max(headers.length - visibleHeaders.length, 0)
  // Two different truncations share one label: the reader stops at the byte cap
  // (`preview.truncated`), and the parser stops after the probe row. Either one means the count is a
  // floor, not the file's real size; only when neither applies is it the true number.
  const rowCountIsFloor = state.preview.truncated || rows.length > VISIBLE_ROWS + 1
  const rowCountLabel = t('preview.csvRowSummary', {
    rows: `${dataRows.length}${rowCountIsFloor ? '+' : ''}`,
    columns: headers.length
  })

  return (
    <div className="flex size-full flex-col overflow-hidden bg-bg-10">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-300 bg-bg-000 px-3 py-2 text-[12px] text-text-300">
        <span>{rowCountLabel}</span>
        <span className="shrink-0">
          {t('preview.csvShowingVisible', {
            shown: dataRows.length,
            columns: visibleHeaders.length
          })}
        </span>
        {errors[0] ? <span className="text-danger-000"> · {errors[0]}</span> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-separate border-spacing-0 text-left text-[12px]">
          <thead className="sticky top-0 z-10 bg-bg-200 text-text-000">
            <tr>
              <th className="sticky left-0 z-20 w-12 border-b border-r border-border-300 bg-bg-200 px-3 py-2 text-right font-mono text-text-300">
                #
              </th>
              {visibleHeaders.map((header, index) => {
                const columnLabel = header || t('preview.csvColumnLabel', { index: index + 1 })
                return (
                  <th
                    key={`${header}-${index}`}
                    className="max-w-[180px] border-b border-r border-border-300 bg-bg-200 px-3 py-2 font-medium"
                  >
                    <span className="block truncate" title={columnLabel}>
                      {columnLabel}
                    </span>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="bg-bg-000 text-text-100">
            {dataRows.map((row, rowIndex) => (
              <tr key={rowIndex} className="odd:bg-bg-10">
                <td className="sticky left-0 z-[1] w-12 border-b border-r border-border-300 bg-inherit px-3 py-1.5 text-right font-mono text-text-300">
                  {rowIndex + 1}
                </td>
                {visibleHeaders.map((_, columnIndex) => (
                  <td
                    key={`${rowIndex}-${columnIndex}`}
                    className="max-w-[180px] border-b border-r border-border-300 px-3 py-1.5 align-top"
                  >
                    <span className="block truncate" title={row[columnIndex] ?? ''}>
                      {row[columnIndex] ?? ''}
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hiddenColumnCount > 0 ? (
        <div className="shrink-0 border-t border-border-300 bg-bg-000 px-3 py-2 text-[12px] text-text-300">
          {t('preview.csvHiddenColumns', { count: hiddenColumnCount })}
        </div>
      ) : null}
    </div>
  )
}
