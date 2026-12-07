// What a draft's `{{cite:key}}` placeholders say on their own, and what they say once the project's
// library is read. The two cases that must stay distinguishable: a key the library has (linked) and a key
// it does not (not linked) — and neither may swallow a malformed placeholder, which is the shape that
// silently turns "a citation belongs here" into "no citation needed".
import { describe, expect, it } from 'vitest'

import { judgeDraftCitations, scanDraftCitations } from './draft-citations'

describe('scanDraftCitations', () => {
  it('counts occurrences, keys and lines, and keeps repeated keys together', () => {
    const scan = scanDraftCitations(
      [
        '# 方案',
        '背景见 {{cite:背景-综述}}。',
        '',
        '方法见 {{cite:Zhang2024}}，',
        '再看 {{cite:背景-综述}}。'
      ].join('\n')
    )

    expect(scan.occurrences).toBe(3)
    expect(scan.keys).toEqual([
      { key: '背景-综述', count: 2, lines: [2, 5] },
      { key: 'Zhang2024', count: 1, lines: [4] }
    ])
    expect(scan.malformed).toEqual([])
  })

  it('keeps an empty or whitespace key as malformed rather than counting it as a citation', () => {
    const scan = scanDraftCitations('第一行 {{cite: }} 与第二行 {{cite:a b}}')

    expect(scan.occurrences).toBe(0)
    expect(scan.malformed).toEqual([
      { reason: 'empty-key', raw: '{{cite: }}', line: 1 },
      { reason: 'empty-key', raw: '{{cite:a b}}', line: 1 }
    ])
  })

  it('finds nothing in a document without placeholders', () => {
    expect(scanDraftCitations('# 没有引文\n\n正文。')).toEqual({
      occurrences: 0,
      keys: [],
      malformed: []
    })
  })
})

describe('judgeDraftCitations', () => {
  const references = [
    {
      citationKey: 'Zhang2024',
      id: 'ref-1',
      title: 'A trial of something',
      year: 2024,
      venue: 'Lancet'
    },
    { citationKey: 'Li2023', id: 'ref-2', title: 'Another trial' }
  ]

  it('separates linked keys from keys the library does not have', () => {
    const scan = scanDraftCitations('{{cite:Zhang2024}} {{cite:背景-综述}} {{cite:Li2023}}')
    const report = judgeDraftCitations(scan, references)

    expect(report.occurrences).toBe(3)
    expect(report.linked.map((row) => row.key)).toEqual(['Zhang2024', 'Li2023'])
    expect(report.linked[0].reference).toEqual({
      id: 'ref-1',
      title: 'A trial of something',
      year: 2024,
      venue: 'Lancet'
    })
    expect(report.unlinked.map((row) => row.key)).toEqual(['背景-综述'])
    expect(report.unlinked[0].reference).toBeUndefined()
  })

  it('is case-sensitive: a key cased differently is not the record', () => {
    const report = judgeDraftCitations(scanDraftCitations('{{cite:zhang2024}}'), references)

    expect(report.linked).toEqual([])
    expect(report.unlinked.map((row) => row.key)).toEqual(['zhang2024'])
  })

  it('carries malformed placeholders through, so an unread key is not reported as linked or absent', () => {
    const report = judgeDraftCitations(scanDraftCitations('{{cite: }}'), references)

    expect(report.occurrences).toBe(0)
    expect(report.malformed).toEqual([{ reason: 'empty-key', raw: '{{cite: }}', line: 1 }])
    expect(report.linked).toEqual([])
    expect(report.unlinked).toEqual([])
  })
})
