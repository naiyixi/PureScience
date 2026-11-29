import { AgentRuntimeError } from './errors'

// A plan the user sees before anything runs, and a record of every change made to it.
//
// The failure this prevents is the one that makes review theatre: a card that says "4 steps" while the
// run executes 6, or a plan silently rewritten between the moment it was shown and the moment it ran.
// Version numbers and per-amendment diffs make that checkable rather than trusted.

export type PlanActor = 'user' | 'model' | 'system'

export type PlanStep = {
  tool: string
  arguments: Record<string, unknown>
  // Free text the user sees; optional because a tool call is already legible on its own.
  note?: string
}

export type PlanAmendment = {
  at: number
  actor: PlanActor
  fromVersion: number
  toVersion: number
  added: number[]
  removed: number[]
  changed: number[]
  summary: string
}

export type PlanStatus = 'pending' | 'approved' | 'denied'

export type PlanReview = {
  id: string
  version: number
  status: PlanStatus
  steps: PlanStep[]
  amendments: PlanAmendment[]
  proposedAt: number
  decidedAt?: number
  reason?: string
}

export type PlanReviewBoardOptions = {
  now?: () => number
  idFactory?: () => string
}

const stepKey = (step: PlanStep | undefined): string =>
  step === undefined ? '' : `${step.tool}:${JSON.stringify(step.arguments)}`

const summarize = (diff: { added: number[]; removed: number[]; changed: number[] }): string => {
  const parts: string[] = []
  if (diff.added.length > 0) parts.push(`added ${diff.added.map((index) => index + 1).join(',')}`)
  if (diff.removed.length > 0)
    parts.push(`removed ${diff.removed.map((index) => index + 1).join(',')}`)
  if (diff.changed.length > 0)
    parts.push(`changed ${diff.changed.map((index) => index + 1).join(',')}`)
  return parts.length === 0 ? 'no change' : `step(s) ${parts.join('; ')}`
}

export class PlanReviewBoard {
  private readonly reviews = new Map<string, PlanReview>()
  private readonly now: () => number
  private readonly idFactory: () => string
  private sequence = 0

  constructor(options: PlanReviewBoardOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.idFactory = options.idFactory ?? (() => `plan-${(this.sequence += 1)}`)
  }

  propose(steps: PlanStep[]): PlanReview {
    if (steps.length === 0) {
      throw new AgentRuntimeError('protocol', 'a plan needs at least one step', {
        detail: 'an empty plan cannot be reviewed, and approving it would authorize nothing'
      })
    }
    const review: PlanReview = {
      id: this.idFactory(),
      version: 1,
      status: 'pending',
      steps: [...steps],
      amendments: [],
      proposedAt: this.now()
    }
    this.reviews.set(review.id, review)
    return this.clone(review)
  }

  // Amending is allowed while pending, and every amendment records what actually changed. Amending an
  // approved plan is refused: the user approved version N, and running version N+1 under that approval is
  // exactly the substitution this board exists to prevent.
  amend(id: string, steps: PlanStep[], actor: PlanActor): PlanReview {
    const review = this.require(id)
    if (review.status !== 'pending') {
      throw new AgentRuntimeError('permission', `plan ${id} is already ${review.status}`, {
        detail:
          'amending a decided plan would run steps nobody approved; propose a new plan instead'
      })
    }
    if (steps.length === 0) {
      throw new AgentRuntimeError('protocol', 'an amended plan needs at least one step')
    }

    const previous = review.steps
    const added: number[] = []
    const removed: number[] = []
    const changed: number[] = []
    const shared = Math.min(previous.length, steps.length)
    for (let index = 0; index < shared; index += 1) {
      if (stepKey(previous[index]) !== stepKey(steps[index])) changed.push(index)
    }
    for (let index = shared; index < steps.length; index += 1) added.push(index)
    for (let index = shared; index < previous.length; index += 1) removed.push(index)

    const fromVersion = review.version
    review.version = fromVersion + 1
    review.steps = [...steps]
    review.amendments.push({
      at: this.now(),
      actor,
      fromVersion,
      toVersion: review.version,
      added,
      removed,
      changed,
      summary: summarize({ added, removed, changed })
    })
    return this.clone(review)
  }

  decide(id: string, decision: 'approved' | 'denied', reason?: string): PlanReview {
    const review = this.require(id)
    if (review.status !== 'pending') {
      throw new AgentRuntimeError('protocol', `plan ${id} was already ${review.status}`, {
        detail: 'a decision is recorded once; re-deciding would rewrite the record'
      })
    }
    review.status = decision
    review.decidedAt = this.now()
    if (reason !== undefined) review.reason = reason
    return this.clone(review)
  }

  get(id: string): PlanReview | undefined {
    const review = this.reviews.get(id)
    return review === undefined ? undefined : this.clone(review)
  }

  // Human-readable trail for an audit export: one line per amendment, oldest first.
  trail(id: string): string[] {
    const review = this.require(id)
    const lines = [
      `${new Date(review.proposedAt).toISOString()} proposed v1 with ${review.steps.length} step(s)`
    ]
    for (const amendment of review.amendments) {
      lines.push(
        `${new Date(amendment.at).toISOString()} v${amendment.fromVersion}->v${amendment.toVersion} by ${amendment.actor}: ${amendment.summary}`
      )
    }
    if (review.decidedAt !== undefined) {
      lines.push(
        `${new Date(review.decidedAt).toISOString()} ${review.status}${review.reason ? `: ${review.reason}` : ''}`
      )
    }
    return lines
  }

  private require(id: string): PlanReview {
    const review = this.reviews.get(id)
    if (!review) {
      throw new AgentRuntimeError('internal', `plan ${id} does not exist`, {
        detail: 'plan boards are per run; an id from another run is not addressable'
      })
    }
    return review
  }

  private clone(review: PlanReview): PlanReview {
    return {
      ...review,
      steps: review.steps.map((step) => ({ ...step, arguments: { ...step.arguments } })),
      amendments: review.amendments.map((amendment) => ({ ...amendment }))
    }
  }
}
