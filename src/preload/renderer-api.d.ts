import type { SetBuiltinAgentRequest } from '../shared/builtin-agent'
import type {
  PureBioRuntimeInstallResult,
  PureBioRuntimeRemoveResult,
  PureBioRuntimeView
} from '../shared/purebio-runtime'
import type {
  KnowledgeCopySweep,
  KnowledgeOverview,
  KnowledgeRegistration,
  KnowledgeSearchResponse,
  KnowledgeSource
} from '../shared/knowledge'
import type {
  PluginCatalogRequest,
  PluginCatalogResult,
  PluginSourceCandidatePreview,
  PluginSourcePreview
} from '../shared/plugin-source'
import type {
  AcpCancelPromptRequest,
  AcpCompactSessionRequest,
  AcpConnectRequest,
  AcpCreateSessionRequest,
  AcpCreateSessionResponse,
  AcpRuntimeEvent,
  AcpDeleteSessionRequest,
  AcpPermissionRequest,
  AcpPermissionResponse,
  AcpPromptRequest,
  AcpResumeSessionRequest,
  AcpRevokePermissionGrantRequest,
  AcpSetPermissionProfileRequest,
  AcpStateSnapshot
} from '../shared/acp'
import type { SessionCatalogResult } from '../shared/session-catalog-summary'
import type { ReviewEvidenceRequest, ReviewEvidenceResponse } from '../shared/review-evidence'
import type { ElicitationRequestView, ElicitationRespondRequest } from '../shared/elicitation'
import type { VisionEvidenceSummary } from '../shared/vision-evidence'
import type {
  AddReferenceResult,
  CollectionItem,
  CreateReferenceCollectionInput,
  CreateReferenceInput,
  Reference,
  ReferenceCollection
} from '../shared/references'
import type {
  CitationDirection,
  CitationDiscoveryResult
} from '../shared/references-citation-discovery'
import type { IdentifierKind } from '../main/references/service'
import type {
  LocalParsingDownloadView,
  LocalParsingModelsView
} from '../main/engines/local-parsing-models'
import type { ReplayVersionRequest, ReplayVersionResult } from '../shared/artifact-replay'
import type {
  ArtifactReproducibilityReport,
  RendererReproductionCheckRequest
} from '../shared/reproducibility'
import type { ReadingVerification, VerifyReadingRequest } from '../shared/reading-fingerprint'
import type {
  FolderGrant,
  FolderGrantRequest,
  FolderGrantRevokeRequest,
  FolderGrantsSnapshot
} from '../shared/folder-grants'
import type { ActivePlanProjection, PlanResponseCommand } from '../shared/session-plan/contract'
import type {
  ArtifactFile,
  ArtifactPreviewResult,
  FinalizeRunArtifactsRequest,
  FinalizeRunArtifactsResult,
  GenerateImageArtifactRequest,
  GenerateImageArtifactResult,
  ListProjectArtifactsRequest,
  OpenArtifactFileRequest,
  ReadArtifactPreviewRequest,
  ProbeArtifactAvailabilityRequest,
  ProbeArtifactAvailabilityResult,
  ReconcilePendingArtifactsRequest,
  ResolveArtifactVersionDescriptorsRequest,
  WriteUserEditedVersionRequest,
  RestoreArtifactVersionRequest,
  RestoreArtifactVersionResult
} from '../shared/artifacts'
import type {
  ArtifactLineageProvenance,
  ArtifactVersionDescriptor,
  ArtifactVersionExecutionProvenance,
  ArtifactVersionMessagesProvenance,
  ArtifactVersionProvenance,
  ArtifactVersionReviewProvenance,
  GetArtifactLineageRequest,
  GetArtifactVersionProvenanceRequest
} from '../shared/artifact-provenance'
import type {
  ArtifactCodeReconstructionState,
  GenerateArtifactCodeReconstructionRequest,
  GetArtifactCodeReconstructionRequest
} from '../shared/artifact-code-reconstruction'
import type {
  SaveBlobFileRequest,
  SaveBlobFileResult,
  SaveManagedFileRequest,
  SaveManagedFileResult,
  SaveSessionArtifactsRequest,
  SaveSessionArtifactsResult
} from '../shared/file-save'
import type {
  ContributionTemplateExportResult,
  SpecialistPackageReportSaveResult,
  SpecialistExportPreview,
  SpecialistExportRequest,
  SpecialistExportSaveResult
} from '../shared/specialist-package'
import type {
  CancelComputeJobResult,
  ComputeApprovalDecision,
  ComputeApprovalRequest,
  ComputeHost,
  CreateComputeHostRequest,
  DeleteComputeHostRequest,
  DetailsAuthor,
  JobSummary,
  ProbeResult
} from '../shared/compute'
import type { BackgroundDelivery } from '../shared/background-delivery'
import type { DirListing, DownloadDest, LocalFile } from '../shared/remote-fs'
import type { LocalDirListing, LocalRoots } from '../shared/local-fs'
import type { ExportSupportBundleResult, RendererFailureReport } from '../shared/diagnostics'
import type { OpenLogFileResult, RevealLogFileResult } from '../shared/logs'
import type {
  NotificationClearRequest,
  NotificationDeleteRequest,
  NotificationInboxChanged,
  NotificationInboxSnapshot,
  NotificationMarkAllReadRequest,
  NotificationMarkReadRequest,
  NotificationMarkSessionCompletionsReadRequest,
  OpenSessionFromNotificationRequest,
  UnreadTaskViewState
} from '../shared/notifications'
import type {
  ProjectDeletedEvent,
  SessionDeletedEvent,
  SessionUpsertEvent
} from '../shared/lifecycle-events'
import type { HandoffLifecycleChange } from '../shared/handoff-lifecycle'
import type {
  PermissionGrantMutationView,
  PermissionGrantRestoreRequest,
  PermissionGrantRevokeRequest,
  PermissionGrantSnapshot,
  PermissionGrantUndoExtendRequest,
  PermissionGrantUndoReceipt,
  PermissionGrantsChangedEvent,
  RestoreDefaultsPermissionGrants
} from '../shared/permission-grants'
import type { EgressApprovalRequest, EgressApprovalRespondRequest } from '../shared/egress'
import type {
  AppendNotebookCodeCellRequest,
  BeginNotebookCodeCellRequest,
  NotebookAvailableEvent,
  NotebookChangedEvent,
  ExecuteNotebookCodeRequest,
  ExportNotebookAllRequest,
  ExportNotebookAllResult,
  ExportNotebookKernelRequest,
  InspectNotebookVariablesRequest,
  InspectNotebookVariablesResult,
  ExportNotebookResult,
  FinishNotebookCodeCellRequest,
  NotebookLanguage,
  NotebookRunSummary,
  NotebookSessionReference,
  NotebookSessionRequest,
  NotebookSessionState,
  RunNotebookCellRequest
} from '../shared/notebook'
import type {
  NotebookRuntimeBinding,
  NotebookRuntimeBindingRequest,
  NotebookRuntimeBindings,
  NotebookRuntimeListing
} from '../shared/notebook-runtime'
import type {
  ImportLockRequest,
  ImportLockResult,
  NamedEnvironmentRequest,
  NamedEnvironmentResult,
  ProvisionProgress,
  ProvisionStatus
} from '../shared/notebook-env'
import type {
  DiscoveredInterpreter,
  EnvPackage,
  RuntimeEnablement,
  RuntimePackageMutation,
  RuntimePackageMutationResult,
  RuntimeUsage,
  RuntimeSelection,
  RuntimeSurvey
} from '../shared/notebook-runtime'
import type { StructureRemoteLoadResult } from '../shared/structure-remote-source'
import type {
  DeletePreviewStateRequest,
  LoadPreviewStateRequest,
  PersistedPreviewState,
  SavePreviewStateRequest
} from '../shared/preview-state'
import type {
  OfficePreviewAttachResult,
  OfficePreviewOpenRequest,
  OfficePreviewOpenResult,
  OfficePreviewRuntimeState
} from '../shared/office-preview'
import type {
  AcquireManagedPreviewRequest,
  ManagedPreviewRangeResult,
  ManagedPreviewResource,
  ReadManagedPreviewRangeRequest,
  ReleaseManagedPreviewRequest
} from '../shared/preview-resources'
import type {
  CreateProjectRequest,
  DeleteProjectRequest,
  Project,
  ProjectDeletionOutcome,
  UpdateProjectArchiveRequest,
  UpdateProjectRequest
} from '../shared/projects'
import type { RoCrateExportRequest, RoCrateExportResult } from '../shared/ro-crate-export'
import type { RoCrateInspectRequest, RoCrateInspectResult } from '../shared/ro-crate-inspect'
import type {
  ArtifactGroupPage,
  GetProjectFilesOverviewRequest,
  GetProjectFilesOverviewsRequest,
  ListArtifactGroupsRequest,
  ListProjectFileKindsRequest,
  ListProjectFilesRequest,
  ProjectFileKindsSummary,
  ProjectFilesChangedEvent,
  ProjectFilesOverview,
  ProjectFilesOverviewEntry,
  ProjectFilesPage,
  SearchArtifactsRequest,
  SearchArtifactsResult
} from '../shared/project-files'
import type {
  DeleteSessionRequest,
  DeleteSessionResult,
  LoadAllSessionsResult,
  PersistedChatSession,
  ReadSessionDocumentRequest,
  ReadSessionNotebookUsageRequest,
  SessionNotebookUsage,
  SaveSessionOptions,
  SaveSessionManifestRequest,
  UpdateSessionArchiveRequest
} from '../shared/session-persistence'
import type {
  SessionPersistenceFlushRequest,
  SessionPersistenceFlushResponse
} from '../shared/session-persistence-flush'
import type {
  ExportConversationRequest,
  ExportConversationResult
} from '../shared/conversation-export'
import type {
  ExportSessionPackageRequest,
  ExportSessionPackageResult
} from '../shared/session-package'
import type {
  SessionPackageImportPreview,
  SessionPackageImportRecord,
  SessionPackageImportRequest,
  SessionPackageImportResult
} from '../shared/session-package-import'
import type { RecordSheetOutcome, RecordSheetRequest } from '../shared/record-sheet'
import type {
  ClaudeDetectResult,
  ClaudeInstallEvent,
  ClaudeInstallResult,
  DeleteProviderRequest,
  EnvironmentCheckResult,
  InstallClaudeRequest,
  InstallCodebuddyRequest,
  InstallCodexRequest,
  InstallOpencodeRequest,
  MemorySettings,
  CredentialView,
  CredentialTestResult,
  SetCredentialRequest,
  TestCredentialRequest,
  EgressSettings,
  ExecutionProtectionCommandRequest,
  ExecutionProtectionCommandResult,
  FunctionModelCommandRequest,
  FunctionModelCommandResult,
  SkillAvailabilityCommandRequest,
  SkillAvailabilityCommandResult,
  ProxySettings,
  ExternalComputeEndpoint,
  CreateExternalComputeEndpointRequest,
  Preflight,
  RefreshProviderModelsRequest,
  RefreshProviderModelsResult,
  SetActiveProviderRequest,
  SetPackageMirrorRequest,
  SetAgentFrameworkRequest,
  SetChemistryToolsEnabledRequest,
  SetConversationSkillImportEnabledRequest,
  SetNotificationsEnabledRequest,
  SetBuiltinAgentRequest,
  SetClosePreferenceRequest,
  SetDefaultPermissionProfileRequest,
  SetAppIconVariantRequest,
  SetExportAttributionRequest,
  SetUiLanguageRequest,
  SetReasoningEffortRequest,
  SetVisionModelRequest,
  SetScenarioModelRequest,
  SetSkillEnabledRequest,
  SettingsSnapshot,
  AppIconPreview,
  SkillDetailView,
  SkillPayoff,
  SkillView,
  CreateSkillRequest,
  UpdateSkillRequest,
  ForkImportedSkillRequest,
  ForkImportedSkillResult,
  DeleteSkillRequest,
  ExportSkillRequest,
  ExportSkillResult,
  ImportSkillRequest,
  ImportSkillResult,
  ImportSkillZipRequest,
  ImportSkillZipBatchRequest,
  ImportSkillZipBatchResult,
  ImportAgentHomeSkillsRequest,
  ImportAgentHomeSkillsResult,
  AgentHomeSkillView,
  PreviewAgentHomeSkillRequest,
  PreviewGitHubSkillRequest,
  PreviewSkillZipRequest,
  SkillBundlePreviewResult,
  SkillImportPreviewContent,
  ScanRepoRequest,
  ScanRepoResult,
  ConnectorsSnapshot,
  ConnectorDetailView,
  ConnectorTemplateExportPreview,
  ConnectorTemplateSelectionResult,
  SelectCustomServerTemplateRequest,
  ExportCustomServerTemplateRequest,
  ExportCustomServerTemplateResult,
  SetConnectorEnabledRequest,
  SetConnectorsEnabledRequest,
  SetConnectorsEnabledResult,
  SetConnectorAutoAllowRequest,
  SetToolPermissionRequest,
  SetNcbiCredentialsRequest,
  AddCustomServerRequest,
  AuthenticateCustomServerRequest,
  SetCustomServerEnabledRequest,
  RemoveCustomServerRequest,
  UpdateCustomServerRequest,
  ConnectorApprovalRequest,
  ConversationSkillImportApprovalRequest,
  ConversationSkillImportApprovalResponse,
  RespondApprovalRequest,
  UpsertProviderRequest,
  ValidateProviderRequest,
  ValidateProviderResult
} from '../shared/settings'
import type { PackageMirror } from '../shared/mirror'
import type { NetworkInfo } from '../shared/network'
import type {
  ActiveSessionInfo,
  DataRootInspection,
  DataRootValidationResult,
  DuplicateSweepOutcome,
  MigrationOutcome,
  MigrationProgress,
  RevealAppStorageResult,
  StorageInfo
} from '../shared/storage'
import type { CliLauncherStatus } from '../shared/cli'
import type { AppInfo, DownloadProgress, UpdateStatus } from '../shared/update'
import type {
  AppendUploadTransferRequest,
  BeginUploadTransferRequest,
  DeleteUploadRequest,
  FinalizeUploadSessionRequest,
  StageLocalPathUploadRequest,
  UploadTransferProgress,
  UploadTransferRequest,
  UploadTransferStatus,
  UploadedAttachment
} from '../shared/uploads'
import type {
  ReviewWithChecks,
  ReviewRunRequest,
  ReviewRunResult,
  ReviewSessionRequest,
  ReviewSuppressionEvent,
  ReviewUpdateEvent,
  VerificationChecklist,
  VerificationChecklistMutationRequest,
  ContextSummaryChunkView
} from '../shared/reviewer'
import type { RoutineConfigureRequest, RoutineSchedule } from '../shared/routine'
import type {
  EndpointRegisterRequest,
  ManagedEndpoint,
  ManagedEndpointView
} from '../shared/endpoint'
import type { AnnotationSetRequest, FileAnnotation } from '../shared/annotation'
import type { SessionBookmark, SessionBookmarkInput } from '../shared/bookmark'
import type { PdfAnnotation } from '../shared/pdf-annotations'
import type {
  PdfAnnotationAnchorRequest,
  PdfAnnotationCreateRequest,
  PdfAnnotationExportOutcome,
  PdfAnnotationExportRequest,
  PdfAnnotationImportOutcome,
  PdfAnnotationListResult,
  PdfAnnotationReattachRequest,
  PdfAnnotationReattachResult,
  PdfAnnotationRemoveRequest,
  PdfAnnotationRemoveResult
} from '../shared/pdf-annotation-surface'
import type { GlobalSearchPin, GlobalSearchPinFilters } from '../shared/global-search-pins'
import type {
  PdfOpenResult,
  PdfOutlineResult,
  PdfPagesResult,
  PdfScanResult,
  PdfTablesResult,
  PdfTranslationWindowRequest,
  PdfTranslationWindowResult
} from '../shared/pdf'
import type { OcrRecogniseOutcome, OcrRecogniseRequest } from '../shared/ocr'
import type {
  CaseBundleExportOutcome,
  CaseBundleExportRequest,
  CaseBundleImportOutcome,
  CaseBundleImportRequest
} from '../shared/case-bundle'
import type { FigureReviewRequest, FigureReviewResult } from '../shared/figure'
import type { HostQueryResult } from '../shared/host-query'
import type {
  ApproveRemotePairingRequest,
  RemoteAccessSnapshot,
  RemotePairingRequestId,
  RevokeRemoteBrowserRequest,
  SetRemoteAccessModeRequest
} from '../shared/remote-access'
import type {
  CreateSpecialistRequest,
  UpdateSpecialistRequest,
  SetSpecialistEnabledRequest,
  DuplicateSpecialistRequest,
  SpecialistListItem,
  SpecialistProfileView,
  SetSessionSpecialistRequest,
  SetSessionSpecialistResponse,
  ResolveSessionSpecialistRequest,
  SessionSpecialistResolution,
  PendingSwitchBroadcast,
  CompletionHandoffLifecycleEvent,
  CompletionHandoffCommand
} from '../shared/specialist'
import type {
  SpecialistPackageCandidatePreview,
  SpecialistPackageInstallRequest,
  SpecialistPackageInstallResult,
  SpecialistDeletePreview,
  SpecialistDeleteRequest,
  SpecialistDeleteResult
} from '../shared/specialist-package'
import type {
  AddMarketplaceSourceRequest,
  CancelMarketplaceCandidateRequest,
  GetMarketplaceReleaseRequest,
  InspectGitHubMarketplaceSourceRequest,
  ListMarketplaceRequest,
  MarketplaceDownloadProgress,
  MarketplaceInstallPreview,
  MarketplaceInstallRequest,
  MarketplaceInstallResult,
  MarketplaceSnapshot,
  MarketplaceSourceCandidate,
  MarketplaceSourceView,
  MarketplaceSpecialistRelease,
  PrepareMarketplaceInstallRequest,
  RemoveMarketplaceSourceRequest
} from '../shared/specialist-marketplace'
import type {
  CloseConfirmRequest,
  CloseConfirmResponse,
  WindowFindAppearance,
  WindowFindRequest,
  WindowFindResult
} from '../shared/window-controls'

