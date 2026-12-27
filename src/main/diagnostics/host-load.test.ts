import { describe, expect, it } from 'vitest'

import { hostLoadFields } from './host-load'

describe('hostLoadFields', () => {
  it('always reports free memory and, where the platform has one, a finite 1-minute load average', () => {
    const fields = hostLoadFields()
    expect(Number.isFinite(fields.freeMemMb)).toBe(true)
    expect(fields.freeMemMb).toBeGreaterThan(0)
    if ('loadAvg1m' in fields) {
      expect(Number.isFinite(fields.loadAvg1m)).toBe(true)
      expect(fields.loadAvg1m).toBeGreaterThanOrEqual(0)
    }
  })
})
