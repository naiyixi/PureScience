import { describe, expect, it } from 'vitest'
import {
  extractCitedIdentifiers,
  extractClaimedPaths,
  formatDeliverySelfCheckLine,
  runDeliverySelfCheck
} from './delivery-self-check'

describe('delivery self-check extractors', () => {
  it('extracts PMID and DOI citations in the forms people actually write', () => {
    const metrics = extractCitedIdentifiers(
      'Confirmed PMID: 3026048 and PMID 14766304; DOI: 10.1038/s41586-021-03819-2. Also pmid：123456.'
    )
    expect(metrics.pmids.sort()).toEqual(['123456', '14766304', '3026048'])
    expect(metrics.dois).toEqual(['10.1038/s41586-021-03819-2'])
  })

  it('strips trailing punctuation from a DOI and dedupes', () => {
    const metrics = extractCitedIdentifiers(
      'See DOI: 10.1093/nar/gkab123). And again DOI: 10.1093/nar/gkab123'
    )
    expect(metrics.dois).toEqual(['10.1093/nar/gkab123'])
  })

  it('extracts claimed artifact paths but ignores URLs and non-artifact words', () => {
    const paths = extractClaimedPaths(
      '已生成 `results/hits.csv` 与 notes/qc.md，图在 fig/fig1.png（原始 URL: https://example.org/data.csv），见 e.g. 和 v1.2。'
    )
    expect(paths).toContain('results/hits.csv')
    expect(paths).toContain('notes/qc.md')
    expect(paths).toContain('fig/fig1.png')
    expect(paths.some((path) => path.includes('example.org'))).toBe(false)
    expect(paths).not.toContain('e.g.')
    expect(paths).not.toContain('v1.2')
  })
})

describe('runDeliverySelfCheck', () => {
  const always = (answer: boolean) => (): boolean => answer

  it('flags a cited PMID and DOI that never appeared in the tool records', async () => {
    const findings = await runDeliverySelfCheck({
      reportText: '据报道 PMID: 3026048，另见 DOI: 10.1038/abc。',
      toolText: 'pubmed lookup returned {"pmid":"11111111"}',
      pathExists: always(true)
    })

    expect(findings).toEqual([
      expect.objectContaining({ kind: 'unverified-citation', key: 'PMID 3026048' }),
      expect.objectContaining({ kind: 'unverified-citation', key: 'DOI 10.1038/abc' })
    ])
    expect(formatDeliverySelfCheckLine(findings[0]!)).toContain('[unverified-citation]')
  })

  it('accepts citations that the tool records contain (DOI matching is case-insensitive)', async () => {
    const findings = await runDeliverySelfCheck({
      reportText: '已用 PMID 3026048 与 DOI 10.1000/ABC.1 核实。',
      toolText: 'lookup: {"pmid":"3026048"}\ndoi 10.1000/abc.1 resolved',
      pathExists: always(true)
    })
    expect(findings).toEqual([])
  })

  it('flags a claimed file that does not exist and accepts one that does', async () => {
    const findings = await runDeliverySelfCheck({
      reportText: '产物：`results/hits.csv` 与 `results/missing.csv`',
      toolText: '',
      pathExists: (path) => path === 'results/hits.csv'
    })
    expect(findings).toEqual([
      expect.objectContaining({ kind: 'missing-artifact', key: 'results/missing.csv' })
    ])
    expect(findings[0]!.detail).toContain('results/missing.csv')
  })
})
