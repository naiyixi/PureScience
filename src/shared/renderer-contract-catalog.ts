import {
  composeRendererContractCatalog,
  defineRendererContractGroup,
  type RendererContractGroup,
  type RendererContractSeed,
  type RendererParameterCodec,
  type RendererSurfaceProfile
} from './renderer-contract'

const WEB = 'web'
const LOCAL = 'local'
const EVENT = 'event'
const DORMANT_EVENT = 'dormant-event'
const CLOSE_PANE_EVENT = 'close-pane-event'
const ELECTRON = 'electron'
const MAPPED_ELECTRON = 'mapped-electron'
const SEND = 'send'
const WINDOW_FIND_READY = 'window-find-ready'
const ELECTRON_EVENT = 'electron-event'
const NATIVE = 'native'
const MAPPED_NATIVE = 'mapped-native'
const DELEGATED_NATIVE = 'delegated-native'

const POSITIONAL = 'positional'
const DEFAULT_EMPTY = 'default-empty-object'
const DEFAULT_EMPTY_ABSENT_ONLY = 'default-empty-object-absent-only'
const OPTIONAL_ARGUMENT_SLOT = 'optional-argument-slot'
const STORAGE_PARENT = 'storage-parent-object'
const STORAGE_ROOT = 'storage-data-root-object'
const RUNTIME_SELECTION = 'runtime-selection-object'
const RUNTIME_LANGUAGE_ENV = 'runtime-language-environment-object'
const RUNTIME_LANGUAGE = 'runtime-language-object'
const RUNTIME_ENABLEMENT = 'runtime-enablement-object'
const RUNTIME_INSTALL_AUTH = 'runtime-install-authorization-object'
const RUNTIME_INTERPRETER = 'runtime-interpreter-path-object'
const NATIVE_FILE_UPLOAD = 'native-file-upload-request'
const SESSION_SAVE = 'session-save-optional-argument'
const SESSION_SAVE_JSON = 'session-save-json-undefined'

// prettier-ignore
type ContractProfile = typeof WEB | typeof LOCAL | typeof EVENT | typeof DORMANT_EVENT | typeof CLOSE_PANE_EVENT | typeof ELECTRON | typeof MAPPED_ELECTRON | typeof SEND | typeof WINDOW_FIND_READY | typeof ELECTRON_EVENT | typeof NATIVE | typeof MAPPED_NATIVE | typeof DELEGATED_NATIVE

// prettier-ignore
type ContractEntry = readonly [member: string, channel: string | null, profile?: ContractProfile, electronCodec?: RendererParameterCodec, webCodec?: RendererParameterCodec]

// prettier-ignore
const CLOSE_PANE_LIFECYCLE = { activateChannel: 'shortcut:close-active-pane-ready', activate: 'after-subscribe', deactivateChannel: 'shortcut:close-active-pane-unready', deactivate: 'after-unsubscribe' } as const
// prettier-ignore
const WINDOW_FIND_LIFECYCLE = { activateChannel: 'shortcut:window-find-ready', activate: 'on-call', deactivateChannel: 'shortcut:window-find-unready', deactivate: 'on-dispose' } as const

const surface = <Value>(
  electron: Value,
  localWeb: Value,
  remoteWeb: Value
): RendererSurfaceProfile<Value> => ({ electron, localWeb, remoteWeb })

const expandEntry = (
  publicRoot: string,
  [member, channel, profile = WEB, electronCodec, webCodec]: ContractEntry
): RendererContractSeed => {
  const isWebRequest = profile === WEB || profile === LOCAL
  const isDormantEvent = profile === DORMANT_EVENT || profile === CLOSE_PANE_EVENT
  const isWebEvent = profile === EVENT || isDormantEvent
  const isElectronEvent = profile === ELECTRON_EVENT
  const isNative = profile === NATIVE || profile === MAPPED_NATIVE || profile === DELEGATED_NATIVE
  const kind = isWebEvent || isElectronEvent ? 'event' : 'method'
  const defaultElectronCodec =
    kind === 'event' ? 'event-listener' : profile === NATIVE ? 'surface-native' : POSITIONAL
  const defaultWebCodec = isNative ? 'surface-native' : defaultElectronCodec
  const localInstallation = isWebRequest
    ? 'web-rpc'
    : isWebEvent
      ? 'web-event'
      : isNative
        ? 'browser-native'
        : 'unavailable'
  const localDispatch = isWebRequest
    ? 'direct-application-request'
    : isWebEvent
      ? 'web-event-subscription'
      : profile === DELEGATED_NATIVE
        ? 'browser-native-with-direct-application-request'
        : isNative
          ? 'surface-native'
          : 'none'
  const electronDispatch =
    profile === SEND || profile === WINDOW_FIND_READY
      ? 'electron-ipc-send'
      : kind === 'event'
        ? 'electron-ipc-subscription'
        : profile === NATIVE
          ? 'surface-native'
          : 'electron-ipc-request'

  return {
    publicPath: publicRoot ? `${publicRoot}.${member}` : member,
    channel,
    kind,
    parameterCodec: {
      electron: electronCodec ?? defaultElectronCodec,
      web: webCodec ?? electronCodec ?? defaultWebCodec
    },
    surfaceInstallation: surface(
      'preload',
      localInstallation,
      profile === LOCAL ? 'rejecting-stub' : localInstallation
    ),
    dispatchPolicy: surface(
      electronDispatch,
      localDispatch,
      profile === LOCAL ? 'rejecting-stub' : localDispatch
    ),
    eventDeliverability: surface(
      kind === 'event' ? 'electron-ipc' : 'not-event',
      profile === EVENT
        ? 'application-event'
        : isDormantEvent
          ? 'installed-undelivered'
          : kind === 'event'
            ? 'unavailable'
            : 'not-event',
      profile === EVENT
        ? 'application-event'
        : isDormantEvent
          ? 'installed-undelivered'
          : kind === 'event'
            ? 'unavailable'
            : 'not-event'
    ),
    authorityFlow: surface(
      kind === 'event' || profile === NATIVE ? 'none' : 'electron-sender',
      isWebRequest || profile === DELEGATED_NATIVE ? 'caller-context' : 'none',
      profile === WEB || profile === DELEGATED_NATIVE ? 'caller-context' : 'none'
    ),
    lifecycleDispatch:
      profile === CLOSE_PANE_EVENT
        ? CLOSE_PANE_LIFECYCLE
        : profile === WINDOW_FIND_READY
          ? WINDOW_FIND_LIFECYCLE
          : undefined,
    mapProjection:
      isWebRequest ||
      profile === MAPPED_ELECTRON ||
      profile === MAPPED_NATIVE ||
      profile === DELEGATED_NATIVE
        ? 'invoke'
        : isWebEvent
          ? 'event'
          : 'none'
  }
}

