import { describe, expect, it } from 'vitest'
import { BUILTIN_ELIGIBLE_BACKENDS, RuntimeRollout, stableBucket, type BackendId } from './rollout'

const ALL_BACKENDS: BackendId[] = [
  'claude',
  'codex',
  'opencode',
  'codebuddy',
  'hermes',
  'deepseek-harness'
]

describe('runtime rollout', () => {
  it('leaves every backend alone while the flag is off', () => {
    const rollout = new RuntimeRollout({ enabled: false, percent: 100 })

    for (const backendId of ALL_BACKENDS) {
      expect(rollout.decide({ sessionKey: `session-${backendId}`, backendId })).toEqual({
        target: 'acp',
        reason: 'flag-off'
      })
    }
  })

  it('never sends a backend it cannot serve to the built-in runtime', () => {
    const rollout = new RuntimeRollout({ enabled: true, percent: 100 })

    expect(rollout.decide({ sessionKey: 's1', backendId: 'deepseek-harness' })).toEqual({
      target: 'acp',
      reason: 'backend-not-eligible'
    })
    // Hermes is eligible since PB-7 (a Hermes user must be able to reach the built-in runtime).
    expect(rollout.decide({ sessionKey: 's1', backendId: 'hermes' })).toEqual({
      target: 'builtin',
      reason: 'bucket-hit'
    })
  })

  it('buckets the same session the same way every time', () => {
    expect(stableBucket('session-1')).toBe(stableBucket('session-1'))
    // Golden value: if this changes, sessions switch runtime between releases for no product reason.
    expect(stableBucket('session-1')).toBe(97)
  })

  it('never selects the built-in runtime at zero percent', () => {
    const rollout = new RuntimeRollout({ enabled: true, percent: 0 })

    const targets = Array.from(
      { length: 200 },
      (_, index) => rollout.decide({ sessionKey: `session-${index}`, backendId: 'claude' }).target
    )

    expect(new Set(targets)).toEqual(new Set(['acp']))
  })

  it('always selects the built-in runtime at one hundred percent', () => {
    const rollout = new RuntimeRollout({ enabled: true, percent: 100 })

    const targets = Array.from(
      { length: 200 },
      (_, index) => rollout.decide({ sessionKey: `session-${index}`, backendId: 'codex' }).target
    )

    expect(new Set(targets)).toEqual(new Set(['builtin']))
  })

  it('spreads sessions across both runtimes at a partial percentage', () => {
    const rollout = new RuntimeRollout({ enabled: true, percent: 50 })

    const targets = Array.from(
      { length: 400 },
      (_, index) => rollout.decide({ sessionKey: `session-${index}`, backendId: 'claude' }).target
    )
    const builtin = targets.filter((target) => target === 'builtin').length

    expect(builtin).toBeGreaterThan(120)
    expect(builtin).toBeLessThan(280)
  })

  it('lets an allowlisted session in regardless of the bucket', () => {
    const rollout = new RuntimeRollout({ enabled: true, percent: 0, allowlist: ['beta-user'] })

    expect(rollout.decide({ sessionKey: 'beta-user', backendId: 'opencode' })).toEqual({
      target: 'builtin',
      reason: 'allowlisted'
    })
  })

  it('keeps an allowlist from overriding an ineligible backend', () => {
    const rollout = new RuntimeRollout({ enabled: true, percent: 100, allowlist: ['beta-user'] })

    expect(rollout.decide({ sessionKey: 'beta-user', backendId: 'deepseek-harness' }).target).toBe(
      'acp'
    )
  })

  it('explains the decision in words a user can act on', () => {
    const off = new RuntimeRollout({ enabled: false })
    expect(off.explain('s1', 'claude')).toContain('built-in runtime is off')

    const partial = new RuntimeRollout({ enabled: true, percent: 50 })
    expect(partial.explain('session-1', 'claude')).toMatch(/50% rollout \(bucket \d+\)/)
  })

  it('documents which backends are eligible today', () => {
    expect(BUILTIN_ELIGIBLE_BACKENDS).toEqual([
      'claude',
      'codex',
      'opencode',
      'codebuddy',
      'hermes'
    ])
  })
})
