import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { app } from 'electron'

import type {
  AcpPermissionRequest,
  AcpPromptRequest,
  AcpRuntimeEvent,
  AcpStateSnapshot
} from '../../shared/acp'
import { createImageGenerationHandler } from '../connectors/image-generation-preview'
import type { GeneratedImages } from '../agent-runtime/tools'

import { DEFAULT_ARTIFACT_PROJECT_NAME } from '../../shared/artifacts'
import { ELICITATION_CHANNEL_REQUEST } from '../../shared/elicitation'
import {
  filterSpecialistConnectorSkills,
  resolveEffectiveSpecialistSkills
} from '../../shared/specialist'
import type { ArtifactProvenanceRepository } from '../artifacts/provenance-repository'
import { ArtifactRepository } from '../artifacts/repository'
import type { ArtifactRunRegistry } from '../artifacts/run-registry'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { createLogger, errorLogFields } from '../logger'
import { envPrefix, pythonBin, runtimeRoot, DEFAULT_PY_ENV } from '../notebook/runtime-paths'
import { AcpSessionPresentationPolicy } from './session-presentation-policy'
import { NotebookLocalRpcServer } from '../notebook/local-rpc-server'
import type { NotebookHandoffContext } from '../notebook/runtime-service'
import {
  runTaskNotificationInBackground,
  type TaskNotificationService
} from '../notifications/task-notifications'
import type { NotificationInboxController } from '../notifications/notification-inbox-controller'
import type { FolderGrantsService } from '../folder-grants'
import type { PermissionGrantRegistry } from '../permission-grants/registry'
import { chemistryToolsEnabled } from '../chemistry/tools-switch'
import { broadcastToRenderers } from '../renderer-broadcast'
import type { AcpSettingsCapabilities } from '../settings/service-capabilities'
import { createBuiltinPlanSeam } from './builtin-plan-seam'
import {
  createEvidenceLedgerSummarizer,
  EVIDENCE_LEDGER_SUMMARIZE_TIMEOUT_MS
} from './builtin-evidence-ledger'
import { resolvePureBioRuntime } from '../agent-runtime/installed-runtime'
import { refreshOutdatedPureBioRuntime } from '../agent-runtime/purebio-runtime-refresh'
import { getRuntimeRoot } from '../notebook/repository'
import { resolveVerifyCommand } from '../agent-runtime/workspace-verify'
import { createBuiltinCheckpointStores } from './builtin-checkpoints'
import { createBuiltinConversations } from './builtin-conversations'
import { createBuiltinWebFetcher } from './builtin-web-fetch'
import {
  createScientificConnectorHub,
  openBuiltinKnowledgeBridge
} from './builtin-capability-bridge'
import { openBuiltinChemistryBridge, openBuiltinNotebookBridge } from './builtin-notebook-bridge'
import type { BuiltinToolBridge } from './builtin-notebook-bridge'
import {
  createScopedWorkspaceGate,
  describeBuiltinApproval,
  shouldUseBuiltinRuntime,
  TOOL_KIND_FOR_CAPABILITY
} from './builtin-runtime-routing'
import {
  buildSpecialistIdentityAppend,
  buildSpecialistIdentityPrefix
} from '../specialist/identity'
import type { ProfileService } from '../specialist/service'
import { resolveConfigRoot, resolveDataRoot } from '../storage-root'
import type { UploadRepository } from '../uploads/repository'
import type { SessionPersistenceCoordinator } from '../session-persistence/coordinator'
import { ElicitationBroker } from '../elicitation-broker'
import { createBoundedEventAdmission } from '../event-admission'
import { createStateSnapshotEventsTrimmer } from './state-snapshot-events'
import { AgentMcpHttpHost } from './mcp-http-host'
import { projectRegistrySessionGrants } from './permission-broker'
import { AcpRuntime, type AcpRuntimeCallbacks, type AcpRuntimeOptions } from './runtime'
import { recordStructureObservation } from '../structure/structure-observation-journal'
import { composeAcpRuntimeBaseOwners } from './runtime-base-composition'
import { AcpRuntimeCoordinator } from './runtime-coordinator'
import { composeAcpRuntimeSessionOwners } from './runtime-session-composition'
import { RestrictedInferenceRunner } from './restricted-inference-runner'
import { ImageInputCompatibilityOwner } from './image-input-compatibility-owner'
import { VisionEvidenceRepository } from '../vision/vision-evidence-repository'
import { getProjectDbClient } from '../projects/prisma-client'
import { createSnapshotRateProbe } from '../diagnostics/snapshot-rate-probe'

// The connector handler answers with `unknown` (it is also handed straight to the renderer). The
// built-in agent's tool needs the named shape, so it is narrowed here once, with a refusal instead of a
// cast: if the handler ever stops returning artifacts, the tool says so rather than reporting "saved
// undefined".
const withGeneratedImages = async (
  pending: Promise<unknown>,
  tool: string
): Promise<GeneratedImages> => {
  const value = (await pending) as {
    images?: Array<{ artifact_id?: unknown; filename?: unknown; mime_type?: unknown }>
    model?: unknown
    revised_prompt?: unknown
  }
  const images = (value?.images ?? []).flatMap((image) =>
    typeof image.artifact_id === 'string' && typeof image.filename === 'string'
      ? [
          {
            artifact_id: image.artifact_id,
            filename: image.filename,
            mime_type: typeof image.mime_type === 'string' ? image.mime_type : 'image/png'
          }
        ]
      : []
  )
  if (images.length === 0) {
    throw new Error(`${tool} returned no artifacts to attach`)
  }
  return {
    images,
    ...(typeof value.model === 'string' ? { model: value.model } : {}),
    ...(typeof value.revised_prompt === 'string' ? { revised_prompt: value.revised_prompt } : {})
  }
}

const log = createLogger('acp')

