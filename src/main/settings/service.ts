import { homedir } from 'node:os'
import { join } from 'node:path'

import type { CloseActionPreference } from '../../shared/window-controls'

import type {
  ClaudeDetectResult,
  ClaudeInstallEvent,
  ClaudeInstallResult,
  ConnectorDetailView,
  ConnectorTemplateExportPreview,
  ConnectorTemplatePreview,
  ConnectorsSnapshot,
  AddCustomServerRequest,
  RemoveCustomServerRequest,
  SetCustomServerEnabledRequest,
  UpdateCustomServerRequest,
  AgentHomeSkillView,
  CreateSkillRequest,
  DeleteSkillRequest,
  EnvironmentCheckResult,
  ForkImportedSkillRequest,
  ForkImportedSkillResult,
  ImportAgentHomeSkillsRequest,
  ImportAgentHomeSkillsResult,
  InstallClaudeRequest,
  InstallCodebuddyRequest,
  InstallCodexRequest,
  InstallOpencodeRequest,
  MemorySettings,
  MemoryNote,
  Preflight,
  RefreshProviderModelsRequest,
  RefreshProviderModelsResult,
  SetConnectorAutoAllowRequest,
  SetConnectorEnabledRequest,
  SetConnectorsEnabledRequest,
  SetConnectorsEnabledResult,
  SetNcbiCredentialsRequest,
  SetPackageMirrorRequest,
  SetSkillEnabledRequest,
  SetToolPermissionRequest,
  SettingsSnapshot,
  AppIconVariant,
  SkillDetailView,
  SkillView,
  ImportSkillRequest,
  ImportSkillResult,
  ImportSkillZipRequest,
  ImportSkillZipBatchRequest,
  ImportSkillZipBatchResult,
  PreviewAgentHomeSkillRequest,
  PreviewGitHubSkillRequest,
  PreviewSkillZipRequest,
  ReasoningEffort,
  SkillBundlePreviewResult,
  SkillImportPreviewContent,
  SkillSource,
  ScanRepoRequest,
  ScanRepoResult,
  UpdateSkillRequest,
  UpsertProviderRequest,
  ValidateProviderRequest,
  ValidateProviderResult,
  CredentialTestResult,
  CredentialView,
  CustomServerTestResult,
  SetCredentialRequest,
  StoredCredential,
  EgressSettings,
  ExportAuthorKind,
  InstallHermesRequest,
  InstallDeepSeekHarnessRequest
} from '../../shared/settings'
// A value, not a type: it decides whether a provider may be used at all.
import { providerValidationFailed } from '../../shared/settings'
import type {
  ResponsesBridgeSkillCandidate,
  ResponsesBridgeSkillInput,
  ResponsesBridgeTarget
} from './responses-bridge'
import {
  createProbeSkillSelection,
  runFunctionModelSkillSelection
} from './function-model-skill-selection'
import {
  SKILL_AVAILABILITY_TARGET_IDS,
  isSkillAvailabilityTargetId,
  type SkillAvailabilityView
} from '../../shared/skill-availability'
import {
  appendFunctionModelEvent,
  readFunctionModelEvents,
  type FunctionModelEvent
} from '../function-models/event-log'
import { detectFunctionModelTarget } from '../function-models/detect'
import {
  attributionForWindow,
  attributionSuffix,
  cpuExceedsWindow,
  cpuMillisecondsBetween,
  cpuShareOf,
  type ActivityAttribution,
  type CpuUsageSample
} from '../diagnostics/cpu-attribution'
import { heldSplitFields } from '../diagnostics/loop-held-windows'
import { createLogger, diagnosticErrorFields } from '../logger'
import { hasLegacyKeyRefs } from './legacy-key-refs'
import type {
  ExternalComputeEndpoint,
  CreateExternalComputeEndpointRequest
} from '../../shared/compute'
import { externalComputeProviderId } from '../../shared/compute'
import { MEMORY_DISABLED_REASON, type MemoryNoteSaveResult } from '../../shared/memory-mcp'
import {
  DEFAULT_BUILTIN_AGENT,
  type BuiltinAgentPreference,
  type SetBuiltinAgentRequest
} from '../../shared/builtin-agent'
import type { PackageMirror } from '../../shared/mirror'
import type { NotebookLanguage } from '../../shared/notebook'
import type { RuntimeEnablement, RuntimeSelection } from '../../shared/notebook-runtime'
import type { ResolvedReasoningEffort } from '../../shared/reasoning-effort'
import type { PermissionProfileId } from '../../shared/permission-profiles'
import { resolveStorageRoot } from '../storage-root'
import {
  DEFAULT_AGENT_FRAMEWORK_ID,
  listAgentFrameworks,
  type AgentModelChangeTarget,
  type AgentFrameworkId,
  type ResolvedAgentBackend
} from '../agent-framework'
import { codexStorageDir } from '../agent-framework/codex'
import type { ClaudeDetectDeps } from './claude-detect'
import type { OpencodeDetectDeps } from './opencode-detect'
import type { CodexDetectDeps } from './codex-detect'
import type { CodeBuddyDetectDeps } from './codebuddy-detect'
import type { InstallManagedOpencodeOptions } from './managed-opencode'
import type { InstallManagedCodexOptions, ManagedCodexInstallOutcome } from './managed-codex'
import type { InstallManagedClaudeOptions, ManagedInstallOutcome } from './managed-claude'
import { encryptKey, isEncryptionAvailable, maskKey, tryDecryptKey } from './crypto'
import { collectThirdPartyLicenses, type ThirdPartyLicenseEntry } from '../third-party-licenses'
import { CREDENTIAL_SERVICE_LABELS, testCredentialSecret, toCredentialView } from './credentials'
import { mirrorEgressHosts } from '../../shared/egress'
import {
  DEFAULT_EXECUTION_PROTECTION_SETTINGS,
  type ExecutionProtectionCommandResult,
  type ExecutionProtectionMatrix,
  type ExecutionProtectionSettings,
  type ExecutionProtectionSnapshot,
  type ExecutionSurface,
  type RemoteExecutionTarget,
  type RemoteUnprotectedExecutionPolicy
} from '../../shared/execution-protection'
import {
  applyEgressSettings,
  respondToEgressApproval,
  type EgressApprovalRequest,
  type EgressApprovalDecision
} from '../net/egress-runtime'
import { applyProxySession, applyProxySettings } from '../net/proxy-runtime'
import type { ProxySettings } from '../../shared/proxy'
import type { ScenarioModels, SetScenarioModelRequest } from '../../shared/settings'
import {
  resolveFunctionModel as resolveFunctionModelFromFacts,
  type FunctionModelDetection,
  type FunctionModelId,
  type FunctionModelProbeResult,
  type FunctionModelResolution,
  type FunctionModels
} from '../../shared/function-models'
import { getAppClaudeConfigDir, getUserClaudeConfigDir } from './provider-env'
import { openAiChatCompletionsUrl } from './base-url'
import { SettingsRepository } from './repository'
import { SettingsPreferencesModule, toSettingsPreferencesSnapshot } from './preferences'
import { NotebookRuntimeSettingsModule } from './notebook-runtime-settings'
import { SkillCatalogModule } from './skill-catalog'
import { ConnectorSettingsModule, type CustomServerSecurityChangeGuard } from './connector-settings'
import { ProviderAccountsModule } from './provider-accounts'
import type { XaiDeviceCodeSession } from './xai-oauth'
import { createVisionModels, VisionModelOwner } from './vision-model-owner'
import { ExecutionProtectionService } from '../execution-protection/service'
import { AgentRuntimeManager, type ExecuteClaudeProbe } from './agent-runtime-manager'
import {
  AgentBackendResolver,
  type AgentBackendResolutionContext,
  type AgentBackendSelection,
  type ExplicitAgentBackendTarget
} from './backend-resolver'
import { CONNECTOR_CATALOG } from '../connectors/catalog'
import type { McpClientManagerTool } from '../connectors/mcp-client-manager'
import { SkillRegistry } from '../skills/registry'
import { readSkillUsageLedger } from './skill-usage-hook'
import type { SkillPayoff } from '../../shared/skill-usage'
import { UserSkillRepository } from '../skills/user-skill-repository'
import type { SkillExportArchive } from '../skills/export'
import type {
  StoredConnectors,
  StoredCustomMcpOAuthState,
  StoredCustomMcpServer,
  StoredSettings
} from './types'
import type { VisionModelConfiguration } from '../../shared/settings'
import type { CodexAuthControllerPort } from './codex-auth'
import { createSettingsIdSequence } from './id-sequence'

import type { SystemProxyEnvironment } from './system-proxy'
import { type ClaudeIsolatedAuthControllerPort } from './claude-isolated-auth'
import { type ClaudeSharedAuthControllerPort } from './claude-shared-auth'

// Outcome of uninstalling a managed runtime. `activeBackendAffected` is true only when the removed
// runtime backed the active framework, so the IPC layer reconnects the agent for that case alone —
// removing the inactive framework's runtime leaves the live agent untouched.
export type UninstallResult = {
  snapshot: SettingsSnapshot
  activeBackendAffected: boolean
}

export type SettingsServiceOptions = {
  repository?: SettingsRepository
  storageRoot?: string
  detectDeps?: ClaudeDetectDeps
  opencodeDetectDeps?: OpencodeDetectDeps
  // Injectable like the other runtime seams: without it, CodeBuddy detection probes the real machine,
  // so any developer with CodeBuddy installed gets a different status than the tests expect.
  codebuddyDetectDeps?: CodeBuddyDetectDeps
  // Reserves the authenticated loopback HTTP port exposed by `opencode acp`. Injectable so settings
  // tests do not bind real sockets.
  allocateOpenCodeUsagePort?: () => Promise<number>
  codexDetectDeps?: CodexDetectDeps
  // The one immediate skill-selection call the settings row can run on demand. Injectable so a test can
  // exercise the branch without a network round trip.
  probeSkillSelection?: (
    target: ResponsesBridgeTarget,
    catalog: ResponsesBridgeSkillCandidate[]
  ) => Promise<ResponsesBridgeSkillInput[]>
  // The machine's own Claude config dir, used by the shared provider for auth/spawn and scanned as a
  // user skill source. Injectable so tests don't touch the real ~/.claude.
  userClaudeDir?: string
  // The machine's own Codex config dir, scanned for installed skills while Codex is active.
  // Injectable for the same reason as userClaudeDir.
  userCodexDir?: string
  // The framework-neutral Agents config dir. Codex and other compatible agents discover skills
  // under ~/.agents/skills; it is scanned regardless of the active framework.
  userAgentsDir?: string
  // Bundled-skill source, injectable so tests can point at a seeded temp dir instead of app resources.
  skillRegistry?: SkillRegistry
  // Writable personal/imported skill store, injectable so tests can use a temp storage root.
  userSkills?: UserSkillRepository
  // One-shot Claude command runner, injectable so validation tests can inspect the exact auth env.
  executeClaudeProbe?: ExecuteClaudeProbe
  // One-shot managed Claude installer, injectable so tests avoid real network/fs.
  installManagedClaudeImpl?: (
    options: InstallManagedClaudeOptions
  ) => Promise<ManagedInstallOutcome>
  // Same for the managed OpenCode installer.
  installManagedOpencodeImpl?: (
    options: InstallManagedOpencodeOptions
  ) => Promise<ManagedInstallOutcome>
  installManagedCodexImpl?: (
    options: InstallManagedCodexOptions
  ) => Promise<ManagedCodexInstallOutcome>
  codexAuth?: CodexAuthControllerPort
  // Resolves the user's current native/PAC proxy for Codex subscription traffic. Injectable so
  // tests do not depend on the host machine's Electron session configuration.
  resolveCodexProxyEnvironment?: () => Promise<SystemProxyEnvironment | undefined>
  // Encrypted-token controller for claude-isolated; default-constructed against this.storageRoot
  // when omitted. Storage is delegated to the host's SettingsRepository + encrypt/tryDecryptKey
  // pipeline, mirroring how CodexAuthController delegates to openCodexAuthSession.
  claudeIsolatedAuth?: ClaudeIsolatedAuthControllerPort
  // Browser OAuth controller for claude-shared; default-constructed when omitted. Calls
  // `claude auth login --claudeai` to open the browser and stores credentials in ~/.claude.
  claudeSharedAuth?: ClaudeSharedAuthControllerPort
  // Injectable clock and process-CPU source for the legacy key-ref migration. Two clocks are needed there:
  // the wall one says how long the pass took, the CPU one says how much of it the process was actually
  // running. Real record (2026-10-25, packaged build): `encryption-available=22763345ms` next to the
  // watchdog's own `cpuShare 0 / no-cpu-in-process` for the same gap — six hours of "keychain cost"
  // that was a suspended laptop.
  clock?: () => number
  cpuUsage?: () => CpuUsageSample
}

