import type { AcpPromptRequest } from '../../shared/acp'
import { answerLanguageDirective } from '../../shared/answer-language'
import { turnLocationDirective } from '../../shared/turn-location'
import { readFile } from 'node:fs/promises'
import type { ArtifactTurnHandle } from './artifact-turn-owner'
import { AcpContextCompactionWorkflow } from './context-compaction-workflow'
import { touchTurnSilenceWatchdog } from './turn-silence-watchdog'
import { createInputNoticeResolver } from './input-notice'
import { structureMeasurementNotice, structureSelectionNotice } from './structure-context'
import { createLogger, errorLogFields } from '../logger'
import { normalizeStructureSelectionLabel } from '../../shared/structure-selection-label'
import { AcpPromptPreparationOwner, type SelectBridgeSkills } from './prompt-preparation-owner'
import {
  AcpPromptTurnWorkflow,
  type AcpPromptTurnPlanWorkflow,
  type AcpPromptTurnWorkflowOptions
} from './prompt-turn-workflow'
import type { AcpRuntimeOptions } from './runtime'
import type { AcpRuntimeBaseOwners } from './runtime-base-composition'
import type { AcpRuntimeSessionOwners } from './runtime-session-composition'
import type { AcpSettingsCapabilities } from '../settings/service-capabilities'
import { runFunctionModelSkillSelection } from '../settings/function-model-skill-selection'
import {
  inferArtifactMimeType,
  isTextArtifactPath,
  scanWorkspaceForReconciliation
} from '../artifacts/workspace-reconciliation'

type AcpRuntimePromptReloadHost = Readonly<{
  disconnect: AcpPromptTurnWorkflowOptions['disconnectForReload']
  resume: AcpPromptTurnWorkflowOptions['resumeAfterReload']
}>

type AcpRuntimePromptHost = Readonly<{
  plan: AcpPromptTurnPlanWorkflow
  reload: AcpRuntimePromptReloadHost
}>

const log = createLogger('acp')

const errorMessage = (error: unknown): string => {
  try {
    const raw = error instanceof Error ? (error as { message?: unknown }).message : error
    return typeof raw === 'string' ? raw : String(raw)
  } catch {
    return 'unknown error'
  }
}

const acpErrorKind = (error: unknown): string | undefined => {
  try {
    const data = (error as { data?: unknown } | null)?.data
    const kind = (data as { errorKind?: unknown } | null | undefined)?.errorKind
    return typeof kind === 'string' ? kind : undefined
  } catch {
    return undefined
  }
}

const safeLogError = (message: string, error: unknown): void => {
  try {
    log.error(message, errorLogFields(error))
  } catch {
    // Prompt projection and the original provider outcome take precedence over diagnostics.
  }
}

// Composes the complete Prompt workflow around authoritative Base and Session owners. The host is
// limited to Plan application policy and public reload re-entry; constructors never invoke it.
/* eslint-disable @typescript-eslint/explicit-function-return-type */
type SkillSelectionFunctionModels = Pick<
  AcpSettingsCapabilities,
  'recordFunctionModelEvent' | 'resolveFunctionModelTarget'
>

/**
 * Skill selection is one of the app's narrow model calls, so it honours the function-level slot: the
 * configured model answers, or the built-in path runs — and either way the trail records which happened,
 * because "the model I configured was not used" has to be answerable rather than merely invisible.
 *
 * Exported and dependency-injected so the wiring itself is testable: the branch that decides between the
 * configured model and the built-in path is exactly where a silent fallback would hide.
 */
// Named so the failure the bridge swallowed reaches the recorder with its cause intact.
const BRIDGE_SELECTION_FAILED = 'bridge-skill-selection-failed'
const BRIDGE_SELECTION_NOT_ATTEMPTED = 'bridge-skill-selection-not-attempted'

