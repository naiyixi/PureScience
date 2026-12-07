import { BookMarked, ChevronDown, ChevronUp, Loader2, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { useLanguage } from '@/i18n'
import {
  judgeDraftCitations,
  scanDraftCitations,
  type DraftCitationReport
} from '@/lib/draft-citations'

// The reader-facing half of draft citation placeholders. A clinical-document skeleton leaves
// `{{cite:key}}` in the text; this strip is the one place that says how many there are and — on request,
// by reading the project's own library — which keys already name a record and which do not. Verification
// is a press, not a side effect of opening the file: a large library is not read for a draft nobody asked
// about, and the press is what makes the two states (`linked` / `not linked`) an observation rather than a
// guess. Reading the document itself is pure; the only IPC is the existing `references.list`.

type CheckStatus = 'idle' | 'loading' | 'ready' | 'error'

export const DraftCitationCheck = ({
  content,
  projectId
}: {
  content: string
  projectId?: string
}): React.JSX.Element | null => {
  const { t } = useLanguage()
  const scan = useMemo(() => scanDraftCitations(content), [content])
  const [status, setStatus] = useState<CheckStatus>('idle')
  const [report, setReport] = useState<DraftCitationReport | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [expanded, setExpanded] = useState(false)

  if (scan.occurrences === 0 && scan.malformed.length === 0) return null

  const runCheck = async (): Promise<void> => {
    if (projectId === undefined) return
    setStatus('loading')
    setError(undefined)
    try {
      const references = await window.api.references.list(projectId)
      setReport(judgeDraftCitations(scan, references))
      setStatus('ready')
      setExpanded(true)
    } catch (cause) {
      // The library's own message is shown verbatim: "could not read" and "nothing linked" are different
      // facts, and only one of them means the draft has unlinked citations.
      setError(cause instanceof Error ? cause.message : String(cause))
      setStatus('error')
      setExpanded(true)
    }
  }

  const summary =
    report === undefined
      ? t('draftCitations.summary')
          .replace('{count}', String(scan.occurrences))
          .replace('{keys}', String(scan.keys.length))
      : t('draftCitations.linkedSummary')
          .replace('{linked}', String(report.linked.length))
          .replace('{unlinked}', String(report.unlinked.length))

  const rows = report === undefined ? [] : [...report.linked, ...report.unlinked]
  const malformed = report?.malformed ?? scan.malformed

  return (
    <div
      className="shrink-0 border-b border-border-200 bg-bg-100/80 px-3 py-1.5 text-xs"
      data-testid="draft-citation-strip"
    >
      <div className="flex flex-wrap items-center gap-2">
        <BookMarked aria-hidden="true" className="size-3.5 shrink-0 text-text-300" />
        <span className="min-w-0 flex-1 text-text-200" data-testid="draft-citation-summary">
          {summary}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={projectId === undefined || status === 'loading'}
          title={projectId === undefined ? t('draftCitations.noProject') : undefined}
          data-testid="draft-citation-check"
          onClick={() => void runCheck()}
        >
          {status === 'loading' ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : status === 'ready' ? (
            <RefreshCw aria-hidden="true" />
          ) : (
            <BookMarked aria-hidden="true" />
          )}
          {status === 'ready' ? t('draftCitations.recheck') : t('draftCitations.check')}
        </Button>
        {rows.length > 0 || malformed.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={
              expanded ? t('draftCitations.hideDetails') : t('draftCitations.showDetails')
            }
            aria-expanded={expanded}
            data-testid="draft-citation-toggle"
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        ) : null}
      </div>

      {expanded && status === 'error' ? (
        <p className="mt-1.5 text-text-200" data-testid="draft-citation-error">
          {t('draftCitations.error').replace('{message}', error ?? '')}
        </p>
      ) : null}

      {expanded && rows.length > 0 ? (
        <ul className="mt-1.5 space-y-0.5">
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex min-w-0 items-baseline gap-2"
              data-testid="draft-citation-row"
              data-linked={row.reference === undefined ? 'false' : 'true'}
            >
              <code className="shrink-0 rounded bg-bg-300 px-1 py-0.5 font-mono text-[11px] text-text-100">
                {row.key}
              </code>
              <span
                className={
                  row.reference === undefined
                    ? 'shrink-0 rounded border border-warning-100/60 px-1 text-[11px] text-warning-900'
                    : 'shrink-0 rounded border border-success-000/40 px-1 text-[11px] text-success-000'
                }
              >
                {row.reference === undefined
                  ? t('draftCitations.unlinked')
                  : t('draftCitations.linked')}
              </span>
              {row.reference === undefined ? null : (
                <span className="truncate text-text-200" data-testid="draft-citation-record">
                  {row.reference.title}
                  {row.reference.year === undefined ? '' : ` · ${row.reference.year}`}
                  {row.reference.venue === undefined ? '' : ` · ${row.reference.venue}`}
                </span>
              )}
              <span className="shrink-0 text-text-300">
                {t('draftCitations.occurrences').replace('{count}', String(row.count))}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {expanded && malformed.length > 0 ? (
        <ul className="mt-1 space-y-0.5">
          {malformed.map((row) => (
            <li
              key={`${row.line}:${row.raw}`}
              className="text-warning-900"
              data-testid="draft-citation-malformed"
            >
              {t('draftCitations.malformed').replace('{line}', String(row.line))}
              <code className="ml-1 rounded bg-bg-300 px-1 py-0.5 font-mono text-[11px]">
                {row.raw}
              </code>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
