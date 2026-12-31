import { describe, expect, it } from 'vitest'

import { classifyRoutineFailure, routineFailureDetail, routineFailureKey } from './routine-failure'

// S5-B: the settings card names the cause of a failed routine tick in the reader's language and keeps
// the verbatim sentence beside it. The classifier is the part that decides which label that is — these
// cases pin the four sentences the plan names (balance, timeout, missing directory, gone session) plus
// the two gates: an unknown sentence must not be guessed into a wrong category, and the detail must
// keep the original text (it is what a reader pastes into a search box).
describe('classifyRoutineFailure', () => {
  it('names each cause the plan calls out', () => {
    expect(classifyRoutineFailure('Error 402: Insufficient Balance')).toBe('balance')
    expect(classifyRoutineFailure('Request timed out after 20000ms')).toBe('timeout')
    expect(classifyRoutineFailure("ENOENT: no such file or directory, open '/gone'")).toBe(
      'directory'
    )
    expect(classifyRoutineFailure('Owning session no longer exists.')).toBe('session')
  })

  it('names rate limits and auth refusals before a bare status could be read as a timeout', () => {
    expect(classifyRoutineFailure('HTTP 429 Too Many Requests')).toBe('rateLimit')
    expect(classifyRoutineFailure('401 Unauthorized: invalid api key')).toBe('auth')
    expect(classifyRoutineFailure('read ECONNRESET')).toBe('network')
  })

  it('returns unknown rather than guessing when no cause pattern matches', () => {
    expect(classifyRoutineFailure('something odd happened')).toBe('unknown')
    expect(classifyRoutineFailure('')).toBe('unknown')
    expect(classifyRoutineFailure(undefined)).toBe('unknown')
  })

  it('maps every kind to an i18n key and keeps the detail verbatim but clipped', () => {
    expect(routineFailureKey('balance')).toBe('settings.routineFailBalance')
    expect(routineFailureKey('unknown')).toBe('settings.routineFailUnknown')
    expect(routineFailureDetail('  Error 402:\n  Insufficient Balance ')).toBe(
      'Error 402: Insufficient Balance'
    )
    expect(routineFailureDetail('x'.repeat(200))).toHaveLength(161)
    expect(routineFailureDetail('x'.repeat(200)).endsWith('…')).toBe(true)
    expect(routineFailureDetail(undefined)).toBe('')
  })
})
