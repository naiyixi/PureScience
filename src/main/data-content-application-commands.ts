import {
  defineApplicationCommand,
  defineApplicationCommandGroup,
  type ApplicationCommandInstallation,
  type ApplicationCommandRegistrar,
  type ApplicationInvocation
} from './application-command-router'
import type { ApplicationEventMap, ApplicationEventPublisher } from './application-events'
import type { ArtifactHandlers } from './artifacts/ipc'
import { ArtifactOwnershipPersistenceRaceError } from './artifacts/provenance-repository'
import type { ProjectFilesHandlers } from './project-files/ipc'
import type { SearchHandlers } from './search/handlers'
import type { ProjectHandlers } from './projects/ipc'
import type { SessionPersistenceHandlers } from './session-persistence/ipc'
import type { ManagedPreviewOwnerRegistry } from './managed-preview-ipc'

import * as Artifacts from '../shared/artifacts'
import type * as ConversationExport from '../shared/conversation-export'
import { LIFECYCLE_CHANNELS } from '../shared/lifecycle-events'
import type * as PreviewResources from '../shared/preview-resources'
import type * as PreviewState from '../shared/preview-state'
import type * as Projects from '../shared/projects'
import type * as Search from '../shared/global-search'
import type * as SearchEvidence from '../shared/search-evidence'
import type * as SessionPersistence from '../shared/session-persistence'
import * as Uploads from '../shared/uploads'

type OwnerArgs<Owner, Method extends keyof Owner> = Owner[Method] extends (
  ...args: infer Args
) => unknown
  ? Readonly<Args>
  : never

type OwnerResult<Owner, Method extends keyof Owner> = Owner[Method] extends (
  ...args: never[]
) => infer Result
  ? Awaited<Result>
  : never

const commandFor =
  <Owner>() =>
  <const Name extends string, Method extends keyof Owner>(name: Name, method: Method) => {
    void method
    return defineApplicationCommand<Name, OwnerArgs<Owner, Method>, OwnerResult<Owner, Method>>(
      name
    )
  }

type InvocationArgs<Owner, Method extends keyof Owner> = Owner[Method] extends (
  invocation: ApplicationInvocation<infer Args>
) => unknown
  ? Args
  : never

const invocationCommandFor =
  <Owner>() =>
  <const Name extends string, Method extends keyof Owner>(name: Name, method: Method) => {
    void method
    return defineApplicationCommand<
      Name,
      InvocationArgs<Owner, Method>,
      OwnerResult<Owner, Method>
    >(name)
  }

import type {
  StructureRemoteLoadResult,
  RemoteStructureRequest
} from './preview/remote-structure-loader'

type PreviewApplicationCommandOwner = Readonly<{
  load(
    request: PreviewState.LoadPreviewStateRequest
  ): Promise<PreviewState.PersistedPreviewState | null>
  save(request: PreviewState.SavePreviewStateRequest): Promise<void>
  delete(request: PreviewState.DeletePreviewStateRequest): Promise<void>
  /**
   * D6 第二半：按 PDB id 从**固定主机**取一份结构文本并落进会话工作区。
   * 实现放在装配处（它需要出网设置、保护级别、审批卡与会话工作区），这里只是它的应用命令面。
   */
  loadRemoteStructure(request: RemoteStructureRequest): Promise<StructureRemoteLoadResult>
}>

type SessionApplicationCommandOwner = SessionPersistenceHandlers

type InvocationOwner<Owner> = Readonly<{
  [Method in keyof Owner]: Owner[Method] extends (...args: infer Args) => infer Result
    ? (invocation: ApplicationInvocation<Readonly<Args>>) => Result
    : never
}>

// T2h0 injects this adapter; it resolves native window/progress targets without putting Electron
// objects in transport-neutral application invocations.
type ElectronDataContentApplicationCommandAdapter = InvocationOwner<{
  exportConversationFromInvokingWindow: (
    request: ConversationExport.ExportConversationRequest
  ) => Promise<ConversationExport.ExportConversationResult>
  stageLocalFileWithProgress: (
    request: Uploads.StageLocalUploadRequest
  ) => Promise<Uploads.UploadedAttachment>
}>

