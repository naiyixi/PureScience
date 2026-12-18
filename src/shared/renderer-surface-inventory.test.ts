import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { ApplicationEventChannel } from '../main/application-events'
import { REMOTE_LOCAL_ONLY_RPC_CHANNELS } from '../main/web-service/http-server'
import { RENDERER_CONTRACT_CATALOG } from './renderer-contract-catalog'
import { WEB_EVENT_CHANNELS, WEB_INVOKE_CHANNELS } from './web-api-map.generated'
import { WEB_RPC_ALLOWED_CHANNELS, WEB_RPC_UNAVAILABLE_CHANNELS } from './web-rpc-contract'

const { exposeMock } = vi.hoisted(() => ({ exposeMock: vi.fn() }))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: exposeMock },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn()
  },
  net: { fetch: vi.fn() },
  webUtils: { getPathForFile: vi.fn() }
}))

type GroupedInventory = Readonly<Record<string, readonly string[]>>

const expand = (groups: GroupedInventory, separator: string): string[] =>
  Object.entries(groups).flatMap(([prefix, names]) =>
    names.map((name) => (prefix ? `${prefix}${separator}${name}` : name))
  )

const expectSameSet = (actual: Iterable<string>, expected: Iterable<string>): void => {
  const actualValues = [...actual]
  const expectedValues = [...expected]

  expect(new Set(actualValues).size).toBe(actualValues.length)
  expect(new Set(expectedValues).size).toBe(expectedValues.length)
  expect(actualValues.sort()).toEqual(expectedValues.sort())
}

type InstalledWebEventChannel = (typeof WEB_EVENT_CHANNELS)[keyof typeof WEB_EVENT_CHANNELS]
type InstalledButNotDeliveredEventChannel = Exclude<
  InstalledWebEventChannel,
  ApplicationEventChannel
>

const INSTALLED_BUT_NOT_DELIVERED_EVENTS = {
  'notebook-env:progress': true,
  'notifications:open-session': true,
  'notifications:probe-unread-view': true,
  'shortcut:close-active-pane': true,
  'uploads:transfer-progress': true
} as const satisfies Record<InstalledButNotDeliveredEventChannel, true>

// These functions exist on the real Electron preload API but the current AST generator does not
// recognize their implementation shape or channel constants. T1b must make each omission explicit.
const GENERATED_SOURCE_OMISSIONS = [
  // The record sheet is desktop-only (it reads the managed-file store through the desktop reader), so the
  // generated Web map has no entry for it — the same reason the export channels below are missing.
  'sessions.recordSheet',
  'clipboard.writeText',
  'diagnostics.exportSupportBundle',
  'diagnostics.listVisionEvidence',
  'diagnostics.reportRendererFailure',
  'md.run',
  'md.status',
  'engines.inverseFoldingStatus',
  'engines.runInverseFolding',
  'getRuntimeVersions',
  'handoff.onChanged',
  'knowledge.listSources',
  'knowledge.registerSource',
  'knowledge.removeSource',
  'knowledge.removeSources',
  'knowledge.search',
  'knowledge.sweepCopies',
  'network.checkConnectivity',
  'network.getInfo',
  'notifications.clearAll',
  'notifications.deleteItems',
  'notifications.getSnapshot',
  'notifications.markAllRead',
  'notifications.markRead',
  'notifications.markSessionCompletionsRead',
  'notifications.onChanged',
  'notifications.syncViewState',
  'officePreview.attachFrame',
  'officePreview.close',
  'officePreview.onState',
  'officePreview.open',
  'officePreview.reportState',
  'roCrate.exportProject',
  'roCrate.inspectExternal',
  'sessions.importPosture',
  'sessions.onFlushRequest',
  'sessions.previewPackage',
  'sessions.sendFlushResponse',
  'settings.exportCustomServerTemplate',
  'settings.exportSkill',
  'settings.previewCustomServerTemplateExport',
  'settings.selectCustomServerTemplate',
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
  'specialist.onCatalogChanged',
  'specialist.onHandoffLifecycleEvent',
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
  'specialist.marketplaceAddSource',
  'specialist.marketplaceCancelCandidate',
  'specialist.marketplaceGetRelease',
  'specialist.marketplaceInspectGithubSource',
  'specialist.marketplaceInstall',
  'specialist.marketplaceList',
  'specialist.marketplacePrepareInstall',
  'specialist.marketplaceRemoveSource',
  'specialist.onMarketplaceDownloadProgress',
  'window.announceWindowFindAppearance',
  'window.announceWindowFindReady',
  'window.clearFind',
  'window.closeFind',
  'window.findInPage',
  'window.onCloseConfirmRequest',
  'window.onFindInPageResult',
  'window.onShowWindowFind',
  'window.onWindowFindAppearance',
  'window.sendCloseConfirmResponse'
] as const

