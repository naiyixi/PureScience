import { ipcMainHandle } from '../ipc-handler-registry'
import { resolveDataRoot } from '../storage-root'
import { downloadLocalParsingModel, readLocalParsingModels } from '../engines/local-parsing-models'
import {
  installPureBioRuntimeView,
  readPureBioRuntimeView,
  uninstallPureBioRuntimeView
} from '../agent-runtime/purebio-runtime-view'
import type { WebContents } from 'electron'

import { EGRESS_APPROVAL_CHANNEL, type EgressApprovalRespondRequest } from '../../shared/egress'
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
import type { ProxySettings } from '../../shared/proxy'

import {
  type AppIconPreview,
  type SetAppIconVariantRequest,
  type SetExportAttributionRequest,
  type SetUiLanguageRequest,
  type CreateSkillRequest,
  type DeleteProviderRequest,
  type DeleteSkillRequest,
  type ExportSkillRequest,
  type ExportSkillResult,
  type ForkImportedSkillRequest,
  type ImportAgentHomeSkillsRequest,
  type ImportSkillRequest,
  type ImportSkillZipRequest,
  type ImportSkillZipBatchRequest,
  type PreviewAgentHomeSkillRequest,
  type PreviewGitHubSkillRequest,
  type PreviewSkillZipRequest,
  type ScanRepoRequest,
  type InstallClaudeRequest,
  type InstallCodebuddyRequest,
  type InstallDeepSeekHarnessRequest,
  type InstallHermesRequest,
  type InstallCodexRequest,
  type InstallOpencodeRequest,
  type ClaudeInstallEvent,
  type RefreshProviderModelsRequest,
  type SetActiveProviderRequest,
  type SetAgentFrameworkRequest,
  type AddCustomServerRequest,
  type AuthenticateCustomServerRequest,
  type ConnectorTemplateSelectionResult,
  type ExportCustomServerTemplateRequest,
  type ExportCustomServerTemplateResult,
  type RemoveCustomServerRequest,
  type SelectCustomServerTemplateRequest,
  type SetCustomServerEnabledRequest,
  type UpdateCustomServerRequest,
  type SetConnectorAutoAllowRequest,
  type SetConnectorEnabledRequest,
  type SetConnectorsEnabledRequest,
  type SetNcbiCredentialsRequest,
  type SetPackageMirrorRequest,
  type SetClosePreferenceRequest,
  type SetDefaultPermissionProfileRequest,
  type SetConversationSkillImportEnabledRequest,
  type SetChemistryToolsEnabledRequest,
  type SetNotificationsEnabledRequest,
  type SetReasoningEffortRequest,
  type SetSkillEnabledRequest,
  type SetToolPermissionRequest,
  type SetVisionModelRequest,
  type SetScenarioModelRequest,
  type UpdateSkillRequest,
  type UpsertProviderRequest,
  type ValidateProviderRequest,
  type MemorySettings,
  type SetCredentialRequest,
  type TestCredentialRequest,
  type EgressSettings,
  type CreateExternalComputeEndpointRequest
} from '../../shared/settings'
import { SettingsService } from './service'
import type { SettingsWorkflows } from './workflows'
import { createLogger } from '../logger'
import type { SkillExportArchive } from '../skills/export'
import { broadcastToRenderers } from '../renderer-broadcast'
import {
  readAppIconVariant,
  readAttributionValue,
  readExportAffiliation,
  readExportAuthorKind,
  readClosePreference,
  readDefaultPermissionProfile,
  readConversationSkillImportEnabled,
  readChemistryToolsEnabled,
  readIsolatedClaudeToken,
  readNotificationsEnabled,
  readReasoningEffort,
  readUiLanguage
} from './transport-validation'
import { readBuiltinAgentRequest } from '../../shared/builtin-agent'

const log = createLogger('settings-ipc')

// IPC channel names for the settings/onboarding surface. Kept together so preload and main agree.
// Carries both log lines and progress ticks (a `ClaudeInstallEvent` discriminated union).
const SETTINGS_INSTALL_LOG_CHANNEL = 'settings:install-log'