type ManagedPreviewApplicationCommandOwner = ManagedPreviewOwnerRegistry

type UploadApplicationCommandOwner = InvocationOwner<{
  claimLocalFile: (request: Uploads.UploadTransferRequest) => void
  stageLocalPath: (
    request: Uploads.StageLocalPathUploadRequest
  ) => Promise<Uploads.UploadedAttachment>
  beginTransfer: (
    request: Uploads.BeginUploadTransferRequest
  ) => Promise<Uploads.UploadTransferStatus>
  appendTransfer: (
    request: Uploads.AppendUploadTransferRequest
  ) => Promise<Uploads.UploadTransferStatus>
  transferStatus: (
    request: Uploads.UploadTransferRequest
  ) => Promise<Uploads.UploadTransferStatus | null>
  finishTransfer: (request: Uploads.UploadTransferRequest) => Promise<Uploads.UploadedAttachment>
  abortTransfer: (request: Uploads.UploadTransferRequest) => Promise<void>
  deleteUpload: (request: Uploads.DeleteUploadRequest) => Promise<void>
  finalizeSession: (
    request: Uploads.FinalizeUploadSessionRequest
  ) => Promise<Uploads.UploadedAttachment[]>
  readPreview: (
    request: Artifacts.ReadArtifactPreviewRequest
  ) => Promise<Artifacts.ArtifactPreviewResult>
}>

type DataRootWrite = <Result>(operation: () => Promise<Result>) => Promise<Result>

type DataContentApplicationCommandDependencies = Readonly<{
  artifacts: ArtifactHandlers
  search: SearchHandlers
  electron: ElectronDataContentApplicationCommandAdapter
  events: ApplicationEventPublisher
  managedPreview: ManagedPreviewApplicationCommandOwner
  preview: PreviewApplicationCommandOwner
  projectFiles: ProjectFilesHandlers
  projects: ProjectHandlers
  sessions: SessionApplicationCommandOwner
  uploads: UploadApplicationCommandOwner
  withDataRootWrite: DataRootWrite
}>

const artifactCommand = commandFor<ArtifactHandlers>()
const previewCommand = commandFor<PreviewApplicationCommandOwner>()
const projectFilesCommand = commandFor<ProjectFilesHandlers>()
const projectCommand = commandFor<ProjectHandlers>()
const sessionCommand = commandFor<SessionApplicationCommandOwner>()
const electronCommand = invocationCommandFor<ElectronDataContentApplicationCommandAdapter>()
const uploadCommand = invocationCommandFor<UploadApplicationCommandOwner>()

