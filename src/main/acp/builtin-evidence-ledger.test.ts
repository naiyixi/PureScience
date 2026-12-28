import { describe, expect, it } from 'vitest'
import { EVIDENCE_LEDGER_SECTIONS, EVIDENCE_LEDGER_TITLE } from '../agent-runtime/compaction'
import {
  EVIDENCE_LEDGER_SYSTEM_PROMPT,
  buildEvidenceLedgerUserPrompt
} from './builtin-evidence-ledger'

describe('builtin evidence ledger summarizer prompt', () => {
  it('names the ledger title, the four fixed sections, and the turn/role/tool of each entry', () => {
    const prompt = buildEvidenceLedgerUserPrompt({
      foldedEntries: [
        {
          role: 'tool',
          turn: 3,
          text: '{"pmid":"3026048"}',
          toolName: 'connector_pubmed_lookup_article_by_citation'
        }
      ]
    })

    expect(prompt).toContain(`\`${EVIDENCE_LEDGER_TITLE}\``)
    for (const section of EVIDENCE_LEDGER_SECTIONS) expect(prompt).toContain(`\`## ${section}\``)
    expect(prompt).toContain('[turn 3 · tool · connector_pubmed_lookup_article_by_citation]')
    expect(prompt).toContain('{"pmid":"3026048"}')
    expect(prompt).toContain('尚无')
    expect(EVIDENCE_LEDGER_SYSTEM_PROMPT).toContain('不得改写数字')
    expect(EVIDENCE_LEDGER_SYSTEM_PROMPT).toContain('8000')
  })

  it('asks for an incremental merge and carries the existing ledger verbatim', () => {
    const existing = `${EVIDENCE_LEDGER_TITLE}\n## ${EVIDENCE_LEDGER_SECTIONS[0]}\n- P00573 长度 883`
    const prompt = buildEvidenceLedgerUserPrompt({
      foldedEntries: [{ role: 'user', turn: 9, text: 'new turn' }],
      existingLedger: existing
    })

    expect(prompt).toContain('必须增量合并')
    expect(prompt).toContain(existing)
    expect(prompt).not.toContain('尚无')
  })

  it('caps oversized entries and an oversized folded transcript', () => {
    const huge = 'z'.repeat(20_000)
    const prompt = buildEvidenceLedgerUserPrompt({
      foldedEntries: Array.from({ length: 20 }, (_, index) => ({
        role: 'tool' as const,
        turn: index + 1,
        text: huge,
        toolName: 'read'
      }))
    })

    expect(prompt.length).toBeLessThan(70_000)
    expect(prompt).toContain('chars omitted')
    expect(prompt).toContain('transcript truncated')
  })
})