const BROWSER_NATIVE_CALLABLE_PATHS = [
  'getRuntimeVersions',
  'saveBlobFile',
  'saveManagedFile',
  'window.close'
] as const

const WEB_UNAVAILABLE_CHANNELS = [
  'file:save-blob',
  'file:save-managed',
  'file:save-session-artifacts',
  'sessions:export-conversation',
  'settings:import-agent-home-skills',
  'settings:list-agent-home-skills',
  'uploads:stage-local-file',
  'window:close'
] as const

const REMOTE_LOCAL_ONLY_CHANNELS: GroupedInventory = {
  // A case bundle reads and writes this machine's disk in both directions, so a paired browser is refused.
  // The route prefix is `cases` although the capability is `caseBundles`; this map is expanded into channels.
  cases: ['export-bundle', 'import-bundle', 'install', 'marketplace', 'publish'],
  // check-reproduction 在 reexecute 时会让这台机器执行代码，所以配对浏览器只能被拒。
  artifacts: [
    'check-reproduction',
    'generate-image',
    'open-file',
    'restore-version',
    'reveal-file',
    'verify-reading',
    'write-user-edited-version'
  ],
  cli: ['install', 'uninstall'],
  // 'jobs:cancel' keeps its own colon: this group's prefix is the capability, so the expanded channel
  // is compute:jobs:cancel (not compute:jobs-cancel).
  compute: ['download', 'jobs:cancel', 'reveal-in-folder'],
  'local-fs': ['get-roots', 'list-dir', 'open-path', 'read-preview', 'reveal'],
  logs: ['open-file', 'reveal-in-folder'],
  'notebook-env': ['cancel', 'provision', 'repair'],
  notebook: ['export-ipynb', 'export-ipynb-all'],
  preview: ['load-remote-structure'],
  // A paired browser does not get to make this host egress to Crossref, even though the DOIs are the
  // project's own records: the check is a deliberate local action, so it is refused on the remote surface
  // and counted in the fail-closed set.
  references: ['check-integrity', 'discover-citations', 'expand-citation-node'],
  // D1: the portable-session package. Export writes a file on this machine and import CREATES a session,
  // so a paired browser is refused before dispatch on both.
  sessions: ['export-package', 'import-package'],
  routine: ['list-all', 'remove', 'set-enabled', 'upsert'],
  goal: ['list-all'],
  endpoint: ['approve', 'list-all', 'register', 'remove', 'start', 'stop'],
  bookmark: ['list', 'remove', 'set', 'update-note'],
  'search-pins': ['list', 'remove', 'save'],
  annotation: ['list', 'remove', 'set'],
  pdf: ['figures', 'ocr', 'open', 'outline', 'pages', 'scan', 'tables', 'translation'],
  'pdf-annotations': [
    'create',
    'export-annotated',
    'export-notes',
    'import',
    'list',
    'reattach',
    'remove'
  ],
  figure: ['review'],
  query: ['run'],
  search: ['query', 'evidence'],
  runtime: [
    'assess-lock',
    'export-lock',
    'import-lock',
    'manage-named-environments',
    'manage-packages',
    'pick-interpreter',
    'register-interpreter',
    'set-environment-enabled',
    'set-install-authorized',
    'set-selection',
    'unregister-interpreter'
  ],
  settings: [
    'authenticate-custom-server',
    'cancel-claude-login',
    'cancel-codex-login',
    'cancel-custom-server-authentication',
    'cancel-isolated-claude-login',
    'download-local-parsing-model',
    'function-models',
    'get-local-parsing-models',
    'get-purebio-runtime',
    'skill-availability',
    'install-claude',
    'install-codebuddy',
    'install-codex',
    'install-deepseek-harness',
    'install-hermes',
    'install-opencode',
    'install-purebio-runtime',
    'login-isolated-claude',
    'login-isolated-claude-browser',
    'login-isolated-codex',
    'login-shared-claude',
    'logout-isolated-claude',
    'logout-isolated-codex',
    'logout-shared-claude',
    'set-app-icon-variant',
    // 内置运行时开关：改的是这台机器上新会话由谁执行，配对的浏览器被拒。
    'set-builtin-agent',
    // 工具页的化学开关：改的是这台机器上新会话拿到的工具面，配对的浏览器被拒。
    'set-chemistry-tools-enabled',
    'set-close-preference',
    // 4.3 导出署名/许可：本机设置写入，配对的浏览器被拒（窗口之外没人该改这个人的署名）。
    'set-export-author',
    'set-export-license',
    'set-ui-language',
    'set-default-permission-profile',
    'get-memory',
    'list-credentials',
    'get-egress',
    'set-egress',
    'get-proxy',
    'set-proxy',
    'execution-protection',
    'list-external-compute-endpoints',
    'set-external-compute-endpoint',
    'delete-external-compute-endpoint',
    'get-auto-apply',
    'set-auto-apply',
    'set-credential',
    'delete-credential',
    'test-credential',
    'set-memory',
    'set-notifications-enabled',
    'set-package-mirror',
    'set-use-intent',
    'third-party-licenses',
    'uninstall-claude',
    'uninstall-codex',
    'uninstall-opencode',
    'uninstall-purebio-runtime'
  ],
  storage: [
    'cancel-migrate',
    'commit-and-relaunch',
    'discard-migrated-copy',
    'inspect-data-root',
    'migrate',
    'pick-directory',
    'reveal-app-storage',
    'set-data-root-and-relaunch',
    'sweep-duplicate-content',
    'validate-data-root'
  ],
  update: ['apply', 'cancel', 'download'],
  uploads: ['stage-local-path']
}

