import type { SessionCompactionRecord } from '../../../../shared/session-compaction'
import { useLanguage } from '@/i18n'
import { LOCALE_TAG } from '@/i18n/languages'

// A conversation whose context was compacted says so here, above the transcript: earlier messages
// were replaced by a summary, and the model kept going. Without this line the shortened context is
// only visible in the request the provider receives — and once the turn ends nothing on screen says
// it happened at all. The record rides on the session document, so a restart still says so.
type ContextCompactedNoticeProps = {
  compaction: SessionCompactionRecord | undefined
}

export function ContextCompactedNotice({
  compaction
}: ContextCompactedNoticeProps): React.JSX.Element | null {
  const { lang, t } = useLanguage()
  if (!compaction) return null

  return (
    <div
      data-testid="context-compacted-notice"
      role="status"
      className="mx-auto mb-3 w-full max-w-[56rem] rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
    >
      {t('ws.contextCompacted').replace('{count}', String(compaction.count))}
      {' · '}
      {t('ws.contextCompactedAt').replace(
        '{time}',
        new Date(compaction.lastAt).toLocaleString(LOCALE_TAG[lang])
      )}
    </div>
  )
}
