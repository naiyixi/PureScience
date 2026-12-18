// Pins the preload bridge channel strings and argument forwarding for the recently-added sessions
// and agent-framework/opencode settings methods.
//
// window.api methods are thin wrappers over ipcRenderer.invoke(<channel>, ...args). The main-process
// handlers and the renderer store are tested elsewhere, but nothing else pins the exact channel
// STRINGS the preload uses — so a typo in a channel name (mismatched against the handler) would still
// pass every other suite. These tests mock electron, load the preload module, capture the object it
// exposes via contextBridge, and assert each method invokes ipcRenderer.invoke with the precise
// channel and forwards its arguments verbatim.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { RENDERER_CONTRACT_GROUPS } from '../shared/renderer-contract-catalog'

const { invokeMock, sendMock, exposeMock, getPathForFileMock, onMock, removeListenerMock } =
  vi.hoisted(() => ({
    invokeMock: vi.fn(),
    sendMock: vi.fn(),
    exposeMock: vi.fn(),
    getPathForFileMock: vi.fn(),
    onMock: vi.fn(),
    removeListenerMock: vi.fn()
  }))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: exposeMock },
  webUtils: { getPathForFile: getPathForFileMock },
  ipcRenderer: {
    invoke: invokeMock,
    on: onMock,
    off: vi.fn(),
    send: sendMock,
    removeListener: removeListenerMock
  }
}))

// The subset of the bridge these tests exercise. Args are unknown — forwarding, not shape, is asserted.
type PreloadApi = {
  saveSessionArtifacts: (request: unknown) => unknown
  getRuntimeVersions: () => { electron: string; chrome: string; node: string }
  diagnostics: {
    reportRendererFailure: (report: unknown) => void
  }
  lifecycle: {
    getClientId: () => unknown
  }
  roCrate: {
    exportProject: (request: unknown) => unknown
    inspectExternal: (request: unknown) => unknown
  }
  sessions: {
    loadAll: () => unknown
    saveSession: (session: unknown, options?: unknown) => unknown
    deleteSession: (request: unknown) => unknown
    saveManifest: (request: unknown) => unknown
    exportConversation: (request: unknown) => unknown
    onFlushRequest: (listener: (request: { requestId: string }) => void) => unknown
    sendFlushResponse: (response: { requestId: string }) => void
  }
  remoteAccess: {
    onChanged: (listener: () => void) => () => void
  }
  storage: {
    validateDataRoot: (parent: string) => unknown
    setDataRootAndRelaunch: (parent: string, markOnboarding?: boolean) => unknown
  }
  settings: {
    detectOpencode: () => unknown
    detectCodebuddy: () => unknown
    detectDeepSeekHarness: () => unknown
    detectHermes: () => unknown
    detectCodex: () => unknown
    installOpencode: (request: unknown) => unknown
    installCodebuddy: (request: unknown) => unknown
    installCodex: (request: unknown) => unknown
    installHermes: (request: unknown) => unknown
    setAgentFramework: (request: unknown) => unknown
    setVisionModel: (request: unknown) => unknown
    setNotificationsEnabled: (request: unknown) => unknown
    setBuiltinAgent: (request: unknown) => unknown
    setConversationSkillImportEnabled: (request: unknown) => unknown
    setClosePreference: (request: unknown) => unknown
    setDefaultPermissionProfile: (request: unknown) => unknown
    setAppIconVariant: (request: unknown) => unknown
    listAppIcons: () => unknown
    uninstallClaude: () => unknown
    uninstallOpencode: () => unknown
    uninstallCodex: () => unknown
    cancelCodexLogin: () => unknown
    loginIsolatedCodex: () => unknown
    logoutIsolatedCodex: () => unknown
    cancelClaudeLogin: () => unknown
    loginSharedClaude: () => unknown
    logoutSharedClaude: () => unknown
    loginIsolatedClaude: (token: string) => unknown
    loginIsolatedClaudeBrowser: () => unknown
    cancelIsolatedClaudeLogin: () => unknown
    logoutIsolatedClaude: () => unknown
    previewGitHubSkill: (request: unknown) => unknown
    previewAgentHomeSkill: (request: unknown) => unknown
    exportSkill: (request: unknown) => unknown
    selectCustomServerTemplate: (request?: unknown) => unknown
  }
  acp: {
    connect: (request?: unknown) => unknown
    resumeSession: (request: unknown) => unknown
    resetSessionContext: (request: unknown) => unknown
    compactSession: (request: unknown) => unknown
  }
  notebookEnv: {
    cancel: (language?: unknown) => unknown
    provision: (language: unknown, operationId?: unknown) => unknown
    repair: (language: unknown, operationId?: unknown) => unknown
  }
  notifications: {
    peekPendingOpenSession: () => unknown
    takePendingOpenSession: (expectedToken: number) => unknown
    syncViewState: (state: unknown) => void
    onViewProbe: (listener: (challengeId: number) => void) => () => void
  }
  specialist: {
    list: () => unknown
    previewDelete: (request: unknown) => unknown
    delete: (request: unknown) => unknown
    exportContributionTemplate: () => unknown
    previewExport: (request: unknown) => unknown
    exportSpecialist: (request: unknown) => unknown
    selectPackage: () => unknown
    installPackage: (request: unknown) => unknown
    cancelPackage: (request: unknown) => unknown
    savePackageReport: (request: unknown) => unknown
    onPendingSwitch: (listener: (payload: unknown) => void) => () => void
  }
  caseBundles: {
    exportBundle: (request: unknown) => unknown
    importBundle: (request: unknown) => unknown
  }
  cli: {
    getStatus: () => unknown
    install: () => unknown
    uninstall: () => unknown
  }
  officePreview: {
    attachFrame: (sessionId: string) => Promise<unknown>
    reportState: (sessionId: string, state: unknown) => void
  }
  uploads: {
    stageLocalFile: (file: File, request: unknown) => Promise<unknown>
    claimLocalFile: (request: unknown) => Promise<void>
  }
  window: {
    findInPage?: (request: unknown) => void
    clearFind?: () => void
    closeFind?: () => void
    onShowWindowFind?: (
      listener: (appearance: { theme: 'light' | 'dark'; followsSystem: boolean }) => void
    ) => unknown
    onWindowFindAppearance?: (
      listener: (appearance: { theme: 'light' | 'dark'; followsSystem: boolean }) => void
    ) => unknown
    announceWindowFindAppearance?: (appearance: {
      theme: 'light' | 'dark'
      followsSystem: boolean
    }) => void
    announceWindowFindReady?: () => unknown
    onCloseActivePane: (listener: () => void) => () => void
  }
}

let api: PreloadApi

const collectFunctionPaths = (value: unknown, prefix = ''): string[] => {
  if (typeof value === 'function') return [prefix]
  if (!value || typeof value !== 'object') return []

  return Object.entries(value)
    .flatMap(([key, child]) => collectFunctionPaths(child, prefix ? `${prefix}.${key}` : key))
    .sort()
}

beforeAll(async () => {
  // Take the contextBridge branch of the preload's expose logic (production path with context isolation).
  Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
  invokeMock.mockResolvedValue(undefined)

  await import('./index')

  const exposed = exposeMock.mock.calls.find((call) => call[0] === 'api')?.[1] as
    PreloadApi | undefined
  if (!exposed) throw new Error('preload did not expose an "api" bridge')
  api = exposed
})

afterEach(() => {
  invokeMock.mockClear()
  sendMock.mockClear()
  getPathForFileMock.mockReset()
  onMock.mockClear()
  removeListenerMock.mockClear()
})

const runtimeContractCapabilities = new Set([
  'acp',
  'permissions',
  'settings',
  'specialist',
  'handoff',
  'compute',
  'notebook',
  'notebook-environment',
  'runtime'
])

const runtimeContracts = RENDERER_CONTRACT_GROUPS.filter(({ capability }) =>
  runtimeContractCapabilities.has(capability)
).flatMap(({ contracts }) => contracts)

