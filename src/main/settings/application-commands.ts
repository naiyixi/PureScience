import { resolveDataRoot } from '../storage-root'
import {
  downloadLocalParsingModel,
  readLocalParsingModels,
  type LocalParsingDownloadView,
  type LocalParsingModelsView
} from '../engines/local-parsing-models'
import type {
  AppIconPreview,
  ClaudeInstallEvent,
  InstallClaudeRequest,
  InstallCodebuddyRequest,
  InstallCodexRequest,
  InstallOpencodeRequest,
  PreviewAgentHomeSkillRequest,
  PreviewGitHubSkillRequest,
  PreviewSkillZipRequest,
  RefreshProviderModelsRequest,
  ScanRepoRequest,
  SetAppIconVariantRequest,
  SetUiLanguageRequest,
  SetExportAttributionRequest,
  SetClosePreferenceRequest,
  SetDefaultPermissionProfileRequest,
  SetNotificationsEnabledRequest,
  SetPackageMirrorRequest,
  MemorySettings,
  SetCredentialRequest,
  TestCredentialRequest,
  EgressSettings,
  ProxySettings,
  CreateExternalComputeEndpointRequest,
  ValidateProviderRequest,
  InstallHermesRequest,
  InstallDeepSeekHarnessRequest
} from '../../shared/settings'
import type { EgressApprovalRespondRequest } from '../../shared/egress'
import type {
  PureBioRuntimeInstallResult,
  PureBioRuntimeRemoveResult,
  PureBioRuntimeView
} from '../../shared/purebio-runtime'
import {
  installPureBioRuntimeView,
  readPureBioRuntimeView,
  uninstallPureBioRuntimeView
} from '../agent-runtime/purebio-runtime-view'
import type {
  ExecutionProtectionCommandRequest,
  ExecutionProtectionCommandResult
} from '../../shared/execution-protection'
import type {
  FunctionModelCommandRequest,
  FunctionModelCommandResult
} from '../../shared/function-models'
import type {
  SkillAvailabilityCommandRequest,
  SkillAvailabilityCommandResult
} from '../../shared/skill-availability'
import {
  defineApplicationCommand,
  defineApplicationCommandGroup,
  type ApplicationCommandInstallation,
  type ApplicationCommandRegistrar
} from '../application-command-router'
import type { CallerContext } from '../caller-context'
import type { SettingsService } from './service'
import {
  readAppIconVariant,
  readUiLanguage,
  readAttributionValue,
  readExportAffiliation,
  readExportAuthorKind,
  readClosePreference,
  readDefaultPermissionProfile,
  readNotificationsEnabled
} from './transport-validation'
import { readBuiltinAgentRequest, type SetBuiltinAgentRequest } from '../../shared/builtin-agent'
import type { AppearanceSettingsWorkflows } from './workflows/appearance'

type CoreSettingsCommandStore = Pick<
  SettingsService,
  | 'setBuiltinAgent'
  | 'cancelClaudeLogin'
  | 'cancelCodexLogin'
  | 'cancelClaudeIsolatedLogin'
  | 'checkEnvironment'
  | 'setUiLanguage'
  | 'setExportAuthor'
  | 'setExportLicense'
  | 'detectClaude'
  | 'detectCodebuddy'
  | 'detectHermes'
  | 'detectDeepSeekHarness'
  | 'detectCodex'
  | 'detectOpencode'
  | 'detectFunctionModel'
  | 'probeFunctionModel'
  | 'getSkillAvailabilityView'
  | 'setSkillAvailabilityForTarget'
  | 'getFunctionModelEvents'
  | 'getExecutionProtectionMatrix'
  | 'getFunctionModels'
  | 'resolveFunctionModel'
  | 'setFunctionModels'
  | 'setRemoteUnprotectedPolicy'
  | 'getConnectorDetail'
  | 'getMemory'
  | 'listCredentials'
  | 'thirdPartyLicenses'
  | 'getEgress'
  | 'getAutoApply'
  | 'respondEgressApproval'
  | 'listExternalComputeEndpoints'
  | 'getPackageMirror'
  | 'getProxy'
  | 'getPreflight'
  | 'getSettingsView'
  | 'getSkillDetail'
  | 'installClaude'
  | 'installHermes'
  | 'installDeepSeekHarness'
  | 'installCodebuddy'
  | 'installCodex'
  | 'installOpencode'
  | 'isEncryptionAvailable'
  | 'isNpmAvailable'
  | 'listConnectors'
  | 'listSkills'
  | 'skillReuse'
  | 'markOnboardingComplete'
  | 'previewAgentHomeSkill'
  | 'previewGitHubSkill'
  | 'previewSkillZip'
  | 'refreshProviderModels'
  | 'scanRepoSkills'
  | 'setClosePreference'
  | 'setCredential'
  | 'setDefaultPermissionProfile'
  | 'setNotificationsEnabled'
  | 'setMemory'
  | 'setUseIntent'
  | 'setPackageMirror'
  | 'setProxy'
  | 'deleteCredential'
  | 'testCredential'
  | 'setEgress'
  | 'setAutoApply'
  | 'setExternalComputeEndpoint'
  | 'deleteExternalComputeEndpoint'
  | 'validateProvider'
  | 'startXaiSignIn'
  | 'completeXaiSignIn'
  | 'refreshXaiOauth'
  | 'xaiOauthStatus'
  | 'logoutXai'
  | 'exportMcpServers'
  | 'importMcpServers'
