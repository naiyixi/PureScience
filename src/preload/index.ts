import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

import { createElectronRendererContractAdapter } from './electron-renderer-contract-adapter'
import type { PureScienceAPI } from './renderer-api'

import type { ComputeApprovalDecision, ComputeApprovalRequest, JobSummary } from '../shared/compute'
import type { NotebookLanguage, NotebookSessionRequest } from '../shared/notebook'
import type { NotebookRuntimeBindingRequest } from '../shared/notebook-runtime'
import type {
  ImportLockRequest,
  ImportLockResult,
  NamedEnvironmentRequest,
  NamedEnvironmentResult
} from '../shared/notebook-env'
import type {
  DiscoveredInterpreter,
  RuntimePackageMutation,
  RuntimePackageMutationResult
} from '../shared/notebook-runtime'
import type {
  AddCustomServerRequest,
  AuthenticateCustomServerRequest,
  ExportCustomServerTemplateRequest,
  CreateSkillRequest,
  DeleteSkillRequest,
  ExportSkillRequest,
  ForkImportedSkillRequest,
  ImportAgentHomeSkillsRequest,
  ImportSkillRequest,
  ImportSkillZipBatchRequest,
  ImportSkillZipRequest,
  InstallCodebuddyRequest,
  InstallDeepSeekHarnessRequest,
  InstallHermesRequest,
  InstallCodexRequest,
  PreviewAgentHomeSkillRequest,
  PreviewGitHubSkillRequest,
  PreviewSkillZipRequest,
  RemoveCustomServerRequest,
  RespondApprovalRequest,
  ScanRepoRequest,
  SelectCustomServerTemplateRequest,
  SetConnectorAutoAllowRequest,
  SetConnectorEnabledRequest,
  SetConnectorsEnabledRequest,
  SetCustomServerEnabledRequest,
  SetNcbiCredentialsRequest,
  SetSkillEnabledRequest,
  SetToolPermissionRequest,
  UpdateCustomServerRequest,
  UpdateSkillRequest
} from '../shared/settings'
import type {
  CompletionHandoffCommand,
  CreateSpecialistRequest,
  DuplicateSpecialistRequest,
  ResolveSessionSpecialistRequest,
  SetSessionSpecialistRequest,
  SetSpecialistEnabledRequest,
  UpdateSpecialistRequest
} from '../shared/specialist'
import type {
  SpecialistDeleteRequest,
  SpecialistExportRequest,
  SpecialistPackageInstallRequest
} from '../shared/specialist-package'
import type {
  AddMarketplaceSourceRequest,
  CancelMarketplaceCandidateRequest,
  GetMarketplaceReleaseRequest,
  InspectGitHubMarketplaceSourceRequest,
  ListMarketplaceRequest,
  MarketplaceDownloadProgress,
  MarketplaceInstallRequest,
  PrepareMarketplaceInstallRequest,
  RemoveMarketplaceSourceRequest
} from '../shared/specialist-marketplace'
import type { PluginCatalogRequest } from '../shared/plugin-source'
import type {
  ReviewRunRequest,
  ReviewSessionRequest,
  ReviewSuppressionEvent,
  VerificationChecklistMutationRequest,
  ContextSummaryChunkView
} from '../shared/reviewer'
import type { ReviewEvidenceRequest } from '../shared/review-evidence'
import type { RoutineConfigureRequest } from '../shared/routine'
import type { EndpointRegisterRequest } from '../shared/endpoint'
import type { AnnotationSetRequest } from '../shared/annotation'
import type { SessionBookmarkInput } from '../shared/bookmark'
import type {
  PdfAnnotationAnchorRequest,
  PdfAnnotationCreateRequest,
  PdfAnnotationExportRequest,
  PdfAnnotationReattachRequest,
  PdfAnnotationRemoveRequest
} from '../shared/pdf-annotation-surface'
import type { GlobalSearchPinFilters } from '../shared/global-search-pins'
import type { PdfTranslationWindowRequest } from '../shared/pdf'
import type { OcrRecogniseRequest } from '../shared/ocr'
import type {
  CaseBundleExportRequest,
  CaseBundleImportRequest,
  CaseInstallRequest,
  CaseMarketplaceRequest
} from '../shared/case-bundle'
import type { CasePublishRequest } from '../shared/case-publish'
import type { FigureReviewRequest } from '../shared/figure'
import { announceWindowFindReady, subscribeCloseActivePane } from '../shared/window-controls'

type RemoveListener = () => void
type AcpListener<Payload> = (payload: Payload) => void

// Subscribes to one IPC channel and returns a renderer-safe unsubscribe callback.
const onIpcMessage = <Payload>(channel: string, listener: AcpListener<Payload>): RemoveListener => {
  const wrappedListener = (_event: IpcRendererEvent, payload: Payload): void => listener(payload)

  ipcRenderer.on(channel, wrappedListener)

  return () => {
    ipcRenderer.removeListener(channel, wrappedListener)
  }
}

const electronRendererContracts = createElectronRendererContractAdapter({
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  send: (channel, ...args) => ipcRenderer.send(channel, ...args),
  on: (channel, listener) => ipcRenderer.on(channel, listener),
  removeListener: (channel, listener) => ipcRenderer.removeListener(channel, listener),
  getPathForFile: (file) => webUtils.getPathForFile(file as File)
})

