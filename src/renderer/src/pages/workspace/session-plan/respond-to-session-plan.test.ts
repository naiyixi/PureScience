// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActivePlanProjection } from '../../../../../shared/session-plan/contract'
import { useSessionStore } from '@/stores/session-store'

import { respondToSessionPlan } from './respond-to-session-plan'

const { flushSessionPersistence } = vi.hoisted(() => ({ flushSessionPersistence: vi.fn() }))

vi.mock('@/lib/session-persistence/session-persistence', () => ({
  flushSessionPersistence: () => flushSessionPersistence()
}))

const projection = {
  artifactVersionId: 'version-1',
  revision: 3
} as ActivePlanProjection

const approvedProjection = {
  ...projection,
  revision: 4,
  approval: 'approved',
  lifecycle: 'approved'
} as ActivePlanProjection

const respondPlan = vi.fn()
const getPlanProjection = vi.fn()

const feedbackMessage = {
  id: 'message-1',
  role: 'user',
  content: 'Split the analysis by cohort.',
  status: 'complete',
  createdAt: 10,
  updatedAt: 10
}

beforeEach(() => {
  respondPlan.mockReset().mockResolvedValue({ changed: true, projection: approvedProjection })
  getPlanProjection.mockReset().mockResolvedValue(approvedProjection)
  flushSessionPersistence.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { acp: { respondPlan, getPlanProjection } }
  })
  useSessionStore.setState({
    sessions: [
      {
        id: 'session-1',
        projectId: 'project-1',
        status: 'waiting-plan-approval',
        messages: [],
        createdAt: 1,
        updatedAt: 1,
        activePlanProjection: projection
      } as never
    ]
  })
})

describe('respondToSessionPlan', () => {
  it('shares the version-bound response and projection refresh across renderer surfaces', async () => {
    await respondToSessionPlan(
      { projectId: 'project-1', sessionId: 'session-1', projection },
      'approved'
    )

    expect(respondPlan).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: 'version-1',
      expectedRevision: 3,
      decision: 'approved'
    })
    expect(getPlanProjection).toHaveBeenCalledWith('project-1', 'session-1')
    expect(useSessionStore.getState().sessions[0].activePlanProjection).toBe(approvedProjection)
  })

  it('resolves even when the projection refresh fails, because the response already succeeded', async () => {
    // `getPlanProjection` throws for a session main has no runtime context for. That must not escape as a
    // rejection: the callers in the workspace await this, and an unhandled rejection there is what the
    // renderer failure report recorded (fingerprint with surface 'workspace').
    getPlanProjection.mockRejectedValue(
      new Error('Cannot read runtime context for a missing Session.')
    )

    await expect(
      respondToSessionPlan(
        { projectId: 'project-1', sessionId: 'session-1', projection },
        'approved'
      )
    ).resolves.toBeUndefined()

    // The response itself was still applied; only the best-effort hydration was skipped.
    expect(respondPlan).toHaveBeenCalledOnce()
    expect(getPlanProjection).toHaveBeenCalledOnce()
  })

  it('still surfaces the response error when the refresh also fails', async () => {
    const failure = new Error('Plan response failed')
    respondPlan.mockRejectedValue(failure)
    getPlanProjection.mockRejectedValue(
      new Error('Cannot read runtime context for a missing Session.')
    )

    await expect(
      respondToSessionPlan(
        { projectId: 'project-1', sessionId: 'session-1', projection },
        'approved'
      )
    ).rejects.toBe(failure)
  })

  it('flushes the held Session snapshot before the response reaches main', async () => {
    // Main checks the response against the durable active Message Branch, and the renderer writes a
    // Session snapshot behind a coalescing window. A response sent while the newest snapshot is still
    // held was refused with `interaction-mismatch` although the card was already on screen (measured
    // on a fast probe): the flush has to come first, and its refusal must not swallow the response.
    const order: string[] = []
    flushSessionPersistence.mockImplementation(async () => {
      order.push('flush')
    })
    respondPlan.mockImplementation(async () => {
      order.push('respond')
      return { changed: true, projection: approvedProjection }
    })

    await respondToSessionPlan(
      { projectId: 'project-1', sessionId: 'session-1', projection },
      'approved'
    )

    expect(order).toEqual(['flush', 'respond'])
  })

  it('still sends the response when the flush fails, leaving the durability verdict to main', async () => {
    flushSessionPersistence.mockRejectedValue(new Error('write refused'))

    await respondToSessionPlan(
      { projectId: 'project-1', sessionId: 'session-1', projection },
      'rejected'
    )

    expect(respondPlan).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: 'version-1',
      expectedRevision: 3,
      decision: 'rejected'
    })
  })

  it('projects returned feedback immediately as a standard user Message', async () => {
    respondPlan.mockResolvedValue({
      kind: 'feedback',
      routeToInteractionId: 'interaction-1',
      artifactVersionId: 'version-1',
      text: feedbackMessage.content,
      message: feedbackMessage
    })
    getPlanProjection.mockResolvedValue(projection)

    await respondToSessionPlan(
      { projectId: 'project-1', sessionId: 'session-1', projection },
      { feedback: feedbackMessage.content }
    )

    expect(respondPlan).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      feedback: feedbackMessage.content
    })
    expect(useSessionStore.getState().sessions[0].messages).toEqual([
      expect.objectContaining({
        id: 'message-1',
        role: 'user',
        content: feedbackMessage.content
      })
    ])
  })

  it('projects feedback optimistically when the adapter omits its Message payload', async () => {
    respondPlan.mockResolvedValue(undefined)
    getPlanProjection.mockResolvedValue(projection)

    await respondToSessionPlan(
      { projectId: 'project-1', sessionId: 'session-1', projection },
      { feedback: feedbackMessage.content }
    )

    expect(useSessionStore.getState().sessions[0].messages).toEqual([
      expect.objectContaining({ role: 'user', content: feedbackMessage.content })
    ])
  })
})
