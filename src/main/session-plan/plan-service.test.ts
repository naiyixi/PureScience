import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import type { SessionRuntimeContext } from '../../shared/session-persistence'
import type { ActivePlanProjection } from '../../shared/session-plan/contract'
import { PlanService, type PlanServiceDependencies } from './plan-service'
import { SessionPlanInteractionOwner } from './session-plan-interaction-owner'

const content = {
  task_summary: 'Analyze one dataset',
  phases: [
    {
      name: 'Analysis',
      delegations: [
        {
          name: 'Primary agent',
          steps: [{ title: 'Analyze the data', description: 'Produce the result.' }]
        }
      ]
    }
  ],
  desired_outputs: ['Analysis result'],
  feasibility: { confidence: 'high' as const, rationale: 'Inputs are available.' }
}

const executionContent = {
  ...content,
  phases: [
    {
      name: 'Parallel analysis',
      delegations: [
        {
          name: 'Cohort comparison',
          steps: [
            { title: 'Validate cohorts', description: 'Confirm cohort boundaries.' },
            { title: 'Compare cohorts', description: 'Calculate cohort differences.' }
          ]
        },
        {
          name: 'Evidence review',
          steps: [
            { title: 'Find evidence', description: 'Find supporting evidence.' },
            { title: 'Review evidence', description: 'Review supporting evidence.' }
          ]
        },
        {
          name: 'Quality review',
          steps: [{ title: 'Audit findings', description: 'Audit the analysis findings.' }]
        }
      ]
    },
    {
      name: 'Synthesis',
      delegations: [
        {
          name: 'Report',
          steps: [{ title: 'Draft report', description: 'Produce the final report.' }]
        }
      ]
    }
  ]
}

type PlanServiceHarness = Readonly<{
  service: PlanService
  interactions: SessionPlanInteractionOwner
  dependencies: PlanServiceDependencies
  context: () => SessionRuntimeContext
  status: () => string
  setContext: (next: SessionRuntimeContext) => void
}>

const setup = (): PlanServiceHarness => {
  let context: SessionRuntimeContext = { version: 1, revision: 0 }
  let persistedStatus = 'running'
  let bytes = ''
  const interactions = new SessionPlanInteractionOwner()
  const dependencies: PlanServiceDependencies = {
    interactions,
    writeArtifactForActiveTurn: vi.fn(async (_sessionId, input) => {
      bytes = input.content
      return {
        artifactId: 'artifact-1',
        versionId: 'version-1',
        checksum: createHash('sha256').update(bytes).digest('hex'),
        name: input.filename
      }
    }),
    readArtifactVersion: vi.fn(async () => ({
      content: bytes,
      checksum: createHash('sha256').update(bytes).digest('hex')
    })),
    readRuntimeContext: vi.fn(async () => context),
    patchRuntimeContext: vi.fn(async ({ expectedRevision, plan, sessionStatus, beforePersist }) => {
      if (expectedRevision !== context.revision) throw new Error('revision conflict')
      beforePersist?.()
      context = {
        version: 1,
        revision: context.revision + 1,
        ...(plan ? { plan } : {})
      }
      persistedStatus = sessionStatus
      return context
    }),
    isRevisionConflict: (error) => error instanceof Error && error.message === 'revision conflict',
    isMissingRuntimeContext: (error) =>
      error instanceof Error &&
      error.message === 'Cannot read runtime context for a missing Session.',
    persistUserMessage: vi.fn(async (message) => ({
      id: 'message-1',
      role: 'user' as const,
      content: message.content,
      status: 'complete' as const,
      eventIds: [],
      responseToMessageId: message.interactionId,
      createdAt: 42,
      updatedAt: 42
    })),
    now: () => 42,
    createId: () => 'a91f30c2'
  }
  return {
    service: new PlanService(dependencies),
    interactions,
    dependencies,
    context: () => context,
    status: () => persistedStatus,
    setContext: (next) => {
      context = next
    }
  }
}

type ExecutionPlanFixture = Readonly<{
  service: PlanService
  identity: Readonly<{
    projectId: string
    sessionId: string
    artifactVersionId: string
  }>
  generated: Awaited<ReturnType<PlanService['generate']>>
}>

const generateExecutionPlan = async (): Promise<ExecutionPlanFixture> => {
  const { service } = setup()
  const generated = await service.generate({
    projectId: 'project-1',
    sessionId: 'session-1',
    interactionId: 'interaction-1',
    content: executionContent
  })
  return {
    service,
    generated,
    identity: {
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId
    }
  }
}

const approveExecutionPlan = async (): Promise<
  ExecutionPlanFixture &
    Readonly<{ approved: { projection: ActivePlanProjection; changed: boolean } }>
> => {
  const fixture = await generateExecutionPlan()
  const approved = await fixture.service.respond({
    ...fixture.identity,
    expectedRevision: fixture.generated.projection.revision,
    decision: 'approved'
  })
  return { ...fixture, approved }
}

