// Rendering the record sheet as Markdown. Kept out of the collector so the text can follow the interface
// language while the facts stay language-neutral, and so a test can assert the six sections exist without
// booting a window.

import type { RecordSheetFacts, RecordSheetFileFact } from './record-sheet'

export type RecordSheetLabelKey =
  | 'heading'
  | 'who'
  | 'when'
  | 'model'
  | 'work'
  | 'files'
  | 'approvals'
  | 'notClaimed'
  | 'hashConfirmed'
  | 'hashRecomputed'
  | 'hashMismatch'
  | 'hashRecordedOnly'
  | 'hashUnrecorded'
  | 'hashTooLarge'
  | 'hashUnreadable'
  | 'noFiles'
  | 'noFailures'
  | 'noRefusals'
  | 'noModel'
  | 'notClaimed.analysis'
  | 'notClaimed.reproduction'
  | 'notClaimed.trust'
  | 'notClaimed.completeness'

export type RecordSheetLabels = (key: RecordSheetLabelKey) => string

const BYTES = (size: number): string => `${size} B`

const fileLine = (file: RecordSheetFileFact, labels: RecordSheetLabels): string => {
  const hash = file.actual ?? file.recorded
  const state = {
    confirmed: labels('hashConfirmed'),
    recomputed: labels('hashRecomputed'),
    mismatch: labels('hashMismatch'),
    'recorded-only': labels('hashRecordedOnly'),
    unrecorded: labels('hashUnrecorded'),
    'too-large': labels('hashTooLarge'),
    unreadable: labels('hashUnreadable')
  }[file.state]
  const digest =
    file.state === 'mismatch'
      ? `sha256 ${file.recorded ?? '—'} → ${file.actual ?? '—'}`
      : `sha256 ${hash ?? '—'}`
  return `- \`${file.name}\` · ${file.source} · ${BYTES(file.size)} · ${digest} · **${state}**`
}

const NOT_CLAIMED_KEY = {
  'the-analysis-is-correct': 'notClaimed.analysis',
  'the-experiment-reproduces': 'notClaimed.reproduction',
  'the-signer-can-be-trusted': 'notClaimed.trust',
  'the-transcript-is-complete': 'notClaimed.completeness'
} as const satisfies Record<string, RecordSheetLabelKey>

export const renderRecordSheet = (facts: RecordSheetFacts, labels: RecordSheetLabels): string => {
  const lines: string[] = []
  const title = facts.session.title ?? facts.session.id

  lines.push(`# ${labels('heading')} — ${title}`, '')

  lines.push(`## ${labels('who')}`, '')
  lines.push(`- ${facts.who.localUser}`)
  lines.push(`- ${facts.who.signerName} · keyId \`${facts.who.keyId}\``)
  if (facts.who.frameworkId !== undefined) {
    lines.push(
      `- ${facts.who.frameworkId}${facts.who.backendId === undefined ? '' : ` · ${facts.who.backendId}`}`
    )
  }
  lines.push('')

  lines.push(`## ${labels('when')}`, '')
  lines.push(`- ${new Date(facts.when.sessionCreatedAt).toISOString()}`)
  lines.push(`- ${new Date(facts.when.sessionUpdatedAt).toISOString()}`)
  if (facts.when.firstActivityAt !== undefined && facts.when.lastActivityAt !== undefined) {
    lines.push(
      `- ${new Date(facts.when.firstActivityAt).toISOString()} → ${new Date(facts.when.lastActivityAt).toISOString()}`
    )
  }
  lines.push(`- ${facts.when.messageCount}`)
  lines.push('')

  lines.push(`## ${labels('model')}`, '')
  if (facts.models.length === 0) {
    lines.push(`- ${labels('noModel')}`)
  } else {
    for (const model of facts.models) {
      const provider =
        model.reportedFrameworkId === undefined ? '' : ` (provider: ${model.reportedFrameworkId})`
      lines.push(`- ${model.model} · ${model.frameworkId} · ${model.backendId}${provider}`)
    }
  }
  lines.push('')

  lines.push(`## ${labels('work')}`, '')
  lines.push(`- ${facts.work.toolCalls}`)
  for (const row of facts.work.byTool) {
    const names = row.names.length === 0 ? '' : ` · ${row.names.join(', ')}`
    lines.push(`- \`${row.tool}\`${names} · ${row.completed} ✓ · ${row.failed} ✗`)
  }
  if (facts.work.failures.length === 0) {
    lines.push(`- ${labels('noFailures')}`)
  } else {
    for (const failure of facts.work.failures) {
      lines.push(`- \`${failure.tool}\` — ${failure.reason}`)
    }
  }
  lines.push('')

  lines.push(`## ${labels('files')}`, '')
  if (facts.files.length === 0) {
    lines.push(`- ${labels('noFiles')}`)
  } else {
    for (const file of facts.files) lines.push(fileLine(file, labels))
  }
  lines.push('')

  lines.push(`## ${labels('approvals')}`, '')
  if (facts.approvals.length === 0) {
    lines.push(`- ${labels('noRefusals')}`)
  } else {
    for (const approval of facts.approvals) lines.push(`- [${approval.kind}] ${approval.detail}`)
  }
  lines.push('')

  lines.push(`## ${labels('notClaimed')}`, '')
  for (const item of facts.notClaimed) {
    const key = NOT_CLAIMED_KEY[item as keyof typeof NOT_CLAIMED_KEY]
    lines.push(`- ${key === undefined ? item : labels(key)}`)
  }
  lines.push('')

  return lines.join('\n')
}