const coreContractGroups = RENDERER_CONTRACT_GROUPS.filter(
  ({ capability }) => !runtimeContractCapabilities.has(capability)
)
const coreContracts = coreContractGroups.flatMap(({ contracts }) => contracts)

const getApiCallable = (publicPath: string): ((...args: unknown[]) => unknown) => {
  const callable = publicPath
    .split('.')
    .reduce<unknown>((value, member) => (value as Record<string, unknown>)[member], api)
  if (typeof callable !== 'function') {
    throw new Error(`window.api path is not callable: ${publicPath}`)
  }
  return callable as (...args: unknown[]) => unknown
}

describe('preload bridge — public surface inventory', () => {
  it('pins every callable path exposed through window.api', () => {
    expect(collectFunctionPaths(api)).toEqual([
      'acp.cancel',
      'acp.compactSession',
      'acp.connect',
      'acp.continueInterruptedTurn',
      'acp.createSession',
      'acp.deleteSession',
      'acp.disconnect',
      'acp.getPlanProjection',
      'acp.getState',
      'acp.onElicitationRequest',
      'acp.onEvent',
      'acp.onPermissionRequest',
      'acp.onState',
      'acp.resetSessionContext',
      'acp.respondElicitation',
      'acp.respondPlan',
      'acp.respondToPermission',
      'acp.resumeSession',
      'acp.revokePermissionGrant',
      'acp.sendPrompt',
      'acp.setPermissionProfile',
      'annotation.list',
      'annotation.remove',
      'annotation.set',
      'artifacts.checkReproduction',
      'artifacts.finalizeRunArtifacts',
      'artifacts.generateCodeReconstruction',
      'artifacts.generateImage',
      'artifacts.getCodeReconstruction',
      'artifacts.getLineage',
      'artifacts.getVersionExecution',
      'artifacts.getVersionMessages',
      'artifacts.getVersionProvenance',
      'artifacts.getVersionReview',
      'artifacts.listProjectFiles',
      'artifacts.openFile',
      'artifacts.probeAvailability',
      'artifacts.readPreview',
      'artifacts.reconcilePendingArtifacts',
      'artifacts.replayVersion',
      'artifacts.resolveVersionDescriptors',
      'artifacts.restoreVersion',
      'artifacts.revealFile',
      'artifacts.verifyReading',
      'artifacts.writeUserEditedVersion',
      'bookmark.list',
      'bookmark.remove',
      'bookmark.set',
      'bookmark.updateNote',
      'caseBundles.exportBundle',
      'caseBundles.fetchMarketplace',
      'caseBundles.importBundle',
      'caseBundles.installFromMarketplace',
      'caseBundles.publish',
      'cli.getStatus',
      'cli.install',
      'cli.uninstall',
      'clipboard.writeText',
      'compute.bookmarksGet',
      'compute.bookmarksSet',
      'compute.concurrencySet',
      'compute.create',
      'compute.delete',
      'compute.deliveriesList',
      'compute.detailsGet',
      'compute.detailsSave',
      'compute.download',
      'compute.enabledHostsGet',
      'compute.enabledHostsSet',
      'compute.executionModeSet',
      'compute.get',
      'compute.jobsCancel',
      'compute.jobsList',
      'compute.jobsMarkConsumed',
      'compute.jobsPendingNotification',
      'compute.list',
      'compute.listDir',
      'compute.onApprovalRequest',
      'compute.onJobUpdated',
      'compute.probe',
      'compute.respondApproval',
      'compute.revealInFolder',
      'compute.scratchSet',
      'compute.sshConfigAliases',
      'diagnostics.exportSupportBundle',
      'diagnostics.listVisionEvidence',
      'diagnostics.reportRendererFailure',
      'egress.onApprovalRequest',
      'egress.respondApproval',
      'endpoint.approve',
      'endpoint.listAll',
      'endpoint.register',
      'endpoint.remove',
      'endpoint.start',
      'endpoint.stop',
      'engines.inverseFoldingStatus',
      'engines.runInverseFolding',
      'figure.review',
      'folderGrants.grant',
      'folderGrants.list',
      'folderGrants.revoke',
      'getRuntimeVersions',
      'goals.listAll',
      'handoff.onChanged',
      'knowledge.listSources',
      'knowledge.registerSource',
      'knowledge.removeSource',
      'knowledge.removeSources',
      'knowledge.search',
      'knowledge.sweepCopies',
      'lifecycle.getClientId',
      'localFs.getRoots',
      'localFs.listDir',
      'localFs.openPath',
      'localFs.readPreview',
      'localFs.reveal',
      'logs.getPath',
      'logs.openFile',
      'logs.revealInFolder',
      'md.run',
      'md.status',
      'network.checkConnectivity',
      'network.getInfo',
      'notebook.appendCodeCell',
      'notebook.beginCodeCell',
      'notebook.bindRuntime',
      'notebook.execute',
      'notebook.exportIpynb',
      'notebook.exportIpynbAll',
      'notebook.finishCodeCell',
      'notebook.getReference',
      'notebook.inspectVariables',
      'notebook.listRuntimes',
      'notebook.onAvailable',
      'notebook.onChanged',
      'notebook.readInputPreview',
      'notebook.restart',
      'notebook.runCell',
      'notebook.shutdown',
      'notebook.state',
      'notebook.switchRuntime',
      'notebookEnv.cancel',
      'notebookEnv.getStatus',
      'notebookEnv.onProgress',
      'notebookEnv.provision',
      'notebookEnv.repair',
      'notifications.clearAll',
      'notifications.deleteItems',
      'notifications.getSnapshot',
      'notifications.markAllRead',
      'notifications.markRead',
      'notifications.markSessionCompletionsRead',
      'notifications.onChanged',
      'notifications.onOpenSession',
      'notifications.onViewProbe',
      'notifications.peekPendingOpenSession',
      'notifications.syncViewState',
      'notifications.takePendingOpenSession',
      'officePreview.attachFrame',
      'officePreview.close',
      'officePreview.onState',
      'officePreview.open',
      'officePreview.reportState',
      'pdf.figures',
      'pdf.ocr',
      'pdf.open',
      'pdf.outline',
      'pdf.pages',
      'pdf.scan',
      'pdf.tables',
      'pdf.translation',
      'pdfAnnotations.create',
      'pdfAnnotations.exportAnnotated',
      'pdfAnnotations.exportNotes',
      'pdfAnnotations.import',
      'pdfAnnotations.list',
      'pdfAnnotations.reattach',
      'pdfAnnotations.remove',
      'permissions.extendUndo',
      'permissions.list',
      'permissions.onChanged',
      'permissions.restore',
      'permissions.restoreDefaults',
      'permissions.revoke',
      'preview.delete',
      'preview.load',
      'preview.loadRemoteStructure',
      'preview.save',
      'previewResources.acquire',
      'previewResources.readRange',
      'previewResources.release',
      'projectFiles.getOverview',
      'projectFiles.getOverviews',
      'projectFiles.listArtifactGroups',
      'projectFiles.listFiles',
      'projectFiles.listKinds',
      'projectFiles.onChanged',
      'projectFiles.repairIndex',
      'projectFiles.searchArtifacts',
      'projects.create',
      'projects.delete',
      'projects.get',
      'projects.list',
      'projects.onCreated',
      'projects.onDeleted',
      'projects.onUpdated',
      'projects.update',
      'projects.updateArchive',
      'query.run',
      'references.add',
      'references.addToCollection',
      // IC29: a reader's own correction (an appended claim) and the claims read back for one journal.
      'references.appendJournalMetric',
      'references.appendScreeningRuleRevision',
      'references.attachPdf',
      'references.cancelScreeningRun',
      'references.checkIntegrity',
      'references.clearCited',
      'references.clearScreeningOverride',
      'references.createCollection',
      'references.deleteCollection',
      'references.detachPdf',
      'references.discoverCitations',
      'references.expandCitationNode',
      'references.fetchByIdentifier',
      'references.getScreening',
      'references.importCitationStyle',
      'references.importDoisFromPdf',
      'references.importJournalMetrics',
      'references.list',
      'references.listCitationStyles',
      'references.listCollections',
      'references.listJournalClaims',
      'references.listJournalMetrics',
      'references.listScreeningRuleRevisions',
      'references.markCited',
      'references.merge',
      'references.mergeJournals',
      'references.readIntegritySummary',
      'references.remove',
      'references.removeCitationStyle',
      'references.removeFromCollection',
      'references.removeJournalAlias',
      // IC26: the record's own notes.
      'references.setNotes',
      'references.setReadingStatus',
      'references.setScreeningOverride',
      'references.setScreeningOverrides',
      'references.startScreeningRun',
      'remoteAccess.approve',
      'remoteAccess.detect',
      'remoteAccess.disable',
      'remoteAccess.getSnapshot',
      'remoteAccess.onChanged',
      'remoteAccess.reject',
      'remoteAccess.revokeBrowser',
      'remoteAccess.setMode',
      'reviewer.abortFixLoop',
      'reviewer.evidence',
      'reviewer.getChecklist',
      'reviewer.getChunks',
      'reviewer.getForSession',
      'reviewer.mutateChecklist',
      'reviewer.onFixLoopEnd',
      'reviewer.onFixLoopStart',
      'reviewer.onSuppressNextAutoReview',
      'reviewer.onUpdated',
      'reviewer.run',
      'roCrate.exportProject',
      'roCrate.inspectExternal',
      'routine.listAll',
      'routine.remove',
      'routine.setEnabled',
      'routine.upsert',
      'runtime.assessLock',
      'runtime.describeUsage',
      'runtime.exportLock',
      'runtime.getEnablement',
      'runtime.importLock',
      'runtime.listEnvironments',
      'runtime.listPackageCounts',
      'runtime.listPackages',
      'runtime.manageNamedEnvironments',
      'runtime.managePackages',
      'runtime.pickInterpreter',
      'runtime.registerInterpreter',
      'runtime.setEnvironmentEnabled',
      'runtime.setInstallAuthorized',
      'runtime.setSelection',
      'runtime.survey',
      'runtime.unregisterInterpreter',
      'saveBlobFile',
      'saveManagedFile',
      'saveSessionArtifacts',
      'search.evidence',
      'search.query',
      'searchPins.list',
      'searchPins.remove',
      'searchPins.save',
      'sessions.deleteSession',
      'sessions.exportConversation',
      'sessions.exportPackage',
      'sessions.importPackage',
      'sessions.importPosture',
      'sessions.listCatalog',
      'sessions.loadAll',
      'sessions.onCreated',
      'sessions.onDeleted',
      'sessions.onFlushRequest',
      'sessions.onUpdated',
      'sessions.previewPackage',
      'sessions.readDocument',
      'sessions.readNotebookUsage',
      'sessions.recordSheet',
      'sessions.saveManifest',
      'sessions.saveSession',
      'sessions.sendFlushResponse',
      'sessions.updateArchive',
      'settings.addCustomServer',
      'settings.authenticateCustomServer',
      'settings.cancelClaudeLogin',
      'settings.cancelCodexLogin',
      'settings.cancelCustomServerAuthentication',
      'settings.cancelIsolatedClaudeLogin',
      'settings.checkEnvironment',
      'settings.createSkill',
      'settings.deleteCredential',
      'settings.deleteExternalComputeEndpoint',
      'settings.deleteProvider',
      'settings.deleteSkill',
      'settings.detectClaude',
      'settings.detectCodebuddy',
      'settings.detectCodex',
      'settings.detectDeepSeekHarness',
      'settings.detectHermes',
      'settings.detectOpencode',
      'settings.downloadLocalParsingModel',
      'settings.executionProtection',
      'settings.exportCustomServerTemplate',
      'settings.exportMcpServers',
      'settings.exportSkill',
      'settings.forkImportedSkill',
      'settings.functionModels',
      'settings.getAutoApply',
      'settings.getConnectorDetail',
      'settings.getCredentials',
      'settings.getEgress',
      'settings.getExternalComputeEndpoints',
      'settings.getLocalParsingModels',
      'settings.getMemory',
      'settings.getPackageMirror',
      'settings.getPreflight',
      'settings.getProxy',
      'settings.getPurebioRuntime',
      'settings.getSettings',
      'settings.getSkillDetail',
      'settings.getThirdPartyLicenses',
      'settings.importAgentHomeSkills',
      'settings.importMcpServers',
      'settings.importSkill',
      'settings.importSkillZip',
      'settings.importSkillZipBatch',
      'settings.installClaude',
      'settings.installCodebuddy',
      'settings.installCodex',
      'settings.installDeepSeekHarness',
      'settings.installHermes',
      'settings.installOpencode',
      'settings.installPurebioRuntime',
      'settings.isEncryptionAvailable',
      'settings.isNpmAvailable',
      'settings.listAgentHomeSkills',
      'settings.listAppIcons',
      'settings.listConnectors',
      'settings.listSkills',
      'settings.loginIsolatedClaude',
      'settings.loginIsolatedClaudeBrowser',
      'settings.loginIsolatedCodex',
      'settings.loginSharedClaude',
      'settings.logoutIsolatedClaude',
      'settings.logoutIsolatedCodex',
      'settings.logoutSharedClaude',
      'settings.markOnboardingComplete',
      'settings.onConnectorApprovalRequest',
      'settings.onInstallLog',
      'settings.onSkillImportApprovalRequest',
      'settings.onSkillImportApprovalSettled',
      'settings.previewAgentHomeSkill',
      'settings.previewCustomServerTemplateExport',
      'settings.previewGitHubSkill',
      'settings.previewSkillZip',
      'settings.refreshProviderModels',
      'settings.removeCustomServer',
      'settings.replayPendingSkillImportApprovals',
      'settings.respondConnectorApproval',
      'settings.respondSkillImportApproval',
      'settings.scanRepoSkills',
      'settings.selectCustomServerTemplate',
      'settings.setActiveProvider',
      'settings.setAgentFramework',
      'settings.setAppIconVariant',
      'settings.setAutoApply',
      'settings.setBuiltinAgent',
      'settings.setChemistryToolsEnabled',
      'settings.setClosePreference',
      'settings.setConnectorAutoAllow',
      'settings.setConnectorEnabled',
      'settings.setConnectorsEnabled',
      'settings.setConversationSkillImportEnabled',
      'settings.setCredential',
      'settings.setCustomServerEnabled',
      'settings.setDefaultPermissionProfile',
      'settings.setEgress',
      'settings.setExportAuthor',
      'settings.setExportLicense',
      'settings.setExternalComputeEndpoint',
      'settings.setMemory',
      'settings.setNcbiCredentials',
      'settings.setNotificationsEnabled',
      'settings.setPackageMirror',
      'settings.setProxy',
      'settings.setReasoningEffort',
      'settings.setScenarioModel',
      'settings.setSkillEnabled',
      'settings.setToolPermission',
      'settings.setUiLanguage',
      'settings.setUseIntent',
      'settings.setVisionModel',
      // IC21: sign out of a user-added OAuth MCP server.
      'settings.signOutCustomServer',
      'settings.skillAvailability',
      'settings.skillReuse',
      'settings.testCredential',
      // IC23: probe a user-added MCP server from its detail page.
      'settings.testCustomServer',
      'settings.uninstallClaude',
      'settings.uninstallCodex',
      'settings.uninstallOpencode',
      'settings.uninstallPurebioRuntime',
      'settings.updateCustomServer',
      'settings.updateSkill',
      'settings.upsertProvider',
      'settings.validateProvider',
      'settings.xaiOauthComplete',
      'settings.xaiOauthLogout',
      'settings.xaiOauthRefresh',
      'settings.xaiOauthStart',
      'settings.xaiOauthStatus',
      'specialist.cancelHandoff',
      'specialist.cancelPackage',
      'specialist.create',
      'specialist.delete',
      'specialist.duplicate',
      'specialist.exportContributionTemplate',
      'specialist.exportSpecialist',
      'specialist.getHandoffEvents',
      'specialist.installPackage',
      'specialist.list',
      'specialist.marketplaceAddSource',
      'specialist.marketplaceCancelCandidate',
      'specialist.marketplaceGetRelease',
      'specialist.marketplaceInspectGithubSource',
      'specialist.marketplaceInstall',
      'specialist.marketplaceList',
      'specialist.marketplacePrepareInstall',
      'specialist.marketplaceRemoveSource',
      'specialist.onCatalogChanged',
      'specialist.onHandoffLifecycleEvent',
      'specialist.onMarketplaceDownloadProgress',
      'specialist.onPendingSwitch',
      'specialist.pluginCatalog',
      'specialist.pluginSourceCancel',
      'specialist.pluginSourceDeploy',
      'specialist.pluginSourcePreview',
      'specialist.pluginSourceRunOnce',
      'specialist.previewDelete',
      'specialist.previewExport',
      'specialist.resolveSessionSpecialist',
      'specialist.retryHandoff',
      'specialist.savePackageReport',
      'specialist.selectPackage',
      'specialist.setEnabled',
      'specialist.setSessionSpecialist',
      'specialist.update',
      'storage.cancelMigrate',
      'storage.commitAndRelaunch',
      'storage.detectActive',
      'storage.discardMigratedCopy',
      'storage.dismissLegacyMovePrompt',
      'storage.getInfo',
      'storage.inspectDataRoot',
      'storage.migrate',
      'storage.onProgress',
      'storage.pickDirectory',
      'storage.revealAppStorage',
      'storage.setDataRootAndRelaunch',
      'storage.sweepDuplicateContent',
      'storage.validateDataRoot',
      'update.apply',
      'update.cancel',
      'update.check',
      'update.download',
      'update.getAppInfo',
      'update.getStatus',
      'update.onProgress',
      'update.onStatus',
      'uploads.abortTransfer',
      'uploads.appendTransfer',
      'uploads.beginTransfer',
      'uploads.claimLocalFile',
      'uploads.deleteUpload',
      'uploads.finalizeSession',
      'uploads.finishTransfer',
      'uploads.getTransferStatus',
      'uploads.onTransferProgress',
      'uploads.readPreview',
      'uploads.stageLocalFile',
      'uploads.stageLocalPath',
      'window.announceWindowFindAppearance',
      'window.announceWindowFindReady',
      'window.clearFind',
      'window.close',
      'window.closeFind',
      'window.findInPage',
      'window.onCloseActivePane',
      'window.onCloseConfirmRequest',
      'window.onFindInPageResult',
      'window.onShowWindowFind',
      'window.onWindowFindAppearance',
      'window.sendCloseConfirmResponse'
    ])
  })
})

