import type { BuiltinAgentPreference } from '../../shared/builtin-agent'
import type {
  AppIconVariant,
  ChatApiEndpoint,
  ClaudeSubscriptionProviderId,
  ClaudeInfo,
  CodexSubscriptionAuthMode,
  CodexInfo,
  ExportAuthorKind,
  MemorySettings,
  ProviderType,
  ProviderValidationFailure,
  ReasoningEffort,
  StoredCredential
} from '../../shared/settings'
import type { EgressSettings } from '../../shared/egress'
import type { ProxySettings } from '../../shared/proxy'
import type { ExecutionProtectionSettings } from '../../shared/execution-protection'
import type { ExternalComputeEndpoint } from '../../shared/compute'
import type { FunctionModels } from '../../shared/function-models'
import type { SkillAvailability } from '../../shared/skill-availability'
import { SETTINGS_FILE_VERSION } from '../../shared/settings'
import type { OfficialVendorId } from '../../shared/provider-registry'
import type { PermissionProfileId } from '../../shared/permission-profiles'
import type { VisionModelConfiguration } from '../../shared/settings'
import type { ScenarioModels } from '../../shared/settings'
import type {
  CustomReasoningEffortTransport,
  ReasoningEffortPresetSetting
} from '../../shared/reasoning-effort'
import type { PackageMirror } from '../../shared/mirror'
import type { NotebookLanguage } from '../../shared/notebook'
import type { RuntimeEnablement, RuntimeSelection } from '../../shared/notebook-runtime'
import type { CloseActionPreference } from '../../shared/window-controls'
import type { AgentFrameworkId } from '../agent-framework'
import type {
  OAuthClientInformationMixed,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'

// Main-process-only stored shapes for settings.json. These carry the encrypted key reference and a
// non-secret masked hint; the plaintext key never lives here (only transiently in service memory).

// A single stored provider record. `keyRef` is a safeStorage ciphertext (see crypto.ts); `keyMask`
// is a non-secret display hint recomputed whenever the key changes. For official providers the base
// URL and model catalog come from the registry (via vendorId/region), so `baseUrl` stays unset.
export type StoredProvider = {
  id: string
  type: ProviderType
  // Records whether the app-owned Codex profile came from an import or an in-app sign-in. Runtime
  // behavior still keys on the normalized codex-isolated provider type.
  codexAuthMode?: CodexSubscriptionAuthMode
  name: string
  // Which chat APIs a custom gateway speaks. Official providers derive it from the registry; absent
  // means ['anthropic'] (all pre-existing providers). Legacy records may carry the removed scalar
  // `apiType` on disk; the repository migrates it to this field on read.
  apiEndpoints?: ChatApiEndpoint[]
  baseUrl?: string
  // A plaintext (non-loopback http) endpoint is refused unless this provider opts in explicitly: the
  // API key and every message would go out unencrypted. Absent = not allowed.
  allowInsecureEndpoint?: boolean
  model?: string
  // Optional custom-model override. Absence is meaningful and resolves to the shared 200k default.
  contextWindow?: number
  // Optional custom-model input cap (max prompt tokens). Absence means no explicit cap.
  maxInputTokens?: number
  // Optional custom-model output cap (max completion tokens). Absence means no explicit cap.
  maxOutputTokens?: number
  supportsImageInput?: boolean
  // xAI Grok OAuth subscription tokens (encrypted keyRefs). Absent until the user signs in.
  xaiOauth?: {
    accessTokenRef: string
    refreshTokenRef?: string
    expiresAt: number
  }
  // Custom-model effort capability. Absence resolves to the standard five-level preset.
  reasoningEffortPreset?: ReasoningEffortPresetSetting
  // Custom-gateway request shape. Absence resolves to the literal `reasoning_effort` field.
  reasoningEffortTransport?: CustomReasoningEffortTransport
  // Set for official-vendor providers only.
  vendorId?: OfficialVendorId
  region?: string
  // Model ids fetched live from the vendor (via "refresh from vendor"). When present, these take
  // precedence over the bundled registry catalog for this provider.
  fetchedModels?: string[]
  keyRef?: string
  keyMask?: string
  // Timestamp of the last successful connectivity/key check on the provider's first model.
  lastValidatedAt?: number
  // Estimated expiry of a stored credential, used to surface "expires <date>" on the Settings card.
  // Only set for credential types that have a known bounded lifetime: today that is the Claude
  // `claude setup-token` (Anthropic documents a one-year lifetime) and a codex subscription sign-in
  // (whose expiry Anthropic / OpenAI surface on the auth status). Stored in epoch ms.
  expiresAt?: number
  // Recorded when a validation fails; cleared on the next success or a credential change. Kept so the
  // "unverified" warning survives a restart.
  lastValidationFailure?: ProviderValidationFailure
  // claude-shared credentials live in the user's global profile and cannot be removed safely by the
  // app. This timestamp records an app-local disconnect so PureScience stops using that profile
  // until the user explicitly signs in again.
  disconnectedAt?: number
}

export type StoredCustomMcpOAuthConfig = {
  clientMetadataUrl?: string
  authorizationServerUrl?: string
  scopes?: string[]
}

// The OAuth state is serialized into one encrypted safeStorage value. `oauthState` is a transient
// main-process projection populated by ConnectorSettingsModule; it is never written to settings.json
// and never sent to the renderer.
export type StoredCustomMcpOAuthState = {
  tokens?: OAuthTokens
  clientInformation?: OAuthClientInformationMixed
  discoveryState?: OAuthDiscoveryState
}

// A user-added custom MCP server. Secret values are stored as safeStorage refs and decrypted only in
// the main process when constructing the MCP transport.
export type StoredCustomMcpServer = {
  id: string
  // Added after custom Connectors shipped. Older records derive it from immutable `name` on read.
  slug?: string
  name: string
  transport: 'stdio' | 'streamable_http' | 'sse'
  command?: string
  args?: string[]
  // Legacy plaintext fields are read only for one-time migration; new writes use the ref maps below.
  env?: Record<string, string>
  envRefs?: Record<string, string>
  url?: string
  // Static auth headers (e.g. Authorization) sent with every request on remote transports.
  headers?: Record<string, string>
  headerRefs?: Record<string, string>
  oauth?: StoredCustomMcpOAuthConfig
  oauthRef?: string
  oauthState?: StoredCustomMcpOAuthState
  enabled: boolean
  // Timestamp of the user's explicit add-time trust confirmation (see plan §3.5).
  trustedAt?: number
  description?: string
}

// Connector enablement and non-secret settings. `ncbiApiKeyRef` is a safeStorage ciphertext
// reference, like `StoredProvider.keyRef`; the plaintext key never lives here.
export type StoredConnectors = {
  enabledIds: string[]
  autoAllowIds: string[]
  contactEmail?: string
  ncbiApiKeyRef?: string
  // Fully-qualified "<connector>/<method>" ids denied by policy; allow by default otherwise.
  blockedToolIds?: string[]
  // Fully-qualified "<connector>/<method>" ids that require per-call approval (opt-in). Tools default
  // to allow (no prompt); this is the set the user switched to "Require approval".
  askToolIds?: string[]
  // Ids of bundled connectors the user turned OFF. Absent/empty means every bundled connector is
  // enabled (default-on), mirroring disabledSkillIds. This is the authoritative bundled gate.
  disabledConnectorIds?: string[]
  customMcpServers?: StoredCustomMcpServer[]
}

export type StoredCodexInfo = CodexInfo & {
  // App-managed bundles pin the native Codex executable paired with codex-acp.
  nativePath?: string
}

// The whole settings.json document.
export type StoredSettings = {
  /** Built-in runtime switch (PureBio-agent). Absent means off. */
  builtinAgent?: BuiltinAgentPreference
  version: typeof SETTINGS_FILE_VERSION
  claude?: ClaudeInfo
  // Selected agent backend. Absent means the default (Claude Code). Switching needs a reconnect.
  agentFrameworkId?: AgentFrameworkId
  // Reasoning-effort preference. Absent (or 'default') means the agent keeps its own default.
  reasoningEffort?: ReasoningEffort
  // Desktop-notification preference for finished/failed agent tasks. Absent means enabled.
  notificationsEnabled?: boolean
  // Conversation-driven Skill package import. Absent means enabled.
  conversationSkillImportEnabled?: boolean
  // App-owned chemistry (RDKit) MCP server. Absent means enabled.
  chemistryToolsEnabled?: boolean
  // Windows titlebar-close behavior. Absent means ask every time.
  closePreference?: CloseActionPreference
  // Selected built-in app-icon look. Absent means the default ('light').
  appIconVariant?: AppIconVariant
  // The interface language the renderer is actually showing ('system' is resolved before it is
  // reported). Recorded so a background delivery that lands while no window is open still writes its
  // continuation in the reader's language instead of falling back to English.
  uiLanguage?: string
  // Default approval profile for new conversations. Absent means the safe 'ask' default.
  defaultPermissionProfile?: PermissionProfileId
  // Detected opencode executable path + reported version (for the status card). Absent = detect on PATH.
  opencodePath?: string
  opencodeVersion?: string
  // codex-acp adapter plus the native Codex runtime it launches.
  codex?: StoredCodexInfo
  // Detected CodeBuddy executable path + reported version (for the status card). Absent = detect on PATH.
  codebuddyPath?: string
  codebuddyVersion?: string
  // Detected Hermes executable path + reported version. Hermes ships its own ACP server, so there is no
  // adapter to version-gate; the version is shown so a too-old build is visible before a turn fails.
  hermesPath?: string
  // Detected DeepSeek Harness ACP server path + version (npm console script).
  deepseekHarnessPath?: string
  deepseekHarnessVersion?: string
  hermesVersion?: string
  activeProviderId?: string
  // Last explicitly configured Claude subscription mode. Kept separately from activeProviderId so
  // switching to a custom provider does not make the collapsed Claude card fall back to list order.
  claudeSubscriptionProviderId?: ClaudeSubscriptionProviderId
  // Active model within the active provider; backfilled from the provider's own model on load when a
  // pre-v2 settings file (which had no per-model selection) is read.
  activeModel?: string
  providers: StoredProvider[]
  // Set once the first-run onboarding wizard has been completed (or auto-completed for an
  // already-configured install). Absent means onboarding has never finished.
  onboardingCompletedAt?: number
  // Ids of bundled skills the user turned OFF. Absent/empty means every bundled skill is enabled
  // (default-on), so new bundled skills are enabled automatically.
  disabledSkillIds?: string[]
  // Ids of learnt skills (provenance recorded, not verified yet) the user explicitly allowed. Such
  // skills are withheld from sessions by default, so turning one on records the decision here instead
  // of relying on "not disabled". Absent means nothing has been allowed yet.
  trustedSkillIds?: string[]
  // 导出署名与许可：RO-Crate 的 author / license 只能来自用户自己填的东西。没设过就是 undefined，
  // 不写空串、也不猜一个默认许可证——编一个许可证比缺一个更糟。
  exportAuthor?: string
  // 署名类型（个人/机构）。只改变导出里那个实体的 `@type`，不影响用户写下的文字。
  exportAuthorKind?: ExportAuthorKind
  // 作者所在机构：导出里一个独立的 Organization 实体，由作者的 `affiliation` 指过去。
  exportAffiliation?: string
  exportLicense?: string
  connectors?: StoredConnectors
  // Non-secret package-mirror overrides (conda/pypi/cran). Absent means public hosts.
  packageMirror?: PackageMirror
  // User-editable memory notes (categories + notes + master switch). Absent means never written.
  memory?: MemorySettings
  // Declared use intent for licensed skills ('commercial' default / 'non-commercial'). Absent
  // means commercial (the safe default) — restricted skills then confirm before loading.
  useIntent?: 'commercial' | 'non-commercial'
  // Unified credential store (API keys / tokens for scientific services). Absent means never
  // written. Secret material is safeStorage ciphertext (see crypto.ts), never plaintext.
  credentials?: StoredCredential[]
  // Network egress allowlist for child processes (notebook/repl/shell). Absent means unrestricted.
  egress?: EgressSettings
  // Execution-protection preferences (how remote execution without any isolation is treated).
  // Absent means the default policy: ask explicitly, never cover it with a remembered approval.
  executionProtection?: ExecutionProtectionSettings
  // Outbound proxy for child processes (notebook/repl/shell): 'system' (default) or a
  // manual proxy. Absent means follow the system settings.
  proxy?: ProxySettings
  // Opt-in auto-apply: when an in-place (restart-kind) update finishes downloading, restart the
  // app automatically to install it. Absent/false = manual (user clicks to apply).
  autoApplyUpdate?: boolean
  // External compute endpoints (Modal serverless GPU, NVIDIA NIM inference). Absent means none.
  externalComputeEndpoints?: ExternalComputeEndpoint[]
  // Absolute path of the relocatable data root (artifacts/notebooks/runtime/uploads). Absent means
  // "use the config root" (default). Only written after a successful migration; a change needs a restart.
  dataRoot?: string
  // Set once the one-time legacy-absolute-path-to-$DATA normalization pass has completed successfully.
  // Absent means it still needs to run (or a previous attempt failed and should retry).
  pathsNormalizedAt?: number
  // Set once the user has answered the one-time "move your legacy .purescience data into the
  // visible PureScience folder" prompt (by moving, choosing another folder, or declining). Absent
  // means it has never been answered, so an eligible legacy install may still be offered the prompt.
  legacyDataMovePromptDismissedAt?: number
  // Per-language notebook runtime choice: the app-managed conda env, or the user's own interpreter
  // (BYO). Absent for a language means "not chosen yet" -> resolves to the managed default. See
  // RuntimeSelection (shared/notebook-runtime.ts). R is managed-only in v1.
  notebookRuntimes?: Partial<Record<NotebookLanguage, RuntimeSelection>>
  // Per-language v4 environment enablement: an explicit per-env enabled override map plus the separate
  // per-env package-install authorization, both keyed by envId (interpreter real path). Absent means
  // "use the provenance default" (app-managed ON, user-own/agent-created OFF). See RuntimeEnablement.
  notebookRuntimeEnablement?: Partial<Record<NotebookLanguage, RuntimeEnablement>>
  // Per-language catalog of interpreter paths the user added manually via "Add interpreter…". These
  // are merged into environment discovery (probed + classified user-own) so a manually-picked
  // interpreter shows up as an enable-able runtime card even when it is not on PATH / in a conda root.
  notebookManualInterpreters?: Partial<Record<NotebookLanguage, string[]>>
  // Pinned bookmark folders for the remote file browser, keyed by provider_id.
  // Each value is an ordered array of absolute paths the user has pinned via Go-to.
  computeBookmarks?: Record<string, string[]>
  // Legacy project-scope compute grants, read only for one-time migration into PermissionGrant.
  // Production authorization never appends to this field; it is removed after a successful import.
  computeGrants?: StoredComputeGrant[]
  // Optional fixed Vision model used to translate image input when the active backend is text-only
  // . Absence means the image relay is disabled.
  visionModel?: VisionModelConfiguration
  // Per-scenario default-model overrides (conversation detail / subagent / review). Absence of an
  // id means that scenario inherits the active model.
  scenarioModels?: ScenarioModels
  // Per-function model overrides for the app's narrow, non-conversational model calls. Sanitized on read:
  // a slot for a function this build does not have never survives into the running settings.
  functionModels?: FunctionModels
  // Per-target skill availability. Sanitized on read: a target this build does not know never survives.
  skillAvailability?: SkillAvailability
}

// Legacy settings.json shape retained only so existing installations can migrate without data loss.
export type StoredComputeGrant = {
  projectId: string
  operation: string
  providerId: string
}

// Canonical empty settings used for a first run or an unreadable file.
export const createEmptySettings = (): StoredSettings => ({
  version: SETTINGS_FILE_VERSION,
  providers: []
})