const ELECTRON_ONLY_CALLABLE_PATHS = [
  ...GENERATED_SOURCE_OMISSIONS.filter((path) => path !== 'getRuntimeVersions'),
  'saveSessionArtifacts',
  'sessions.exportConversation',
  'settings.importAgentHomeSkills',
  'settings.listAgentHomeSkills',
  'uploads.stageLocalFile'
] as const

const collectFunctionPaths = (value: unknown, prefix = ''): string[] => {
  if (typeof value === 'function') return [prefix]
  if (!value || typeof value !== 'object') return []

  return Object.entries(value).flatMap(([key, child]) =>
    collectFunctionPaths(child, prefix ? `${prefix}.${key}` : key)
  )
}

let exposedApi: unknown

beforeAll(async () => {
  Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
  await import('../preload/index')
  exposedApi = exposeMock.mock.calls.find(([name]) => name === 'api')?.[1]
  if (!exposedApi) throw new Error('preload did not expose window.api')
})

describe('renderer surface inventory', () => {
  it('pins the cross-surface inventory and every generator omission', () => {
    const electronPaths = collectFunctionPaths(exposedApi)
    const generatedPaths = new Set([
      ...Object.keys(WEB_INVOKE_CHANNELS),
      ...Object.keys(WEB_EVENT_CHANNELS)
    ])

    // 452 with the skill availability channel (settings:skillAvailability): a local-only settings channel
    // still exposes one preload method, so the preload inventory moves with it.
    // 451 with the function-model channel (settings.functionModels), 450 with the execution-protection
    // channel: both local-only for the same reason.
    // 449 with the RO-Crate export (roCrate.exportProject): a desktop-only channel, so it appears in the
    // preload inventory and in the generator-omission list, and in neither Web map.
    // 448 with the two PDF annotation export channels (文档标注层 A4): the preload bridge exposes one
    // method per contract, so the two inventories move together.
    // 453 with the journal metric import (references.importJournalMetrics): the bridge exposes one method per
    // contract, so the preload inventory and the catalog move together.
    // 456 with the external-lock import (runtime.importLock, A7): one local-only runtime channel, so the
    // preload inventory, the catalog and the local-Web installation count all move by one.
    // 457 with the named-environment surface (runtime.manageNamedEnvironments, audit P0-8): same profile.
    // 458 with the artifact reveal handoff (artifacts:reveal-file, IC9): one more LOCAL artifact channel,
    // so the preload inventory, the catalog and the local-Web installation count all move by one.
    // 460 with the window package install/uninstall (runtime.manage-packages, IC13): same profile.
    // 463 with the session runtime binding surface (notebook.listRuntimes / bindRuntime /
    // switchRuntime, IC14): the preload bridge exposes one method per contract, so the preload
    // inventory and the catalog move together.
    // 471 with the message-centre reader deletions (notifications.clearAll / notifications.deleteItems):
    // two desktop-only channels, so the preload bridge and the catalog move together.
    // 472 with the skill fork (settings.forkImportedSkill, work order 二): the preload bridge exposes one
    // method per contract, so the preload inventory and the catalog move together.
    // 473 with the read-only external crate inspection (roCrate.inspectExternal): same, one method.
    // 474 with verifying a recorded reading (artifacts.verifyReading): same, one method.
    // 477 with the window's PDF translation entry (pdf.translation): one method per contract, so the
    // preload inventory and the catalog move together. 2026-10-14: +2 for the plugin creator (specialist:plugin-source-preview / -cancel), added to preload, catalog and renderer-api.d.ts in one step — the three places a channel has to exist for the window to see it.
    // 482 with the deployed-plugin catalogue (specialist.pluginCatalog): one method, and it has no Web
    // channel, so it also joins the generator-omission list above.
    // 487 with the citation mark (v2.6.0 A2: references.markCited / references.clearCited): two more
    // Electron paths, in the same profile as the reference writes they sit beside.
    // 485 with the local parsing models (settings.getLocalParsingModels / downloadLocalParsingModel):
    // one preload method per contract, so the preload inventory and the catalog move together.
    // 490 with the knowledge window surface (v2.8.0: knowledge.listSources / registerSource / search): three
    // Electron paths, local-only, so they also join the generator-omission list rather than any Web set.
    // 494 with the knowledge copy sweep (+1) and the inverse-folding pair (+2).
    // 498 with the session run-data measurement (sessions.readNotebookUsage): one preload method for the one
    // contract, so the inventory and the catalog move together.
    // 499 with the citation walk (references.discover-citations): one preload method for the one
    // contract, so the inventory and the catalog move together.
    // 504 with reading text out of an image (pdf.ocr, LOCAL): one preload method for the one contract, so
    // the inventory and the catalog move together.
    // 506 with the case bundle pair (cases.export-bundle / cases.import-bundle, LOCAL): two preload methods
    // for two contracts, so the inventory and the catalog move together.
    // 512: 511 for settings.detectHermes, plus settings.installHermes (its own installer, pipx — no npm).
    // 515 with the window's reproducibility grade (artifacts.checkReproduction): one preload method for the
    // one contract, so the inventory and the catalog move together.
    // 517 with the session record sheet (sessions.recordSheet, ELECTRON): one preload method, read-only.
    // 516 with the built-in runtime switch (settings.setBuiltinAgent, LOCAL): one preload method for the one
    // contract, so the inventory and the catalog move together.
    // 520 with the citation graph's expansion (references.expandCitationNode, LOCAL): one preload method,
    // so the inventory and the catalog stay equal.
    // 522 with the Tools page's chemistry switch (settings.setChemistryToolsEnabled).
    expect(electronPaths).toHaveLength(526)
    expectSameSet(
      electronPaths,
      RENDERER_CONTRACT_CATALOG.map(({ publicPath }) => publicPath)
    )
    // 344 since the PDF annotation export channels (文档标注层 A4), 342 since the annotation surface
    // (A3) and 337 since the literature-screening surface (v1.77 unit): all of them are local invoke
    // channels, so the invoke map moves with them.
    // 354 with the window package install/uninstall (runtime.manage-packages, IC13): same profile.
    // 357 with the session runtime binding surface (IC14): three more local invoke channels.
    // 374 with the citation mark (v2.6.0 A2: references.markCited / references.clearCited).
    // 366 with verifying a recorded reading (artifacts.verifyReading): same profile, one more invoke
    // channel.
    // 375 with the session run-data measurement (sessions.readNotebookUsage): a plain Web request channel,
    // so the invoke map moves with it.
    // 377 with the DOI integrity pair: two more invoke entries in the generated map.
    // 378 with the citation walk (references:discover-citations): one more invoke entry in the generated map.
    // 381 with the portable-session package (D1: sessions.exportPackage / sessions.importPackage): the two
    // directions a package travels in are local Web invoke channels now, so the generated map carries them.
    // 383 with reading text out of an image (pdf.ocr, LOCAL): one more invoke entry in the generated map.
    // 391 with settings.installHermes — the fifth framework also installs, through pipx rather than npm.
    // 398 with the citation graph's expansion (references:expand-citation-node, LOCAL): one more invoke
    // entry in the generated map; LOCAL keeps it off the paired remote surface only.
    // 399 with restoring an Artifact Version (artifacts:restore-version, LOCAL): one more invoke entry.
    // 400 with the Tools page's chemistry switch (settings:set-chemistry-tools-enabled): one more invoke
    // entry in the generated map.
    // 401 with the composer's Generate image entry (artifacts.generateImage, LOCAL): one more invoke entry.
    expect(Object.keys(WEB_INVOKE_CHANNELS)).toHaveLength(404)
    expect(Object.keys(WEB_EVENT_CHANNELS)).toHaveLength(34)
    expectSameSet(
      electronPaths.filter((path) => !generatedPaths.has(path)),
      GENERATED_SOURCE_OMISSIONS
    )
  })

  it('pins subscriptions installed in Web but not published through ApplicationEventHub', () => {
    expectSameSet(Object.keys(INSTALLED_BUT_NOT_DELIVERED_EVENTS), [
      'notebook-env:progress',
      'notifications:open-session',
      'notifications:probe-unread-view',
      'shortcut:close-active-pane',
      'uploads:transfer-progress'
    ])
  })

  it('pins browser-native replacements and Electron-only categories', () => {
    expectSameSet(WEB_RPC_UNAVAILABLE_CHANNELS, WEB_UNAVAILABLE_CHANNELS)

    const electronPaths = new Set(collectFunctionPaths(exposedApi))
    const browserNativePaths = new Set<string>(BROWSER_NATIVE_CALLABLE_PATHS)
    const electronOnlyPaths = new Set<string>(ELECTRON_ONLY_CALLABLE_PATHS)

    expect(browserNativePaths.size).toBe(BROWSER_NATIVE_CALLABLE_PATHS.length)
    expect(electronOnlyPaths.size).toBe(ELECTRON_ONLY_CALLABLE_PATHS.length)
    expect([...browserNativePaths].every((path) => electronPaths.has(path))).toBe(true)
    expect([...electronOnlyPaths].every((path) => electronPaths.has(path))).toBe(true)
    expect([...browserNativePaths].every((path) => !electronOnlyPaths.has(path))).toBe(true)
  })

  it('pins remote local-only policy as an exact subset of local Web RPC', () => {
    const expectedRemoteLocalOnly = expand(REMOTE_LOCAL_ONLY_CHANNELS, ':')

    expectSameSet(REMOTE_LOCAL_ONLY_RPC_CHANNELS, expectedRemoteLocalOnly)
    // 125 with verifying a recorded reading (artifacts:verify-reading): a local-only Web command, so it
    // is refused on the remote surface and counted in the fail-closed set.
    // 128 with the window's PDF translation entry (pdf:translation, LOCAL): one more local-only channel
    // in the fail-closed set.
    // 131 with the local parsing models: both are local-only Web commands, so they are refused on the
    // remote surface and counted in the fail-closed set.
    // 133 with the citation walk (references:discover-citations, LOCAL): one more local-only Web command
    // refused on the remote surface and counted in the fail-closed set.
    // 135 with the portable-session package (D1): both directions are LOCAL, so a paired remote browser is
    // refused before dispatch — an import there would create a session on this machine.
    // 136 with reading text out of an image (pdf.ocr, LOCAL): it spawns a reader on this machine, so a
    // paired remote browser is refused before dispatch.
    // 138 with the case bundle pair: both read and write this machine's disk, so a paired browser is refused.
    // 145 with the citation graph's expansion (references:expand-citation-node, LOCAL): it continues a
    // walk using this process's outbound access, so a paired browser is refused before dispatch.
    // 144 with settings:install-hermes: it runs pipx on this machine, so a paired browser is refused.
    // 146 with the window's reproducibility grade (artifacts:check-reproduction, LOCAL): it re-executes the
    // sealed recipe on this machine, so a paired browser is refused before dispatch.
    // 147 with settings:set-builtin-agent (LOCAL): a remote browser asking to change which runtime serves
    // sessions on this machine is refused before dispatch.
    // 151 with restoring an Artifact Version (artifacts:restore-version, LOCAL): it reads this machine's
    // version store and publishes, so a paired browser is refused before dispatch.
    // 152 with the Tools page's chemistry switch (settings:set-chemistry-tools-enabled, LOCAL): it changes
    // which tools sessions on this machine are handed, so a paired remote browser is refused before dispatch.
    // 153 with the composer's Generate image entry (artifacts:generate-image, LOCAL): the call egresses
    // from this machine and writes a Version on it, so a paired browser is refused before dispatch.
    // 156 with the downloadable runtime's Remove (settings:uninstall-purebio-runtime, LOCAL): it deletes
    // this machine's downloaded runtime tree, so a paired browser is refused before dispatch.
    expect(expectedRemoteLocalOnly).toHaveLength(156)
    expect(
      expectedRemoteLocalOnly.every((channel) => WEB_RPC_ALLOWED_CHANNELS.includes(channel))
    ).toBe(true)
  })
})