describe('preload bridge — Connector configuration files', () => {
  it('forwards dropped file contents for main-process validation', async () => {
    const request = {
      fileName: 'example.json',
      contents: '{"schemaVersion":1,"kind":"purescience.connector"}'
    }

    await api.settings.selectCustomServerTemplate(request)

    expect(invokeMock).toHaveBeenCalledWith('settings:select-custom-server-template', request)
  })
})

describe('preload bridge — runtime renderer contract catalog', () => {
  it('routes every owned method through its cataloged Electron channel', async () => {
    const requestContracts = runtimeContracts.filter(({ kind }) => kind === 'method')

    // 243 with the deployed-plugin catalogue (specialist.pluginCatalog): one method, one contract.
    // 4.3 追加两条导出署名/许可通道 → 247。
    // 255 with the Tools page's chemistry switch (settings.setChemistryToolsEnabled): one method, one contract.
    // 258 with the downloadable runtime's Remove (settings.uninstallPurebioRuntime, LOCAL).
    expect(runtimeContracts).toHaveLength(258)

    for (const contract of requestContracts) {
      invokeMock.mockClear()

      await getApiCallable(contract.publicPath)()

      expect(invokeMock, contract.publicPath).toHaveBeenCalledTimes(1)
      expect(invokeMock, contract.publicPath).toHaveBeenCalledWith(
        contract.channel,
        ...invokeMock.mock.calls[0].slice(1)
      )
    }
  })

  it('strips event metadata and removes each cataloged listener by exact identity', () => {
    const eventContracts = runtimeContracts.filter(({ kind }) => kind === 'event')

    for (const contract of eventContracts) {
      onMock.mockClear()
      removeListenerMock.mockClear()
      const listener = vi.fn()
      const unsubscribe = getApiCallable(contract.publicPath)(listener) as () => void
      const wrappedListener = onMock.mock.calls[0]?.[1]
      const payload = { publicPath: contract.publicPath }

      wrappedListener?.({ sender: 'electron' }, payload)
      unsubscribe()

      expect(onMock, contract.publicPath).toHaveBeenCalledWith(contract.channel, wrappedListener)
      expect(listener, contract.publicPath).toHaveBeenCalledWith(payload)
      expect(removeListenerMock, contract.publicPath).toHaveBeenCalledWith(
        contract.channel,
        wrappedListener
      )
    }
  })

  it('preserves ACP defaults and notebook environment operation arguments', async () => {
    await api.acp.connect()
    await api.acp.connect(undefined)
    await api.notebookEnv.cancel()
    await api.notebookEnv.cancel(undefined)
    await api.notebookEnv.provision('r', 'provision-operation')
    await api.notebookEnv.repair('python', 'repair-operation')

    expect(invokeMock).toHaveBeenNthCalledWith(1, 'acp:connect', {})
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'acp:connect', {})
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'notebook-env:cancel', undefined)
    expect(invokeMock).toHaveBeenNthCalledWith(4, 'notebook-env:cancel', undefined)
    expect(invokeMock).toHaveBeenNthCalledWith(
      5,
      'notebook-env:provision',
      'r',
      'provision-operation'
    )
    expect(invokeMock).toHaveBeenNthCalledWith(
      6,
      'notebook-env:repair',
      'python',
      'repair-operation'
    )
  })
})