>

type StoreResult<Method extends keyof CoreSettingsCommandStore> =
  CoreSettingsCommandStore[Method] extends (...args: infer _Args) => infer Result
    ? Awaited<Result>
    : never
type AppearanceResult = Awaited<ReturnType<AppearanceSettingsWorkflows['setAppIconVariant']>>

const settingsCoreApplicationCommands = Object.freeze({
  cancelClaudeLogin: defineApplicationCommand<
    'settings:cancel-claude-login',
    readonly [],
    StoreResult<'cancelClaudeLogin'>
  >('settings:cancel-claude-login'),
  cancelCodexLogin: defineApplicationCommand<
    'settings:cancel-codex-login',
    readonly [],
    StoreResult<'cancelCodexLogin'>
  >('settings:cancel-codex-login'),
  cancelIsolatedClaudeLogin: defineApplicationCommand<
    'settings:cancel-isolated-claude-login',
    readonly [],
    StoreResult<'cancelClaudeIsolatedLogin'>
  >('settings:cancel-isolated-claude-login'),
  checkEnvironment: defineApplicationCommand<
    'settings:check-environment',
    readonly [],
    StoreResult<'checkEnvironment'>
  >('settings:check-environment'),
  detectClaude: defineApplicationCommand<
    'settings:detect-claude',
    readonly [],
    StoreResult<'detectClaude'>
  >('settings:detect-claude'),
  detectCodex: defineApplicationCommand<
    'settings:detect-codex',
    readonly [],
    StoreResult<'detectCodex'>
  >('settings:detect-codex'),
  detectCodebuddy: defineApplicationCommand<
    'settings:detect-codebuddy',
    readonly [],
    StoreResult<'detectCodebuddy'>
  >('settings:detect-codebuddy'),
  // Fifth framework, same detection shape as its four siblings: the card can only become ready once a
  // path is stored, and detection is the only thing that stores it.
  detectDeepSeekHarness: defineApplicationCommand<
    'settings:detect-deepseek-harness',
    readonly [],
    StoreResult<'detectDeepSeekHarness'>
  >('settings:detect-deepseek-harness'),
  detectHermes: defineApplicationCommand<
    'settings:detect-hermes',
    readonly [],
    StoreResult<'detectHermes'>
  >('settings:detect-hermes'),
  detectOpencode: defineApplicationCommand<
    'settings:detect-opencode',
    readonly [],
    StoreResult<'detectOpencode'>
  >('settings:detect-opencode'),
  functionModels: defineApplicationCommand<
    'settings:function-models',
    readonly [request: FunctionModelCommandRequest],
    FunctionModelCommandResult
  >('settings:function-models'),
  skillAvailability: defineApplicationCommand<
    'settings:skill-availability',
    readonly [request: SkillAvailabilityCommandRequest],
    SkillAvailabilityCommandResult
  >('settings:skill-availability'),
  executionProtection: defineApplicationCommand<
    'settings:execution-protection',
    readonly [request: ExecutionProtectionCommandRequest],
    ExecutionProtectionCommandResult
  >('settings:execution-protection'),
  getConnectorDetail: defineApplicationCommand<
    'settings:get-connector-detail',
    readonly [id: string],
    StoreResult<'getConnectorDetail'>
  >('settings:get-connector-detail'),
  getMemory: defineApplicationCommand<'settings:get-memory', readonly [], StoreResult<'getMemory'>>(
    'settings:get-memory'
  ),
  getCredentials: defineApplicationCommand<
    'settings:list-credentials',
    readonly [],
    StoreResult<'listCredentials'>
  >('settings:list-credentials'),
  getThirdPartyLicenses: defineApplicationCommand<
    'settings:third-party-licenses',
    readonly [],
    StoreResult<'thirdPartyLicenses'>
  >('settings:third-party-licenses'),
  getEgress: defineApplicationCommand<'settings:get-egress', readonly [], StoreResult<'getEgress'>>(
    'settings:get-egress'
  ),
  getAutoApply: defineApplicationCommand<
    'settings:get-auto-apply',
    readonly [],
    StoreResult<'getAutoApply'>
  >('settings:get-auto-apply'),
  getExternalComputeEndpoints: defineApplicationCommand<
    'settings:list-external-compute-endpoints',
    readonly [],
    StoreResult<'listExternalComputeEndpoints'>
  >('settings:list-external-compute-endpoints'),
  getPackageMirror: defineApplicationCommand<
    'settings:get-package-mirror',
    readonly [],
    StoreResult<'getPackageMirror'>
  >('settings:get-package-mirror'),
  getProxy: defineApplicationCommand<'settings:get-proxy', readonly [], StoreResult<'getProxy'>>(
    'settings:get-proxy'
  ),
  getPreflight: defineApplicationCommand<
    'settings:get-preflight',
    readonly [],
    StoreResult<'getPreflight'>
  >('settings:get-preflight'),
  getSettings: defineApplicationCommand<
    'settings:get-settings',
    readonly [],
    StoreResult<'getSettingsView'>
  >('settings:get-settings'),
  getSkillDetail: defineApplicationCommand<
    'settings:get-skill-detail',
    readonly [id: string],
    StoreResult<'getSkillDetail'>
  >('settings:get-skill-detail'),
  installClaude: defineApplicationCommand<
    'settings:install-claude',
    readonly [request: InstallClaudeRequest],
    StoreResult<'installClaude'>
  >('settings:install-claude'),
  installCodebuddy: defineApplicationCommand<
    'settings:install-codebuddy',
    readonly [request: InstallCodebuddyRequest],
    StoreResult<'installCodebuddy'>
  >('settings:install-codebuddy'),
  installDeepSeekHarness: defineApplicationCommand<
    'settings:install-deepseek-harness',
    readonly [InstallDeepSeekHarnessRequest],
    StoreResult<'installDeepSeekHarness'>
  >('settings:install-deepseek-harness'),
  installHermes: defineApplicationCommand<
    'settings:install-hermes',
    readonly [request: InstallHermesRequest],
    StoreResult<'installHermes'>
  >('settings:install-hermes'),
  installCodex: defineApplicationCommand<
    'settings:install-codex',
    readonly [request: InstallCodexRequest],
    StoreResult<'installCodex'>
  >('settings:install-codex'),
  installOpencode: defineApplicationCommand<
    'settings:install-opencode',
    readonly [request: InstallOpencodeRequest],
    StoreResult<'installOpencode'>
  >('settings:install-opencode'),
  isEncryptionAvailable: defineApplicationCommand<
    'settings:encryption-available',
    readonly [],
    StoreResult<'isEncryptionAvailable'>
  >('settings:encryption-available'),
  isNpmAvailable: defineApplicationCommand<
    'settings:npm-available',
    readonly [],
    StoreResult<'isNpmAvailable'>
  >('settings:npm-available'),
  listAppIcons: defineApplicationCommand<'settings:list-app-icons', readonly [], AppIconPreview[]>(
    'settings:list-app-icons'
  ),
  getLocalParsingModels: defineApplicationCommand<
    'settings:get-local-parsing-models',
    readonly [],
    LocalParsingModelsView
  >('settings:get-local-parsing-models'),
  downloadLocalParsingModel: defineApplicationCommand<
    'settings:download-local-parsing-model',
    readonly [{ id: string; consent: boolean }],
    LocalParsingDownloadView
  >('settings:download-local-parsing-model'),
  listConnectors: defineApplicationCommand<
    'settings:list-connectors',
    readonly [],
    StoreResult<'listConnectors'>
  >('settings:list-connectors'),
  listSkills: defineApplicationCommand<
    'settings:list-skills',
    readonly [],
    StoreResult<'listSkills'>
  >('settings:list-skills'),
  skillReuse: defineApplicationCommand<
    'settings:skill-reuse',
    readonly [],
    StoreResult<'skillReuse'>
  >('settings:skill-reuse'),
  markOnboardingComplete: defineApplicationCommand<
    'settings:mark-onboarding-complete',
    readonly [],
    StoreResult<'markOnboardingComplete'>
  >('settings:mark-onboarding-complete'),
  previewAgentHomeSkill: defineApplicationCommand<
    'settings:preview-agent-home-skill',
    readonly [request: PreviewAgentHomeSkillRequest],
    StoreResult<'previewAgentHomeSkill'>
  >('settings:preview-agent-home-skill'),
  previewGitHubSkill: defineApplicationCommand<
    'settings:preview-github-skill',
    readonly [request: PreviewGitHubSkillRequest],
    StoreResult<'previewGitHubSkill'>
  >('settings:preview-github-skill'),
  previewSkillZip: defineApplicationCommand<
    'settings:preview-skill-zip',
    readonly [request: PreviewSkillZipRequest],
    StoreResult<'previewSkillZip'>
  >('settings:preview-skill-zip'),
  refreshProviderModels: defineApplicationCommand<
    'settings:refresh-provider-models',
    readonly [request: RefreshProviderModelsRequest],
    StoreResult<'refreshProviderModels'>
  >('settings:refresh-provider-models'),
  scanRepoSkills: defineApplicationCommand<
    'settings:scan-repo-skills',
    readonly [request: ScanRepoRequest],
    StoreResult<'scanRepoSkills'>
  >('settings:scan-repo-skills'),
  setAppIconVariant: defineApplicationCommand<
    'settings:set-app-icon-variant',
    readonly [request: SetAppIconVariantRequest],
    AppearanceResult
  >('settings:set-app-icon-variant'),
  // The interface language the window is showing. Recorded so main-process prose (a background
  // delivery's continuation turn) can speak it even with no window open to ask.
  setUiLanguage: defineApplicationCommand<
    'settings:set-ui-language',
    readonly [request: SetUiLanguageRequest],
    StoreResult<'setUiLanguage'>
  >('settings:set-ui-language'),
  // 导出署名与许可：RO-Crate 的 author / license 唯一来源。传空等于清除，导出时就不写这个字段。
  setExportAuthor: defineApplicationCommand<
    'settings:set-export-author',
    readonly [request: SetExportAttributionRequest],
    StoreResult<'setExportAuthor'>
  >('settings:set-export-author'),
  setExportLicense: defineApplicationCommand<
    'settings:set-export-license',
    readonly [request: SetExportAttributionRequest],
    StoreResult<'setExportLicense'>
  >('settings:set-export-license'),
  setClosePreference: defineApplicationCommand<
    'settings:set-close-preference',
    readonly [request: SetClosePreferenceRequest],
    StoreResult<'setClosePreference'>
  >('settings:set-close-preference'),
  setDefaultPermissionProfile: defineApplicationCommand<
    'settings:set-default-permission-profile',
    readonly [request: SetDefaultPermissionProfileRequest],
    StoreResult<'setDefaultPermissionProfile'>
  >('settings:set-default-permission-profile'),
  setMemory: defineApplicationCommand<
    'settings:set-memory',
    readonly [memory: MemorySettings],
    StoreResult<'setMemory'>
  >('settings:set-memory'),
  setUseIntent: defineApplicationCommand<
    'settings:set-use-intent',
    readonly [intent: 'commercial' | 'non-commercial'],
    StoreResult<'setUseIntent'>
  >('settings:set-use-intent'),
  setCredential: defineApplicationCommand<
    'settings:set-credential',
    readonly [request: SetCredentialRequest],
    StoreResult<'setCredential'>
  >('settings:set-credential'),
  deleteCredential: defineApplicationCommand<
    'settings:delete-credential',
    readonly [id: string],
    StoreResult<'deleteCredential'>
  >('settings:delete-credential'),
  testCredential: defineApplicationCommand<
    'settings:test-credential',
    readonly [request: TestCredentialRequest],
    StoreResult<'testCredential'>
  >('settings:test-credential'),
  setEgress: defineApplicationCommand<
    'settings:set-egress',
    readonly [egress: EgressSettings],
    StoreResult<'setEgress'>
  >('settings:set-egress'),
  setAutoApply: defineApplicationCommand<
    'settings:set-auto-apply',
    readonly [enabled: boolean],
    StoreResult<'setAutoApply'>
  >('settings:set-auto-apply'),
  respondApproval: defineApplicationCommand<
    'egress:respond-approval',
    // One request object, matching what the preload bridge and the web bridge actually send. Declaring
    // two positional arguments here is what let the web path pass the object as the requestId.
    readonly [request: EgressApprovalRespondRequest],
    StoreResult<'respondEgressApproval'>
  >('egress:respond-approval'),
  setExternalComputeEndpoint: defineApplicationCommand<
    'settings:set-external-compute-endpoint',
    readonly [request: CreateExternalComputeEndpointRequest],
    StoreResult<'setExternalComputeEndpoint'>
  >('settings:set-external-compute-endpoint'),
  deleteExternalComputeEndpoint: defineApplicationCommand<
    'settings:delete-external-compute-endpoint',
    readonly [providerId: string],
    StoreResult<'deleteExternalComputeEndpoint'>
  >('settings:delete-external-compute-endpoint'),
  setNotificationsEnabled: defineApplicationCommand<
    'settings:set-notifications-enabled',
    readonly [request: SetNotificationsEnabledRequest],
    StoreResult<'setNotificationsEnabled'>
  >('settings:set-notifications-enabled'),
  setBuiltinAgent: defineApplicationCommand<
    'settings:set-builtin-agent',
    readonly [request: SetBuiltinAgentRequest],
    StoreResult<'setBuiltinAgent'>
  >('settings:set-builtin-agent'),
  setPackageMirror: defineApplicationCommand<
    'settings:set-package-mirror',
    readonly [request: SetPackageMirrorRequest],
    StoreResult<'setPackageMirror'>
  >('settings:set-package-mirror'),
  setProxy: defineApplicationCommand<
    'settings:set-proxy',
    readonly [proxy: ProxySettings],
    StoreResult<'setProxy'>
  >('settings:set-proxy'),
  validateProvider: defineApplicationCommand<
    'settings:validate-provider',
    readonly [request: ValidateProviderRequest],
    StoreResult<'validateProvider'>
  >('settings:validate-provider'),
  xaiOauthStart: defineApplicationCommand<
    'settings:xai-oauth-start',
    readonly [],
    { session: unknown; browserOpened: boolean }
  >('settings:xai-oauth-start'),
  xaiOauthComplete: defineApplicationCommand<
    'settings:xai-oauth-complete',
    readonly [
      request: {
        providerId: string
        session: {
          deviceCode: string
          userCode: string
          verificationUrl: string
          expiresIn: number
          interval: number
        }
      }
    ],
    StoreResult<'completeXaiSignIn'>
  >('settings:xai-oauth-complete'),
  xaiOauthRefresh: defineApplicationCommand<
    'settings:xai-oauth-refresh',
    readonly [request: { providerId: string }],
    StoreResult<'refreshXaiOauth'>
  >('settings:xai-oauth-refresh'),
  xaiOauthStatus: defineApplicationCommand<
    'settings:xai-oauth-status',
    readonly [request: { providerId: string }],
    StoreResult<'xaiOauthStatus'>
  >('settings:xai-oauth-status'),
  xaiOauthLogout: defineApplicationCommand<
    'settings:xai-oauth-logout',
    readonly [request: { providerId: string }],
    StoreResult<'logoutXai'>
  >('settings:xai-oauth-logout'),
  exportMcpServers: defineApplicationCommand<
    'settings:export-mcp-servers',
    readonly [],
    Record<string, unknown>
  >('settings:export-mcp-servers'),
  importMcpServers: defineApplicationCommand<
    'settings:import-mcp-servers',
    readonly [json: unknown],
    { imported: string[]; skipped: string[] }
  >('settings:import-mcp-servers'),
  // PureBio-agent is a downloadable runtime: the window asks for its state and asks to install or remove
  // it, nothing else (paths and URLs stay in main; the verifier decides what gets written).
  getPurebioRuntime: defineApplicationCommand<
    'settings:get-purebio-runtime',
    readonly [],
    PureBioRuntimeView
  >('settings:get-purebio-runtime'),
  installPurebioRuntime: defineApplicationCommand<
    'settings:install-purebio-runtime',
    readonly [],
    PureBioRuntimeInstallResult
  >('settings:install-purebio-runtime'),
  uninstallPurebioRuntime: defineApplicationCommand<
    'settings:uninstall-purebio-runtime',
    readonly [],
    PureBioRuntimeRemoveResult
  >('settings:uninstall-purebio-runtime')
})

