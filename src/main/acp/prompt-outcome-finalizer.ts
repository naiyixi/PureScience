import type { PromptResponse } from '@agentclientprotocol/sdk'

import {
  ACP_PROMPT_FAILED_EVENT_TITLE,
  type AcpContextUsage,
  type AcpRuntimeEvent,
  type AcpTerminalContextWindow
} from '../../shared/acp'
import { isMediaOverflowError } from '../../shared/media-overflow'
import { createLogger, errorLogFields } from '../logger'
import type { ContextUsageTurnHandle } from './context-usage-tracker'
import type { AcpPermissionContext } from './permission-context'
import type { PreparedPromptHandle } from './prompt-preparation-owner'
import { describePromptError, isProviderPromptError } from './prompt-error'
import type { ProviderPromptOutcome } from './provider-prompt-executor'
import type { AcpPromptSessionInteractionScope } from './session-interaction-owner'
import type { AcpSessionInteractionOwner as InteractionOwner } from './session-interaction-owner'
import type { TurnSkillHandle, TurnSkillOutcome } from './turn-skill-owner'
const log = createLogger('acp')
type LogFields = Record<string, unknown>
type LogLevel = 'error' | 'info' | 'warn'
type RuntimeEventInput = Omit<AcpRuntimeEvent, 'id' | 'timestamp'> & Partial<AcpRuntimeEvent>
export type AcpPromptFinalizationOutcome =
  ProviderPromptOutcome | Readonly<{ kind: 'failed'; error: unknown }>
export type AcpPromptFinalizationHandles = Readonly<{
  sessionId: string
  promptMessageId?: string
  interaction: AcpPromptSessionInteractionScope
  interactions: Pick<
    InteractionOwner,
    'captureTerminal' | 'current' | 'isCancellationAccepted' | 'release' | 'settle'
  >
  permission: Pick<AcpPermissionContext, 'clearCorrelationsForSession'>
  prepared?: Pick<PreparedPromptHandle, 'close'>
  context?: ContextUsageTurnHandle
  skill: Pick<TurnSkillHandle, 'close' | 'reloadDecision'>
  model?: string
  emitUserMessage: () => void
  emitArtifact: (onPublished: () => void) => Promise<void>
  disposeArtifact: () => Promise<void>
  failPendingSkillActivities: () => void
  recordContextUsed: (used: number) => void
  errorMessage: (error: unknown) => string
  errorKind: (error: unknown) => string | undefined
  pushEvent: (event: RuntimeEventInput) => void
  emitState: () => void
  beforeInteractionRelease: () => void
  afterInteractionRelease: () => Promise<void>
  onPromptEnded: () => void
  generationActivityChanged: () => void
  autoCompactIfNeeded: () => Promise<unknown>
}>
type ObservedPromptStop = Readonly<{
  response: PromptResponse
  turnUsage?: Extract<ProviderPromptOutcome, { kind: 'stopped' }>['facts']['turnUsage']
  modelTurnCount?: number
}>
export class AcpPromptOutcomeFinalizer {
  // Optional resolver for the terminal context-window snapshot . Injected by
  // the runtime composition so the terminal event can carry a frozen context fact for the trend UI.
  constructor(
    private readonly options: Readonly<{
      captureContextUsage?: (sessionId: string) => AcpContextUsage | undefined
    }> = {}
  ) {}