describe('preload bridge — core renderer contract catalog', () => {
  // The counts are pinned in the body, where the assertions enforce them (with the ledger comments that
  // say what each move was). A title carrying its own copy of the numbers is a second source of truth
  // that nothing checks: the previous one still said 35 groups and 209 contracts long after the list had
  // grown to 37 and the count to 236 — and that 209 never matched the assertion here, even when it was
  // written. Removed rather than updated, because updating would have invented a meaning for it.
  // "T1d" is left as it stands: I could not resolve what it names, and guessing at it would be worse than
  // leaving it.
  it('pins the T1d complement: every core capability, and the contract counts by dispatch', () => {
    expect(coreContractGroups.map(({ capability }) => capability)).toEqual([
      'artifacts',
      'cli',
      'diagnostics',
      'lifecycle',
      'local-fs',
      'logs',
      'network',
      // Molecular dynamics and inverse folding (v2.11.0 / v2.13.0): both engines are provisioned per
      // machine, so each availability is a capability of its own rather than a field on an existing one.
      'md',
      'engines',
      'knowledge',
      'notifications',
      'office-preview',
      'egress',
      'folderGrants',
      'platform-file-save',
      'preview',
      'preview-resources',
      'project-files',
      'search',
      'projects',
      // One Project as an RO-Crate 1.1 research object, beside the project surface it exports.
      'ro-crate',
      'references',
      'remote-access',
      'reviewer',
      'goal',
      'routine',
      'endpoint',
      // Saved search filter sets (v1.67 unit): beside the bookmarks, which it sits next to in the host
      // group order as well.
      'searchPins',
      'bookmark',
      'annotation',
      'clipboard',
      'pdf',
      // PDF annotations (文档标注层 A3): renderer-only, beside the PDF reading surface.
      'pdfAnnotations',
      'figure',
      'query',
      'sessions',
      'storage',
      // Case bundles: export reads what the window can preview, import verifies every byte first.
      'caseBundles',
      'update',
      'uploads',
      'window'
    ])
    // 223 with the journal metric import (references.importJournalMetrics): one core contract beside the
    // other reference-library methods.
    // 234 with the message-centre reader deletions (notifications.clearAll / notifications.deleteItems):
    // two desktop-only core request contracts beside the other inbox methods.
    // 235 with the read-only external crate inspection (roCrate.inspectExternal): one more desktop-only
    // request contract, which is why the request count below moves with it and the Web maps do not.
    // 236 with verifying a recorded reading (artifacts.verifyReading): a local-only request contract, so
    // the core request count below moves with it while neither Web map does.
    // 237 with the remote-structure load (preview.loadRemoteStructure): a local-only request
    // contract, so it counts here while neither Web dispatch map does.
    // 239 with the window's PDF translation entry (pdf.translation, LOCAL): one more local-only request
    // 240 with the goals panel's read-only channel (goals.listAll, LOCAL): one more local-only request.
    // contract, so the core request count below moves with it while neither Web map does.
    // 242 with the citation mark (v2.6.0 A2: references.markCited / references.clearCited): two plain
    // request contracts — a project-database write in the same profile as references.setNotes.
    // 249 with the knowledge copy sweep (knowledge.sweepCopies, LOCAL) and the inverse-folding pair
    // (engines.inverseFoldingStatus / engines.runInverseFolding): three local-only request contracts,
    // so they count here while neither Web map does.
    // 253 with the session run-data measurement (sessions.readNotebookUsage): one more plain Web request
    // contract beside readDocument, so the Web maps move with it exactly as they do here.
    // 254 with the citation walk (references.discoverCitations, LOCAL): one more local-only request
    // contract, so it counts here while neither Web dispatch map moves.
    // 258 with the batched project-file overviews (projectFiles.getOverviews): one more plain Web
    // request contract — the Home page reads a project batch in one round trip.
    // 265 with the session record sheet (sessions.recordSheet, ELECTRON): one more request contract.
    // 266 with the citation graph's expansion (references.expandCitationNode, LOCAL): one more local-only
    // request contract, counting here while neither Web dispatch map moves.
    expect(coreContracts).toHaveLength(268)
    expect({
      requests: coreContracts.filter(
        ({ dispatchPolicy }) => dispatchPolicy.electron === 'electron-ipc-request'
      ).length,
      events: coreContracts.filter(({ kind }) => kind === 'event').length,
      sends: coreContracts.filter(
        ({ dispatchPolicy }) => dispatchPolicy.electron === 'electron-ipc-send'
      ).length,
      surfaceNative: coreContracts.filter(
        ({ dispatchPolicy }) => dispatchPolicy.electron === 'surface-native'
      ).length
      // 217 with the DOI integrity pair: two more core request contracts.
      // 219 with the citation walk above (references.discoverCitations, LOCAL).
      // 220 with the batched project-file overviews (projectFiles.getOverviews).
      // 221 with OCR (pdf.ocr, LOCAL).
      // 223 with the case bundle pair (cases.export-bundle / cases.import-bundle, both LOCAL).
      // 224 with the session record sheet (sessions.recordSheet): a plain Electron request.
      // 228 with the citation graph's expansion (references.expandCitationNode, LOCAL).
      // 229 with restoring an Artifact Version (artifacts.restoreVersion, LOCAL): the bytes are read in
      // this process and republished, so a paired browser must not be able to ask for it.
      // 230 with the Generate image entry (artifacts.generateImage, LOCAL): the endpoint call and the
      // Version write happen in this process, so a paired browser must not be able to ask for it.
    }).toEqual({ requests: 230, events: 27, sends: 10, surfaceNative: 1 })
  })

  it('routes every core request method through its cataloged Electron channel', async () => {
    const requestContracts = coreContracts.filter(
      ({ dispatchPolicy }) => dispatchPolicy.electron === 'electron-ipc-request'
    )
    const localFile = { name: 'catalog.csv' } as File

    // 227 with the session record sheet: its channel is an electron-ipc-request like the rest.
    // 228 with the citation graph's expansion (references.expandCitationNode).
    // 230 with the Generate image entry (artifacts.generateImage, LOCAL).
    expect(requestContracts).toHaveLength(230)

    for (const contract of requestContracts) {
      invokeMock.mockClear()
      getPathForFileMock.mockReturnValue('/data/catalog.csv')
      const args = contract.publicPath === 'uploads.stageLocalFile' ? [localFile, {}] : []

      await getApiCallable(contract.publicPath)(...args)

      expect(invokeMock, contract.publicPath).toHaveBeenCalledTimes(1)
      expect(invokeMock, contract.publicPath).toHaveBeenCalledWith(
        contract.channel,
        ...invokeMock.mock.calls[0].slice(1)
      )
    }
  })

  it('routes all generic events and removes each wrapped listener by exact identity', () => {
    const eventContracts = coreContracts.filter(({ kind }) => kind === 'event')
    const genericEventContracts = eventContracts.filter(
      ({ lifecycleDispatch }) => lifecycleDispatch == null
    )

    expect(eventContracts).toHaveLength(27)
    expect(genericEventContracts).toHaveLength(26)

    for (const contract of genericEventContracts) {
      onMock.mockClear()
      removeListenerMock.mockClear()
      const listener = vi.fn()
      const unsubscribe = getApiCallable(contract.publicPath)(listener) as () => void
      const wrappedListener = onMock.mock.calls[0]?.[1]
      const payload = { publicPath: contract.publicPath }

      wrappedListener?.({ sender: 'electron' }, payload)
      unsubscribe()

      expect(onMock, contract.publicPath).toHaveBeenCalledWith(contract.channel, wrappedListener)
      if (contract.publicPath === 'remoteAccess.onChanged') {
        expect(listener, contract.publicPath).toHaveBeenCalledWith()
      } else {
        expect(listener, contract.publicPath).toHaveBeenCalledWith(payload)
      }
      expect(removeListenerMock, contract.publicPath).toHaveBeenCalledWith(
        contract.channel,
        wrappedListener
      )
    }
  })

  it('routes all nine generic one-way sends through their cataloged Electron channels', () => {
    const sendContracts = coreContracts.filter(
      ({ dispatchPolicy }) => dispatchPolicy.electron === 'electron-ipc-send'
    )
    const genericSendContracts = sendContracts.filter(
      ({ lifecycleDispatch }) => lifecycleDispatch == null
    )

    expect(sendContracts).toHaveLength(10)
    expect(genericSendContracts).toHaveLength(9)

    for (const contract of genericSendContracts) {
      sendMock.mockClear()

      getApiCallable(contract.publicPath)()

      expect(sendMock, contract.publicPath).toHaveBeenCalledTimes(1)
      expect(sendMock, contract.publicPath).toHaveBeenCalledWith(
        contract.channel,
        ...sendMock.mock.calls[0].slice(1)
      )
    }
  })

  it('keeps runtime versions surface-native', () => {
    expect(api.getRuntimeVersions()).toEqual({
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node
    })
    expect(invokeMock).not.toHaveBeenCalled()
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('preserves Session, Storage, and native-upload request argument shapes', async () => {
    const session = { id: 'session-1' }
    const options = { expectedRevision: 4 }
    const file = { name: 'large.csv' } as File
    const request = { transferId: 'transfer-1' }
    getPathForFileMock.mockReturnValue('/data/large.csv')

    await api.sessions.saveSession(session)
    await api.sessions.saveSession(session, undefined)
    await api.sessions.saveSession(session, null)
    await api.sessions.saveSession(session, options)
    await api.storage.validateDataRoot('/data/purescience')
    await api.storage.setDataRootAndRelaunch('/data/purescience', true)
    await api.uploads.stageLocalFile(file, request)

    expect(invokeMock).toHaveBeenNthCalledWith(1, 'sessions:save-session', session)
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'sessions:save-session', session)
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'sessions:save-session', session)
    expect(invokeMock).toHaveBeenNthCalledWith(4, 'sessions:save-session', session, options)
    expect(invokeMock).toHaveBeenNthCalledWith(5, 'storage:validate-data-root', {
      parent: '/data/purescience'
    })
    expect(invokeMock).toHaveBeenNthCalledWith(6, 'storage:set-data-root-and-relaunch', {
      parent: '/data/purescience',
      markOnboarding: true
    })
    expect(invokeMock).toHaveBeenNthCalledWith(7, 'uploads:stage-local-file', {
      ...request,
      sourcePath: '/data/large.csv'
    })
  })

  it('returns null without IPC when native upload path extraction fails', async () => {
    const file = { name: 'clipboard.csv' } as File
    getPathForFileMock.mockReturnValue('')

    await expect(api.uploads.stageLocalFile(file, { transferId: 'transfer-1' })).resolves.toBeNull()

    expect(getPathForFileMock).toHaveBeenCalledWith(file)
    expect(invokeMock).not.toHaveBeenCalled()
  })
})