const settingsCoreApplicationCommandGroup = defineApplicationCommandGroup('settings-core', [
  settingsCoreApplicationCommands.cancelClaudeLogin,
  settingsCoreApplicationCommands.cancelCodexLogin,
  settingsCoreApplicationCommands.cancelIsolatedClaudeLogin,
  settingsCoreApplicationCommands.checkEnvironment,
  settingsCoreApplicationCommands.detectClaude,
  settingsCoreApplicationCommands.detectCodebuddy,
  settingsCoreApplicationCommands.detectCodex,
  settingsCoreApplicationCommands.detectDeepSeekHarness,
  settingsCoreApplicationCommands.detectHermes,
  settingsCoreApplicationCommands.detectOpencode,
  settingsCoreApplicationCommands.executionProtection,
  settingsCoreApplicationCommands.skillAvailability,
  settingsCoreApplicationCommands.functionModels,
  settingsCoreApplicationCommands.getConnectorDetail,
  settingsCoreApplicationCommands.getMemory,
  settingsCoreApplicationCommands.getCredentials,
  settingsCoreApplicationCommands.getThirdPartyLicenses,
  settingsCoreApplicationCommands.getEgress,
  settingsCoreApplicationCommands.getAutoApply,
  settingsCoreApplicationCommands.getExternalComputeEndpoints,
  settingsCoreApplicationCommands.getPackageMirror,
  settingsCoreApplicationCommands.getProxy,
  settingsCoreApplicationCommands.getPreflight,
  settingsCoreApplicationCommands.getSettings,
  settingsCoreApplicationCommands.getSkillDetail,
  settingsCoreApplicationCommands.installClaude,
  settingsCoreApplicationCommands.installDeepSeekHarness,
  settingsCoreApplicationCommands.installCodebuddy,
  settingsCoreApplicationCommands.installCodex,
  settingsCoreApplicationCommands.installHermes,
  settingsCoreApplicationCommands.installOpencode,
  settingsCoreApplicationCommands.isEncryptionAvailable,
  settingsCoreApplicationCommands.isNpmAvailable,
  settingsCoreApplicationCommands.listAppIcons,
  settingsCoreApplicationCommands.getLocalParsingModels,
  settingsCoreApplicationCommands.downloadLocalParsingModel,
  settingsCoreApplicationCommands.listConnectors,
  settingsCoreApplicationCommands.listSkills,
  settingsCoreApplicationCommands.skillReuse,
  settingsCoreApplicationCommands.markOnboardingComplete,
  settingsCoreApplicationCommands.previewAgentHomeSkill,
  settingsCoreApplicationCommands.previewGitHubSkill,
  settingsCoreApplicationCommands.previewSkillZip,
  settingsCoreApplicationCommands.refreshProviderModels,
  settingsCoreApplicationCommands.scanRepoSkills,
  settingsCoreApplicationCommands.setAppIconVariant,
  settingsCoreApplicationCommands.setUiLanguage,
  settingsCoreApplicationCommands.setExportAuthor,
  settingsCoreApplicationCommands.setExportLicense,
  settingsCoreApplicationCommands.setClosePreference,
  settingsCoreApplicationCommands.setDefaultPermissionProfile,
  settingsCoreApplicationCommands.setMemory,
  settingsCoreApplicationCommands.setUseIntent,
  settingsCoreApplicationCommands.setCredential,
  settingsCoreApplicationCommands.deleteCredential,
  settingsCoreApplicationCommands.testCredential,
  settingsCoreApplicationCommands.setEgress,
  settingsCoreApplicationCommands.setAutoApply,
  settingsCoreApplicationCommands.respondApproval,
  settingsCoreApplicationCommands.setExternalComputeEndpoint,
  settingsCoreApplicationCommands.deleteExternalComputeEndpoint,
  settingsCoreApplicationCommands.setBuiltinAgent,
  settingsCoreApplicationCommands.setNotificationsEnabled,
  settingsCoreApplicationCommands.setPackageMirror,
  settingsCoreApplicationCommands.setProxy,
  settingsCoreApplicationCommands.validateProvider,
  settingsCoreApplicationCommands.xaiOauthStart,
  settingsCoreApplicationCommands.xaiOauthComplete,
  settingsCoreApplicationCommands.xaiOauthRefresh,
  settingsCoreApplicationCommands.xaiOauthStatus,
  settingsCoreApplicationCommands.xaiOauthLogout,
  settingsCoreApplicationCommands.exportMcpServers,
  settingsCoreApplicationCommands.importMcpServers,
  settingsCoreApplicationCommands.getPurebioRuntime,
  settingsCoreApplicationCommands.installPurebioRuntime,
  settingsCoreApplicationCommands.uninstallPurebioRuntime
] as const)

