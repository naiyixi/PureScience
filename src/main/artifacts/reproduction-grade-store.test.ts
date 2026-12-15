import { describe, expect, it, vi } from 'vitest'

import { parseStoredReproductionGrade } from '../../shared/reproduction-grade'
import { storeReproductionGrade } from './reproduction-grade-store'

const report = {
  checkedAt: '2026-12-15T01:23:45.000Z',
  verdict: 'bytes-match' as const,
  grade: {
    grade: 'R1' as const,
    reached: ['R0' as const, 'R1' as const],
    gaps: ['never-re-executed' as const],
    labels: []
  }
}

describe('storeReproductionGrade', () => {
  it('writes the grade the check concluded so a later reader can see it', async () => {
    const write = vi.fn(async (_serialized: string) => undefined)

    await expect(storeReproductionGrade({ report, write })).resolves.toBe(true)

    expect(write).toHaveBeenCalledOnce()
    expect(parseStoredReproductionGrade(write.mock.calls[0]?.[0] ?? '')).toEqual({
      schemaVersion: 2,
      checkedAt: report.checkedAt,
      verdict: report.verdict,
      grade: 'R1',
      gaps: ['never-re-executed'],
      history: []
    })
  })

  it('appends the previous check to history instead of overwriting it', async () => {
    const write = vi.fn(async (_serialized: string) => undefined)
    const previousSerialized = JSON.stringify({
      schemaVersion: 2,
      checkedAt: '2026-12-14T09:00:00.000Z',
      verdict: 'bytes-match',
      grade: 'R0',
      gaps: ['record-not-readable'],
      history: []
    })

    await expect(storeReproductionGrade({ report, previousSerialized, write })).resolves.toBe(true)

    expect(parseStoredReproductionGrade(write.mock.calls[0]?.[0] ?? '')?.history).toEqual([
      {
        checkedAt: '2026-12-14T09:00:00.000Z',
        verdict: 'bytes-match',
        grade: 'R0',
        gaps: ['record-not-readable']
      }
    ])
  })

  it('writes no history when the previous file cannot be read', async () => {
    const write = vi.fn(async (_serialized: string) => undefined)

    await expect(
      storeReproductionGrade({ report, previousSerialized: '{broken', write })
    ).resolves.toBe(true)
    expect(parseStoredReproductionGrade(write.mock.calls[0]?.[0] ?? '')?.history).toEqual([])
  })

  it('reports a failed write to its caller instead of throwing it back at the check', async () => {
    const failure = new Error('EACCES: read-only directory')
    const onError = vi.fn()

    await expect(
      storeReproductionGrade({
        report,
        write: async () => {
          throw failure
        },
        onError
      })
    ).resolves.toBe(false)
    expect(onError).toHaveBeenCalledWith(failure)
  })
})