describe('preload bridge — renderer diagnostics', () => {
  it('sends the bounded renderer failure report over its one-way channel', () => {
    const report = {
      source: 'window-error',
      surface: 'workspace',
      errorCategory: 'type',
      fingerprint: 'a1b2c3d4'
    }

    api.diagnostics.reportRendererFailure(report)

    expect(sendMock).toHaveBeenCalledWith('diagnostics:renderer-failure', report)
  })
})

describe('preload bridge — window find IPC channels', () => {
  it('subscribes before READY and removes the listener before UNREADY for close-pane lifecycle', () => {
    const listener = vi.fn()

    const unsubscribe = api.window.onCloseActivePane(listener)

    expect(onMock).toHaveBeenCalledWith('shortcut:close-active-pane', expect.any(Function))
    expect(sendMock).toHaveBeenCalledWith('shortcut:close-active-pane-ready')
    expect(onMock.mock.invocationCallOrder[0]).toBeLessThan(sendMock.mock.invocationCallOrder[0])

    const wrappedListener = onMock.mock.calls[0]?.[1] as
      ((_event: unknown, payload: unknown) => void) | undefined
    wrappedListener?.({}, undefined)
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()

    expect(removeListenerMock).toHaveBeenCalledWith('shortcut:close-active-pane', wrappedListener)
    expect(sendMock).toHaveBeenLastCalledWith('shortcut:close-active-pane-unready')
    expect(removeListenerMock.mock.invocationCallOrder[0]).toBeLessThan(
      sendMock.mock.invocationCallOrder[1]
    )
  })

  it('forwards find and clear requests without exposing a raw Electron object', () => {
    const request = { requestId: 1, text: 'protein', findNext: true, forward: true }

    api.window.findInPage?.(request)
    api.window.clearFind?.()

    expect(sendMock).toHaveBeenNthCalledWith(1, 'window:find-in-page', request)
    expect(sendMock).toHaveBeenNthCalledWith(2, 'window:clear-find-in-page')
  })

  it('forwards the overlay close request and both appearance-bearing events from main', () => {
    const showListener = vi.fn()
    const appearanceListener = vi.fn()
    api.window.closeFind?.()
    api.window.onShowWindowFind?.(showListener)
    api.window.onWindowFindAppearance?.(appearanceListener)

    expect(sendMock).toHaveBeenCalledWith('window:find-close')
    expect(onMock).toHaveBeenCalledWith('window:find-show', expect.any(Function))
    expect(onMock).toHaveBeenCalledWith('window:find-appearance', expect.any(Function))

    const wrappedListener = onMock.mock.calls.find(
      ([channel]) => channel === 'window:find-show'
    )?.[1] as ((event: unknown, appearance: unknown) => void) | undefined
    const wrappedAppearanceListener = onMock.mock.calls.find(
      ([channel]) => channel === 'window:find-appearance'
    )?.[1] as ((event: unknown, appearance: unknown) => void) | undefined
    const appearance = { theme: 'dark' as const, followsSystem: false }
    wrappedListener?.({}, appearance)
    wrappedAppearanceListener?.({}, appearance)

    expect(showListener).toHaveBeenCalledWith(appearance)
    expect(appearanceListener).toHaveBeenCalledWith(appearance)
  })

  it('announces Workspace find readiness on mount and unready on cleanup', () => {
    const dispose = api.window.announceWindowFindReady?.() as (() => void) | undefined

    expect(sendMock).toHaveBeenCalledWith('shortcut:window-find-ready')

    dispose?.()

    expect(sendMock).toHaveBeenNthCalledWith(2, 'shortcut:window-find-unready')
  })

  it('forwards renderer theme changes to main as a typed appearance payload', () => {
    const appearance = { theme: 'dark' as const, followsSystem: false }

    api.window.announceWindowFindAppearance?.(appearance)

    expect(sendMock).toHaveBeenCalledWith('window:find-appearance-changed', appearance)
  })
})

