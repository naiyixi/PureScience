import type { ActivePlanProjection } from '../../../../../shared/session-plan/contract'
import { flushSessionPersistence } from '@/lib/session-persistence/session-persistence'
import { useSessionStore } from '@/stores/session-store'

type SessionPlanResponseTarget = Readonly<{
  projectId: string
  sessionId: string
  projection: Pick<ActivePlanProjection, 'artifactVersionId' | 'revision'>
}>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const projectReturnedFeedbackMessage = (sessionId: string, result: unknown): boolean => {
  if (!isRecord(result) || result.kind !== 'feedback' || !isRecord(result.message)) return false
  const message = result.message
  if (
    typeof message.id !== 'string' ||
    typeof message.content !== 'string' ||
    typeof message.createdAt !== 'number'
  ) {
    return false
  }
  useSessionStore.getState().appendRoutedUserMessage({
    sessionId,
    messageId: message.id,
    eventId: `session-user-message-${message.id}`,
    content: message.content,
    createdAt: message.createdAt,
    ...(typeof message.responseToMessageId === 'string'
      ? { responseToMessageId: message.responseToMessageId }
      : {})
  })
  return true
}

// Best-effort hydration after the plan response. The response itself is the authoritative outcome, so a
// failed refresh must not escape as a rejection: `getPlanProjection` throws for a session main has no
// runtime context for, and the callers in the workspace await this — which is how a plan response that
// actually succeeded surfaced as an unhandled rejection in the renderer failure report.
const refreshSessionPlanProjection = async ({
  projectId,
  sessionId
}: Pick<SessionPlanResponseTarget, 'projectId' | 'sessionId'>): Promise<void> => {
  try {
    const current = await window.api.acp.getPlanProjection(projectId, sessionId)
    if (current) useSessionStore.getState().setActivePlanProjection(sessionId, current)
  } catch {
    // The projection re-hydrates from the next state push; nothing to recover here.
  }
}

export const respondToSessionPlan = async (
  target: SessionPlanResponseTarget,
  response: 'approved' | 'rejected' | { decision: 'approved' | 'rejected' } | { feedback: string }
): Promise<void> => {
  const payload = typeof response === 'string' ? { decision: response } : response
  try {
    const request =
      'feedback' in payload
        ? { projectId: target.projectId, sessionId: target.sessionId, feedback: payload.feedback }
        : {
            projectId: target.projectId,
            sessionId: target.sessionId,
            artifactVersionId: target.projection.artifactVersionId,
            expectedRevision: target.projection.revision,
            decision: payload.decision
          }
    // Main checks a Plan response against the durable Message Branch: the prompt Message the Plan hangs
    // off has to be on the active Branch of the persisted Session (`interaction-mismatch` otherwise). A
    // Session snapshot is written behind a coalescing window (up to 350 ms, plus the queue), so a
    // response sent while the newest snapshot is still held was refused although the window already
    // showed the card — measured on a fast probe in `builtin-agent-plan.spec.ts` (approve on the
    // replacement Plan after a rejection). Flushing first makes the durable Session hold the prompt
    // Message before the response is checked. A failed flush is not fatal here: the response still
    // reaches main, and main's own durability check decides.
    try {
      await flushSessionPersistence()
    } catch {
      // Fall through: the response below is the command whose refusal belongs to main.
    }
    const result = await window.api.acp.respondPlan(request)
    const projectedReturnedMessage = projectReturnedFeedbackMessage(target.sessionId, result)
    if ('feedback' in payload && !projectedReturnedMessage) {
      const localMessageId = `local-user-message-${Date.now()}`
      useSessionStore.getState().appendRoutedUserMessage({
        sessionId: target.sessionId,
        messageId: localMessageId,
        eventId: localMessageId,
        content: payload.feedback,
        createdAt: Date.now()
      })
    }
    if ('feedback' in payload) return
  } catch (error) {
    // Re-hydrate before surfacing the response error; the refresh itself never throws.
    await refreshSessionPlanProjection(target)
    throw error
  }
  await refreshSessionPlanProjection(target)
}