const dataContentApplicationCommands = Object.freeze({
  artifactFinalizeRun: defineApplicationCommand<
    'artifacts:finalize-run',
    readonly [request: Artifacts.FinalizeRunArtifactsRequest],
    Artifacts.FinalizeRunArtifactsResult
  >('artifacts:finalize-run'),
  artifactGenerateCodeReconstruction: artifactCommand(
    'artifacts:generate-code-reconstruction',
    'generateCodeReconstruction'
  ),
  artifactGetCodeReconstruction: artifactCommand(
    'artifacts:get-code-reconstruction',
    'getCodeReconstruction'
  ),
  artifactGetLineage: artifactCommand('artifacts:get-lineage', 'getLineage'),
  artifactGetVersionExecution: artifactCommand(
    'artifacts:get-version-execution',
    'getVersionExecution'
  ),
  artifactGetVersionMessages: artifactCommand(
    'artifacts:get-version-messages',
    'getVersionMessages'
  ),
  artifactGetVersionProvenance: artifactCommand(
    'artifacts:get-version-provenance',
    'getVersionProvenance'
  ),
  artifactGetVersionReview: artifactCommand('artifacts:get-version-review', 'getVersionReview'),
  // Re-issuing a reading asks THIS machine to repeat a request it recorded: local-only by nature, like
  // stopping a job this machine launched — a paired browser does not get to make this host egress.
  artifactVerifyReading: artifactCommand('artifacts:verify-reading', 'verifyReading'),
  artifactListProjectFiles: artifactCommand('artifacts:list-project-files', 'listProjectFiles'),
  artifactOpenFile: artifactCommand('artifacts:open-file', 'openFile'),
  // The second OS handoff for the same resolved file: show it in the file manager instead of opening it.
  artifactRevealFile: artifactCommand('artifacts:reveal-file', 'revealFile'),
  artifactReadPreview: artifactCommand('artifacts:read-preview', 'readPreview'),
  // Availability for many paths in one round-trip: a transcript card asked this question one file at a time,
  // and each ask resolved (and checksummed) the whole file to answer yes/no.
  artifactProbeAvailability: artifactCommand('artifacts:probe-availability', 'probeAvailability'),
  artifactReconcilePending: artifactCommand(
    'artifacts:reconcile-pending',
    'reconcilePendingArtifacts'
  ),
  artifactWriteUserEditedVersion: artifactCommand(
    'artifacts:write-user-edited-version',
    'writeUserEditedVersion'
  ),
  // P13: 「以这一版为准」. Grouped beside the edit it is a sibling of: both publish a new Version from an
  // existing one, and the difference (bytes typed by a reader vs. bytes read back from vN) is in the handler.
  artifactRestoreVersion: artifactCommand('artifacts:restore-version', 'restoreVersion'),
  // The composer's explicit Generate image entry: one provider call, one finalized Version.
  artifactGenerateImage: artifactCommand('artifacts:generate-image', 'generateImage'),
  artifactResolveVersionDescriptors: artifactCommand(
    'artifacts:resolve-version-descriptors',
    'resolveVersionDescriptors'
  ),
  // Re-runs a recorded version and compares the result with what it recorded producing.
  artifactReplayVersion: artifactCommand('artifacts:replay-version', 'replayVersion'),
  // Grades a version's reproducibility (R0–R3) from the same facts the agent's tool reads.
  artifactCheckReproduction: artifactCommand('artifacts:check-reproduction', 'checkReproduction'),
  lifecycleClientId: defineApplicationCommand<'lifecycle:client-id', readonly [], string>(
    'lifecycle:client-id'
  ),
  previewDelete: previewCommand('preview:delete', 'delete'),
  previewLoad: previewCommand('preview:load', 'load'),
  previewLoadRemoteStructure: previewCommand(
    'preview:load-remote-structure',
    'loadRemoteStructure'
  ),
  previewSave: previewCommand('preview:save', 'save'),
  previewResourceAcquire: defineApplicationCommand<
    'preview-resources:acquire',
    readonly [request: PreviewResources.AcquireManagedPreviewRequest],
    PreviewResources.ManagedPreviewResource
  >('preview-resources:acquire'),
  previewResourceReadRange: defineApplicationCommand<
    'preview-resources:read-range',
    readonly [request: PreviewResources.ReadManagedPreviewRangeRequest],
    PreviewResources.ManagedPreviewRangeResult
  >('preview-resources:read-range'),
  previewResourceRelease: defineApplicationCommand<
    'preview-resources:release',
    readonly [request: PreviewResources.ReleaseManagedPreviewRequest],
    void
  >('preview-resources:release'),
  projectFilesGetOverview: projectFilesCommand('project-files:get-overview', 'getOverview'),
  // Batched counts: the user-case section ranks every project that ran, one read instead of one per project.
  projectFilesGetOverviews: projectFilesCommand('project-files:get-overviews', 'getOverviews'),
  projectFilesListArtifactGroups: projectFilesCommand(
    'project-files:list-artifact-groups',
    'listArtifactGroups'
  ),
  projectFilesListFiles: projectFilesCommand('project-files:list-files', 'listFiles'),
  // One read for many projects: the Home page asked for each project's kinds separately, and that fan-out is
  // what made the chips pay N engine round-trips at startup.
  projectFilesListKinds: projectFilesCommand('project-files:list-kinds', 'listKinds'),
  projectFilesRepairIndex: projectFilesCommand('project-files:repair-index', 'repairIndex'),
  projectFilesSearchArtifacts: projectFilesCommand(
    'project-files:search-artifacts',
    'searchArtifacts'
  ),
  searchQuery: defineApplicationCommand<
    'search:query',
    readonly [request: Search.GlobalSearchRequest],
    Search.GlobalSearchResponse
  >('search:query'),
  searchEvidence: defineApplicationCommand<
    'search:evidence',
    readonly [request: SearchEvidence.SearchEvidenceRequest],
    SearchEvidence.SearchEvidenceResponse
  >('search:evidence'),
  projectCreate: projectCommand('projects:create', 'create'),
  projectUpdateArchive: projectCommand('projects:update-archive', 'updateArchive'),
  projectDelete: defineApplicationCommand<
    'projects:delete',
    readonly [request: Projects.DeleteProjectRequest],
    Projects.ProjectDeletionOutcome
  >('projects:delete'),
  projectGet: projectCommand('projects:get', 'get'),
  projectList: projectCommand('projects:list', 'list'),
  projectUpdate: projectCommand('projects:update', 'update'),
  sessionDelete: sessionCommand('sessions:delete-session', 'deleteSession'),
  sessionExportConversation: electronCommand(
    'sessions:export-conversation',
    'exportConversationFromInvokingWindow'
  ),
  sessionListCatalog: sessionCommand('sessions:list-catalog', 'listCatalog'),
  sessionLoadAll: sessionCommand('sessions:load-all', 'loadAll'),
  sessionReadDocument: sessionCommand('sessions:read-document', 'readDocument'),
  sessionReadNotebookUsage: sessionCommand('sessions:read-notebook-usage', 'readNotebookUsage'),
  sessionSaveManifest: sessionCommand('sessions:save-manifest', 'saveManifest'),
  sessionUpdateArchive: sessionCommand('sessions:update-archive', 'updateArchive'),
  sessionSave: defineApplicationCommand<
    'sessions:save-session',
    readonly [
      session: SessionPersistence.PersistedChatSession,
      options?: SessionPersistence.SaveSessionOptions
    ],
    SessionPersistence.PersistedChatSession
  >('sessions:save-session'),
  uploadAbortTransfer: uploadCommand('uploads:abort-transfer', 'abortTransfer'),
  uploadAppendTransfer: uploadCommand('uploads:append-transfer', 'appendTransfer'),
  uploadBeginTransfer: uploadCommand('uploads:begin-transfer', 'beginTransfer'),
  uploadClaimLocalFile: uploadCommand('uploads:claim-local-file', 'claimLocalFile'),
  uploadDelete: uploadCommand('uploads:delete', 'deleteUpload'),
  uploadFinalizeSession: uploadCommand('uploads:finalize-session', 'finalizeSession'),
  uploadFinishTransfer: uploadCommand('uploads:finish-transfer', 'finishTransfer'),
  uploadReadPreview: uploadCommand('uploads:read-preview', 'readPreview'),
  uploadStageLocalFile: electronCommand('uploads:stage-local-file', 'stageLocalFileWithProgress'),
  uploadStageLocalPath: uploadCommand('uploads:stage-local-path', 'stageLocalPath'),
  uploadTransferStatus: uploadCommand('uploads:transfer-status', 'transferStatus')
})

