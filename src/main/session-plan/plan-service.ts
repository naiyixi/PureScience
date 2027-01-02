import { createHash, randomUUID } from 'node:crypto'

import type {
  PersistedChatMessage,
  SessionPlanRuntimeContext,
  SessionPlanStepStatus,
  SessionRuntimeContext
} from '../../shared/session-persistence'
import {
  createPlanDocumentV1,
  derivePlanLifecycle,
  isPlanTerminalOutcome,
  parsePlanDocumentV1,
  PlanCommandError,
  projectPlanStepStates,
  planStepTitles,
  type ActivePlanProjection,
  type GeneratePlanContent,
  type PlanDocumentV1,
  type PlanResponseCommand
} from '../../shared/session-plan/contract'
import { SessionPlanInteractionOwner } from './session-plan-interaction-owner'

type ArtifactWriteResult = Readonly<{
  artifactId?: string
  versionId?: string
  checksum?: string
  name: string
}>

type SessionPlanIdentityOwner = Pick<
  SessionPlanInteractionOwner,
  'register' | 'interactionIdFor' | 'release'
>

type PlanServiceDependencies = Readonly<{
  interactions: SessionPlanIdentityOwner
  writeArtifactForActiveTurn: (
    sessionId: string,
    input: { filename: string; content: string; mimeType: string; kind: 'plan' }
  ) => Promise<ArtifactWriteResult>
  readArtifactVersion: (input: {
    projectId: string
    sessionId: string
    artifactId: string
    artifactVersionId: string
  }) => Promise<{ content: string; checksum: string }>
  readRuntimeContext: (projectId: string, sessionId: string) => Promise<SessionRuntimeContext>
  patchRuntimeContext: (input: {
    projectId: string
    sessionId: string
    expectedRevision: number
    plan: SessionPlanRuntimeContext | undefined
    sessionStatus: 'waiting-plan-approval' | 'running' | 'idle'
    beforePersist?: () => void
  }) => Promise<SessionRuntimeContext>
  isRevisionConflict: (error: unknown) => boolean
  isMissingRuntimeContext: (error: unknown) => boolean
  persistUserMessage: (input: {
    projectId: string
    sessionId: string
    content: string
    interactionId: string
    beforePersist?: () => void
  }) => Promise<PersistedChatMessage>
  now?: () => number
  createId?: () => string
}>

type PlanIdentityCommand = Readonly<{
  projectId: string
  sessionId: string
  artifactVersionId: string
  expectedRevision: number
}>

type PlanDecisionCommitPrecondition = Readonly<{
  beforeDecisionCommit?: () => boolean
}>

type PlanFeedbackCommitPrecondition = Readonly<{
  beforeFeedbackPersist?: () => void
}>

type PlanDecisionResult = { projection: ActivePlanProjection; changed: boolean }
type PlanFeedbackResult = {
  kind: 'feedback'
  routeToInteractionId: string
  artifactVersionId: string
  text: string
  message: PersistedChatMessage
}
type PlanResponseResult = PlanDecisionResult | PlanFeedbackResult

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const isTerminalStepStatus = (status: SessionPlanStepStatus): boolean =>
  status === 'completed' || status === 'blocked' || status === 'skipped'

// The statuses that may follow the current one. Derived from the transition table in updateStepStatus so
// a refusal can name the call the caller should make instead of only saying the change was invalid.
const allowedStepStatuses = (
  previous: SessionPlanStepStatus | undefined
): SessionPlanStepStatus[] => {
  // 真机频次：这一处拒答在打包版近 7 天里出现 16 次，形态都是「agent 干完活直接报 completed」——
  // 而「有没有先记一笔 in_progress」不是关于这份工作的事实。所以「未开始 ⇒ completed」成为合法转移
  // （仍走同一道依赖闸，见 updateStepStatus：完成不能插队）。
  if (previous === undefined) return ['in_progress', 'skipped', 'completed']
  if (previous === 'in_progress') return ['in_progress', 'completed', 'blocked']
  return []
}

