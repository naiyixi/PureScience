import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BUILTIN_AGENT,
  clampBuiltinAgentPercent,
  describeBuiltinAgent,
  normalizeBuiltinAgent,
  readBuiltinAgentRequest
} from './builtin-agent'

// What the shared preference owes main, preload and the renderer:
//  * off by default — a fresh install must not silently reroute sessions;
//  * a percent that cannot leave 0–100, whatever was on disk;
//  * a request reader that rejects a malformed payload instead of coercing it into "off" or "all".

describe('builtin-agent preference', () => {
  it('is off by default', () => {
    expect(DEFAULT_BUILTIN_AGENT).toEqual({ enabled: false, percent: 100 })
    expect(normalizeBuiltinAgent(undefined)).toEqual(DEFAULT_BUILTIN_AGENT)
    expect(normalizeBuiltinAgent(null)).toEqual(DEFAULT_BUILTIN_AGENT)
    expect(normalizeBuiltinAgent('yes')).toEqual(DEFAULT_BUILTIN_AGENT)
  })

  it('clamps a percent that is out of range or not a number', () => {
    expect(clampBuiltinAgentPercent(-5)).toBe(0)
    expect(clampBuiltinAgentPercent(140)).toBe(100)
    expect(clampBuiltinAgentPercent(33.6)).toBe(34)
    expect(normalizeBuiltinAgent({ enabled: true, percent: 240 })).toEqual({
      enabled: true,
      percent: 100
    })
    expect(normalizeBuiltinAgent({ enabled: true, percent: Number.NaN })).toEqual({
      enabled: true,
      percent: 100
    })
  })

  it('reads a request but refuses a malformed one', () => {
    expect(readBuiltinAgentRequest({ enabled: true })).toEqual({ enabled: true })
    expect(readBuiltinAgentRequest({ enabled: false, percent: 30 })).toEqual({
      enabled: false,
      percent: 30
    })
    expect(() => readBuiltinAgentRequest({ percent: 10 })).toThrow(/enabled/)
    expect(() => readBuiltinAgentRequest({ enabled: true, percent: 'half' })).toThrow(/percent/)
    expect(() => readBuiltinAgentRequest(undefined)).toThrow(/object/)
  })

  it('describes the state without rounding it up to "on"', () => {
    expect(describeBuiltinAgent({ enabled: false, percent: 100 })).toContain('off')
    expect(describeBuiltinAgent({ enabled: true, percent: 0 })).toContain('0%')
    expect(describeBuiltinAgent({ enabled: true, percent: 100 })).toContain('every session')
    expect(describeBuiltinAgent({ enabled: true, percent: 25 })).toContain('25%')
  })
})