// Orchestrates the settings units (repository + crypto + detect/install + validate) behind one
// object shared by the settings IPC handlers and the ACP runtime. Secrets are decrypted here only
// transiently; nothing that leaves this object (views, spawn config aside) carries plaintext.
class SettingsService {
  private readonly repository: SettingsRepository
  private readonly preferences: SettingsPreferencesModule
  private readonly notebookRuntimeSettings: NotebookRuntimeSettingsModule
  private readonly skills: SkillCatalogModule
  private readonly connectors: ConnectorSettingsModule
  private readonly providers: ProviderAccountsModule
  private readonly runtimeManager: AgentRuntimeManager
  private readonly backendResolver: AgentBackendResolver
  private readonly visionModels: VisionModelOwner
  // One owner for the protection level every surface reports (matrix, run evidence, approval gate).
  private readonly executionProtection: ExecutionProtectionService
  private readonly storageRoot: string
  private readonly userClaudeDir: string
  // Wall clock and process-CPU source for the key-ref migration's attribution (see `SettingsServiceOptions`).
  private readonly clock: () => number
  private readonly cpuUsage: () => CpuUsageSample
  private customServerAuthenticator?: (serverId: string) => Promise<void>
  private customServerAuthenticationCanceller?: (serverId: string) => Promise<void>
  private skillDeletionGuard?: (skillId: string) => Promise<void>
  // Broadcasts blocked-destination approval requests to renderers (wired by the IPC layer).
  onEgressApprovalRequest?: (request: EgressApprovalRequest) => void
  constructor(options: SettingsServiceOptions = {}) {
    this.storageRoot = options.storageRoot ?? resolveStorageRoot()
    this.repository = options.repository ?? new SettingsRepository(this.storageRoot)
    this.clock = options.clock ?? Date.now
    this.cpuUsage = options.cpuUsage ?? ((): CpuUsageSample => process.cpuUsage())
    this.preferences = new SettingsPreferencesModule(this.repository)
    // The protection service reads the egress allowlist and the remote policy back through this
    // service, so the level, the matrix and the settings the user sees can never disagree. The
    // callbacks run after construction, so this is not a construction cycle.
    this.executionProtection = new ExecutionProtectionService({
      readEgress: () => this.getEgress(),
      readRemoteUnprotectedPolicy: async () =>
        (await this.getExecutionProtection())?.remoteUnprotectedPolicy
    })
    this.probeSkillSelection = options.probeSkillSelection ?? createProbeSkillSelection()
    this.notebookRuntimeSettings = new NotebookRuntimeSettingsModule(this.repository)
    this.connectors = new ConnectorSettingsModule(this.repository)
    this.userClaudeDir = options.userClaudeDir ?? getUserClaudeConfigDir()
    const userCodexDir = options.userCodexDir ?? join(homedir(), '.codex')
    this.skills = new SkillCatalogModule({
      repository: this.repository,
      storageRoot: this.storageRoot,
      userClaudeDir: this.userClaudeDir,
      userCodexDir,
      userAgentsDir: options.userAgentsDir ?? join(homedir(), '.agents'),
      skillRegistry: options.skillRegistry ?? new SkillRegistry(),
      userSkills: options.userSkills ?? new UserSkillRepository(this.storageRoot)
    })
    const allocateSettingsIdSequence = createSettingsIdSequence()
    this.runtimeManager = new AgentRuntimeManager({
      repository: this.repository,
      storageRoot: this.storageRoot,
      userClaudeDir: this.userClaudeDir,
      skills: this.skills,
      connectors: this.connectors,
      allocateSettingsIdSequence,
      detectDeps: options.detectDeps,
      opencodeDetectDeps: options.opencodeDetectDeps,
      codexDetectDeps: options.codexDetectDeps,
      codebuddyDetectDeps: options.codebuddyDetectDeps,
      allocateOpenCodeUsagePort: options.allocateOpenCodeUsagePort,
      executeClaudeProbe: options.executeClaudeProbe,
      installManagedClaudeImpl: options.installManagedClaudeImpl,
      installManagedOpencodeImpl: options.installManagedOpencodeImpl,
      installManagedCodexImpl: options.installManagedCodexImpl,
      resolveCodexProxyEnvironment: options.resolveCodexProxyEnvironment
    })
    this.providers = new ProviderAccountsModule({
      repository: this.repository,
      storageRoot: this.storageRoot,
      userClaudeDir: this.userClaudeDir,
      userCodexDir,
      allocateSettingsIdSequence,
      resolveCodexExecutable: (adapterPath, nativePath) =>
        this.runtimeManager.resolveCodexExecutable(adapterPath, nativePath),
      resolveCodexProxyEnvironment: () => this.runtimeManager.resolveCodexProxyEnvironment(),
      runClaudeSubscriptionProbe: (provider, settings) =>
        this.runtimeManager.runClaudeSubscriptionProbe(provider, settings),
      codexAuth: options.codexAuth,
      claudeIsolatedAuth: options.claudeIsolatedAuth,
      claudeSharedAuth: options.claudeSharedAuth
    })
    this.backendResolver = new AgentBackendResolver({
      readSettings: () => this.repository.getSettings(),
      providers: this.providers,
      runtime: this.runtimeManager,
      connectors: this.connectors,
      storageRoot: this.storageRoot,
      userClaudeDir: this.userClaudeDir,
      // Recall recorded as a fact about the notes. Fire-and-forget on purpose: a session must start even if
      // this write cannot land, and a failure is a log line rather than a refusal.
      recordRecall: (noteIds) => {
        void this.repository.markNotesSurfaced(noteIds, Date.now()).catch((error: unknown) => {
          createLogger('memory-recall').warn('could not record the recall', error)
        })
      }
    })
    this.visionModels = createVisionModels(this.repository, this.providers, this.backendResolver)
  }

  // Returns the raw stored settings document (unmasked), for main-process bootstrap needs (e.g. priming
  // the data-root cache) that shouldn't go through the renderer-safe view.
  async getStoredSettings(): Promise<StoredSettings> {
    return this.migrateLegacyKeyRefs(await this.repository.getSettings())
  }

  /**
   * The same document WITHOUT the legacy key-ref migration.
   *
   * The migration is where the OS secret store is touched, and that touch is the largest single cost of a
   * start on this machine: `encryption-available` measured 10,311 / 16,758 / 56,769 ms across three launches
   * while providers and connectors together stayed under 25 ms. Nothing the bootstrap needs — the data root
   * and the child-process proxy runtime — lives in a `keyRef`, so a start has no reason to wait for it.
   *
   * What a caller of this method gives up is named: a legacy key reference is still on disk until
   * {@link warmKeyMigration} finishes, so the first reader that needs a decrypted key must go through
   * `getStoredSettings` (which migrates synchronously) rather than this one.
   */
  async getBootstrapSettings(): Promise<StoredSettings> {
    return this.repository.getSettings()
  }

  /**
   * Runs the deferred migration off the startup path and reports what it cost.
   *
   * Fire-and-forget at startup: a failure here is a slower first key read, never a broken launch, so it is
   * logged as a warning and retried by the next `getStoredSettings` call (which migrates inline).
   */
  async warmKeyMigration(): Promise<void> {
    try {
      const settings = await this.repository.getSettings()
      await this.migrateLegacyKeyRefs(settings)
    } catch (error) {
      createLogger('settings').warn('deferred settings key migration failed', {
        ...diagnosticErrorFields(error)
      })
    }
  }

  // Returns the renderer-safe (masked) snapshot of settings.
  async getSettingsView(): Promise<SettingsSnapshot> {
    const settings = await this.migrateLegacyKeyRefs(await this.repository.getSettings())
    const preferences = toSettingsPreferencesSnapshot(settings)

    return {
      claude: settings.claude ?? {},
      opencode: { resolvedPath: settings.opencodePath, version: settings.opencodeVersion },
      codebuddy: {
        resolvedPath: settings.codebuddyPath,
        version: settings.codebuddyVersion
      },
      // Detection-only in this version: no managed install path, so there is no `hermesManaged` flag.
      hermes: {
        resolvedPath: settings.hermesPath,
        version: settings.hermesVersion
      },
      deepseekHarness: {
        resolvedPath: settings.deepseekHarnessPath,
        version: settings.deepseekHarnessVersion
      },
      codex: {
        resolvedPath: settings.codex?.resolvedPath,
        version: settings.codex?.version,
        nativeVersion: settings.codex?.nativeVersion
      },
      claudeManaged: settings.claude?.resolvedPath
        ? this.runtimeManager.isManagedRuntimePath('claude-code', settings.claude.resolvedPath)
        : false,
      opencodeManaged: settings.opencodePath
        ? this.runtimeManager.isManagedRuntimePath('opencode', settings.opencodePath)
        : false,
      codexManaged: settings.codex?.resolvedPath
        ? this.runtimeManager.isManagedRuntimePath('codex', settings.codex.resolvedPath)
        : false,
      codebuddyManaged: settings.codebuddyPath
        ? this.runtimeManager.isManagedRuntimePath('codebuddy', settings.codebuddyPath)
        : false,
      activeProviderId: settings.activeProviderId,
      claudeSubscriptionProviderId: settings.claudeSubscriptionProviderId,
      activeModel: settings.activeModel,
      visionModel: settings.visionModel,
      scenarioModels: settings.scenarioModels,
      providers: settings.providers.map((provider) =>
        this.providers.toProviderView(
          provider,
          provider.id === settings.activeProviderId ? settings.activeModel : undefined
        )
      ),
      onboardingCompletedAt: preferences.onboardingCompletedAt,
      packageMirror: settings.packageMirror,
      memory: settings.memory,
      reasoningEffort: preferences.reasoningEffort,
      notificationsEnabled: preferences.notificationsEnabled,
      builtinAgent: settings.builtinAgent ?? DEFAULT_BUILTIN_AGENT,
      conversationSkillImportEnabled: preferences.conversationSkillImportEnabled,
      chemistryToolsEnabled: preferences.chemistryToolsEnabled,
      closePreference: preferences.closePreference,
      appIconVariant: preferences.appIconVariant,
      // 导出署名/机构/许可：视图里必须带上，否则渲染进程每次拿到快照都当成「没填」，
      // 界面上就是输入框永远是空的（写进去了，读回来没有）。
      exportAuthor: preferences.exportAuthor,
      exportAuthorKind: preferences.exportAuthorKind,
      exportAffiliation: preferences.exportAffiliation,
      exportLicense: preferences.exportLicense,
      defaultPermissionProfile: preferences.defaultPermissionProfile,
      useIntent: settings.useIntent,
      agentFrameworkId: settings.agentFrameworkId ?? DEFAULT_AGENT_FRAMEWORK_ID,
      agentFrameworks: listAgentFrameworks().map((framework) => ({
        id: framework.id,
        displayName: framework.displayName,
        supportsSkills: framework.supportsSkills,
        supportedApiTypes: [...framework.supportedApiTypes]
      }))
    }
  }

