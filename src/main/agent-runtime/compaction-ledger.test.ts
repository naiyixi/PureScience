import { describe, expect, it, vi } from 'vitest'
import {
  EVIDENCE_LEDGER_MAX_CHARS,
  EVIDENCE_LEDGER_SECTIONS,
  EVIDENCE_LEDGER_TITLE,
  compactTranscript,
  compactTranscriptAsync,
  createTranscriptCompactor,
  type TranscriptEntry
} from './compaction'
import { CancellationToken } from './cancellation'
import type { AgentMessage } from './types'

const entry = (
  role: 'user' | 'assistant' | 'tool',
  turn: number,
  text: string,
  extra: { toolName?: string; pinned?: boolean; toolArguments?: Record<string, unknown> } = {}
): TranscriptEntry => ({ role, turn, text, ...extra })

const big = (characters: number): string => 'x'.repeat(characters)

const ledgerReply = (extra = ''): string =>
  [
    EVIDENCE_LEDGER_TITLE,
    `## ${EVIDENCE_LEDGER_SECTIONS[0]}`,
    '- P00573：RPOL_BPT7，长度 883（UniProt，2026-12-28）',
    `## ${EVIDENCE_LEDGER_SECTIONS[1]}`,
    '- results/qc.csv（18 行）',
    `## ${EVIDENCE_LEDGER_SECTIONS[2]}`,
    '- 排除批次校正（样本量 < 3）',
    `## ${EVIDENCE_LEDGER_SECTIONS[3]}`,
    '- 待定：诱导剂浓度',
    extra
  ].join('\n')

type LedgerSummaryInput = { foldedEntries: readonly TranscriptEntry[]; existingLedger?: string }

// Small budget so a two-turn transcript folds on the first pass.
const FOLD_POLICY = { maxCharacters: 400, keepTailTurns: 1, elideToolOutputCharacters: 0 }

const longTranscript = (): TranscriptEntry[] => [
  entry('user', 1, '查 UniProt P00573 并读 qc.csv'),
  entry('assistant', 1, '先查数据库'),
  entry('tool', 1, big(600), { toolName: 'connector_genes_get_uniprot_entries' }),
  entry('user', 2, '继续下一步'),
  entry('assistant', 3, '当前回答'),
  entry('user', 4, '最后的追问'),
  entry('assistant', 4, '收尾')
]