const runtimeStatusFor = (
  plan: SessionPlanRuntimeContext,
  title: string
): SessionPlanRuntimeContext['stepStatuses'][string] | undefined =>
  Object.hasOwn(plan.stepStatuses, title) ? plan.stepStatuses[title] : undefined

const parseDocument = (content: string): PlanDocumentV1 => {
  try {
    return parsePlanDocumentV1(JSON.parse(content))
  } catch {
    throw new PlanCommandError('artifact-unavailable', 'The active Plan Artifact is unreadable.')
  }
}

class PlanService {
  private readonly now: () => number
  private readonly createId: () => string
  constructor(private readonly dependencies: PlanServiceDependencies) {
    this.now = dependencies.now ?? Date.now
    this.createId = dependencies.createId ?? (() => randomUUID().slice(0, 8))
  }

  async generate(input: {
    projectId: string
    sessionId: string
    interactionId: string
    content: GeneratePlanContent
  }): Promise<{ projection: ActivePlanProjection; pauseInteraction: true }> {
    const document = createPlanDocumentV1(input.content)
    const serialized = JSON.stringify(document, null, 2)
    const artifact = await this.dependencies.writeArtifactForActiveTurn(input.sessionId, {
      filename: `plan-${this.createId()}.json`,
      content: serialized,
      mimeType: 'application/json',
      kind: 'plan'
    })
    if (!artifact.artifactId || !artifact.versionId || !artifact.checksum) {
      throw new PlanCommandError('artifact-unavailable', 'Plan Artifact provenance is incomplete.')
    }
    const verified = await this.dependencies.readArtifactVersion({
      projectId: input.projectId,
      sessionId: input.sessionId,
      artifactId: artifact.artifactId,
      artifactVersionId: artifact.versionId
    })
    if (
      verified.content !== serialized ||
      verified.checksum !== artifact.checksum ||
      sha256(verified.content) !== artifact.checksum
    ) {
      throw new PlanCommandError(
        'artifact-unavailable',
        'Plan Artifact checksum verification failed.'
      )
    }
    const current = await this.dependencies.readRuntimeContext(input.projectId, input.sessionId)
    const plan: SessionPlanRuntimeContext = {
      artifactId: artifact.artifactId,
      artifactVersionId: artifact.versionId,
      artifactChecksum: artifact.checksum,
      originatingPromptMessageId: input.interactionId,
      approval: 'pending',
      stepStatuses: {}
    }
    let next: SessionRuntimeContext
    try {
      next = await this.dependencies.patchRuntimeContext({
        projectId: input.projectId,
        sessionId: input.sessionId,
        expectedRevision: current.revision,
        plan,
        sessionStatus: 'waiting-plan-approval'
      })
    } catch (error) {
      if (this.dependencies.isRevisionConflict(error)) {
        throw new PlanCommandError('revision-conflict', 'The Session Plan changed concurrently.')
      }
      throw error
    }
    this.dependencies.interactions.register({
      sessionId: input.sessionId,
      artifactVersionId: plan.artifactVersionId,
      interactionId: input.interactionId
    })
    return { projection: this.project(document, plan, next.revision), pauseInteraction: true }
  }