  // Reads the package-mirror configuration, read fresh so callers see the latest saved state.
  // Empty object means public hosts (no override configured).
  async getPackageMirror(): Promise<PackageMirror> {
    return this.notebookRuntimeSettings.getPackageMirror()
  }

  // The persisted notebook runtime selection for a language (managed vs the user's own interpreter),
  // read fresh. undefined means "not chosen" -> the notebook runtime resolves to the managed default.
  async getRuntimeSelection(language: NotebookLanguage): Promise<RuntimeSelection | undefined> {
    return (await this.notebookRuntimeSettings.getSnapshot(language)).runtimeSelection
  }

  // Sets (or clears, when `selection` is null) the persisted runtime choice for a language, returning
  // the resulting per-language selection (undefined once cleared, or when a bad value was dropped).
  // Validation/rejection (bad shape, external R) lives in the repository so it can never be bypassed.
  async setRuntimeSelection(
    language: NotebookLanguage,
    selection: RuntimeSelection | null
  ): Promise<RuntimeSelection | undefined> {
    return this.notebookRuntimeSettings.setRuntimeSelection(language, selection)
  }

  // The persisted v4 environment enablement for a language, read fresh. Always returns a concrete
  // RuntimeEnablement (empty maps when nothing is stored) so callers can index it and apply the
  // provenance default (isEnvEnabled) without a null check.
  async getRuntimeEnablement(language: NotebookLanguage): Promise<RuntimeEnablement> {
    return (await this.notebookRuntimeSettings.getSnapshot(language)).runtimeEnablement
  }

  // Sets one env's explicit enabled override (keyed by envId) for a language, read-modify-write over
  // the per-language RuntimeEnablement, returning the refreshed value. The enabled map records the
  // explicit choice regardless of the provenance default, so it survives re-detection.
  async setEnvironmentEnabled(
    language: NotebookLanguage,
    envId: string,
    enabled: boolean
  ): Promise<RuntimeEnablement> {
    return this.notebookRuntimeSettings.setEnvironmentEnabled(language, envId, enabled)
  }

  // Sets one env's high-risk package-install authorization (keyed by envId) for a language, returning
  // the refreshed enablement. This is the separate opt-in that lets PureScience write packages into an
  // external env; it does not affect whether the env is enabled for execution.
  async setInstallAuthorized(
    language: NotebookLanguage,
    envId: string,
    authorized: boolean
  ): Promise<RuntimeEnablement> {
    return this.notebookRuntimeSettings.setInstallAuthorized(language, envId, authorized)
  }

  // The manual-interpreter catalog for a language (paths added via "Add interpreter…"), for merging
  // into environment discovery. Empty array when none.
  async getManualInterpreters(language: NotebookLanguage): Promise<string[]> {
    return (await this.notebookRuntimeSettings.getSnapshot(language)).manualInterpreters
  }

  // Adds an interpreter path to a language's manual catalog (idempotent), returning the refreshed list.
  async addManualInterpreter(language: NotebookLanguage, path: string): Promise<string[]> {
    return this.notebookRuntimeSettings.addManualInterpreter(language, path)
  }

  // Removes an interpreter path from a language's manual catalog, returning the refreshed list.
  async removeManualInterpreter(language: NotebookLanguage, path: string): Promise<string[]> {
    return this.notebookRuntimeSettings.removeManualInterpreter(language, path)
  }

  // Sets (or clears) the package-mirror configuration and returns the sanitized, persisted value.
  async setPackageMirror(request: SetPackageMirrorRequest): Promise<PackageMirror> {
    return this.notebookRuntimeSettings.setPackageMirror(request)
  }

  // Persists the user's editable memory notes; returns the sanitized, persisted value.
  async setMemory(memory: MemorySettings): Promise<MemorySettings> {
    const persisted = await this.repository.setMemory(memory)
    return persisted.memory ?? { enabled: false, categories: [], notes: [] }
  }

  // Declares the licensed-skill use intent ('commercial' | 'non-commercial').
  async setUseIntent(useIntent: 'commercial' | 'non-commercial'): Promise<SettingsSnapshot> {
    await this.repository.setUseIntent(useIntent)
    return this.getSettingsView()
  }

  // Reads the current memory settings; undefined means memory has never been written.
  async getMemory(): Promise<MemorySettings | undefined> {
    return (await this.repository.getSettings()).memory
  }

  // Agent-facing save: appends a note to the named category. Returns a structured result so the
  // agent can react (e.g. "category not found") without seeing raw settings internals. Honors the
  // master switch: memory off means no new notes are saved, matching the recall contract.
  // `evidence` (optional) records where the fact came from for provenance.
  async saveMemoryNote(
    categoryName: string,
    text: string,
    evidence?: string
  ): Promise<MemoryNoteSaveResult> {
    const settings = await this.repository.getSettings()
    const memory = settings.memory
    if (!memory?.enabled) {
      // Memory is opt-in. Refuse, but hand the agent what it needs to OFFER the fix in one line —
      // a bare {saved:false} used to make a durable fact vanish without the user ever hearing it.
      return {
        saved: false,
        reason: MEMORY_DISABLED_REASON,
        suggest: 'enable-memory',
        userAction:
          'Memory is off, so nothing was saved. Tell the user this looks worth remembering and that ' +
          'memory can be turned on in Settings \u2192 Memory.'
      }
    }
    const category = memory.categories.find(
      (candidate) => candidate.name.toLowerCase() === categoryName.toLowerCase()
    )
    if (!category) {
      return {
        saved: false,
        reason: 'category-not-found',
        suggest: 'name-a-category',
        userAction:
          `No memory category is called "${categoryName}". Offer to create it in Settings \u2192 ` +
          'Memory (or name an existing category) instead of dropping the fact.'
      }
    }
    const now = Date.now()
    const note: MemoryNote = {
      id: `memory-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      categoryId: category.id,
      text,
      createdAt: now,
      updatedAt: now,
      ...(evidence ? { evidence } : {})
    }
    const persisted = await this.repository.setMemory({
      ...memory,
      notes: [...memory.notes, note]
    })
    void persisted
    return { saved: true, categoryId: category.id, noteId: note.id }
  }

  // Unified credential store — renderer-safe views only. Secrets are encrypted at rest
  // (safeStorage via crypto.ts) and never leave main as plaintext; the renderer sees a masked hint.

  // Lists credentials as secret-free views.
  async listCredentials(): Promise<CredentialView[]> {
    const settings = await this.repository.getSettings()
    return (settings.credentials ?? []).map(toCredentialView)
  }

  // Third-party license summaries for the About view; collected from the installed node_modules tree.
  async thirdPartyLicenses(): Promise<ThirdPartyLicenseEntry[]> {
    return collectThirdPartyLicenses()
  }

  // Upserts one credential. `secret` is plaintext from the renderer form; empty means keep the
  // existing secret (edit without retyping). Returns the updated secret-free view.
  async setCredential(request: SetCredentialRequest): Promise<CredentialView> {
    const settings = await this.repository.getSettings()
    const stored = settings.credentials ?? []
    const now = Date.now()
    const existing = request.id
      ? stored.find((candidate) => candidate.id === request.id)
      : undefined

    const hasNewSecret = request.secret !== undefined && request.secret.trim().length > 0
    const newSecret = hasNewSecret ? (request.secret as string).trim() : undefined
    const secretRef = newSecret !== undefined ? encryptKey(newSecret) : existing?.secretRef
    const hint = newSecret !== undefined ? maskKey(newSecret) : existing?.hint

    const name =
      request.name?.trim() ||
      existing?.name ||
      CREDENTIAL_SERVICE_LABELS[request.serviceId] ||
      request.serviceId

    const entry: StoredCredential = existing
      ? {
          ...existing,
          name,
          ...(request.username !== undefined
            ? { username: request.username.trim() || undefined }
            : {}),
          ...(secretRef !== undefined ? { secretRef } : {}),
          ...(hint !== undefined ? { hint } : {}),
          updatedAt: now
        }
      : {
          id: request.id ?? `cred-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          serviceId: request.serviceId,
          name,
          ...(request.username?.trim() ? { username: request.username.trim() } : {}),
          ...(secretRef !== undefined ? { secretRef } : {}),
          ...(hint !== undefined ? { hint } : {}),
          createdAt: now,
          updatedAt: now
        }

    const next = existing
      ? stored.map((candidate) => (candidate.id === entry.id ? entry : candidate))
      : [...stored, entry]
    await this.repository.setCredentials(next)
    return toCredentialView(entry)
  }

  // Removes a credential by id. Returns the updated list.
  async deleteCredential(id: string): Promise<CredentialView[]> {
    const settings = await this.repository.getSettings()
    const next = (settings.credentials ?? []).filter((candidate) => candidate.id !== id)
    await this.repository.setCredentials(next)
    return next.map(toCredentialView)
  }

  // Validates a credential against its service. `secret` is optional: empty means test the stored
  // secret, so the panel can verify an existing credential without the user retyping it.
  async testCredential(id: string, secret?: string): Promise<CredentialTestResult> {
    const settings = await this.repository.getSettings()
    const entry = (settings.credentials ?? []).find((candidate) => candidate.id === id)
    if (!entry) return { ok: false, message: 'not-found' }

    const plaintext = secret?.trim() || tryDecryptKey(entry.secretRef)
    if (!plaintext) return { ok: false, message: 'no-secret' }

    return testCredentialSecret(entry.serviceId, plaintext)
  }

  // Reads the persisted network egress allowlist settings.
  async getEgress(): Promise<EgressSettings | undefined> {
    return (await this.repository.getSettings()).egress
  }

  // Reads the persisted execution-protection preferences (undefined = defaults: ask explicitly,
  // never let a remembered approval cover an unprotected remote run).
  async getExecutionProtection(): Promise<ExecutionProtectionSettings | undefined> {
    return (await this.repository.getSettings()).executionProtection
  }

  // Reads the persisted child-process proxy settings (undefined = follow system).
  async getProxy(): Promise<ProxySettings | undefined> {
    return (await this.repository.getSettings()).proxy
  }

  // Persists the child-process proxy settings and applies them to the runtime so
  // subsequently spawned kernels/shells pick up the new route immediately.
  async setProxy(proxy: ProxySettings): Promise<ProxySettings | undefined> {
    const persisted = await this.repository.setProxy(proxy)
    applyProxySettings(persisted.proxy)
    // Both routes, not just the child-process one: without this the app could be configured with a proxy and
    // still fail its own 299 MB weight download with a bare `fetch failed` (see net/proxy-runtime).
    void applyProxySession(persisted.proxy).then((problem) => {
      if (problem) console.warn(`[proxy] could not apply the session proxy: ${problem}`)
    })
    return persisted.proxy
  }