type RemoveListener = () => void
type AcpListener<Payload> = (payload: Payload) => void

export interface PureScienceAPI {
  saveBlobFile(request: SaveBlobFileRequest): Promise<SaveBlobFileResult>
  saveManagedFile(request: SaveManagedFileRequest): Promise<SaveManagedFileResult>
  saveSessionArtifacts(request: SaveSessionArtifactsRequest): Promise<SaveSessionArtifactsResult>
  // Host platform (process.platform), e.g. 'win32' | 'darwin' | 'linux'.
  platform: string
  getRuntimeVersions(): {
    electron: string
    chrome: string
    node: string
  }
  lifecycle: {
    getClientId(): Promise<string>
  }
  diagnostics?: {
    reportRendererFailure(report: RendererFailureReport): void
    exportSupportBundle(): Promise<ExportSupportBundleResult>
    listVisionEvidence(request?: {
      sessionId?: string
      projectId?: string
      limit?: number
    }): Promise<VisionEvidenceSummary[]>
  }
  acp: {
    getState(): Promise<AcpStateSnapshot>
    getPlanProjection(projectId: string, sessionId: string): Promise<ActivePlanProjection | null>
    respondPlan(request: PlanResponseCommand): Promise<unknown>
    connect(request?: AcpConnectRequest): Promise<AcpStateSnapshot>
    disconnect(): Promise<AcpStateSnapshot>
    createSession(request?: AcpCreateSessionRequest): Promise<AcpCreateSessionResponse>
    resumeSession(request: AcpResumeSessionRequest): Promise<AcpCreateSessionResponse>
    continueInterruptedTurn(request: AcpContinueInterruptedTurnRequest): Promise<AcpStateSnapshot>
    resetSessionContext(request: AcpResumeSessionRequest): Promise<AcpCreateSessionResponse>
    sendPrompt(request: AcpPromptRequest): Promise<AcpStateSnapshot>
    compactSession(request: AcpCompactSessionRequest): Promise<AcpStateSnapshot>
    cancel(request: AcpCancelPromptRequest): Promise<AcpStateSnapshot>
    deleteSession(request: AcpDeleteSessionRequest): Promise<AcpStateSnapshot>
    respondToPermission(response: AcpPermissionResponse): Promise<AcpStateSnapshot>
    setPermissionProfile(request: AcpSetPermissionProfileRequest): Promise<AcpStateSnapshot>
    revokePermissionGrant(request: AcpRevokePermissionGrantRequest): Promise<AcpStateSnapshot>
    onState(listener: AcpListener<AcpStateSnapshot>): RemoveListener
    onEvent(listener: AcpListener<AcpRuntimeEvent>): RemoveListener
    onPermissionRequest(listener: AcpListener<AcpPermissionRequest>): RemoveListener
    onElicitationRequest(listener: AcpListener<ElicitationRequestView>): RemoveListener
    respondElicitation(request: ElicitationRespondRequest): Promise<boolean>
  }
  permissions: {
    list(): Promise<PermissionGrantSnapshot>
    revoke(request: PermissionGrantRevokeRequest): Promise<PermissionGrantMutationView>
    extendUndo(
      request: PermissionGrantUndoExtendRequest
    ): Promise<PermissionGrantUndoReceipt | undefined>
    restore(request: PermissionGrantRestoreRequest): Promise<PermissionGrantMutationView>
    restoreDefaults(request: RestoreDefaultsPermissionGrants): Promise<PermissionGrantMutationView>
    onChanged(listener: AcpListener<PermissionGrantsChangedEvent>): RemoveListener
  }
  egress: {
    onApprovalRequest(listener: AcpListener<EgressApprovalRequest>): RemoveListener
    respondApproval(request: EgressApprovalRespondRequest): Promise<boolean>
  }
  folderGrants: {
    list(): Promise<FolderGrantsSnapshot>
    grant(request: FolderGrantRequest): Promise<FolderGrant>
    revoke(request: FolderGrantRevokeRequest): Promise<boolean>
  }
  sessions: {
    /**
     * The list tier. Carries each session's identity and metadata but not the active Branch's content,
     * because that content is what makes the full catalog 55 MB; a reader that needs it asks for the one
     * session it is looking at.
     */
    listCatalog(): Promise<SessionCatalogResult>
    loadAll(): Promise<LoadAllSessionsResult>
    /** The document tier: one session's full content, read from its own file rather than by scanning. */
    readDocument(request: ReadSessionDocumentRequest): Promise<PersistedChatSession | undefined>
    /**
     * What this session's own notebook run data occupies on disk. Read before the destructive action, so the
     * confirmation can say what else goes with the conversation; three states, never a silent zero.
     */
    readNotebookUsage(request: ReadSessionNotebookUsageRequest): Promise<SessionNotebookUsage>
    saveSession(
      session: PersistedChatSession,
      options?: SaveSessionOptions
    ): Promise<PersistedChatSession>
    updateArchive(request: UpdateSessionArchiveRequest): Promise<PersistedChatSession>
    deleteSession(request: DeleteSessionRequest): Promise<DeleteSessionResult>
    saveManifest(request: SaveSessionManifestRequest): Promise<void>
    exportConversation(request: ExportConversationRequest): Promise<ExportConversationResult>
    /**
     * Writes a portable `.science` session package next to a path the user picks in a native save
     * dialog. Desktop only: the package needs a real destination and the dialog is the only honest way
     * to obtain one. A refusal is named (cancelled / session-not-found / no-destination / write-failed).
     */
    exportPackage(request: ExportSessionPackageRequest): Promise<ExportSessionPackageResult>
    /** Reads a package and reports what it holds; `null` means the picker was closed. Never writes. */
    previewPackage(request?: { packagePath?: string }): Promise<SessionPackageImportPreview | null>
    /** Lands a previewed package as a new, read-only session. Needs an explicit confirmation. */
    importPackage(request: SessionPackageImportRequest): Promise<SessionPackageImportResult>
    /**
     * The record sheet for one session: who ran it, when, on which model, what it ran, what came out
     * (with hashes this machine recomputed where it could) and what a human had to approve. Read-only.
     */
    recordSheet(request: RecordSheetRequest): Promise<RecordSheetOutcome>
    /**
     * The posture an imported session carries, read from the record beside it (the same file the run
     * guard reads). `null` means this is an ordinary session. Never writes.
     */
    importPosture(request: {
      projectId: string
      sessionId: string
    }): Promise<SessionPackageImportRecord | null>
    onFlushRequest?(listener: AcpListener<SessionPersistenceFlushRequest>): RemoveListener
    sendFlushResponse?(response: SessionPersistenceFlushResponse): void
    onCreated(listener: AcpListener<SessionUpsertEvent>): RemoveListener
    onUpdated(listener: AcpListener<SessionUpsertEvent>): RemoveListener
    onDeleted(listener: AcpListener<SessionDeletedEvent>): RemoveListener
  }
  settings: {
    getPreflight(): Promise<Preflight>
    getSettings(): Promise<SettingsSnapshot>
    isEncryptionAvailable(): Promise<boolean>
    isNpmAvailable(): Promise<boolean>
    checkEnvironment(): Promise<EnvironmentCheckResult>
    detectClaude(): Promise<ClaudeDetectResult>
    detectOpencode(): Promise<SettingsSnapshot>
    detectCodebuddy(): Promise<SettingsSnapshot>
    detectDeepSeekHarness(): Promise<SettingsSnapshot>
    detectHermes(): Promise<SettingsSnapshot>
    detectCodex(): Promise<SettingsSnapshot>
    installClaude(request: InstallClaudeRequest): Promise<ClaudeInstallResult>
    installOpencode(request: InstallOpencodeRequest): Promise<ClaudeInstallResult>
    installDeepSeekHarness(request: InstallDeepSeekHarnessRequest): Promise<ClaudeInstallResult>
    installHermes(request: InstallHermesRequest): Promise<ClaudeInstallResult>
    installCodex(request: InstallCodexRequest): Promise<ClaudeInstallResult>
    installCodebuddy(request: InstallCodebuddyRequest): Promise<ClaudeInstallResult>
    uninstallClaude(): Promise<SettingsSnapshot>
    uninstallOpencode(): Promise<SettingsSnapshot>
    uninstallCodex(): Promise<SettingsSnapshot>
    upsertProvider(request: UpsertProviderRequest): Promise<SettingsSnapshot>
    deleteProvider(request: DeleteProviderRequest): Promise<SettingsSnapshot>
    setActiveProvider(request: SetActiveProviderRequest): Promise<SettingsSnapshot>
    xaiOauthStart(): Promise<{
      session: {
        deviceCode: string
        userCode: string
        verificationUrl: string
        expiresIn: number
        interval: number
      }
      browserOpened: boolean
    }>
    xaiOauthComplete(request: {
      providerId: string
      session: {
        deviceCode: string
        userCode: string
        verificationUrl: string
        expiresIn: number
        interval: number
      }
    }): Promise<void>
    xaiOauthRefresh(request: { providerId: string }): Promise<boolean>
    xaiOauthStatus(request: {
      providerId: string
    }): Promise<{ signedIn: boolean; expiresAt?: number }>
    xaiOauthLogout(request: { providerId: string }): Promise<void>
    setAgentFramework(request: SetAgentFrameworkRequest): Promise<SettingsSnapshot>
    setVisionModel(request: SetVisionModelRequest): Promise<SettingsSnapshot>
    setScenarioModel(request: SetScenarioModelRequest): Promise<SettingsSnapshot>
    setReasoningEffort(request: SetReasoningEffortRequest): Promise<SettingsSnapshot>
    setNotificationsEnabled(request: SetNotificationsEnabledRequest): Promise<SettingsSnapshot>
    /** Built-in runtime switch (PureBio-agent). */
    setBuiltinAgent(request: SetBuiltinAgentRequest): Promise<SettingsSnapshot>
    setConversationSkillImportEnabled(
      request: SetConversationSkillImportEnabledRequest
    ): Promise<SettingsSnapshot>
    /** App-owned chemistry (RDKit) MCP server: off means sessions are handed no chemistry tools. */
    setChemistryToolsEnabled(request: SetChemistryToolsEnabledRequest): Promise<SettingsSnapshot>
    setClosePreference(request: SetClosePreferenceRequest): Promise<SettingsSnapshot>
    setDefaultPermissionProfile(
      request: SetDefaultPermissionProfileRequest
    ): Promise<SettingsSnapshot>
    setAppIconVariant(request: SetAppIconVariantRequest): Promise<SettingsSnapshot>
    // 导出署名与默认许可：写进 RO-Crate 的 author / license。空值 = 清除（导出时不写这两个字段）。
    setExportAuthor(request: SetExportAttributionRequest): Promise<SettingsSnapshot>
    setExportLicense(request: SetExportAttributionRequest): Promise<SettingsSnapshot>
    // Reports the interface language the window is showing (main-process prose follows it).
    setUiLanguage(request: SetUiLanguageRequest): Promise<SettingsSnapshot | undefined>
    listAppIcons(): Promise<AppIconPreview[]>
    validateProvider(request: ValidateProviderRequest): Promise<ValidateProviderResult>
    cancelCodexLogin(): Promise<void>
    cancelClaudeLogin(): Promise<void>
    loginIsolatedCodex(): Promise<ValidateProviderResult>
    logoutIsolatedCodex(): Promise<ValidateProviderResult>
    loginSharedClaude(): Promise<ValidateProviderResult>
    logoutSharedClaude(): Promise<ValidateProviderResult>
    loginIsolatedClaude(token: string): Promise<ValidateProviderResult>
    loginIsolatedClaudeBrowser(): Promise<ValidateProviderResult>
    cancelIsolatedClaudeLogin(): Promise<void>
    logoutIsolatedClaude(): Promise<ValidateProviderResult>
    refreshProviderModels(
      request: RefreshProviderModelsRequest
    ): Promise<RefreshProviderModelsResult>
    markOnboardingComplete(): Promise<SettingsSnapshot>
    getPackageMirror(): Promise<PackageMirror>
    setPackageMirror(request: SetPackageMirrorRequest): Promise<PackageMirror>
    getMemory(): Promise<MemorySettings | undefined>
    setMemory(memory: MemorySettings): Promise<MemorySettings>
    setUseIntent(useIntent: 'commercial' | 'non-commercial'): Promise<SettingsSnapshot>
    getCredentials(): Promise<CredentialView[]>
    getLocalParsingModels(): Promise<LocalParsingModelsView>
    downloadLocalParsingModel(request: {
      id: string
      consent: boolean
    }): Promise<LocalParsingDownloadView>
    getPurebioRuntime(): Promise<PureBioRuntimeView>
    installPurebioRuntime(): Promise<PureBioRuntimeInstallResult>
    uninstallPurebioRuntime(): Promise<PureBioRuntimeRemoveResult>
    getThirdPartyLicenses(): Promise<{ name: string; version: string; license: string }[]>
    setCredential(request: SetCredentialRequest): Promise<CredentialView>
    deleteCredential(id: string): Promise<CredentialView[]>
    testCredential(request: TestCredentialRequest): Promise<CredentialTestResult>
    getEgress(): Promise<EgressSettings | undefined>
    setEgress(egress: EgressSettings): Promise<EgressSettings>
    getAutoApply(): Promise<boolean>
    setAutoApply(enabled: boolean): Promise<boolean>
    getProxy(): Promise<ProxySettings | undefined>
    setProxy(proxy: ProxySettings): Promise<ProxySettings | undefined>
    executionProtection(
      request: ExecutionProtectionCommandRequest
    ): Promise<ExecutionProtectionCommandResult>
    functionModels(request: FunctionModelCommandRequest): Promise<FunctionModelCommandResult>
    skillAvailability(
      request: SkillAvailabilityCommandRequest
    ): Promise<SkillAvailabilityCommandResult>
    getExternalComputeEndpoints(): Promise<ExternalComputeEndpoint[]>
    setExternalComputeEndpoint(
      request: CreateExternalComputeEndpointRequest
    ): Promise<ExternalComputeEndpoint[]>
    deleteExternalComputeEndpoint(providerId: string): Promise<ExternalComputeEndpoint[]>
    listSkills(): Promise<SkillView[]>
    skillReuse(): Promise<SkillPayoff[]>
    getSkillDetail(id: string): Promise<SkillDetailView>
    exportSkill(request: ExportSkillRequest): Promise<ExportSkillResult>
    setSkillEnabled(request: SetSkillEnabledRequest): Promise<SkillView[]>
    createSkill(request: CreateSkillRequest): Promise<SkillView[]>
    updateSkill(request: UpdateSkillRequest): Promise<SkillView[]>
    forkImportedSkill(request: ForkImportedSkillRequest): Promise<ForkImportedSkillResult>
    deleteSkill(request: DeleteSkillRequest): Promise<SkillView[]>
    importSkill(request: ImportSkillRequest): Promise<ImportSkillResult>
    importSkillZip(request: ImportSkillZipRequest): Promise<ImportSkillResult>
    importSkillZipBatch(request: ImportSkillZipBatchRequest): Promise<ImportSkillZipBatchResult>
    previewSkillZip(request: PreviewSkillZipRequest): Promise<SkillBundlePreviewResult>
    previewGitHubSkill(request: PreviewGitHubSkillRequest): Promise<SkillImportPreviewContent>
    scanRepoSkills(request: ScanRepoRequest): Promise<ScanRepoResult>
    listAgentHomeSkills(): Promise<AgentHomeSkillView[]>
    previewAgentHomeSkill(request: PreviewAgentHomeSkillRequest): Promise<SkillImportPreviewContent>
    importAgentHomeSkills(
      request: ImportAgentHomeSkillsRequest
    ): Promise<ImportAgentHomeSkillsResult>
    listConnectors(): Promise<ConnectorsSnapshot>
    previewCustomServerTemplateExport(id: string): Promise<ConnectorTemplateExportPreview>
    selectCustomServerTemplate(
      request?: SelectCustomServerTemplateRequest
    ): Promise<ConnectorTemplateSelectionResult>
    exportCustomServerTemplate(
      request: ExportCustomServerTemplateRequest
    ): Promise<ExportCustomServerTemplateResult>
    getConnectorDetail(id: string): Promise<ConnectorDetailView>
    setConnectorEnabled(request: SetConnectorEnabledRequest): Promise<ConnectorsSnapshot>
    setConnectorsEnabled(request: SetConnectorsEnabledRequest): Promise<SetConnectorsEnabledResult>
    setConnectorAutoAllow(request: SetConnectorAutoAllowRequest): Promise<ConnectorsSnapshot>
    setToolPermission(request: SetToolPermissionRequest): Promise<ConnectorDetailView>
    setNcbiCredentials(request: SetNcbiCredentialsRequest): Promise<ConnectorsSnapshot>
    addCustomServer(request: AddCustomServerRequest): Promise<ConnectorsSnapshot>
    setCustomServerEnabled(request: SetCustomServerEnabledRequest): Promise<ConnectorsSnapshot>
    removeCustomServer(request: RemoveCustomServerRequest): Promise<ConnectorsSnapshot>
    exportMcpServers(): Promise<Record<string, unknown>>
    importMcpServers(json: unknown): Promise<{ imported: string[]; skipped: string[] }>
    updateCustomServer(request: UpdateCustomServerRequest): Promise<ConnectorsSnapshot>
    authenticateCustomServer(request: AuthenticateCustomServerRequest): Promise<ConnectorsSnapshot>
    cancelCustomServerAuthentication(request: AuthenticateCustomServerRequest): Promise<void>
    signOutCustomServer(request: { id: string }): Promise<ConnectorsSnapshot>
    testCustomServer(request: { id: string }): Promise<CustomServerTestResult>
    onConnectorApprovalRequest(listener: AcpListener<ConnectorApprovalRequest>): RemoveListener
    onSkillImportApprovalRequest(
      listener: AcpListener<ConversationSkillImportApprovalRequest>
    ): RemoveListener
    onSkillImportApprovalSettled(listener: AcpListener<string>): RemoveListener
    replayPendingSkillImportApprovals(): Promise<void>
    respondSkillImportApproval(response: ConversationSkillImportApprovalResponse): Promise<void>
    respondConnectorApproval(request: RespondApprovalRequest): Promise<void>
    onInstallLog(listener: AcpListener<ClaudeInstallEvent>): RemoveListener
  }
  remoteAccess: {
    getSnapshot(): Promise<RemoteAccessSnapshot>
    detect(): Promise<RemoteAccessSnapshot>
    disable(): Promise<RemoteAccessSnapshot>
    setMode(request: SetRemoteAccessModeRequest): Promise<RemoteAccessSnapshot>
    approve(request: ApproveRemotePairingRequest): Promise<RemoteAccessSnapshot>
    reject(request: RemotePairingRequestId): Promise<RemoteAccessSnapshot>
    revokeBrowser(request: RevokeRemoteBrowserRequest): Promise<RemoteAccessSnapshot>
    onChanged(listener: () => void): RemoveListener
  }
  specialist: {
    list(): Promise<SpecialistListItem[]>
    create(request: CreateSpecialistRequest): Promise<SpecialistProfileView>
    update(request: UpdateSpecialistRequest): Promise<SpecialistProfileView>
    setEnabled(request: SetSpecialistEnabledRequest): Promise<SpecialistProfileView>
    previewDelete(request: { id: string }): Promise<SpecialistDeletePreview>
    delete(request: SpecialistDeleteRequest): Promise<SpecialistDeleteResult>
    duplicate(request: DuplicateSpecialistRequest): Promise<CreateSpecialistRequest>
    exportContributionTemplate(): Promise<ContributionTemplateExportResult>
    previewExport(request: { specialistId: string }): Promise<SpecialistExportPreview>
    exportSpecialist(request: SpecialistExportRequest): Promise<SpecialistExportSaveResult>
    selectPackage(): Promise<{ cancelled: true } | SpecialistPackageCandidatePreview>
    installPackage(
      request: SpecialistPackageInstallRequest
    ): Promise<SpecialistPackageInstallResult>
    cancelPackage(request: SpecialistPackageInstallRequest): Promise<void>
    savePackageReport(
      request: SpecialistPackageInstallRequest
    ): Promise<SpecialistPackageReportSaveResult>
    onCatalogChanged(listener: () => void): RemoveListener
    // Compatibility-only pending-selection broadcast; approved SDK handoffs use lifecycle events.
    onPendingSwitch(listener: AcpListener<PendingSwitchBroadcast>): RemoveListener
    getHandoffEvents(sessionId: string): Promise<CompletionHandoffLifecycleEvent[]>
    onHandoffLifecycleEvent(listener: AcpListener<CompletionHandoffLifecycleEvent>): RemoveListener
    retryHandoff(request: CompletionHandoffCommand): Promise<unknown>
    cancelHandoff(request: CompletionHandoffCommand): Promise<void>
    // Session switching (issue 07).
    setSessionSpecialist(
      request: SetSessionSpecialistRequest
    ): Promise<SetSessionSpecialistResponse>
    resolveSessionSpecialist(
      request: ResolveSessionSpecialistRequest
    ): Promise<SessionSpecialistResolution>
    marketplaceList(request?: ListMarketplaceRequest): Promise<MarketplaceSnapshot>
    marketplaceInspectGithubSource(
      request: InspectGitHubMarketplaceSourceRequest
    ): Promise<MarketplaceSourceCandidate>
    marketplaceAddSource(request: AddMarketplaceSourceRequest): Promise<MarketplaceSourceView>
    marketplaceRemoveSource(request: RemoveMarketplaceSourceRequest): Promise<void>
    marketplaceGetRelease(
      request: GetMarketplaceReleaseRequest
    ): Promise<MarketplaceSpecialistRelease>
    marketplacePrepareInstall(
      request: PrepareMarketplaceInstallRequest
    ): Promise<MarketplaceInstallPreview>
    marketplaceCancelCandidate(request: CancelMarketplaceCandidateRequest): Promise<void>
    marketplaceInstall(request: MarketplaceInstallRequest): Promise<MarketplaceInstallResult>
    onMarketplaceDownloadProgress(
      listener: AcpListener<MarketplaceDownloadProgress>
    ): RemoveListener
    // E2 (v2.3.0): the plugin creator reads a third-party repository and checks its declaration. The
    // window never deploys anything from these two: the token names what was read, and the digest it
    // carries is what a later step checks the bytes against.
    pluginSourcePreview(request: {
      reference: string
    }): Promise<PluginSourceCandidatePreview<PluginSourcePreview>>
    pluginSourceCancel(): Promise<{ dropped: number }>
    // E3-2 (v2.3.0): deploying and running are separate acts, and both need the window to say it
    // confirmed them. The reason strings come from the main-process gate; the sentences do not.
    pluginSourceDeploy(request: {
      token: string
      confirmed: boolean
    }): Promise<PluginOperationOutcomeView>
    pluginSourceRunOnce(request: {
      token: string
      confirmed: boolean
    }): Promise<PluginOperationOutcomeView>
    // E3-2 follow-up: the deployed-plugin catalogue. `list` answers with what the app's own records say is
    // on disk; `remove` answers with the bytes it actually freed, or with a named refusal.
    pluginCatalog(request: PluginCatalogRequest): Promise<PluginCatalogResult>
  }
  handoff: {
    onChanged(listener: AcpListener<HandoffLifecycleChange>): RemoveListener
  }
  logs: {
    getPath(): Promise<string | null>
    openFile(): Promise<OpenLogFileResult>
    revealInFolder(): Promise<RevealLogFileResult>
  }
  md: {
    status(): Promise<{ gmx: string; installed: boolean; missing: string[] }>
    run(request: {
      pdbPath: string
      steps?: number
      temperature?: number
      seed?: number
    }): Promise<{
      engine: 'gromacs'
      engineVersion: string
      pdbSha256: string
      steps: number
      temperature: number
      seed: number
      solvent: string
      forceField: string
      waterModel: string
      frames: number | null
      atoms: number | null
      finalStructure: { sha256: string; bytes: number }
      trajectory: { sha256: string; bytes: number }
      statistics: { meanTemperature: number | null; meanPotential: number | null }
      reproducible: { inputFingerprint: boolean; byteIdenticalOutput: boolean; note: string }
    }>
  }
  engines: {
    inverseFoldingStatus(): Promise<{
      engineSrc: string
      weights: string
      envPython: string
      installed: boolean
      missing: string[]
    }>
    runInverseFolding(request: {
      pdbPath: string
      num?: number
      seed?: number
      temperature?: number
    }): Promise<{
      engine: 'proteinmpnn'
      model: string
      seed: number
      temperature: number
      nativeSequence: string
      samples: {
        index: number
        sequence: string
        score?: string | null
        globalScore?: string | null
        sequenceRecovery?: string | null
      }[]
      weightsSha256: string
      pdbSha256: string
      engineSha256: string
    }>
  }
  knowledge: {
    listSources(): Promise<KnowledgeOverview>
    registerSource(request: KnowledgeRegistration): Promise<KnowledgeSource[]>
    removeSource(request: { sourceId: string }): Promise<{
      removed: KnowledgeSource
      prunedContents: string[]
    }>
    // Deletes stored copies no registered source names any more; takes no arguments, because which copies are
    // orphans is decided on the main side from the register itself.
    sweepCopies(): Promise<KnowledgeCopySweep>
    removeSources(request: { sourceIds: string[] }): Promise<{
      removed: KnowledgeSource[]
      prunedContents: string[]
      missing: string[]
    }>
    search(request: { text: string; limit?: number }): Promise<KnowledgeSearchResponse>
  }
  notifications: {
    clearAll(request: NotificationClearRequest): Promise<void>
    deleteItems(request: NotificationDeleteRequest): Promise<void>
    getSnapshot(): Promise<NotificationInboxSnapshot>
    markAllRead(request: NotificationMarkAllReadRequest): Promise<void>
    markRead(request: NotificationMarkReadRequest): Promise<void>
    markSessionCompletionsRead(
      request: NotificationMarkSessionCompletionsReadRequest
    ): Promise<void>
    onChanged(listener: AcpListener<NotificationInboxChanged>): RemoveListener
    onOpenSession(listener: () => void): RemoveListener
    peekPendingOpenSession(): Promise<OpenSessionFromNotificationRequest | null>
    takePendingOpenSession(
      expectedToken: number
    ): Promise<OpenSessionFromNotificationRequest | null>
    // Electron-only. The Web bridge intentionally omits native unread acknowledgement.
    syncViewState?(state: UnreadTaskViewState): void
    onViewProbe?(listener: AcpListener<number>): RemoveListener
  }
  network: {
    getInfo(): Promise<NetworkInfo>
    checkConnectivity(): Promise<boolean>
  }
  // Case bundles: a folder with a manifest. Export names the files the way the file list does; import names
  // the folder. Both answer with a refusal vocabulary the window renders verbatim, and both are local-only.
  caseBundles: {
    exportBundle(request: CaseBundleExportRequest): Promise<CaseBundleExportOutcome>
    fetchMarketplace(request: CaseMarketplaceRequest): Promise<CaseMarketplaceOutcome>
    importBundle(request: CaseBundleImportRequest): Promise<CaseBundleImportOutcome>
    installFromMarketplace(request: CaseInstallRequest): Promise<CaseInstallOutcome>
    publish(request: CasePublishRequest): Promise<CasePublishOutcome>
  }
  cli: {
    getStatus(): Promise<CliLauncherStatus>
    install(): Promise<CliLauncherStatus>
    uninstall(): Promise<CliLauncherStatus>
  }
  update: {
    getAppInfo(): Promise<AppInfo>
    getStatus(): Promise<UpdateStatus>
    check(): Promise<UpdateStatus>
    download(): Promise<UpdateStatus>
    cancel(): Promise<UpdateStatus>
    apply(): Promise<UpdateStatus>
    onStatus(listener: (status: UpdateStatus) => void): RemoveListener
    onProgress(listener: (progress: DownloadProgress) => void): RemoveListener
  }
  projects: {
    list(): Promise<Project[]>
    get(id: string): Promise<Project | null>
    create(request: CreateProjectRequest): Promise<Project>
    update(request: UpdateProjectRequest): Promise<Project>
    updateArchive(request: UpdateProjectArchiveRequest): Promise<Project>
    /**
     * Deletes the project and everything this app stored for it, and resolves with what that removal
     * actually freed on disk (measured before each removal, so the number can be shown to the user).
     */
    delete(request: DeleteProjectRequest): Promise<ProjectDeletionOutcome>
    onCreated(listener: AcpListener<Project>): RemoveListener
    onUpdated(listener: AcpListener<Project>): RemoveListener
    onDeleted(listener: AcpListener<ProjectDeletedEvent>): RemoveListener
  }
  roCrate: {
    /**
     * Writes one Project as an RO-Crate 1.1 research object — `ro-crate-metadata.json` plus a
     * byte-identical copy of every published Artifact Version — into a folder the user picks in a native
     * save dialogue. Desktop only: the crate needs a real destination and the dialogue is the only honest
     * way to obtain one. A refusal is named (cancelled / project-not-found / no-published-version /
     * no-exportable-version / destination-unwritable / validation-failed / write-failed).
     */
    exportProject(request: RoCrateExportRequest): Promise<RoCrateExportResult>
    /**
     * Reads a crate this app did NOT write — the folder named by `cratePath` — and returns the app's own
     * rules' verdict on its metadata document. Read-only: nothing is written into the folder and nothing is
     * imported into a project. A refusal is named (no-metadata-file / unreadable / unparseable) and is kept
     * apart from a REPORT, which always carries every assertion, passed or failed, so the window can name
     * the rule that was not met. Desktop only: the folder is on this machine.
     */
    inspectExternal(request: RoCrateInspectRequest): Promise<RoCrateInspectResult>
  }
  projectFiles: {
    getOverview(request: GetProjectFilesOverviewRequest): Promise<ProjectFilesOverview>
    getOverviews(request: GetProjectFilesOverviewsRequest): Promise<ProjectFilesOverviewEntry[]>
    listFiles(request: ListProjectFilesRequest): Promise<ProjectFilesPage>
    listKinds(request: ListProjectFileKindsRequest): Promise<ProjectFileKindsSummary[]>
    listArtifactGroups(request: ListArtifactGroupsRequest): Promise<ArtifactGroupPage>
    searchArtifacts(request: SearchArtifactsRequest): Promise<SearchArtifactsResult>
    repairIndex(request: { projectId: string }): Promise<void>
    onChanged(listener: AcpListener<ProjectFilesChangedEvent>): RemoveListener
  }
  search: {
    query(request: GlobalSearchRequest): Promise<GlobalSearchResponse>
    evidence(request: SearchEvidenceRequest): Promise<SearchEvidenceResponse>
  }
  compute: {
    // SSH compute host record CRUD (Compute settings tab). No credentials cross this boundary.
    list(): Promise<ComputeHost[]>
    get(providerId: string): Promise<ComputeHost | null>
    create(request: CreateComputeHostRequest): Promise<ComputeHost>
    delete(request: DeleteComputeHostRequest): Promise<void>
    // Selectable Host aliases parsed from ~/.ssh/config (patterns / Match blocks excluded).
    sshConfigAliases(): Promise<string[]>
    // Runs the probe bundle against the host; persists probeResult + shape. SSH stays in main.
    probe(providerId: string): Promise<ProbeResult>
    // Details document: get (with skeleton synthesis when empty) and save (old_text guard).
    detailsGet(providerId: string): Promise<{ doc: string; isSkeleton: boolean }>
    detailsSave(
      providerId: string,
      text: string,
      oldText: string,
      author: DetailsAuthor
    ): Promise<void>
    // Scratch root: set path and mark pinned.
    scratchSet(providerId: string, path: string): Promise<void>
    // Concurrent job limit: store 1..500 (not enforced in Phase 1).
    concurrencySet(providerId: string, limit: number): Promise<void>
    // Execution mode: 'direct_ssh' | 'slurm'. Setting 'slurm' requires a probe-detected scheduler.
    executionModeSet(providerId: string, mode: 'direct_ssh' | 'slurm'): Promise<void>
    // Fires when a compute call needs user approval (runs before any SSH is made).
    onApprovalRequest(listener: (request: ComputeApprovalRequest) => void): () => void
    // Renderer sends back the user's decision (once / conversation / project / deny).
    respondApproval(request: { id: string; decision: ComputeApprovalDecision }): Promise<void>
    // Lists a remote directory (browse experience).
    listDir(providerId: string, path: string): Promise<DirListing>
    // Downloads a remote file to OS Downloads or project artifact. No approval gate for UI actions.
    download(providerId: string, remotePath: string, dest: DownloadDest): Promise<LocalFile>
    // Reveals a local file path in the OS file manager (Finder / Explorer).
    revealInFolder(filePath: string): Promise<void>
    // Bookmark folders for the file browser Go-to/Pin feature, persisted in settings JSON.
    bookmarksGet(providerId: string): Promise<string[]>
    bookmarksSet(providerId: string, folders: string[]): Promise<void>
    // Returns all jobs for a session as JobSummary[], optionally filtered by status (Phase 3d).
    jobsList(filter: { sessionId: string; status?: string[] }): Promise<JobSummary[]>
    // Background-delivery ledger for a session: state, fingerprint and trigger of each delivered result.
    deliveriesList(sessionId: string): Promise<BackgroundDelivery[]>
    // Returns jobs with notifiedAt set and notificationConsumedAt null (issue 05 restart recovery).
    jobsPendingNotification(sessionId: string): Promise<JobSummary[]>
    // Marks job ids as notification-consumed after a successful analysis turn (issue 05).
    jobsMarkConsumed(sessionId: string, jobIds: string[]): Promise<void>
    // Stops a queued or running remote job on the user's instruction (IC39). The result says whether
    // the cancellation landed and, when it did not, why — the window never assumes it worked.
    jobsCancel(jobId: string): Promise<CancelComputeJobResult>
    // Fires when a job's status or tail changes (broadcast from the main-process poller).
    onJobUpdated(listener: (job: JobSummary) => void): () => void
    // Per-session enabled compute hosts (issue 06). The renderer owns the durable state (session JSON);
    // the main-process registry is the runtime cache for list_compute RPC ops.
    enabledHostsGet(sessionId: string): Promise<string[]>
    enabledHostsSet(sessionId: string, providerIds: string[]): Promise<void>
  }
  // Project reference library (v1.51): project-scoped bibliographic records and collections.
  references: {
    list(projectId: string): Promise<Reference[]>
    add(input: CreateReferenceInput): Promise<AddReferenceResult>
    remove(id: string): Promise<void>
    listCollections(projectId: string): Promise<ReferenceCollection[]>
    createCollection(input: CreateReferenceCollectionInput): Promise<ReferenceCollection>
    deleteCollection(id: string): Promise<void>
    addToCollection(collectionId: string, referenceId: string): Promise<CollectionItem>
    removeFromCollection(collectionId: string, referenceId: string): Promise<void>
    merge(keeperId: string, duplicateIds: readonly string[]): Promise<Reference>
    fetchByIdentifier(
      kind: IdentifierKind,
      identifier: string
    ): Promise<CreateReferenceInput | null>
    attachPdf(referenceId: string, pdfManagedFileId: string | null): Promise<Reference>
    // Imports the references a PDF cites, by reading the DOIs off its pages (3.4).
    importDoisFromPdf(
      projectId: string,
      pdfPath: string,
      limit?: number
    ): Promise<{
      outcomes: readonly (
        | { doi: string; status: 'created'; referenceId: string }
        | { doi: string; status: 'duplicate'; referenceId: string }
        | { doi: string; status: 'failed'; reason: string }
      )[]
      created: number
      duplicates: number
      failed: number
      truncated: number
    }>
    detachPdf(referenceId: string): Promise<Reference>
    setNotes(referenceId: string, notes: string): Promise<Reference>
    // B3: unread / reading / read, written on the record; the re-read record comes back.
    setReadingStatus(
      referenceId: string,
      status: import('../shared/references-reading').ReferenceReadingStatus
    ): Promise<Reference>
    markCited(referenceId: string, sessionId?: string): Promise<Reference>
    clearCited(referenceId: string): Promise<Reference>
    appendJournalMetric(input: {
      journalId: string
      kind: string
      value: string
      year: number
      source: string
      note?: string
    }): Promise<{ id: string }>
    listJournalClaims(
      journalId: string
    ): Promise<{ kind: string; value: string; year: number; source: string; fetchedAt: number }[]>
    // Imports a publisher's metric table into the journal library (R2): one outcome per input row, and a
    // named reason for every row that was skipped.
    importJournalMetrics(
      input: import('../shared/journal-metrics').JournalMetricImportRequest
    ): Promise<import('../shared/journal-metrics').JournalMetricImportResult>
    // Read side of the journal library (R2-U3): the screening view filters this in memory.
    listJournalMetrics(): Promise<import('../shared/journal-metrics-overview').JournalMetricLibrary>
    // DOI integrity (B1): the export gate's read — stored verdicts only, zero network. A record with a DOI
    // that was never checked, or whose check came back unavailable, is a `gap` with its own reason; the
    // three reasons take different actions, so they are never merged into one. The types are the shared
    // vocabulary every surface agrees on (main, preload, export gate) — not a second copy of it.
    readIntegritySummary(
      projectId: string
    ): Promise<import('../shared/references-integrity').ReferenceIntegritySummary>
    // The explicit "check now" action: walks the project's DOI-bearing references, writes each verdict.
    checkIntegrity(
      projectId: string
    ): Promise<import('../shared/references-integrity').ReferenceIntegrityCheckSummary>
    // B2: what this record cites, and who cites it. Identity in, one bounded walk out — `examined` and
    // `incomplete` say how much of the set was actually read, and `unavailable` is never `empty`.
    discoverCitations(
      projectId: string,
      referenceId: string,
      direction: CitationDirection
    ): Promise<CitationDiscoveryResult>
    // P12: continue the walk from a node a previous walk surfaced. The handle — never a DOI — is what the
    // window sends; the main process refuses any handle it did not hand out in this project.
    expandCitationNode(
      projectId: string,
      openAlexId: string,
      direction: CitationDirection
    ): Promise<CitationDiscoveryResult>
    // Aliases and the explicit merge (R2-U4): re-attributes the source journal's metrics and references to the
    // target and keeps the source's spelling as an alias. Never a fuzzy merge; every refusal is named.
    mergeJournals(
      input: import('../shared/journal-merge').JournalMergeRequest
    ): Promise<import('../shared/journal-merge').JournalMergeResult>
    // Releasing an alias a merge created (the merge's other half): the name stops resolving here. Metrics and
    // references the merge moved are NOT moved back, and the result reports what was released.
    removeJournalAlias(
      input: import('../shared/journal-merge').JournalAliasUnbindRequest
    ): Promise<import('../shared/journal-merge').JournalAliasUnbindResult>
    // Citation-style layer (v1.65): imported CSL styles, validated and stored with their licence.
    listCitationStyles(): Promise<import('../shared/citation/csl').ImportedCitationStyle[]>
    importCitationStyle(input: {
      fileName: string
      xml: string
    }): Promise<import('../main/references/citation-style-service').CitationStyleImportResult>
    removeCitationStyle(styleId: string): Promise<void>
    // Literature screening (v1.77): a collection's triage against a versioned rule set. The reads return
    // the AI verdict and the human override as SEPARATE layers, so a surface can always show both.
    getScreening(
      collectionId: string
    ): Promise<import('../shared/references-screening').ScreeningCollectionSnapshot>
    listScreeningRuleRevisions(
      collectionId: string
    ): Promise<import('../shared/references-screening').ScreeningRuleRevision[]>
    appendScreeningRuleRevision(
      input: import('../shared/references-screening').AppendScreeningRuleRevisionInput
    ): Promise<import('../shared/references-screening').AppendScreeningRuleRevisionResult>
    startScreeningRun(
      input: import('../shared/references-screening').StartScreeningRunInput
    ): Promise<import('../shared/references-screening').StartScreeningRunResult>
    cancelScreeningRun(
      collectionId: string
    ): Promise<import('../shared/references-screening').CancelScreeningRunResult>
    setScreeningOverride(
      input: import('../shared/references-screening').ScreeningOverrideRequest
    ): Promise<import('../shared/references-screening').ScreeningItemView>
    setScreeningOverrides(
      input: import('../shared/references-screening').ScreeningBatchOverrideRequest
    ): Promise<import('../shared/references-screening').ScreeningBatchOverrideResult>
    clearScreeningOverride(
      collectionId: string,
      referenceId: string
    ): Promise<import('../shared/references-screening').ClearScreeningOverrideResult>
  }
  preview: {
    /**
     * D6/D7: loads a structure from a fixed public source **by identity** — the renderer never names a
     * host, and the source decides both the host and where the file lands (prediction sources land under
     * the prediction directory so the view can label them as not experimental). Local-only: the answer
     * carries a refusal name when the destination is blocked, the user declines, or the source has
     * nothing under that id.
     */
    loadRemoteStructure(request: {
      sessionId: string
      id: string
      source?: 'pdb' | 'alphafold-db'
    }): Promise<StructureRemoteLoadResult>
    load(request: LoadPreviewStateRequest): Promise<PersistedPreviewState | null>
    save(request: SavePreviewStateRequest): Promise<void>
    delete(request: DeletePreviewStateRequest): Promise<void>
  }
  previewResources: {
    acquire(request: AcquireManagedPreviewRequest): Promise<ManagedPreviewResource>
    readRange(request: ReadManagedPreviewRangeRequest): Promise<ManagedPreviewRangeResult>
    release(request: ReleaseManagedPreviewRequest): Promise<void>
  }
  officePreview: {
    open(request: OfficePreviewOpenRequest): Promise<OfficePreviewOpenResult>
    attachFrame(sessionId: string): Promise<OfficePreviewAttachResult | undefined>
    reportState(sessionId: string, state: OfficePreviewRuntimeState): void
    close(sessionId: string): Promise<void>
    onState(listener: (state: OfficePreviewRuntimeState) => void): RemoveListener
  }
  artifacts: {
    finalizeRunArtifacts(request: FinalizeRunArtifactsRequest): Promise<FinalizeRunArtifactsResult>
    listProjectFiles(request: ListProjectArtifactsRequest): Promise<ArtifactFile[]>
    reconcilePendingArtifacts(request: ReconcilePendingArtifactsRequest): Promise<ArtifactFile[]>
    openFile(request: OpenArtifactFileRequest): Promise<void>
    revealFile(request: OpenArtifactFileRequest): Promise<void>
    readPreview(request: ReadArtifactPreviewRequest): Promise<ArtifactPreviewResult>
    probeAvailability(
      request: ProbeArtifactAvailabilityRequest
    ): Promise<ProbeArtifactAvailabilityResult>
    getLineage(request: GetArtifactLineageRequest): Promise<ArtifactLineageProvenance | undefined>
    getVersionProvenance(
      request: GetArtifactVersionProvenanceRequest
    ): Promise<ArtifactVersionProvenance>
    /**
     * Re-issue a reading this app recorded and report what came back. The request names a session and a
     * digest, never a URL: what may be re-issued is decided in the main process, against its own record.
     */
    verifyReading(request: VerifyReadingRequest): Promise<ReadingVerification>
    getVersionExecution(
      request: GetArtifactVersionProvenanceRequest
    ): Promise<ArtifactVersionExecutionProvenance>
    getVersionMessages(
      request: GetArtifactVersionProvenanceRequest
    ): Promise<ArtifactVersionMessagesProvenance>
    getVersionReview(
      request: GetArtifactVersionProvenanceRequest
    ): Promise<ArtifactVersionReviewProvenance>
    getCodeReconstruction(
      request: GetArtifactCodeReconstructionRequest
    ): Promise<ArtifactCodeReconstructionState>
    generateCodeReconstruction(
      request: GenerateArtifactCodeReconstructionRequest
    ): Promise<ArtifactCodeReconstructionState>
    resolveVersionDescriptors(
      request: ResolveArtifactVersionDescriptorsRequest
    ): Promise<ArtifactVersionDescriptor[]>
    /** Re-runs a recorded version and reports whether the result came back the same. */
    replayVersion(request: ReplayVersionRequest): Promise<ReplayVersionResult>
    /**
     * Grades a version's reproducibility (R0–R3) and reports what is missing for the next level.
     * `reexecute: true` lets the app re-run the sealed recipe; without it the grade stops at R1.
     */
    checkReproduction(
      request: RendererReproductionCheckRequest
    ): Promise<ArtifactReproducibilityReport>
    writeUserEditedVersion(request: WriteUserEditedVersionRequest): Promise<ArtifactFile>
    restoreVersion(request: RestoreArtifactVersionRequest): Promise<RestoreArtifactVersionResult>
    /** Generates an image through the configured provider and stores it as a new Version. */
    generateImage(request: GenerateImageArtifactRequest): Promise<GenerateImageArtifactResult>
  }
  uploads: {
    // Desktop-only path fast path; omitted by the Web capability map.
    stageLocalFile?(
      file: File,
      request: BeginUploadTransferRequest
    ): Promise<UploadedAttachment | null>
    // Acknowledges that the renderer committed a native-path upload into its draft state.
    claimLocalFile?(request: UploadTransferRequest): Promise<void>
    // Desktop-only save-as-artifact path for the local-file preview; staged like a composer upload.
    stageLocalPath?(request: StageLocalPathUploadRequest): Promise<UploadedAttachment>
    beginTransfer(request: BeginUploadTransferRequest): Promise<UploadTransferStatus>
    appendTransfer(request: AppendUploadTransferRequest): Promise<UploadTransferStatus>
    getTransferStatus(request: UploadTransferRequest): Promise<UploadTransferStatus | null>
    finishTransfer(request: UploadTransferRequest): Promise<UploadedAttachment>
    abortTransfer(request: UploadTransferRequest): Promise<void>
    onTransferProgress(listener: AcpListener<UploadTransferProgress>): RemoveListener
    // Deletes a staged upload when the composer chip is removed or the draft is abandoned.
    deleteUpload(request: DeleteUploadRequest): Promise<void>
    // Moves pending uploads into the durable session directory once a session id exists.
    finalizeSession(request: FinalizeUploadSessionRequest): Promise<UploadedAttachment[]>
    // Reads a bounded preview from upload storage using the same preview result shape as artifacts.
    readPreview(request: ReadArtifactPreviewRequest): Promise<ArtifactPreviewResult>
  }
  localFs: {
    // Lists a directory on the machine Kiro runs on (the "This computer" browser).
    listDir(path: string): Promise<LocalDirListing>
    // Reads a bounded preview of a local file (same result shape as artifacts/uploads).
    readPreview(request: ReadArtifactPreviewRequest): Promise<ArtifactPreviewResult>
    // Home directory + friendly machine name for the browser's initial location and label.
    getRoots(): Promise<LocalRoots>
    // Reveals a local file in the OS file manager.
    reveal(path: string): Promise<void>
    // Opens a local file with the OS default application; resolves to '' on success.
    openPath(path: string): Promise<string>
  }
  notebook: {
    state(request: NotebookSessionRequest): Promise<NotebookSessionState>
    readInputPreview(request: ReadArtifactPreviewRequest): Promise<ArtifactPreviewResult>
    getReference(request: NotebookSessionRequest): Promise<NotebookSessionReference | null>
    beginCodeCell(request: BeginNotebookCodeCellRequest): Promise<{
      sessionId: string
      cellId: string
      writeId: string
      status: string
    }>
    appendCodeCell(request: AppendNotebookCodeCellRequest): Promise<{
      sessionId: string
      cellId: string
      writeId: string
      receivedBytes: number
    }>
    finishCodeCell(request: FinishNotebookCodeCellRequest): Promise<{
      sessionId: string
      cellId: string
      code: string
      status: string
    }>
    runCell(request: RunNotebookCellRequest): Promise<NotebookRunSummary>
    execute(request: ExecuteNotebookCodeRequest): Promise<NotebookRunSummary>
    exportIpynb(request: ExportNotebookKernelRequest): Promise<ExportNotebookResult>
    exportIpynbAll(request: ExportNotebookAllRequest): Promise<ExportNotebookAllResult>
    inspectVariables(
      request: InspectNotebookVariablesRequest
    ): Promise<InspectNotebookVariablesResult | undefined>
    restart(request: NotebookSessionRequest): Promise<NotebookSessionState>
    // IC14: this session's runtime bindings, and the two writes. `listRuntimes` flags which runtime is the
    // current binding and never returns a disabled one; both writes go through the main-process gate, so a
    // disabled or unknown runtime is refused there (and a switch tears the current kernel down first).
    listRuntimes(request: NotebookSessionRequest): Promise<{
      runtimes: NotebookRuntimeListing[]
      bindings: NotebookRuntimeBindings
    }>
    bindRuntime(request: NotebookRuntimeBindingRequest): Promise<{
      bound: NotebookRuntimeBinding
      bindings: NotebookRuntimeBindings
    }>
    switchRuntime(request: NotebookRuntimeBindingRequest): Promise<{
      bound: NotebookRuntimeBinding
      bindings: NotebookRuntimeBindings
    }>
    shutdown(request: NotebookSessionRequest): Promise<{ sessionId: string; status: 'shutdown' }>
    onAvailable(listener: AcpListener<NotebookAvailableEvent>): RemoveListener
    onChanged(listener: AcpListener<NotebookChangedEvent>): RemoveListener
  }
  notebookEnv: {
    getStatus(): Promise<ProvisionStatus>
    provision(lang: NotebookLanguage, operationId?: string): Promise<void>
    repair(lang: NotebookLanguage, operationId?: string): Promise<void>
    cancel(lang?: NotebookLanguage): Promise<void>
    onProgress(listener: (progress: ProvisionProgress) => void): RemoveListener
  }
  runtime: {
    // Per-language runtime picture (persisted choice + a survey of the managed and external sources).
    survey(): Promise<RuntimeSurvey[]>
    // Persists (or clears, when selection is null) one language's choice; returns its refreshed survey.
    setSelection(
      language: NotebookLanguage,
      selection: RuntimeSelection | null
    ): Promise<RuntimeSurvey>
    // Opens the native file picker to choose an interpreter; resolves null on cancel.
    pickInterpreter(): Promise<string | null>
    // v4: every detected interpreter per language (Settings cards).
    listEnvironments(): Promise<{ python: DiscoveredInterpreter[]; r: DiscoveredInterpreter[] }>
    // Read-only installed-package inventory for one env (Settings "Packages" dialog).
    listPackages(language: NotebookLanguage, envId: string): Promise<EnvPackage[]>
    // Bulk per-env package counts for the card badges (one discovery sweep per language; null = the
    // listing failed, so the card omits its badge).
    listPackageCounts(language: NotebookLanguage): Promise<Record<string, number | null>>
    // v4: the persisted per-language enablement, so cards reflect the saved state on load.
    getEnablement(language: NotebookLanguage): Promise<RuntimeEnablement>
    // WS11: live-session usage of a runtime (running/idle/dormant), for the disable-impact warning.
    describeUsage(language: NotebookLanguage, envId: string): Promise<RuntimeUsage>
    // v4: set one env's enabled override; rejects (throws) if it would disable the last enabled env
    // for the language. Returns the refreshed per-language enablement.
    setEnvironmentEnabled(
      language: NotebookLanguage,
      envId: string,
      enabled: boolean,
      force?: boolean
    ): Promise<RuntimeEnablement>
    // v4: set one env's high-risk package-install authorization. Returns the refreshed enablement.
    setInstallAuthorized(
      language: NotebookLanguage,
      envId: string,
      authorized: boolean
    ): Promise<RuntimeEnablement>
    // v4: add/remove a manually-picked interpreter path in the discovery catalog; returns the list.
    registerInterpreter(language: NotebookLanguage, path: string): Promise<string[]>
    unregisterInterpreter(language: NotebookLanguage, path: string): Promise<string[]>
    // A7: materialize a named environment from an external @EXPLICIT lock. 'imported' means the env
    // exists and its interpreter verified; 'incomplete' means NOTHING was created and `coverage.missing`
    // names every entry that could not be satisfied (absent + offline, download failure, bad md5).
    importLock(request: ImportLockRequest): Promise<ImportLockResult>
    // P8: the rebuildable @EXPLICIT lock for one installed environment. 'unavailable' names why it could
    // not be produced (no micromamba / no such environment / no interpreter / empty or malformed listing),
    // and an 'exported' result carries the same cache assessment an importer would compute.
    exportLock(request: { name: string; languages: Array<'python' | 'r'> }): Promise<
      | {
          status: 'exported'
          lockText: string
          language: 'python' | 'r'
          prefix: string
          packageCount: number
          restore: { total: number; cached: number; missing: string[]; offlineRestorable: boolean }
          exportedAt: string
        }
      | {
          status: 'unavailable'
          reason:
            | 'micromamba-missing'
            | 'no-environment'
            | 'no-interpreter'
            | 'empty-lock'
            | 'malformed-lock'
          detail: string
          attempted?: Array<{ language: 'python' | 'r'; prefix: string }>
        }
    >
    // P8: the pre-flight an importer runs on a pasted lock: how many tarballs it names, how many are
    // already here, which are not, and whether a machine with no network could still rebuild from it.
    assessLock(request: { lockText: string }): Promise<
      | {
          status: 'assessed'
          total: number
          cached: number
          missing: string[]
          offlineRestorable: boolean
        }
      | { status: 'refused'; reason: 'empty' | 'malformed'; detail: string }
    >
    // Audit P0-8: the named environments (what notebooks select from) and removal of one. Removal is
    // refused while a live kernel uses the env — the rejection message says so.
    manageNamedEnvironments(request: NamedEnvironmentRequest): Promise<NamedEnvironmentResult>
    // IC13: install/remove packages in one discovered environment (the Settings "Packages" dialog). Runs
    // through the same package admission the agent's manage_packages uses, so an unauthorized or
    // externally-owned environment comes back with the gate's own named reason in `error`.
    managePackages(request: RuntimePackageMutation): Promise<RuntimePackageMutationResult>
  }
  storage: {
    getInfo(): Promise<StorageInfo>
    revealAppStorage(): Promise<RevealAppStorageResult>
    detectActive(): Promise<ActiveSessionInfo[]>
    // Opens the native folder picker; resolves null on cancel.
    pickDirectory(): Promise<string | null>
    // Onboarding location step: check a candidate parent before letting the user commit to it.
    // The final data root is always `<parent>/PureScience`, never the parent itself.
    validateDataRoot(parent: string): Promise<DataRootValidationResult>
    // Settings + onboarding: classify a candidate parent (move/adopt/invalid) without committing;
    // `dataRoot` on the result is the derived `<parent>/PureScience` path.
    inspectDataRoot(parent: string): Promise<DataRootInspection>
    migrate(parent: string): Promise<MigrationOutcome>
    // No-move pointer switch: set dataRoot then relaunch. Accepts both a 'move' (first-run, no
    // data to move yet) and an 'adopt' (existing data folder) target - use `migrate` instead for
    // an already-active data root's move-with-copy. `markOnboarding` is set by onboarding only.
    setDataRootAndRelaunch(
      parent: string,
      markOnboarding?: boolean
    ): Promise<DataRootValidationResult>
    cancelMigrate(): Promise<void>
    commitAndRelaunch(parent: string): Promise<MigrationOutcome>
    discardMigratedCopy(parent: string): Promise<void>
    // Marks the one-time legacy-data-move prompt as answered (declined / keep-here) so it's not shown again.
    dismissLegacyMovePrompt(): Promise<void>
    // P0-10: reclaims bytes held by names that duplicate content already on disk (same walker the startup
    // maintenance uses, run on demand). The result carries the reclaimed byte count so the panel can show
    // it beside the disk reading instead of asking the user to take a silence for an answer.
    sweepDuplicateContent(): Promise<DuplicateSweepOutcome>
    onProgress(listener: AcpListener<MigrationProgress>): RemoveListener
  }
  reviewer: {
    // Trigger a background review for the given turn. Fire-and-forget; updates come via onUpdated.
    run(request: ReviewRunRequest): Promise<ReviewRunResult>
    // Load persisted reviews for a session (called at workspace startup).
    getForSession(request: ReviewSessionRequest): Promise<ReviewWithChecks[]>
    // Subscribe to review lifecycle/findings updates pushed from the main process.
    onUpdated(listener: AcpListener<ReviewUpdateEvent>): RemoveListener
    // Subscribe to loop-guard events: suppress (or, when clear=true, un-suppress) the next
    // auto-review for the given session.
    onSuppressNextAutoReview(listener: AcpListener<ReviewSuppressionEvent>): RemoveListener
    // Fix loop lock: fired when the loop starts (lock composer) / ends or is aborted (unlock).
    onFixLoopStart(listener: AcpListener<ReviewSessionRequest>): RemoveListener
    onFixLoopEnd(listener: AcpListener<ReviewSessionRequest>): RemoveListener
    // Sends an abort request to stop the running fix loop for a session.
    abortFixLoop(request: ReviewSessionRequest): Promise<void>
    // Loads the session's aggregated verification checklist (all warn/fail claims across reviews).
    getChecklist(request: ReviewSessionRequest): Promise<VerificationChecklist>
    // Marks a checklist claim addressed (or reopens it).
    mutateChecklist(request: VerificationChecklistMutationRequest): Promise<void>
    // Loads the session's folded-context chunks (fold timeline).
    getChunks(request: ReviewSessionRequest): Promise<ContextSummaryChunkView[]>
    // Pins a verified search-hit line to a review (attach), or loads what is pinned (list).
    evidence(request: ReviewEvidenceRequest): Promise<ReviewEvidenceResponse>
  }
  goals: {
    // Every session's goals — the objective, each criterion with the reading that met it (or that it is
    // unmet), and the milestones — plus the sessions whose record would not read. Read-only: the agent's
    // goal_configure / goal_advance are the only writers.
    listAll(): Promise<GoalOverview>
  }
  routine: {
    // Lists every scheduled task across sessions (settings panel).
    listAll(): Promise<RoutineSchedule[]>
    // Creates or updates one schedule.
    upsert(request: {
      sessionId: string
      configure: RoutineConfigureRequest
    }): Promise<RoutineSchedule>
    // Deletes one schedule; resolves false when it did not exist.
    remove(request: { sessionId: string; routineId: string }): Promise<boolean>
    // Pauses (enabled=false) or resumes (enabled=true) one schedule.
    setEnabled(request: {
      sessionId: string
      routineId: string
      enabled: boolean
    }): Promise<RoutineSchedule | null>
  }
  endpoint: {
    // Lists every managed local model service (settings panel).
    listAll(): Promise<ManagedEndpointView[]>
    // Registers one; newlyApproved is true when the script set needs a user approval first.
    register(request: {
      sessionId: string
      request: EndpointRegisterRequest
    }): Promise<{ endpoint: ManagedEndpoint; newlyApproved: boolean }>
    // Approves a pending script set so start() is allowed.
    approve(name: string): Promise<boolean>
    // Starts (approved) endpoint; resolves with the updated endpoint state.
    start(name: string): Promise<ManagedEndpoint>
    // Stops a live endpoint.
    stop(name: string): Promise<ManagedEndpoint>
    // Removes one (stopped first if live).
    remove(name: string): Promise<boolean>
  }
  annotation: {
    // Attaches (or replaces) a labeled note on a file in a project.
    set(request: { projectId: string; request: AnnotationSetRequest }): Promise<{
      annotation: FileAnnotation
      replaced: boolean
    }>
    // Lists a project's annotations (optionally filtered to one file).
    list(request: { projectId: string; target?: string }): Promise<FileAnnotation[]>
    // Removes one annotation by id.
    remove(request: { projectId: string; annotationId: string }): Promise<boolean>
  }
  // Session bookmarks (v1.65): private notes on passages the reader chose to keep — a message
  // passage, a previewed passage, or a PDF region. Never sent to the agent.
  bookmark: {
    set(input: SessionBookmarkInput): Promise<SessionBookmark>
    list(sessionId: string): Promise<SessionBookmark[]>
    remove(sessionId: string, bookmarkId: string): Promise<boolean>
    updateNote(sessionId: string, bookmarkId: string, note: string): Promise<SessionBookmark | null>
  }
  // Saved search filter sets (v1.67): the name is what an evidence line carries, the filters are what the
  // search request accepts.
  searchPins: {
    list(): Promise<GlobalSearchPin[]>
    save(input: {
      id?: string
      name: string
      filters: GlobalSearchPinFilters
    }): Promise<GlobalSearchPin>
    remove(id: string): Promise<boolean>
  }
  clipboard: {
    /** Writes to the OS clipboard through the main process, where no permission is involved. */
    writeText(request: { text: string }): Promise<void>
  }
  pdf: {
    // Registers a PDF for layered reading (parses + persists page text).
    tables(request: { projectId: string; docId: string; page?: number }): Promise<PdfTablesResult>
    figures(request: { projectId: string; docId: string; page?: number }): Promise<PdfFiguresResult>
    open(request: {
      projectId: string
      path: string
      /** The Session the file belongs to; a Version locator cannot be resolved without it. */
      sessionId?: string
    }): Promise<PdfOpenResult>
    // Reads a page range as text.
    pages(request: {
      projectId: string
      docId: string
      start: number
      end?: number
    }): Promise<PdfPagesResult>
    // Lists the table of contents.
    outline(request: { projectId: string; docId: string }): Promise<PdfOutlineResult>
    // Scans pages for a query, ranked by relevance.
    scan(request: { projectId: string; docId: string; query: string }): Promise<PdfScanResult>
    /**
     * The reading surface's translation entry. `run: false` only rebuilds the view from the records already
     * stored; `run: true` translates first and then answers from what the run stored. The document is
     * addressed by the reader's own path — the main process owns the registration.
     */
    translation(request: PdfTranslationWindowRequest): Promise<PdfTranslationWindowResult>
    /**
     * Reads text out of an image with the local tesseract. The request names the file the way the file list
     * does (source + path) and the main process resolves it with the previews' own resolver. The answer says
     * which pack read the text, or which pack is missing — it never falls back to another language.
     */
    ocr(request: OcrRecogniseRequest): Promise<OcrRecogniseOutcome>
  }
  // PDF annotations (文档标注层 A3/A4): list / create / remove / re-anchor, the import channel, and the
  // two export channels — an annotated copy of the version's bytes, and a plain-text notes list. Every
  // request names the file VERSION; the content checksum and the anchor state are resolved in the main
  // process, never supplied by the window.
  pdfAnnotations: {
    list(request: PdfAnnotationAnchorRequest): Promise<PdfAnnotationListResult>
    create(request: PdfAnnotationCreateRequest): Promise<PdfAnnotation>
    remove(request: PdfAnnotationRemoveRequest): Promise<PdfAnnotationRemoveResult>
    reattach(request: PdfAnnotationReattachRequest): Promise<PdfAnnotationReattachResult>
    import(request: PdfAnnotationAnchorRequest): Promise<PdfAnnotationImportOutcome>
    // Writes the markup of this version into a COPY of it; the version's own file is never written.
    exportAnnotated(request: PdfAnnotationExportRequest): Promise<PdfAnnotationExportOutcome>
    // Writes the annotations as a list. Produces no PDF.
    exportNotes(request: PdfAnnotationExportRequest): Promise<PdfAnnotationExportOutcome>
  }
  figure: {
    // Reviews a figure against the publication-grade correctness checklist.
    review(request: {
      projectId: string
      request: FigureReviewRequest
    }): Promise<FigureReviewResult>
  }
  query: {
    // Runs a read-only introspection query against the app database (project-scoped, 200-row cap).
    run(request: { projectId: string; sql: string }): Promise<HostQueryResult>
  }
  window: {
    // Closes the focused window (the Cmd+W / Ctrl+W fallback when no preview panel is open).
    close(): Promise<void>
    // Fires when Cmd+W / Ctrl+W is pressed; the renderer decides pane-vs-window.
    onCloseActivePane(listener: () => void): RemoveListener
    findInPage?(request: WindowFindRequest): void
    clearFind?(): void
    // Announces the Workspace is mounted (READY) and returns a teardown that announces UNREADY.
    announceWindowFindReady?(): RemoveListener
    onFindInPageResult?(listener: AcpListener<WindowFindResult>): RemoveListener
    // Overlay-only: main signals the bar was shown; the overlay asks main to hide it.
    onShowWindowFind?(listener: AcpListener<WindowFindAppearance>): RemoveListener
    onWindowFindAppearance?(listener: AcpListener<WindowFindAppearance>): RemoveListener
    announceWindowFindAppearance?(appearance: WindowFindAppearance): void
    closeFind?(): void
    // Fires when main asks to confirm a close/quit; the renderer renders the modal and replies.
    onCloseConfirmRequest?(listener: (payload: CloseConfirmRequest) => void): RemoveListener
    // Renderer -> main: modal-mounted ack, then the user's choice, keyed by requestId.
    sendCloseConfirmResponse?(payload: CloseConfirmResponse): void
  }
}

declare global {
  interface Window {
    api: PureScienceAPI
  }
}

export {}