// Each case: invoke a bridge method with sample args, then assert the exact channel + forwarded args.
type ForwardingCase = {
  name: string
  invoke: (api: PreloadApi) => void
  channel: string
  args: unknown[]
}

const sampleSession = { id: 's-1', projectId: 'p-1', title: 't' }
const sampleDeleteSession = { projectId: 'p-1', sessionId: 's-1' }
const sampleManifest = { projectId: 'p-1', sessionId: 's-1' }
const sampleConversationExport = {
  projectId: 'p-1',
  sessionId: 's-1',
  format: 'markdown'
}
const sampleRoCrateExport = { projectId: 'p-1' }
const sampleInstall = { executablePath: '/usr/local/bin/opencode' }
const sampleFramework = { framework: 'opencode' }
const sampleResumeRequest = { sessionId: 's-1', cwd: '/workspace/project' }
const sampleGitHubPreview = { url: 'https://github.com/acme/skills/tree/main/foo' }
const sampleAgentHomePreview = { source: 'agents', slug: 'foo' }
const sampleSessionArtifactSelection = {
  projectId: 'p-1',
  sessionId: 's-1',
  files: [{ path: 'artifact://report', suggestedName: 'report.csv' }]
}

const cases: ForwardingCase[] = [
  {
    name: 'settings.exportSkill → settings:export-skill',
    invoke: (a) => a.settings.exportSkill({ id: 'personal-my-skill' }),
    channel: 'settings:export-skill',
    args: [{ id: 'personal-my-skill' }]
  },
  {
    name: 'specialist.previewDelete → specialist:delete-preview',
    invoke: (a) => a.specialist.previewDelete({ id: 'research-synth' }),
    channel: 'specialist:delete-preview',
    args: [{ id: 'research-synth' }]
  },
  {
    name: 'specialist.delete → specialist:delete',
    invoke: (a) =>
      a.specialist.delete({
        id: 'research-synth',
        expectedRevision: 3,
        deleteSkillIds: ['analysis-tools']
      }),
    channel: 'specialist:delete',
    args: [
      {
        id: 'research-synth',
        expectedRevision: 3,
        deleteSkillIds: ['analysis-tools']
      }
    ]
  },
  {
    name: 'specialist.previewExport → specialist:export-preview',
    invoke: (a) => a.specialist.previewExport({ specialistId: 'research-synth' }),
    channel: 'specialist:export-preview',
    args: [{ specialistId: 'research-synth' }]
  },
  {
    name: 'specialist.exportSpecialist → specialist:export-save',
    invoke: (a) =>
      a.specialist.exportSpecialist({
        specialistId: 'research-synth',
        expectedRevision: 3,
        includedSkillIds: ['analysis-tools']
      }),
    channel: 'specialist:export-save',
    args: [
      {
        specialistId: 'research-synth',
        expectedRevision: 3,
        includedSkillIds: ['analysis-tools']
      }
    ]
  },
  {
    name: 'specialist.exportContributionTemplate → specialist:export-contribution-template',
    invoke: (a) => a.specialist.exportContributionTemplate(),
    channel: 'specialist:export-contribution-template',
    args: []
  },
  {
    name: 'saveSessionArtifacts → file:save-session-artifacts',
    invoke: (a) => a.saveSessionArtifacts(sampleSessionArtifactSelection),
    channel: 'file:save-session-artifacts',
    args: [sampleSessionArtifactSelection]
  },
  {
    name: 'lifecycle.getClientId → lifecycle:client-id (no args)',
    invoke: (a) => a.lifecycle.getClientId(),
    channel: 'lifecycle:client-id',
    args: []
  },
  // sessions block
  {
    name: 'sessions.loadAll → sessions:load-all (no args)',
    invoke: (a) => a.sessions.loadAll(),
    channel: 'sessions:load-all',
    args: []
  },
  {
    name: 'sessions.saveSession → sessions:save-session',
    invoke: (a) => a.sessions.saveSession(sampleSession),
    channel: 'sessions:save-session',
    args: [sampleSession]
  },
  {
    name: 'sessions.deleteSession → sessions:delete-session',
    invoke: (a) => a.sessions.deleteSession(sampleDeleteSession),
    channel: 'sessions:delete-session',
    args: [sampleDeleteSession]
  },
  {
    name: 'sessions.saveManifest → sessions:save-manifest',
    invoke: (a) => a.sessions.saveManifest(sampleManifest),
    channel: 'sessions:save-manifest',
    args: [sampleManifest]
  },
  {
    name: 'sessions.exportConversation → sessions:export-conversation',
    invoke: (a) => a.sessions.exportConversation(sampleConversationExport),
    channel: 'sessions:export-conversation',
    args: [sampleConversationExport]
  },
  {
    name: 'roCrate.exportProject → ro-crate:export-project',
    invoke: (a) => a.roCrate.exportProject(sampleRoCrateExport),
    channel: 'ro-crate:export-project',
    args: [sampleRoCrateExport]
  },
  {
    // The read-only half of the RO-Crate surface. It crosses the same bridge, so it is pinned the same
    // way: the folder the window chose travels as the request, and nothing else does.
    name: 'roCrate.inspectExternal → ro-crate:inspect-external',
    invoke: (a) => a.roCrate.inspectExternal({ cratePath: '/tmp/external-crate' }),
    channel: 'ro-crate:inspect-external',
    args: [{ cratePath: '/tmp/external-crate' }]
  },
  // agent-framework / opencode settings additions
  {
    name: 'settings.detectOpencode → settings:detect-opencode (no args)',
    invoke: (a) => a.settings.detectOpencode(),
    channel: 'settings:detect-opencode',
    args: []
  },
  {
    name: 'settings.installOpencode → settings:install-opencode',
    invoke: (a) => a.settings.installOpencode(sampleInstall),
    channel: 'settings:install-opencode',
    args: [sampleInstall]
  },
  {
    name: 'settings.installCodebuddy → settings:install-codebuddy',
    invoke: (a) => a.settings.installCodebuddy({ source: 'npm' }),
    channel: 'settings:install-codebuddy',
    args: [{ source: 'npm' }]
  },
  {
    name: 'settings.detectCodex → settings:detect-codex (no args)',
    invoke: (a) => a.settings.detectCodex(),
    channel: 'settings:detect-codex',
    args: []
  },
  {
    name: 'settings.detectCodebuddy → settings:detect-codebuddy (no args)',
    invoke: (a) => a.settings.detectCodebuddy(),
    channel: 'settings:detect-codebuddy',
    args: []
  },
  {
    name: 'settings.detectDeepSeekHarness → settings:detect-deepseek-harness (no args)',
    invoke: (a) => a.settings.detectDeepSeekHarness(),
    channel: 'settings:detect-deepseek-harness',
    args: []
  },
  {
    name: 'settings.detectHermes → settings:detect-hermes (no args)',
    invoke: (a) => a.settings.detectHermes(),
    channel: 'settings:detect-hermes',
    args: []
  },
  {
    name: 'settings.installHermes → settings:install-hermes',
    invoke: (a) => a.settings.installHermes(sampleInstall),
    channel: 'settings:install-hermes',
    args: [sampleInstall]
  },
  {
    name: 'settings.installCodex → settings:install-codex',
    invoke: (a) => a.settings.installCodex(sampleInstall),
    channel: 'settings:install-codex',
    args: [sampleInstall]
  },
  {
    name: 'settings.setAgentFramework → settings:set-agent-framework',
    invoke: (a) => a.settings.setAgentFramework(sampleFramework),
    channel: 'settings:set-agent-framework',
    args: [sampleFramework]
  },
  {
    name: 'settings.setVisionModel → settings:set-vision-model',
    invoke: (a) => a.settings.setVisionModel({ configuration: undefined }),
    channel: 'settings:set-vision-model',
    args: [{ configuration: undefined }]
  },
  {
    name: 'settings.setBuiltinAgent → settings:set-builtin-agent',
    invoke: (a) => a.settings.setBuiltinAgent({ enabled: true }),
    channel: 'settings:set-builtin-agent',
    args: [{ enabled: true }]
  },
  {
    name: 'settings.setNotificationsEnabled → settings:set-notifications-enabled',
    invoke: (a) => a.settings.setNotificationsEnabled({ enabled: false }),
    channel: 'settings:set-notifications-enabled',
    args: [{ enabled: false }]
  },
  {
    name: 'settings.setConversationSkillImportEnabled → settings:set-conversation-skill-import-enabled',
    invoke: (a) => a.settings.setConversationSkillImportEnabled({ enabled: false }),
    channel: 'settings:set-conversation-skill-import-enabled',
    args: [{ enabled: false }]
  },
  {
    name: 'settings.setClosePreference → settings:set-close-preference',
    invoke: (a) => a.settings.setClosePreference({ preference: 'minimize' }),
    channel: 'settings:set-close-preference',
    args: [{ preference: 'minimize' }]
  },
  {
    name: 'settings.setDefaultPermissionProfile → settings:set-default-permission-profile',
    invoke: (a) => a.settings.setDefaultPermissionProfile({ profile: 'auto' }),
    channel: 'settings:set-default-permission-profile',
    args: [{ profile: 'auto' }]
  },
  {
    name: 'settings.setAppIconVariant → settings:set-app-icon-variant',
    invoke: (a) => a.settings.setAppIconVariant({ variant: 'dark' }),
    channel: 'settings:set-app-icon-variant',
    args: [{ variant: 'dark' }]
  },
  {
    name: 'settings.listAppIcons → settings:list-app-icons (no args)',
    invoke: (a) => a.settings.listAppIcons(),
    channel: 'settings:list-app-icons',
    args: []
  },
  {
    name: 'settings.uninstallClaude → settings:uninstall-claude (no args)',
    invoke: (a) => a.settings.uninstallClaude(),
    channel: 'settings:uninstall-claude',
    args: []
  },
  {
    name: 'settings.uninstallOpencode → settings:uninstall-opencode (no args)',
    invoke: (a) => a.settings.uninstallOpencode(),
    channel: 'settings:uninstall-opencode',
    args: []
  },
  {
    name: 'settings.uninstallCodex → settings:uninstall-codex (no args)',
    invoke: (a) => a.settings.uninstallCodex(),
    channel: 'settings:uninstall-codex',
    args: []
  },
  {
    name: 'settings.cancelCodexLogin → settings:cancel-codex-login (no args)',
    invoke: (a) => a.settings.cancelCodexLogin(),
    channel: 'settings:cancel-codex-login',
    args: []
  },
  {
    name: 'settings.loginIsolatedCodex → settings:login-isolated-codex (no args)',
    invoke: (a) => a.settings.loginIsolatedCodex(),
    channel: 'settings:login-isolated-codex',
    args: []
  },
  {
    name: 'settings.logoutIsolatedCodex → settings:logout-isolated-codex (no args)',
    invoke: (a) => a.settings.logoutIsolatedCodex(),
    channel: 'settings:logout-isolated-codex',
    args: []
  },
  {
    name: 'settings.cancelClaudeLogin → settings:cancel-claude-login (no args)',
    invoke: (a) => a.settings.cancelClaudeLogin(),
    channel: 'settings:cancel-claude-login',
    args: []
  },
  {
    name: 'settings.loginSharedClaude → settings:login-shared-claude (no args)',
    invoke: (a) => a.settings.loginSharedClaude(),
    channel: 'settings:login-shared-claude',
    args: []
  },
  {
    name: 'settings.logoutSharedClaude → settings:logout-shared-claude (no args)',
    invoke: (a) => a.settings.logoutSharedClaude(),
    channel: 'settings:logout-shared-claude',
    args: []
  },
  {
    name: 'settings.loginIsolatedClaude → settings:login-isolated-claude',
    invoke: (a) => a.settings.loginIsolatedClaude('sk-ant-test'),
    channel: 'settings:login-isolated-claude',
    args: ['sk-ant-test']
  },
  {
    name: 'settings.loginIsolatedClaudeBrowser → settings:login-isolated-claude-browser (no args)',
    invoke: (a) => a.settings.loginIsolatedClaudeBrowser(),
    channel: 'settings:login-isolated-claude-browser',
    args: []
  },
  {
    name: 'settings.cancelIsolatedClaudeLogin → settings:cancel-isolated-claude-login (no args)',
    invoke: (a) => a.settings.cancelIsolatedClaudeLogin(),
    channel: 'settings:cancel-isolated-claude-login',
    args: []
  },
  {
    name: 'settings.logoutIsolatedClaude → settings:logout-isolated-claude (no args)',
    invoke: (a) => a.settings.logoutIsolatedClaude(),
    channel: 'settings:logout-isolated-claude',
    args: []
  },
  {
    name: 'settings.previewGitHubSkill → settings:preview-github-skill',
    invoke: (a) => a.settings.previewGitHubSkill(sampleGitHubPreview),
    channel: 'settings:preview-github-skill',
    args: [sampleGitHubPreview]
  },
  {
    name: 'settings.previewAgentHomeSkill → settings:preview-agent-home-skill',
    invoke: (a) => a.settings.previewAgentHomeSkill(sampleAgentHomePreview),
    channel: 'settings:preview-agent-home-skill',
    args: [sampleAgentHomePreview]
  },
  // command-line launcher install/uninstall/status
  {
    name: 'cli.getStatus → cli:get-status (no args)',
    invoke: (a) => a.cli.getStatus(),
    channel: 'cli:get-status',
    args: []
  },
  {
    name: 'cli.install → cli:install (no args)',
    invoke: (a) => a.cli.install(),
    channel: 'cli:install',
    args: []
  },
  {
    name: 'cli.uninstall → cli:uninstall (no args)',
    invoke: (a) => a.cli.uninstall(),
    channel: 'cli:uninstall',
    args: []
  },
  // ACP session context: resume vs the overflow-recovery reset must hit distinct channels.
  {
    name: 'acp.resumeSession → acp:resume-session',
    invoke: (a) => a.acp.resumeSession(sampleResumeRequest),
    channel: 'acp:resume-session',
    args: [sampleResumeRequest]
  },
  {
    name: 'acp.resetSessionContext → acp:reset-session-context',
    invoke: (a) => a.acp.resetSessionContext(sampleResumeRequest),
    channel: 'acp:reset-session-context',
    args: [sampleResumeRequest]
  },
  {
    name: 'acp.compactSession → acp:compact-session',
    invoke: (a) => a.acp.compactSession({ sessionId: 's-1' }),
    channel: 'acp:compact-session',
    args: [{ sessionId: 's-1' }]
  },
  // Notification click target: inspect first so partial hydration can retain an omitted session.
  {
    name: 'notifications.peekPendingOpenSession → notifications:peek-pending-open-session',
    invoke: (a) => a.notifications.peekPendingOpenSession(),
    channel: 'notifications:peek-pending-open-session',
    args: []
  },
  {
    name: 'notifications.takePendingOpenSession → notifications:take-pending-open-session',
    invoke: (a) => a.notifications.takePendingOpenSession(7),
    channel: 'notifications:take-pending-open-session',
    args: [7]
  }
]