  // Re-applies the persisted child-process network controls (egress allowlist +
  // manual proxy) at startup. Spawn sites read runtime module state, so without this
  // a restart would silently drop restrictions/route until the next settings edit.
  // Never allowed to block startup: a proxy bind failure is logged and ignored here —
  // the next settings edit re-applies and surfaces it.
  async hydrateChildProxyRuntime(stored: StoredSettings): Promise<void> {
    try {
      await applyEgressSettings(
        stored.egress,
        this.egressRuntimeOptions(),
        mirrorEgressHosts(stored.packageMirror)
      )
    } catch {
      // Ignore: startup continues; the egress runtime is re-applied on the next edit.
    }
    applyProxySettings(stored.proxy)
    void applyProxySession(stored.proxy)
  }

  // Reads the persisted per-scenario model overrides (undefined = every scenario inherits the
  // active model).
  async getScenarioModels(): Promise<ScenarioModels | undefined> {
    return (await this.repository.getSettings()).scenarioModels
  }

  // Merges one scenario override (undefined clears it back to "same as the active model") and
  // returns the refreshed settings snapshot, mirroring the Vision model write path. Validates the
  // target provider still exists so a stale override cannot silently pin a removed account's model.
  async setScenarioModel(request: SetScenarioModelRequest): Promise<SettingsSnapshot> {
    const { scenario, configuration } = request
    const settings = await this.repository.getSettings()
    if (configuration) {
      const provider = settings.providers.find((entry) => entry.id === configuration.providerId)
      if (!provider) {
        throw new Error(
          'The selected scenario model is no longer available. Refresh the model catalog.'
        )
      }
    }
    const next: ScenarioModels = { ...(settings.scenarioModels ?? {}) }
    if (configuration) {
      next[scenario] = configuration
    } else {
      delete next[scenario]
    }
    await this.repository.setScenarioModels(next)
    return this.getSettingsView()
  }

  // Reads the persisted update auto-apply opt-in (absent = false = the user applies manually).
  async getAutoApply(): Promise<boolean> {
    return (await this.repository.getSettings()).autoApplyUpdate === true
  }

  // Persists the update auto-apply opt-in and returns the effective boolean. Called from the
  // Settings → General toggle; the update flow re-reads it before deciding to auto-restart.
  async setAutoApply(enabled: boolean): Promise<boolean> {
    await this.repository.setAutoApplyUpdate(enabled)
    return enabled
  }

  // Persists the network egress allowlist and applies it to the child-process proxy runtime, so a
  // settings change takes effect for subsequently spawned kernels/shells immediately.
  async setEgress(egress: EgressSettings): Promise<EgressSettings> {
    const persisted = await this.repository.setEgress(egress)
    await applyEgressSettings(
      persisted.egress,
      this.egressRuntimeOptions(),
      mirrorEgressHosts(persisted.packageMirror)
    )
    return persisted.egress ?? { enabled: false, groups: {}, customDomains: [] }
  }

  // Persists the execution-protection preferences. No runtime to re-apply: the value is read fresh
  // by every approval decision and every matrix query, so the next run already sees it.
  async setExecutionProtection(
    protection: ExecutionProtectionSettings
  ): Promise<ExecutionProtectionSettings> {
    const persisted = await this.repository.setExecutionProtection(protection)
    return persisted.executionProtection ?? { ...DEFAULT_EXECUTION_PROTECTION_SETTINGS }
  }

  // The per-function model overrides as stored. An absent slot means "use the built-in path", which is why
  // this returns a map rather than an optional value: the caller asks a function, not the map.
  async getFunctionModels(): Promise<FunctionModels> {
    return (await this.repository.getSettings()).functionModels ?? {}
  }

  // Persists them and returns what is stored now, so a caller never renders a value that predates its write.
  async setFunctionModels(functionModels: FunctionModels): Promise<FunctionModels> {
    const persisted = await this.repository.setFunctionModels(functionModels)

    return persisted.functionModels ?? {}
  }

  // What a function will actually use: the model it is pointed at, or its built-in path, plus the named
  // reasons an override on record is not being used. The provider facts come from the same view the model
  // pickers use, so a slot can never claim a provider the pickers have already ruled out.
  async resolveFunctionModel(functionId: FunctionModelId): Promise<FunctionModelResolution> {
    return resolveFunctionModelFromFacts({
      functionId,
      stored: await this.getFunctionModels(),
      providers: (await this.getSettingsView()).providers.map((provider) => ({
        id: provider.id,
        hasCredentials: provider.hasKey && !provider.needsKey,
        models: provider.models,
        validationFailed: providerValidationFailed(provider)
      }))
    })
  }

  // One real round trip to the model a function is pointed at, with the measured cost of that trip. This is
  // the only place in the app that spends a token just to find out whether a configuration works, which is
  // why the result carries the measurement and every failure names itself.
  private readonly probeSkillSelection: (
    target: ResponsesBridgeTarget,
    catalog: ResponsesBridgeSkillCandidate[]
  ) => Promise<ResponsesBridgeSkillInput[]>

  // Runs ONE skill-selection call right now, through the same branch a turn uses, and reports what
  // happened. Two reasons it exists: the settings row can answer "is my configured model actually used"
  // without waiting for a turn, and on a session whose framework never makes this call at all (it lives on
  // the bridged path) this is the only way to exercise it.
  async probeFunctionModel(functionId: FunctionModelId): Promise<FunctionModelProbeResult> {
    const catalog = await this.probeSkillCandidates()
    const { value, selection } = await runFunctionModelSkillSelection({
      functionId,
      host: {
        resolveFunctionModelTarget: (id) => this.resolveFunctionModelTarget(id),
        recordFunctionModelEvent: (event) => this.recordFunctionModelEvent(event)
      },
      // The built-in path keeps a turn alive; outside a turn it has nothing to select with, and saying so
      // with an empty list beats inventing a selection.
      builtIn: async () => [],
      runWithModel: (target) => this.probeSkillSelection(target, catalog),
      classifyRunFailure: (error) =>
        error instanceof Error && error.message === 'probe-not-attempted'
          ? 'call-not-attempted'
          : 'call-failed'
    })

    return { ...selection, selectedSkillIds: value.map((entry) => entry.name) }
  }