  async finalize(
    handles: AcpPromptFinalizationHandles,
    outcome: AcpPromptFinalizationOutcome
  ): Promise<PromptResponse> {
    let artifactPublished = false
    let artifactRetryAttempted = false
    let skillOutcome: TurnSkillOutcome = 'failed'
    let observedStop: ObservedPromptStop | undefined
    const sessionId = handles.sessionId
    const { context, interaction, interactions, permission } = handles
    const eventIdentity = handles.promptMessageId
      ? { promptMessageId: handles.promptMessageId }
      : {}
    const interactionCurrent = (): boolean => interactions.current(sessionId) === interaction
    const logFields = (data: LogFields): LogFields => ({ sessionId, ...data })
    const clearPermission = (): void => permission.clearCorrelationsForSession(sessionId)
    const safeLog = (level: LogLevel, message: string, data: LogFields): void => {
      try {
        log[level](message, logFields(data))
      } catch {
        // Logging must not replace the outcome being handled.
      }
    }
    const safeCleanup = (message: string, action: () => void): void => {
      try {
        action()
      } catch (error) {
        safeLog('error', message, errorLogFields(error))
      }
    }
    const emitArtifact = async (): Promise<void> => {
      await handles.emitArtifact(() => (artifactPublished = true))
      artifactPublished = true
    }
    const retryArtifact = async (): Promise<void> => {
      artifactRetryAttempted = true
      try {
        await emitArtifact()
      } catch (error) {
        safeLog('error', 'artifact emit after prompt failure failed', errorLogFields(error))
      }
    }
    const captureTerminalWindow = (
      termination: AcpTerminalContextWindow['termination']
    ): AcpTerminalContextWindow | undefined => {
      const contextWindow = this.options.captureContextUsage?.(sessionId)
      if (!contextWindow) return undefined
      return { termination, contextWindow, source: 'provider-response' }
    }
    const publishObservedStop = (): boolean => {
      if (!observedStop) return false
      const terminal = interactions.settle(interaction, {
        ...(observedStop.turnUsage ? { turnUsage: observedStop.turnUsage } : {}),
        ...(observedStop.modelTurnCount === undefined
          ? {}
          : { modelTurnCount: observedStop.modelTurnCount })
      })
      if (!terminal) return false
      const terminalWindow = captureTerminalWindow({
        kind: 'stop',
        stopReason: observedStop.response.stopReason
      })
      handles.pushEvent({
        kind: 'stop',
        level: 'info',
        sessionId,
        ...eventIdentity,
        timestamp: terminal.timestamp,
        title: 'Prompt stopped',
        text: observedStop.response.stopReason,
        turnUsage: terminal.turnUsage,
        ...(terminalWindow ? { terminalContextWindow: terminalWindow } : {}),
        raw: observedStop.response
      })
      // The turn's token usage used to exist only in the session document, which made "reconcile usage
      // against the logs" impossible: there was no second source to reconcile against (measured
      // 2026-10-26 — zero token fields anywhere in main.log). One line here creates that source, so the
      // document and the log can be compared for the same turn.
      if (terminal.turnUsage) {
        log.info('prompt usage', {
          sessionId,
          ...terminal.turnUsage
        })
      }
      return true
    }
    try {
      if (outcome.kind === 'failed') {
        // A user-initiated stop/cancel already aborts the interaction (cancelPrompt →
        // abortController.abort()). Some agent CLIs (Claude Code 2.1.220) respond to an
        // interrupt with an internal error (e.g. `ede_diagnostic result_type=user
        // stop_reason=tool_use`) instead of a clean `cancelled` stop — surfacing that as a
        // failure leaves the session in an error state and the user "cannot continue". Treat
        // a failure on an already-aborted interaction as a normal cancellation.
        if (interactions.isCancellationAccepted(interaction)) {
          skillOutcome = 'cancelled'
          const response: PromptResponse = { stopReason: 'cancelled' }
          observedStop = { response }
          if (!interactions.captureTerminal(interaction, 'cancelled')) return response
          handles.emitUserMessage()
          await emitArtifact()
          safeLog('info', 'prompt cancelled after user interruption', {})
          context?.fail()
          publishObservedStop()
          return response
        }
        throw outcome.error
      }
      if (outcome.kind === 'superseded') return outcome.response
      if (outcome.kind === 'not-dispatched') {
        skillOutcome = 'cancelled'
        const response: PromptResponse = { stopReason: 'cancelled' }
        observedStop = { response }
        if (!interactions.captureTerminal(interaction, 'cancelled')) return response
        handles.emitUserMessage()
        await emitArtifact()
        safeLog('info', 'prompt stopped', { stopReason: response.stopReason })
        context?.fail()
        publishObservedStop()
        return response
      }
      const { response, facts } = outcome
      skillOutcome = response.stopReason === 'cancelled' ? 'cancelled' : 'completed'
      observedStop = {
        response,
        ...(facts.turnUsage ? { turnUsage: facts.turnUsage } : {}),
        ...(facts.modelTurnCount === undefined ? {} : { modelTurnCount: facts.modelTurnCount })
      }
      if (facts.contextUsedTokens !== undefined) handles.recordContextUsed(facts.contextUsedTokens)
      if (context?.complete()) handles.emitState()
      // Publishing the turn's artifacts is a post-processing step, not part of the answer: when it
      // fails the answer the agent already produced is still the result of this turn. Before this,
      // one fabricated `.pdf` (a web page saved under a `.pdf` name, bytes without a `%PDF-`
      // header) threw here and the whole prompt came back as an error — the user saw a failure and
      // lost the completed answer. The failure stays visible as a warning event so the artifact is
      // never silently missing, but it no longer reclassifies a finished turn.
      try {
        await emitArtifact()
      } catch (error) {
        // A callback that failed AFTER the artifact was appended is a different failure and keeps its
        // old meaning: it must not be replayed or hidden.
        if (artifactPublished) throw error
        safeLog('warn', 'artifact emission failed after a completed turn', errorLogFields(error))
        // One retry: the usual cause is transient (a pending-file write losing a race), and the old
        // path retried too — before this it retried and then still failed the whole turn.
        try {
          await emitArtifact()
        } catch (retryError) {
          if (artifactPublished) throw retryError
          safeLog('warn', 'artifact emission retry failed', errorLogFields(retryError))
          handles.pushEvent({
            kind: 'error',
            level: 'warning',
            sessionId,
            ...eventIdentity,
            timestamp: Date.now(),
            title: 'Artifact not published',
            text: handles.errorMessage(retryError)
          })
        }
      }
      safeLog('info', 'prompt stopped', { stopReason: response.stopReason })
      // A refusal ends the turn WITHOUT producing an answer. It used to leave only an info-level "Prompt
      // stopped" row, so a reader who never opens the activity list saw a prompt that did nothing —
      // measured 2026-10-29: three attempts in a row ended with `stopReason: refusal` and the surface
      // showed no result at all. A refusal is an outcome the reader must see, stated in words, because
      // the remedy is on their side (switch backend / rephrase) and nothing else in the UI says so.
      // `publishObservedStop` settles the interaction and emits the stop row; the refusal note rides AFTER
      // it so the timeline reads "stopped (refusal)" and then the reason, without settling twice.
      const publishedStop = publishObservedStop()
      if (publishedStop && response.stopReason === 'refusal') {
        // The measured incident carried no reason beyond the stop reason itself: the runtime connected,
        // created the session, then answered the prompt with `refusal` and nothing else. Anything a
        // runtime DOES attach lives on the raw response, so it is logged and kept on the event — the
        // next occurrence is diagnosable without re-running the incident.
        safeLog('warn', 'prompt refused by the runtime', { response })
        handles.pushEvent({
          kind: 'error',
          level: 'error',
          sessionId,
          ...eventIdentity,
          timestamp: Date.now(),
          title: 'Prompt refused by the runtime',
          text: 'The runtime refused this prompt and produced no answer. Switching the agent backend or rephrasing the request is what changes the outcome — retrying it unchanged will be refused again.',
          raw: response
        })
      }
      try {
        await handles.autoCompactIfNeeded()
      } catch (error) {
        safeLog('warn', 'automatic context compaction failed', errorLogFields(error))
      }
      return response
    } catch (error) {
      if (observedStop) {
        context?.complete()
        if (!artifactPublished) await retryArtifact()
        if (publishObservedStop()) {
          safeLog('warn', 'prompt terminal finalization failed', errorLogFields(error))
        }
        throw error
      }
      if (!interactionCurrent()) {
        context?.supersede()
        throw error
      }
      if (!interactions.captureTerminal(interaction, 'error')) throw error
      context?.fail()
      safeCleanup('skill activity cleanup failed', handles.failPendingSkillActivities)
      safeLog('error', 'prompt failed', errorLogFields(error))
      const text = describePromptError(error, { model: handles.model })
      const providerRejected = isProviderPromptError(error)
      const recoverable =
        isMediaOverflowError(text) ||
        isMediaOverflowError(handles.errorMessage(error)) ||
        isMediaOverflowError(handles.errorKind(error))
          ? 'context-overflow'
          : providerRejected
            ? 'provider-unreachable'
            : undefined
      const terminal = interactions.settle(interaction, {})
      if (!terminal) throw error
      const terminalWindow = captureTerminalWindow({ kind: 'error' })
      handles.pushEvent({
        kind: 'error',
        level: 'error',
        recoverable,
        providerError: providerRejected,
        sessionId,
        ...eventIdentity,
        timestamp: terminal.timestamp,
        title: ACP_PROMPT_FAILED_EVENT_TITLE,
        text,
        ...(terminalWindow ? { terminalContextWindow: terminalWindow } : {})
      })
      throw error
    } finally {
      safeCleanup('prompt preparation cleanup failed', () => handles.prepared?.close())
      if (!artifactPublished && !artifactRetryAttempted) await retryArtifact()
      try {
        await handles.disposeArtifact()
      } catch (error) {
        safeCleanup('Artifact cleanup event failed', () =>
          handles.pushEvent({
            kind: 'error',
            level: 'error',
            sessionId,
            ...eventIdentity,
            title: 'Artifact cleanup failed',
            text: handles.errorMessage(error)
          })
        )
      }
      const ownsInteraction = interactionCurrent()
      if (ownsInteraction) {
        safeCleanup('interaction pre-release failed', handles.beforeInteractionRelease)
        safeCleanup('permission cleanup failed', clearPermission)
      }
      safeCleanup('context cleanup failed', () => context?.supersede())
      safeCleanup('interaction cleanup failed', () => interactions.release(interaction))
      if (ownsInteraction) {
        try {
          await handles.afterInteractionRelease()
        } catch (error) {
          safeLog('error', 'interaction post-release failed', errorLogFields(error))
        }
        safeCleanup('prompt-end callback failed', handles.onPromptEnded)
      }
      safeCleanup('emitState after prompt turn failed', handles.emitState)
      safeCleanup('prompt skill cleanup failed', () => handles.skill.close(skillOutcome))
      if (handles.skill.reloadDecision.kind === 'continue')
        safeCleanup('activity callback failed', handles.generationActivityChanged)
    }
  }
}