export type SettingsIpcOptions = {
  service: SettingsService
  workflows: SettingsWorkflows
  // Renders the built-in icon variants to preview data URLs for the Appearance picker. Absent means
  // the picker gets an empty list (no bundled assets available, e.g. an environment without them).
  listAppIconPreviews?: () => AppIconPreview[]
  connectorTemplateFiles?: {
    select(): Promise<
      { cancelled: true } | { cancelled: false; fileName: string; contents: string }
    >
    save(suggestedFileName: string, contents: string, sender: WebContents): Promise<boolean>
  }
  skillExportFiles?: {
    save(archive: SkillExportArchive, sender: WebContents): Promise<ExportSkillResult>
  }
}

// Streams one install event (log line or progress tick) to every open renderer window.
const broadcastInstallEvent = (event: ClaudeInstallEvent): void => {
  broadcastToRenderers(SETTINGS_INSTALL_LOG_CHANNEL, event)
}

// Registers renderer-callable settings commands. Secret handling stays entirely in the service; the
// handlers only marshal typed requests and forward install log streaming.
const registerSettingsIpcHandlers = ({
  service,
  workflows,
  listAppIconPreviews,
  connectorTemplateFiles,
  skillExportFiles
}: SettingsIpcOptions): void => {
  // Blocked egress destinations surface as in-conversation approval cards; the renderer's
  // decision settles the suspended request (deny / allow once / allow always).
  service.onEgressApprovalRequest = (request) => {
    broadcastToRenderers(EGRESS_APPROVAL_CHANNEL, request)
  }
  ipcMainHandle('egress:respond-approval', (_event, request: EgressApprovalRespondRequest) =>
    service.respondEgressApproval(request.requestId, request.decision)
  )
  ipcMainHandle('settings:get-preflight', () => service.getPreflight())
  ipcMainHandle('settings:get-settings', () => service.getSettingsView())
  ipcMainHandle('settings:encryption-available', () => service.isEncryptionAvailable())
  ipcMainHandle('settings:npm-available', () => service.isNpmAvailable())
  ipcMainHandle('settings:check-environment', () => service.checkEnvironment())
  ipcMainHandle('settings:detect-claude', () => service.detectClaude())
  ipcMainHandle('settings:detect-opencode', () => service.detectOpencode())
  ipcMainHandle('settings:detect-codebuddy', () => service.detectCodebuddy())
  ipcMainHandle('settings:detect-codex', () => service.detectCodex())
  ipcMainHandle('settings:detect-hermes', () => service.detectHermes())
  ipcMainHandle('settings:detect-deepseek-harness', () => service.detectDeepSeekHarness())
  ipcMainHandle('settings:install-opencode', (_event, request: InstallOpencodeRequest) =>
    service.installOpencode(request, broadcastInstallEvent)
  )
  ipcMainHandle('settings:install-codex', (_event, request: InstallCodexRequest) =>
    service.installCodex(request, broadcastInstallEvent)
  )
  ipcMainHandle('settings:install-codebuddy', (_event, request: InstallCodebuddyRequest) =>
    service.installCodebuddy(request, broadcastInstallEvent)
  )

  ipcMainHandle('settings:install-claude', (_event, request: InstallClaudeRequest) =>
    service.installClaude(request, broadcastInstallEvent)
  )

  // 五、六两个后端: 命令表里早有定义, 但 Electron 这条桥是逐个通道显式挂的 —— 漏了这一处, 渲染层点
  // "安装"就只会拿到 "No handler registered for 'settings:install-hermes'"。安装通道必须在这里,
  // 不在命令表里。
  ipcMainHandle('settings:install-hermes', (_event, request: InstallHermesRequest) =>
    service.installHermes(request, broadcastInstallEvent)
  )

  ipcMainHandle(
    'settings:install-deepseek-harness',
    (_event, request: InstallDeepSeekHarnessRequest) =>
      service.installDeepSeekHarness(request, broadcastInstallEvent)
  )

  ipcMainHandle('settings:uninstall-claude', () =>
    workflows.runtime.uninstallRuntime('uninstallClaude', 'claude-code')
  )

  ipcMainHandle('settings:uninstall-opencode', () =>
    workflows.runtime.uninstallRuntime('uninstallOpencode', 'opencode')
  )

  ipcMainHandle('settings:uninstall-codex', () =>
    workflows.runtime.uninstallRuntime('uninstallCodex', 'codex')
  )

  ipcMainHandle('settings:upsert-provider', (_event, request: UpsertProviderRequest) =>
    workflows.runtime.upsertProvider(request)
  )
  ipcMainHandle('settings:delete-provider', (_event, request: DeleteProviderRequest) =>
    workflows.runtime.deleteProvider(request.id)
  )
  ipcMainHandle('settings:set-active-provider', (_event, request: SetActiveProviderRequest) =>
    workflows.runtime.setActiveProvider(request)
  )
  ipcMainHandle('settings:xai-oauth-start', () => workflows.runtime.startXaiSignIn())
  ipcMainHandle(
    'settings:xai-oauth-complete',
    async (
      _event,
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
    ) => {
      await workflows.runtime.completeXaiSignIn(request.providerId, request.session)
    }
  )
  ipcMainHandle('settings:xai-oauth-refresh', (_event, request: { providerId: string }) =>
    workflows.runtime.refreshXaiOauth(request.providerId)
  )
  ipcMainHandle('settings:xai-oauth-status', (_event, request: { providerId: string }) =>
    workflows.runtime.xaiOauthStatus(request.providerId)
  )
  ipcMainHandle('settings:xai-oauth-logout', (_event, request: { providerId: string }) =>
    workflows.runtime.logoutXai(request.providerId)
  )
  ipcMainHandle(
    'settings:set-agent-framework',
    async (_event, request: SetAgentFrameworkRequest) => {
      log.info('set agent framework requested', { id: request.id })
      return workflows.runtime.setAgentFramework(request)
    }
  )
  ipcMainHandle('settings:set-vision-model', async (_event, request: SetVisionModelRequest) => {
    log.info('set vision model requested', { enabled: request.configuration !== undefined })
    return service.setVisionModel(request.configuration)
  })
  ipcMainHandle('settings:set-scenario-model', async (_event, request: SetScenarioModelRequest) => {
    log.info('set scenario model requested', { scenario: request.scenario })
    return service.setScenarioModel(request)
  })
  ipcMainHandle(
    'settings:set-reasoning-effort',
    async (_event, request: SetReasoningEffortRequest) => {
      const effort = readReasoningEffort(request)
      log.info('set reasoning effort requested', { effort })
      return workflows.runtime.setReasoningEffort({ effort })
    }
  )
  ipcMainHandle('settings:set-builtin-agent', async (_event, request: unknown) => {
    const parsed = readBuiltinAgentRequest(request)
    log.info('set builtin agent requested', { enabled: parsed.enabled })
    return service.setBuiltinAgent(parsed)
  })
  ipcMainHandle(
    'settings:set-notifications-enabled',
    async (_event, request: SetNotificationsEnabledRequest) => {
      const enabled = readNotificationsEnabled(request)
      log.info('set notifications enabled requested', { enabled })
      return service.setNotificationsEnabled(enabled)
    }
  )
  ipcMainHandle(
    'settings:set-conversation-skill-import-enabled',
    async (_event, request: SetConversationSkillImportEnabledRequest) => {
      const enabled = readConversationSkillImportEnabled(request)
      log.info('set conversation Skill import enabled requested', { enabled })
      return workflows.skills.setConversationSkillImportEnabled({ enabled })
    }
  )
  ipcMainHandle(
    'settings:set-chemistry-tools-enabled',
    async (_event, request: SetChemistryToolsEnabledRequest) => {
      const enabled = readChemistryToolsEnabled(request)
      log.info('set chemistry tools enabled requested', { enabled })
      return workflows.tools.setChemistryToolsEnabled({ enabled })
    }
  )
  ipcMainHandle(
    'settings:set-close-preference',
    async (_event, request: SetClosePreferenceRequest) => {
      const preference = readClosePreference(request)
      log.info('set close preference requested', { preference: preference ?? 'ask' })
      return service.setClosePreference(preference)
    }
  )
  ipcMainHandle(
    'settings:set-default-permission-profile',
    async (_event, request: SetDefaultPermissionProfileRequest) => {
      const profile = readDefaultPermissionProfile(request)
      log.info('set default permission profile requested', { profile })
      return service.setDefaultPermissionProfile(profile)
    }
  )
  ipcMainHandle('settings:list-app-icons', (): AppIconPreview[] => listAppIconPreviews?.() ?? [])
  // Local parsing models (v2.5.0): what this build ships, and the one way to fetch one. The view
  // carries no path and no url; the refusals belong to the fetch primitive, not to this handler.
  ipcMainHandle('settings:get-local-parsing-models', () =>
    readLocalParsingModels({
      cacheDir: resolveDataRoot(),
      override: process.env.PURESCIENCE_MODEL_WEIGHT_MANIFEST,
      resourcesPath: process.resourcesPath,
      fromDir: __dirname
    })
  )
  ipcMainHandle(
    'settings:download-local-parsing-model',
    (_event, request: { id: string; consent: boolean }) =>
      downloadLocalParsingModel({
        id: request?.id ?? '',
        consent: request?.consent === true,
        cacheDir: resolveDataRoot(),
        override: process.env.PURESCIENCE_MODEL_WEIGHT_MANIFEST,
        resourcesPath: process.resourcesPath,
        fromDir: __dirname
      })
  )
  // PureBio-agent is a downloadable runtime: one channel reads its state (status + pinned version/sha, no
  // paths), one installs the published bundle (download → sha256 verify → atomic move, all in main), one
  // removes the downloaded tree again (back to not-installed).
  ipcMainHandle('settings:get-purebio-runtime', () => readPureBioRuntimeView())
  ipcMainHandle('settings:install-purebio-runtime', () => installPureBioRuntimeView())
  ipcMainHandle('settings:uninstall-purebio-runtime', () => uninstallPureBioRuntimeView())
  ipcMainHandle(
    'settings:set-app-icon-variant',
    async (_event, request: SetAppIconVariantRequest) => {
      const variant = readAppIconVariant(request)
      log.info('set app icon variant requested', { variant })
      return workflows.appearance.setAppIconVariant(variant)
    }
  )
  // 导出署名 / 机构 / 许可：RO-Crate 里 author、affiliation、license 的唯一来源。
  // 这两个通道此前**只在抽象层里定义过**，没有在这里注册 —— 于是渲染进程每次调用都是
  // `No handler registered`，用户填的署名从来没进过包。校验走与抽象层同一套函数，避免两条路径分叉。
  ipcMainHandle(
    'settings:set-export-author',
    async (_event, request: SetExportAttributionRequest) => {
      const author = readAttributionValue(request)
      const kind = readExportAuthorKind(request)
      const affiliation = readExportAffiliation(request)
      log.info('set export author requested', {
        hasAuthor: !!author,
        kind,
        hasAffiliation: !!affiliation
      })
      return service.setExportAuthor(author, kind, affiliation)
    }
  )
  ipcMainHandle(
    'settings:set-export-license',
    async (_event, request: SetExportAttributionRequest) => {
      const license = readAttributionValue(request)
      log.info('set export license requested', { hasLicense: !!license })
      return service.setExportLicense(license)
    }
  )
  // The interface language the renderer is showing. Recorded so main-process prose written while no
  // window is open (a background delivery's continuation turn) speaks the same language.
  ipcMainHandle('settings:set-ui-language', async (_event, request: SetUiLanguageRequest) => {
    const language = readUiLanguage(request)
    if (language === undefined) return undefined
    log.info('set ui language requested', { language })
    return service.setUiLanguage(language)
  })
  ipcMainHandle('settings:validate-provider', (_event, request: ValidateProviderRequest) =>
    service.validateProvider(request)
  )
  ipcMainHandle('settings:cancel-codex-login', () => service.cancelCodexLogin())
  ipcMainHandle('settings:cancel-claude-login', () => service.cancelClaudeLogin())
  ipcMainHandle('settings:login-shared-claude', () => workflows.runtime.loginClaudeShared())
  ipcMainHandle('settings:logout-shared-claude', () => workflows.runtime.logoutClaudeShared())
  ipcMainHandle('settings:login-isolated-claude', (_event, token: string) =>
    workflows.runtime.loginIsolatedClaude(readIsolatedClaudeToken(token))
  )
  ipcMainHandle('settings:login-isolated-claude-browser', () =>
    workflows.runtime.loginIsolatedClaudeBrowser()
  )
  ipcMainHandle('settings:cancel-isolated-claude-login', async () => {
    await service.cancelClaudeIsolatedLogin()
  })
  ipcMainHandle('settings:logout-isolated-claude', () => workflows.runtime.logoutIsolatedClaude())
  ipcMainHandle('settings:login-isolated-codex', () => workflows.runtime.loginIsolatedCodex())
  ipcMainHandle('settings:logout-isolated-codex', () => workflows.runtime.logoutIsolatedCodex())
  ipcMainHandle(
    'settings:refresh-provider-models',
    (_event, request: RefreshProviderModelsRequest) => service.refreshProviderModels(request)
  )
  ipcMainHandle('settings:mark-onboarding-complete', () => service.markOnboardingComplete())

  ipcMainHandle('settings:get-package-mirror', () => service.getPackageMirror())
  ipcMainHandle('settings:set-package-mirror', (_event, request: SetPackageMirrorRequest) =>
    service.setPackageMirror(request)
  )

  ipcMainHandle('settings:get-memory', () => service.getMemory())
  ipcMainHandle('settings:set-use-intent', (_, useIntent: 'commercial' | 'non-commercial') =>
    service.setUseIntent(useIntent)
  )
  ipcMainHandle('settings:set-memory', (_event, memory: MemorySettings) =>
    service.setMemory(memory)
  )

  ipcMainHandle('settings:list-credentials', () => service.listCredentials())
  ipcMainHandle('settings:third-party-licenses', () => service.thirdPartyLicenses())
  ipcMainHandle('settings:set-credential', (_event, request: SetCredentialRequest) =>
    service.setCredential(request)
  )
  ipcMainHandle('settings:delete-credential', (_event, id: string) => service.deleteCredential(id))
  ipcMainHandle('settings:test-credential', (_event, request: TestCredentialRequest) =>
    service.testCredential(request.id, request.secret)
  )

  ipcMainHandle('settings:get-egress', () => service.getEgress())
  ipcMainHandle('settings:set-egress', (_event, egress: EgressSettings) =>
    service.setEgress(egress)
  )
  ipcMainHandle('settings:get-auto-apply', () => service.getAutoApply())
  ipcMainHandle('settings:set-auto-apply', (_event, enabled: boolean) =>
    service.setAutoApply(enabled)
  )
  ipcMainHandle('settings:get-proxy', () => service.getProxy())
  ipcMainHandle('settings:set-proxy', (_event, proxy: ProxySettings) => service.setProxy(proxy))

  // These three are application commands (registered for the local-web/CLI surface in
  // `settings/application-commands.ts`) and the window calls all three, but nothing served them on the
  // ELECTRON bus — so every one of them rejected with "No handler registered for 'settings:…'" and the
  // panels built on them read "this window cannot read the settings" with inert buttons. Probed on the real
  // window: all three dead while their siblings answered. The bodies below mirror the command handlers
  // one-for-one, so the two surfaces cannot drift into different behaviour.
  ipcMainHandle(
    'settings:function-models',
    async (_event, request: FunctionModelCommandRequest): Promise<FunctionModelCommandResult> => {
      if (request.action === 'set') {
        return { models: await service.setFunctionModels(request.models) }
      }
      if (request.action === 'events') {
        return {
          models: await service.getFunctionModels(),
          events: await Promise.resolve(service.getFunctionModelEvents())
        }
      }
      if (request.action === 'detect') {
        const [models, detected] = await Promise.all([
          service.getFunctionModels(),
          service.detectFunctionModel(request.functionId)
        ])
        return { models, detected }
      }
      if (request.action === 'probe') {
        // Awaited before the other two reads: the trail is written by the run this asks for, and reading it in
        // parallel would return the entry before last.
        const probe = await service.probeFunctionModel(request.functionId)
        const [models, events] = await Promise.all([
          service.getFunctionModels(),
          Promise.resolve(service.getFunctionModelEvents())
        ])
        return { models, events, probe }
      }
      if (request.action === 'resolve') {
        const [models, resolved] = await Promise.all([
          service.getFunctionModels(),
          service.resolveFunctionModel(request.functionId)
        ])
        return { models, resolved }
      }

      return { models: await service.getFunctionModels() }
    }
  )

  ipcMainHandle(
    'settings:skill-availability',
    async (
      _event,
      request: SkillAvailabilityCommandRequest
    ): Promise<SkillAvailabilityCommandResult> => ({
      view:
        request.action === 'set'
          ? await service.setSkillAvailabilityForTarget(request.targetId, request.disabledSkillIds)
          : await service.getSkillAvailabilityView()
    })
  )

  ipcMainHandle(
    'settings:execution-protection',
    async (
      _event,
      request: ExecutionProtectionCommandRequest
    ): Promise<ExecutionProtectionCommandResult> =>
      request.action === 'set-remote-policy'
        ? await service.setRemoteUnprotectedPolicy(request.policy)
        : { matrix: await service.getExecutionProtectionMatrix() }
  )

  ipcMainHandle('settings:list-external-compute-endpoints', () =>
    service.listExternalComputeEndpoints()
  )
  ipcMainHandle(
    'settings:set-external-compute-endpoint',
    (_event, request: CreateExternalComputeEndpointRequest) =>
      service.setExternalComputeEndpoint(request)
  )
  ipcMainHandle('settings:delete-external-compute-endpoint', (_event, providerId: string) =>
    service.deleteExternalComputeEndpoint(providerId)
  )

  ipcMainHandle('settings:list-skills', () => service.listSkills())
  ipcMainHandle('settings:skill-reuse', () => service.skillReuse())
  ipcMainHandle('settings:get-skill-detail', (_event, id: string) => service.getSkillDetail(id))
  ipcMainHandle('settings:export-skill', async (event, request: ExportSkillRequest) => {
    if (!skillExportFiles) throw new Error('Skill export is unavailable')
    return skillExportFiles.save(await service.buildSkillExport(request.id), event.sender)
  })
  ipcMainHandle('settings:set-skill-enabled', (_event, request: SetSkillEnabledRequest) =>
    workflows.skills.setSkillEnabled(request)
  )
  ipcMainHandle('settings:create-skill', (_event, request: CreateSkillRequest) =>
    workflows.skills.createSkill(request)
  )
  ipcMainHandle('settings:update-skill', (_event, request: UpdateSkillRequest) =>
    workflows.skills.updateSkill(request)
  )
  ipcMainHandle('settings:fork-imported-skill', (_event, request: ForkImportedSkillRequest) =>
    workflows.skills.forkImportedSkill(request)
  )
  ipcMainHandle('settings:delete-skill', (_event, request: DeleteSkillRequest) =>
    workflows.skills.deleteSkill(request)
  )
  ipcMainHandle('settings:import-skill', (_event, request: ImportSkillRequest) =>
    workflows.skills.importSkill(request)
  )
  ipcMainHandle('settings:import-skill-zip', (_event, request: ImportSkillZipRequest) =>
    workflows.skills.importSkillZip(request)
  )
  ipcMainHandle('settings:import-skill-zip-batch', (_event, request: ImportSkillZipBatchRequest) =>
    workflows.skills.importSkillZipBatch(request)
  )
  ipcMainHandle('settings:preview-skill-zip', (_event, request: PreviewSkillZipRequest) =>
    service.previewSkillZip(request)
  )
  ipcMainHandle('settings:preview-github-skill', (_event, request: PreviewGitHubSkillRequest) =>
    service.previewGitHubSkill(request)
  )
  ipcMainHandle('settings:scan-repo-skills', (_event, request: ScanRepoRequest) =>
    service.scanRepoSkills(request)
  )
  // Lists the generic global skill source plus the active framework's source. Read-only — the
  // renderer submits checked source-id/slug pairs through the batch import handler below.
  ipcMainHandle('settings:list-agent-home-skills', () => service.listAgentHomeSkills())
  ipcMainHandle(
    'settings:preview-agent-home-skill',
    (_event, request: PreviewAgentHomeSkillRequest) => service.previewAgentHomeSkill(request)
  )
  ipcMainHandle(
    'settings:import-agent-home-skills',
    (_event, request: ImportAgentHomeSkillsRequest) =>
      workflows.skills.importAgentHomeSkills(request)
  )

  ipcMainHandle('settings:list-connectors', () => service.listConnectors())
  ipcMainHandle('settings:preview-custom-server-template-export', (_event, id: string) =>
    service.previewCustomServerTemplateExport(id)
  )
  ipcMainHandle(
    'settings:select-custom-server-template',
    async (
      _event,
      request?: SelectCustomServerTemplateRequest
    ): Promise<ConnectorTemplateSelectionResult> => {
      if (request) {
        return {
          cancelled: false,
          fileName: request.fileName,
          preview: await service.previewCustomServerTemplateImport(request.contents)
        }
      }
      if (!connectorTemplateFiles) throw new Error('Connector configuration files are unavailable')
      const selected = await connectorTemplateFiles.select()
      if (selected.cancelled) return selected
      return {
        cancelled: false,
        fileName: selected.fileName,
        preview: await service.previewCustomServerTemplateImport(selected.contents)
      }
    }
  )
  ipcMainHandle(
    'settings:export-custom-server-template',
    async (
      event,
      request: ExportCustomServerTemplateRequest
    ): Promise<ExportCustomServerTemplateResult> => {
      if (!connectorTemplateFiles) throw new Error('Connector configuration files are unavailable')
      const result = await service.buildCustomServerTemplateExport(request.id)
      if (
        !result.preview.ready ||
        !result.preview.digest ||
        !result.preview.suggestedFileName ||
        !result.contents
      ) {
        throw new Error('Connector configuration is not safe to export')
      }
      if (result.preview.digest !== request.expectedDigest) {
        throw new Error('Connector configuration changed after preview; review it again')
      }
      return {
        saved: await connectorTemplateFiles.save(
          result.preview.suggestedFileName,
          result.contents,
          event.sender
        )
      }
    }
  )
  ipcMainHandle('settings:get-connector-detail', (_event, id: string) =>
    service.getConnectorDetail(id)
  )
  ipcMainHandle('settings:set-connector-enabled', (_event, request: SetConnectorEnabledRequest) =>
    workflows.connectors.setConnectorEnabled(request)
  )
  // Bulk changes go through the same single-connector path, one item at a time, and come back with one
  // outcome per requested connector.
  ipcMainHandle('settings:set-connectors-enabled', (_event, request: SetConnectorsEnabledRequest) =>
    workflows.connectors.setConnectorsEnabled(request)
  )
  ipcMainHandle(
    'settings:set-connector-auto-allow',
    (_event, request: SetConnectorAutoAllowRequest) =>
      workflows.connectors.setConnectorAutoAllow(request)
  )
  ipcMainHandle('settings:set-tool-permission', (_event, request: SetToolPermissionRequest) =>
    workflows.connectors.setToolPermission(request)
  )
  // IC21: sign out of a user-added OAuth server — clears the durable token state and drops the live client.
  ipcMainHandle('settings:sign-out-custom-server', (_event, request: { id: string }) =>
    workflows.connectors.signOutCustomServer(request)
  )
  // IC23: probe a user-added server and report what it advertises (or why it did not answer).
  ipcMainHandle('settings:test-custom-server', (_event, request: { id: string }) =>
    workflows.connectors.testCustomServer(request)
  )
  ipcMainHandle('settings:set-ncbi-credentials', (_event, request: SetNcbiCredentialsRequest) =>
    workflows.connectors.setNcbiCredentials(request)
  )
  ipcMainHandle('settings:add-custom-server', (_event, request: AddCustomServerRequest) =>
    workflows.connectors.addCustomServer(request)
  )
  ipcMainHandle('settings:export-mcp-servers', () => workflows.connectors.exportMcpServers())
  ipcMainHandle('settings:import-mcp-servers', (_event, json: unknown) =>
    workflows.connectors.importMcpServers(json)
  )
  ipcMainHandle(
    'settings:set-custom-server-enabled',
    (_event, request: SetCustomServerEnabledRequest) =>
      workflows.connectors.setCustomServerEnabled(request)
  )
  ipcMainHandle('settings:remove-custom-server', (_event, request: RemoveCustomServerRequest) =>
    workflows.connectors.removeCustomServer(request)
  )
  ipcMainHandle('settings:update-custom-server', (_event, request: UpdateCustomServerRequest) =>
    workflows.connectors.updateCustomServer(request)
  )
  ipcMainHandle(
    'settings:authenticate-custom-server',
    (_event, request: AuthenticateCustomServerRequest) =>
      workflows.connectors.authenticateCustomServer(request)
  )
  ipcMainHandle(
    'settings:cancel-custom-server-authentication',
    (_event, request: AuthenticateCustomServerRequest) =>
      workflows.connectors.cancelCustomServerAuthentication(request)
  )
  // Compute file browser bookmarks: keyed by provider_id in settings.computeBookmarks.
  ipcMainHandle('compute:bookmarks:get', (_event, providerId: string) =>
    service.getComputeBookmarks(providerId)
  )
  ipcMainHandle('compute:bookmarks:set', (_event, providerId: string, folders: string[]) =>
    service.setComputeBookmarks(providerId, folders)
  )
}

export { SETTINGS_INSTALL_LOG_CHANNEL, registerSettingsIpcHandlers }