type CoreSettingsApplicationCommandDependencies = Readonly<{
  service: CoreSettingsCommandStore
  appearance: Pick<AppearanceSettingsWorkflows, 'setAppIconVariant'>
  emitInstallEvent: (event: ClaudeInstallEvent) => void
  listAppIconPreviews?: () => AppIconPreview[]
}>

const requireLocalCaller = (context: CallerContext, channel: string): void => {
  if (context.location !== 'local') {
    throw new Error(`Channel only available from the local app: ${channel}`)
  }
}

const registerCoreSettingsApplicationCommands = (
  registrar: ApplicationCommandRegistrar,
  dependencies: CoreSettingsApplicationCommandDependencies
): ApplicationCommandInstallation => {
  const scope = registrar.createScope()

  try {
    scope.registerGroup(settingsCoreApplicationCommandGroup, {
      'settings:cancel-claude-login': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:cancel-claude-login')
        return dependencies.service.cancelClaudeLogin()
      },
      'settings:cancel-codex-login': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:cancel-codex-login')
        return dependencies.service.cancelCodexLogin()
      },
      'settings:cancel-isolated-claude-login': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:cancel-isolated-claude-login')
        return dependencies.service.cancelClaudeIsolatedLogin()
      },
      'settings:check-environment': () => dependencies.service.checkEnvironment(),
      'settings:detect-claude': () => dependencies.service.detectClaude(),
      'settings:detect-codebuddy': () => dependencies.service.detectCodebuddy(),
      'settings:detect-deepseek-harness': () => dependencies.service.detectDeepSeekHarness(),
      'settings:detect-hermes': () => dependencies.service.detectHermes(),
      'settings:detect-codex': () => dependencies.service.detectCodex(),
      'settings:detect-opencode': () => dependencies.service.detectOpencode(),
      // One channel, two actions: the panel reads the matrix and writes the remote policy through the
      // same entry, and every write comes back with the freshly resolved matrix.
      // The availability matrix: one channel for reading it and for withholding skills from one target.
      'settings:skill-availability': async ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:skill-availability')
        const request = args[0]
        return {
          view:
            request.action === 'set'
              ? await dependencies.service.setSkillAvailabilityForTarget(
                  request.targetId,
                  request.disabledSkillIds
                )
              : await dependencies.service.getSkillAvailabilityView()
        }
      },
      'settings:function-models': async ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:function-models')
        const request = args[0]
        if (request.action === 'set') {
          return { models: await dependencies.service.setFunctionModels(request.models) }
        }
        if (request.action === 'events') {
          const [models, events] = await Promise.all([
            dependencies.service.getFunctionModels(),
            Promise.resolve(dependencies.service.getFunctionModelEvents())
          ])

          return { models, events }
        }
        if (request.action === 'detect') {
          // One real round trip, and the stored map travels back with it so the caller never renders a
          // detection result beside a setting that changed since.
          const [models, detected] = await Promise.all([
            dependencies.service.getFunctionModels(),
            dependencies.service.detectFunctionModel(request.functionId)
          ])

          return { models, detected }
        }
        if (request.action === 'probe') {
          // One immediate selection, returned with the refreshed setting and trail: the row, the result and
          // the history then describe the same moment instead of three different ones.
          // The probe is awaited BEFORE the other two reads: reading the trail in parallel with the run
          // that writes to it returns the entry before last, and the panel would then show a history that
          // stops one run short of the result beside it.
          const probe = await dependencies.service.probeFunctionModel(request.functionId)
          const [models, events] = await Promise.all([
            dependencies.service.getFunctionModels(),
            Promise.resolve(dependencies.service.getFunctionModelEvents())
          ])

          return { models, events, probe }
        }
        if (request.action === 'resolve') {
          const [models, resolved] = await Promise.all([
            dependencies.service.getFunctionModels(),
            dependencies.service.resolveFunctionModel(request.functionId)
          ])

          return { models, resolved }
        }

        return { models: await dependencies.service.getFunctionModels() }
      },
      'settings:execution-protection': async ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:execution-protection')
        const request = args[0]
        return request.action === 'set-remote-policy'
          ? await dependencies.service.setRemoteUnprotectedPolicy(request.policy)
          : { matrix: await dependencies.service.getExecutionProtectionMatrix() }
      },
      'settings:get-connector-detail': ({ args }) =>
        dependencies.service.getConnectorDetail(args[0]),
      'settings:get-package-mirror': () => dependencies.service.getPackageMirror(),
      'settings:get-preflight': () => dependencies.service.getPreflight(),
      'settings:get-settings': () => dependencies.service.getSettingsView(),
      'settings:get-skill-detail': ({ args }) => dependencies.service.getSkillDetail(args[0]),
      'settings:install-claude': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-claude')
        return dependencies.service.installClaude(args[0], dependencies.emitInstallEvent)
      },
      'settings:install-codex': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-codex')
        return dependencies.service.installCodex(args[0], dependencies.emitInstallEvent)
      },
      'settings:install-codebuddy': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-codebuddy')
        return dependencies.service.installCodebuddy(args[0], dependencies.emitInstallEvent)
      },
      'settings:install-deepseek-harness': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-deepseek-harness')
        return dependencies.service.installDeepSeekHarness(args[0], dependencies.emitInstallEvent)
      },
      'settings:install-hermes': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-hermes')
        return dependencies.service.installHermes(args[0], dependencies.emitInstallEvent)
      },
      'settings:install-opencode': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-opencode')
        return dependencies.service.installOpencode(args[0], dependencies.emitInstallEvent)
      },
      'settings:encryption-available': () => dependencies.service.isEncryptionAvailable(),
      'settings:npm-available': () => dependencies.service.isNpmAvailable(),
      'settings:list-app-icons': () => dependencies.listAppIconPreviews?.() ?? [],
      // v2.5.0 U3: what this build ships and what is on disk; and the one action that fetches a model.
      // The download is a network effect, so it is gated on a local caller and on explicit consent,
      // and every refusal is the fetch primitive's own answer.
      'settings:get-local-parsing-models': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:get-local-parsing-models')
        return readLocalParsingModels({
          cacheDir: resolveDataRoot(),
          override: process.env.PURESCIENCE_MODEL_WEIGHT_MANIFEST,
          resourcesPath: process.resourcesPath,
          fromDir: __dirname
        })
      },
      'settings:download-local-parsing-model': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:download-local-parsing-model')
        const request = args[0]
        return downloadLocalParsingModel({
          id: request?.id ?? '',
          consent: request?.consent === true,
          cacheDir: resolveDataRoot(),
          override: process.env.PURESCIENCE_MODEL_WEIGHT_MANIFEST,
          resourcesPath: process.resourcesPath,
          fromDir: __dirname
        })
      },
      'settings:list-connectors': () => dependencies.service.listConnectors(),
      'settings:list-skills': () => dependencies.service.listSkills(),
      'settings:skill-reuse': () => dependencies.service.skillReuse(),
      'settings:mark-onboarding-complete': () => dependencies.service.markOnboardingComplete(),
      'settings:preview-agent-home-skill': ({ args }) =>
        dependencies.service.previewAgentHomeSkill(args[0]),
      'settings:preview-github-skill': ({ args }) =>
        dependencies.service.previewGitHubSkill(args[0]),
      'settings:preview-skill-zip': ({ args }) => dependencies.service.previewSkillZip(args[0]),
      'settings:refresh-provider-models': ({ args }) =>
        dependencies.service.refreshProviderModels(args[0]),
      'settings:scan-repo-skills': ({ args }) => dependencies.service.scanRepoSkills(args[0]),
      'settings:set-app-icon-variant': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-app-icon-variant')
        return dependencies.appearance.setAppIconVariant(readAppIconVariant(args[0]))
      },
      'settings:set-ui-language': ({ args }) => {
        const language = readUiLanguage(args[0])
        // The command path takes no "clear the language" case: an empty report is ignored, not applied.
        if (language === undefined) throw new Error('A language tag is required.')
        return dependencies.service.setUiLanguage(language)
      },
      // 署名与许可会逐字写进导出包，所以在这里封顶长度、拒绝控制字符；不做「猜一个默认值」这种事。
      // 署名那条还带「个人/机构」，它只影响导出里的 `@type`；许可那条不带。
      'settings:set-export-author': ({ args }) =>
        dependencies.service.setExportAuthor(
          readAttributionValue(args[0]),
          readExportAuthorKind(args[0]),
          readExportAffiliation(args[0])
        ),
      'settings:set-export-license': ({ args }) =>
        dependencies.service.setExportLicense(readAttributionValue(args[0])),
      'settings:set-close-preference': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-close-preference')
        return dependencies.service.setClosePreference(readClosePreference(args[0]))
      },
      'settings:set-default-permission-profile': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-default-permission-profile')
        return dependencies.service.setDefaultPermissionProfile(
          readDefaultPermissionProfile(args[0])
        )
      },
      'settings:set-notifications-enabled': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-notifications-enabled')
        return dependencies.service.setNotificationsEnabled(readNotificationsEnabled(args[0]))
      },
      'settings:set-builtin-agent': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-builtin-agent')
        return dependencies.service.setBuiltinAgent(readBuiltinAgentRequest(args[0]))
      },
      'settings:get-memory': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:get-memory')
        return dependencies.service.getMemory()
      },
      'settings:set-memory': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-memory')
        return dependencies.service.setMemory(args[0])
      },
      'settings:set-use-intent': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-use-intent')
        return dependencies.service.setUseIntent(args[0])
      },
      'settings:list-credentials': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:list-credentials')
        return dependencies.service.listCredentials()
      },
      'settings:third-party-licenses': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:third-party-licenses')
        return dependencies.service.thirdPartyLicenses()
      },
      'settings:set-credential': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-credential')
        return dependencies.service.setCredential(args[0])
      },
      'settings:delete-credential': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:delete-credential')
        return dependencies.service.deleteCredential(args[0])
      },
      'settings:test-credential': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:test-credential')
        return dependencies.service.testCredential(args[0].id, args[0].secret)
      },
      'settings:get-egress': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:get-egress')
        return dependencies.service.getEgress()
      },
      'settings:get-auto-apply': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:get-auto-apply')
        return dependencies.service.getAutoApply()
      },
      'settings:get-proxy': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:get-proxy')
        return dependencies.service.getProxy()
      },
      'settings:set-proxy': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-proxy')
        return dependencies.service.setProxy(args[0])
      },
      'settings:set-egress': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-egress')
        return dependencies.service.setEgress(args[0])
      },
      'settings:set-auto-apply': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-auto-apply')
        return dependencies.service.setAutoApply(args[0])
      },
      'egress:respond-approval': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'egress:respond-approval')
        // One request object, the same shape the preload bridge passes. Reading two positional arguments
        // here made the lookup key the whole object, so every decision was dropped: the suspended request
        // ran to its timeout while the card stayed on screen.
        const request = args[0]
        return dependencies.service.respondEgressApproval(request.requestId, request.decision)
      },
      'settings:list-external-compute-endpoints': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:list-external-compute-endpoints')
        return dependencies.service.listExternalComputeEndpoints()
      },
      'settings:set-external-compute-endpoint': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-external-compute-endpoint')
        return dependencies.service.setExternalComputeEndpoint(args[0])
      },
      'settings:delete-external-compute-endpoint': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:delete-external-compute-endpoint')
        return dependencies.service.deleteExternalComputeEndpoint(args[0])
      },
      'settings:set-package-mirror': ({ args, callerContext }) => {
        requireLocalCaller(callerContext, 'settings:set-package-mirror')
        return dependencies.service.setPackageMirror(args[0])
      },
      'settings:validate-provider': ({ args }) => dependencies.service.validateProvider(args[0]),
      'settings:xai-oauth-start': () => dependencies.service.startXaiSignIn(),
      'settings:xai-oauth-complete': ({ args }) =>
        dependencies.service.completeXaiSignIn(args[0].providerId, args[0].session),
      'settings:xai-oauth-refresh': ({ args }) =>
        dependencies.service.refreshXaiOauth(args[0].providerId),
      'settings:xai-oauth-status': ({ args }) =>
        dependencies.service.xaiOauthStatus(args[0].providerId),
      'settings:xai-oauth-logout': ({ args }) => dependencies.service.logoutXai(args[0].providerId),
      'settings:export-mcp-servers': () => dependencies.service.exportMcpServers(),
      'settings:import-mcp-servers': ({ args }) => dependencies.service.importMcpServers(args[0]),
      'settings:get-purebio-runtime': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:get-purebio-runtime')
        return readPureBioRuntimeView()
      },
      'settings:install-purebio-runtime': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:install-purebio-runtime')
        return installPureBioRuntimeView()
      },
      'settings:uninstall-purebio-runtime': ({ callerContext }) => {
        requireLocalCaller(callerContext, 'settings:uninstall-purebio-runtime')
        return uninstallPureBioRuntimeView()
      }
    })
    return scope.complete()
  } catch (error) {
    scope.rollback()
    throw error
  }
}

export {
  registerCoreSettingsApplicationCommands,
  settingsCoreApplicationCommandGroup,
  settingsCoreApplicationCommands
}
export type { CoreSettingsApplicationCommandDependencies, CoreSettingsCommandStore }
