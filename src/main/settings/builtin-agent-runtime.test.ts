import { describe, expect, it } from 'vitest'
import { resolveRuntimeTarget } from './builtin-agent-runtime'

// The switch has to mean something at the point a session is created:
//  * off keeps every session on the ACP backend, for every backend;
//  * on routes only backends the built-in runtime can actually serve;
//  * the same session key always lands on the same runtime (a conversation must not change runtime
//    because it happened to be created 37th).

describe('resolveRuntimeTarget', () => {
  it('keeps every session on ACP while the switch is off', () => {
    const decision = resolveRuntimeTarget(
      { enabled: false, percent: 100 },
      { sessionKey: 'session-a', backendId: 'claude' }
    )

    expect(decision).toEqual({ target: 'acp', reason: 'flag-off' })
  })

  it('routes to the built-in runtime at 100% for an eligible backend', () => {
    const decision = resolveRuntimeTarget(
      { enabled: true, percent: 100 },
      { sessionKey: 'session-a', backendId: 'codex' }
    )

    expect(decision).toEqual({ target: 'builtin', reason: 'bucket-hit' })
  })

  it('refuses a backend the built-in runtime cannot serve, whatever the percent says', () => {
    const decision = resolveRuntimeTarget(
      { enabled: true, percent: 100 },
      { sessionKey: 'session-a', backendId: 'deepseek-harness' }
    )

    expect(decision).toEqual({ target: 'acp', reason: 'backend-not-eligible' })
  })

  it('is stable for one session and does not depend on arrival order', () => {
    const first = resolveRuntimeTarget(
      { enabled: true, percent: 50 },
      { sessionKey: 'session-a', backendId: 'claude' }
    )
    const again = resolveRuntimeTarget(
      { enabled: true, percent: 50 },
      { sessionKey: 'session-a', backendId: 'claude' }
    )

    expect(again).toEqual(first)
  })

  it('routs nobody at 0%', () => {
    const decision = resolveRuntimeTarget(
      { enabled: true, percent: 0 },
      { sessionKey: 'session-a', backendId: 'claude' }
    )

    expect(decision).toEqual({ target: 'acp', reason: 'bucket-miss' })
  })
})
