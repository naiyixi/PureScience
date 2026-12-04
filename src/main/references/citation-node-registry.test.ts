import { describe, expect, it } from 'vitest'

import type { CitationCandidate } from '../../shared/references-citation-discovery'
import { CitationNodeRegistry } from './citation-node-registry'

const candidate = (openAlexId: string, doi?: string): CitationCandidate => ({
  openAlexId,
  ...(doi === undefined ? {} : { doi }),
  title: `work ${openAlexId}`,
  chineseSignals: [],
  sourceUrl: `https://openalex.org/${openAlexId}`
})

describe('CitationNodeRegistry', () => {
  it('remembers the handles a walk returned, so a graph can expand from them', () => {
    const registry = new CitationNodeRegistry()
    registry.remember('p1', [candidate('W1', '10.1/a'), candidate('W2', '10.1/b')])

    expect(registry.get('p1', 'W1')).toMatchObject({ openAlexId: 'W1', doi: '10.1/a' })
    expect(registry.size('p1')).toBe(2)
  })

  it('drops candidates with no DOI: there is nothing to query from them', () => {
    const registry = new CitationNodeRegistry()
    registry.remember('p1', [candidate('W1'), candidate('W2', '10.1/b')])

    expect(registry.get('p1', 'W1')).toBeUndefined()
    expect(registry.size('p1')).toBe(1)
  })

  it('keeps projects apart, so one project cannot expand another project’s walk', () => {
    const registry = new CitationNodeRegistry()
    registry.remember('p1', [candidate('W1', '10.1/a')])

    expect(registry.get('p2', 'W1')).toBeUndefined()
  })

  it('evicts oldest-first once the per-project bound is reached', () => {
    const registry = new CitationNodeRegistry(3)
    registry.remember('p1', [
      candidate('W1', '10.1/a'),
      candidate('W2', '10.1/b'),
      candidate('W3', '10.1/c')
    ])
    registry.remember('p1', [candidate('W4', '10.1/d')])

    expect(registry.size('p1')).toBe(3)
    expect(registry.get('p1', 'W1')).toBeUndefined()
    expect(registry.get('p1', 'W4')).toBeDefined()
  })

  it('moves a re-seen handle to the fresh end instead of evicting it', () => {
    const registry = new CitationNodeRegistry(2)
    registry.remember('p1', [candidate('W1', '10.1/a'), candidate('W2', '10.1/b')])
    registry.remember('p1', [candidate('W1', '10.1/a'), candidate('W3', '10.1/c')])

    expect(registry.get('p1', 'W1')).toBeDefined()
    expect(registry.get('p1', 'W2')).toBeUndefined()
  })
})