const group = (
  capability: string,
  publicRoot: string,
  entries: readonly ContractEntry[]
): RendererContractGroup =>
  defineRendererContractGroup(
    capability,
    entries.map((entry) => expandEntry(publicRoot, entry))
  )

// Compact tuple manifest: [member, channel, surface profile?, Electron codec?, Web codec?].
// prettier-ignore
export const RENDERER_CONTRACT_GROUPS = Object.freeze([
  group('acp', 'acp', [
    ['onEvent', 'acp:event', EVENT], ['onPermissionRequest', 'acp:permission-request', EVENT], ['onElicitationRequest', 'acp:elicitation-request', EVENT], ['onState', 'acp:state', EVENT], ['cancel', 'acp:cancel'],
    ['compactSession', 'acp:compact-session'], ['connect', 'acp:connect', WEB, DEFAULT_EMPTY, DEFAULT_EMPTY_ABSENT_ONLY], ['createSession', 'acp:create-session', WEB, DEFAULT_EMPTY, DEFAULT_EMPTY_ABSENT_ONLY],
    ['deleteSession', 'acp:delete-session'], ['disconnect', 'acp:disconnect'], ['getState', 'acp:get-state'], ['getPlanProjection', 'acp:get-plan-projection'],
    ['resetSessionContext', 'acp:reset-session-context'], ['respondToPermission', 'acp:respond-permission'], ['respondElicitation', 'acp:respond-elicitation'], ['resumeSession', 'acp:resume-session'],
    ['continueInterruptedTurn', 'acp:continue-interrupted-turn'],
    ['respondPlan', 'acp:respond-plan'], ['revokePermissionGrant', 'acp:revoke-permission-grant'], ['sendPrompt', 'acp:send-prompt'], ['setPermissionProfile', 'acp:set-permission-profile'],
  ]),
  group('artifacts', 'artifacts', [
    ['finalizeRunArtifacts', 'artifacts:finalize-run'], ['generateCodeReconstruction', 'artifacts:generate-code-reconstruction'], ['getCodeReconstruction', 'artifacts:get-code-reconstruction'],
    ['getLineage', 'artifacts:get-lineage'], ['getVersionExecution', 'artifacts:get-version-execution'],
    ['getVersionMessages', 'artifacts:get-version-messages'], ['getVersionProvenance', 'artifacts:get-version-provenance'],
    ['verifyReading', 'artifacts:verify-reading', LOCAL],
    ['getVersionReview', 'artifacts:get-version-review'], ['listProjectFiles', 'artifacts:list-project-files'], ['openFile', 'artifacts:open-file', LOCAL],
    ['revealFile', 'artifacts:reveal-file', LOCAL],
    ['readPreview', 'artifacts:read-preview'], ['probeAvailability', 'artifacts:probe-availability'], ['reconcilePendingArtifacts', 'artifacts:reconcile-pending'],
    ['resolveVersionDescriptors', 'artifacts:resolve-version-descriptors'],
    ['replayVersion', 'artifacts:replay-version'],
    // 复现定级会（在 reexecute 时）在这台机器上执行代码，所以它像 verifyReading 一样只装到本机窗口：
    // 配对的浏览器可以让它读，但不能让这台机器跑东西。
    ['checkReproduction', 'artifacts:check-reproduction', LOCAL],
    ['writeUserEditedVersion', 'artifacts:write-user-edited-version', LOCAL],
    // P13: 「以这一版为准」 — the older version's text republished as a new one.
    ['restoreVersion', 'artifacts:restore-version', LOCAL],
    // The Generate image dialog: the call egresses to the configured provider and writes a Version on
    // this machine, so a paired remote browser is refused it like the other local artifact writes.
    ['generateImage', 'artifacts:generate-image', LOCAL],
  ]),
  group('cli', 'cli', [
    ['getStatus', 'cli:get-status'], ['install', 'cli:install', LOCAL], ['uninstall', 'cli:uninstall', LOCAL],
  ]),
  group('compute', 'compute', [
    ['onApprovalRequest', 'compute:approval-request', EVENT], ['onJobUpdated', 'compute:job-updated', EVENT], ['bookmarksGet', 'compute:bookmarks:get'],
    ['bookmarksSet', 'compute:bookmarks:set'], ['concurrencySet', 'compute:concurrency:set'], ['create', 'compute:create'], ['delete', 'compute:delete'],
    ['detailsGet', 'compute:details:get'], ['detailsSave', 'compute:details:save'], ['download', 'compute:download', LOCAL],
    ['enabledHostsGet', 'compute:enabled-hosts:get'], ['enabledHostsSet', 'compute:enabled-hosts:set'], ['executionModeSet', 'compute:execution-mode:set'], ['get', 'compute:get'],
    ['deliveriesList', 'compute:deliveries:list'], ['jobsCancel', 'compute:jobs:cancel', LOCAL], ['jobsList', 'compute:jobs:list'], ['jobsMarkConsumed', 'compute:jobs:mark-consumed'], ['jobsPendingNotification', 'compute:jobs:pending-notification'],
    ['list', 'compute:list'], ['listDir', 'compute:list-dir'], ['probe', 'compute:probe'], ['respondApproval', 'compute:approval-respond'],
    ['revealInFolder', 'compute:reveal-in-folder', LOCAL], ['scratchSet', 'compute:scratch:set'], ['sshConfigAliases', 'compute:ssh-config-aliases'],
  ]),
  group('diagnostics', 'diagnostics', [
    ['reportRendererFailure', 'diagnostics:renderer-failure', SEND],
    ['exportSupportBundle', 'diagnostics:export-support-bundle', ELECTRON],
    // Read-only: which image was translated by the vision model, under which extractor generation and evidence
    // schema. Local-only (the cache lives in the local project database), hence ELECTRON rather than WEB.
    ['listVisionEvidence', 'diagnostics:list-vision-evidence', ELECTRON],
  ]),
  group('handoff', 'handoff', [
    // Only the event survives: `handoff-lifecycle:list` / `:retry` had no registrar in the main process and
    // no caller in the renderer (the UI's own path is `specialist.getHandoffEvents` / `retryHandoff`), so
    // declaring them here kept two contracts alive that could never be answered.
    ['onChanged', 'handoff-lifecycle:changed', ELECTRON_EVENT]
  ]),
  group('lifecycle', 'lifecycle', [
    ['getClientId', 'lifecycle:client-id'],
  ]),
  group('local-fs', 'localFs', [
    ['getRoots', 'local-fs:get-roots', LOCAL], ['listDir', 'local-fs:list-dir', LOCAL], ['openPath', 'local-fs:open-path', LOCAL],
    ['readPreview', 'local-fs:read-preview', LOCAL], ['reveal', 'local-fs:reveal', LOCAL],
  ]),
  group('logs', 'logs', [
    ['getPath', 'logs:get-path'], ['openFile', 'logs:open-file', LOCAL], ['revealInFolder', 'logs:reveal-in-folder', LOCAL],
  ]),
  group('network', 'network', [
    ['getInfo', 'network:get-info', ELECTRON], ['checkConnectivity', 'network:check-connectivity', ELECTRON],
  ]),
  group('notebook', 'notebook', [
    ['onAvailable', 'notebook:available', EVENT], ['onChanged', 'notebook:changed', EVENT], ['appendCodeCell', 'notebook:append-code-cell'],
    ['beginCodeCell', 'notebook:begin-code-cell'], ['execute', 'notebook:execute'], ['inspectVariables', 'notebook:inspect-variables'], ['exportIpynb', 'notebook:export-ipynb', LOCAL],
    ['exportIpynbAll', 'notebook:export-ipynb-all', LOCAL], ['finishCodeCell', 'notebook:finish-code-cell'], ['getReference', 'notebook:reference'],
    ['readInputPreview', 'notebook:read-input-preview'], ['restart', 'notebook:restart'], ['runCell', 'notebook:run-cell'], ['shutdown', 'notebook:shutdown'],
    ['bindRuntime', 'notebook:bind-runtime'], ['listRuntimes', 'notebook:list-runtimes'], ['switchRuntime', 'notebook:switch-runtime'],
    ['state', 'notebook:state'],
  ]),
  group('notebook-environment', 'notebookEnv', [
    ['onProgress', 'notebook-env:progress', DORMANT_EVENT], ['cancel', 'notebook-env:cancel', LOCAL, OPTIONAL_ARGUMENT_SLOT, POSITIONAL], ['getStatus', 'notebook-env:status'],
    ['provision', 'notebook-env:provision', LOCAL], ['repair', 'notebook-env:repair', LOCAL],
  ]),
  // Molecular dynamics: the same two reads as inverse folding — is the engine here, and one run.
  // prettier-ignore
  group('md', 'md', [
    ['status', 'md:status', ELECTRON], ['run', 'md:run', ELECTRON],
  ]),
  // Inverse folding: whether the engine is provisioned on this machine, and one design run. Local only —
  // the engine is a subprocess of a named environment under this machine's data root — so both entries
  // are ELECTRON and no local-Web count moves.
  // prettier-ignore
  group('engines', 'engines', [
    ['inverseFoldingStatus', 'engines:inverse-folding-status', ELECTRON], ['runInverseFolding', 'engines:run-inverse-folding', ELECTRON],
  ]),
  // The knowledge store's window surface: list what is registered, register a file/folder/URL, and search it
  // with citations. Local-only by design — a paired remote browser has no business enumerating this machine's
  // sources — so every entry is ELECTRON and no local-Web count moves.
  // prettier-ignore
  group('knowledge', 'knowledge', [
    ['listSources', 'knowledge:list-sources', ELECTRON], ['registerSource', 'knowledge:register-source', ELECTRON],
    ['removeSource', 'knowledge:remove-source', ELECTRON], ['removeSources', 'knowledge:remove-sources', ELECTRON],
    ['search', 'knowledge:search', ELECTRON],
    ['sweepCopies', 'knowledge:sweep-copies', ELECTRON],
  ]),
  group('notifications', 'notifications', [
    ['clearAll', 'notifications:clear-all', ELECTRON], ['deleteItems', 'notifications:delete-items', ELECTRON],
    ['getSnapshot', 'notifications:get-snapshot', ELECTRON], ['markAllRead', 'notifications:mark-all-read', ELECTRON],
    ['markRead', 'notifications:mark-read', ELECTRON], ['markSessionCompletionsRead', 'notifications:mark-session-completions-read', ELECTRON],
    ['onChanged', 'notifications:changed', ELECTRON_EVENT],
    ['onOpenSession', 'notifications:open-session', DORMANT_EVENT], ['onViewProbe', 'notifications:probe-unread-view', DORMANT_EVENT],
    ['peekPendingOpenSession', 'notifications:peek-pending-open-session'], ['syncViewState', 'notifications:sync-unread-view', SEND],
    ['takePendingOpenSession', 'notifications:take-pending-open-session'],
  ]),
  group('office-preview', 'officePreview', [
    ['attachFrame', 'office-preview:attach-frame', ELECTRON], ['close', 'office-preview:close', ELECTRON], ['onState', 'office-preview:state', ELECTRON_EVENT],
    ['open', 'office-preview:open', ELECTRON], ['reportState', 'office-preview:report-state', SEND],
  ]),
  group('permissions', 'permissions', [
    ['onChanged', 'permissions:changed', EVENT], ['extendUndo', 'permissions:extend-undo'], ['list', 'permissions:list'], ['restore', 'permissions:restore'],
    ['restoreDefaults', 'permissions:restore-defaults'], ['revoke', 'permissions:revoke'],
  ]),
  group('egress', 'egress', [
    ['onApprovalRequest', 'egress:approval-request', EVENT], ['respondApproval', 'egress:respond-approval'],
  ]),
  group('folderGrants', 'folderGrants', [
    ['grant', 'folder-grants:grant'], ['list', 'folder-grants:list'], ['revoke', 'folder-grants:revoke'],
  ]),
  group('platform-file-save', '', [
    ['getRuntimeVersions', null, NATIVE], ['saveBlobFile', 'file:save-blob', MAPPED_NATIVE], ['saveManagedFile', 'file:save-managed', DELEGATED_NATIVE],
    ['saveSessionArtifacts', 'file:save-session-artifacts', MAPPED_ELECTRON],
  ]),
  group('preview', 'preview', [
    ['delete', 'preview:delete'], ['load', 'preview:load'],
    // D6 第二半：按 PDB id 从固定主机取一份结构文本。**local-only**：远端 Web 调用者绝不能让这台机器
    // 代为出网（本族的其它成员是纯本地状态读写，没有出网面）。
    ['loadRemoteStructure', 'preview:load-remote-structure', LOCAL], ['save', 'preview:save'],
  ]),
  group('preview-resources', 'previewResources', [
    ['acquire', 'preview-resources:acquire'], ['readRange', 'preview-resources:read-range'], ['release', 'preview-resources:release'],
  ]),
  group('project-files', 'projectFiles', [
    ['onChanged', 'project-files:changed', EVENT], ['getOverview', 'project-files:get-overview'], ['getOverviews', 'project-files:get-overviews'], ['listArtifactGroups', 'project-files:list-artifact-groups'],
    ['listFiles', 'project-files:list-files'], ['listKinds', 'project-files:list-kinds'], ['repairIndex', 'project-files:repair-index'], ['searchArtifacts', 'project-files:search-artifacts'],
  ]),
  group('search', 'search', [
    ['query', 'search:query', LOCAL], ['evidence', 'search:evidence', LOCAL]
  ]),
  group('projects', 'projects', [
    ['onCreated', 'project:created', EVENT], ['onDeleted', 'project:deleted', EVENT], ['onUpdated', 'project:updated', EVENT], ['create', 'projects:create'],
    ['delete', 'projects:delete'], ['get', 'projects:get'], ['list', 'projects:list'], ['updateArchive', 'projects:update-archive'], ['update', 'projects:update'],
  ]),
  group('ro-crate', 'roCrate', [
    // One Project as an interoperable research object. Desktop-only: the crate is a folder on the
    // machine, and a native dialogue is the only honest way to obtain its destination.
    ['exportProject', 'ro-crate:export-project', ELECTRON],
    // The read-only half of the same surface: a crate this app did NOT write is read and judged by the
    // app's own assertions — never imported into a project, never rewritten. Desktop-only for the same
    // reason: the folder is on this machine.
    ['inspectExternal', 'ro-crate:inspect-external', ELECTRON],
  ]),
  group('references', 'references', [
    ['add', 'references:add'], ['addToCollection', 'references:add-to-collection'], ['attachPdf', 'references:attach-pdf'], ['setNotes', 'references:set-notes'],
    ['setReadingStatus', 'references:set-reading-status'],
    ['createCollection', 'references:create-collection'], ['deleteCollection', 'references:delete-collection'], ['detachPdf', 'references:detach-pdf'],
    ['markCited', 'references:mark-cited'], ['clearCited', 'references:clear-cited'],
    ['fetchByIdentifier', 'references:fetch-by-identifier'], ['importDoisFromPdf', 'references:import-dois-from-pdf'], ['importCitationStyle', 'references:import-citation-style'], ['importJournalMetrics', 'references:import-journal-metrics'], ['list', 'references:list'],
    ['listCitationStyles', 'references:list-citation-styles'], ['listCollections', 'references:list-collections'], ['listJournalMetrics', 'references:list-journal-metrics'], ['merge', 'references:merge'], ['mergeJournals', 'references:merge-journals'],
 ['removeJournalAlias', 'references:remove-journal-alias'],
 ['appendJournalMetric', 'references:append-journal-metric'],
 ['listJournalClaims', 'references:list-journal-claims'], ['remove', 'references:remove'],
    ['removeCitationStyle', 'references:remove-citation-style'], ['removeFromCollection', 'references:remove-from-collection'],
    ['getScreening', 'references:get-screening'], ['listScreeningRuleRevisions', 'references:list-screening-rule-revisions'],
    ['appendScreeningRuleRevision', 'references:append-screening-rule-revision'], ['startScreeningRun', 'references:start-screening-run'],
    ['checkIntegrity', 'references:check-integrity', LOCAL], ['readIntegritySummary', 'references:read-integrity-summary'],
    ['discoverCitations', 'references:discover-citations', LOCAL],
    // P12: continues the walk from a node the surface was handed; LOCAL because it still spends this
    // process's outbound access (the handle, not a DOI, is what crosses the bridge).
    ['expandCitationNode', 'references:expand-citation-node', LOCAL],
    ['cancelScreeningRun', 'references:cancel-screening-run'], ['setScreeningOverride', 'references:set-screening-override'],
    ['setScreeningOverrides', 'references:set-screening-overrides'], ['clearScreeningOverride', 'references:clear-screening-override'],
  ]),
  group('remote-access', 'remoteAccess', [
    ['onChanged', 'remote-access:changed', EVENT], ['approve', 'remote-access:approve'], ['detect', 'remote-access:detect'],
    ['disable', 'remote-access:disable'], ['getSnapshot', 'remote-access:get-snapshot'], ['reject', 'remote-access:reject'],
    ['revokeBrowser', 'remote-access:revoke-browser'], ['setMode', 'remote-access:set-mode'],
  ]),
  group('reviewer', 'reviewer', [
    ['onFixLoopEnd', 'reviewer:fix-loop-end', EVENT], ['onFixLoopStart', 'reviewer:fix-loop-start', EVENT],
    ['onSuppressNextAutoReview', 'reviewer:suppress-next-auto-review', EVENT], ['onUpdated', 'reviewer:updated', EVENT],
    ['abortFixLoop', 'reviewer:abort-fix-loop'], ['getChecklist', 'reviewer:get-checklist'],
    ['getForSession', 'reviewer:get-for-session'], ['mutateChecklist', 'reviewer:mutate-checklist'],
    ['getChunks', 'reviewer:get-chunks'], ['run', 'reviewer:run'],
    ['evidence', 'reviewer:evidence'],
  ]),
  // Goals are the renderer's read-only window onto what a session is pursuing: the settings panel shows
  // the objective, each criterion with the reading that met it (or that it is unmet), and the milestones.
  // There is no write channel beside it on purpose — the agent-facing goal_configure / goal_advance are
  // the only writers, because a goal belongs to a session and progress only moves on a reading the app
  // re-resolves.
  group('goal', 'goals', [['listAll', 'goal:list-all', LOCAL]]),
  group('routine', 'routine', [
    ['listAll', 'routine:list-all', LOCAL], ['upsert', 'routine:upsert', LOCAL],
    ['remove', 'routine:remove', LOCAL], ['setEnabled', 'routine:set-enabled', LOCAL],
  ]),
  group('endpoint', 'endpoint', [
    ['listAll', 'endpoint:list-all', LOCAL], ['register', 'endpoint:register', LOCAL],
    ['approve', 'endpoint:approve', LOCAL], ['start', 'endpoint:start', LOCAL],
    ['stop', 'endpoint:stop', LOCAL], ['remove', 'endpoint:remove', LOCAL],
  ]),
  group('searchPins', 'searchPins', [
    ['list', 'search-pins:list', LOCAL], ['remove', 'search-pins:remove', LOCAL], ['save', 'search-pins:save', LOCAL],
  ]),
  group('bookmark', 'bookmark', [
    ['list', 'bookmark:list', LOCAL], ['remove', 'bookmark:remove', LOCAL], ['set', 'bookmark:set', LOCAL],
    ['updateNote', 'bookmark:update-note', LOCAL],
  ]),
  group('annotation', 'annotation', [
    ['set', 'annotation:set', LOCAL], ['list', 'annotation:list', LOCAL],
    ['remove', 'annotation:remove', LOCAL],
  ]),
  group('clipboard', 'clipboard', [['writeText', 'clipboard:write-text', ELECTRON]]),
  group('pdf', 'pdf', [
    ['open', 'pdf:open', LOCAL], ['pages', 'pdf:pages', LOCAL],
    ['outline', 'pdf:outline', LOCAL], ['scan', 'pdf:scan', LOCAL],
    ['tables', 'pdf:tables', LOCAL],
    ['figures', 'pdf:figures', LOCAL],
    ['translation', 'pdf:translation', LOCAL],
    // Reads text out of an image with the reader's own tesseract. In the PDF group because it answers the same
    // question for the pages the text layer cannot, and local-only because it runs a program on this machine.
    ['ocr', 'pdf:ocr', LOCAL],
  ]),
  group('pdfAnnotations', 'pdfAnnotations', [
    ['create', 'pdf-annotations:create', LOCAL], ['exportAnnotated', 'pdf-annotations:export-annotated', LOCAL],
    ['exportNotes', 'pdf-annotations:export-notes', LOCAL], ['import', 'pdf-annotations:import', LOCAL],
    ['list', 'pdf-annotations:list', LOCAL], ['reattach', 'pdf-annotations:reattach', LOCAL],
    ['remove', 'pdf-annotations:remove', LOCAL],
  ]),
  group('figure', 'figure', [
    ['review', 'figure:review', LOCAL],
  ]),
  group('query', 'query', [
    ['run', 'query:run', LOCAL],
  ]),
  group('runtime', 'runtime', [
    ['describeUsage', 'runtime:describe-usage', WEB, RUNTIME_LANGUAGE_ENV, POSITIONAL],
    ['exportLock', 'runtime:export-lock', LOCAL], ['assessLock', 'runtime:assess-lock', LOCAL],
    ['getEnablement', 'runtime:get-enablement', WEB, RUNTIME_LANGUAGE, POSITIONAL], ['importLock', 'runtime:import-lock', LOCAL],
    ['listEnvironments', 'runtime:list-environments'],
    ['listPackageCounts', 'runtime:list-package-counts', WEB, RUNTIME_LANGUAGE, POSITIONAL],
    ['listPackages', 'runtime:list-packages', WEB, RUNTIME_LANGUAGE_ENV, POSITIONAL], ['manageNamedEnvironments', 'runtime:manage-named-environments', LOCAL],
    ['managePackages', 'runtime:manage-packages', LOCAL],
    ['pickInterpreter', 'runtime:pick-interpreter', LOCAL],
    ['registerInterpreter', 'runtime:register-interpreter', LOCAL, RUNTIME_INTERPRETER, POSITIONAL],
    [
      'setEnvironmentEnabled',
      'runtime:set-environment-enabled',
      LOCAL,
      RUNTIME_ENABLEMENT,
      POSITIONAL
    ],
    [
      'setInstallAuthorized',
      'runtime:set-install-authorized',
      LOCAL,
      RUNTIME_INSTALL_AUTH,
      POSITIONAL
    ],
    ['setSelection', 'runtime:set-selection', LOCAL, RUNTIME_SELECTION, POSITIONAL], ['survey', 'runtime:survey'],
    [
      'unregisterInterpreter',
      'runtime:unregister-interpreter',
      LOCAL,
      RUNTIME_INTERPRETER,
      POSITIONAL
    ],
  ]),
  group('sessions', 'sessions', [
    ['exportConversation', 'sessions:export-conversation', MAPPED_ELECTRON], ['exportPackage', 'sessions:export-package', LOCAL], ['previewPackage', 'sessions:preview-package', ELECTRON], ['importPackage', 'sessions:import-package', LOCAL], ['importPosture', 'sessions:import-posture', ELECTRON], ['recordSheet', 'sessions:record-sheet', ELECTRON], ['onCreated', 'session:created', EVENT], ['onDeleted', 'session:deleted', EVENT],
    ['onFlushRequest', 'sessions:flush-request', ELECTRON_EVENT], ['onUpdated', 'session:updated', EVENT], ['deleteSession', 'sessions:delete-session'],
    ['listCatalog', 'sessions:list-catalog'], ['loadAll', 'sessions:load-all'], ['readDocument', 'sessions:read-document'], ['readNotebookUsage', 'sessions:read-notebook-usage'], ['saveManifest', 'sessions:save-manifest'],
    ['saveSession', 'sessions:save-session', WEB, SESSION_SAVE, SESSION_SAVE_JSON], ['updateArchive', 'sessions:update-archive'], ['sendFlushResponse', 'sessions:flush-response', SEND],
  ]),
  group('settings', 'settings', [
    ['addCustomServer', 'settings:add-custom-server'], ['authenticateCustomServer', 'settings:authenticate-custom-server', LOCAL], ['cancelCustomServerAuthentication', 'settings:cancel-custom-server-authentication', LOCAL], ['cancelClaudeLogin', 'settings:cancel-claude-login', LOCAL],
    ['cancelCodexLogin', 'settings:cancel-codex-login', LOCAL], ['cancelIsolatedClaudeLogin', 'settings:cancel-isolated-claude-login', LOCAL],
    ['checkEnvironment', 'settings:check-environment'], ['createSkill', 'settings:create-skill'], ['deleteProvider', 'settings:delete-provider'],
    ['deleteCredential', 'settings:delete-credential', LOCAL], ['deleteSkill', 'settings:delete-skill'], ['detectClaude', 'settings:detect-claude'], ['detectCodebuddy', 'settings:detect-codebuddy'], ['detectDeepSeekHarness', 'settings:detect-deepseek-harness'], ['detectHermes', 'settings:detect-hermes'], ['detectCodex', 'settings:detect-codex'],
    ['deleteExternalComputeEndpoint', 'settings:delete-external-compute-endpoint', LOCAL],
    ['detectOpencode', 'settings:detect-opencode'], ['executionProtection', 'settings:execution-protection', LOCAL], ['exportCustomServerTemplate', 'settings:export-custom-server-template', ELECTRON], ['functionModels', 'settings:function-models', LOCAL], ['skillAvailability', 'settings:skill-availability', LOCAL], ['exportSkill', 'settings:export-skill', ELECTRON], ['forkImportedSkill', 'settings:fork-imported-skill'], ['getAutoApply', 'settings:get-auto-apply', LOCAL], ['getConnectorDetail', 'settings:get-connector-detail'],
    ['getMemory', 'settings:get-memory', LOCAL], ['getPackageMirror', 'settings:get-package-mirror'], ['getPreflight', 'settings:get-preflight'], ['getPurebioRuntime', 'settings:get-purebio-runtime', LOCAL], ['getSettings', 'settings:get-settings'],
    ['getCredentials', 'settings:list-credentials', LOCAL], ['getThirdPartyLicenses', 'settings:third-party-licenses', LOCAL], ['getSkillDetail', 'settings:get-skill-detail'], ['getEgress', 'settings:get-egress', LOCAL], ['getExternalComputeEndpoints', 'settings:list-external-compute-endpoints', LOCAL], ['getProxy', 'settings:get-proxy', LOCAL], ['importAgentHomeSkills', 'settings:import-agent-home-skills', MAPPED_ELECTRON],
    ['importSkill', 'settings:import-skill'], ['importSkillZip', 'settings:import-skill-zip'], ['importSkillZipBatch', 'settings:import-skill-zip-batch'],
    ['installClaude', 'settings:install-claude', LOCAL], ['installCodebuddy', 'settings:install-codebuddy', LOCAL], ['installCodex', 'settings:install-codex', LOCAL], ['installDeepSeekHarness', 'settings:install-deepseek-harness', LOCAL], ['installHermes', 'settings:install-hermes', LOCAL],
    ['installOpencode', 'settings:install-opencode', LOCAL], ['installPurebioRuntime', 'settings:install-purebio-runtime', LOCAL], ['uninstallPurebioRuntime', 'settings:uninstall-purebio-runtime', LOCAL], ['isEncryptionAvailable', 'settings:encryption-available'],
    ['isNpmAvailable', 'settings:npm-available'], ['listAgentHomeSkills', 'settings:list-agent-home-skills', MAPPED_ELECTRON],
    ['listAppIcons', 'settings:list-app-icons'], ['getLocalParsingModels', 'settings:get-local-parsing-models', LOCAL], ['downloadLocalParsingModel', 'settings:download-local-parsing-model', LOCAL], ['listConnectors', 'settings:list-connectors'], ['listSkills', 'settings:list-skills'], ['skillReuse', 'settings:skill-reuse'],
    ['loginIsolatedClaude', 'settings:login-isolated-claude', LOCAL], ['loginIsolatedClaudeBrowser', 'settings:login-isolated-claude-browser', LOCAL],
    ['loginIsolatedCodex', 'settings:login-isolated-codex', LOCAL], ['loginSharedClaude', 'settings:login-shared-claude', LOCAL],
    ['logoutIsolatedClaude', 'settings:logout-isolated-claude', LOCAL], ['logoutIsolatedCodex', 'settings:logout-isolated-codex', LOCAL],
    ['logoutSharedClaude', 'settings:logout-shared-claude', LOCAL], ['markOnboardingComplete', 'settings:mark-onboarding-complete'],
    ['onConnectorApprovalRequest', 'connectors:approval-request', EVENT], ['onInstallLog', 'settings:install-log', EVENT],
    ['onSkillImportApprovalRequest', 'skills:conversation-import-request', EVENT],
    ['onSkillImportApprovalSettled', 'skills:conversation-import-settled', EVENT], ['previewAgentHomeSkill', 'settings:preview-agent-home-skill'], ['previewCustomServerTemplateExport', 'settings:preview-custom-server-template-export', ELECTRON],
    ['previewGitHubSkill', 'settings:preview-github-skill'], ['previewSkillZip', 'settings:preview-skill-zip'],
    ['refreshProviderModels', 'settings:refresh-provider-models'], ['removeCustomServer', 'settings:remove-custom-server'], ['exportMcpServers', 'settings:export-mcp-servers'], ['importMcpServers', 'settings:import-mcp-servers'],
    ['replayPendingSkillImportApprovals', 'skills:conversation-import-replay-pending'], ['respondConnectorApproval', 'connectors:approval-respond'],
    ['respondSkillImportApproval', 'skills:conversation-import-respond'], ['scanRepoSkills', 'settings:scan-repo-skills'], ['selectCustomServerTemplate', 'settings:select-custom-server-template', ELECTRON],
    ['setActiveProvider', 'settings:set-active-provider'], ['setAgentFramework', 'settings:set-agent-framework'],
    ['setAppIconVariant', 'settings:set-app-icon-variant', LOCAL], ['setClosePreference', 'settings:set-close-preference', LOCAL],
    ['setUiLanguage', 'settings:set-ui-language', LOCAL],
    // 4.3 导出署名与许可：本地设置项，普通桥接调用。
    ['setExportAuthor', 'settings:set-export-author', LOCAL],
    ['setExportLicense', 'settings:set-export-license', LOCAL],
    ['setDefaultPermissionProfile', 'settings:set-default-permission-profile', LOCAL],
    ['setConnectorAutoAllow', 'settings:set-connector-auto-allow'], ['setConnectorEnabled', 'settings:set-connector-enabled'], ['setConnectorsEnabled', 'settings:set-connectors-enabled'],
    ['signOutCustomServer', 'settings:sign-out-custom-server'],
    ['testCustomServer', 'settings:test-custom-server'],
    ['setConversationSkillImportEnabled', 'settings:set-conversation-skill-import-enabled'],
    ['setChemistryToolsEnabled', 'settings:set-chemistry-tools-enabled', LOCAL], ['setCustomServerEnabled', 'settings:set-custom-server-enabled'],
    ['setBuiltinAgent', 'settings:set-builtin-agent', LOCAL], ['setNcbiCredentials', 'settings:set-ncbi-credentials'], ['setNotificationsEnabled', 'settings:set-notifications-enabled', LOCAL],
    ['setMemory', 'settings:set-memory', LOCAL], ['setUseIntent', 'settings:set-use-intent', LOCAL], ['setPackageMirror', 'settings:set-package-mirror', LOCAL], ['setProxy', 'settings:set-proxy', LOCAL], ['setReasoningEffort', 'settings:set-reasoning-effort'],
    ['setCredential', 'settings:set-credential', LOCAL], ['setSkillEnabled', 'settings:set-skill-enabled'], ['setToolPermission', 'settings:set-tool-permission'],
    ['setEgress', 'settings:set-egress', LOCAL],
    ['setAutoApply', 'settings:set-auto-apply', LOCAL],
    ['setExternalComputeEndpoint', 'settings:set-external-compute-endpoint', LOCAL],
    ['testCredential', 'settings:test-credential', LOCAL],
    ['setVisionModel', 'settings:set-vision-model'],
    ['setScenarioModel', 'settings:set-scenario-model'],
    ['uninstallClaude', 'settings:uninstall-claude', LOCAL], ['uninstallCodex', 'settings:uninstall-codex', LOCAL],
    ['uninstallOpencode', 'settings:uninstall-opencode', LOCAL], ['updateCustomServer', 'settings:update-custom-server'],
    ['updateSkill', 'settings:update-skill'], ['upsertProvider', 'settings:upsert-provider'], ['validateProvider', 'settings:validate-provider'],
    ['xaiOauthStart', 'settings:xai-oauth-start'], ['xaiOauthComplete', 'settings:xai-oauth-complete'], ['xaiOauthRefresh', 'settings:xai-oauth-refresh'],
    ['xaiOauthStatus', 'settings:xai-oauth-status'], ['xaiOauthLogout', 'settings:xai-oauth-logout'],
  ]),
  group('specialist', 'specialist', [
    ['cancelHandoff', 'specialist:cancel-handoff', ELECTRON], ['cancelPackage', 'specialist:package-cancel', ELECTRON], ['create', 'specialist:create', ELECTRON], ['delete', 'specialist:delete', ELECTRON],
    ['duplicate', 'specialist:duplicate', ELECTRON], ['exportContributionTemplate', 'specialist:export-contribution-template', ELECTRON], ['exportSpecialist', 'specialist:export-save', ELECTRON],
    ['getHandoffEvents', 'specialist:get-handoff-events', ELECTRON], ['installPackage', 'specialist:package-install', ELECTRON], ['list', 'specialist:list', ELECTRON],
    ['onCatalogChanged', 'specialist:catalog-changed', ELECTRON_EVENT], ['onHandoffLifecycleEvent', 'specialist:handoff-lifecycle-changed', ELECTRON_EVENT],
    ['onPendingSwitch', 'specialist:pending-switch', ELECTRON_EVENT], ['pluginCatalog', 'specialist:plugin-catalog', ELECTRON], ['pluginSourceCancel', 'specialist:plugin-source-cancel', ELECTRON], ['pluginSourceDeploy', 'specialist:plugin-source-deploy', ELECTRON], ['pluginSourcePreview', 'specialist:plugin-source-preview', ELECTRON], ['pluginSourceRunOnce', 'specialist:plugin-source-run-once', ELECTRON], ['previewDelete', 'specialist:delete-preview', ELECTRON], ['previewExport', 'specialist:export-preview', ELECTRON],
    ['resolveSessionSpecialist', 'specialist:resolve-session-specialist', ELECTRON],
    ['retryHandoff', 'specialist:retry-handoff', ELECTRON], ['setEnabled', 'specialist:set-enabled', ELECTRON],
    ['savePackageReport', 'specialist:package-report-save', ELECTRON], ['selectPackage', 'specialist:package-select', ELECTRON],
    ['setSessionSpecialist', 'specialist:set-session-specialist', ELECTRON], ['update', 'specialist:update', ELECTRON],
    ['marketplaceAddSource', 'specialist:marketplace-source-add', ELECTRON], ['marketplaceCancelCandidate', 'specialist:marketplace-candidate-cancel', ELECTRON],
    ['marketplaceGetRelease', 'specialist:marketplace-release-get', ELECTRON], ['marketplaceInspectGithubSource', 'specialist:marketplace-source-inspect-github', ELECTRON],
    ['marketplaceInstall', 'specialist:marketplace-install', ELECTRON], ['marketplaceList', 'specialist:marketplace-list', ELECTRON],
    ['marketplacePrepareInstall', 'specialist:marketplace-install-prepare', ELECTRON], ['marketplaceRemoveSource', 'specialist:marketplace-source-remove', ELECTRON],
    ['onMarketplaceDownloadProgress', 'specialist:marketplace-download-progress', ELECTRON_EVENT],
  ]),
  group('storage', 'storage', [
    ['cancelMigrate', 'storage:cancel-migrate', LOCAL], ['commitAndRelaunch', 'storage:commit-and-relaunch', LOCAL, STORAGE_PARENT],
    ['detectActive', 'storage:detect-active'], ['discardMigratedCopy', 'storage:discard-migrated-copy', LOCAL, STORAGE_PARENT],
    ['dismissLegacyMovePrompt', 'storage:dismiss-legacy-move-prompt'], ['getInfo', 'storage:get-info'],
    ['inspectDataRoot', 'storage:inspect-data-root', LOCAL, STORAGE_PARENT], ['migrate', 'storage:migrate', LOCAL, STORAGE_PARENT],
    ['onProgress', 'storage:migrate-progress', EVENT], ['pickDirectory', 'storage:pick-directory', LOCAL],
    ['revealAppStorage', 'storage:reveal-app-storage', LOCAL], ['setDataRootAndRelaunch', 'storage:set-data-root-and-relaunch', LOCAL, STORAGE_ROOT],
    ['sweepDuplicateContent', 'storage:sweep-duplicate-content', LOCAL],
    ['validateDataRoot', 'storage:validate-data-root', LOCAL, STORAGE_PARENT],
  ]),
  group('caseBundles', 'caseBundles', [
    // A case bundle is a folder with a manifest: exporting reads files this window could already preview, and
    // importing verifies every byte before anything is handed on. Both are local-only — the request names paths
    // on this machine, and a browser has no business reading them.
    ['exportBundle', 'cases:export-bundle', LOCAL],
    ['fetchMarketplace', 'cases:marketplace', LOCAL],
    ['importBundle', 'cases:import-bundle', LOCAL],
    ['installFromMarketplace', 'cases:install', LOCAL],
    // Publishing uploads to this repository's release with the credential `gh` holds on this machine. There is no
    // destination in the request: which repository, which release, and which file names are the app's call.
    ['publish', 'cases:publish', LOCAL],
  ]),
  group('update', 'update', [
    ['apply', 'update:apply', LOCAL], ['cancel', 'update:cancel', LOCAL], ['check', 'update:check'], ['download', 'update:download', LOCAL],
    ['getAppInfo', 'update:get-app-info'], ['getStatus', 'update:get-status'], ['onProgress', 'update:progress', EVENT], ['onStatus', 'update:status', EVENT],
  ]),
  group('uploads', 'uploads', [
    ['abortTransfer', 'uploads:abort-transfer'], ['appendTransfer', 'uploads:append-transfer'], ['beginTransfer', 'uploads:begin-transfer'],
    ['claimLocalFile', 'uploads:claim-local-file'], ['deleteUpload', 'uploads:delete'], ['finalizeSession', 'uploads:finalize-session'],
    ['finishTransfer', 'uploads:finish-transfer'], ['getTransferStatus', 'uploads:transfer-status'],
    ['onTransferProgress', 'uploads:transfer-progress', DORMANT_EVENT], ['readPreview', 'uploads:read-preview'],
    ['stageLocalFile', 'uploads:stage-local-file', MAPPED_ELECTRON, NATIVE_FILE_UPLOAD], ['stageLocalPath', 'uploads:stage-local-path', LOCAL],
  ]),
  group('window', 'window', [
    ['announceWindowFindAppearance', 'window:find-appearance-changed', SEND], ['announceWindowFindReady', 'shortcut:window-find-ready', WINDOW_FIND_READY],
    ['clearFind', 'window:clear-find-in-page', SEND], ['close', 'window:close', MAPPED_NATIVE], ['closeFind', 'window:find-close', SEND],
    ['findInPage', 'window:find-in-page', SEND], ['onCloseActivePane', 'shortcut:close-active-pane', CLOSE_PANE_EVENT],
    ['onCloseConfirmRequest', 'window:close-confirm-request', ELECTRON_EVENT], ['onFindInPageResult', 'window:find-in-page-result', ELECTRON_EVENT],
    ['onShowWindowFind', 'window:find-show', ELECTRON_EVENT], ['onWindowFindAppearance', 'window:find-appearance', ELECTRON_EVENT],
    ['sendCloseConfirmResponse', 'window:close-confirm-response', SEND],
  ]),
])

export const RENDERER_CONTRACT_CATALOG = composeRendererContractCatalog(RENDERER_CONTRACT_GROUPS)