export const createSkillSelectionBridge = ({
  functionModels,
  select,
  skillSelectionOutcome
}: {
  functionModels?: SkillSelectionFunctionModels
  select: (
    text: string,
    catalog: Parameters<SelectBridgeSkills>[1],
    signal?: AbortSignal,
    targetOverride?: Parameters<SelectBridgeSkills>[3]
    // Undefined is an honest answer here: the connection owner has no lane to a bridge at all when the
    // session is not connected, and that is the built-in path, not an error.
  ) => Promise<Awaited<ReturnType<SelectBridgeSkills>> | undefined>
  /**
   * What the last call actually did. Without it a failed call and an answered-but-empty one are the same
   * empty list, and the trail would record the first as "the configured model answered" — a claim about a
   * call that never succeeded. Absent ⇒ nothing extra is claimed (the value is still returned).
   */
  skillSelectionOutcome?: () => 'answered' | 'failed' | 'skipped' | undefined
}): SelectBridgeSkills => {
  const builtIn = async (
    text: string,
    catalog: Parameters<SelectBridgeSkills>[1],
    signal?: AbortSignal
  ): Promise<Awaited<ReturnType<SelectBridgeSkills>>> => (await select(text, catalog, signal)) ?? []

  return async (text, catalog, signal) => {
    // The branch itself lives in runFunctionModelSkillSelection so the settings surface's on-demand probe
    // executes the SAME decision instead of a near-copy of it: the probe's whole purpose is to say what a
    // turn would do.
    const { value } = await runFunctionModelSkillSelection({
      functionId: 'skill-selection',
      host: functionModels,
      builtIn: () => builtIn(text, catalog, signal),
      // The call is made, and then what it did is read back: throwing here is how a failure reaches the
      // recorder. The bridge still swallows its own error (a turn must never break on a selector) — this only
      // stops that swallow from being reported as an answer.
      runWithModel: async (target) => {
        const selected = await select(text, catalog, signal, target)
        const outcome = skillSelectionOutcome?.()
        if (outcome === 'failed') throw new Error(BRIDGE_SELECTION_FAILED)
        if (outcome === 'skipped') throw new Error(BRIDGE_SELECTION_NOT_ATTEMPTED)

        return selected ?? []
      },
      classifyRunFailure: (error) =>
        error instanceof Error && error.message === BRIDGE_SELECTION_NOT_ATTEMPTED
          ? 'call-not-attempted'
          : 'call-failed'
    })

    return value
  }
}

