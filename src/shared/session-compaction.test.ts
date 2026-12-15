import { describe, expect, it } from 'vitest'

import { recordSessionCompaction, sanitizeSessionCompaction } from './session-compaction'

describe('session compaction record', () => {
  it('survives a save/load round-trip and counts each compaction', () => {
    const first = recordSessionCompaction(undefined, 1_700_000_000_000)
    expect(first).toEqual({ count: 1, lastAt: 1_700_000_000_000 })

    const second = recordSessionCompaction(first, 1_700_000_500_000)
    expect(second).toEqual({ count: 2, lastAt: 1_700_000_500_000 })
    expect(sanitizeSessionCompaction(second)).toEqual(second)
  })

  it('drops a record a hand-edited document could have invented', () => {
    expect(sanitizeSessionCompaction(undefined)).toBeUndefined()
    expect(sanitizeSessionCompaction(null)).toBeUndefined()
    expect(sanitizeSessionCompaction({ count: 0, lastAt: 1 })).toBeUndefined()
    expect(sanitizeSessionCompaction({ count: -1, lastAt: 1 })).toBeUndefined()
    expect(sanitizeSessionCompaction({ count: 1, lastAt: 0 })).toBeUndefined()
    expect(sanitizeSessionCompaction({ count: '2', lastAt: 1 })).toBeUndefined()
    expect(sanitizeSessionCompaction({ count: 1, lastAt: Number.NaN })).toBeUndefined()
  })
})