const dataContentApplicationCommandGroups = Object.freeze([
  defineApplicationCommandGroup('artifacts', [
    dataContentApplicationCommands.artifactFinalizeRun,
    dataContentApplicationCommands.artifactGenerateCodeReconstruction,
    dataContentApplicationCommands.artifactGetCodeReconstruction,
    dataContentApplicationCommands.artifactGetLineage,
    dataContentApplicationCommands.artifactGetVersionExecution,
    dataContentApplicationCommands.artifactGetVersionMessages,
    dataContentApplicationCommands.artifactGetVersionProvenance,
    dataContentApplicationCommands.artifactGetVersionReview,
    dataContentApplicationCommands.artifactVerifyReading,
    dataContentApplicationCommands.artifactListProjectFiles,
    dataContentApplicationCommands.artifactOpenFile,
    dataContentApplicationCommands.artifactRevealFile,
    dataContentApplicationCommands.artifactProbeAvailability,
    dataContentApplicationCommands.artifactReadPreview,
    dataContentApplicationCommands.artifactReconcilePending,
    dataContentApplicationCommands.artifactReplayVersion,
    dataContentApplicationCommands.artifactCheckReproduction,
    dataContentApplicationCommands.artifactResolveVersionDescriptors,
    dataContentApplicationCommands.artifactWriteUserEditedVersion,
    dataContentApplicationCommands.artifactRestoreVersion,
    dataContentApplicationCommands.artifactGenerateImage
  ] as const),
  defineApplicationCommandGroup('lifecycle', [
    dataContentApplicationCommands.lifecycleClientId
  ] as const),
  defineApplicationCommandGroup('preview', [
    dataContentApplicationCommands.previewDelete,
    dataContentApplicationCommands.previewLoad,
    dataContentApplicationCommands.previewLoadRemoteStructure,
    dataContentApplicationCommands.previewSave
  ] as const),
  defineApplicationCommandGroup('preview-resources', [
    dataContentApplicationCommands.previewResourceAcquire,
    dataContentApplicationCommands.previewResourceReadRange,
    dataContentApplicationCommands.previewResourceRelease
  ] as const),
  defineApplicationCommandGroup('project-files', [
    dataContentApplicationCommands.projectFilesGetOverview,
    dataContentApplicationCommands.projectFilesGetOverviews,
    dataContentApplicationCommands.projectFilesListArtifactGroups,
    dataContentApplicationCommands.projectFilesListFiles,
    dataContentApplicationCommands.projectFilesListKinds,
    dataContentApplicationCommands.projectFilesRepairIndex,
    dataContentApplicationCommands.projectFilesSearchArtifacts,
    dataContentApplicationCommands.searchQuery,
    dataContentApplicationCommands.searchEvidence
  ] as const),
  defineApplicationCommandGroup('projects', [
    dataContentApplicationCommands.projectCreate,
    dataContentApplicationCommands.projectUpdateArchive,
    dataContentApplicationCommands.projectDelete,
    dataContentApplicationCommands.projectGet,
    dataContentApplicationCommands.projectList,
    dataContentApplicationCommands.projectUpdate
  ] as const),
  defineApplicationCommandGroup('sessions', [
    dataContentApplicationCommands.sessionDelete,
    dataContentApplicationCommands.sessionExportConversation,
    dataContentApplicationCommands.sessionListCatalog,
    dataContentApplicationCommands.sessionLoadAll,
    dataContentApplicationCommands.sessionReadDocument,
    dataContentApplicationCommands.sessionReadNotebookUsage,
    dataContentApplicationCommands.sessionSaveManifest,
    dataContentApplicationCommands.sessionUpdateArchive,
    dataContentApplicationCommands.sessionSave
  ] as const),
  defineApplicationCommandGroup('uploads', [
    dataContentApplicationCommands.uploadAbortTransfer,
    dataContentApplicationCommands.uploadAppendTransfer,
    dataContentApplicationCommands.uploadBeginTransfer,
    dataContentApplicationCommands.uploadClaimLocalFile,
    dataContentApplicationCommands.uploadDelete,
    dataContentApplicationCommands.uploadFinalizeSession,
    dataContentApplicationCommands.uploadFinishTransfer,
    dataContentApplicationCommands.uploadReadPreview,
    dataContentApplicationCommands.uploadStageLocalFile,
    dataContentApplicationCommands.uploadStageLocalPath,
    dataContentApplicationCommands.uploadTransferStatus
  ] as const)
] as const)