  async respond(
    input: PlanIdentityCommand &
      Readonly<{ decision: 'approved' | 'rejected'; interactionIsLive?: boolean }> &
      PlanDecisionCommitPrecondition
  ): Promise<PlanDecisionResult>
  async respond(
    input: Readonly<{ projectId: string; sessionId: string; feedback: string }> &
      PlanFeedbackCommitPrecondition
  ): Promise<PlanFeedbackResult>
  async respond(
    input: PlanResponseCommand &
      Readonly<{ interactionIsLive?: boolean }> &
      PlanDecisionCommitPrecondition &
      PlanFeedbackCommitPrecondition
  ): Promise<PlanResponseResult>
  async respond(
    input: PlanResponseCommand &
      Readonly<{ interactionIsLive?: boolean }> &
      PlanDecisionCommitPrecondition &
      PlanFeedbackCommitPrecondition
  ): Promise<PlanResponseResult> {
    if (input.decision === undefined) {
      const context = await this.dependencies.readRuntimeContext(input.projectId, input.sessionId)
      const plan = context.plan
      if (!plan) throw new PlanCommandError('no-active-plan', 'The Session has no active Plan.')
      if (plan.approval !== 'pending') {
        throw new PlanCommandError('approval-already-decided', 'Plan approval is irreversible.')
      }
      const text = input.feedback.trim()
      if (!text) throw new PlanCommandError('invalid-plan', 'Plan feedback must be non-empty.')
      const interactionId = this.dependencies.interactions.interactionIdFor(
        input.sessionId,
        plan.artifactVersionId
      )
      if (!interactionId) {
        throw new PlanCommandError(
          'stale-plan',
          'The Plan interaction is no longer available for revision feedback.'
        )
      }
      const message = await this.dependencies.persistUserMessage({
        projectId: input.projectId,
        sessionId: input.sessionId,
        content: text,
        interactionId,
        ...(input.beforeFeedbackPersist ? { beforePersist: input.beforeFeedbackPersist } : {})
      })
      this.dependencies.interactions.release(input.sessionId, plan.artifactVersionId)
      return {
        kind: 'feedback',
        routeToInteractionId: interactionId,
        artifactVersionId: plan.artifactVersionId,
        text,
        message
      }
    }
    const { context, plan, document } = await this.loadActive(input, input.decision)
    if (plan.approval === input.decision) {
      this.dependencies.interactions.release(input.sessionId, plan.artifactVersionId)
      return {
        projection: this.project(document, plan, context.revision, input.interactionIsLive),
        changed: false
      }
    }
    if (plan.approval !== 'pending') {
      throw new PlanCommandError('approval-already-decided', 'Plan approval is irreversible.')
    }
    const updated = { ...plan, approval: input.decision }
    const beforePersist = input.beforeDecisionCommit
      ? (): void => {
          if (!input.beforeDecisionCommit?.()) {
            throw new PlanCommandError(
              'interaction-mismatch',
              'The Session Plan decision authorization was revoked before commit.'
            )
          }
        }
      : undefined
    const next = await this.patch(
      input,
      updated,
      input.interactionIsLive ? 'running' : 'idle',
      beforePersist
    )
    this.dependencies.interactions.release(input.sessionId, plan.artifactVersionId)
    return {
      projection: this.project(document, updated, next.revision, input.interactionIsLive),
      changed: true
    }
  }