describe('PB-4 Evidence Ledger', () => {
  it('turns folded turns into a pinned ledger at the head of the transcript', async () => {
    const summarizeFolded = vi.fn(async (_input: LedgerSummaryInput) => ledgerReply())
    const result = await compactTranscriptAsync(longTranscript(), {
      ...FOLD_POLICY,
      summarizeFolded
    })

    expect(result.status).toBe('compacted')
    expect(result.ledgerFallback).toBeUndefined()
    expect(result.folded.length).toBeGreaterThan(0)
    expect(summarizeFolded).toHaveBeenCalledTimes(1)
    const call = summarizeFolded.mock.calls[0]![0]
    expect(call.existingLedger).toBeUndefined()
    const foldedTurns = new Set(result.folded.map((folded) => folded.turn))
    expect(call.foldedEntries.every((item) => foldedTurns.has(item.turn))).toBe(true)
    expect(call.foldedEntries.length).toBeGreaterThan(0)

    const head = result.entries[0]!
    expect(head.pinned).toBe(true)
    expect(head.ledger).toBe(true)
    expect(head.text.startsWith(EVIDENCE_LEDGER_TITLE)).toBe(true)
    for (const section of EVIDENCE_LEDGER_SECTIONS) expect(head.text).toContain(section)
    expect(result.summary).toBe(head.text)
    expect(result.charactersAfter).toBe(
      result.entries.reduce((total, item) => total + item.text.length, 0)
    )
  })

  it('merges incrementally on a second fold and keeps exactly one ledger', async () => {
    const first = await compactTranscriptAsync(longTranscript(), {
      ...FOLD_POLICY,
      summarizeFolded: async () => ledgerReply()
    })
    expect(first.entries[0]!.ledger).toBe(true)

    const secondTranscript: TranscriptEntry[] = [
      ...first.entries,
      entry('user', 5, '再查一个读数'),
      entry('tool', 5, big(300), { toolName: 'read' }),
      entry('assistant', 6, '新的回答'),
      entry('user', 7, '继续'),
      entry('assistant', 8, '完')
    ]
    const summarizeFolded = vi.fn(async (_input: LedgerSummaryInput) =>
      ledgerReply('\n- 新增：PMID 3026048（PubMed）')
    )
    const second = await compactTranscriptAsync(secondTranscript, {
      ...FOLD_POLICY,
      summarizeFolded
    })

    expect(summarizeFolded).toHaveBeenCalledTimes(1)
    const call = summarizeFolded.mock.calls[0]![0]
    expect(call.existingLedger).toBe(first.entries[0]!.text)

    const ledgers = second.entries.filter(
      (item) => item.ledger === true || item.text.startsWith(EVIDENCE_LEDGER_TITLE)
    )
    expect(ledgers).toHaveLength(1)
    expect(second.entries[0]).toBe(ledgers[0])
    expect(second.entries[0]!.text).toContain('PMID 3026048')
    expect(second.entries[0]!.pinned).toBe(true)
  })

  it('caps a verbose ledger at 8000 characters', async () => {
    const verbose = ledgerReply(`\n${'a'.repeat(12_000)}`)
    const result = await compactTranscriptAsync(longTranscript(), {
      ...FOLD_POLICY,
      summarizeFolded: async () => verbose
    })

    const head = result.entries[0]!
    expect(head.text.length).toBeLessThanOrEqual(EVIDENCE_LEDGER_MAX_CHARS)
    expect(head.text).toContain('ledger truncated')
    expect(result.ledgerFallback).toBeUndefined()
  })

  it('falls back to the deterministic receipt when the summarizer throws', async () => {
    const baseline = compactTranscript(longTranscript(), FOLD_POLICY)
    const result = await compactTranscriptAsync(longTranscript(), {
      ...FOLD_POLICY,
      summarizeFolded: async () => {
        throw new Error('boom')
      }
    })

    expect(result.ledgerFallback).toBe('summarizer-failed')
    expect(result.entries).toEqual(baseline.entries)
    expect(result.summary).toBe(baseline.summary)
    expect(result.entries[0]!.ledger).toBeUndefined()
  })

  it('falls back when the summarizer exceeds its deadline', async () => {
    const started = Date.now()
    const result = await compactTranscriptAsync(longTranscript(), {
      ...FOLD_POLICY,
      summarizeTimeoutMs: 30,
      summarizeFolded: () => new Promise<string>(() => {})
    })

    expect(result.ledgerFallback).toBe('summarizer-timeout')
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(result.summary).toContain('[folded')
  })

  it('falls back when the reply is missing a section', async () => {
    const result = await compactTranscriptAsync(longTranscript(), {
      ...FOLD_POLICY,
      summarizeFolded: async () => `${EVIDENCE_LEDGER_TITLE}\n## 1. 已验证事实\n- only one section`
    })

    expect(result.ledgerFallback).toBe('sections-missing')
    expect(result.entries[0]!.ledger).toBeUndefined()
  })

  it('does not call the summarizer when eliding alone was enough', async () => {
    const summarizeFolded = vi.fn(async () => ledgerReply())
    const result = await compactTranscriptAsync(
      [
        entry('user', 1, 'read the file'),
        entry('tool', 1, big(2_000), { toolName: 'read' }),
        entry('assistant', 2, 'done')
      ],
      { maxCharacters: 1_500, keepTailTurns: 1, elideToolOutputCharacters: 100, summarizeFolded }
    )

    expect(result.status).toBe('compacted')
    expect(result.folded).toEqual([])
    expect(summarizeFolded).not.toHaveBeenCalled()
  })

  it('rejects with a cancel when the token is already aborted', async () => {
    const token = new CancellationToken()
    token.cancel('stop')
    await expect(
      compactTranscriptAsync(
        longTranscript(),
        { ...FOLD_POLICY, summarizeFolded: async () => ledgerReply() },
        { token }
      )
    ).rejects.toMatchObject({ kind: 'cancel' })
  })
})

