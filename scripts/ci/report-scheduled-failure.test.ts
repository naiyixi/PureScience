import { describe, expect, it } from 'vitest'

import {
  classifyScheduledLanes,
  decideScheduledFailureAction,
  parseLaneArguments,
  shouldRedispatch
} from './report-scheduled-failure.mjs'

describe('scheduled regression tracking issue', () => {
  it('opens exactly one issue when the lane fails and none is open', () => {
    const decision = decideScheduledFailureAction({
      lanes: { vitest: 'failure', e2e: 'success' },
      openIssues: [],
      runUrl: 'https://example.test/runs/1'
    })

    expect(decision.action).toBe('create')
    expect(decision.title).toBe('Scheduled regression lane is failing')
    expect(decision.body).toContain('- `vitest`: **failure**')
    expect(decision.body).not.toContain('`e2e`')
    expect(decision.body).toContain('https://example.test/runs/1')
    // The body must carry the exact reproduction commands, otherwise the issue degrades into a badge.
    expect(decision.body).toContain('--fail-on-flaky-tests')
    expect(decision.body).toContain('check-flaky-tests.mjs')
  })

  it('comments on the open issue instead of opening duplicates', () => {
    const decision = decideScheduledFailureAction({
      lanes: { vitest: 'failure' },
      openIssues: [{ number: 41 }, { number: 42 }]
    })

    expect(decision.action).toBe('comment')
    expect(decision.issueNumber).toBe(41)
  })

  it('treats cancelled and skipped jobs as unhealthy', () => {
    // A lane that never ran proves nothing: silence must not be reported as success.
    for (const outcome of ['cancelled', 'skipped', 'timed_out']) {
      const decision = decideScheduledFailureAction({ lanes: { vitest: outcome }, openIssues: [] })
      expect(decision.action, outcome).toBe('create')
      expect(decision.body).toContain(`**${outcome}**`)
    }
  })

  it('separates "no reading" from "the suite failed" in the body', () => {
    // Issue #77: a job that never received a runner is reported as `abandoned` with `steps=0`. Filing
    // that as a stability finding states something the run cannot support — the two have to be named
    // apart in the same issue.
    const decision = decideScheduledFailureAction({
      lanes: { vitest: 'failure', e2e: 'abandoned', perf_leak: 'abandoned' },
      openIssues: [],
      runUrl: 'https://example.test/runs/3'
    })

    expect(decision.action).toBe('create')
    expect(decision.body).toContain('- `vitest`: **failure**')
    expect(decision.body).toContain('- `e2e`: **abandoned**')
    expect(decision.body).toContain('Read the outcomes separately')
    expect(decision.body).toContain('`e2e`, `perf_leak` produced no reading at all')
    expect(decision.body).toContain('infrastructure outcome,')
    expect(decision.body).toContain('not a stability finding')
    // The reproduction block belongs to the lane that actually failed, and only to it.
    expect(decision.body).toContain('check-flaky-tests.mjs')
  })

  it('does not print the reproduction block when nothing actually failed', () => {
    const decision = decideScheduledFailureAction({
      lanes: { e2e: 'abandoned' },
      openIssues: [],
      runUrl: 'https://example.test/runs/4'
    })

    expect(decision.action).toBe('create')
    expect(decision.body).not.toContain('check-flaky-tests.mjs')
    expect(decision.body).toContain('produced no reading at all')
  })

  it('closes the tracking issue once every lane is green', () => {
    const decision = decideScheduledFailureAction({
      lanes: { vitest: 'success', e2e: 'success' },
      openIssues: [{ number: 41 }],
      runUrl: 'https://example.test/runs/2'
    })

    expect(decision.action).toBe('close')
    expect(decision.issueNumber).toBe(41)
    expect(decision.body).toContain('Back to green')
  })

  it('does nothing when the lane is green and no issue is open', () => {
    expect(
      decideScheduledFailureAction({ lanes: { vitest: 'success' }, openIssues: [] }).action
    ).toBe('none')
  })

  it('parses lane outcomes from the workflow arguments', () => {
    expect(
      parseLaneArguments(['--lane', 'vitest=failure', '--run-url', 'x', '--lane', 'e2e=success'])
    ).toEqual({
      vitest: 'failure',
      e2e: 'success'
    })
    expect(parseLaneArguments(['--lane', 'broken'])).toEqual({})
    expect(parseLaneArguments([])).toEqual({})
  })
})

describe('scheduled regression lane classification and retry', () => {
  it('splits outcomes that are readings from outcomes that are not', () => {
    expect(
      classifyScheduledLanes({
        vitest: 'success',
        e2e: 'failure',
        perf_leak: 'timed_out',
        transcript: 'abandoned'
      })
    ).toEqual({
      failed: [
        ['e2e', 'failure'],
        ['perf_leak', 'timed_out']
      ],
      unmeasured: [['transcript', 'abandoned']]
    })
  })

  it('asks for one more run when the schedule produced no reading at all', () => {
    expect(
      shouldRedispatch({
        lanes: { e2e: 'abandoned', perf_leak: 'abandoned', vitest: 'success' },
        eventName: 'schedule'
      })
    ).toBe(true)
  })

  it('never re-dispatches from a run it dispatched itself', () => {
    // The retry is bounded by the event, not by a counter: a workflow_dispatch run cannot dispatch.
    expect(shouldRedispatch({ lanes: { e2e: 'abandoned' }, eventName: 'workflow_dispatch' })).toBe(
      false
    )
  })

  it('never re-dispatches over a real failure', () => {
    // A failing suite needs a person; spending another 90-minute runner slot would hide it.
    expect(
      shouldRedispatch({ lanes: { e2e: 'failure', perf_leak: 'abandoned' }, eventName: 'schedule' })
    ).toBe(false)
  })

  it('does not re-dispatch a green run', () => {
    expect(shouldRedispatch({ lanes: { e2e: 'success' }, eventName: 'schedule' })).toBe(false)
  })
})
