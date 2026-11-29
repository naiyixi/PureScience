import { describe, expect, it } from 'vitest'
import { PlanReviewBoard, type PlanStep } from './plan-review'

const step = (tool: string, argument: string): PlanStep => ({ tool, arguments: { path: argument } })

const board = (): PlanReviewBoard => new PlanReviewBoard({ now: () => 1_700_000_000_000 })

describe('plan review board', () => {
  it('starts pending at version 1 and shows what it will run', () => {
    const review = board().propose([step('read', 'a.csv'), step('write', 'b.csv')])
    expect(review).toMatchObject({ version: 1, status: 'pending' })
    expect(review.steps.map((entry) => entry.tool)).toEqual(['read', 'write'])
  })

  it('refuses an empty plan instead of approving nothing', () => {
    expect(() => board().propose([])).toThrow(/at least one step/)
  })

  it('records what an amendment changed, by position', () => {
    const reviews = board()
    const proposed = reviews.propose([
      step('read', 'a.csv'),
      step('write', 'b.csv'),
      step('shell', 'ls')
    ])

    const amended = reviews.amend(
      proposed.id,
      [step('read', 'a.csv'), step('write', 'c.csv')],
      'user'
    )

    expect(amended.version).toBe(2)
    expect(amended.amendments).toHaveLength(1)
    expect(amended.amendments[0]).toMatchObject({
      actor: 'user',
      fromVersion: 1,
      toVersion: 2,
      added: [],
      removed: [2],
      changed: [1]
    })
    expect(amended.amendments[0].summary).toContain('changed 2')
    expect(amended.amendments[0].summary).toContain('removed 3')
  })

  it('records an addition when the plan grows', () => {
    const reviews = board()
    const proposed = reviews.propose([step('read', 'a.csv')])
    const amended = reviews.amend(
      proposed.id,
      [step('read', 'a.csv'), step('shell', 'ls')],
      'model'
    )

    expect(amended.amendments[0]).toMatchObject({ added: [1], removed: [], changed: [] })
  })

  it('refuses to amend a plan the user already approved', () => {
    const reviews = board()
    const proposed = reviews.propose([step('read', 'a.csv')])
    reviews.decide(proposed.id, 'approved')

    expect(() => reviews.amend(proposed.id, [step('shell', 'ls')], 'model')).toThrow(
      /already approved/
    )
  })

  it('records one decision and refuses a second', () => {
    const reviews = board()
    const proposed = reviews.propose([step('read', 'a.csv')])
    reviews.decide(proposed.id, 'denied', 'wrong folder')

    expect(() => reviews.decide(proposed.id, 'approved')).toThrow(/already denied/)
    expect(reviews.get(proposed.id)).toMatchObject({ status: 'denied', reason: 'wrong folder' })
  })

  it('produces an audit trail that shows every version', () => {
    const reviews = board()
    const proposed = reviews.propose([step('read', 'a.csv')])
    reviews.amend(proposed.id, [step('read', 'a.csv'), step('write', 'b.csv')], 'user')
    reviews.amend(proposed.id, [step('write', 'b.csv')], 'user')
    reviews.decide(proposed.id, 'approved', 'go')

    const trail = reviews.trail(proposed.id)

    expect(trail[0]).toContain('proposed v1 with 1 step(s)')
    expect(trail[1]).toContain('v1->v2 by user')
    expect(trail[2]).toContain('v2->v3 by user')
    expect(trail[3]).toContain('approved: go')
  })

  it('does not let a later amendment rewrite a snapshot already handed out', () => {
    const reviews = board()
    const proposed = reviews.propose([step('read', 'a.csv')])
    reviews.amend(proposed.id, [step('read', 'z.csv')], 'user')

    expect(proposed.steps[0].arguments).toEqual({ path: 'a.csv' })
  })
})
