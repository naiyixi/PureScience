import { useState } from 'react'
import { ClipboardCopy, FileText } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useLanguage, type TranslationKey } from '@/i18n'
import {
  renderRecordSheet,
  type RecordSheetLabelKey,
  type RecordSheetLabels
} from '../../../../shared/record-sheet-markdown'

// The record sheet lives beside the package export because it answers the same question the package
// raises — "what happened here, and who can be held to it?" — but it is a plain Markdown page, not a
// package: it can be pasted next to a citation, attached to a lab notebook, or read by someone who will
// never install this app.
//
// The six headings are the plan's six questions, in the plan's order. The last section is what the page
// does NOT claim, and it is not optional: a sheet that only lists what it checked invites the reader to
// conclude more than was checked.
type RecordSheetSectionProps = {
  projectId: string
  sessionId: string | undefined
  sessionTitle?: string
}

const LABEL_KEYS = {
  heading: 'sessions.recordSheet.section.heading',
  who: 'sessions.recordSheet.section.who',
  when: 'sessions.recordSheet.section.when',
  model: 'sessions.recordSheet.section.model',
  work: 'sessions.recordSheet.section.work',
  files: 'sessions.recordSheet.section.files',
  approvals: 'sessions.recordSheet.section.approvals',
  notClaimed: 'sessions.recordSheet.section.notClaimed',
  hashConfirmed: 'sessions.recordSheet.hash.confirmed',
  hashRecomputed: 'sessions.recordSheet.hash.recomputed',
  hashMismatch: 'sessions.recordSheet.hash.mismatch',
  hashRecordedOnly: 'sessions.recordSheet.hash.recordedOnly',
  hashUnrecorded: 'sessions.recordSheet.hash.unrecorded',
  hashTooLarge: 'sessions.recordSheet.hash.tooLarge',
  hashUnreadable: 'sessions.recordSheet.hash.unreadable',
  noFiles: 'sessions.recordSheet.empty.files',
  noFailures: 'sessions.recordSheet.empty.failures',
  noRefusals: 'sessions.recordSheet.empty.refusals',
  noModel: 'sessions.recordSheet.empty.model',
  'notClaimed.analysis': 'sessions.recordSheet.notClaimed.analysis',
  'notClaimed.reproduction': 'sessions.recordSheet.notClaimed.reproduction',
  'notClaimed.trust': 'sessions.recordSheet.notClaimed.trust',
  'notClaimed.completeness': 'sessions.recordSheet.notClaimed.completeness'
} as const satisfies Record<RecordSheetLabelKey, TranslationKey>

const RecordSheetSection = ({
  projectId,
  sessionId,
  sessionTitle
}: RecordSheetSectionProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [markdown, setMarkdown] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<'missing' | 'unreadable' | undefined>(undefined)
  const [copied, setCopied] = useState(false)

  const labels: RecordSheetLabels = (key) => t(LABEL_KEYS[key])

  const build = async (): Promise<string | undefined> => {
    if (!sessionId) return undefined
    setBusy(true)
    setFailure(undefined)
    setCopied(false)
    const outcome = await window.api.sessions.recordSheet({ projectId, sessionId })
    setBusy(false)
    if (outcome.status !== 'ok') {
      setFailure(outcome.status === 'session-missing' ? 'missing' : 'unreadable')
      return undefined
    }
    const page = renderRecordSheet(outcome.facts, labels)
    setMarkdown(page)
    return page
  }

  const save = async (): Promise<void> => {
    const page = markdown ?? (await build())
    if (page === undefined) return
    const name = `${(sessionTitle ?? sessionId ?? 'session').replace(/[\\/:*?"<>|]/g, '-')} 记录一页纸.md`
    await window.api.saveBlobFile({
      suggestedName: name,
      mimeType: 'text/markdown',
      data: new TextEncoder().encode(page).buffer as ArrayBuffer
    })
  }

  const copy = async (): Promise<void> => {
    const page = markdown ?? (await build())
    if (page === undefined) return
    await navigator.clipboard.writeText(page)
    setCopied(true)
  }

  return (
    <section
      data-testid="record-sheet-section"
      className="mt-4 border-t border-border/60 pt-3 text-xs"
    >
      <h3 className="font-medium text-foreground">{t('sessions.recordSheet.sectionLabel')}</h3>
      <p className="mt-1 text-muted-foreground">{t('sessions.recordSheet.hint')}</p>

      {failure !== undefined ? (
        <p role="alert" data-testid="record-sheet-failure" className="mt-2 text-destructive">
          {failure === 'missing'
            ? t('sessions.recordSheet.failure.missing')
            : t('sessions.recordSheet.failure.unreadable')}
        </p>
      ) : null}

      {markdown !== undefined ? (
        <pre
          data-testid="record-sheet-preview"
          className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-[11px] leading-relaxed text-foreground"
        >
          {markdown}
        </pre>
      ) : null}

      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="record-sheet-save"
          disabled={busy || !sessionId}
          onClick={() => void save()}
        >
          <FileText aria-hidden="true" />
          {busy ? t('common.exporting') : t('sessions.recordSheet.save')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="record-sheet-copy"
          disabled={busy || !sessionId}
          onClick={() => void copy()}
        >
          <ClipboardCopy aria-hidden="true" />
          {copied ? t('sessions.recordSheet.copied') : t('sessions.recordSheet.copy')}
        </Button>
      </div>
    </section>
  )
}

export { RecordSheetSection }