describe('PB-4 elide markers and reobtainable declaration', () => {
  it('keeps tool name, key query arguments and a 200-char preview in the marker', async () => {
    const summaryEntry: TranscriptEntry = entry('tool', 1, `q=${'y'.repeat(1_000)}`, {
      toolName: 'connector_pubmed_search_articles',
      toolArguments: { query: 'CRISPR off-target HEK293T', limit: 10 }
    })
    const result = await compactTranscriptAsync(
      [
        entry('user', 1, 'search pubmed'),
        summaryEntry,
        entry('assistant', 2, 'ok'),
        entry('user', 3, 'next')
      ],
      {
        maxCharacters: 900,
        keepTailTurns: 1,
        elideToolOutputCharacters: 100,
        reobtainable: (name) => name.startsWith('connector_')
      }
    )

    const elided = result.entries.find(
      (item) => item.toolName === 'connector_pubmed_search_articles'
    )
    expect(elided?.text).toContain(
      '[elided connector_pubmed_search_articles output (query=CRISPR off-target HEK293T limit=10):'
    )
    expect(elided?.text).toContain('Preview: q=yyy')
    expect(elided?.text.length).toBeLessThan(500)
  })

  it('honours a policy reobtainable predicate for tools outside the filesystem set', async () => {
    const result = await compactTranscriptAsync(
      [
        entry('user', 1, 'fetch it'),
        entry('tool', 1, big(1_500), {
          toolName: 'fetch',
          toolArguments: { url: 'https://example.org/a' }
        }),
        entry('assistant', 2, 'read'),
        entry('user', 3, 'next')
      ],
      {
        maxCharacters: 900,
        keepTailTurns: 1,
        elideToolOutputCharacters: 100,
        reobtainable: (name) => name === 'fetch' || name === 'read'
      }
    )

    const fetchEntry = result.entries.find((item) => item.toolName === 'fetch')
    expect(fetchEntry?.text).toContain('[elided fetch output (url=https://example.org/a)')
    expect(result.elided).toEqual([{ turn: 1, toolName: 'fetch', characters: 1_500 }])
  })

  it('threads call arguments from the assistant message through the adapter into the marker', async () => {
    const compactor = createTranscriptCompactor({
      maxCharacters: 600,
      keepTailTurns: 1,
      elideToolOutputCharacters: 100,
      reobtainable: (name) => name === 'read'
    })
    const messages: AgentMessage[] = [
      { id: 'm1', role: 'user', text: 'read it', createdAt: 0 },
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        toolCalls: [{ id: 'call-1', name: 'read', arguments: { path: 'src/app.ts' } }],
        createdAt: 1
      },
      {
        id: 'm3',
        role: 'tool',
        text: big(1_500),
        toolCallId: 'call-1',
        toolName: 'read',
        createdAt: 2
      },
      { id: 'm4', role: 'assistant', text: 'done', createdAt: 3 },
      { id: 'm5', role: 'user', text: 'next task', createdAt: 4 }
    ]

    const result = await compactor.compact(messages)

    expect(result.compacted).toBe(true)
    const elidedMessage = result.messages.find((message) => message.role === 'tool')
    expect(elidedMessage?.text).toContain('[elided read output (path=src/app.ts):')
    expect(elidedMessage?.text).toContain('Preview: x')
  })
})