const composeAcpRuntimePromptOwners = (
  options: AcpRuntimeOptions,
  base: AcpRuntimeBaseOwners,
  session: AcpRuntimeSessionOwners,
  host: AcpRuntimePromptHost
) => {
  const callbacks = options.callbacks ?? {}
  const activeSession = (sessionId: string) =>
    session.sessionRegistry.lookup(sessionId)?.attachment?.session
  const currentFramework = () => base.backendGeneration.current.framework
  const projectName = (sessionId: string): string =>
    session.sessionEnvironment.projectName(sessionId)
  // The session's working directory, which is what a relative input path in the task is resolved against.
  const sessionCwd = (sessionId: string): string | undefined =>
    session.sessionRegistry.lookup(sessionId)?.aggregate.snapshot().cwd
  const inputNoticeResolver = createInputNoticeResolver()
  const emitState = (): void => session.publication.emitState()
  const diagnosticContext = () => ({
    framework: currentFramework().id,
    generation: base.connectionResources.epoch,
    status: base.snapshotOwner.status
  })
  const emitSkillActivities = (
    sessionId: string,
    promptTurn: number,
    inputs: ReadonlyArray<{ name: string }>,
    status: 'in_progress' | 'completed' | 'failed'
  ): void => {
    for (const [index, { name }] of inputs.entries()) {
      session.publication.pushEvent({
        kind: 'tool',
        level: status === 'failed' ? 'error' : 'info',
        sessionId,
        toolCallId: `purescience-skill-${promptTurn}-${index}`,
        providerToolName: 'skill',
        title: `Loaded skill: ${name}`,
        status
      })
    }
  }
  const openArtifact = async (
    sessionId: string,
    provenanceContext: AcpPromptRequest['provenanceContext']
  ): Promise<ArtifactTurnHandle | undefined> => {
    if (!base.artifactTurns) return undefined
    turnOpenedAtMs.set(sessionId, Date.now())
    return base.artifactTurns.open({
      appSessionId: sessionId,
      artifactStorageSessionId:
        base.sessionCapabilities.artifactRoutingIdFor(sessionId) ?? sessionId,
      projectId: projectName(sessionId),
      agentName: currentFramework().displayName,
      provenanceContext
    })
  }
  // 一轮对话开始时记下时刻：工作区对账只捡「这一轮里改过的」文件，用整场会话的开始时间会把
  // 上一轮的文件反复登记成新版本。
  const turnOpenedAtMs = new Map<string, number>()
  /**
   * 把框架自己写在工作区里的文件捡回产物账。
   *
   * 为什么要做：应用只给经过托管写入通道的文件建版本。一个框架用自己的 shell 或自己的 Write 工具
   * 写文件时，工作区里是真文件、账上一片空白 —— 实测 hermes 会话 226 条消息、工作区 12,059 个文件、
   * 产物 0 条；deepseek-harness 1,257 条消息、39 个文件、产物 0 条。用户读到的就是「什么也没做」。
   *
   * 登记必须走同一套写入通道（provenance 定位符、校验和、执行快照），并且**标明来源**：
   * `kind: 'workspace-adopted'` 表示「这些文件不是工具写进产物库的，是运行结束后从工作区回收的」。
   * 它不该被当成已验证产物 —— 定级与审查仍按原规则，不许因为「有文件了」就翻绿。
   */
  const adoptWorkspaceOutputs = async (sessionId: string): Promise<void> => {
    const turns = base.artifactTurns
    if (!turns) return
    const cwd = sessionCwd(sessionId)
    const sinceMs = turnOpenedAtMs.get(sessionId)
    if (!cwd || sinceMs === undefined) return

    const scan = await scanWorkspaceForReconciliation({ cwd, sinceMs })
    for (const candidate of scan.candidates) {
      let content: string
      let encoding: 'utf8' | 'base64'
      try {
        const bytes = await readFile(candidate.path)
        if (isTextArtifactPath(candidate.path)) {
          content = bytes.toString('utf8')
          encoding = 'utf8'
        } else {
          content = bytes.toString('base64')
          encoding = 'base64'
        }
      } catch {
        // 读不出来的文件不登记，也不静默：跳过就是跳过，报告里由 scan.skipped.unreadable 记着。
        continue
      }
      await turns.writeForActiveTurn(sessionId, {
        filename: candidate.filename,
        content,
        mimeType: inferArtifactMimeType(candidate.path),
        encoding,
        kind: 'workspace-adopted'
      })
    }
    if (scan.candidates.length > 0) {
      console.info('[artifacts] adopted workspace outputs for this turn', {
        sessionId,
        adopted: scan.candidates.length,
        skipped: scan.skipped,
        truncated: scan.truncated
      })
    }
  }
  const publishArtifact = async (
    sessionId: string,
    artifact: ArtifactTurnHandle | undefined,
    onPublished?: () => void
  ): Promise<void> => {
    if (!artifact || !base.artifactTurns) return
    // 先对账再封账：封账之后这个 turn 不再接受写入。
    await adoptWorkspaceOutputs(sessionId)
    const publication = await base.artifactTurns.finalize(artifact)
    if (!publication) return
    session.publication.pushEvent(
      {
        kind: 'artifact',
        level: 'info',
        sessionId,
        title: 'Generated files',
        runId: publication.runId,
        promptMessageId: publication.promptMessageId,
        artifactSessionId: publication.artifactStorageSessionId,
        artifactClaimId: publication.artifactClaimId,
        artifacts: publication.artifacts
      },
      onPublished
    )
  }
  const disposeArtifact = async (artifact: ArtifactTurnHandle | undefined): Promise<void> => {
    if (artifact) await base.artifactTurns?.dispose(artifact)
  }

  const promptPreparation = new AcpPromptPreparationOwner({
    promptContent: base.promptContentOwner,
    presentation: base.sessionPresentationPolicy,
    contextUsage: base.contextUsageTracker,
    selectBridgeSkills: createSkillSelectionBridge({
      ...(options.functionModels ? { functionModels: options.functionModels } : {}),
      select: (text, catalog, signal, targetOverride) =>
        base.connectionResources.selectBridgeSkills(text, catalog, signal, targetOverride),
      // Read back after the call so a failure is not recorded as an answer.
      skillSelectionOutcome: () => base.connectionResources.bridgeSkillSelectionOutcome()
    }),
    authorizeReferencedUploads: options.skillImport?.authorizeReferencedUploads,
    imageInputCompatibility: options.imageInputCompatibility,
    ...(options.capabilityGate
      ? {
          capabilityGate: (request) =>
            options.capabilityGate!({
              sessionId:
                session.sessionRegistry.resolveAppSessionId(request.sessionId) ?? request.sessionId,
              referenced: request.forcedSkillIds ?? []
            })
        }
      : {}),
    ...(options.answerLanguage
      ? {
          // Read per turn from settings rather than captured once, so a language switch applies to the
          // next turn of an already-open session. The directive returns null for a tag outside the nine
          // shipped languages, which leaves that turn byte-identical to the pre-seam behaviour.
          languageNotice: async () => answerLanguageDirective(await options.answerLanguage!())
        }
      : {}),
    // Unconditional: the file-location notice does not depend on any setting, only on where this session
    // runs. Read per turn, because a session's working directory is what a relative path resolves against.
    locationNotice: async (request) => turnLocationDirective(sessionCwd(request.sessionId)),
    ...(options.capabilityGaps
      ? {
          // The runtime speaks in ACP session ids; the session store speaks in app session ids. Resolve
          // before asking, or every lookup misses and the notice silently never arrives (observed once).
          capabilityNotice: (request) =>
            options.capabilityGaps!(
              session.sessionRegistry.resolveAppSessionId(request.sessionId) ?? request.sessionId
            )
        }
      : {}),
    inputNotice: (request) =>
      inputNoticeResolver.forTurn(request.text ?? '', sessionCwd(request.sessionId)),
    // D2: the region the user has selected in the structure viewer, when the turn carries one.
    // These two callbacks run exactly once per prepared prompt, so the evidence recording rides here.
    // The recorder is injected by the assembly and is best-effort by construction (see the journal).
    selectionNotice: (request) => {
      if (request.structureSelection) {
        // 这条路径是静默的（录制永不影响回合）：没有这一行，「录制没落盘」与「选择根本没到」在日志里
        // 完全同形，而两者的修法相反。字段到达却没有录制器时**具名告警**，不静默。
        if (!options.onStructureObservation) {
          log.warn('structure observation: a selection arrived but no recorder is wired', {
            sessionId: request.sessionId
          })
        }
        // 名字与区域一样是渲染层送来的不信输入：规范化一次再落盘（截断/折行/中和尖括号都在那一层）。
        const label = normalizeStructureSelectionLabel(request.structureSelectionLabel)
        options.onStructureObservation?.({
          sessionId: request.sessionId,
          recordedAt: new Date().toISOString(),
          kind: 'selection',
          selection: request.structureSelection,
          ...(label ? { label } : {})
        })
      }
      return structureSelectionNotice(request)
    },
    // D3: the distance/angle the user measured, when the turn carries one.
    measurementNotice: (request) => {
      if (request.structureMeasurement) {
        if (!options.onStructureObservation) {
          log.warn('structure observation: a measurement arrived but no recorder is wired', {
            sessionId: request.sessionId
          })
        }
        options.onStructureObservation?.({
          sessionId: request.sessionId,
          recordedAt: new Date().toISOString(),
          kind: 'measurement',
          measurement: request.structureMeasurement
        })
      }
      return structureMeasurementNotice(request)
    },
    ...(options.notebook
      ? {
          notebook: {
            peekHandoffContext: options.notebook.peekHandoffContext,
            registerTurnInputs: options.notebook.registerTurnInputs
          }
        }
      : {}),
    emitState
  })
  const contextCompactionWorkflow = new AcpContextCompactionWorkflow({
    sessions: { activeSession, currentFramework },
    interactions: base.sessionInteractions,
    context: base.contextUsageTracker,
    promptContent: base.promptContentOwner,
    contextEstimateInput: (sessionId) =>
      session.contextUsagePolicy.resolve(sessionId).estimateInput,
    selectedContextWindow: (sessionId) =>
      session.contextUsagePolicy.resolve(sessionId).selectedWindow,
    routeHiddenNotification: (notification, sessionId) =>
      session.sessionUpdateProjector.route(notification, {
        appSessionId: sessionId,
        visible: false,
        emitState: () => {
          try {
            emitState()
          } catch (error) {
            safeLogError('compaction state callback failed', error)
          }
        }
      }),
    pushEvent: (event) => session.publication.pushEvent(event),
    emitState,
    errorMessage,
    onCompacted: options.contextSummaryCapture
      ? (input) => options.contextSummaryCapture?.(input)
      : undefined
  })
  const promptTurnWorkflow = new AcpPromptTurnWorkflow({
    registry: session.sessionRegistry,
    interactions: base.sessionInteractions,
    skills: base.turnSkills,
    preparation: promptPreparation,
    executor: base.providerPromptExecutor,
    contextUsage: base.contextUsageTracker,
    providerReconnectPending: () => base.connectionTransitions.providerReconnectPending,
    finalizer: base.promptOutcomeFinalizer,
    permission: session.permissionContext,
    environment: {
      backend: () => base.backendGeneration.current,
      tooling: () => session.sessionEnvironment.toolingAvailability(),
      bridgeSkillsAvailable: () => base.connectionResources.bridgeSkillsAvailable,
      skillImportEnabled: () => base.sessionCapabilities.isSkillImportEnabled(),
      contextEstimateInput: (sessionId) =>
        session.contextUsagePolicy.resolve(sessionId).estimateInput,
      selectedContextWindow: (sessionId) =>
        session.contextUsagePolicy.resolve(sessionId).selectedWindow,
      emitSkillActivities,
      onSkillImportAttachmentEligible: callbacks.onSkillImportAttachmentEligible,
      onProviderPromptAccepted: callbacks.onProviderPromptAccepted,
      routeNotification: (notification, sessionId) => {
        // Every inbound provider notification proves the turn is still alive: it is the only signal that
        // resets the silence watchdog (see turn-silence-watchdog). Routed before projection so a throwing
        // projector cannot hide the liveness of the event itself.
        touchTurnSilenceWatchdog(sessionId)
        return session.sessionUpdateProjector.route(notification, { appSessionId: sessionId })
      },
      diagnosticContext,
      pushUserMessage: ({ sessionId, promptMessageId, text }) =>
        session.publication.pushEvent({
          kind: 'message',
          level: 'info',
          sessionId,
          // App-routed prompts (for example an Auditor correction) do not already exist in the
          // renderer store. Reuse the provenance id so the durable graph and Artifact claim share
          // one Prompt owner instead of inventing two identities for the same turn.
          ...(promptMessageId ? { promptMessageId, messageId: promptMessageId } : {}),
          role: 'user',
          text
        })
    },
    artifacts: {
      open: openArtifact,
      promptMessageIdFor: (sessionId) => base.artifactTurns?.promptMessageIdFor(sessionId),
      publish: publishArtifact,
      dispose: disposeArtifact
    },
    plan: host.plan,
    finalization: {
      errorMessage,
      errorKind: acpErrorKind,
      pushEvent: (event) => session.publication.pushEvent(event),
      onPromptEnded: (sessionId, turnToken) => callbacks.onPromptEnded?.(sessionId, turnToken),
      generationActivityChanged: base.notifyGenerationActivityChanged,
      autoCompact: (sessionId, active, interaction) =>
        contextCompactionWorkflow.compactAutomatic({
          sessionId,
          session: active,
          interaction
        })
    },
    currentCwd: () => base.snapshotOwner.cwd,
    resolveProjectName: projectName,
    disconnectForReload: host.reload.disconnect,
    resumeAfterReload: host.reload.resume,
    recordAdmittedPrompt: (request) => base.handoffContinuity.recordAdmittedPrompt(request),
    onPromptStarted: (sessionId, turnToken, promptAttemptId) =>
      callbacks.onPromptStarted?.(sessionId, turnToken, promptAttemptId),
    emitState
  })

  return Object.freeze({ contextCompactionWorkflow, promptTurnWorkflow })
}
/* eslint-enable @typescript-eslint/explicit-function-return-type */

type AcpRuntimePromptOwners = ReturnType<typeof composeAcpRuntimePromptOwners>

export { composeAcpRuntimePromptOwners }
export type { AcpRuntimePromptHost, AcpRuntimePromptOwners }