  async updateStepStatus(
    input: PlanIdentityCommand &
      Readonly<{ title: string; status: SessionPlanStepStatus; notes?: string }>
  ): Promise<{ projection: ActivePlanProjection; changed: boolean }> {
    const { context, plan, document } = await this.loadActive(input, undefined, {
      title: input.title,
      status: input.status
    })
    if (plan.approval !== 'approved') {
      throw new PlanCommandError('plan-not-approved', 'The Plan must be approved before execution.')
    }
    if (!planStepTitles(document).includes(input.title)) {
      throw new PlanCommandError('unknown-step', `Unknown Plan step: ${input.title}`)
    }
    const previous = runtimeStatusFor(plan, input.title)?.status
    const sameTerminal = previous === input.status && isTerminalStepStatus(input.status)
    if (sameTerminal) {
      return { projection: this.project(document, plan, context.revision, true), changed: false }
    }
    const startsStep =
      !previous &&
      (input.status === 'in_progress' || input.status === 'skipped' || input.status === 'completed')
    // A research step can dead-end at the data source (no data, no structure). When the model says why in `notes`
    // and asks for `skipped`, the step may be dropped from `in_progress` or `blocked`: the downstream
    // steps then start, because requireStartDependencies already treats `skipped` as finished. Without
    // this the Plan deadlocked on step 1 — 39 recorded refusals in 68 real sessions (measured 2027-01-02).
    // `blocked` otherwise stays terminal: the shared contract classifies it as terminal and the plan
    // lifecycle derives "blocked, needs an explicit continuation" from it, so this only widens the one
    // transition that carries its own reason.
    const skipWithReason =
      input.status === 'skipped' &&
      (previous === 'in_progress' || previous === 'blocked') &&
      (input.notes ?? '').trim().length > 0
    const valid =
      startsStep ||
      (previous === 'in_progress' &&
        ['in_progress', 'completed', 'blocked'].includes(input.status)) ||
      skipWithReason
    if (!valid) {
      // The refusal names the current status and what may follow it: 37 recorded calls failed here while
      // the message named nothing, so the agent could only retry the same change blindly.
      const allowed = allowedStepStatuses(previous)
      const skipHint =
        previous === 'in_progress' || previous === 'blocked'
          ? ' Or set status "skipped" with notes saying what blocked it and what replaces it, so the rest of the plan can run.'
          : ''
      throw new PlanCommandError(
        'invalid-transition',
        previous === 'blocked'
          ? `Invalid Plan step transition: "${input.title}" is blocked; the plan needs an explicit ` +
              `continuation authorized by the user before this step can change.${skipHint}`
          : allowed.length === 0
            ? `Invalid Plan step transition: "${input.title}" is already ${previous} and cannot be changed.`
            : `Invalid Plan step transition: "${input.title}" is ${previous ?? 'not started'}; ` +
              `from there the only statuses that may be set are ${allowed.join(', ')}.${skipHint}`
      )
    }
    if (startsStep) this.requireStartDependencies(document, plan, input.title)
    const updated: SessionPlanRuntimeContext = {
      ...plan,
      stepStatuses: {
        ...plan.stepStatuses,
        [input.title]: {
          status: input.status,
          updatedAt: this.now(),
          ...(input.notes ? { notes: input.notes } : {})
        }
      }
    }
    const next = await this.patch(input, updated, 'running')
    return { projection: this.project(document, updated, next.revision, true), changed: true }
  }

  async getProjection(
    projectId: string,
    sessionId: string,
    options: Readonly<{ interactionIsLive?: boolean }> = {}
  ): Promise<ActivePlanProjection | null> {
    let context: SessionRuntimeContext
    try {
      context = await this.dependencies.readRuntimeContext(projectId, sessionId)
    } catch (error) {
      // Opening a Session asks for its Plan projection immediately, so a Session main has not written
      // to disk yet reaches here on the ordinary path. There is nothing to project, and answering
      // "no Plan" is the truth — rejecting made the window swallow an error 85 times in three days and
      // left the rejection log unable to say anything but `error`. An unreadable durable JSON and every
      // other failure still reject: those are real conditions, not an empty answer.
      if (this.dependencies.isMissingRuntimeContext(error)) return null
      throw error
    }
    if (!context.plan) return null
    try {
      const document = await this.readDocument(projectId, sessionId, context.plan)
      return this.project(
        document,
        context.plan,
        context.revision,
        options.interactionIsLive ?? false
      )
    } catch (error) {
      if (!(error instanceof PlanCommandError) || error.code !== 'artifact-unavailable') throw error
      await this.dropUnavailableAuthority(projectId, sessionId, context)
      return null
    }
  }

  async authorizeContinuation(input: PlanIdentityCommand): Promise<ActivePlanProjection> {
    const { context, plan, document } = await this.loadActive(input)
    if (plan.approval !== 'approved') {
      throw new PlanCommandError('plan-not-approved', 'The Plan must be approved before execution.')
    }
    if (isPlanTerminalOutcome(document, plan.stepStatuses)) {
      throw new PlanCommandError(
        'invalid-transition',
        'The Plan has already reached a terminal outcome.'
      )
    }
    return this.project(document, plan, context.revision, true)
  }

