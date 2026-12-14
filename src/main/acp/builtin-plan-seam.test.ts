import { describe, expect, it, vi } from 'vitest'
import { AgentRuntimeError } from '../agent-runtime/errors'
import { PlanCommandError, type ActivePlanProjection } from '../../shared/session-plan/contract'
import { createBuiltinPlanSeam, describePlanAnswer } from './builtin-plan-seam'

// The seam's whole job is honesty in one direction: the model reads a sentence, not a projection, so every
// shape the Plan service can answer with has to become a sentence that says exactly what happened — and a
// shape nobody anticipated has to say it was not understood rather than be dressed up as a verdict.

const projection = (overrides: Partial<ActivePlanProjection> = {}): ActivePlanProjection =>
  ({
    artifactId: 'artifact-1',
    artifactVersionId: 'version-1',
    artifactChecksum: 'sha-1',
    revision: 2,
    approval: 'approved',
    lifecycle: 'active',
    requiresExplicitContinuation: false,
    document: {
      schema_version: 1,
      task_summary: 'Compare the two groups',
      phases: [],
      desired_outputs: [],
      feasibility: { confidence: 'high', rationale: 'small file' }
    },
    stepStatuses: {},
    stepStates: {},
    counts: { phases: 1, delegations: 1, steps: 3, completed: 1, inProgress: 0 },
    ...overrides
  }) as unknown as ActivePlanProjection

describe('plan tool sentences', () => {
  it('tells the model the plan was approved, what state it is in, and what may run next', () => {
    const outcome = describePlanAnswer(
      { projection: projection(), changed: true },
      { action: 'review' }
    )

    expect(outcome.approval).toBe('approved')
    expect(outcome.text).toContain('revision 2')
    expect(outcome.text).toContain('1 of 3 steps are complete')
    expect(outcome.text).toContain('update_step_status')
  })

  it('refuses to let a rejected plan be executed by the model', () => {
    const outcome = describePlanAnswer(
      { projection: projection({ approval: 'rejected' }), changed: true },
      { action: 'review' }
    )

    expect(outcome.approval).toBe('rejected')
    expect(outcome.text).toContain('Do not execute it')
  })

  it('says nobody has answered yet instead of implying a decision', () => {
    const outcome = describePlanAnswer(
      { projection: projection({ approval: 'pending' }), changed: false },
      { action: 'review' }
    )

    expect(outcome.approval).toBe('pending')
    expect(outcome.text).toContain('no verdict has been given')
  })

  it('reads a typed reply as feedback, not as an approval', () => {
    const outcome = describePlanAnswer(
      {
        kind: 'feedback',
        routeToInteractionId: 'interaction-1',
        artifactVersionId: 'version-1',
        text: 'Use a t-test',
        message: {
          id: 'message-1',
          role: 'user',
          content: '  Use a t-test, not a Mann-Whitney.  ',
          status: 'complete',
          eventIds: []
        }
      },
      { action: 'review' }
    )

    expect(outcome.approval).toBe('pending')
    expect(outcome.text).toContain('Use a t-test, not a Mann-Whitney.')
    expect(outcome.text).toContain('feedback, not a decision')
  })

  it('reports an unreadable answer as unreadable rather than as a change', () => {
    const outcome = describePlanAnswer({ unexpected: true }, { action: 'review' })

    expect(outcome.approval).toBe('pending')
    expect(outcome.text).toContain('cannot read')
    expect(outcome.text).toContain('nothing here says whether the plan changed')
  })

  it('does not claim a record when the service says nothing changed', () => {
    // The service returns `changed: false` for a repeat of a terminal status (completed / blocked /
    // skipped) and leaves the revision alone. Saying "Recorded" there would be a false report.
    const outcome = describePlanAnswer(
      {
        projection: projection({
          counts: { phases: 1, delegations: 1, steps: 3, completed: 3, inProgress: 0 }
        }),
        changed: false
      },
      { action: 'step', title: 'Draft the result', status: 'completed' }
    )

    expect(outcome.text).toContain('Nothing changed: step "Draft the result" is already completed')
    expect(outcome.text).toContain('3 of 3 steps are complete')
    expect(outcome.text).not.toContain('Recorded')
  })

  it('says so when the answer omits whether the step actually changed', () => {
    const outcome = describePlanAnswer(
      { projection: projection() },
      { action: 'step', title: 'Load the CSV', status: 'in_progress' }
    )

    expect(outcome.text).toContain('Recorded "in_progress" for step "Load the CSV"')
    expect(outcome.text).toContain('did not say whether that was a change')
  })

  it('names the step and the counts when a step status is recorded', () => {
    const outcome = describePlanAnswer(
      {
        projection: projection({
          counts: { phases: 1, delegations: 1, steps: 3, completed: 2, inProgress: 0 }
        }),
        changed: true
      },
      { action: 'step', title: 'Load the CSV', status: 'completed' }
    )

    expect(outcome.text).toContain('Recorded "completed" for step "Load the CSV"')
    expect(outcome.text).toContain('2 of 3 steps are complete')
  })
})

describe('plan seam', () => {
  const CONTENT = {
    task_summary: 'Compare the two groups',
    phases: [
      {
        name: 'Analysis',
        delegations: [
          { name: 'statistics', steps: [{ title: 'Load the CSV', description: 'read it' }] }
        ]
      }
    ],
    desired_outputs: ['one figure'],
    feasibility: { confidence: 'high', rationale: 'small file' }
  }

  it('validates plan content with the same function the ACP server uses, before calling the service', async () => {
    const call = vi.fn(async () => ({ projection: projection(), changed: true }))
    const seam = createBuiltinPlanSeam(call)

    await expect(seam.propose({ task_summary: 'No phases here' })).rejects.toThrow(
      /at least one phase/i
    )
    expect(call).not.toHaveBeenCalled()
  })

  it('sends the validated document as the generate input and returns the verdict', async () => {
    const call = vi.fn(async () => ({ projection: projection(), changed: true }))
    const seam = createBuiltinPlanSeam(call)

    const outcome = await seam.propose(CONTENT)

    expect(call).toHaveBeenCalledWith({
      operation: 'generate',
      input: expect.objectContaining({ task_summary: 'Compare the two groups', schema_version: 1 })
    })
    expect(outcome.approval).toBe('approved')
  })

  it('maps a service refusal to a tool failure that names the code', async () => {
    const call = vi.fn(async () => {
      throw new PlanCommandError('plan-not-approved', 'The Plan is still pending.')
    })
    const seam = createBuiltinPlanSeam(call)

    const error = await seam.decide('approved').catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AgentRuntimeError)
    expect((error as AgentRuntimeError).kind).toBe('tool')
    expect((error as AgentRuntimeError).message).toContain('still pending')
    expect((error as AgentRuntimeError).detail).toContain('plan-not-approved')
  })

  it('passes a step update through untouched and answers with the recorded status', async () => {
    const call = vi.fn(async () => ({ projection: projection(), changed: true }))
    const seam = createBuiltinPlanSeam(call)

    const outcome = await seam.updateStep({
      title: 'Load the CSV',
      status: 'in_progress',
      notes: 'rows read'
    })

    expect(call).toHaveBeenCalledWith({
      operation: 'updateStepStatus',
      input: { title: 'Load the CSV', status: 'in_progress', notes: 'rows read' }
    })
    expect(outcome.text).toContain('Recorded "in_progress" for step "Load the CSV"')
  })
})