// Exposes the small, typed bridge surface available to renderer code.
const api: PureScienceAPI = {
  saveBlobFile: (request) => electronRendererContracts.invoke('saveBlobFile', request),
  saveManagedFile: (request) => electronRendererContracts.invoke('saveManagedFile', request),
  saveSessionArtifacts: (request) =>
    electronRendererContracts.invoke('saveSessionArtifacts', request),
  platform: process.platform,
  getRuntimeVersions: () => ({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }),
  lifecycle: {
    getClientId: () => electronRendererContracts.invoke('lifecycle.getClientId')
  },
  diagnostics: {
    reportRendererFailure: (report) =>
      electronRendererContracts.send('diagnostics.reportRendererFailure', report),
    exportSupportBundle: () => electronRendererContracts.invoke('diagnostics.exportSupportBundle'),
    listVisionEvidence: (request) =>
      electronRendererContracts.invoke('diagnostics.listVisionEvidence', request)
  },
  acp: {
    getState: () => electronRendererContracts.invoke('acp.getState'),
    getPlanProjection: (projectId, sessionId) =>
      electronRendererContracts.invoke('acp.getPlanProjection', projectId, sessionId),
    respondPlan: (request) => electronRendererContracts.invoke('acp.respondPlan', request),
    connect: (request) => electronRendererContracts.invoke('acp.connect', request),
    disconnect: () => electronRendererContracts.invoke('acp.disconnect'),
    createSession: (request) => electronRendererContracts.invoke('acp.createSession', request),
    resumeSession: (request) => electronRendererContracts.invoke('acp.resumeSession', request),
    continueInterruptedTurn: (request) =>
      electronRendererContracts.invoke('acp.continueInterruptedTurn', request),
    resetSessionContext: (request) =>
      electronRendererContracts.invoke('acp.resetSessionContext', request),
    sendPrompt: (request) => electronRendererContracts.invoke('acp.sendPrompt', request),
    compactSession: (request) => electronRendererContracts.invoke('acp.compactSession', request),
    cancel: (request) => electronRendererContracts.invoke('acp.cancel', request),
    deleteSession: (request) => electronRendererContracts.invoke('acp.deleteSession', request),
    respondToPermission: (response) =>
      electronRendererContracts.invoke('acp.respondToPermission', response),
    setPermissionProfile: (request) =>
      electronRendererContracts.invoke('acp.setPermissionProfile', request),
    revokePermissionGrant: (request) =>
      electronRendererContracts.invoke('acp.revokePermissionGrant', request),
    onState: (listener) => electronRendererContracts.subscribe('acp.onState', listener),
    onEvent: (listener) => electronRendererContracts.subscribe('acp.onEvent', listener),
    onPermissionRequest: (listener) =>
      electronRendererContracts.subscribe('acp.onPermissionRequest', listener),
    onElicitationRequest: (listener) =>
      electronRendererContracts.subscribe('acp.onElicitationRequest', listener),
    respondElicitation: (request) =>
      electronRendererContracts.invoke('acp.respondElicitation', request)
  },
  permissions: {
    list: () => electronRendererContracts.invoke('permissions.list'),
    revoke: (request) => electronRendererContracts.invoke('permissions.revoke', request),
    extendUndo: (request) => electronRendererContracts.invoke('permissions.extendUndo', request),
    restore: (request) => electronRendererContracts.invoke('permissions.restore', request),
    restoreDefaults: (request) =>
      electronRendererContracts.invoke('permissions.restoreDefaults', request),
    onChanged: (listener) => electronRendererContracts.subscribe('permissions.onChanged', listener)
  },
  egress: {
    onApprovalRequest: (listener) =>
      electronRendererContracts.subscribe('egress.onApprovalRequest', listener),
    respondApproval: (request) =>
      electronRendererContracts.invoke('egress.respondApproval', request)
  },
  folderGrants: {
    list: () => electronRendererContracts.invoke('folderGrants.list'),
    grant: (request) => electronRendererContracts.invoke('folderGrants.grant', request),
    revoke: (request) => electronRendererContracts.invoke('folderGrants.revoke', request)
  },
  sessions: {
    // The list tier: identity and metadata for every session, without the active Branch's content.
    listCatalog: () => electronRendererContracts.invoke('sessions.listCatalog'),
    // Loads every per-session file plus the last-open manifest from the main process.
    loadAll: () => electronRendererContracts.invoke('sessions.loadAll'),
    // The document tier: one session's full content, read from its own file on demand.
    readDocument: (request) => electronRendererContracts.invoke('sessions.readDocument', request),
    // What the session's own notebook run data occupies on disk, read before an irreversible deletion so the
    // confirmation can name what else it takes with it.
    readNotebookUsage: (request) =>
      electronRendererContracts.invoke('sessions.readNotebookUsage', request),
    // Persists a single sanitized session file.
    saveSession: (session, options) =>
      electronRendererContracts.invoke('sessions.saveSession', session, options),
    updateArchive: (request) => electronRendererContracts.invoke('sessions.updateArchive', request),
    // Removes one session file.
    deleteSession: (request) => electronRendererContracts.invoke('sessions.deleteSession', request),
    // Persists the last-open project/session pointer.
    saveManifest: (request) => electronRendererContracts.invoke('sessions.saveManifest', request),
    // Exports the authoritative persisted active branch through a main-owned Save As flow.
    exportConversation: (request) =>
      electronRendererContracts.invoke('sessions.exportConversation', request),
    // Writes a portable .science session package through the same main-owned Save As flow.
    exportPackage: (request) => electronRendererContracts.invoke('sessions.exportPackage', request),
    // Reads a package and reports what it holds, without writing anything.
    previewPackage: (request) =>
      electronRendererContracts.invoke('sessions.previewPackage', request),
    // Lands a previewed package as a new read-only session.
    importPackage: (request) => electronRendererContracts.invoke('sessions.importPackage', request),
    // Reports the posture an imported session carries (where it came from, when it was exported, and
    // the refusal it holds). `null` for an ordinary session.
    importPosture: (request) => electronRendererContracts.invoke('sessions.importPosture', request),
    // The six-field record sheet for one session. Read-only: assembling it never touches a store.
    recordSheet: (request) => electronRendererContracts.invoke('sessions.recordSheet', request),
    onFlushRequest: (listener) =>
      electronRendererContracts.subscribe('sessions.onFlushRequest', listener),
    sendFlushResponse: (response) =>
      electronRendererContracts.send('sessions.sendFlushResponse', response),
    onCreated: (listener) => electronRendererContracts.subscribe('sessions.onCreated', listener),
    onUpdated: (listener) => electronRendererContracts.subscribe('sessions.onUpdated', listener),
    onDeleted: (listener) => electronRendererContracts.subscribe('sessions.onDeleted', listener)
  },
  settings: {
    // Model-settings/onboarding surface: secrets stay in main, the renderer only sees masked views.
    getPreflight: () => electronRendererContracts.invoke('settings.getPreflight'),
    getSettings: () => electronRendererContracts.invoke('settings.getSettings'),
    isEncryptionAvailable: () => electronRendererContracts.invoke('settings.isEncryptionAvailable'),
    isNpmAvailable: () => electronRendererContracts.invoke('settings.isNpmAvailable'),
    checkEnvironment: () => electronRendererContracts.invoke('settings.checkEnvironment'),
    detectClaude: () => electronRendererContracts.invoke('settings.detectClaude'),
    detectOpencode: () => electronRendererContracts.invoke('settings.detectOpencode'),
    detectCodebuddy: () => electronRendererContracts.invoke('settings.detectCodebuddy'),
    detectDeepSeekHarness: () => electronRendererContracts.invoke('settings.detectDeepSeekHarness'),
    detectHermes: () => electronRendererContracts.invoke('settings.detectHermes'),
    detectCodex: () => electronRendererContracts.invoke('settings.detectCodex'),
    installClaude: (request) => electronRendererContracts.invoke('settings.installClaude', request),
    installOpencode: (request) =>
      electronRendererContracts.invoke('settings.installOpencode', request),
    installDeepSeekHarness: (request: InstallDeepSeekHarnessRequest) =>
      electronRendererContracts.invoke('settings.installDeepSeekHarness', request),
    installHermes: (request: InstallHermesRequest) =>
      electronRendererContracts.invoke('settings.installHermes', request),
    installCodex: (request: InstallCodexRequest) =>
      electronRendererContracts.invoke('settings.installCodex', request),
    installCodebuddy: (request: InstallCodebuddyRequest) =>
      electronRendererContracts.invoke('settings.installCodebuddy', request),
    uninstallClaude: () => electronRendererContracts.invoke('settings.uninstallClaude'),
    uninstallOpencode: () => electronRendererContracts.invoke('settings.uninstallOpencode'),
    uninstallCodex: () => electronRendererContracts.invoke('settings.uninstallCodex'),
    upsertProvider: (request) =>
      electronRendererContracts.invoke('settings.upsertProvider', request),
    deleteProvider: (request) =>
      electronRendererContracts.invoke('settings.deleteProvider', request),
    setActiveProvider: (request) =>
      electronRendererContracts.invoke('settings.setActiveProvider', request),
    xaiOauthStart: () => electronRendererContracts.invoke('settings.xaiOauthStart'),
    xaiOauthComplete: (request) =>
      electronRendererContracts.invoke('settings.xaiOauthComplete', request),
    xaiOauthRefresh: (request) =>
      electronRendererContracts.invoke('settings.xaiOauthRefresh', request),
    xaiOauthStatus: (request) =>
      electronRendererContracts.invoke('settings.xaiOauthStatus', request),
    xaiOauthLogout: (request) =>
      electronRendererContracts.invoke('settings.xaiOauthLogout', request),
    setAgentFramework: (request) =>
      electronRendererContracts.invoke('settings.setAgentFramework', request),
    setVisionModel: (request) =>
      electronRendererContracts.invoke('settings.setVisionModel', request),
    setScenarioModel: (request) =>
      electronRendererContracts.invoke('settings.setScenarioModel', request),
    setReasoningEffort: (request) =>
      electronRendererContracts.invoke('settings.setReasoningEffort', request),
    setNotificationsEnabled: (request) =>
      electronRendererContracts.invoke('settings.setNotificationsEnabled', request),
    setBuiltinAgent: (request) =>
      electronRendererContracts.invoke('settings.setBuiltinAgent', request),
    setConversationSkillImportEnabled: (request) =>
      electronRendererContracts.invoke('settings.setConversationSkillImportEnabled', request),
    setChemistryToolsEnabled: (request) =>
      electronRendererContracts.invoke('settings.setChemistryToolsEnabled', request),
    setClosePreference: (request) =>
      electronRendererContracts.invoke('settings.setClosePreference', request),
    setDefaultPermissionProfile: (request) =>
      electronRendererContracts.invoke('settings.setDefaultPermissionProfile', request),
    setAppIconVariant: (request) =>
      electronRendererContracts.invoke('settings.setAppIconVariant', request),
    // 导出署名与许可：值会逐字进入 RO-Crate，空串等于清除。
    setExportAuthor: (request) =>
      electronRendererContracts.invoke('settings.setExportAuthor', request),
    setExportLicense: (request) =>
      electronRendererContracts.invoke('settings.setExportLicense', request),
    // Reports the interface language the window is showing, so main-process prose can match it.
    setUiLanguage: (request) => electronRendererContracts.invoke('settings.setUiLanguage', request),
    listAppIcons: () => electronRendererContracts.invoke('settings.listAppIcons'),
    validateProvider: (request) =>
      electronRendererContracts.invoke('settings.validateProvider', request),
    cancelCodexLogin: () => electronRendererContracts.invoke('settings.cancelCodexLogin'),
    cancelClaudeLogin: () => electronRendererContracts.invoke('settings.cancelClaudeLogin'),
    loginIsolatedCodex: () => electronRendererContracts.invoke('settings.loginIsolatedCodex'),
    logoutIsolatedCodex: () => electronRendererContracts.invoke('settings.logoutIsolatedCodex'),
    loginSharedClaude: () => electronRendererContracts.invoke('settings.loginSharedClaude'),
    logoutSharedClaude: () => electronRendererContracts.invoke('settings.logoutSharedClaude'),
    // The Claude subscription's setup-token paste. Same shape as the codex login, but the renderer
    // supplies the token (no browser flow), so the payload is the plaintext string itself.
    loginIsolatedClaude: (token: string) =>
      electronRendererContracts.invoke('settings.loginIsolatedClaude', token),
    loginIsolatedClaudeBrowser: () =>
      electronRendererContracts.invoke('settings.loginIsolatedClaudeBrowser'),
    cancelIsolatedClaudeLogin: () =>
      electronRendererContracts.invoke('settings.cancelIsolatedClaudeLogin'),
    logoutIsolatedClaude: () => electronRendererContracts.invoke('settings.logoutIsolatedClaude'),
    refreshProviderModels: (request) =>
      electronRendererContracts.invoke('settings.refreshProviderModels', request),
    markOnboardingComplete: () =>
      electronRendererContracts.invoke('settings.markOnboardingComplete'),
    getPackageMirror: () => electronRendererContracts.invoke('settings.getPackageMirror'),
    setPackageMirror: (request) =>
      electronRendererContracts.invoke('settings.setPackageMirror', request),
    getMemory: () => electronRendererContracts.invoke('settings.getMemory'),
    setMemory: (memory) => electronRendererContracts.invoke('settings.setMemory', memory),
    setUseIntent: (useIntent) =>
      electronRendererContracts.invoke('settings.setUseIntent', useIntent),
    getCredentials: () => electronRendererContracts.invoke('settings.getCredentials'),
    getLocalParsingModels: () => electronRendererContracts.invoke('settings.getLocalParsingModels'),
    downloadLocalParsingModel: (request) =>
      electronRendererContracts.invoke('settings.downloadLocalParsingModel', request),
    getPurebioRuntime: () => electronRendererContracts.invoke('settings.getPurebioRuntime'),
    installPurebioRuntime: () => electronRendererContracts.invoke('settings.installPurebioRuntime'),
    uninstallPurebioRuntime: () =>
      electronRendererContracts.invoke('settings.uninstallPurebioRuntime'),
    getThirdPartyLicenses: () => electronRendererContracts.invoke('settings.getThirdPartyLicenses'),
    setCredential: (request) => electronRendererContracts.invoke('settings.setCredential', request),
    deleteCredential: (id: string) =>
      electronRendererContracts.invoke('settings.deleteCredential', id),
    testCredential: (request) =>
      electronRendererContracts.invoke('settings.testCredential', request),
    getEgress: () => electronRendererContracts.invoke('settings.getEgress'),
    setEgress: (egress) => electronRendererContracts.invoke('settings.setEgress', egress),
    getAutoApply: () => electronRendererContracts.invoke('settings.getAutoApply'),
    setAutoApply: (enabled) => electronRendererContracts.invoke('settings.setAutoApply', enabled),
    getProxy: () => electronRendererContracts.invoke('settings.getProxy'),
    setProxy: (proxy) => electronRendererContracts.invoke('settings.setProxy', proxy),
    executionProtection: (request) =>
      electronRendererContracts.invoke('settings.executionProtection', request),
    functionModels: (request) =>
      electronRendererContracts.invoke('settings.functionModels', request),
    skillAvailability: (request) =>
      electronRendererContracts.invoke('settings.skillAvailability', request),
    getExternalComputeEndpoints: () =>
      electronRendererContracts.invoke('settings.getExternalComputeEndpoints'),
    setExternalComputeEndpoint: (request) =>
      electronRendererContracts.invoke('settings.setExternalComputeEndpoint', request),
    deleteExternalComputeEndpoint: (providerId: string) =>
      electronRendererContracts.invoke('settings.deleteExternalComputeEndpoint', providerId),
    listSkills: () => electronRendererContracts.invoke('settings.listSkills'),
    skillReuse: () => electronRendererContracts.invoke('settings.skillReuse'),
    getSkillDetail: (id: string) => electronRendererContracts.invoke('settings.getSkillDetail', id),
    exportSkill: (request: ExportSkillRequest) =>
      electronRendererContracts.invoke('settings.exportSkill', request),
    setSkillEnabled: (request: SetSkillEnabledRequest) =>
      electronRendererContracts.invoke('settings.setSkillEnabled', request),
    createSkill: (request: CreateSkillRequest) =>
      electronRendererContracts.invoke('settings.createSkill', request),
    updateSkill: (request: UpdateSkillRequest) =>
      electronRendererContracts.invoke('settings.updateSkill', request),
    // Copies an imported skill into a personal one and hands back the new id, so the caller opens the
    // copy the catalog will show rather than one it derives again on this side.
    forkImportedSkill: (request: ForkImportedSkillRequest) =>
      electronRendererContracts.invoke('settings.forkImportedSkill', request),
    deleteSkill: (request: DeleteSkillRequest) =>
      electronRendererContracts.invoke('settings.deleteSkill', request),
    importSkill: (request: ImportSkillRequest) =>
      electronRendererContracts.invoke('settings.importSkill', request),
    importSkillZip: (request: ImportSkillZipRequest) =>
      electronRendererContracts.invoke('settings.importSkillZip', request),
    importSkillZipBatch: (request: ImportSkillZipBatchRequest) =>
      electronRendererContracts.invoke('settings.importSkillZipBatch', request),
    previewSkillZip: (request: PreviewSkillZipRequest) =>
      electronRendererContracts.invoke('settings.previewSkillZip', request),
    previewGitHubSkill: (request: PreviewGitHubSkillRequest) =>
      electronRendererContracts.invoke('settings.previewGitHubSkill', request),
    scanRepoSkills: (request: ScanRepoRequest) =>
      electronRendererContracts.invoke('settings.scanRepoSkills', request),
    // Lists installed skills from the shared global source plus the active framework's source.
    listAgentHomeSkills: () => electronRendererContracts.invoke('settings.listAgentHomeSkills'),
    previewAgentHomeSkill: (request: PreviewAgentHomeSkillRequest) =>
      electronRendererContracts.invoke('settings.previewAgentHomeSkill', request),
    importAgentHomeSkills: (request: ImportAgentHomeSkillsRequest) =>
      electronRendererContracts.invoke('settings.importAgentHomeSkills', request),
    listConnectors: () => electronRendererContracts.invoke('settings.listConnectors'),
    previewCustomServerTemplateExport: (id: string) =>
      electronRendererContracts.invoke('settings.previewCustomServerTemplateExport', id),
    selectCustomServerTemplate: (request?: SelectCustomServerTemplateRequest) =>
      electronRendererContracts.invoke('settings.selectCustomServerTemplate', request),
    exportCustomServerTemplate: (request: ExportCustomServerTemplateRequest) =>
      electronRendererContracts.invoke('settings.exportCustomServerTemplate', request),
    getConnectorDetail: (id: string) =>
      electronRendererContracts.invoke('settings.getConnectorDetail', id),
    setConnectorEnabled: (request: SetConnectorEnabledRequest) =>
      electronRendererContracts.invoke('settings.setConnectorEnabled', request),
    setConnectorsEnabled: (request: SetConnectorsEnabledRequest) =>
      electronRendererContracts.invoke('settings.setConnectorsEnabled', request),
    setConnectorAutoAllow: (request: SetConnectorAutoAllowRequest) =>
      electronRendererContracts.invoke('settings.setConnectorAutoAllow', request),
    setToolPermission: (request: SetToolPermissionRequest) =>
      electronRendererContracts.invoke('settings.setToolPermission', request),
    signOutCustomServer: (request: { id: string }) =>
      electronRendererContracts.invoke('settings.signOutCustomServer', request),
    testCustomServer: (request: { id: string }) =>
      electronRendererContracts.invoke('settings.testCustomServer', request),
    setNcbiCredentials: (request: SetNcbiCredentialsRequest) =>
      electronRendererContracts.invoke('settings.setNcbiCredentials', request),
    addCustomServer: (request: AddCustomServerRequest) =>
      electronRendererContracts.invoke('settings.addCustomServer', request),
    setCustomServerEnabled: (request: SetCustomServerEnabledRequest) =>
      electronRendererContracts.invoke('settings.setCustomServerEnabled', request),
    removeCustomServer: (request: RemoveCustomServerRequest) =>
      electronRendererContracts.invoke('settings.removeCustomServer', request),
    exportMcpServers: () => electronRendererContracts.invoke('settings.exportMcpServers'),
    importMcpServers: (json: unknown) =>
      electronRendererContracts.invoke('settings.importMcpServers', json),
    updateCustomServer: (request: UpdateCustomServerRequest) =>
      electronRendererContracts.invoke('settings.updateCustomServer', request),
    authenticateCustomServer: (request: AuthenticateCustomServerRequest) =>
      electronRendererContracts.invoke('settings.authenticateCustomServer', request),
    cancelCustomServerAuthentication: (request: AuthenticateCustomServerRequest) =>
      electronRendererContracts.invoke('settings.cancelCustomServerAuthentication', request),
    // Fires when a connector call needs the user's approval (external data-egress gate).
    onConnectorApprovalRequest: (listener) =>
      electronRendererContracts.subscribe('settings.onConnectorApprovalRequest', listener),
    onSkillImportApprovalRequest: (listener) =>
      electronRendererContracts.subscribe('settings.onSkillImportApprovalRequest', listener),
    onSkillImportApprovalSettled: (listener) =>
      electronRendererContracts.subscribe('settings.onSkillImportApprovalSettled', listener),
    replayPendingSkillImportApprovals: () =>
      electronRendererContracts.invoke('settings.replayPendingSkillImportApprovals'),
    respondSkillImportApproval: (response) =>
      electronRendererContracts.invoke('settings.respondSkillImportApproval', response),
    respondConnectorApproval: (request: RespondApprovalRequest) =>
      electronRendererContracts.invoke('settings.respondConnectorApproval', request),
    // Streams live installer output while a one-click install runs.
    onInstallLog: (listener) =>
      electronRendererContracts.subscribe('settings.onInstallLog', listener)
  },
  remoteAccess: {
    getSnapshot: () => electronRendererContracts.invoke('remoteAccess.getSnapshot'),
    detect: () => electronRendererContracts.invoke('remoteAccess.detect'),
    disable: () => electronRendererContracts.invoke('remoteAccess.disable'),
    setMode: (request) => electronRendererContracts.invoke('remoteAccess.setMode', request),
    approve: (request) => electronRendererContracts.invoke('remoteAccess.approve', request),
    reject: (request) => electronRendererContracts.invoke('remoteAccess.reject', request),
    revokeBrowser: (request) =>
      electronRendererContracts.invoke('remoteAccess.revokeBrowser', request),
    onChanged: (listener) =>
      electronRendererContracts.subscribe('remoteAccess.onChanged', () => listener())
  },
  specialist: {
    list: () => electronRendererContracts.invoke('specialist.list'),
    create: (request: CreateSpecialistRequest) =>
      electronRendererContracts.invoke('specialist.create', request),
    update: (request: UpdateSpecialistRequest) =>
      electronRendererContracts.invoke('specialist.update', request),
    setEnabled: (request: SetSpecialistEnabledRequest) =>
      electronRendererContracts.invoke('specialist.setEnabled', request),
    previewDelete: (request: { id: string }) =>
      electronRendererContracts.invoke('specialist.previewDelete', request),
    delete: (request: SpecialistDeleteRequest) =>
      electronRendererContracts.invoke('specialist.delete', request),
    duplicate: (request: DuplicateSpecialistRequest) =>
      electronRendererContracts.invoke('specialist.duplicate', request),
    exportContributionTemplate: () =>
      electronRendererContracts.invoke('specialist.exportContributionTemplate'),
    previewExport: (request: { specialistId: string }) =>
      electronRendererContracts.invoke('specialist.previewExport', request),
    exportSpecialist: (request: SpecialistExportRequest) =>
      electronRendererContracts.invoke('specialist.exportSpecialist', request),
    selectPackage: () => electronRendererContracts.invoke('specialist.selectPackage'),
    installPackage: (request: SpecialistPackageInstallRequest) =>
      electronRendererContracts.invoke('specialist.installPackage', request),
    cancelPackage: (request: SpecialistPackageInstallRequest) =>
      electronRendererContracts.invoke('specialist.cancelPackage', request),
    pluginSourcePreview: (request: { reference: string }) =>
      electronRendererContracts.invoke('specialist.pluginSourcePreview', request),
    pluginSourceCancel: () => electronRendererContracts.invoke('specialist.pluginSourceCancel'),
    pluginSourceDeploy: (request: { token: string; confirmed: boolean }) =>
      electronRendererContracts.invoke('specialist.pluginSourceDeploy', request),
    pluginSourceRunOnce: (request: { token: string; confirmed: boolean }) =>
      electronRendererContracts.invoke('specialist.pluginSourceRunOnce', request),
    // The read side of the same feature: what is deployed, and removing one of them. Removing is a
    // decision, so the request carries the confirmation the window showed.
    pluginCatalog: (request: PluginCatalogRequest) =>
      electronRendererContracts.invoke('specialist.pluginCatalog', request),
    savePackageReport: (request: SpecialistPackageInstallRequest) =>
      electronRendererContracts.invoke('specialist.savePackageReport', request),
    onCatalogChanged: (listener: () => void) =>
      electronRendererContracts.subscribe('specialist.onCatalogChanged', listener),
    // Compatibility-only pending-selection broadcast; approved SDK handoffs use lifecycle events.
    onPendingSwitch: (listener) =>
      electronRendererContracts.subscribe('specialist.onPendingSwitch', listener),
    getHandoffEvents: (sessionId: string) =>
      electronRendererContracts.invoke('specialist.getHandoffEvents', sessionId),
    onHandoffLifecycleEvent: (listener) =>
      electronRendererContracts.subscribe('specialist.onHandoffLifecycleEvent', listener),
    retryHandoff: (request: CompletionHandoffCommand) =>
      electronRendererContracts.invoke('specialist.retryHandoff', request),
    cancelHandoff: (request: CompletionHandoffCommand) =>
      electronRendererContracts.invoke('specialist.cancelHandoff', request),
    // Session switching (issue 07).
    setSessionSpecialist: (request: SetSessionSpecialistRequest) =>
      electronRendererContracts.invoke('specialist.setSessionSpecialist', request),
    resolveSessionSpecialist: (request: ResolveSessionSpecialistRequest) =>
      electronRendererContracts.invoke('specialist.resolveSessionSpecialist', request),
    marketplaceList: (request?: ListMarketplaceRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceList', request),
    marketplaceInspectGithubSource: (request: InspectGitHubMarketplaceSourceRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceInspectGithubSource', request),
    marketplaceAddSource: (request: AddMarketplaceSourceRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceAddSource', request),
    marketplaceRemoveSource: (request: RemoveMarketplaceSourceRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceRemoveSource', request),
    marketplaceGetRelease: (request: GetMarketplaceReleaseRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceGetRelease', request),
    marketplacePrepareInstall: (request: PrepareMarketplaceInstallRequest) =>
      electronRendererContracts.invoke('specialist.marketplacePrepareInstall', request),
    marketplaceCancelCandidate: (request: CancelMarketplaceCandidateRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceCancelCandidate', request),
    marketplaceInstall: (request: MarketplaceInstallRequest) =>
      electronRendererContracts.invoke('specialist.marketplaceInstall', request),
    onMarketplaceDownloadProgress: (listener: (progress: MarketplaceDownloadProgress) => void) =>
      electronRendererContracts.subscribe('specialist.onMarketplaceDownloadProgress', listener)
  },
  handoff: {
    // `list` / `retry` used to live here, inviting `handoff.list` / `handoff.retry` — channel names that
    // were never registered (the lifecycle channels are `handoff-lifecycle:list` / `:retry`, and the UI's
    // own path is `specialist.getHandoffEvents` / `specialist.retryHandoff`). Rather than keep a wrapper
    // nobody calls and that could not have worked, the dead pair is gone; the live event stays.
    onChanged: (listener) => electronRendererContracts.subscribe('handoff.onChanged', listener)
  },
  logs: {
    getPath: () => electronRendererContracts.invoke('logs.getPath'),
    openFile: () => electronRendererContracts.invoke('logs.openFile'),
    revealInFolder: () => electronRendererContracts.invoke('logs.revealInFolder')
  },
  // The knowledge store's window surface. Local-only: these three never reach the remote Web dispatch.
  md: {
    run: (request) => electronRendererContracts.invoke('md.run', request),
    status: () => electronRendererContracts.invoke('md.status')
  },
  engines: {
    inverseFoldingStatus: () => electronRendererContracts.invoke('engines.inverseFoldingStatus'),
    runInverseFolding: (request) =>
      electronRendererContracts.invoke('engines.runInverseFolding', request)
  },
  knowledge: {
    listSources: () => electronRendererContracts.invoke('knowledge.listSources'),
    registerSource: (request) =>
      electronRendererContracts.invoke('knowledge.registerSource', request),
    removeSource: (request) => electronRendererContracts.invoke('knowledge.removeSource', request),
    removeSources: (request) =>
      electronRendererContracts.invoke('knowledge.removeSources', request),
    sweepCopies: () => electronRendererContracts.invoke('knowledge.sweepCopies'),
    search: (request) => electronRendererContracts.invoke('knowledge.search', request)
  },
  notifications: {
    clearAll: (request) => electronRendererContracts.invoke('notifications.clearAll', request),
    deleteItems: (request) =>
      electronRendererContracts.invoke('notifications.deleteItems', request),
    getSnapshot: () => electronRendererContracts.invoke('notifications.getSnapshot'),
    markAllRead: (request) =>
      electronRendererContracts.invoke('notifications.markAllRead', request),
    markRead: (request) => electronRendererContracts.invoke('notifications.markRead', request),
    markSessionCompletionsRead: (request) =>
      electronRendererContracts.invoke('notifications.markSessionCompletionsRead', request),
    onChanged: (listener) =>
      electronRendererContracts.subscribe('notifications.onChanged', listener),
    // Main-process task notifications route their click through this channel.
    onOpenSession: (listener) =>
      electronRendererContracts.subscribe('notifications.onOpenSession', listener),
    peekPendingOpenSession: () =>
      electronRendererContracts.invoke('notifications.peekPendingOpenSession'),
    takePendingOpenSession: (expectedToken) =>
      electronRendererContracts.invoke('notifications.takePendingOpenSession', expectedToken),
    syncViewState: (state) => electronRendererContracts.send('notifications.syncViewState', state),
    onViewProbe: (listener) =>
      electronRendererContracts.subscribe('notifications.onViewProbe', listener)
  },
  network: {
    getInfo: () => electronRendererContracts.invoke('network.getInfo'),
    checkConnectivity: () => electronRendererContracts.invoke('network.checkConnectivity')
  },
  // Case bundles travel between machines as a folder with a manifest; both directions are local-only.
  caseBundles: {
    exportBundle: (request: CaseBundleExportRequest) =>
      electronRendererContracts.invoke('caseBundles.exportBundle', request),
    fetchMarketplace: (request: CaseMarketplaceRequest) =>
      electronRendererContracts.invoke('caseBundles.fetchMarketplace', request),
    importBundle: (request: CaseBundleImportRequest) =>
      electronRendererContracts.invoke('caseBundles.importBundle', request),
    installFromMarketplace: (request: CaseInstallRequest) =>
      electronRendererContracts.invoke('caseBundles.installFromMarketplace', request),
    publish: (request: CasePublishRequest) =>
      electronRendererContracts.invoke('caseBundles.publish', request)
  },
  cli: {
    getStatus: () => electronRendererContracts.invoke('cli.getStatus'),
    install: () => electronRendererContracts.invoke('cli.install'),
    uninstall: () => electronRendererContracts.invoke('cli.uninstall')
  },
  update: {
    getAppInfo: () => electronRendererContracts.invoke('update.getAppInfo'),
    getStatus: () => electronRendererContracts.invoke('update.getStatus'),
    check: () => electronRendererContracts.invoke('update.check'),
    download: () => electronRendererContracts.invoke('update.download'),
    cancel: () => electronRendererContracts.invoke('update.cancel'),
    apply: () => electronRendererContracts.invoke('update.apply'),
    onStatus: (listener) => electronRendererContracts.subscribe('update.onStatus', listener),
    onProgress: (listener) => electronRendererContracts.subscribe('update.onProgress', listener)
  },
  projects: {
    // Project CRUD backed by the SQLite/Prisma layer (scope: projects only).
    list: () => electronRendererContracts.invoke('projects.list'),
    get: (id) => electronRendererContracts.invoke('projects.get', id),
    create: (request) => electronRendererContracts.invoke('projects.create', request),
    update: (request) => electronRendererContracts.invoke('projects.update', request),
    updateArchive: (request) => electronRendererContracts.invoke('projects.updateArchive', request),
    delete: (request) => electronRendererContracts.invoke('projects.delete', request),
    onCreated: (listener) => electronRendererContracts.subscribe('projects.onCreated', listener),
    onUpdated: (listener) => electronRendererContracts.subscribe('projects.onUpdated', listener),
    onDeleted: (listener) => electronRendererContracts.subscribe('projects.onDeleted', listener)
  },
  // One Project as an RO-Crate 1.1 research object. Desktop only: the crate is a folder on this machine
  // and the destination comes from a native dialogue.
  roCrate: {
    exportProject: (request) => electronRendererContracts.invoke('roCrate.exportProject', request),
    // Desktop only, and read-only: the folder is on this machine and nothing is written into it.
    inspectExternal: (request) =>
      electronRendererContracts.invoke('roCrate.inspectExternal', request)
  },
  // Files exposes metadata pages only. Thumbnail/full-preview bytes continue through the existing
  // artifact/upload APIs after a visible item has been selected or rendered.
  projectFiles: {
    getOverview: (request) => electronRendererContracts.invoke('projectFiles.getOverview', request),
    // Batched counts for the user-case section: one read for every project that ran, not one per project.
    getOverviews: (request) =>
      electronRendererContracts.invoke('projectFiles.getOverviews', request),
    listFiles: (request) => electronRendererContracts.invoke('projectFiles.listFiles', request),
    // One batched read for the Home chips: a project's file-type list is derived in main, so the renderer
    // never has to ask once per project.
    listKinds: (request) => electronRendererContracts.invoke('projectFiles.listKinds', request),
    listArtifactGroups: (request) =>
      electronRendererContracts.invoke('projectFiles.listArtifactGroups', request),
    searchArtifacts: (request) =>
      electronRendererContracts.invoke('projectFiles.searchArtifacts', request),
    repairIndex: (request) => electronRendererContracts.invoke('projectFiles.repairIndex', request),
    onChanged: (listener) => electronRendererContracts.subscribe('projectFiles.onChanged', listener)
  },
  search: {
    // One query across sessions, message bodies, project files and the literature library. The
    // response always reports what it scanned, so an empty result is never presented as absence.
    query: (request) => electronRendererContracts.invoke('search.query', request),
    // Captures a hit as a fingerprintable evidence line, or rechecks one that was captured earlier.
    evidence: (request) => electronRendererContracts.invoke('search.evidence', request)
  },
  compute: {
    // SSH compute host record CRUD, backed by the same SQLite/Prisma layer as projects.
    list: () => electronRendererContracts.invoke('compute.list'),
    get: (providerId) => electronRendererContracts.invoke('compute.get', providerId),
    create: (request) => electronRendererContracts.invoke('compute.create', request),
    delete: (request) => electronRendererContracts.invoke('compute.delete', request),
    sshConfigAliases: () => electronRendererContracts.invoke('compute.sshConfigAliases'),
    probe: (providerId) => electronRendererContracts.invoke('compute.probe', providerId),
    detailsGet: (providerId) =>
      electronRendererContracts.invoke('compute.detailsGet', providerId) as Promise<{
        doc: string
        isSkeleton: boolean
      }>,
    detailsSave: (providerId, text, oldText, author) =>
      electronRendererContracts.invoke(
        'compute.detailsSave',
        providerId,
        text,
        oldText,
        author
      ) as Promise<void>,
    scratchSet: (providerId, path) =>
      electronRendererContracts.invoke('compute.scratchSet', providerId, path),
    concurrencySet: (providerId, limit) =>
      electronRendererContracts.invoke('compute.concurrencySet', providerId, limit),
    executionModeSet: (providerId, mode) =>
      electronRendererContracts.invoke('compute.executionModeSet', providerId, mode),
    download: (providerId, remotePath, dest) =>
      electronRendererContracts.invoke('compute.download', providerId, remotePath, dest),
    revealInFolder: (filePath) =>
      electronRendererContracts.invoke('compute.revealInFolder', filePath),
    // Fires when a compute call needs user approval (runs before any SSH is made).
    onApprovalRequest: (listener: (request: ComputeApprovalRequest) => void) =>
      electronRendererContracts.subscribe('compute.onApprovalRequest', listener),
    // Renderer sends back the user's decision (once / conversation / project / deny).
    respondApproval: (request: { id: string; decision: ComputeApprovalDecision }) =>
      electronRendererContracts.invoke('compute.respondApproval', request),
    listDir: (providerId, path) =>
      electronRendererContracts.invoke('compute.listDir', providerId, path),
    bookmarksGet: (providerId) =>
      electronRendererContracts.invoke('compute.bookmarksGet', providerId),
    bookmarksSet: (providerId, folders) =>
      electronRendererContracts.invoke('compute.bookmarksSet', providerId, folders),
    // Returns all jobs for a session as JobSummary[], optionally filtered by status (Phase 3d).
    jobsList: (filter: { sessionId: string; status?: string[] }) =>
      electronRendererContracts.invoke('compute.jobsList', filter),
    // The background-delivery ledger for a session (read-only): where each delivered result came from.
    deliveriesList: (sessionId) =>
      electronRendererContracts.invoke('compute.deliveriesList', sessionId),
    // Returns jobs pending analysis turn (notifiedAt set, notificationConsumedAt null).
    jobsPendingNotification: (sessionId) =>
      electronRendererContracts.invoke('compute.jobsPendingNotification', sessionId),
    // Marks job ids as notification-consumed after a successful analysis turn (issue 05).
    jobsMarkConsumed: (sessionId, jobIds) =>
      electronRendererContracts.invoke('compute.jobsMarkConsumed', sessionId, jobIds),
    // Stops a queued or running remote job on the user's instruction (IC39).
    jobsCancel: (jobId) => electronRendererContracts.invoke('compute.jobsCancel', jobId),
    // Fires when a job's status or tail changes (broadcast from the main-process poller).
    onJobUpdated: (listener: (job: JobSummary) => void) =>
      electronRendererContracts.subscribe('compute.onJobUpdated', listener),
    enabledHostsGet: (sessionId) =>
      electronRendererContracts.invoke('compute.enabledHostsGet', sessionId),
    enabledHostsSet: (sessionId, providerIds) =>
      electronRendererContracts.invoke('compute.enabledHostsSet', sessionId, providerIds)
  },
  // Project reference library (v1.51). Methods mirror the references:* renderer channels.
  references: {
    list: (projectId) => electronRendererContracts.invoke('references.list', projectId),
    add: (input) => electronRendererContracts.invoke('references.add', input),
    remove: (id) => electronRendererContracts.invoke('references.remove', id),
    listCollections: (projectId) =>
      electronRendererContracts.invoke('references.listCollections', projectId),
    createCollection: (input) =>
      electronRendererContracts.invoke('references.createCollection', input),
    deleteCollection: (id) => electronRendererContracts.invoke('references.deleteCollection', id),
    addToCollection: (collectionId, referenceId) =>
      electronRendererContracts.invoke('references.addToCollection', collectionId, referenceId),
    removeFromCollection: (collectionId, referenceId) =>
      electronRendererContracts.invoke(
        'references.removeFromCollection',
        collectionId,
        referenceId
      ),
    merge: (keeperId, duplicateIds) =>
      electronRendererContracts.invoke('references.merge', keeperId, duplicateIds),
    fetchByIdentifier: (kind, identifier) =>
      electronRendererContracts.invoke('references.fetchByIdentifier', kind, identifier),
    attachPdf: (referenceId, pdfManagedFileId) =>
      electronRendererContracts.invoke('references.attachPdf', referenceId, pdfManagedFileId),
    setNotes: (referenceId, notes) =>
      electronRendererContracts.invoke('references.setNotes', referenceId, notes),
    // B3: the reader's queue state on the record itself (unread / reading / read).
    setReadingStatus: (referenceId, status) =>
      electronRendererContracts.invoke('references.setReadingStatus', referenceId, status),
    markCited: (referenceId, sessionId) =>
      electronRendererContracts.invoke('references.markCited', referenceId, sessionId),
    clearCited: (referenceId) =>
      electronRendererContracts.invoke('references.clearCited', referenceId),
    appendJournalMetric: (input) =>
      electronRendererContracts.invoke('references.appendJournalMetric', input),
    listJournalClaims: (journalId) =>
      electronRendererContracts.invoke('references.listJournalClaims', journalId),
    // Reads the identifiers a PDF cites and imports the references they resolve to (3.4).
    importDoisFromPdf: (projectId, pdfPath, limit) =>
      electronRendererContracts.invoke('references.importDoisFromPdf', projectId, pdfPath, limit),
    // Imports a publisher's metric table into the journal library (R2): per-row outcomes, named skips.
    importJournalMetrics: (input) =>
      electronRendererContracts.invoke('references.importJournalMetrics', input),
    // Read side of the same library (R2-U3): journals + every claim in one call; the screening panel
    // filters in memory with the shared pure view.
    listJournalMetrics: () => electronRendererContracts.invoke('references.listJournalMetrics'),
    // DOI integrity (B1). The read is what the export gate consults: stored verdicts only, no network. The
    // explicit check is the separate, deliberate action — one click there is tens of Crossref round-trips.
    readIntegritySummary: (projectId) =>
      electronRendererContracts.invoke('references.readIntegritySummary', projectId),
    checkIntegrity: (projectId) =>
      electronRendererContracts.invoke('references.checkIntegrity', projectId),
    // B2: one direction per call, from ONE stored record. The renderer sends identity only — the DOI is
    // resolved in the main process from its own record, never named by the window.
    discoverCitations: (projectId, referenceId, direction) =>
      electronRendererContracts.invoke(
        'references.discoverCitations',
        projectId,
        referenceId,
        direction
      ),
    // P12: continues the walk from a node a previous walk surfaced. The renderer passes the handle it was
    // given — never a DOI — so a compromised window still cannot name a query target for this process.
    expandCitationNode: (projectId, openAlexId, direction) =>
      electronRendererContracts.invoke(
        'references.expandCitationNode',
        projectId,
        openAlexId,
        direction
      ),
    // The explicit merge (R2-U4): the merged journal's spelling survives as an alias, so the older name keeps
    // resolving to the surviving record instead of registering a second identity for one venue.
    mergeJournals: (input) => electronRendererContracts.invoke('references.mergeJournals', input),
    // The merge's other half: releasing a spelling it created. Writes exactly one alias row — the metrics and
    // references the merge moved stay where it put them, and the surface says so before the user confirms.
    removeJournalAlias: (input) =>
      electronRendererContracts.invoke('references.removeJournalAlias', input),
    detachPdf: (referenceId) =>
      electronRendererContracts.invoke('references.detachPdf', referenceId),
    // Citation-style layer (v1.65): imported CSL styles are application-wide, so they carry no
    // project id; the renderer merges them with the built-in styles and formats locally.
    listCitationStyles: () => electronRendererContracts.invoke('references.listCitationStyles'),
    importCitationStyle: (input) =>
      electronRendererContracts.invoke('references.importCitationStyle', input),
    removeCitationStyle: (styleId) =>
      electronRendererContracts.invoke('references.removeCitationStyle', styleId),
    // Literature screening (v1.77): one collection's triage against a versioned inclusion / exclusion
    // rule set. Reads keep the AI verdict and the human override apart (so the original decision stays
    // visible beside a person's); writes are append-only (a rule change is a new revision) and layered
    // (an override never rewrites the verdict it overrides).
    getScreening: (collectionId) =>
      electronRendererContracts.invoke('references.getScreening', collectionId),
    listScreeningRuleRevisions: (collectionId) =>
      electronRendererContracts.invoke('references.listScreeningRuleRevisions', collectionId),
    appendScreeningRuleRevision: (input) =>
      electronRendererContracts.invoke('references.appendScreeningRuleRevision', input),
    startScreeningRun: (input) =>
      electronRendererContracts.invoke('references.startScreeningRun', input),
    cancelScreeningRun: (collectionId) =>
      electronRendererContracts.invoke('references.cancelScreeningRun', collectionId),
    setScreeningOverride: (input) =>
      electronRendererContracts.invoke('references.setScreeningOverride', input),
    setScreeningOverrides: (input) =>
      electronRendererContracts.invoke('references.setScreeningOverrides', input),
    clearScreeningOverride: (collectionId, referenceId) =>
      electronRendererContracts.invoke(
        'references.clearScreeningOverride',
        collectionId,
        referenceId
      )
  },
  preview: {
    // Per-project preview panel state, persisted alongside projects in SQLite.
    load: (request) => electronRendererContracts.invoke('preview.load', request),
    loadRemoteStructure: (request) =>
      electronRendererContracts.invoke('preview.loadRemoteStructure', request),
    save: (request) => electronRendererContracts.invoke('preview.save', request),
    delete: (request) => electronRendererContracts.invoke('preview.delete', request)
  },
  previewResources: {
    acquire: (request) => electronRendererContracts.invoke('previewResources.acquire', request),
    readRange: (request) => electronRendererContracts.invoke('previewResources.readRange', request),
    release: (request) => electronRendererContracts.invoke('previewResources.release', request)
  },
  officePreview: {
    open: (request) => electronRendererContracts.invoke('officePreview.open', request),
    attachFrame: (sessionId) =>
      electronRendererContracts.invoke('officePreview.attachFrame', sessionId),
    // Runtime phases are one-way notifications relayed from the sandboxed child frame.
    reportState: (sessionId, state) =>
      electronRendererContracts.send('officePreview.reportState', sessionId, state),
    close: (sessionId) => electronRendererContracts.invoke('officePreview.close', sessionId),
    onState: (listener) => electronRendererContracts.subscribe('officePreview.onState', listener)
  },
  artifacts: {
    // Keep generated file movement in the main process where filesystem trust checks live.
    finalizeRunArtifacts: (request) =>
      electronRendererContracts.invoke('artifacts.finalizeRunArtifacts', request),
    // Lists every on-disk artifact for a project so orphaned files (owning session deleted) still show.
    listProjectFiles: (request) =>
      electronRendererContracts.invoke('artifacts.listProjectFiles', request),
    // Re-finalizes crash-orphaned pending artifacts so the renderer can replace stale pending paths.
    reconcilePendingArtifacts: (request) =>
      electronRendererContracts.invoke('artifacts.reconcilePendingArtifacts', request),
    openFile: (request) => electronRendererContracts.invoke('artifacts.openFile', request),
    // Resolves the same managed file and shows it in the file manager: the preview handle a reader holds
    // is a Version locator, not a filesystem path, so this must not be handed to the raw local-fs reveal.
    revealFile: (request) => electronRendererContracts.invoke('artifacts.revealFile', request),
    // Keep preview reads on the same managed-file trust path as opening files.
    readPreview: (request) => electronRendererContracts.invoke('artifacts.readPreview', request),
    // One round-trip for many paths: the transcript's cards ask "is this still on disk?" together instead of
    // one file at a time.
    probeAvailability: (request) =>
      electronRendererContracts.invoke('artifacts.probeAvailability', request),
    getLineage: (request) => electronRendererContracts.invoke('artifacts.getLineage', request),
    writeUserEditedVersion: (request) =>
      electronRendererContracts.invoke('artifacts.writeUserEditedVersion', request),
    // P13: passes the version to restore, never its content — the bytes are read in the process that
    // holds them, so a compromised window cannot publish arbitrary text as an artifact version.
    restoreVersion: (request) =>
      electronRendererContracts.invoke('artifacts.restoreVersion', request),
    // The composer's Generate image entry: the prompt goes to the configured provider in main, and
    // the result is stored as an Artifact Version the window can list and preview.
    generateImage: (request) =>
      electronRendererContracts.invoke('artifacts.generateImage', request),
    getVersionProvenance: (request) =>
      electronRendererContracts.invoke('artifacts.getVersionProvenance', request),
    // The renderer sends a session and a digest, never a URL: what may be re-issued is decided in the
    // main process, against the readings it actually recorded.
    verifyReading: (request) =>
      electronRendererContracts.invoke('artifacts.verifyReading', request),
    getVersionExecution: (request) =>
      electronRendererContracts.invoke('artifacts.getVersionExecution', request),
    getVersionMessages: (request) =>
      electronRendererContracts.invoke('artifacts.getVersionMessages', request),
    getVersionReview: (request) =>
      electronRendererContracts.invoke('artifacts.getVersionReview', request),
    getCodeReconstruction: (request) =>
      electronRendererContracts.invoke('artifacts.getCodeReconstruction', request),
    generateCodeReconstruction: (request) =>
      electronRendererContracts.invoke('artifacts.generateCodeReconstruction', request),
    resolveVersionDescriptors: (request) =>
      electronRendererContracts.invoke('artifacts.resolveVersionDescriptors', request),
    replayVersion: (request) =>
      electronRendererContracts.invoke('artifacts.replayVersion', request),
    // The same check the agent's tool calls: one assembly for both, so the window and the agent cannot
    // disagree about what grade an artifact earned.
    checkReproduction: (request) =>
      electronRendererContracts.invoke('artifacts.checkReproduction', request)
  },
  uploads: {
    // Upload IPC remains behind the preload bridge so renderer code never receives raw fs access.
    stageLocalFile: (file, request) =>
      electronRendererContracts.invoke('uploads.stageLocalFile', file, request),
    claimLocalFile: (request) =>
      electronRendererContracts.invoke('uploads.claimLocalFile', request),
    // Save-as-artifact from the local-file preview; the renderer supplies the path directly.
    stageLocalPath: (request) =>
      electronRendererContracts.invoke('uploads.stageLocalPath', request),
    beginTransfer: (request) => electronRendererContracts.invoke('uploads.beginTransfer', request),
    appendTransfer: (request) =>
      electronRendererContracts.invoke('uploads.appendTransfer', request),
    getTransferStatus: (request) =>
      electronRendererContracts.invoke('uploads.getTransferStatus', request),
    finishTransfer: (request) =>
      electronRendererContracts.invoke('uploads.finishTransfer', request),
    abortTransfer: (request) => electronRendererContracts.invoke('uploads.abortTransfer', request),
    onTransferProgress: (listener) =>
      electronRendererContracts.subscribe('uploads.onTransferProgress', listener),
    deleteUpload: (request) => electronRendererContracts.invoke('uploads.deleteUpload', request),
    finalizeSession: (request) =>
      electronRendererContracts.invoke('uploads.finalizeSession', request),
    readPreview: (request) => electronRendererContracts.invoke('uploads.readPreview', request)
  },
  localFs: {
    // Local-fs IPC stays behind the preload bridge so renderer code never receives raw fs access.
    listDir: (path) => electronRendererContracts.invoke('localFs.listDir', path),
    readPreview: (request) => electronRendererContracts.invoke('localFs.readPreview', request),
    getRoots: () => electronRendererContracts.invoke('localFs.getRoots'),
    reveal: (path) => electronRendererContracts.invoke('localFs.reveal', path),
    openPath: (path) => electronRendererContracts.invoke('localFs.openPath', path)
  },
  notebook: {
    // Notebook commands stay behind typed IPC so renderer code never talks to local RPC directly.
    state: (request) => electronRendererContracts.invoke('notebook.state', request),
    readInputPreview: (request) =>
      electronRendererContracts.invoke('notebook.readInputPreview', request),
    getReference: (request) => electronRendererContracts.invoke('notebook.getReference', request),
    beginCodeCell: (request) =>
      electronRendererContracts.invoke('notebook.beginCodeCell', request) as Promise<{
        sessionId: string
        cellId: string
        writeId: string
        status: string
      }>,
    appendCodeCell: (request) =>
      electronRendererContracts.invoke('notebook.appendCodeCell', request) as Promise<{
        sessionId: string
        cellId: string
        writeId: string
        receivedBytes: number
      }>,
    finishCodeCell: (request) =>
      electronRendererContracts.invoke('notebook.finishCodeCell', request) as Promise<{
        sessionId: string
        cellId: string
        code: string
        status: string
      }>,
    runCell: (request) => electronRendererContracts.invoke('notebook.runCell', request),
    execute: (request) => electronRendererContracts.invoke('notebook.execute', request),
    inspectVariables: (request) =>
      electronRendererContracts.invoke('notebook.inspectVariables', request),
    exportIpynb: (request) => electronRendererContracts.invoke('notebook.exportIpynb', request),
    exportIpynbAll: (request) =>
      electronRendererContracts.invoke('notebook.exportIpynbAll', request),
    restart: (request) => electronRendererContracts.invoke('notebook.restart', request),
    // IC14: the session's runtime bindings. The window asks the SAME three questions the agent's
    // list_notebook_runtimes / notebook_bind_runtime / notebook_switch_runtime do, so a disabled or
    // unknown runtime is refused by the main process and a switch tears the kernel down first.
    listRuntimes: (request: NotebookSessionRequest) =>
      electronRendererContracts.invoke('notebook.listRuntimes', request),
    bindRuntime: (request: NotebookRuntimeBindingRequest) =>
      electronRendererContracts.invoke('notebook.bindRuntime', request),
    switchRuntime: (request: NotebookRuntimeBindingRequest) =>
      electronRendererContracts.invoke('notebook.switchRuntime', request),
    shutdown: (request) =>
      electronRendererContracts.invoke('notebook.shutdown', request) as Promise<{
        sessionId: string
        status: 'shutdown'
      }>,
    onAvailable: (listener) =>
      electronRendererContracts.subscribe('notebook.onAvailable', listener),
    onChanged: (listener) => electronRendererContracts.subscribe('notebook.onChanged', listener)
  },
  notebookEnv: {
    getStatus: () => electronRendererContracts.invoke('notebookEnv.getStatus'),
    provision: (lang, operationId) =>
      electronRendererContracts.invoke('notebookEnv.provision', lang, operationId),
    repair: (lang, operationId) =>
      electronRendererContracts.invoke('notebookEnv.repair', lang, operationId),
    cancel: (lang?: NotebookLanguage) =>
      electronRendererContracts.invoke('notebookEnv.cancel', lang),
    onProgress: (listener) =>
      electronRendererContracts.subscribe('notebookEnv.onProgress', listener)
  },
  runtime: {
    survey: () => electronRendererContracts.invoke('runtime.survey'),
    setSelection: (language, selection) =>
      electronRendererContracts.invoke('runtime.setSelection', language, selection),
    pickInterpreter: () => electronRendererContracts.invoke('runtime.pickInterpreter'),
    listEnvironments: () =>
      electronRendererContracts.invoke('runtime.listEnvironments') as Promise<{
        python: DiscoveredInterpreter[]
        r: DiscoveredInterpreter[]
      }>,
    listPackages: (language, envId) =>
      electronRendererContracts.invoke('runtime.listPackages', language, envId),
    listPackageCounts: (language) =>
      electronRendererContracts.invoke('runtime.listPackageCounts', language) as Promise<
        Record<string, number | null>
      >,
    getEnablement: (language) =>
      electronRendererContracts.invoke('runtime.getEnablement', language),
    describeUsage: (language, envId) =>
      electronRendererContracts.invoke('runtime.describeUsage', language, envId),
    setEnvironmentEnabled: (language, envId, enabled, force) =>
      electronRendererContracts.invoke(
        'runtime.setEnvironmentEnabled',
        language,
        envId,
        enabled,
        force
      ),
    setInstallAuthorized: (language, envId, authorized) =>
      electronRendererContracts.invoke('runtime.setInstallAuthorized', language, envId, authorized),
    registerInterpreter: (language, path) =>
      electronRendererContracts.invoke('runtime.registerInterpreter', language, path),
    unregisterInterpreter: (language, path) =>
      electronRendererContracts.invoke('runtime.unregisterInterpreter', language, path),
    // A7: materialize a named environment from an external @EXPLICIT lock. The result is a
    // discriminated union — 'incomplete' carries the named per-entry reasons and created nothing.
    importLock: (request: ImportLockRequest) =>
      electronRendererContracts.invoke('runtime.importLock', request) as Promise<ImportLockResult>,
    // P8: the rebuildable @EXPLICIT lock for one installed environment. Read-only; the window saves the
    // returned text with its own file dialog.
    exportLock: (request: { name: string; languages: Array<'python' | 'r'> }) =>
      electronRendererContracts.invoke('runtime.exportLock', request),
    // P8: the pre-flight an import dialog runs on a pasted lock, before anything is created.
    assessLock: (request: { lockText: string }) =>
      electronRendererContracts.invoke('runtime.assessLock', request),
    // Audit P0-8: the named environments (the set notebooks select from) and removal of one — the
    // surface that makes an imported environment manageable instead of a dead end.
    manageNamedEnvironments: (request: NamedEnvironmentRequest) =>
      electronRendererContracts.invoke(
        'runtime.manageNamedEnvironments',
        request
      ) as Promise<NamedEnvironmentResult>,
    // IC13: install/remove packages in one discovered environment from the Settings "Packages" dialog.
    // The main process resolves `envId` against live discovery and then runs the SAME admission the
    // agent's manage_packages goes through, so a refusal here is the gate's own named reason.
    managePackages: (request: RuntimePackageMutation) =>
      electronRendererContracts.invoke(
        'runtime.managePackages',
        request
      ) as Promise<RuntimePackageMutationResult>
  },
  storage: {
    getInfo: () => electronRendererContracts.invoke('storage.getInfo'),
    revealAppStorage: () => electronRendererContracts.invoke('storage.revealAppStorage'),
    detectActive: () => electronRendererContracts.invoke('storage.detectActive'),
    pickDirectory: () => electronRendererContracts.invoke('storage.pickDirectory'),
    validateDataRoot: (parent) =>
      electronRendererContracts.invoke('storage.validateDataRoot', parent),
    inspectDataRoot: (parent) =>
      electronRendererContracts.invoke('storage.inspectDataRoot', parent),
    migrate: (parent) => electronRendererContracts.invoke('storage.migrate', parent),
    setDataRootAndRelaunch: (parent, markOnboarding) =>
      electronRendererContracts.invoke('storage.setDataRootAndRelaunch', parent, markOnboarding),
    cancelMigrate: () => electronRendererContracts.invoke('storage.cancelMigrate'),
    commitAndRelaunch: (parent) =>
      electronRendererContracts.invoke('storage.commitAndRelaunch', parent),
    discardMigratedCopy: (parent) =>
      electronRendererContracts.invoke('storage.discardMigratedCopy', parent),
    dismissLegacyMovePrompt: () =>
      electronRendererContracts.invoke('storage.dismissLegacyMovePrompt'),
    sweepDuplicateContent: () => electronRendererContracts.invoke('storage.sweepDuplicateContent'),
    onProgress: (listener) => electronRendererContracts.subscribe('storage.onProgress', listener)
  },
  reviewer: {
    run: (request: ReviewRunRequest) => electronRendererContracts.invoke('reviewer.run', request),
    // Pins a verified search-hit line to a review, or loads what is pinned to it.
    evidence: (request: ReviewEvidenceRequest) =>
      electronRendererContracts.invoke('reviewer.evidence', request),
    // Loads the session's aggregated verification checklist.
    getChecklist: (request: ReviewSessionRequest) =>
      electronRendererContracts.invoke('reviewer.getChecklist', request),
    // Loads the session's folded-context chunks (fold timeline).
    getChunks: (request: ReviewSessionRequest): Promise<ContextSummaryChunkView[]> =>
      electronRendererContracts.invoke('reviewer.getChunks', request),
    getForSession: (request: ReviewSessionRequest) =>
      electronRendererContracts.invoke('reviewer.getForSession', request),
    onUpdated: (listener) => electronRendererContracts.subscribe('reviewer.onUpdated', listener),
    onSuppressNextAutoReview: (listener: AcpListener<ReviewSuppressionEvent>) =>
      electronRendererContracts.subscribe('reviewer.onSuppressNextAutoReview', listener),
    // Fix loop lock: fired when the loop starts (lock composer) / ends or is aborted (unlock).
    onFixLoopStart: (listener: AcpListener<ReviewSessionRequest>) =>
      electronRendererContracts.subscribe('reviewer.onFixLoopStart', listener),
    onFixLoopEnd: (listener: AcpListener<ReviewSessionRequest>) =>
      electronRendererContracts.subscribe('reviewer.onFixLoopEnd', listener),
    // Sends an abort request to the main process to stop the running fix loop for a session.
    abortFixLoop: (request: ReviewSessionRequest) =>
      electronRendererContracts.invoke('reviewer.abortFixLoop', request),
    // Marks a checklist claim addressed (or reopens it).
    mutateChecklist: (request: VerificationChecklistMutationRequest) =>
      electronRendererContracts.invoke('reviewer.mutateChecklist', request)
  },
  goals: {
    listAll: () => electronRendererContracts.invoke('goals.listAll')
  },
  routine: {
    listAll: () => electronRendererContracts.invoke('routine.listAll'),
    upsert: (request: { sessionId: string; configure: RoutineConfigureRequest }) =>
      electronRendererContracts.invoke('routine.upsert', request),
    remove: (request: { sessionId: string; routineId: string }) =>
      electronRendererContracts.invoke('routine.remove', request),
    setEnabled: (request: { sessionId: string; routineId: string; enabled: boolean }) =>
      electronRendererContracts.invoke('routine.setEnabled', request)
  },
  endpoint: {
    listAll: () => electronRendererContracts.invoke('endpoint.listAll'),
    register: (request: { sessionId: string; request: EndpointRegisterRequest }) =>
      electronRendererContracts.invoke('endpoint.register', request),
    approve: (name: string) => electronRendererContracts.invoke('endpoint.approve', name),
    start: (name: string) => electronRendererContracts.invoke('endpoint.start', name),
    stop: (name: string) => electronRendererContracts.invoke('endpoint.stop', name),
    remove: (name: string) => electronRendererContracts.invoke('endpoint.remove', name)
  },
  annotation: {
    set: (request: { projectId: string; request: AnnotationSetRequest }) =>
      electronRendererContracts.invoke('annotation.set', request),
    list: (request: { projectId: string; target?: string }) =>
      electronRendererContracts.invoke('annotation.list', request),
    remove: (request: { projectId: string; annotationId: string }) =>
      electronRendererContracts.invoke('annotation.remove', request)
  },
  // Session bookmarks (v1.65): the reader's own trail. Renderer-only by design — nothing here has
  // an agent-facing counterpart, so a bookmark can never reach a model context.
  bookmark: {
    set: (input: SessionBookmarkInput) => electronRendererContracts.invoke('bookmark.set', input),
    list: (sessionId: string) => electronRendererContracts.invoke('bookmark.list', sessionId),
    remove: (sessionId: string, bookmarkId: string) =>
      electronRendererContracts.invoke('bookmark.remove', sessionId, bookmarkId),
    updateNote: (sessionId: string, bookmarkId: string, note: string) =>
      electronRendererContracts.invoke('bookmark.updateNote', sessionId, bookmarkId, note)
  },
  // Saved search filter sets (v1.67): the researcher's own working state, renderer-only by design.
  searchPins: {
    list: () => electronRendererContracts.invoke('searchPins.list'),
    save: (input: { id?: string; name: string; filters: GlobalSearchPinFilters }) =>
      electronRendererContracts.invoke('searchPins.save', input),
    remove: (id: string) => electronRendererContracts.invoke('searchPins.remove', id)
  },
  clipboard: {
    // Copies through the main process: the window denies Chromium clipboard permissions by construction.
    writeText: (request: { text: string }) =>
      electronRendererContracts.invoke('clipboard.writeText', request)
  },
  pdf: {
    open: (request: { projectId: string; path: string; sessionId?: string }) =>
      electronRendererContracts.invoke('pdf.open', request),
    pages: (request: { projectId: string; docId: string; start: number; end?: number }) =>
      electronRendererContracts.invoke('pdf.pages', request),
    outline: (request: { projectId: string; docId: string }) =>
      electronRendererContracts.invoke('pdf.outline', request),
    // Reads text out of an image with the local tesseract; the request names the file the way the file list does.
    ocr: (request: OcrRecogniseRequest) => electronRendererContracts.invoke('pdf.ocr', request),
    scan: (request: { projectId: string; docId: string; query: string }) =>
      electronRendererContracts.invoke('pdf.scan', request),
    tables: (request: { projectId: string; docId: string; page?: number }) =>
      electronRendererContracts.invoke('pdf.tables', request),
    figures: (request: { projectId: string; docId: string; page?: number }) =>
      electronRendererContracts.invoke('pdf.figures', request),
    // The window's translation entry: it names the reader's own file, and the main process resolves the
    // registration (so pressing translate twice addresses the same document and its stored paragraphs).
    translation: (request: PdfTranslationWindowRequest) =>
      electronRendererContracts.invoke('pdf.translation', request)
  },
  // PDF annotations (文档标注层 A3/A4): the reader's own markup on one file version, and the two export
  // channels that take it out of the app. Renderer-only by design, like the session bookmarks above —
  // nothing here has an agent-facing counterpart.
  pdfAnnotations: {
    create: (request: PdfAnnotationCreateRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.create', request),
    exportAnnotated: (request: PdfAnnotationExportRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.exportAnnotated', request),
    exportNotes: (request: PdfAnnotationExportRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.exportNotes', request),
    import: (request: PdfAnnotationAnchorRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.import', request),
    list: (request: PdfAnnotationAnchorRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.list', request),
    reattach: (request: PdfAnnotationReattachRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.reattach', request),
    remove: (request: PdfAnnotationRemoveRequest) =>
      electronRendererContracts.invoke('pdfAnnotations.remove', request)
  },
  figure: {
    review: (request: { projectId: string; request: FigureReviewRequest }) =>
      electronRendererContracts.invoke('figure.review', request)
  },
  query: {
    run: (request: { projectId: string; sql: string }) =>
      electronRendererContracts.invoke('query.run', request)
  },
  window: {
    close: () => electronRendererContracts.invoke('window.close'),
    // The shared helper announces READY on subscribe (so main forwards the chord here) and UNREADY on
    // teardown (so main re-arms its direct close). Reload remounts the hook, re-running the handshake.
    onCloseActivePane: (listener) =>
      subscribeCloseActivePane(
        {
          on: (channel, paneListener) => onIpcMessage(channel, paneListener),
          send: (channel) => ipcRenderer.send(channel)
        },
        listener
      ),
    findInPage: (request) => electronRendererContracts.send('window.findInPage', request),
    clearFind: () => electronRendererContracts.send('window.clearFind'),
    // The Workspace announces it is mounted and searchable so main knows whether to intercept
    // Cmd/Ctrl+F. Returns a teardown that announces UNREADY on unmount.
    announceWindowFindReady: () =>
      announceWindowFindReady({ send: (channel) => ipcRenderer.send(channel) }),
    onFindInPageResult: (listener) =>
      electronRendererContracts.subscribe('window.onFindInPageResult', listener),
    // Overlay-only surface: main signals the bar was shown (focus + restore remembered query), and the
    // overlay asks main to hide it. The localhost Web UI never loads this overlay, so both stay optional.
    onShowWindowFind: (listener) =>
      electronRendererContracts.subscribe('window.onShowWindowFind', listener),
    onWindowFindAppearance: (listener) =>
      electronRendererContracts.subscribe('window.onWindowFindAppearance', listener),
    announceWindowFindAppearance: (appearance) =>
      electronRendererContracts.send('window.announceWindowFindAppearance', appearance),
    closeFind: () => electronRendererContracts.send('window.closeFind'),
    onCloseConfirmRequest: (listener) =>
      electronRendererContracts.subscribe('window.onCloseConfirmRequest', listener),
    sendCloseConfirmResponse: (payload) =>
      electronRendererContracts.send('window.sendCloseConfirmResponse', payload)
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.api = api
}