// Process-wide: the coordinator is replaced when the agent backend changes generation, and a per-instance
// probe would restart its window on every switch — exactly when the emission rate is interesting. One
// counter per process also keeps two live generations from being billed to different windows.
const snapshotRateProbe = createSnapshotRateProbe({ log: createLogger('diagnostics') })

type AcpRuntimeArtifacts = {
  repository: ArtifactRepository
  runRegistry: ArtifactRunRegistry
  provenanceRepository?: Pick<
    ArtifactProvenanceRepository,
    'listRunVersions' | 'writeAppGeneratedVersion'
  > &
    Partial<Pick<ArtifactProvenanceRepository, 'resolveVersionContent'>>
}

type AcpRuntimeCompositionOptions = AcpRuntimeArtifacts & {
  mcpEntryPath: string
  uploadRepository: UploadRepository
  notebookRpcServer: NotebookLocalRpcServer
  peekNotebookHandoffContext?: (sessionId: string) => NotebookHandoffContext | undefined
  authorizeSkillImportReferencedUploads: (
    projectId: string,
    sessionId: string,
    paths: string[]
  ) => Promise<() => void>
  settingsService: AcpSettingsCapabilities
  // Function-level model slots. Declared here so the value the app passes in is actually forwarded to the
  // runtime: it used to be dropped (the composition type did not name it), which left the turn path's
  // skill-selection bridge without a host — the configured model was never consulted there and nothing was
  // recorded, i.e. a settings switch that changed nothing.
  // Named here for the same reason as functionModels below: a value the app passes must be forwarded,
  // or the per-turn capability gaps silently never reach the runtime.
  capabilityGaps?: AcpRuntimeOptions['capabilityGaps']
  // Same reason as capabilityGaps: a value the app passes must be forwarded, or the answer-language
  // instruction is silently dropped and the model keeps drifting between languages.
  answerLanguage?: AcpRuntimeOptions['answerLanguage']
  capabilityGate?: AcpRuntimeOptions['capabilityGate']
  functionModels?: AcpRuntimeOptions['functionModels']
  permissionGrantRegistry?: PermissionGrantRegistry
  initializationBarrier?: Promise<unknown>
  taskNotifications?: TaskNotificationService
  // Backend-owned message center: terminal task outcomes and blocking permission requests are
  // recorded here so desktop and Web clients share one notification inbox.
  notificationInbox?: Pick<NotificationInboxController, 'record'>
  // User-linked folder grants (`@path/to/folder`) injected into the file-reference resolver.
  folderGrants?: Pick<FolderGrantsService, 'resolveRoot'>
  onSessionTurnStarted?: (sessionId: string, turnToken: string) => void
  onSessionTurnEnded?: (sessionId: string, turnToken: string) => void
  onSkillImportAttachmentEligible?: (
    sessionId: string,
    turnToken: string,
    attachmentUri: string
  ) => void
  onSessionCancellationRequested?: (sessionId: string) => void
  onSessionUnavailable?: (sessionId: string) => void
  onAllSessionsCancellationRequested?: () => void
  onDisconnected?: () => void
  beforeSessionDelete?: (sessionId: string) => Promise<void>
  profileService?: ProfileService
  sessionPersistenceCoordinator?: Pick<
    SessionPersistenceCoordinator,
    | 'readSessionRuntimeContext'
    | 'patchSessionRuntimeContext'
    | 'appendUserMessageToInteraction'
    | 'containsMessageOnActiveBranch'
  >
}

// Composes the compatibility façade while the coordinator remains the cross-generation Session owner.

// S6.2 second chart source (measured 2027-01-01 on a real turn): charts are usually written with
// write_artifact_file, landing under <dataRoot>/artifacts/<projectId>/<sessionId>/... with no
// `saved at` marker in the tool text. Collect image files whose mtime is at or after the pass start.
const IMAGE_FILE = /\.(?:png|jpe?g|webp)$/i
const listSessionArtifactImages = async (
  dataRoot: string,
  sessionId: string,
  sinceMs: number
): Promise<string[]> => {
  const artifactsRoot = join(dataRoot, 'artifacts')
  const found: Array<{ path: string; mtimeMs: number }> = []
  const walk = (dir: string, depth: number): void => {
    let entries: Array<{ name: string; isDirectory: () => boolean }> = []
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 5) walk(full, depth + 1)
        continue
      }
      if (!IMAGE_FILE.test(entry.name)) continue
      try {
        const stat = statSync(full)
        if (stat.mtimeMs >= sinceMs) found.push({ path: full, mtimeMs: stat.mtimeMs })
      } catch {
        // vanished between readdir and stat
      }
    }
  }
  let projects: string[] = []
  try {
    projects = readdirSync(artifactsRoot)
  } catch {
    return []
  }
  for (const project of projects) {
    const sessionDir = join(artifactsRoot, project, sessionId)
    if (existsSync(sessionDir)) walk(sessionDir, 0)
  }
  found.sort((a, b) => a.mtimeMs - b.mtimeMs)
  return found.slice(0, 6).map((entry) => entry.path)
}

// Measured 2027-01-01 twice on real turns: the chart png landed ~1 s AFTER the pass loop finished
// (the notebook bridge flushes its pending artifacts when the agent generator closes). So one scan —
// or a 1 s retry window — can legitimately come back empty for an image the turn did produce. Poll
// up to 4 s before reporting none; stop at the first hit.
const listSessionArtifactImagesSettled = async (
  dataRoot: string,
  sessionId: string,
  sinceMs: number
): Promise<string[]> => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 400))
    const found = await listSessionArtifactImages(dataRoot, sessionId, sinceMs)
    if (found.length > 0) return found
  }
  return []
}