describe('PlanService', () => {
  it('durably verifies a generated Plan before atomically activating it for the Session', async () => {
    const { service, dependencies, context, status } = setup()

    const result = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })

    expect(dependencies.writeArtifactForActiveTurn).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        filename: 'plan-a91f30c2.json',
        mimeType: 'application/json',
        kind: 'plan'
      })
    )
    expect(dependencies.readArtifactVersion).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactId: 'artifact-1',
      artifactVersionId: 'version-1'
    })
    expect(context().plan).toMatchObject({
      artifactId: 'artifact-1',
      artifactVersionId: 'version-1',
      originatingPromptMessageId: 'interaction-1',
      approval: 'pending',
      stepStatuses: {}
    })
    expect(status()).toBe('waiting-plan-approval')
    expect(result.projection.lifecycle).toBe('awaiting_approval')
    expect(result.projection.originatingPromptMessageId).toBe('interaction-1')
    expect(result.pauseInteraction).toBe(true)
  })

  it('uses one irreversible idempotent transition for approval and completes the exact step', async () => {
    const { service, context } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const identity = {
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision
    }

    const approved = await service.respond({ ...identity, decision: 'approved' })
    expect(approved.changed).toBe(true)
    const duplicate = await service.respond({
      ...identity,
      expectedRevision: approved.projection.revision,
      decision: 'approved'
    })
    expect(duplicate.changed).toBe(false)

    const running = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress'
    })
    expect(running.projection.lifecycle).toBe('in_progress')
    const completed = await service.updateStepStatus({
      ...identity,
      expectedRevision: running.projection.revision,
      title: 'Analyze the data',
      status: 'completed'
    })
    expect(completed.projection.lifecycle).toBe('completed')
    expect(context().plan?.stepStatuses['Analyze the data']).toMatchObject({
      status: 'completed',
      updatedAt: 42
    })
    await expect(
      service.respond({
        ...identity,
        expectedRevision: completed.projection.revision,
        decision: 'rejected'
      })
    ).rejects.toMatchObject({ code: 'approval-already-decided' })
  })

  it('does not persist a Plan decision when its commit precondition is revoked', async () => {
    const { service, context, dependencies } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    vi.mocked(dependencies.patchRuntimeContext).mockClear()

    await expect(
      service.respond({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: generated.projection.revision,
        decision: 'approved',
        beforeDecisionCommit: () => false
      })
    ).rejects.toMatchObject({ code: 'interaction-mismatch' })

    expect(dependencies.patchRuntimeContext).toHaveBeenCalledOnce()
    expect(dependencies.patchRuntimeContext).toHaveBeenCalledWith(
      expect.objectContaining({ beforePersist: expect.any(Function) })
    )
    expect(context().plan?.approval).toBe('pending')
  })

  it.each(['approved', 'rejected'] as const)(
    'releases the live interaction after a %s decision',
    async (decision) => {
      const { service, interactions } = setup()
      const generated = await service.generate({
        projectId: 'project-1',
        sessionId: 'session-1',
        interactionId: 'interaction-1',
        content
      })

      await service.respond({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: generated.projection.revision,
        decision
      })

      expect(
        interactions.interactionIdFor('session-1', generated.projection.artifactVersionId)
      ).toBeUndefined()
    }
  )

  it('counts a deliberately skipped step as done in completed Plan progress', async () => {
    const { service } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const skipped = await service.updateStepStatus({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: (
        await service.respond({
          projectId: 'project-1',
          sessionId: 'session-1',
          artifactVersionId: generated.projection.artifactVersionId,
          expectedRevision: generated.projection.revision,
          decision: 'approved'
        })
      ).projection.revision,
      title: 'Analyze the data',
      status: 'skipped',
      notes: 'The input already contains the result.'
    })

    expect(skipped.projection).toMatchObject({
      lifecycle: 'completed',
      counts: { completed: 1, steps: 1 }
    })
  })

  it('treats special JavaScript property names as opaque Plan step titles', async () => {
    const { service, context } = setup()
    const specialContent = {
      ...content,
      phases: [
        {
          name: 'Special names',
          delegations: [
            {
              name: 'Primary agent',
              steps: ['toString', 'constructor', '__proto__'].map((title) => ({
                title,
                description: `Complete ${title}.`
              }))
            }
          ]
        }
      ]
    }
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content: specialContent
    })
    expect(generated.projection.stepStates).toEqual(
      Object.fromEntries(
        ['toString', 'constructor', '__proto__'].map((title) => [title, { status: 'not_started' }])
      )
    )
    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved'
    })
    let revision = approved.projection.revision
    for (const title of ['toString', 'constructor', '__proto__']) {
      const running = await service.updateStepStatus({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: revision,
        title,
        status: 'in_progress'
      })
      const completed = await service.updateStepStatus({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: running.projection.revision,
        title,
        status: 'completed'
      })
      revision = completed.projection.revision
    }

    const statuses = context().plan?.stepStatuses
    expect(statuses?.toString).toMatchObject({ status: 'completed' })
    expect(statuses?.constructor).toMatchObject({ status: 'completed' })
    expect(Object.hasOwn(statuses!, '__proto__')).toBe(true)
    expect(statuses?.__proto__).toMatchObject({ status: 'completed' })
  })

  it('accepts duplicate terminal delivery with the original revision without rewriting the record', async () => {
    const { service, context } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved'
    })
    const running = await service.updateStepStatus({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: approved.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress'
    })
    const terminalCommand = {
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: running.projection.revision,
      title: 'Analyze the data',
      status: 'completed' as const
    }
    const completed = await service.updateStepStatus(terminalCommand)
    const revisionAfterCompletion = context().revision

    await expect(service.updateStepStatus(terminalCommand)).resolves.toMatchObject({
      changed: false,
      projection: { revision: completed.projection.revision, lifecycle: 'completed' }
    })
    expect(context().revision).toBe(revisionAfterCompletion)
  })

  it('retries in-progress work and rejects every transition away from a terminal status', async () => {
    const { service } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const identity = {
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId
    }
    const approved = await service.respond({
      ...identity,
      expectedRevision: generated.projection.revision,
      decision: 'approved'
    })
    const running = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress',
      notes: 'First attempt.'
    })
    const retried = await service.updateStepStatus({
      ...identity,
      expectedRevision: running.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress',
      notes: 'Retry after interruption.'
    })
    expect(retried.projection.stepStatuses['Analyze the data']).toMatchObject({
      status: 'in_progress',
      notes: 'Retry after interruption.'
    })
    const completed = await service.updateStepStatus({
      ...identity,
      expectedRevision: retried.projection.revision,
      title: 'Analyze the data',
      status: 'completed'
    })

    for (const status of ['in_progress', 'blocked', 'skipped'] as const) {
      await expect(
        service.updateStepStatus({
          ...identity,
          expectedRevision: completed.projection.revision,
          title: 'Analyze the data',
          status
        })
      ).rejects.toMatchObject({ code: 'invalid-transition' })
    }
  })

  it('rejects irreversibly, releases the Session block, and treats duplicate delivery as idempotent', async () => {
    const { service, context, status } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const identity = {
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision
    }

    const rejected = await service.respond({ ...identity, decision: 'rejected' })
    expect(rejected).toMatchObject({ changed: true, projection: { lifecycle: 'rejected' } })
    expect(status()).toBe('idle')
    expect(context().plan?.approval).toBe('rejected')

    const duplicate = await service.respond({ ...identity, decision: 'rejected' })
    expect(duplicate.changed).toBe(false)
    await expect(
      service.respond({
        ...identity,
        expectedRevision: rejected.projection.revision,
        decision: 'approved'
      })
    ).rejects.toMatchObject({ code: 'approval-already-decided' })
  })

  it('returns a live rejected interaction to running until the agent turn actually ends', async () => {
    const { service, status } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })

    await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'rejected',
      interactionIsLive: true
    })

    expect(status()).toBe('running')
  })

  it('persists revision feedback as a standard user Message for the live blocked interaction', async () => {
    const { service, dependencies, interactions } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    expect(interactions.interactionIdFor('session-1', generated.projection.artifactVersionId)).toBe(
      'interaction-1'
    )

    const response = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      feedback: 'Split the analysis by cohort.'
    })

    expect(response).toMatchObject({
      kind: 'feedback',
      routeToInteractionId: 'interaction-1',
      text: 'Split the analysis by cohort.',
      message: { role: 'user', content: 'Split the analysis by cohort.' }
    })
    expect(dependencies.persistUserMessage).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      content: 'Split the analysis by cohort.',
      interactionId: 'interaction-1'
    })
    expect(
      interactions.interactionIdFor('session-1', generated.projection.artifactVersionId)
    ).toBeUndefined()
  })

  it('retains the live interaction when revision feedback persistence fails', async () => {
    const { service, dependencies, interactions } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    vi.mocked(dependencies.persistUserMessage).mockRejectedValueOnce(new Error('disk unavailable'))

    await expect(
      service.respond({
        projectId: 'project-1',
        sessionId: 'session-1',
        feedback: 'Split the analysis by cohort.'
      })
    ).rejects.toThrow('disk unavailable')
    expect(interactions.interactionIdFor('session-1', generated.projection.artifactVersionId)).toBe(
      'interaction-1'
    )
  })

  it('projects retained in-progress work as interrupted after the interaction ends', async () => {
    const { service } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved'
    })
    const running = await service.updateStepStatus({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: approved.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress'
    })

    expect(running.projection.lifecycle).toBe('in_progress')
    await expect(
      service.getProjection('project-1', 'session-1', { interactionIsLive: false })
    ).resolves.toMatchObject({ lifecycle: 'interrupted' })
  })

  it('does not change the active Plan when durable Artifact verification fails', async () => {
    const { service, dependencies, context } = setup()
    vi.mocked(dependencies.readArtifactVersion).mockResolvedValueOnce({
      content: '{"corrupt":true}',
      checksum: 'b'.repeat(64)
    })

    await expect(
      service.generate({
        projectId: 'project-1',
        sessionId: 'session-1',
        interactionId: 'interaction-1',
        content
      })
    ).rejects.toMatchObject({ code: 'artifact-unavailable' })
    expect(context().plan).toBeUndefined()
    expect(dependencies.patchRuntimeContext).not.toHaveBeenCalled()
  })

  it('returns invalid-plan without writing an Artifact or replacing the active Plan', async () => {
    const { service, dependencies, context } = setup()
    await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const activePlan = context().plan
    vi.mocked(dependencies.writeArtifactForActiveTurn).mockClear()
    vi.mocked(dependencies.patchRuntimeContext).mockClear()

    await expect(
      service.generate({
        projectId: 'project-1',
        sessionId: 'session-1',
        interactionId: 'interaction-2',
        content: {
          ...content,
          phases: [
            {
              name: 'Analysis',
              delegations: [
                {
                  name: 'Primary agent',
                  steps: [
                    { title: 'Analyze the data', description: 'First.' },
                    { title: ' Analyze the data ', description: 'Duplicate.' }
                  ]
                }
              ]
            }
          ]
        }
      })
    ).rejects.toMatchObject({ code: 'invalid-plan' })
    expect(dependencies.writeArtifactForActiveTurn).not.toHaveBeenCalled()
    expect(dependencies.patchRuntimeContext).not.toHaveBeenCalled()
    expect(context().plan).toBe(activePlan)
  })

  it('distinguishes a CAS conflict from an unrelated persistence failure', async () => {
    const conflict = setup()
    vi.mocked(conflict.dependencies.patchRuntimeContext).mockRejectedValueOnce(
      new Error('revision conflict')
    )
    await expect(
      conflict.service.generate({
        projectId: 'project-1',
        sessionId: 'session-1',
        interactionId: 'interaction-1',
        content
      })
    ).rejects.toMatchObject({ code: 'revision-conflict' })

    const storage = setup()
    vi.mocked(storage.dependencies.patchRuntimeContext).mockRejectedValueOnce(
      new Error('disk unavailable')
    )
    await expect(
      storage.service.generate({
        projectId: 'project-1',
        sessionId: 'session-1',
        interactionId: 'interaction-1',
        content
      })
    ).rejects.toThrow('disk unavailable')
  })

  it('rehydrates approved execution authority and rejects a replaced Artifact Version', async () => {
    const { service, dependencies } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved'
    })
    const reconstructed = new PlanService({
      ...dependencies,
      interactions: new SessionPlanInteractionOwner()
    })
    await expect(
      reconstructed.updateStepStatus({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: approved.projection.revision,
        title: 'Analyze the data',
        status: 'in_progress'
      })
    ).resolves.toMatchObject({ projection: { lifecycle: 'in_progress' } })
    await expect(reconstructed.getProjection('project-1', 'session-1')).resolves.toMatchObject({
      lifecycle: 'interrupted'
    })
    await expect(
      reconstructed.getProjection('project-1', 'session-1', { interactionIsLive: true })
    ).resolves.toMatchObject({ lifecycle: 'in_progress' })

    vi.mocked(dependencies.writeArtifactForActiveTurn).mockResolvedValueOnce({
      artifactId: 'artifact-2',
      versionId: 'version-2',
      checksum: generated.projection.artifactChecksum,
      name: 'plan-replacement.json'
    })
    const replacement = await reconstructed.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-2',
      content
    })
    expect(replacement.projection).toMatchObject({
      artifactId: 'artifact-2',
      artifactVersionId: 'version-2',
      approval: 'pending',
      stepStatuses: {},
      lifecycle: 'awaiting_approval'
    })
    await expect(
      reconstructed.updateStepStatus({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: replacement.projection.revision,
        title: 'Analyze the data',
        status: 'completed'
      })
    ).rejects.toMatchObject({ code: 'stale-plan' })
  })

  it('enforces serial steps and phase gates while independent delegations may start together', async () => {
    const { service, identity, approved } = await approveExecutionPlan()

    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: approved.projection.revision,
        title: 'Compare cohorts',
        status: 'in_progress'
      })
    ).rejects.toMatchObject({ code: 'dependency-not-satisfied' })
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: approved.projection.revision,
        title: 'Compare cohorts',
        status: 'skipped'
      })
    ).rejects.toMatchObject({ code: 'dependency-not-satisfied' })

    const cohortRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })
    const evidenceRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: cohortRunning.projection.revision,
      title: 'Find evidence',
      status: 'in_progress'
    })
    expect(evidenceRunning.projection.stepStatuses).toMatchObject({
      'Validate cohorts': { status: 'in_progress' },
      'Find evidence': { status: 'in_progress' }
    })

    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: evidenceRunning.projection.revision,
        title: 'Draft report',
        status: 'in_progress'
      })
    ).rejects.toMatchObject({ code: 'dependency-not-satisfied' })
  })

  it('names the unmet prerequisite instead of only refusing the call', async () => {
    const { service, identity, approved } = await approveExecutionPlan()

    // 38 recorded calls failed on this refusal while the message named nothing.
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: approved.projection.revision,
        title: 'Compare cohorts',
        status: 'in_progress'
      })
    ).rejects.toThrow('earlier steps in this delegation are not finished: "Validate cohorts"')
  })

  it('names the unfinished earlier phases when a later phase starts early', async () => {
    const { service, identity, approved } = await approveExecutionPlan()
    const cohortRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })
    const evidenceRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: cohortRunning.projection.revision,
      title: 'Find evidence',
      status: 'in_progress'
    })

    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: evidenceRunning.projection.revision,
        title: 'Draft report',
        status: 'in_progress'
      })
    ).rejects.toThrow('earlier phases are not finished: "Parallel analysis"')
  })

  it('states which statuses may follow instead of only saying the change is invalid', async () => {
    const { service, identity, approved } = await approveExecutionPlan()

    // 契约（本轮按真机频次放宽）：**未开始直接报 completed 合法**。这条调用此前被拒，而打包版近 7 天的
    // 记录里正是这个形态出现 16 次 —— agent 干完活就报完成，「有没有先记一笔开始」不是关于这份工作的事实。
    const completedWithoutStart = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Audit findings',
      status: 'completed'
    })
    expect(completedWithoutStart.changed).toBe(true)

    // 终态不可再改：拒绝句要点名**为什么**，而不是只说「无效」。
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: completedWithoutStart.projection.revision,
        title: 'Audit findings',
        status: 'blocked'
      })
    ).rejects.toThrow('"Audit findings" is already completed and cannot be changed.')

    // 仍非法的转移要点名**可以改成什么**（这里：从 in_progress 不能跳到 skipped）。
    const running = await service.updateStepStatus({
      ...identity,
      expectedRevision: completedWithoutStart.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: running.projection.revision,
        title: 'Validate cohorts',
        status: 'skipped'
      })
    ).rejects.toThrow(
      '"Validate cohorts" is in_progress; from there the only statuses that may be set are in_progress, completed, blocked.'
    )
  })

  // 放宽的那一半必须**不能插队**：未开始直接报完成，仍要走同一道依赖闸。
  it('still refuses a completion reported for a step whose dependencies are unfinished', async () => {
    const { service, identity, approved } = await approveExecutionPlan()

    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: approved.projection.revision,
        title: 'Compare cohorts',
        status: 'completed'
      })
    ).rejects.toMatchObject({ code: 'dependency-not-satisfied' })
  })

  it('points a blocked step at the explicit continuation it actually needs', async () => {
    const { service, identity, approved } = await approveExecutionPlan()
    const running = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })
    const blocked = await service.updateStepStatus({
      ...identity,
      expectedRevision: running.projection.revision,
      title: 'Validate cohorts',
      status: 'blocked',
      notes: 'Cohort boundaries are missing.'
    })

    // 'blocked' stays terminal by contract; the refusal must say what unblocks it rather than "invalid".
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: blocked.projection.revision,
        title: 'Validate cohorts',
        status: 'completed'
      })
    ).rejects.toThrow('is blocked; the plan needs an explicit continuation authorized by the user')
  })

  // H4 (2027-01-02): a department of real runs deadlocked on step 1 because a data-source search returned
  // nothing: `blocked` was terminal and `in_progress` could not drop to `skipped`. A step that says why
  // in `notes` may be dropped, and the steps after it then start.
  it('lets a dead-end step be skipped with notes and unlocks the next step', async () => {
    const { service, identity, approved } = await approveExecutionPlan()
    const running = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })

    const skipped = await service.updateStepStatus({
      ...identity,
      expectedRevision: running.projection.revision,
      title: 'Validate cohorts',
      status: 'skipped',
      notes:
        'No cohort metadata in the source data; substituted a proxy cohort and recorded the substitution.'
    })
    expect(skipped.changed).toBe(true)
    expect(skipped.projection.stepStatuses['Validate cohorts']?.status).toBe('skipped')

    const next = await service.updateStepStatus({
      ...identity,
      expectedRevision: skipped.projection.revision,
      title: 'Compare cohorts',
      status: 'in_progress'
    })
    expect(next.changed).toBe(true)
  })

  it('still refuses to skip a blocked step without a reason, and accepts it with one', async () => {
    const { service, identity, approved } = await approveExecutionPlan()
    const running = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })
    const blocked = await service.updateStepStatus({
      ...identity,
      expectedRevision: running.projection.revision,
      title: 'Validate cohorts',
      status: 'blocked',
      notes: 'Cohort boundaries are missing.'
    })

    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: blocked.projection.revision,
        title: 'Validate cohorts',
        status: 'skipped'
      })
    ).rejects.toMatchObject({ code: 'invalid-transition' })

    const skipped = await service.updateStepStatus({
      ...identity,
      expectedRevision: blocked.projection.revision,
      title: 'Validate cohorts',
      status: 'skipped',
      notes: 'Boundaries cannot be recovered; skipped and carried the gap into the report.'
    })
    expect(skipped.changed).toBe(true)
    expect(skipped.projection.stepStatuses['Validate cohorts']?.status).toBe('skipped')
  })

  it('lets an already-started peer delegation settle after a block and then completes cleanly blocked', async () => {
    const { service, identity, approved } = await approveExecutionPlan()
    const cohortRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Validate cohorts',
      status: 'in_progress'
    })
    const evidenceRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: cohortRunning.projection.revision,
      title: 'Find evidence',
      status: 'in_progress'
    })
    const cohortBlocked = await service.updateStepStatus({
      ...identity,
      expectedRevision: evidenceRunning.projection.revision,
      title: 'Validate cohorts',
      status: 'blocked',
      notes: 'Cohort boundaries are missing.'
    })
    expect(cohortBlocked.projection.stepStates).toMatchObject({
      'Compare cohorts': { status: 'not_run' },
      'Review evidence': { status: 'not_started' },
      'Audit findings': { status: 'not_run' },
      'Draft report': { status: 'not_run' }
    })

    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: cohortBlocked.projection.revision,
        title: 'Audit findings',
        status: 'in_progress'
      })
    ).rejects.toMatchObject({ code: 'dependency-not-satisfied' })

    const evidenceFound = await service.updateStepStatus({
      ...identity,
      expectedRevision: cohortBlocked.projection.revision,
      title: 'Find evidence',
      status: 'completed'
    })
    const reviewRunning = await service.updateStepStatus({
      ...identity,
      expectedRevision: evidenceFound.projection.revision,
      title: 'Review evidence',
      status: 'in_progress'
    })
    const settled = await service.updateStepStatus({
      ...identity,
      expectedRevision: reviewRunning.projection.revision,
      title: 'Review evidence',
      status: 'completed'
    })

    expect(settled.projection.lifecycle).toBe('blocked')
    expect(settled.projection.requiresExplicitContinuation).toBe(false)
    expect(settled.projection.stepStates).toMatchObject({
      'Validate cohorts': { status: 'blocked', notes: 'Cohort boundaries are missing.' },
      'Compare cohorts': { status: 'not_run' },
      'Find evidence': { status: 'completed' },
      'Review evidence': { status: 'completed' },
      'Audit findings': { status: 'not_run' },
      'Draft report': { status: 'not_run' }
    })
    await expect(
      service.authorizeContinuation({
        ...identity,
        expectedRevision: settled.projection.revision
      })
    ).rejects.toMatchObject({ code: 'invalid-transition' })
  })

  it('supports primary-agent sequential fallback without changing the delegation schema', async () => {
    const { service, identity, approved } = await approveExecutionPlan()
    let revision = approved.projection.revision
    const transition = async (
      title: string,
      status: 'in_progress' | 'completed'
    ): Promise<void> => {
      const result = await service.updateStepStatus({
        ...identity,
        expectedRevision: revision,
        title,
        status
      })
      revision = result.projection.revision
    }

    for (const title of [
      'Validate cohorts',
      'Compare cohorts',
      'Find evidence',
      'Review evidence',
      'Audit findings'
    ]) {
      await transition(title, 'in_progress')
      await transition(title, 'completed')
    }
    await transition('Draft report', 'in_progress')

    const projection = await service.getProjection('project-1', 'session-1')
    expect(projection?.lifecycle).toBe('interrupted')
    expect(projection?.document.phases[0].delegations).toHaveLength(3)
    expect(projection?.document).not.toHaveProperty('execution_strategy')
  })

  it('returns stable structured errors for approval, title, and revision violations', async () => {
    const { service, identity, generated } = await generateExecutionPlan()
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: generated.projection.revision,
        title: 'Validate cohorts',
        status: 'in_progress'
      })
    ).rejects.toMatchObject({ code: 'plan-not-approved' })

    const approved = await service.respond({
      ...identity,
      expectedRevision: generated.projection.revision,
      decision: 'approved'
    })
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: approved.projection.revision,
        title: 'Unknown work',
        status: 'in_progress'
      })
    ).rejects.toMatchObject({ code: 'unknown-step' })
    await expect(
      service.updateStepStatus({
        ...identity,
        expectedRevision: generated.projection.revision,
        title: 'Validate cohorts',
        status: 'in_progress'
      })
    ).rejects.toMatchObject({ code: 'revision-conflict' })
  })

  it('restores the original approval surface when replacement Artifact verification fails', async () => {
    const { service, dependencies, context } = setup()
    const original = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    vi.mocked(dependencies.writeArtifactForActiveTurn).mockResolvedValueOnce({
      artifactId: 'artifact-2',
      versionId: 'version-2',
      checksum: 'b'.repeat(64),
      name: 'plan-replacement.json'
    })
    vi.mocked(dependencies.readArtifactVersion).mockResolvedValueOnce({
      content: '{"corrupt":true}',
      checksum: 'b'.repeat(64)
    })

    await expect(
      service.generate({
        projectId: 'project-1',
        sessionId: 'session-1',
        interactionId: 'interaction-1',
        content: { ...content, task_summary: 'Replacement' }
      })
    ).rejects.toMatchObject({ code: 'artifact-unavailable' })
    expect(context().plan).toMatchObject({
      artifactVersionId: original.projection.artifactVersionId,
      approval: 'pending',
      stepStatuses: {}
    })
  })

  it('passively restores approved progress as interrupted without reviving an interaction', async () => {
    const { service, dependencies } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved',
      interactionIsLive: true
    })
    await service.updateStepStatus({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: approved.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress'
    })

    const restarted = new PlanService({
      ...dependencies,
      interactions: new SessionPlanInteractionOwner()
    })
    await expect(restarted.getProjection('project-1', 'session-1')).resolves.toMatchObject({
      lifecycle: 'interrupted',
      requiresExplicitContinuation: true,
      stepStatuses: { 'Analyze the data': { status: 'in_progress' } }
    })
  })

  it('records approval after restart without claiming that execution resumed', async () => {
    const { service, status } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })

    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved',
      interactionIsLive: false
    })

    expect(status()).toBe('idle')
    expect(approved.projection).toMatchObject({
      approval: 'approved',
      lifecycle: 'approved',
      requiresExplicitContinuation: true
    })
  })

  it('authorizes explicit continuation only for the durable approved incomplete version', async () => {
    const { service } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const approved = await service.respond({
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId,
      expectedRevision: generated.projection.revision,
      decision: 'approved',
      interactionIsLive: false
    })

    await expect(
      service.authorizeContinuation({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: generated.projection.artifactVersionId,
        expectedRevision: approved.projection.revision
      })
    ).resolves.toMatchObject({
      artifactVersionId: generated.projection.artifactVersionId,
      approval: 'approved',
      requiresExplicitContinuation: false
    })
    await expect(
      service.authorizeContinuation({
        projectId: 'project-1',
        sessionId: 'session-1',
        artifactVersionId: 'stale-version',
        expectedRevision: approved.projection.revision
      })
    ).rejects.toMatchObject({ code: 'stale-plan' })
  })

  it('rejects continuation before approval and after completion', async () => {
    const { service } = setup()
    const generated = await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const identity = {
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactVersionId: generated.projection.artifactVersionId
    }

    await expect(
      service.authorizeContinuation({
        ...identity,
        expectedRevision: generated.projection.revision
      })
    ).rejects.toMatchObject({ code: 'plan-not-approved' })

    const approved = await service.respond({
      ...identity,
      expectedRevision: generated.projection.revision,
      decision: 'approved',
      interactionIsLive: false
    })
    const started = await service.updateStepStatus({
      ...identity,
      expectedRevision: approved.projection.revision,
      title: 'Analyze the data',
      status: 'in_progress'
    })
    const completed = await service.updateStepStatus({
      ...identity,
      expectedRevision: started.projection.revision,
      title: 'Analyze the data',
      status: 'completed'
    })

    await expect(
      service.authorizeContinuation({
        ...identity,
        expectedRevision: completed.projection.revision
      })
    ).rejects.toMatchObject({ code: 'invalid-transition' })
  })

  it('drops unreadable restored Plan authority instead of exposing it as executable', async () => {
    const { service, dependencies, context, status } = setup()
    await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    vi.mocked(dependencies.readArtifactVersion).mockResolvedValueOnce({
      content: '{"schema_version":1}',
      checksum: '0'.repeat(64)
    })

    await expect(service.getProjection('project-1', 'session-1')).resolves.toBeNull()
    expect(context().plan).toBeUndefined()
    expect(status()).toBe('idle')
  })

  it('drops checksum-valid restored Plan authority when the document structure is corrupt', async () => {
    const { service, dependencies, context, setContext, status } = setup()
    await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    const corrupt = JSON.stringify({
      schema_version: 1,
      task_summary: 'Missing phases',
      phases: [],
      desired_outputs: [],
      feasibility: { confidence: 'high', rationale: 'Invalid structure.' }
    })
    vi.mocked(dependencies.readArtifactVersion).mockResolvedValueOnce({
      content: corrupt,
      checksum: createHash('sha256').update(corrupt).digest('hex')
    })
    setContext({
      ...context(),
      plan: {
        ...context().plan!,
        artifactChecksum: createHash('sha256').update(corrupt).digest('hex')
      }
    })

    await expect(service.getProjection('project-1', 'session-1')).resolves.toBeNull()
    expect(context().plan).toBeUndefined()
    expect(status()).toBe('idle')
  })

  it('drops restored Plan authority when provenance content is missing', async () => {
    const { service, dependencies, context, status } = setup()
    await service.generate({
      projectId: 'project-1',
      sessionId: 'session-1',
      interactionId: 'interaction-1',
      content
    })
    vi.mocked(dependencies.readArtifactVersion).mockRejectedValueOnce(
      new Error('pending content is missing')
    )

    await expect(service.getProjection('project-1', 'session-1')).resolves.toBeNull()
    expect(context().plan).toBeUndefined()
    expect(status()).toBe('idle')
  })

  it('answers "no Plan" for a Session main has not written to disk yet', async () => {
    const { service, dependencies } = setup()
    // The window asks for a projection the moment a Session opens, so this reaches main before the
    // Session JSON exists. It used to reject, and the window swallowed that rejection — 85 times in
    // three days of one user's log, each one indistinguishable from a real failure.
    vi.mocked(dependencies.readRuntimeContext).mockRejectedValueOnce(
      new Error('Cannot read runtime context for a missing Session.')
    )

    await expect(service.getProjection('project-1', 'session-1')).resolves.toBeNull()
    expect(dependencies.readArtifactVersion).not.toHaveBeenCalled()
  })

  it('still rejects when the durable Session JSON is unreadable, because that is a real condition', async () => {
    const { service, dependencies } = setup()
    const unreadable = new Error(
      'Cannot read Session runtime context because its durable JSON is unreadable.'
    )
    vi.mocked(dependencies.readRuntimeContext).mockRejectedValueOnce(unreadable)

    await expect(service.getProjection('project-1', 'session-1')).rejects.toThrow(
      'its durable JSON is unreadable'
    )
  })

  it('still rejects an unexpected runtime-context failure rather than reporting an empty Plan', async () => {
    const { service, dependencies } = setup()
    vi.mocked(dependencies.readRuntimeContext).mockRejectedValueOnce(
      new Error('Session runtime context revision conflict: expected 3, actual 4.')
    )

    await expect(service.getProjection('project-1', 'session-1')).rejects.toThrow(
      'revision conflict'
    )
  })

  it('drives deterministic fake-Agent blocked and completed acceptance flows', async () => {
    const run = async (terminal: 'blocked' | 'completed'): Promise<ActivePlanProjection> => {
      const { service } = setup()
      const fakeAgent = {
        generate: () =>
          service.generate({
            projectId: 'project-1',
            sessionId: 'session-1',
            interactionId: `interaction-${terminal}`,
            content
          }),
        approve: (projection: ActivePlanProjection) =>
          service.respond({
            projectId: 'project-1',
            sessionId: 'session-1',
            artifactVersionId: projection.artifactVersionId,
            expectedRevision: projection.revision,
            decision: 'approved',
            interactionIsLive: true
          }),
        update: (
          projection: ActivePlanProjection,
          status: 'in_progress' | 'blocked' | 'completed'
        ) =>
          service.updateStepStatus({
            projectId: 'project-1',
            sessionId: 'session-1',
            artifactVersionId: projection.artifactVersionId,
            expectedRevision: projection.revision,
            title: 'Analyze the data',
            status,
            ...(status === 'blocked' ? { notes: 'Deterministic fixture input is missing.' } : {})
          })
      }

      const generated = await fakeAgent.generate()
      expect(generated.projection).toMatchObject({
        lifecycle: 'awaiting_approval',
        approval: 'pending'
      })
      const approved = await fakeAgent.approve(generated.projection)
      const executing = await fakeAgent.update(approved.projection, 'in_progress')
      return (await fakeAgent.update(executing.projection, terminal)).projection
    }

    await expect(run('blocked')).resolves.toMatchObject({
      lifecycle: 'blocked',
      stepStates: {
        'Analyze the data': {
          status: 'blocked',
          notes: 'Deterministic fixture input is missing.'
        }
      }
    })
    await expect(run('completed')).resolves.toMatchObject({
      lifecycle: 'completed',
      counts: { completed: 1, steps: 1 }
    })
  })
})
