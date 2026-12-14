import {
  createPlanDocumentV1,
  PlanCommandError,
  type ActivePlanProjection
} from '../../shared/session-plan/contract'
import { AgentRuntimeError } from '../agent-runtime/errors'
import type { PlanStepStatus, PlanToolOutcome, PlanToolSeam } from '../agent-runtime/tools'

// The built-in runtime's Session Plan seam.
//
// The built-in turn runs inside the same ACP runtime as a provider turn, so it uses the same Plan service,
// the same durable record, and the same Plan card. What this file adds is only the last inch: the service
// speaks projections and commands, a tool result is one sentence, and a model can only act on the sentence.
//
// Two refusals worth naming:
//  * Plan content is validated by `createPlanDocumentV1` — the very function the ACP MCP server calls — so
//    there is no second opinion about what a plan is;
//  * a result this module cannot read is reported as unreadable rather than dressed up as a decision. The
//    honest sentence is what keeps the model from claiming an approval nobody granted.

export type PlanCommandCall = (input: {
  operation: 'generate' | 'approve' | 'reject' | 'updateStepStatus'
  input?: unknown
}) => Promise<unknown>

type PlanAnswerContext =
  | Readonly<{ action: 'review' }>
  | Readonly<{ action: 'step'; title: string; status: PlanStepStatus }>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const approvalOf = (value: unknown): PlanToolOutcome['approval'] =>
  value === 'approved' || value === 'rejected' ? value : 'pending'

const compact = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}… (${text.length - limit} more characters)`

const planCountsSentence = (projection: ActivePlanProjection): string => {
  const counts = projection.counts
  const steps = counts?.steps
  if (typeof steps !== 'number') return ''
  const completed = typeof counts?.completed === 'number' ? counts.completed : undefined
  return completed === undefined
    ? ` The plan has ${steps} step${steps === 1 ? '' : 's'}.`
    : ` ${completed} of ${steps} steps are complete.`
}

// One sentence per shape the service actually returns. The shapes come from `PlanResponseResult`:
// a decision answers with `{projection, changed}`, feedback answers with the routed user message.
//
// `changed` is not decoration: the service answers `changed: false` when the step is already in the
// requested terminal status (completed / blocked / skipped), and it does not bump the revision for that.
// A sentence that says "Recorded" there would tell the model it moved the plan when nothing moved — and
// the next thing a model does after a false record is carry on as if the state had changed.
export const describePlanAnswer = (
  result: unknown,
  context: PlanAnswerContext
): PlanToolOutcome => {
  const projection = isRecord(result) && isRecord(result.projection) ? result.projection : undefined
  if (projection) {
    const approval = approvalOf(projection.approval)
    const typed = projection as unknown as ActivePlanProjection
    const changed =
      isRecord(result) && typeof result.changed === 'boolean' ? result.changed : undefined
    if (context.action === 'step') {
      const counts = planCountsSentence(typed)
      if (changed === false) {
        return {
          approval,
          text: `Nothing changed: step "${context.title}" is already ${context.status}.` + counts
        }
      }
      return {
        approval,
        text:
          `Recorded "${context.status}" for step "${context.title}".` +
          (changed === true ? '' : ' The service did not say whether that was a change.') +
          counts
      }
    }
    if (approval === 'approved') {
      return {
        approval,
        text:
          `The user approved the plan (revision ${typed.revision}).` +
          planCountsSentence(typed) +
          ' Start with the first unfinished step and record progress with update_step_status;' +
          ' nothing outside the plan may run.'
      }
    }
    if (approval === 'rejected') {
      return {
        approval,
        text:
          'The user rejected the plan. Do not execute it or any of its steps; wait for the user to say what' +
          ' to change, then propose a revised plan with generate_plan.'
      }
    }
    return {
      approval,
      text:
        'The plan is recorded and still awaiting the user, so no verdict has been given: nothing may run' +
        ' yet. Keep the turn open for the Plan card, or answer the user without executing.'
    }
  }
  const message = isRecord(result) && isRecord(result.message) ? result.message : undefined
  const feedback = typeof message?.content === 'string' ? message.content.trim() : ''
  if (feedback) {
    return {
      approval: 'pending',
      text:
        `The user replied to the plan: "${compact(feedback, 400)}". That is feedback, not a decision:` +
        ' revise the plan and call generate_plan again, or, when the reply is an unambiguous verdict, call' +
        ' generate_plan with only decision "approved" or "rejected".'
    }
  }
  // Shape drift is a fact to report, not to paper over: the call may or may not have changed the plan.
  return {
    approval: 'pending',
    text:
      'The plan service answered with a shape this tool cannot read, so nothing here says whether the plan' +
      ` changed: ${compact(JSON.stringify(result) ?? String(result), 600)}`
  }
}

const asToolFailure = (error: unknown): unknown => {
  if (error instanceof PlanCommandError) {
    return new AgentRuntimeError('tool', error.message, {
      detail: `plan command refused: ${error.code}`
    })
  }
  return error
}

export const createBuiltinPlanSeam = (call: PlanCommandCall): PlanToolSeam => ({
  propose: async (content) => {
    let document: unknown
    try {
      document = createPlanDocumentV1(content)
    } catch (error) {
      throw asToolFailure(error)
    }
    try {
      const result = await call({ operation: 'generate', input: document })
      return describePlanAnswer(result, { action: 'review' })
    } catch (error) {
      throw asToolFailure(error)
    }
  },
  decide: async (decision) => {
    try {
      const result = await call({ operation: decision === 'approved' ? 'approve' : 'reject' })
      return describePlanAnswer(result, { action: 'review' })
    } catch (error) {
      throw asToolFailure(error)
    }
  },
  updateStep: async (input) => {
    try {
      const result = await call({ operation: 'updateStepStatus', input })
      return describePlanAnswer(result, {
        action: 'step',
        title: input.title,
        status: input.status
      })
    } catch (error) {
      throw asToolFailure(error)
    }
  }
})