  private async loadActive(
    input: PlanIdentityCommand,
    idempotentDecision?: 'approved' | 'rejected',
    idempotentStep?: Readonly<{ title: string; status: SessionPlanStepStatus }>
  ): Promise<{
    context: SessionRuntimeContext
    plan: SessionPlanRuntimeContext
    document: PlanDocumentV1
  }> {
    const context = await this.dependencies.readRuntimeContext(input.projectId, input.sessionId)
    const plan = context.plan
    if (!plan) throw new PlanCommandError('no-active-plan', 'The Session has no active Plan.')
    if (plan.artifactVersionId !== input.artifactVersionId) {
      throw new PlanCommandError('stale-plan', 'A newer Plan is active.')
    }
    const repeatsTerminalStep =
      idempotentStep !== undefined &&
      isTerminalStepStatus(idempotentStep.status) &&
      runtimeStatusFor(plan, idempotentStep.title)?.status === idempotentStep.status
    if (
      context.revision !== input.expectedRevision &&
      plan.approval !== idempotentDecision &&
      !repeatsTerminalStep
    ) {
      throw new PlanCommandError('revision-conflict', 'The Plan revision is stale.')
    }
    return {
      context,
      plan,
      document: await this.readDocument(input.projectId, input.sessionId, plan)
    }
  }