const assertLocalCaller = (
  invocation: ApplicationInvocation<readonly unknown[]>,
  name: string
): void => {
  if (invocation.callerContext.location !== 'local') {
    throw new Error(`Channel only available from the local app: ${name}`)
  }
}

const assertElectronCaller = (
  invocation: ApplicationInvocation<readonly unknown[]>,
  name: string
): void => {
  if (invocation.callerContext.surface !== 'electron') {
    throw new Error(`Channel only available from the Electron app: ${name}`)
  }
}

// Repository commits remain authoritative if compatibility publication fails, matching the current
// lifecycle broadcaster's non-fatal behavior.
const publishLifecycle = <Channel extends keyof ApplicationEventMap>(
  events: ApplicationEventPublisher,
  channel: Channel,
  payload: ApplicationEventMap[Channel]
): void => {
  try {
    events.publish(channel, payload)
  } catch {
    // A disconnected renderer cannot turn an already-committed mutation into a failed command.
  }
}

// Production composition registers all bounded command groups atomically; this group must not be
// exposed through a live transport in isolation.
const registerDataContentApplicationCommands = (
  registrar: ApplicationCommandRegistrar,
  dependencies: DataContentApplicationCommandDependencies
): ApplicationCommandInstallation => {
  const scope = registrar.createScope()

  try {
    scope.registerGroup(dataContentApplicationCommandGroups[0], {
      'artifacts:finalize-run': async ({ args }) => {
        try {
          return {
            ok: true as const,
            artifacts: await dependencies.artifacts.finalizeRunArtifacts(args[0])
          }
        } catch (error) {
          if (!(error instanceof ArtifactOwnershipPersistenceRaceError)) throw error
          return {
            ok: false as const,
            code: Artifacts.ARTIFACT_OWNERSHIP_PERSISTENCE_RACE,
            message: error.message
          }
        }
      },
      'artifacts:generate-code-reconstruction': ({ args }) =>
        dependencies.artifacts.generateCodeReconstruction(args[0]),
      'artifacts:get-code-reconstruction': ({ args }) =>
        dependencies.artifacts.getCodeReconstruction(args[0]),
      'artifacts:get-lineage': ({ args }) => dependencies.artifacts.getLineage(args[0]),
      'artifacts:get-version-execution': ({ args }) =>
        dependencies.artifacts.getVersionExecution(args[0]),
      'artifacts:get-version-messages': ({ args }) =>
        dependencies.artifacts.getVersionMessages(args[0]),
      'artifacts:get-version-provenance': ({ args }) =>
        dependencies.artifacts.getVersionProvenance(args[0]),
      'artifacts:get-version-review': ({ args }) =>
        dependencies.artifacts.getVersionReview(args[0]),
      'artifacts:verify-reading': ({ args }) => dependencies.artifacts.verifyReading(args[0]),
      'artifacts:list-project-files': ({ args }) =>
        dependencies.artifacts.listProjectFiles(args[0]),
      'artifacts:open-file': (invocation) => {
        assertLocalCaller(invocation, dataContentApplicationCommands.artifactOpenFile.name)
        return dependencies.artifacts.openFile(invocation.args[0])
      },
      'artifacts:reveal-file': (invocation) => {
        assertLocalCaller(invocation, dataContentApplicationCommands.artifactRevealFile.name)
        return dependencies.artifacts.revealFile(invocation.args[0])
      },
      'artifacts:read-preview': ({ args }) => dependencies.artifacts.readPreview(args[0]),
      'artifacts:probe-availability': ({ args }) =>
        dependencies.artifacts.probeAvailability(args[0]),
      'artifacts:reconcile-pending': ({ args }) =>
        dependencies.artifacts.reconcilePendingArtifacts(args[0]),
      'artifacts:replay-version': ({ args }) => dependencies.artifacts.replayVersion(args[0]),
      'artifacts:check-reproduction': ({ args }) =>
        dependencies.artifacts.checkReproduction(args[0]),
      'artifacts:resolve-version-descriptors': ({ args }) =>
        dependencies.artifacts.resolveVersionDescriptors(args[0]),
      'artifacts:write-user-edited-version': ({ args }) =>
        dependencies.artifacts.writeUserEditedVersion(args[0]),
      'artifacts:restore-version': ({ args }) => dependencies.artifacts.restoreVersion(args[0]),
      'artifacts:generate-image': ({ args }) => dependencies.artifacts.generateImage(args[0])
    })
    scope.registerGroup(dataContentApplicationCommandGroups[1], {
      'lifecycle:client-id': ({ callerContext }) => callerContext.lifecycleClientId
    })
    scope.registerGroup(dataContentApplicationCommandGroups[2], {
      'preview:delete': ({ args }) => dependencies.preview.delete(args[0]),
      'preview:load': ({ args }) => dependencies.preview.load(args[0]),
      'preview:load-remote-structure': ({ args }) =>
        dependencies.preview.loadRemoteStructure(args[0]),
      'preview:save': ({ args }) => dependencies.preview.save(args[0])
    })
    scope.registerGroup(dataContentApplicationCommandGroups[3], {
      'preview-resources:acquire': ({ args, callerLease }) =>
        dependencies.managedPreview.acquire(callerLease, args[0]),
      'preview-resources:read-range': ({ args, callerLease }) =>
        dependencies.managedPreview.readRange(callerLease, args[0]),
      'preview-resources:release': ({ args, callerLease }) =>
        dependencies.managedPreview.release(callerLease, args[0])
    })
    scope.registerGroup(dataContentApplicationCommandGroups[4], {
      'project-files:get-overview': ({ args }) => dependencies.projectFiles.getOverview(args[0]),
      'project-files:get-overviews': ({ args }) => dependencies.projectFiles.getOverviews(args[0]),
      'project-files:list-artifact-groups': ({ args }) =>
        dependencies.projectFiles.listArtifactGroups(args[0]),
      'project-files:list-files': ({ args }) => dependencies.projectFiles.listFiles(args[0]),
      'project-files:list-kinds': ({ args }) => dependencies.projectFiles.listKinds(args[0]),
      'project-files:repair-index': ({ args }) => dependencies.projectFiles.repairIndex(args[0]),
      'project-files:search-artifacts': ({ args }) =>
        dependencies.projectFiles.searchArtifacts(args[0]),
      'search:query': ({ args }) => dependencies.search.query(args[0]),
      'search:evidence': ({ args }) => dependencies.search.evidence(args[0])
    })
    scope.registerGroup(dataContentApplicationCommandGroups[5], {
      'projects:create': async ({ args }) => {
        const project = await dependencies.projects.create(args[0])
        publishLifecycle(dependencies.events, LIFECYCLE_CHANNELS.projectCreated, project)
        return project
      },
      'projects:delete': async ({ args }) => {
        const outcome = await dependencies.projects.delete(args[0].id)
        publishLifecycle(dependencies.events, LIFECYCLE_CHANNELS.projectDeleted, {
          projectId: args[0].id
        })
        return outcome
      },
      'projects:get': ({ args }) => dependencies.projects.get(args[0]),
      'projects:list': () => dependencies.projects.list(),
      'projects:update-archive': async ({ args }) => {
        const project = await dependencies.projects.updateArchive(args[0])
        publishLifecycle(dependencies.events, LIFECYCLE_CHANNELS.projectUpdated, project)
        return project
      },
      'projects:update': async ({ args }) => {
        const project = await dependencies.projects.update(args[0])
        publishLifecycle(dependencies.events, LIFECYCLE_CHANNELS.projectUpdated, project)
        return project
      }
    })
    scope.registerGroup(dataContentApplicationCommandGroups[6], {
      'sessions:delete-session': ({ args }) =>
        dependencies.withDataRootWrite(async () => {
          // The receipt (what the deletion released from disk) is returned, not swallowed: the caller
          // that asked for an irreversible action gets the figure it can show.
          const result = await dependencies.sessions.deleteSession(args[0])
          publishLifecycle(dependencies.events, LIFECYCLE_CHANNELS.sessionDeleted, args[0])
          return result
        }),
      'sessions:export-conversation': (invocation) => {
        assertElectronCaller(
          invocation,
          dataContentApplicationCommands.sessionExportConversation.name
        )
        return dependencies.electron.exportConversationFromInvokingWindow(invocation)
      },
      'sessions:list-catalog': () =>
        dependencies.withDataRootWrite(() => dependencies.sessions.listCatalog()),
      'sessions:load-all': ({ args }) =>
        dependencies.withDataRootWrite(() => dependencies.sessions.loadAll(args[0])),
      'sessions:read-document': ({ args }) =>
        dependencies.withDataRootWrite(() =>
          dependencies.sessions.readDocument(args[0].projectId, args[0].sessionId)
        ),
      // A read, not a write: it walks one session's run-data directory. Wrapped in the same data-root guard
      // as its siblings so a root change in flight cannot make it answer for the wrong tree.
      'sessions:read-notebook-usage': ({ args }) =>
        dependencies.withDataRootWrite(() =>
          dependencies.sessions.readNotebookUsage(args[0].projectId, args[0].sessionId)
        ),
      'sessions:save-manifest': ({ args }) =>
        dependencies.withDataRootWrite(() => dependencies.sessions.saveManifest(args[0])),
      'sessions:update-archive': (invocation) => {
        const originClientId = invocation.callerContext.lifecycleClientId
        return dependencies.withDataRootWrite(async () => {
          const session = await dependencies.sessions.updateArchive(invocation.args[0])
          publishLifecycle(dependencies.events, LIFECYCLE_CHANNELS.sessionUpdated, {
            session,
            originClientId
          })
          return session
        })
      },
      'sessions:save-session': (invocation) => {
        const originClientId = invocation.callerContext.lifecycleClientId
        return dependencies.withDataRootWrite(async () => {
          const result = await dependencies.sessions.saveSession(
            invocation.args[0],
            invocation.args[1]
          )
          publishLifecycle(
            dependencies.events,
            result.created ? LIFECYCLE_CHANNELS.sessionCreated : LIFECYCLE_CHANNELS.sessionUpdated,
            { session: result.session, originClientId }
          )
          return result.session
        })
      }
    })
    scope.registerGroup(dataContentApplicationCommandGroups[7], {
      'uploads:abort-transfer': (invocation) => dependencies.uploads.abortTransfer(invocation),
      'uploads:append-transfer': (invocation) => dependencies.uploads.appendTransfer(invocation),
      'uploads:begin-transfer': (invocation) => dependencies.uploads.beginTransfer(invocation),
      'uploads:claim-local-file': (invocation) => dependencies.uploads.claimLocalFile(invocation),
      'uploads:delete': (invocation) => dependencies.uploads.deleteUpload(invocation),
      'uploads:finalize-session': (invocation) => dependencies.uploads.finalizeSession(invocation),
      'uploads:finish-transfer': (invocation) => dependencies.uploads.finishTransfer(invocation),
      'uploads:read-preview': (invocation) => dependencies.uploads.readPreview(invocation),
      'uploads:stage-local-file': (invocation) => {
        assertElectronCaller(invocation, dataContentApplicationCommands.uploadStageLocalFile.name)
        return dependencies.electron.stageLocalFileWithProgress(invocation)
      },
      'uploads:stage-local-path': async (invocation) => {
        assertLocalCaller(invocation, dataContentApplicationCommands.uploadStageLocalPath.name)
        const attachment = await dependencies.uploads.stageLocalPath(invocation)
        dependencies.events.publish('project-files:changed', {
          projectId: invocation.args[0].projectId ?? Uploads.DEFAULT_UPLOAD_PROJECT_NAME,
          sessionId: Uploads.STANDALONE_UPLOAD_SESSION_ID,
          sources: ['upload'],
          kind: 'upsert'
        })
        return attachment
      },
      'uploads:transfer-status': (invocation) => dependencies.uploads.transferStatus(invocation)
    })
    return scope.complete()
  } catch (error) {
    scope.rollback()
    throw error
  }
}

export {
  dataContentApplicationCommandGroups,
  dataContentApplicationCommands,
  registerDataContentApplicationCommands
}
export type { DataContentApplicationCommandDependencies }