const createAcpRuntime = ({
  capabilityGaps,
  answerLanguage,
  capabilityGate,
  mcpEntryPath,
  repository,
  runRegistry,
  provenanceRepository,
  uploadRepository,
  notebookRpcServer,
  peekNotebookHandoffContext,
  authorizeSkillImportReferencedUploads,
  settingsService,
  functionModels,
  permissionGrantRegistry,
  initializationBarrier,
  taskNotifications,
  notificationInbox,
  folderGrants,
  onSessionTurnStarted,
  onSessionTurnEnded,
  onSkillImportAttachmentEligible,
  onSessionCancellationRequested,
  onSessionUnavailable,
  onAllSessionsCancellationRequested,
  onDisconnected,
  beforeSessionDelete,
  profileService,
  sessionPersistenceCoordinator
}: AcpRuntimeCompositionOptions): AcpRuntimeCoordinator => {
  const configRoot = resolveConfigRoot()
  const dataRoot = resolveDataRoot()
  const defaultCwd = homedir()
  // App-owned structured clarification: agent elicitation/create requests are projected to the
  // renderer and block until the user answers, declines, or cancels. The broker is also handed to
  // the coordinator so the renderer's acp:respond-elicitation IPC can settle pending cards.
  const elicitationBroker = new ElicitationBroker({
    emitRequest: (request) => broadcastToRenderers(ELICITATION_CHANNEL_REQUEST, request)
  })
  // Bounded admission for the high-volume agent event stream: transient events are rate-limited
  // per window (excess dropped; the snapshot reconciles), critical events always pass — so a
  // tens-of-thousands-of-events turn never freezes the renderer.
  const admitEvent = createBoundedEventAdmission((event) =>
    broadcastToRenderers('acp:event', event)
  )
  // Bounded broadcast for the snapshot channel, which is emitted on every state change (effectively per
  // streamed chunk) and carries the whole event log: one message per window keeps the renderer's per-chunk
  // deserialize + full event-log walk bounded, and the newest snapshot still reconciles everything the
  // collapsed ones held. An isolated change is still sent immediately. The trimmer keeps each message's event
  // log to what this renderer has not been sent yet (see `state-snapshot-events.ts`): without it every
  // message re-shipped the full 500-event log (≈209KB) however few events had actually arrived. The pull path
  // (`acp.getState`) still returns the untrimmed log for a window that mounts or reloads.
  //
  // The newest-wins window itself lives one layer up, inside the coordinator: collapsing here would still
  // have built one aggregate snapshot per state change and thrown all but one per window away. Here the
  // sender is a plain send -- a second window at this layer could only drop a snapshot whose build was
  // already paid for.
  const trimStateEvents = createStateSnapshotEventsTrimmer()
  const broadcastState = (state: AcpStateSnapshot): void => {
    broadcastToRenderers('acp:state', trimStateEvents(state))
  }
  const callbacks: AcpRuntimeCallbacks = {
    onStateChanged: (state: AcpStateSnapshot) => broadcastState(state),
    onEvent: (event: AcpRuntimeEvent) => {
      admitEvent(event)
      // Fire-and-forget: a notification hiccup must never stall the renderer event stream.
      if (taskNotifications) {
        runTaskNotificationInBackground(
          () => taskNotifications.handleRuntimeEvent(event),
          (error) => log.warn('task notification event failed', errorLogFields(error))
        )
      }
      recordInboxOutcome(event)
    },
    onPermissionRequest: (request: AcpPermissionRequest) => {
      broadcastToRenderers('acp:permission-request', request)
      // A pending approval parks the turn; an unfocused user gets a desktop nudge.
      if (taskNotifications) {
        runTaskNotificationInBackground(
          () => taskNotifications.handlePermissionRequest(request),
          (error) => log.warn('permission notification failed', errorLogFields(error))
        )
      }
      recordInboxAuthorization(request)
    }
  }

  // Message-center wiring: terminal task outcomes and parked authorization requests are recorded
  // into the shared inbox (desktop + Web). Deduping on (kind, session, origin) keeps a turn from
  // creating duplicate cards across retries.
  const recordInboxOutcome = (event: AcpRuntimeEvent): void => {
    if (!notificationInbox) return
    const sessionId = event.sessionId
    if (!sessionId) return
    if (event.kind === 'stop') {
      notificationInbox
        .record({
          dedupeKey: `task.completed:${sessionId}:${event.messageId ?? 'turn'}`,
          kind: 'task.completed',
          source: 'agent-tool',
          sessionId,
          originId: event.id,
          // Stable identifiers; the renderer maps them to the interface language.
          title: 'Task completed',
          summary: event.text ?? 'Agent turn completed',
          actionState: 'resolved'
        })
        .catch((error) => log.warn('inbox record failed', errorLogFields(error)))
    } else if (event.kind === 'error') {
      notificationInbox
        .record({
          dedupeKey: `task.failed:${sessionId}:${event.messageId ?? 'turn'}`,
          kind: 'task.failed',
          source: 'agent-tool',
          sessionId,
          originId: event.id,
          title: 'Task failed',
          summary: event.text ?? 'Agent turn failed — inspect the conversation',
          actionState: 'resolved'
        })
        .catch((error) => log.warn('inbox record failed', errorLogFields(error)))
    }
  }

  const recordInboxAuthorization = (request: AcpPermissionRequest): void => {
    notificationInbox
      ?.record({
        dedupeKey: `authorization.required:${request.sessionId}:${request.requestId}`,
        kind: 'authorization.required',
        source: 'agent-tool',
        sessionId: request.sessionId,
        originId: request.requestId,
        title: 'Authorization required',
        summary: request.title ?? 'The agent requests a sensitive operation',
        actionState: 'pending'
      })
      .catch((error) => log.warn('inbox record failed', errorLogFields(error)))
  }

  // One turn is one agent; undo has to survive that boundary (see builtin-checkpoints.ts for why).
  const builtinCheckpointStores = createBuiltinCheckpointStores()
  // Same boundary, same answer, for the conversation itself: the agent is per turn, the messages are not
  // (see builtin-conversations.ts).
  const builtinConversations = createBuiltinConversations()
  // One fetcher for every built-in turn: it wraps the app's own network stack and egress policy, both of
  // which are process-level facts, so a per-turn copy would only add a place for them to disagree.
  const builtinWebFetch = createBuiltinWebFetcher()

  return new AcpRuntimeCoordinator(
    (runtimeCallbacks, permissionGrantStore) => {
      const selection = settingsService.captureActiveAgentBackendSelection()
      // Vision image relay : a text-only active backend translates attached
      // images into evidence text through the configured Vision model. The runner enforces a
      // tool-less, isolated session per analysis; evidence is cached in the Project DB.
      const visionRunner = new RestrictedInferenceRunner({
        appVersion: app.getVersion(),
        configRoot,
        profileNamespace: 'vision-evidence',
        resolveTarget: (target, context) =>
          settingsService.resolveExplicitAgentBackend(target, context)
      })
      const visionOwner = new ImageInputCompatibilityOwner({
        captureTarget: () => settingsService.getVisionModelTarget(),
        runner: visionRunner,
        evidenceRepository: new VisionEvidenceRepository(() => getProjectDbClient(configRoot))
      })
      // One predicate for both questions — does this session run on the built-in runtime, and do we label it
      // that way at creation. Two copies would eventually disagree and the record would lie about the turn.
      const resolvesToBuiltin = async (sessionId: string): Promise<boolean> => {
        const preference = await settingsService.getBuiltinAgentPreference()
        const selectionSnapshot = await settingsService.captureActiveAgentBackendSelection()
        return shouldUseBuiltinRuntime({
          preference,
          frameworkId: selectionSnapshot.frameworkId,
          sessionKey: sessionId
        })
      }
      // A per-session scratch directory for rendered tool images (S6.2). Names are unique per bridge
      // lifetime, so a redrawn chart never overwrites the one the critic is reading.
      const createToolImageScratch = (
        sessionId: string
      ): { directory: string; nextIndex: () => number } => {
        const directory = join(tmpdir(), 'purescience-tool-images', encodeURIComponent(sessionId))
        mkdirSync(directory, { recursive: true })
        let index = 0
        return { directory, nextIndex: () => index++ }
      }
      const runtimeOptions: AcpRuntimeOptions = {
        appVersion: app.getVersion(),
        // The switch decides per session; this factory is the only place that reads it. Everything it
        // needs comes from settings, so an off switch costs one preferences read and changes nothing.
        builtinSessionRouter: async ({ sessionId }) => resolvesToBuiltin(sessionId),
        // S6.2: the chart Visual Critic asks the saved Vision model (never the active chat model).
        resolveVisionChatTarget: () => settingsService.resolveVisionChatTarget(),
        listTurnImages: (sessionId, sinceMs) =>
          listSessionArtifactImagesSettled(dataRoot, sessionId, sinceMs),
        // The built-in runtime does not enter the ACP prompt workflow, so nothing else runs the skill
        // presentation for it — measured 2026-12-09: `owner=2` on the ACP path, `owner=0` here, and the real
        // model answered that the skill did not exist. Same policy object, same hooks, same text shape.
        builtinPromptText: async (request: AcpPromptRequest) => {
          const selected = request.forcedSkillIds ?? []
          if (selected.length === 0) return request.text
          const skillNames = await settingsService.skillNudgeNamesForIds([...selected])
          if (skillNames.length === 0) return request.text
          const skillBodies = await settingsService.skillBodiesForIds([...selected])
          log.info('builtin turn skill presentation', {
            provider: 'builtin',
            selected: selected.length,
            names: skillNames.length,
            bodies: skillBodies.length,
            bodyChars: skillBodies.reduce((total, entry) => total + entry.body.length, 0)
          })
          return new AcpSessionPresentationPolicy().presentTurnSkills({
            frameworkId: 'opencode',
            text: request.text,
            skillNames,
            skillBodies,
            codexSkillInputs: []
          }).text
        },
        builtinTurn: async ({
          sessionId,
          cwd,
          projectName,
          specialistId,
          writeArtifactForCurrentRun,
          permissionTier,
          requestApproval,
          planCommand
        }) => {
          if (!(await resolvesToBuiltin(sessionId))) return undefined
          const target = await settingsService.resolveAuxiliaryChatTarget()
          if (!target) return undefined

          // The image tool is offered only when an image-capable provider is actually configured: a tool
          // that can only answer "configure a provider" costs the model a turn to discover a wall. The
          // target is resolved once per turn (an agent is built per turn), so changing the provider takes
          // effect on the next prompt instead of requiring a restart.
          const imageTarget = await settingsService
            .resolveImageGenerationTarget()
            // Not swallowed silently: "the image tool is missing" is otherwise indistinguishable from
            // "the settings failed to resolve", and that ambiguity already cost one diagnosis round.
            .catch((error: unknown) => {
              console.warn('[builtin-agent] image target resolution failed', error)
              return undefined
            })
          const imageHandler = createImageGenerationHandler({
            // Resolved again inside the handler on purpose: the gateway is a call-time fact (the user can
            // change it while a long turn is running), and a stale copy would send images to the old host.
            resolveTarget: () => settingsService.resolveImageGenerationTarget(),
            writer: { writeArtifactForCurrentRun }
          })
          const generateImage = imageTarget
            ? (arguments_: Record<string, unknown>): Promise<GeneratedImages> =>
                withGeneratedImages(imageHandler(arguments_, { sessionId }), 'generate_image')
            : undefined

          // The workspace declares its own check command in `.purescience/verify.json`. Read per turn: the
          // agent is built per turn, and a declaration edited mid-session has to take effect on the next
          // prompt, not on the next restart. A broken declaration does not kill the turn — it becomes the
          // reason `verify` refuses, by name (see workspace-verify.ts).
          const verifyDeclaration = await resolveVerifyCommand(cwd).catch((error: unknown) => {
            console.warn('[builtin-agent] verify declaration could not be read', error)
            return { kind: 'absent' as const }
          })

          // The conversation this prompt continues. Read and written per turn, because the agent that
          // carries messages inside itself is dropped when the turn ends (see builtin-conversations.ts).
          const builtinConversation = builtinConversations.forSession(sessionId, cwd)

          // The Plan tools are the same Plan the ACP path already publishes: this only translates between
          // the service's projections and one sentence per tool result. Absent when the runtime had no Plan
          // service, so the agent is built without plan tools rather than with tools that cannot be approved.
          const plan = planCommand === undefined ? undefined : createBuiltinPlanSeam(planCommand)

          // Layer 3 of the built-in prompt: the bound Specialist's own instructions and QC checklist, resolved
          // per turn from the same runnable profile the ACP frameworks receive through
          // resolveSpecialistIdentity. Missing, disabled, or broken ⇒ no layer (logged), never blocks the turn.
          let specialistInstructions: string | undefined
          if (specialistId && profileService) {
            try {
              const profile = await profileService.resolveRunnableById(specialistId)
              const prompt = profile.systemPrompt.trim()
              if (profile.enabled && prompt) {
                specialistInstructions = [
                  `# Specialist — ${profile.displayName ?? profile.name}`,
                  '当前会话绑定了 Specialist：以下是其角色指令与领域质控清单，叠加在科研铁律之上；安全边界、工具纪律与答案语言规则仍然有效。',
                  prompt
                ].join('\n')
              }
            } catch (error) {
              log.warn('builtin specialist instructions unavailable', {
                sessionId,
                specialistId,
                detail: error instanceof Error ? error.message : String(error)
              })
            }
          }

          // PureBio-agent is a downloadable runtime: its implementation is not part of the app bundle, only
          // the bundle installed under the runtime root (re-verified on every turn). Resolved per turn so
          // installing or removing the download takes effect on the next prompt without a restart; a missing
          // or broken install is a named refusal (the Settings card shows the download key for that state).
          const resolvedPureBio = await resolvePureBioRuntime(getRuntimeRoot(dataRoot))
          if ('ok' in resolvedPureBio) {
            throw new Error(
              `PureBio-agent runtime unavailable: ${resolvedPureBio.reason}: ${resolvedPureBio.detail}`
            )
          }
          log.info('builtin runtime source', {
            source: 'downloaded',
            version: resolvedPureBio.runtime.version
          })

          // The notebook MCP server, bridged into the built-in runtime per turn (see
          // builtin-notebook-bridge.ts). Without this the built-in agent has no notebook tool at all
          // and its "Python" work is whatever the model remembers; the other frameworks all get this
          // server from session-capability-owner. Absent mcpEntryPath (bare tests) or any failure ⇒
          // logged and the turn continues with the file tools only, so a broken child never blocks a
          // prompt. The capability token is per turn and released when the turn's generator ends.
          // The notebook runtime keys a Session's cells by (projectName, sessionId) — the same pair
          // the window's notebook panel asks for. Falling back to the artifact project name only when
          // the registry has no project name for this session (bare unit tests).
          const notebookProjectName = projectName?.trim() || DEFAULT_ARTIFACT_PROJECT_NAME
          let notebookBridge: Awaited<ReturnType<typeof openBuiltinNotebookBridge>> | undefined
          let knowledgeBridge: Awaited<ReturnType<typeof openBuiltinKnowledgeBridge>> | undefined
          let releaseNotebookConnection: (() => void) | undefined
          if (mcpEntryPath) {
            try {
              const connection = await notebookRpcServer.issueSessionConnection(
                sessionId,
                notebookProjectName
              )
              releaseNotebookConnection = connection.release
              try {
                notebookBridge = await openBuiltinNotebookBridge({
                  entryPath: mcpEntryPath,
                  endpoint: connection.endpoint,
                  ...(connection.socketPath ? { socketPath: connection.socketPath } : {}),
                  token: connection.token,
                  projectName: notebookProjectName,
                  sessionId,
                  workspaceCwd: cwd,
                  // S6.2: rendered tool images are written here so the chart Visual Critic has a file to
                  // read — the MCP result itself only carries base64 text.
                  imageScratch: createToolImageScratch(sessionId)
                })
                log.info('builtin notebook bridge ready', {
                  sessionId,
                  tools: notebookBridge.toolNames.join(',')
                })
              } catch (error) {
                log.warn('builtin notebook bridge unavailable', {
                  sessionId,
                  detail: error instanceof Error ? error.message : String(error)
                })
                notebookBridge = undefined
              }
              // The knowledge MCP server rides the same session capability as the notebook child: one
              // token per turn names this session to both RPC surfaces (knowledgeSearch / knowledgeListSources
              // allow that token the same way notebook methods do — the capability carries no method filter).
              try {
                knowledgeBridge = await openBuiltinKnowledgeBridge({
                  entryPath: mcpEntryPath,
                  endpoint: connection.endpoint,
                  ...(connection.socketPath ? { socketPath: connection.socketPath } : {}),
                  token: connection.token,
                  sessionId,
                  projectId: notebookProjectName
                })
                log.info('builtin knowledge bridge ready', {
                  sessionId,
                  tools: knowledgeBridge.toolNames.join(',')
                })
              } catch (error) {
                log.warn('builtin knowledge bridge unavailable', {
                  sessionId,
                  detail: error instanceof Error ? error.message : String(error)
                })
                knowledgeBridge = undefined
              }
              if (notebookBridge === undefined && knowledgeBridge === undefined) {
                releaseNotebookConnection?.()
                releaseNotebookConnection = undefined
              }
            } catch (error) {
              log.warn('builtin notebook bridge unavailable', {
                sessionId,
                detail: error instanceof Error ? error.message : String(error)
              })
              releaseNotebookConnection?.()
              releaseNotebookConnection = undefined
              notebookBridge = undefined
              knowledgeBridge = undefined
            }
          }
          // The chemistry MCP server (RDKit descriptors / substructure / similarity) is stateless stdio:
          // no RPC token, only the managed interpreter path when that environment exists. Same opt-out
          // as the ACP path — when the user switched chemistry tools off, no server is bridged and no
          // chemistry tool is advertised.
          let chemistryBridge: BuiltinToolBridge | undefined
          if (mcpEntryPath && chemistryToolsEnabled()) {
            try {
              const managedPython = pythonBin(
                envPrefix(runtimeRoot(resolveDataRoot()), DEFAULT_PY_ENV)
              )
              chemistryBridge = await openBuiltinChemistryBridge({
                entryPath: mcpEntryPath,
                ...(existsSync(managedPython) ? { pythonPath: managedPython } : {})
              })
              log.info('builtin chemistry bridge ready', {
                sessionId,
                tools: chemistryBridge.toolNames.join(',')
              })
            } catch (error) {
              log.warn('builtin chemistry bridge unavailable', {
                sessionId,
                detail: error instanceof Error ? error.message : String(error)
              })
              chemistryBridge = undefined
            }
          }
          // Scientific connectors: discover_scientific_tools is always resident and mounts the matched
          // connectors' read-only tools into the live registry (see builtin-capability-bridge.ts). Calls go
          // through notebookRpcServer.callConnectorTool — the same ConnectorService path a REPL host.mcp
          // call takes, with this turn's session context.
          const connectorHub = createScientificConnectorHub({
            call: (connector, method, args) =>
              notebookRpcServer.callConnectorTool(connector, method, args, {
                sessionId,
                projectId: notebookProjectName
              })
          })
          const extraTools = [
            ...(notebookBridge?.tools ?? []),
            ...(chemistryBridge?.tools ?? []),
            ...(knowledgeBridge?.tools ?? []),
            ...connectorHub.tools
          ]
          // Idempotent on purpose: the turn runner closes the bridge once after the LAST pass of a turn,
          // and the S6.1 delivery-heal / S6.2 vision passes re-run the same agent in between. Closing the
          // bridge when the first `agent.run` ended revoked the notebook RPC token those passes needed
          // (49 hard failures — 18 `Invalid notebook RPC token` + 26 timeouts, 2027-01-02).
          let closedBridge: Promise<void> | undefined
          const closeNotebookBridge = (): Promise<void> => {
            closedBridge ??= (async () => {
              try {
                await notebookBridge?.close()
              } catch {
                // Closing is best-effort; the release below is what revokes the capability.
              }
              try {
                await chemistryBridge?.close()
              } catch {
                // Same: the child may already be gone.
              }
              try {
                await knowledgeBridge?.close()
              } catch {
                // Same: the child may already be gone.
              }
              releaseNotebookConnection?.()
              releaseNotebookConnection = undefined
            })()
            return closedBridge
          }

          let agent: ReturnType<typeof resolvedPureBio.runtime.createPureBioAgent>
          try {
            agent = resolvedPureBio.runtime.createPureBioAgent({
              root: cwd,
              provider: {
                // Name the provider in any failure sentence (e.g. "DeepSeek answered HTTP 400"); without it
                // the provider adapter falls back to PUREBIO_AGENT_NAME and a vendor fault reads as the
                // built-in agent loop being broken.
                ...(target.providerName ? { name: target.providerName } : {}),
                baseUrl: target.url.replace(/\/chat\/completions$/, ''),
                apiKey: target.key ?? '',
                model: target.model
              },
              gate: createScopedWorkspaceGate(cwd, {
                tier: permissionTier,
                // The tier decides *whether* to ask; the broker owns *how*. Same card, same pending map, same
                // cancellation the app already uses for a provider's tool call — nothing here invents a second
                // approval surface, which is what N8 asked for.
                approvals: {
                  request: async ({ tool, capability, path, arguments: callArguments }) => {
                    const allowed = await requestApproval({
                      title: describeBuiltinApproval({
                        tool,
                        capability,
                        ...(path === undefined ? {} : { path })
                      }),
                      // The renderer reads the card's code block from `rawInput.arguments`; the tool name and
                      // its kind are already in the title and the icon.
                      toolKind: TOOL_KIND_FOR_CAPABILITY[capability],
                      rawInput: {
                        tool,
                        ...(path === undefined ? {} : { path }),
                        arguments: callArguments
                      }
                    })
                    return allowed
                      ? { decision: 'allow' }
                      : {
                          decision: 'deny',
                          reason: `the user declined "${tool}" (${capability}); nothing was run`
                        }
                  }
                }
              }),
              checkpoints: builtinCheckpointStores.forSession(sessionId, cwd),
              fetchUrl: builtinWebFetch,
              ...(verifyDeclaration.kind === 'declared'
                ? { verifyCommand: verifyDeclaration.command }
                : {}),
              ...(verifyDeclaration.kind === 'invalid'
                ? { verifyCommandProblem: verifyDeclaration.problem }
                : {}),
              ...(generateImage ? { generateImage } : {}),
              ...(plan === undefined ? {} : { plan }),
              ...(extraTools.length === 0 ? {} : { extraTools }),
              ...(specialistInstructions === undefined ? {} : { specialistInstructions }),
              // PB-4: fold-time Evidence Ledger summarizer over the same provider target the turn uses. The
              // compactor validates the four fixed sections and owns the 20 s deadline; any failure, timeout
              // or missing section keeps the deterministic fold receipt instead of failing the turn.
              policy: {
                summarizeFolded: createEvidenceLedgerSummarizer(target),
                summarizeTimeoutMs: EVIDENCE_LEDGER_SUMMARIZE_TIMEOUT_MS
              }
            })
          } catch (error) {
            await closeNotebookBridge()
            throw error
          }
          // Discovery mounts connector tools into the agent's live registry; the turn loop reads
          // registry.list() per step, so a mount lands in the model's next step.
          connectorHub.bind(agent.registry)
          if (!agent.registry.has('discover_scientific_tools')) {
            log.warn('builtin runtime ignored capability tools', {
              version: resolvedPureBio.runtime.version
            })
          }
          if (notebookBridge !== undefined && !agent.registry.has('notebook_execute')) {
            // A runtime downloaded before `extraTools` existed ignores the option without complaint.
            // Say so by name: otherwise "the notebook is still missing" looks like a bridge failure.
            log.warn('builtin runtime ignored extra tools', {
              version: resolvedPureBio.runtime.version,
              tools: notebookBridge.toolNames.join(',')
            })
          }
          // Check the download channel once per process, whatever the installed runtime can do: a bundle
          // that accepts `extraTools` can still be behind on the turn ceiling and the compaction budget —
          // measured 2026-12-27 on app 3.2.5, whose downloaded runtime was 3.2.4 (24 turns, 48k characters)
          // while the published 3.2.5 had 200 / 240k. Refreshing only when tools were ignored meant that
          // channel was never looked at. Background and non-blocking: the next turn picks up the new
          // bundle because the runtime is resolved per turn, and a failed check is logged without
          // blocking this one.
          void refreshOutdatedPureBioRuntime({
            installedVersion: resolvedPureBio.runtime.version,
            runtimeRoot: getRuntimeRoot(dataRoot)
          }).then(
            (result) => {
              if (result.status === 'updated') {
                log.info('builtin runtime refreshed', {
                  from: resolvedPureBio.runtime.version,
                  to: result.version
                })
              }
            },
            (error: unknown) => {
              log.warn('builtin runtime refresh failed', {
                version: resolvedPureBio.runtime.version,
                detail: error instanceof Error ? error.message : String(error)
              })
            }
          )
          if (chemistryBridge !== undefined && !agent.registry.has('chem_descriptors')) {
            log.warn('builtin runtime ignored chemistry tools', {
              version: resolvedPureBio.runtime.version,
              tools: chemistryBridge.toolNames.join(',')
            })
          }
          return {
            run: (input, options) =>
              agent.run(input, {
                ...(options ?? {}),
                history: builtinConversation.history(),
                onMessages: (messages) => builtinConversation.replace(messages)
              }),
            // The bridge (notebook RPC token + stdio children) lives for the WHOLE turn — through every
            // self-heal and vision pass — and the runner calls this exactly once when the turn is over.
            close: () => closeNotebookBridge(),
            // Recorded with the turn's totals. `builtin` names the runtime, `target.model` the model the
            // user selected for it; the two together are what the usage panel groups by, so a session that
            // switched models does not credit the old spend to the model selected today.
            usageAttribution: { provider: 'builtin', model: target.model }
          }
        },
        ...(capabilityGaps ? { capabilityGaps } : {}),
        ...(answerLanguage ? { answerLanguage } : {}),
        ...(capabilityGate ? { capabilityGate } : {}),
        // Packaged macOS apps often start with cwd at "/" or the app bundle; use home instead.
        defaultCwd,
        resolveBackend: async (context) =>
          settingsService.resolveAgentBackend(await selection, context),
        imageInputCompatibility: visionOwner,
        // D3: what each turn carried in the way of structure context (a selected region / a measured
        // distance) is journalled here. The root is resolved RIGHT HERE — the same `dataRoot` the
        // provenance repository reads from — because handing a root down through option objects is
        // exactly how a writer and a reader end up looking in two different places.
        onStructureObservation: (entry) =>
          void recordStructureObservation(dataRoot, entry.sessionId, entry),
        mcpHttpHost: new AgentMcpHttpHost(),
        skills: {
          needForceLoad: (ids) => settingsService.skillsNeedingForceLoad(ids),
          namesForIds: (ids) => settingsService.skillNudgeNamesForIds(ids),
          bodiesForIds: (ids) => settingsService.skillBodiesForIds(ids),
          descriptorsForIds: (ids, codexHome) =>
            settingsService.codexSkillDescriptorsForIds(ids, codexHome),
          catalogForCodexHome: (codexHome) => settingsService.codexSkillCatalog(codexHome),
          // A turn that never reached the selector says so in the same trail the configured model writes to.
          recordFunctionModelEvent: (event) => settingsService.recordFunctionModelEvent(event)
        },
        // Forwarded, not dropped: without it the skill-selection bridge on the turn path has no host, so the
        // configured function model is not consulted and no outcome is recorded.
        ...(functionModels ? { functionModels } : {}),
        artifacts: {
          configRoot,
          dataRoot,
          projectName: DEFAULT_ARTIFACT_PROJECT_NAME,
          mcpEntryPath,
          repository,
          runRegistry,
          provenance: provenanceRepository,
          getRpcConnection: () => notebookRpcServer.ensureStarted(),
          issueRpcCapability: (binding) => notebookRpcServer.issueArtifactRunCapability(binding),
          extendRpcCapability: (token, scope) =>
            notebookRpcServer.extendArtifactRunCapability(token, scope),
          retireRpcCapabilityScope: (token, artifactRunId) =>
            notebookRpcServer.retireArtifactRunCapabilityScope(token, artifactRunId),
          revokeRpcCapability: (token) => notebookRpcServer.revokeArtifactRunCapability(token)
        },
        uploads: { repository: uploadRepository },
        notebook: {
          projectName: DEFAULT_ARTIFACT_PROJECT_NAME,
          mcpEntryPath,
          getRpcConnection: ({ sessionId, projectId }) =>
            notebookRpcServer.issueSessionConnection(sessionId, projectId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId),
          releaseSessionCapabilities: (sessionId) =>
            notebookRpcServer.releaseSessionCapabilities(sessionId),
          registerSessionSpecialist: (sessionId, specialistId) =>
            notebookRpcServer.registerSessionSpecialist(sessionId, specialistId),
          setArtifactProvenanceContext: (sessionId, context) =>
            notebookRpcServer.setArtifactProvenanceContext(sessionId, context),
          registerTurnInputs: (request) => notebookRpcServer.registerNotebookTurnInputs(request),
          peekHandoffContext: peekNotebookHandoffContext
        },
        skillImport: {
          mcpEntryPath,
          configDir: configRoot,
          isEnabled: () => settingsService.getConversationSkillImportEnabled(),
          getRpcConnection: ({ sessionId }) =>
            notebookRpcServer.issueSkillImportConnection(sessionId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId),
          releaseSessionCapabilities: (sessionId) =>
            notebookRpcServer.releaseSessionCapabilities(sessionId),
          authorizeReferencedUploads: authorizeSkillImportReferencedUploads
        },
        memory: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId }) => notebookRpcServer.issueMemoryConnection(sessionId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        contextSummary: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId }) =>
            notebookRpcServer.issueContextSummaryConnection(sessionId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        routine: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId }) => notebookRpcServer.issueRoutineConnection(sessionId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        goal: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId }) => notebookRpcServer.issueGoalConnection(sessionId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        endpoints: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId }) => notebookRpcServer.issueEndpointConnection(sessionId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        annotations: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId, projectId }) =>
            notebookRpcServer.issueAnnotationConnection(sessionId, projectId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        knowledge: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId, projectId }) =>
            notebookRpcServer.issueKnowledgeConnection(sessionId, projectId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        pdf: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId, projectId }) =>
            notebookRpcServer.issuePdfConnection(sessionId, projectId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        figure: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId, projectId }) =>
            notebookRpcServer.issueFigureConnection(sessionId, projectId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        query: {
          mcpEntryPath,
          getRpcConnection: ({ sessionId, projectId }) =>
            notebookRpcServer.issueHostQueryConnection(sessionId, projectId),
          registerSessionAlias: (aliasSessionId, sessionId) =>
            notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId)
        },
        // RDKit lives in the app's managed Python environment, so the chemistry server is pointed at that
        // interpreter rather than left to guess among system ones. A machine where the environment has not
        // been provisioned yet still gets the server: the resolver falls back and the tools report
        // "RDKit is not available" instead of silently answering from nothing.
        //
        // Opt-out: when the user switched chemistry tools off, the session is handed no server at all.
        // Assembling the capability away (rather than handing it over and refusing at call time) is what
        // keeps the agent's tool list honest — a capability that cannot be used should not be advertised.
        ...(chemistryToolsEnabled()
          ? {
              chemistry: {
                mcpEntryPath,
                // Only pin an interpreter that is actually there. A data root whose runtime has never been
                // provisioned must fall back to probing (env var, then PATH) instead of handing every call a
                // path that cannot exist — that is the difference between "RDKit is not installed" and "we
                // pointed at nothing".
                ...(existsSync(pythonBin(envPrefix(runtimeRoot(resolveDataRoot()), DEFAULT_PY_ENV)))
                  ? {
                      pythonPath: pythonBin(
                        envPrefix(runtimeRoot(resolveDataRoot()), DEFAULT_PY_ENV)
                      )
                    }
                  : {})
              }
            }
          : {}),
        elicitation: {
          requestElicitation: (request, sessionId) =>
            elicitationBroker.requestElicitation(request, sessionId),
          observeElicitationComplete: (notification) =>
            elicitationBroker.observeElicitationComplete(notification)
        },
        folderGrants,
        ...(sessionPersistenceCoordinator
          ? {
              plan: {
                mcpEntryPath,
                getRpcConnection: ({ sessionId, projectId }) =>
                  notebookRpcServer.issuePlanConnection(sessionId, projectId),
                registerSessionAlias: (aliasSessionId, sessionId) =>
                  notebookRpcServer.registerSessionAlias(aliasSessionId, sessionId),
                sessions: sessionPersistenceCoordinator
              }
            }
          : {}),
        callbacks: runtimeCallbacks,
        permissionGrantStore,
        permissionGrantRegistry,
        resolveSpecialistIdentity: profileService
          ? async (specialistId: string, frameworkId: string) => {
              let profile
              try {
                profile = await profileService.resolveRunnableById(specialistId)
              } catch {
                // Profile not found or corrupt
                return undefined
              }
              if (!profile.enabled) return undefined
              const append = buildSpecialistIdentityAppend(profile)
              const prefix = buildSpecialistIdentityPrefix(profile)
              if (frameworkId === 'claude-code') return { append, prefix: '' }
              return { append: '', prefix }
            }
          : undefined,
        resolveSpecialistSkills: profileService
          ? async (specialistId) => {
              try {
                const profile = await profileService.resolveRunnableById(specialistId)
                if (!profile.enabled) {
                  return { kind: 'unavailable', reason: 'The bound specialist is disabled.' }
                }
                const effective = resolveEffectiveSpecialistSkills(
                  profile,
                  await settingsService.listSpecialistSkillCatalog()
                )
                if (effective.kind === 'specialist') {
                  const provisioned = await settingsService.provisionedConnectorSkillNames()
                  const connectorSkills = filterSpecialistConnectorSkills(provisioned, profile)
                  if (connectorSkills.length > 0) {
                    return {
                      ...effective,
                      frameworkNames: [...effective.frameworkNames, ...connectorSkills]
                    }
                  }
                }
                return effective
              } catch {
                return { kind: 'unavailable', reason: 'The bound specialist is unavailable.' }
              }
            }
          : undefined
      }
      const baseOwners = composeAcpRuntimeBaseOwners(runtimeOptions)
      return new AcpRuntime(
        runtimeOptions,
        baseOwners,
        composeAcpRuntimeSessionOwners(runtimeOptions, baseOwners)
      )
    },
    callbacks,
    defaultCwd,
    initializationBarrier,
    onDisconnected,
    onSessionUnavailable,
    {
      onSessionTurnStarted,
      onSessionTurnEnded,
      onSkillImportAttachmentEligible,
      onSessionCancellationRequested,
      onAllSessionsCancellationRequested,
      beforeSessionDelete
    },
    permissionGrantRegistry
      ? () => projectRegistrySessionGrants(permissionGrantRegistry.listCached())
      : undefined,
    elicitationBroker,
    snapshotRateProbe
  )
}

export { createAcpRuntime }
export type { AcpRuntimeCompositionOptions }