  // A turn's catalog comes from the framework's materialized skill root. Without one (codex not installed,
  // nothing materialized yet) the probe still needs a non-empty catalog: the narrow call picks by name, and
  // an empty catalog makes the bridge answer WITHOUT EVER CALLING the model — the one shape the probe must
  // never report as "the model answered".
  private async probeSkillCandidates(): Promise<ResponsesBridgeSkillCandidate[]> {
    const materialized = await this.codexSkillCatalog(codexStorageDir(this.storageRoot))
    if (materialized.length > 0) return materialized

    // Fall back to the app's own catalog with each skill's own name and path: identities are real even
    // when no root has been materialized for a framework that is not installed.
    const skills = await this.skills.listSkills()

    return skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      // The candidate's `path` is how the caller names a chosen skill back; nothing is loaded from it during
      // a probe, so the skill's own id is the honest value here rather than a materialized path that may not
      // exist for a framework that was never installed.
      path: skill.id
    }))
  }

  async detectFunctionModel(functionId: FunctionModelId): Promise<FunctionModelDetection> {
    const { resolution, target } = await this.resolveFunctionModelTarget(functionId)
    if (!resolution.override || !target) {
      return { ok: false, elapsedMs: 0, reason: resolution.unusable[0] ?? 'not-configured' }
    }

    const outcome = await detectFunctionModelTarget({
      target: {
        baseUrl: target.baseUrl,
        ...(target.key ? { key: target.key } : {}),
        model: resolution.override.model
      }
    })

    return { ...outcome, providerId: resolution.override.providerId }
  }

  // The availability matrix as the settings surface reads it: the targets that can withhold a skill, the
  // skills with their always-on flag, and what the global setting already withholds.
  async getSkillAvailabilityView(): Promise<SkillAvailabilityView> {
    const [skills, settings, alwaysOn] = await Promise.all([
      this.skills.listSkills(),
      this.repository.getSettings(),
      this.skills.alwaysOnSkillIds()
    ])

    return {
      targets: SKILL_AVAILABILITY_TARGET_IDS.map((id) => ({
        id,
        skillIds: settings.skillAvailability?.[id]?.disabledSkillIds ?? []
      })),
      skills: skills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        alwaysOn: alwaysOn.has(skill.id)
      })),
      globallyDisabledSkillIds: settings.disabledSkillIds ?? []
    }
  }

  // Withholds skills from ONE target. The target must be one this build can act on, and the always-on skills
  // are dropped here as well as at the materialization point: a write path that accepted them would let the
  // gate be bypassed through the UI even though every reader honours it.
  async setSkillAvailabilityForTarget(
    targetId: string,
    disabledSkillIds: readonly string[]
  ): Promise<SkillAvailabilityView> {
    if (!isSkillAvailabilityTargetId(targetId)) {
      throw new Error(`Unknown skill availability target: ${targetId}`)
    }
    const [current, alwaysOn] = await Promise.all([
      this.repository.getSettings(),
      this.skills.alwaysOnSkillIds()
    ])
    const kept = disabledSkillIds.filter(
      (id) => typeof id === 'string' && id !== '' && !alwaysOn.has(id)
    )
    const next = { ...(current.skillAvailability ?? {}) }
    if (kept.length === 0) delete next[targetId]
    else next[targetId] = { disabledSkillIds: [...new Set(kept)] }

    await this.repository.setSkillAvailability(next)

    return this.getSkillAvailabilityView()
  }

  // Writes one entry to the function-model trail. The trail is the answer to "why did this run not use the
  // model I configured", so the write is best-effort by design: losing a diagnostic entry must never be the
  // reason a turn fails.
  recordFunctionModelEvent(event: Omit<FunctionModelEvent, 'at'> & { at?: number }): void {
    appendFunctionModelEvent(this.storageRoot, event)
  }

  // The recorded trail, newest last (the settings surface reads it).
  getFunctionModelEvents(): FunctionModelEvent[] {
    return readFunctionModelEvents(this.storageRoot)
  }

  // The model a function will actually call, resolved down to a usable endpoint — or nothing, in which case
  // the built-in path runs. The settings row and this resolution read the same facts, so a row that says
  // "using X" and a call that uses X cannot disagree about which service answered.
  async resolveFunctionModelTarget(functionId: FunctionModelId): Promise<{
    resolution: FunctionModelResolution
    target?: ResponsesBridgeTarget
  }> {
    const resolution = await this.resolveFunctionModel(functionId)
    if (!resolution.override) return { resolution }

    const stored = (await this.repository.getSettings()).providers.find(
      (provider) => provider.id === resolution.override?.providerId
    )
    if (!stored) return { resolution }

    const resolved = this.providers.resolveProvider(stored, resolution.override.model)
    const baseUrl = resolved.openaiBaseUrl ?? resolved.baseUrl
    if (!baseUrl) return { resolution }

    return {
      resolution,
      target: {
        baseUrl,
        ...(resolved.key ? { key: resolved.key } : {}),
        model: resolution.override.model
      }
    }
  }

  /**
   * The OpenAI-compatible chat target an auxiliary main-process call uses (the PDF translation tool): the
   * provider and model the user is actually running, resolved to an exact `/chat/completions` endpoint plus
   * the key. Undefined — never a guessed default — when no provider or model is configured, so the caller
   * reports a named failure instead of calling a made-up endpoint.
   */
  // Read fresh per turn so a toggle takes effect on the next prompt, not after a restart.
  async getBuiltinAgentPreference(): Promise<BuiltinAgentPreference> {
    return (await this.preferences.getSnapshot()).builtinAgent
  }

  async resolveAuxiliaryChatTarget(): Promise<
    { url: string; model: string; key?: string; providerName?: string } | undefined
  > {
    const settings = await this.repository.getSettings()
    const providerId = settings.activeProviderId
    if (!providerId) return undefined

    const stored = settings.providers.find((provider) => provider.id === providerId)
    if (!stored) return undefined

    // The model the active selection actually resolves to (same resolver the runtime uses), never a
    // hand-picked fallback: a translation must name the model that answered it.
    const model = this.providers.resolveActiveModel(stored, settings.activeModel)
    if (!model) return undefined

    const resolved = this.providers.resolveProvider(stored, model)
    const url = openAiChatCompletionsUrl(resolved)
    if (!url) return undefined

    // The provider's own name travels with the target: a failed call has to name the service that answered
    // HTTP 400, not the built-in runtime. Measured 2026-12-27: session 1a6b1d5d failed with
    // "PureBio-agent answered HTTP 400", which reads as the app's own agent loop being broken.
    const providerName = stored.name.trim()
    return {
      url,
      model,
      ...(providerName ? { providerName } : {}),
      ...(resolved.key ? { key: resolved.key } : {})
    }
  }

  /**
   * The chat target the Vision Critic uses (S6.2): the provider+model the user saved as the Vision
   * model relay, resolved to an exact OpenAI-compatible `/chat/completions` URL plus the key. Undefined
   * when no Vision model is saved or its provider is unusable — never a guessed default, so the critic
   * reports "no vision model configured" instead of calling something invented.
   */
  async resolveVisionChatTarget(): Promise<
    { url: string; model: string; key?: string; providerName?: string } | undefined
  > {
    const settings = await this.repository.getSettings()
    const configuration = settings.visionModel
    if (!configuration) return undefined
    const stored = settings.providers.find((entry) => entry.id === configuration.providerId)
    if (!stored || providerValidationFailed(stored)) return undefined

    const resolved = this.providers.resolveProvider(stored, configuration.model)
    const url = openAiChatCompletionsUrl(resolved)
    if (!url) return undefined

    const providerName = stored.name.trim()
    return {
      url,
      model: configuration.model,
      ...(providerName ? { providerName } : {}),
      ...(resolved.key ? { key: resolved.key } : {})
    }
  }

  /**
   * The images endpoint an app-side generation call should use: the active provider's base URL plus the
   * decrypted key. No model is chosen here — image models are not chat models, and guessing one would
   * send a name the endpoint does not serve.
   */
  async resolveImageGenerationTarget(): Promise<{ url: string; key?: string } | undefined> {
    const settings = await this.repository.getSettings()
    const providerId = settings.activeProviderId
    if (!providerId) return undefined

    const stored = settings.providers.find((provider) => provider.id === providerId)
    if (!stored) return undefined

    const model = this.providers.resolveActiveModel(stored, settings.activeModel)
    const resolved = this.providers.resolveProvider(stored, model)
    const baseUrl = (resolved.openaiBaseUrl ?? resolved.baseUrl)?.replace(/\/+$/, '')
    if (!baseUrl) return undefined

    return {
      url: /\/images\/generations$/.test(baseUrl) ? baseUrl : `${baseUrl}/images/generations`,
      ...(resolved.key ? { key: resolved.key } : {})
    }
  }

  // The protection level a surface will run at, resolved from live capability plus settings. Used by
  // the notebook runtime to stamp run evidence, so the level a user reads here is the level a run
  // recorded.
  async resolveExecutionProtection(
    surface: ExecutionSurface,
    remote?: RemoteExecutionTarget
  ): Promise<ExecutionProtectionSnapshot> {
    return this.executionProtection.snapshot(surface, remote)
  }

  // The queryable protection matrix: platform × execution surface × current level, each row carrying
  // the layers actually applied, the named gaps, and (in the panel) the repair step for each gap.
  async getExecutionProtectionMatrix(): Promise<ExecutionProtectionMatrix> {
    return this.executionProtection.matrix()
  }

  // Changes how remote execution without any isolation is treated, and returns the freshly resolved
  // matrix so the caller never renders a level that predates its own change.
  async setRemoteUnprotectedPolicy(
    policy: RemoteUnprotectedExecutionPolicy
  ): Promise<ExecutionProtectionCommandResult> {
    await this.setExecutionProtection({ remoteUnprotectedPolicy: policy })
    return { matrix: await this.getExecutionProtectionMatrix() }
  }

  // Settles a suspended egress approval from the in-conversation card (deny / allow once /
  // allow always). Exposed through the application command registry so the web surface and the
  // preload bridge share one entry point.
  async respondEgressApproval(requestId: string, decision: EgressApprovalDecision): Promise<void> {
    await respondToEgressApproval(requestId, decision)
  }

  // Wires conversation approval for blocked egress destinations: broadcast the request to
  // renderers and persist allow_always hosts back into the customDomains list.
  private egressRuntimeOptions(): {
    onApprovalRequest: (request: EgressApprovalRequest) => void
    persistCustomDomain: (host: string) => Promise<void>
  } {
    return {
      onApprovalRequest: (request) => this.onEgressApprovalRequest?.(request),
      persistCustomDomain: async (host) => {
        const current = (await this.repository.getSettings()).egress
        const customDomains = current?.customDomains ?? []
        if (!customDomains.includes(host)) {
          await this.setEgress({
            enabled: current?.enabled ?? true,
            groups: current?.groups ?? {},
            customDomains: [...customDomains, host]
          })
        }
      }
    }
  }

  // Lists configured external compute endpoints (Modal / NVIDIA NIM).
  async listExternalComputeEndpoints(): Promise<ExternalComputeEndpoint[]> {
    return (await this.repository.getSettings()).externalComputeEndpoints ?? []
  }

  // Upserts an external compute endpoint. `id` absent → create with a generated providerId.
  async setExternalComputeEndpoint(
    request: CreateExternalComputeEndpointRequest
  ): Promise<ExternalComputeEndpoint[]> {
    const settings = await this.repository.getSettings()
    const endpoints = settings.externalComputeEndpoints ?? []
    const now = Date.now()
    const existing = request.alias
      ? endpoints.find(
          (candidate) =>
            candidate.providerId === externalComputeProviderId(request.kind, request.alias)
        )
      : undefined

    const endpoint: ExternalComputeEndpoint = existing
      ? {
          ...existing,
          displayName: request.displayName?.trim() || existing.displayName,
          credentialId: request.credentialId,
          ...(request.baseUrl !== undefined
            ? { baseUrl: request.baseUrl.trim() || undefined }
            : {}),
          ...(request.modelName !== undefined
            ? { modelName: request.modelName.trim() || undefined }
            : {}),
          ...(request.image !== undefined ? { image: request.image.trim() || undefined } : {}),
          updatedAt: now
        }
      : {
          id: `ext-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          providerId: externalComputeProviderId(request.kind, request.alias),
          kind: request.kind,
          displayName: request.displayName?.trim() || request.alias,
          credentialId: request.credentialId,
          ...(request.baseUrl?.trim() ? { baseUrl: request.baseUrl.trim() } : {}),
          ...(request.modelName?.trim() ? { modelName: request.modelName.trim() } : {}),
          ...(request.image?.trim() ? { image: request.image.trim() } : {}),
          detailsDoc: request.detailsDoc ?? '',
          detailsUpdatedAt: undefined,
          createdAt: now,
          updatedAt: now
        }

    const next = existing
      ? endpoints.map((candidate) => (candidate.id === endpoint.id ? endpoint : candidate))
      : [...endpoints, endpoint]
    await this.repository.setExternalComputeEndpoints(next)
    return next
  }

  // Removes an external compute endpoint by providerId.
  async deleteExternalComputeEndpoint(providerId: string): Promise<ExternalComputeEndpoint[]> {
    const settings = await this.repository.getSettings()
    const next = (settings.externalComputeEndpoints ?? []).filter(
      (candidate) => candidate.providerId !== providerId
    )
    await this.repository.setExternalComputeEndpoints(next)
    return next
  }

  private async migrateLegacyKeyRefs(settings: StoredSettings): Promise<StoredSettings> {
    // The startup step that reads settings was logged at **10,311 ms** on a real machine (2026-10-24,
    // `compose step slow { step: 'read-stored-settings' }`), and file read + JSON.parse cannot be the cost
    // of a settings document. This function is the only part of that step that touches the OS secret store,
    // so each phase is timed and named: "read-stored-settings took 10 s" cannot be acted on, "keychain
    // availability took 9.8 s" can. Nothing here changes behaviour — only where the number is attributed.
    //
    // Every phase now also records the process CPU it consumed, because the wall clock alone produced a
    // reading that was not about us at all: the same log has `encryption-available=22763345ms` and, a
    // millisecond later, the watchdog's `windowMs 22763558 / cpuMs 287 / cpuShare 0 /
    // attribution no-cpu-in-process` for that exact gap (2026-10-25, packaged build). Six hours of
    // "keychain cost" that was a suspended laptop — and it would have sent the next investigation to the
    // secret store. A phase that spent no CPU here says so instead of reporting the wall time as work.
    const phases: Record<string, PhaseTiming> = {}
    const startedAt = this.clock()
    const cpuStartedAt = this.cpuUsage()
    const measure = async <T>(name: string, run: () => Promise<T> | T): Promise<T> => {
      const phaseStartedAt = this.clock()
      const phaseCpuStartedAt = this.cpuUsage()
      try {
        return await run()
      } finally {
        const ms = Math.max(0, this.clock() - phaseStartedAt)
        const cpuMs = cpuMillisecondsBetween(phaseCpuStartedAt, this.cpuUsage())
        phases[name] = { ms, attribution: attributionForWindow(cpuMs, ms) }
      }
    }

    // Ask the OS secret store only when this document actually has something to migrate. The keychain
    // round-trip is the dominant cost of this function (measured 10,311 / 16,758 / 56,769 / 635,082 ms),
    // and "are there `plain:` references?" is answered by the document itself — on every launch after the
    // one that migrated them, this pass now touches nothing.
    if (!hasLegacyKeyRefs(settings)) {
      this.logKeyMigration(startedAt, cpuStartedAt, phases, 'unchanged')
      return settings
    }

    const encryptionAvailable = await measure('encryption-available', () => isEncryptionAvailable())
    if (!encryptionAvailable) {
      this.logKeyMigration(startedAt, cpuStartedAt, phases, 'encryption-unavailable')
      return settings
    }

    let changed = await measure('providers', () =>
      this.providers.migrateLegacyKeyRefs(settings.providers)
    )
    changed =
      (await measure('connectors', () =>
        this.connectors.migrateLegacyNcbiKeyRef(settings.connectors)
      )) || changed

    if (!changed) {
      this.logKeyMigration(startedAt, cpuStartedAt, phases, 'unchanged')
      return settings
    }
    const reloaded = await measure('reload', () => this.repository.getSettings())
    this.logKeyMigration(startedAt, cpuStartedAt, phases, 'migrated')
    return reloaded
  }

  // One line, and only when the pass is worth attributing: a healthy read stays silent, exactly like the
  // preflight and compose recorders.
  private logKeyMigration(
    startedAt: number,
    cpuStartedAt: CpuUsageSample,
    phases: Record<string, PhaseTiming>,
    outcome: 'migrated' | 'unchanged' | 'encryption-unavailable'
  ): void {
    const totalMs = Math.max(0, this.clock() - startedAt)
    if (totalMs < SETTINGS_KEY_MIGRATION_SLOW_MS) return
    const cpuMs = cpuMillisecondsBetween(cpuStartedAt, this.cpuUsage())
    const cpuShare = cpuShareOf(cpuMs, totalMs)
    createLogger('settings').warn('settings key migration was slow', {
      totalMs,
      // The other half of the same window: a pass whose processes were barely running is named, not just
      // timed. Both numbers are needed — `totalMs` alone is what produced a six-hour "keychain" claim.
      cpuMs,
      cpuShare: Number(cpuShare.toFixed(3)),
      attribution: attributionForWindow(cpuMs, totalMs),
      // The named reason a verdict was withheld, when the counter ran past the window's own length.
      ...(cpuExceedsWindow(cpuMs, totalMs) ? { cpuExceedsWindow: true as const } : {}),
      // Present only when the loop was actually held inside this pass: the six-hour `keychain` claim that
      // started this line was a suspended process, and the split is what says so in one field.
      ...heldSplitFields(startedAt, totalMs),
      outcome,
      // The phases that ran, largest first, in the same `name=12ms` shape the compose recorder prints, with
      // `(no-cpu)` on a phase whose wall time was not work.
      phases: Object.entries(phases)
        .sort(([, left], [, right]) => right.ms - left.ms)
        .map(([name, phase]) => `${name}=${phase.ms}ms${attributionSuffix(phase.attribution)}`)
        .join(',')
    })
  }

  // Selects the agent backend to drive; the caller reconnects so the choice applies to the next spawn.
  async setAgentFramework(id: AgentFrameworkId): Promise<SettingsSnapshot> {
    await this.repository.setAgentFramework(id)

    return this.getSettingsView()
  }

  // Validates + persists the optional Vision model relay target; undefined disables the relay.
  // Returns the refreshed snapshot for the renderer.
  async setVisionModel(
    configuration: VisionModelConfiguration | undefined
  ): Promise<SettingsSnapshot> {
    await this.visionModels.set(configuration)

    return this.getSettingsView()
  }

  // Resolves the persisted Vision model into an explicit backend target for the image relay, or
  // undefined when the relay is disabled. Throws when the persisted target is no longer usable.
  async getVisionModelTarget(): Promise<ExplicitAgentBackendTarget | undefined> {
    return this.visionModels.admit()
  }

  // Sets the reasoning-effort preference. Where the framework supports it the caller applies the
  // level live over ACP (otherwise it reconnects); the persisted value drives the next spawn.
  async setReasoningEffort(effort: ReasoningEffort): Promise<SettingsSnapshot> {
    await this.preferences.setReasoningEffort(effort)

    return this.getSettingsView()
  }

  // Projects one of the app's five stable user-intent slots through the active model's static effort
  // profile. This is intentionally async only because settings are read from disk; capability lookup
  // is synchronous and never performs provider discovery or a network request.
  async resolveActiveReasoningEffort(intent: ReasoningEffort): Promise<ResolvedReasoningEffort> {
    return this.backendResolver.resolveActiveReasoningEffort(intent)
  }

  async resolveActiveModelChangeTarget(): Promise<AgentModelChangeTarget | undefined> {
    return this.backendResolver.resolveActiveModelChangeTarget()
  }

  // Whether desktop notifications for finished/failed agent tasks are on, read fresh so the
  // notification path sees a toggle change immediately (no restart, no cached copy to go stale).
  async getNotificationsEnabled(): Promise<boolean> {
    return (await this.preferences.getSnapshot()).notificationsEnabled
  }

  // Sets the desktop-notification preference and returns the refreshed snapshot for the renderer.
  async setBuiltinAgent(request: SetBuiltinAgentRequest): Promise<SettingsSnapshot> {
    const current = await this.preferences.getSnapshot()
    const next: BuiltinAgentPreference = {
      enabled: request.enabled,
      percent: request.percent ?? current.builtinAgent.percent
    }
    await this.repository.setBuiltinAgent(next)

    return this.getSettingsView()
  }

  async setNotificationsEnabled(enabled: boolean): Promise<SettingsSnapshot> {
    await this.preferences.setNotificationsEnabled(enabled)

    return this.getSettingsView()
  }

  // Read fresh for every agent-session MCP build so disabling the feature removes the server and its
  // prompt guidance after the settings-triggered reconnect without restarting the app.
  async getConversationSkillImportEnabled(): Promise<boolean> {
    return (await this.preferences.getSnapshot()).conversationSkillImportEnabled
  }

  async setConversationSkillImportEnabled(enabled: boolean): Promise<SettingsSnapshot> {
    await this.preferences.setConversationSkillImportEnabled(enabled)

    return this.getSettingsView()
  }

  // Read by the runtime composition when a generation is created; the toggle also writes the
  // in-memory switch, so this is the cold-start path (app launch, runtime rebuild after a crash).
  async getChemistryToolsEnabled(): Promise<boolean> {
    return (await this.preferences.getSnapshot()).chemistryToolsEnabled
  }

  async setChemistryToolsEnabled(enabled: boolean): Promise<SettingsSnapshot> {
    await this.preferences.setChemistryToolsEnabled(enabled)

    return this.getSettingsView()
  }

  async getClosePreference(): Promise<CloseActionPreference | undefined> {
    return (await this.preferences.getSnapshot()).closePreference
  }

  async setClosePreference(
    preference: CloseActionPreference | undefined
  ): Promise<SettingsSnapshot> {
    await this.preferences.setClosePreference(preference)

    return this.getSettingsView()
  }

  // The selected app-icon look, read fresh so the startup apply reflects the latest saved choice.
  async getAppIconVariant(): Promise<AppIconVariant> {
    return (await this.preferences.getSnapshot()).appIconVariant
  }

  // Persists the app-icon look; the caller applies it live to the window and dock/taskbar.
  async setAppIconVariant(variant: AppIconVariant): Promise<SettingsSnapshot> {
    await this.preferences.setAppIconVariant(variant)

    return this.getSettingsView()
  }

  // The interface language the renderer last reported, read fresh so a delivery written with no window
  // open still speaks the reader's language.
  async getUiLanguage(): Promise<string | undefined> {
    return (await this.preferences.getSnapshot()).uiLanguage
  }

  // Persists the reported interface language; the renderer keeps showing it (this only records it).
  async setExportAuthor(
    author: string | undefined,
    kind?: ExportAuthorKind,
    affiliation?: string
  ): Promise<SettingsSnapshot> {
    await this.preferences.setExportAuthor(author, kind, affiliation)
    return this.getSettingsView()
  }

  async setExportLicense(license: string | undefined): Promise<SettingsSnapshot> {
    await this.preferences.setExportLicense(license)
    return this.getSettingsView()
  }

  async setUiLanguage(language: string): Promise<SettingsSnapshot> {
    await this.preferences.setUiLanguage(language)

    return this.getSettingsView()
  }

  async setDefaultPermissionProfile(profile: PermissionProfileId): Promise<SettingsSnapshot> {
    await this.preferences.setDefaultPermissionProfile(profile)

    return this.getSettingsView()
  }

  // Detects the opencode executable and persists its path, mirroring detectClaude. Returns the refreshed
  // snapshot so the settings card reflects the result.
  async detectOpencode(): Promise<SettingsSnapshot> {
    await this.runtimeManager.detectOpencode()
    return this.getSettingsView()
  }

  async detectCodex(): Promise<SettingsSnapshot> {
    await this.runtimeManager.detectCodex()
    return this.getSettingsView()
  }

  async detectHermes(): Promise<SettingsSnapshot> {
    await this.runtimeManager.detectHermes()
    return this.getSettingsView()
  }

  async detectDeepSeekHarness(): Promise<SettingsSnapshot> {
    await this.runtimeManager.detectDeepSeekHarness()
    return this.getSettingsView()
  }

  async detectCodebuddy(): Promise<SettingsSnapshot> {
    await this.runtimeManager.detectCodebuddy()
    return this.getSettingsView()
  }

  // Compatibility facade: Skill state and filesystem rules live in SkillCatalogModule.
  async listSkills(): Promise<SkillView[]> {
    return this.skills.listSkills()
  }

  // Reuse ranking for the Skill panel. Reads only what the app itself captured (the PostToolUse hook in
  // the app-owned claude config dir), so a provider that reports no skill names cannot make this empty by
  // accident - it is empty only when nothing has been loaded yet. Captures start with the version that
  // installed the hook; sessions before it carry no names and are reported as such by the panel.
  async skillReuse(): Promise<SkillPayoff[]> {
    return readSkillUsageLedger(getAppClaudeConfigDir(this.storageRoot))
  }

  async buildSkillExport(id: string): Promise<SkillExportArchive> {
    return this.skills.buildSkillExport(id)
  }

  // Specialist scopes intentionally see the installed catalog irrespective of Main Agent toggles.
  // The result is rebuilt for every caller so future imports and removals take effect on the next turn.
  async listSpecialistSkillCatalog(): Promise<
    Array<{
      id: string
      frameworkName: string
      displayName: string
      source: SkillSource
      mainEnabled: boolean
      available: boolean
      compatibility?: string
    }>
  > {
    return this.skills.listSpecialistSkillCatalog()
  }

  // Returns the mcp-<id> skill names for connectors provisioned at the Main Agent level (enabled
  // bundled connectors + enabled custom MCP servers). Specialist sessions merge these into their
  // skill whitelist so the agent can discover connector tools; the per-call ConnectorService gate
  // still enforces the specialist's own connector access config.
  async provisionedConnectorSkillNames(): Promise<string[]> {
    return this.connectors.provisionedConnectorSkillNames()
  }

  setMaterializedCustomSkillNamesProvider(provider: () => readonly string[]): void {
    this.connectors.setMaterializedCustomSkillNamesProvider(provider)
  }

  // IC19: pass the live MCP tool-list provider through to the Connector module (see its own comment).
  setCustomServerToolsProvider(
    provider: (server: StoredCustomMcpServer) => Promise<McpClientManagerTool[]>
  ): void {
    this.connectors.setCustomServerToolsProvider(provider)
  }

  // IC21: pass the sign-out provider through to the Connector module (see its own comment).
  setCustomServerSignOutProvider(provider: (serverId: string) => Promise<void>): void {
    this.connectors.setCustomServerSignOutProvider(provider)
  }

  signOutCustomServer(request: { id: string }): Promise<ConnectorsSnapshot> {
    return this.connectors.signOutCustomServer(request)
  }

  // IC23: pass the connection probe through to the Connector module.
  testCustomServer(request: { id: string }): Promise<CustomServerTestResult> {
    return this.connectors.testCustomServer(request)
  }

  // Returns the subset of forced ids that are currently disabled in settings — i.e. the picks that need
  // a respawn to materialize. Enabled picks are already present and need no reconnect.
  async skillsNeedingForceLoad(forcedIds: string[]): Promise<string[]> {
    return this.skills.skillsNeedingForceLoad(forcedIds)
  }

  // Resolves picker ids to the names the agent's Skill tool accepts. Bundled skills use their
  // manifest id as frontmatter name, while personal/imported ids have an app-owned source prefix and
  // must use the frontmatter name kept in the user skill catalog.
  async skillNudgeNamesForIds(ids: string[]): Promise<string[]> {
    return this.skills.skillNudgeNamesForIds(ids)
  }

  async skillBodiesForIds(ids: string[]): Promise<Array<{ name: string; body: string }>> {
    return this.skills.skillBodiesForIds(ids)
  }

  async codexSkillDescriptorsForIds(
    ids: string[],
    codexHome: string | undefined
  ): Promise<Array<{ name: string; path: string }>> {
    return this.skills.codexSkillDescriptorsForIds(ids, codexHome)
  }

  async codexSkillCatalog(
    codexHome: string | undefined
  ): Promise<Array<{ name: string; description: string; path: string; source?: 'connector' }>> {
    return this.skills.codexSkillCatalog(codexHome, (settings) => {
      return this.connectors.enabledConnectorIds(settings.connectors).flatMap((id) => {
        const connector = CONNECTOR_CATALOG.find((candidate) => candidate.id === id)
        return connector
          ? [
              {
                directory: `mcp-${id}`,
                name: `mcp-${id}`,
                description: connector.useWhen,
                source: 'connector' as const
              }
            ]
          : []
      })
    })
  }

  // Returns one skill's view plus its SKILL.md body for the detail view (any source).
  async getSkillDetail(id: string): Promise<SkillDetailView> {
    return this.skills.getSkillDetail(id)
  }

  // Toggles a skill and returns the refreshed list. The agent picks up the change on its next reconnect
  // (driven by the IPC layer's onSkillsChanged), which re-provisions the config dir.
  async setSkillEnabled(request: SetSkillEnabledRequest): Promise<SkillView[]> {
    return this.skills.setSkillEnabled(request)
  }

  // Creates a personal skill from the in-app editor, returning the refreshed list.
  async createSkill(request: CreateSkillRequest): Promise<SkillView[]> {
    return this.skills.createSkill(request)
  }

  // Updates an existing personal skill in place, returning the refreshed list.
  async updateSkill(request: UpdateSkillRequest): Promise<SkillView[]> {
    return this.skills.updateSkill(request)
  }

  // Copies an imported skill into a personal one, returning the new id and the refreshed list. The
  // imported original is left as it is — a fork is a copy, never a move.
  async forkImportedSkill(request: ForkImportedSkillRequest): Promise<ForkImportedSkillResult> {
    return this.skills.forkImportedSkill(request)
  }

  // Deletes a personal or imported skill, returning the refreshed list.
  async deleteSkill(request: DeleteSkillRequest): Promise<SkillView[]> {
    return this.skills.deleteSkill(request, this.skillDeletionGuard)
  }

  setSkillDeletionGuard(guard: (skillId: string) => Promise<void>): void {
    this.skillDeletionGuard = guard
  }

  // Imports a skill from a public GitHub URL (deduplicated), returning the outcome + refreshed list.
  async importSkill(request: ImportSkillRequest): Promise<ImportSkillResult> {
    return this.skills.importSkill(request)
  }

  // Imports a skill from an uploaded .zip / .skill bundle, returning the outcome + refreshed list. The
  // decode is bounded by the (larger) whole-bundle cap since one upload may carry many skills.
  async importSkillZip(request: ImportSkillZipRequest): Promise<ImportSkillResult> {
    return this.skills.importSkillZip(request)
  }

  // Imports several skills from ONE uploaded bundle in a single call (the bundle is decoded and
  // unpacked once). Per-item failures are reported without aborting the rest; the refreshed list is
  // returned once at the end.
  async importSkillZipBatch(
    request: ImportSkillZipBatchRequest
  ): Promise<ImportSkillZipBatchResult> {
    return this.skills.importSkillZipBatch(request)
  }

  // Parses an uploaded bundle for a confirm-before-import preview, without writing anything. Returns
  // the importable skills plus any the bundle contained that were skipped (too large, no SKILL.md, ...).
  async previewSkillZip(request: PreviewSkillZipRequest): Promise<SkillBundlePreviewResult> {
    return this.skills.previewSkillZip(request)
  }

  // Main-process callers that already own validated bytes use these archive-level methods directly;
  // renderer IPC remains base64-shaped, while conversation imports avoid a redundant encode/decode.
  async previewSkillArchive(zip: Buffer): Promise<SkillBundlePreviewResult> {
    return this.skills.previewSkillArchive(zip)
  }

  async importSkillArchiveBatch(
    zip: Buffer,
    items: ImportSkillZipBatchRequest['items']
  ): ReturnType<UserSkillRepository['importFromZipBatch']> {
    return this.skills.importSkillArchiveBatch(zip, items)
  }

  // Lazily loads one selected GitHub candidate. The repository's bounded helper downloads only its
  // SKILL.md; the display label is reconstructed from the public URL and contains no host paths.
  async previewGitHubSkill(request: PreviewGitHubSkillRequest): Promise<SkillImportPreviewContent> {
    return this.skills.previewGitHubSkill(request)
  }

  // Scans a GitHub repo for importable skill directories (marking already-imported ones).
  async scanRepoSkills(request: ScanRepoRequest): Promise<ScanRepoResult> {
    return this.skills.scanRepoSkills(request)
  }

  // Compatibility facade for installed Skill discovery, preview, and batch import.
  async listAgentHomeSkills(): Promise<AgentHomeSkillView[]> {
    return this.skills.listAgentHomeSkills()
  }

  async previewAgentHomeSkill(
    request: PreviewAgentHomeSkillRequest
  ): Promise<SkillImportPreviewContent> {
    return this.skills.previewAgentHomeSkill(request)
  }

  async importAgentHomeSkills(
    request: ImportAgentHomeSkillsRequest
  ): Promise<ImportAgentHomeSkillsResult> {
    return this.skills.importAgentHomeSkills(request)
  }
  // Computes the two startup gates, re-checking the claude path each call as the design requires.
  async getPreflight(): Promise<Preflight> {
    return this.runtimeManager.getPreflight(this.providers)
  }

  // Re-runs the complete host inspection on every app launch, for the SELECTED framework's runtime, so
  // a runtime installed outside PureScience between launches is picked up and onboarding can be
  // completed with Claude or OpenCode alone.
  async checkEnvironment(): Promise<EnvironmentCheckResult> {
    // Two facts decide "can this machine run the selected backend": the runtime binary (probed by the
    // environment check) and whether its provider is configured (known to the preflight). Reporting only the
    // first is how a machine passed every check and then failed on the first turn with
    // "requires an OpenAI-compatible base URL, API key, and model" (measured 2026-10-29).
    const preflight = await this.runtimeManager.getPreflight(this.providers)
    return this.runtimeManager.checkEnvironment({
      frameworkId: preflight.agentFrameworkId,
      agentReady: preflight.agentReady,
      activeProviderReady: preflight.activeProviderReady
    })
  }

  // Detects claude and persists the resolved path/version for later spawns.
  async detectClaude(): Promise<ClaudeDetectResult> {
    return this.runtimeManager.detectClaude()
  }

  // Runs the one-click installer, then re-detects claude so a success immediately unblocks the gate.
  // The app-managed source downloads the native binary itself and persists its exact path; the npm and
  // official-script sources shell out (with an automatic npm fallback when the official script is
  // region-blocked) and rely on PATH re-detection.
  async installClaude(
    request: InstallClaudeRequest,
    onEvent: (event: ClaudeInstallEvent) => void
  ): Promise<ClaudeInstallResult> {
    return this.runtimeManager.installClaude(request, onEvent)
  }

  // Installs OpenCode from the requested source (app-managed download is the first recommendation, like
  // Claude). Managed downloads the native binary and persists its path + version; npm/script shell out
  // and then re-detect. Streams progress on the shared install-log channel.
  async installOpencode(
    request: InstallOpencodeRequest,
    onEvent: (event: ClaudeInstallEvent) => void
  ): Promise<ClaudeInstallResult> {
    return this.runtimeManager.installOpencode(request, onEvent)
  }

  async installCodex(
    request: InstallCodexRequest,
    onEvent: (event: ClaudeInstallEvent) => void
  ): Promise<ClaudeInstallResult> {
    return this.runtimeManager.installCodex(request, onEvent)
  }

  async installHermes(
    request: InstallHermesRequest,
    onEvent: (event: ClaudeInstallEvent) => void
  ): Promise<ClaudeInstallResult> {
    return this.runtimeManager.installHermes(request, onEvent)
  }

  async installDeepSeekHarness(
    request: InstallDeepSeekHarnessRequest,
    onEvent: (event: ClaudeInstallEvent) => void
  ): Promise<ClaudeInstallResult> {
    return this.runtimeManager.installDeepSeekHarness(request, onEvent)
  }

  async installCodebuddy(
    request: InstallCodebuddyRequest,
    onEvent: (event: ClaudeInstallEvent) => void
  ): Promise<ClaudeInstallResult> {
    return this.runtimeManager.installCodebuddy(request, onEvent)
  }

  // Uninstalls the app-managed Claude runtime. Only an install we own (a binary inside the app's data
  // dir) is removed; a PATH/npm Claude we merely detected is left untouched (a no-op that just returns
  // the current snapshot). When Claude was the active framework, the active backend auto-switches to
  // OpenCode if that is installed. `activeBackendAffected` is true only when Claude was the active
  // framework, so the IPC layer can reconnect the agent for that case alone — uninstalling the inactive
  // runtime leaves the live agent untouched and needs no reconnect.
  async uninstallClaude(): Promise<UninstallResult> {
    const { activeBackendAffected } = await this.runtimeManager.uninstallClaude()
    return { snapshot: await this.getSettingsView(), activeBackendAffected }
  }

  // Uninstalls the app-managed OpenCode runtime, mirroring uninstallClaude (guard, delete, re-detect,
  // auto-switch to Claude when OpenCode was active). Only an install inside the app's data dir is
  // removed; a PATH/npm opencode is left untouched. `activeBackendAffected` is true only when OpenCode
  // was active.
  async uninstallOpencode(): Promise<UninstallResult> {
    const { activeBackendAffected } = await this.runtimeManager.uninstallOpencode()
    return { snapshot: await this.getSettingsView(), activeBackendAffected }
  }

  async uninstallCodex(): Promise<UninstallResult> {
    const { activeBackendAffected } = await this.runtimeManager.uninstallCodex()
    return { snapshot: await this.getSettingsView(), activeBackendAffected }
  }

  // Records that first-run onboarding finished so later launches skip the wizard.
  async markOnboardingComplete(): Promise<SettingsSnapshot> {
    await this.preferences.markOnboardingComplete()

    return this.getSettingsView()
  }

  // Records that the one-time legacy-absolute-path normalization pass has succeeded, so later
  // launches skip it. The caller is responsible for only invoking this after the pass actually
  // completed without throwing (see normalizeLegacyDataPaths).
  async markPathsNormalized(): Promise<void> {
    await this.preferences.markPathsNormalized()
  }

  // Persists the new data-root path after a successful migration (see storage/migration-service.ts).
  // The caller is responsible for only invoking this once the move itself has succeeded.
  async setDataRoot(path: string): Promise<void> {
    await this.preferences.setDataRoot(path)
  }

  // Records that the user has answered the one-time legacy-data-move prompt (moved, relocated, or
  // declined), so it is never shown again. Idempotent-once at the repository layer.
  async dismissLegacyDataMovePrompt(): Promise<void> {
    await this.preferences.dismissLegacyDataMovePrompt()
  }

  // Provider account state lives behind one owner; this façade keeps every existing transport and
  // renderer contract stable while whole-settings snapshot composition remains here.
  async upsertProvider(request: UpsertProviderRequest): Promise<SettingsSnapshot> {
    await this.providers.upsertProvider(request)
    return this.getSettingsView()
  }

  async deleteProvider(id: string): Promise<SettingsSnapshot> {
    await this.providers.deleteProvider(id)
    return this.getSettingsView()
  }

  cancelCodexLogin(): void {
    this.providers.cancelCodexLogin()
  }

  // xAI Grok OAuth subscription
  async startXaiSignIn(): Promise<{ session: XaiDeviceCodeSession; browserOpened: boolean }> {
    return this.providers.startXaiSignIn()
  }

  async completeXaiSignIn(providerId: string, session: XaiDeviceCodeSession): Promise<void> {
    await this.providers.completeXaiSignIn(providerId, session)
  }

  async refreshXaiOauth(providerId: string): Promise<boolean> {
    return this.providers.refreshXaiOauth(providerId)
  }

  async xaiOauthStatus(providerId: string): Promise<{ signedIn: boolean; expiresAt?: number }> {
    return this.providers.xaiOauthStatus(providerId)
  }

  async logoutXai(providerId: string): Promise<void> {
    await this.providers.logoutXai(providerId)
  }

  cancelClaudeLogin(): void {
    this.providers.cancelClaudeLogin()
  }

  async loginIsolatedCodex(): Promise<ValidateProviderResult> {
    return this.providers.loginIsolatedCodex()
  }

  async logoutIsolatedCodex(): Promise<ValidateProviderResult> {
    return this.providers.logoutIsolatedCodex()
  }

  async loginIsolatedClaude(token: string): Promise<ValidateProviderResult> {
    return this.providers.loginIsolatedClaude(token)
  }

  async loginIsolatedClaudeBrowser(): Promise<ValidateProviderResult> {
    return this.providers.loginIsolatedClaudeBrowser()
  }

  async cancelClaudeIsolatedLogin(): Promise<void> {
    return this.providers.cancelClaudeIsolatedLogin()
  }

  async logoutIsolatedClaude(): Promise<ValidateProviderResult> {
    return this.providers.logoutIsolatedClaude()
  }

  async loginClaudeShared(): Promise<ValidateProviderResult> {
    return this.providers.loginClaudeShared()
  }

  async logoutClaudeShared(): Promise<ValidateProviderResult> {
    return this.providers.logoutClaudeShared()
  }

  async setActiveProvider(id: string, model?: string): Promise<SettingsSnapshot> {
    await this.providers.setActiveProvider(id, model)
    return this.getSettingsView()
  }

  async validateProvider(request: ValidateProviderRequest): Promise<ValidateProviderResult> {
    return this.providers.validateProvider(request)
  }

  async refreshProviderModels(
    request: RefreshProviderModelsRequest
  ): Promise<RefreshProviderModelsResult> {
    return this.providers.refreshProviderModels(request)
  }

  // Reports whether the OS keychain is usable so the UI can warn before a save is attempted.
  isEncryptionAvailable(): boolean {
    return isEncryptionAvailable()
  }

  // Reads the connector enablement/config block, read fresh so callers see the latest saved state.
  // Undefined when no connector has ever been configured.
  async getConnectors(): Promise<StoredConnectors | undefined> {
    return this.connectors.getConnectors()
  }

  // Lists every bundled connector with enabled / auto-allow state, plus shared NCBI credential state.
  async listConnectors(): Promise<ConnectorsSnapshot> {
    return this.connectors.listConnectors()
  }

  async setConnectorsEnabled(
    request: SetConnectorsEnabledRequest
  ): Promise<SetConnectorsEnabledResult> {
    return this.connectors.setConnectorsEnabled(request)
  }

  async previewCustomServerTemplateExport(id: string): Promise<ConnectorTemplateExportPreview> {
    return (await this.connectors.buildCustomServerTemplateExport(id)).preview
  }

  async buildCustomServerTemplateExport(id: string): Promise<{
    preview: ConnectorTemplateExportPreview
    contents?: string
  }> {
    return this.connectors.buildCustomServerTemplateExport(id)
  }

  async previewCustomServerTemplateImport(contents: string): Promise<ConnectorTemplatePreview> {
    return this.connectors.previewCustomServerTemplateImport(contents)
  }

  // Returns one connector's view plus its tools (with per-tool permission) and metadata.
  async getConnectorDetail(id: string): Promise<ConnectorDetailView> {
    return this.connectors.getConnectorDetail(id)
  }

  // Enables/disables one bundled connector and returns the refreshed snapshot.
  async setConnectorEnabled(request: SetConnectorEnabledRequest): Promise<ConnectorsSnapshot> {
    return this.connectors.setConnectorEnabled(request)
  }

  // Toggles "skip approvals" for one connector (autoAllowIds) and returns the refreshed snapshot.
  async setConnectorAutoAllow(request: SetConnectorAutoAllowRequest): Promise<ConnectorsSnapshot> {
    return this.connectors.setConnectorAutoAllow(request)
  }

  // Sets one tool's policy (allow = run without a prompt [default], ask = require approval when no
  // remembered Broker grant applies, block = denied) and returns the refreshed detail.
  async setToolPermission(request: SetToolPermissionRequest): Promise<ConnectorDetailView> {
    return this.connectors.setToolPermission(request)
  }

  // Sets or clears the shared contact email and NCBI API key (encrypted at rest), returning state.
  async setNcbiCredentials(request: SetNcbiCredentialsRequest): Promise<ConnectorsSnapshot> {
    return this.connectors.setNcbiCredentials(request)
  }

  // Adds a user-provided custom MCP server (add-time trust is the caller's responsibility). The
  // config is sanitized to enforce per-transport requirements before it is persisted.
  async addCustomServer(request: AddCustomServerRequest): Promise<ConnectorsSnapshot> {
    return this.connectors.addCustomServer(request)
  }

  // Enables/disables one custom MCP server and returns the refreshed snapshot.
  async setCustomServerEnabled(
    request: SetCustomServerEnabledRequest
  ): Promise<ConnectorsSnapshot> {
    return this.connectors.setCustomServerEnabled(request)
  }

  // Removes one custom MCP server and returns the refreshed snapshot.
  async removeCustomServer(request: RemoveCustomServerRequest): Promise<ConnectorsSnapshot> {
    return this.connectors.removeCustomServer(request)
  }

  // Exports custom MCP servers as the standard `mcpServers` client configuration with credential
  // placeholders.
  async exportMcpServers(): Promise<Record<string, unknown>> {
    return this.connectors.exportMcpServers()
  }

  // Imports a standard `mcpServers` configuration as custom connectors.
  async importMcpServers(json: unknown): Promise<{ imported: string[]; skipped: string[] }> {
    return this.connectors.importMcpServers(json)
  }

  // Edits an existing custom MCP server, keeping its immutable identity (id, name, enabled, trust).
  // Omitted env/headers keep the stored secret values; providing them replaces the set. A caller can
  // invalidate remembered authority after validation but before persistence whenever the executable,
  // endpoint, transport, arguments, or credentials change. If invalidation fails, the old server
  // configuration remains authoritative.
  async updateCustomServer(
    request: UpdateCustomServerRequest,
    beforeSecuritySensitiveUpdate?: (
      serverId: string
    ) => Promise<CustomServerSecurityChangeGuard | void>
  ): Promise<ConnectorsSnapshot> {
    return this.connectors.updateCustomServer(request, beforeSecuritySensitiveUpdate)
  }

  // Persists OAuth state through the connector module's encrypted safeStorage projection. This is
  // intentionally main-process-only; renderer settings never receive the token-bearing state.
  async saveCustomServerOAuthState(
    serverId: string,
    state: StoredCustomMcpOAuthState | undefined
  ): Promise<void> {
    return this.connectors.saveCustomServerOAuthState(serverId, state)
  }

  setCustomServerAuthenticator(
    authenticator: (serverId: string) => Promise<void>,
    cancel: (serverId: string) => Promise<void>
  ): void {
    this.customServerAuthenticator = authenticator
    this.customServerAuthenticationCanceller = cancel
  }

  async authenticateCustomServer(serverId: string): Promise<ConnectorsSnapshot> {
    if (!this.customServerAuthenticator) {
      throw new Error('Custom MCP OAuth is not available yet')
    }
    await this.customServerAuthenticator(serverId)
    return this.connectors.setCustomServerEnabled({ id: serverId, enabled: true })
  }

  async cancelCustomServerAuthentication(serverId: string): Promise<void> {
    await this.customServerAuthenticationCanceller?.(serverId)
  }

  // Reports whether npm is on PATH so the installer UI can default to/enable the npm source.
  async isNpmAvailable(): Promise<boolean> {
    return this.runtimeManager.isNpmAvailable()
  }

  // Returns the bookmark folders for a provider. Used by the remote file browser Go-to dropdown.
  async getComputeBookmarks(providerId: string): Promise<string[]> {
    const settings = await this.repository.getSettings()
    const store = settings.computeBookmarks ?? {}
    const folders = store[providerId]
    return Array.isArray(folders) ? folders.filter((f): f is string => typeof f === 'string') : []
  }

  // Sets the bookmark folders for a provider. Replaces the full array for that provider.
  async setComputeBookmarks(providerId: string, folders: string[]): Promise<void> {
    await this.repository.setComputeBookmarks(providerId, folders)
  }

  // Captures only non-secret backend identity. Runtime generations resolve credentials again at spawn,
  // so decrypted keys are not retained by the coordinator after AcpRuntime finishes authentication.
  async captureActiveAgentBackendSelection(): Promise<AgentBackendSelection> {
    return this.backendResolver.captureConfiguredSelection()
  }

  async captureActiveExplicitAgentBackendTarget(): Promise<ExplicitAgentBackendTarget> {
    return this.backendResolver.captureExplicitTarget()
  }

  async resolveExplicitAgentBackend(
    target: ExplicitAgentBackendTarget,
    context: AgentBackendResolutionContext = {}
  ): Promise<ResolvedAgentBackend> {
    return this.backendResolver.resolveExplicitTarget(target, context)
  }

  async resolveAgentBackend(
    selection: AgentBackendSelection,
    context: AgentBackendResolutionContext = {}
  ): Promise<ResolvedAgentBackend> {
    return this.backendResolver.resolveSelection(selection, context)
  }
}

// A key-migration pass under this is the normal case (in-memory maps, no keychain roundtrip) and stays
// silent; the threshold matches the compose and preflight recorders, so one filter catches all of them.
const SETTINGS_KEY_MIGRATION_SLOW_MS = 250

/** One timed migration phase: how long it took, and whether the process was running for it. */
type PhaseTiming = Readonly<{ ms: number; attribution: ActivityAttribution }>

// Production service rooted at the shared storage root with real detection dependencies.
const createDefaultSettingsService = (): SettingsService => new SettingsService()

export { SettingsService, createDefaultSettingsService }
export type { CustomServerSecurityChangeGuard }
export type { AgentBackendResolutionContext, AgentBackendSelection } from './backend-resolver'