  private async dropUnavailableAuthority(
    projectId: string,
    sessionId: string,
    observed: SessionRuntimeContext
  ): Promise<void> {
    let current = observed
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.dependencies.patchRuntimeContext({
          projectId,
          sessionId,
          expectedRevision: current.revision,
          plan: undefined,
          sessionStatus: 'idle'
        })
        return
      } catch (error) {
        if (!this.dependencies.isRevisionConflict(error)) throw error
        const latest = await this.dependencies.readRuntimeContext(projectId, sessionId)
        if (!latest.plan || !observed.plan) return
        if (
          latest.plan.artifactId !== observed.plan.artifactId ||
          latest.plan.artifactVersionId !== observed.plan.artifactVersionId ||
          latest.plan.artifactChecksum !== observed.plan.artifactChecksum
        ) {
          return
        }
        current = latest
      }
    }
  }

  private async readDocument(
    projectId: string,
    sessionId: string,
    plan: SessionPlanRuntimeContext
  ): Promise<PlanDocumentV1> {
    let result: { content: string; checksum: string }
    try {
      result = await this.dependencies.readArtifactVersion({
        projectId,
        sessionId,
        artifactId: plan.artifactId,
        artifactVersionId: plan.artifactVersionId
      })
    } catch {
      throw new PlanCommandError('artifact-unavailable', 'The active Plan Artifact is unreadable.')
    }
    if (
      result.checksum !== plan.artifactChecksum ||
      sha256(result.content) !== plan.artifactChecksum
    ) {
      throw new PlanCommandError(
        'artifact-unavailable',
        'The active Plan Artifact failed verification.'
      )
    }
    return parseDocument(result.content)
  }

  private async patch(
    input: PlanIdentityCommand,
    plan: SessionPlanRuntimeContext,
    sessionStatus: 'waiting-plan-approval' | 'running' | 'idle',
    beforePersist?: () => void
  ): Promise<SessionRuntimeContext> {
    try {
      return await this.dependencies.patchRuntimeContext({
        projectId: input.projectId,
        sessionId: input.sessionId,
        expectedRevision: input.expectedRevision,
        plan,
        sessionStatus,
        ...(beforePersist ? { beforePersist } : {})
      })
    } catch (error) {
      if (this.dependencies.isRevisionConflict(error)) {
        throw new PlanCommandError('revision-conflict', 'The Plan revision changed concurrently.')
      }
      throw error
    }
  }

  private requireStartDependencies(
    document: PlanDocumentV1,
    plan: SessionPlanRuntimeContext,
    title: string
  ): void {
    const phaseIndex = document.phases.findIndex((phase) =>
      phase.delegations.some((delegation) => delegation.steps.some((step) => step.title === title))
    )
    const phase = document.phases[phaseIndex]
    const delegation = phase.delegations.find((candidate) =>
      candidate.steps.some((step) => step.title === title)
    )!
    const stepIndex = delegation.steps.findIndex((step) => step.title === title)
    const isNormallyFinished = (stepTitle: string): boolean => {
      const status = runtimeStatusFor(plan, stepTitle)?.status
      return status === 'completed' || status === 'skipped'
    }
    const priorStepSatisfied = delegation.steps
      .slice(0, stepIndex)
      .every((step) => isNormallyFinished(step.title))
    const priorPhasesSatisfied = document.phases
      .slice(0, phaseIndex)
      .every((priorPhase) =>
        priorPhase.delegations.every((priorDelegation) =>
          priorDelegation.steps.every((step) => isNormallyFinished(step.title))
        )
      )
    const blockedTitle = Object.entries(plan.stepStatuses).find(
      ([, value]) => value.status === 'blocked'
    )?.[0]
    const delegationStartedBeforeBlock = delegation.steps.some(
      (step) => runtimeStatusFor(plan, step.title) !== undefined
    )
    if (
      !priorStepSatisfied ||
      !priorPhasesSatisfied ||
      (blockedTitle !== undefined && !delegationStartedBeforeBlock)
    ) {
      // Actionable on purpose: the recorded failures show 38 calls refused here with a message that named
      // nothing, so the agent could not tell which prerequisite was missing and retried blindly.
      const missingSteps = delegation.steps
        .slice(0, stepIndex)
        .filter((step) => !isNormallyFinished(step.title))
        .map((step) => `"${step.title}"`)
      const missingPhases = document.phases
        .slice(0, phaseIndex)
        .filter((priorPhase) =>
          priorPhase.delegations.some((priorDelegation) =>
            priorDelegation.steps.some((step) => !isNormallyFinished(step.title))
          )
        )
        .map((priorPhase) => `"${priorPhase.name}"`)
      // Say which one to do FIRST, not only which ones are unfinished: a refusal that lists three
      // prerequisites still leaves the caller choosing, and the recorded data shows it then retried the same
      // change (26 calls in 7 days on the installed build).
      const firstMissing = missingSteps[0] ?? missingPhases[0]
      const reasons = [
        missingSteps.length > 0
          ? `earlier steps in this delegation are not finished: ${missingSteps.join(', ')}`
          : undefined,
        firstMissing === undefined ? undefined : `start with ${firstMissing} first`,
        missingPhases.length > 0
          ? `earlier phases are not finished: ${missingPhases.join(', ')}`
          : undefined,
        blockedTitle !== undefined && !delegationStartedBeforeBlock
          ? `the plan is blocked on "${blockedTitle}" and this delegation has not started yet`
          : undefined
      ].filter((reason): reason is string => reason !== undefined)

      throw new PlanCommandError(
        'dependency-not-satisfied',
        `The Plan step dependencies are not satisfied: ${reasons.join('; ')}.`
      )
    }
  }

  private project(
    document: PlanDocumentV1,
    plan: SessionPlanRuntimeContext,
    revision: number,
    interactionIsLive = false
  ): ActivePlanProjection {
    const titles = planStepTitles(document)
    const lifecycle = derivePlanLifecycle(
      document,
      plan.approval,
      plan.stepStatuses,
      interactionIsLive
    )
    return {
      artifactId: plan.artifactId,
      artifactVersionId: plan.artifactVersionId,
      artifactChecksum: plan.artifactChecksum,
      ...(plan.originatingPromptMessageId
        ? { originatingPromptMessageId: plan.originatingPromptMessageId }
        : {}),
      revision,
      approval: plan.approval,
      lifecycle,
      requiresExplicitContinuation:
        !interactionIsLive &&
        plan.approval === 'approved' &&
        !isPlanTerminalOutcome(document, plan.stepStatuses),
      document,
      stepStatuses: plan.stepStatuses,
      stepStates: projectPlanStepStates(document, plan.stepStatuses),
      counts: {
        phases: document.phases.length,
        delegations: document.phases.reduce((sum, phase) => sum + phase.delegations.length, 0),
        steps: titles.length,
        completed: titles.filter((title) => {
          const status = runtimeStatusFor(plan, title)?.status
          return status === 'completed' || status === 'skipped'
        }).length,
        inProgress: titles.filter(
          (title) => runtimeStatusFor(plan, title)?.status === 'in_progress'
        ).length
      }
    }
  }
}

export { PlanService }
export type { PlanResponseResult, PlanServiceDependencies }
