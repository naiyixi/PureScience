import type { DeliverySelfCheckFinding } from '../../../../shared/delivery-self-check'
import { useLanguage } from '@/i18n'

// Delivery self-check notice (PB-7). Pure UI: the findings were computed by the deterministic self-check in
// `shared/delivery-self-check.ts` before the reply left the runtime — a PMID/DOI that no tool record in this
// session produced, or a file the reply claims but the workspace/notebook data dir does not hold. This
// notice is the visible half of that check (the other half is the reviewer prompt section and the log line);
// it never replaces the reply and never blocks the turn.
type DeliverySelfCheckNoticeProps = {
  findings: readonly DeliverySelfCheckFinding[] | undefined
}

export function DeliverySelfCheckNotice({
  findings
}: DeliverySelfCheckNoticeProps): React.JSX.Element | null {
  const { t } = useLanguage()
  if (!findings || findings.length === 0) return null

  return (
    <div
      data-testid="delivery-self-check-notice"
      role="status"
      className="mx-auto mb-3 w-full max-w-[56rem] rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
    >
      <div className="font-medium text-foreground">
        {t('ws.deliverySelfCheckTitle').replace('{count}', String(findings.length))}
      </div>
      <ul className="mt-1 space-y-0.5">
        {findings.map((finding) => (
          <li key={`${finding.kind}:${finding.key}`} data-finding-kind={finding.kind}>
            {t(
              finding.kind === 'unverified-citation'
                ? 'ws.deliverySelfCheckCitation'
                : 'ws.deliverySelfCheckArtifact'
            ).replace('{key}', finding.key)}
          </li>
        ))}
      </ul>
    </div>
  )
}