describe('preload bridge — sessions + agent-framework IPC channels', () => {
  it('sends desktop-only unread visibility without adding a Web invoke route', () => {
    const state = { visibleSessionId: 's-1' }

    api.notifications.syncViewState(state)

    expect(sendMock).toHaveBeenCalledWith('notifications:sync-unread-view', state)
    expect(invokeMock).not.toHaveBeenCalled()
  })

  it('exposes the unread visibility probe as a narrow renderer event', () => {
    const listener = vi.fn()

    api.notifications.onViewProbe(listener)

    expect(onMock).toHaveBeenCalledWith('notifications:probe-unread-view', expect.any(Function))
    const wrappedListener = onMock.mock.calls.at(-1)?.[1] as
      ((_event: unknown, challengeId: number) => void) | undefined
    wrappedListener?.({}, 41)
    expect(listener).toHaveBeenCalledWith(41)
  })

  it('does not expose the legacy half-delete project-session command', () => {
    expect(api.sessions).not.toHaveProperty('deleteProjectSessions')
  })

  it('bridges the bounded Session flush request and acknowledgement channels', () => {
    const listener = vi.fn()
    const response = { requestId: 'flush-1' }

    api.sessions.onFlushRequest(listener)
    expect(onMock).toHaveBeenCalledWith('sessions:flush-request', expect.any(Function))
    const wrappedListener = onMock.mock.calls.at(-1)?.[1] as
      ((_event: unknown, request: { requestId: string }) => void) | undefined
    wrappedListener?.({}, response)
    expect(listener).toHaveBeenCalledWith(response)

    api.sessions.sendFlushResponse(response)
    expect(sendMock).toHaveBeenCalledWith('sessions:flush-response', response)
  })

  it('keeps Specialist management and pending-switch delivery on the Electron bridge', () => {
    const listener = vi.fn()
    const payload = { sessionId: 'session-1', targetName: 'ANALYST' }

    api.specialist.list()
    expect(invokeMock).toHaveBeenCalledWith('specialist:list')

    api.specialist.onPendingSwitch(listener)
    expect(onMock).toHaveBeenCalledWith('specialist:pending-switch', expect.any(Function))
    const wrappedListener = onMock.mock.calls.at(-1)?.[1] as
      ((_event: unknown, value: unknown) => void) | undefined
    wrappedListener?.({}, payload)
    expect(listener).toHaveBeenCalledWith(payload)
  })

  it.each(cases)('$name', ({ invoke, channel, args }) => {
    invoke(api)

    expect(invokeMock).toHaveBeenCalledTimes(1)
    expect(invokeMock).toHaveBeenCalledWith(channel, ...args)
  })

  it('forwards the exact argument reference given by the caller', () => {
    // Guards against accidental cloning/reshaping in the bridge: the same object reference must reach
    // ipcRenderer.invoke unchanged.
    api.settings.installOpencode(sampleInstall)
    expect(invokeMock.mock.calls[0]?.[1]).toBe(sampleInstall)
  })

  it('attaches the OOPIF and reports runtime state over the narrow Office bridge', async () => {
    invokeMock.mockResolvedValueOnce({ kind: 'attached' })
    await api.officePreview.attachFrame('office-session-1')
    api.officePreview.reportState('office-session-1', {
      sessionId: 'office-session-1',
      phase: 'ready'
    })

    expect(invokeMock).toHaveBeenCalledWith('office-preview:attach-frame', 'office-session-1')
    expect(sendMock).toHaveBeenCalledWith('office-preview:report-state', 'office-session-1', {
      sessionId: 'office-session-1',
      phase: 'ready'
    })
  })

  it('resolves native upload paths in preload and sends only metadata to main', async () => {
    const file = { name: 'large.csv', size: 1024, type: 'text/csv' } as File
    const attachment = { path: '/managed/.pending/large.csv' }
    const request = {
      transferId: 'transfer-1',
      name: 'large.csv',
      size: 1024,
      mimeType: 'text/csv'
    }
    getPathForFileMock.mockReturnValue('/data/large.csv')
    invokeMock.mockResolvedValueOnce(attachment)

    await expect(api.uploads.stageLocalFile(file, request)).resolves.toBe(attachment)
    await api.uploads.claimLocalFile({ transferId: request.transferId })

    expect(getPathForFileMock).toHaveBeenCalledWith(file)
    expect(invokeMock).toHaveBeenCalledWith('uploads:stage-local-file', {
      ...request,
      sourcePath: '/data/large.csv'
    })
    expect(invokeMock).toHaveBeenCalledWith('uploads:claim-local-file', {
      transferId: request.transferId
    })
    expect(invokeMock).toHaveBeenCalledTimes(2)
  })
})
