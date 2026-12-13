// Shared model-settings & onboarding types crossing the main <-> renderer IPC boundary.
//
// The main process owns settings.json and all secret material. The renderer only ever receives the
// masked provider view (never keyRef or plaintext keys) and sends drafts that carry a plaintext key
// only while the user is actively typing one in.

import type { OfficialVendorId } from './provider-registry'
import type { PermissionProfileId } from './permission-profiles'
import type {
  CustomReasoningEffortTransport,
  ReasoningEffortPresetSetting
} from './reasoning-effort'
import type { PackageMirror } from './mirror'
import type { BuiltinAgentPreference } from './builtin-agent'
import type { CloseActionPreference } from './window-controls'
import type { SkillProvenance } from './skill-provenance'
import type { FunctionModels } from './function-models'
import type { SkillEvalResult } from './skill-eval'
import type { SkillAvailability } from './skill-availability'

// Settings file schema version; bumped when the on-disk shape changes. v2 adds official-vendor
// providers (vendorId/region) and a per-selection activeModel alongside activeProviderId.
export const SETTINGS_FILE_VERSION = 2

// A provider targets a custom gateway, a built-in official vendor, an app-owned Claude
// subscription, or a Codex subscription. `codex-shared` remains a legacy Provider/import
// discriminator; both Codex variants use the app-owned profile at runtime. claude-shared uses ~/.claude (browser
// OAuth login via `claude auth login`); claude-isolated uses an app-owned CLAUDE_CONFIG_DIR
// (setup-token paste, no ~/.claude touch).
export type ProviderType =
  | 'custom'
  | 'claude-shared'
  | 'claude-isolated'
  | 'official'
  | 'codex-shared'
  | 'codex-isolated'
  | 'xai-subscription'

// The stored Codex subscription always uses the app-owned runtime type. This discriminator preserves
// which setup choice produced it so editing an imported profile does not masquerade as an isolated
// sign-in and accidentally discard its imported loopback route.
export type CodexSubscriptionAuthMode = 'imported' | 'isolated'

// Stored Codex subscriptions share one runtime type, while renderer surfaces still need the setup
// choice. Legacy codex-shared views have no discriminator, so their type remains the fallback.
export const resolveCodexSubscriptionType = (provider: {
  type: ProviderType
  codexAuthMode?: CodexSubscriptionAuthMode
}): 'codex-shared' | 'codex-isolated' =>
  provider.codexAuthMode === 'imported' ||
  (provider.codexAuthMode === undefined && provider.type === 'codex-shared')
    ? 'codex-shared'
    : 'codex-isolated'

export const CODEX_SHARED_PROVIDER_ID = 'builtin-codex-shared'
export const CODEX_ISOLATED_PROVIDER_ID = 'builtin-codex-isolated'
export const CODEX_SUBSCRIPTION_PROVIDER_ID = 'builtin-codex-subscription'

export const CLAUDE_SHARED_PROVIDER_ID = 'builtin-claude-shared'
export const CLAUDE_ISOLATED_PROVIDER_ID = 'builtin-claude-isolated'
export type ClaudeSubscriptionProviderId =
  typeof CLAUDE_SHARED_PROVIDER_ID | typeof CLAUDE_ISOLATED_PROVIDER_ID

export const isCodexSubscriptionProvider = (
  type: ProviderType
): type is 'codex-shared' | 'codex-isolated' => type === 'codex-shared' || type === 'codex-isolated'

export const codexSubscriptionProviderIdentity = (): { id: string; name: string } => ({
  id: CODEX_SUBSCRIPTION_PROVIDER_ID,
  name: 'Codex subscription'
})

export const isCodexSubscriptionProviderId = (id: string): boolean =>
  id === CODEX_SUBSCRIPTION_PROVIDER_ID ||
  id === CODEX_SHARED_PROVIDER_ID ||
  id === CODEX_ISOLATED_PROVIDER_ID

export const isClaudeSubscriptionProvider = (
  type: ProviderType
): type is 'claude-shared' | 'claude-isolated' =>
  type === 'claude-shared' || type === 'claude-isolated'

// The claude-isolated record's fixed identity. Every isolated lookup (repository upsert,
// service login/edit/validation) keys on CLAUDE_ISOLATED_PROVIDER_ID.
export const claudeIsolatedProviderIdentity = (): { id: string; name: string } => ({
  id: CLAUDE_ISOLATED_PROVIDER_ID,
  name: 'Claude subscription'
})

// The claude-shared record's fixed identity. Every shared lookup keys on CLAUDE_SHARED_PROVIDER_ID.
export const claudeSharedProviderIdentity = (): { id: string; name: string } => ({
  id: CLAUDE_SHARED_PROVIDER_ID,
  name: 'Claude subscription'
})

export const isClaudeSubscriptionProviderId = (id: string): id is ClaudeSubscriptionProviderId =>
  id === CLAUDE_SHARED_PROVIDER_ID || id === CLAUDE_ISOLATED_PROVIDER_ID

// Chooses the single Claude subscription record projected by collapsed UI surfaces. An active Claude
// record wins; otherwise the last explicitly configured mode wins, with list order only as a legacy
// fallback for settings written before the preference existed.
export const selectClaudeSubscriptionProvider = <T extends { id: string; type: ProviderType }>(
  providers: readonly T[],
  activeProviderId?: string,
  preferredProviderId?: ClaudeSubscriptionProviderId
): T | undefined => {
  const claudeProviders = providers.filter((provider) =>
    isClaudeSubscriptionProvider(provider.type)
  )

  return (
    claudeProviders.find((provider) => provider.id === activeProviderId) ??
    claudeProviders.find((provider) => provider.id === preferredProviderId) ??
    claudeProviders[0]
  )
}

// The chat API a model endpoint speaks: `anthropic` = /v1/messages, `openai` =
// /v1/chat/completions, and `responses` = /v1/responses. Keep the two OpenAI-shaped protocols
// distinct: Codex requires Responses and reaches a Chat Completions provider only through its bridge.
// A provider advertises the explicit set of endpoints it serves; a framework supports a set too.
export type ChatApiEndpoint = 'anthropic' | 'openai' | 'responses'

// The endpoints a provider offers. Absent/empty ⇒ treat as ['anthropic'] (every legacy provider, and
// the migration target for the removed 'both' apiType, which mapped to ['anthropic','openai']).
export const providerEndpoints = (provider: {
  apiEndpoints?: readonly ChatApiEndpoint[]
}): ChatApiEndpoint[] =>
  provider.apiEndpoints && provider.apiEndpoints.length > 0
    ? [...provider.apiEndpoints]
    : ['anthropic']

// A provider's endpoints are compatible with a framework only when they share at least one endpoint.
// Codex's Responses-compatible bridge is a separate local gateway: it does not change the provider's
// endpoints, but it makes Chat Completions providers usable through an explicit translation path.
export const isProviderCompatibleWith = (
  endpoints: readonly ChatApiEndpoint[],
  frameworkEndpoints: readonly ChatApiEndpoint[]
): boolean => endpoints.some((endpoint) => frameworkEndpoints.includes(endpoint))

// Codex can drive a Chat Completions-only provider through the app's local Responses bridge. Keep
// this contract in one module so compatibility, validation, and runtime setup cannot disagree about
// which provider/framework pairs depend on bridge behavior.
export const requiresChatCompletionsBridge = (
  provider: { apiEndpoints?: readonly ChatApiEndpoint[] },
  framework: { id: AgentFrameworkId; supportedApiTypes: readonly ChatApiEndpoint[] }
): boolean => {
  const endpoints = providerEndpoints(provider)

  return (
    framework.id === 'codex' &&
    framework.supportedApiTypes.includes('responses') &&
    endpoints.includes('openai') &&
    !endpoints.includes('responses')
  )
}

// Whether a provider can actually drive a given framework. Two axes: endpoint compatibility (above),
// AND provider-type — a `claude-isolated` provider carries an app-owned Anthropic OAuth token
// that no other framework can consume, so it is only usable by Claude Code regardless of endpoint.
// Codex subscription providers carry their own login and can only drive Codex regardless of
// endpoint. Enforced both in the renderer gates and main-side (preflight + spawn).
export const isProviderUsableByFramework = (
  provider: {
    apiEndpoints?: readonly ChatApiEndpoint[]
    type: ProviderType
    vendorId?: string
  },
  framework: { id: AgentFrameworkId; supportedApiTypes: readonly ChatApiEndpoint[] }
): boolean => {
  if (isCodexSubscriptionProvider(provider.type)) return framework.id === 'codex'
  // Both Claude subscription modes rely on the ~/.claude or app-owned credential that only
  // claude-code knows how to read; OpenCode receives neither an endpoint nor a token.
  if (isClaudeSubscriptionProvider(provider.type) && framework.id !== 'claude-code') return false

  // xAI (Grok subscription OAuth or official API key) drives Claude Code through the app's local
  // Messages→Responses bridge, so it is usable despite xAI exposing no Anthropic endpoint.
  if (
    framework.id === 'claude-code' &&
    (provider.type === 'xai-subscription' ||
      (provider.type === 'official' && provider.vendorId === 'xai'))
  ) {
    return true
  }

  const endpoints = providerEndpoints(provider)

  if (requiresChatCompletionsBridge(provider, framework)) {
    return true
  }

  return isProviderCompatibleWith(endpoints, framework.supportedApiTypes)
}

// The endpoint to actually use for a (provider, framework) pair. When both sides support OpenAI
// /v1/chat/completions it wins (per product decision); otherwise the shared Anthropic endpoint; else
// undefined when the pair is incompatible.
export const preferredEndpoint = (
  endpoints: readonly ChatApiEndpoint[],
  frameworkEndpoints: readonly ChatApiEndpoint[]
): ChatApiEndpoint | undefined => {
  const shared = endpoints.filter((endpoint) => frameworkEndpoints.includes(endpoint))

  if (shared.length === 0) return undefined

  if (shared.includes('responses')) return 'responses'
  return shared.includes('openai') ? 'openai' : 'anthropic'
}

// Detected claude executable metadata, persisted so later spawns skip re-detection.
export type ClaudeInfo = {
  resolvedPath?: string
  version?: string
}

// Detected opencode executable metadata (resolved path + reported version), persisted for the card.
export type OpencodeInfo = {
  resolvedPath?: string
  version?: string
}

// Detected codex-acp adapter metadata. App-managed installs also report the paired native Codex
// version; its executable path stays main-process-only.
export type CodexInfo = {
  resolvedPath?: string
  version?: string
  nativeVersion?: string
}

// Result of probing the machine for a runnable claude executable.
export type ClaudeDetectResult = {
  found: boolean
  path?: string
  version?: string
  // Diagnostic detail for when detection fails but partial components are present. Used to provide
  // more accurate error messages (e.g., "Codex ACP adapter missing" vs "Codex not installed").
  diagnostic?: string
  // For Codex: separate detection state of native CLI and ACP adapter components. When present,
  // the environment check can display distinct status for each component rather than collapsing
  // them into a single "runtime" row. Omitted for Claude/OpenCode (single-binary runtimes).
  codexComponents?: {
    nativeCliFound: boolean
    nativeCliPath?: string
    nativeCliVersion?: string
    adapterFound: boolean
    adapterPath?: string
    adapterVersion?: string
    // When adapter exists but is non-functional (version probe or smoke test failed), this
    // explains why. Environment check uses this to mark the adapter row as failed even when
    // adapterFound is true.
    adapterFailureReason?: 'version-probe-failed' | 'smoke-test-failed'
  }
}

// A recorded failed validation, kept so the list can flag a provider as unverified and say why
// (e.g. "auth failed"). Cleared whenever a later validation of the same credentials succeeds.
export type ProviderValidationFailure = {
  at: number
  category: ValidationCategory
  status?: number
  message?: string
}

// Renderer-facing provider view: masked and stripped of every secret field.
export type ProviderView = {
  id: string
  type: ProviderType
  codexAuthMode?: CodexSubscriptionAuthMode
  name: string
  // Which chat APIs this provider's endpoint speaks; drives per-framework availability. Absent ⇒
  // treat as ['anthropic'] (every legacy provider).
  apiEndpoints?: ChatApiEndpoint[]
  baseUrl?: string
  model?: string
  // User-configured context-window size for a custom model. Omitted means the runtime uses 200k.
  contextWindow?: number
  // Optional input-cap for a custom model (max prompt tokens). Omitted means no explicit cap.
  maxInputTokens?: number
  // Optional output-cap for a custom model (max completion tokens). Omitted means no explicit cap.
  maxOutputTokens?: number
  supportsImageInput: boolean
  // True when this provider is allowed to use a plaintext (non-loopback http) endpoint. Absence = false.
  allowInsecureEndpoint?: boolean
  // Custom-model effort declaration. Absence intentionally means the standard five-level preset.
  reasoningEffortPreset?: ReasoningEffortPresetSetting
  // Request-body shape used to deliver the selected effort to a custom model endpoint. Absence uses
  // the broadly compatible `reasoning_effort` field for existing settings.
  reasoningEffortTransport?: CustomReasoningEffortTransport
  // Set for official-vendor providers: which vendor and (where applicable) which regional endpoint.
  vendorId?: OfficialVendorId
  region?: string
  // Models selectable for this provider in the composer: the vendor catalog for official providers,
  // or the single configured model for custom. Derived from the registry in main.
  models: string[]
  // A short, non-secret hint like "sk-…abcd" for display only.
  maskedKey?: string
  // True when a key is stored (custom/official providers). Lets the form show "leave blank to keep".
  hasKey: boolean
  // True when a stored key could not be decrypted and must be re-entered before use.
  needsKey: boolean
  // Timestamp of the last successful connectivity/key check (a single ping on the provider's first
  // model). Codex per-model bridge compatibility is NOT a runtime probe — it's a static registry mark.
  lastValidatedAt?: number
  // Present when the most recent validation failed and no later one has succeeded. Drives the
  // "unverified" warning in the provider list.
  lastValidationFailure?: ProviderValidationFailure
  // Estimated credential expiry (epoch ms). Set for credential types that have a known bounded
  // lifetime — today that is `claude setup-token` (Anthropic documents a one-year lifetime).
  // The Settings card surfaces this as "Expires <date>".
  expiresAt?: number
}

// True when a provider's most recent validation failed (and no later one succeeded). A failed
// provider is flagged in the settings list and excluded from the model pickers, so it can't be
// picked as a model source until it passes a test. Shared by main and renderer for one rule.
export const providerValidationFailed = (provider: {
  lastValidatedAt?: number
  lastValidationFailure?: ProviderValidationFailure
}): boolean =>
  provider.lastValidationFailure !== undefined &&
  (provider.lastValidatedAt === undefined ||
    provider.lastValidationFailure.at >= provider.lastValidatedAt)

// The agent backends the app can drive over ACP. Persisted settings and the UI reference these ids;
// the main-process AgentFramework registry is keyed by the same union.
// 'hermes' drives Hermes Agent through its own `hermes acp` server — no community adapter, and a Python
// package (pipx/pip) rather than an npm CLI, so detection, install locations and version parsing differ.
export type AgentFrameworkId =
  'claude-code' | 'opencode' | 'codex' | 'codebuddy' | 'hermes' | 'deepseek-harness'

// The union above is the source of truth; this list is derived from it at the type level, so adding a
// framework without listing it here fails to compile instead of silently dropping the id on read.
// 2026-10-27: two hand-maintained subsets (settings parsing, session persistence) both omitted
// `codebuddy`, so a codebuddy session and a codebuddy setting were silently rewritten as claude-code.
export const AGENT_FRAMEWORK_IDS = [
  'claude-code',
  'opencode',
  'codex',
  'codebuddy',
  'hermes',
  'deepseek-harness'
] as const

const AGENT_FRAMEWORK_ID_SET: ReadonlySet<string> = new Set<string>(AGENT_FRAMEWORK_IDS)
// Compile-time completeness check: every id in the union must appear in AGENT_FRAMEWORK_IDS.
const _AGENT_FRAMEWORK_IDS_COVER_THE_UNION: Record<AgentFrameworkId, true> = {
  'claude-code': true,
  opencode: true,
  codex: true,
  codebuddy: true,
  hermes: true,
  'deepseek-harness': true
}
void _AGENT_FRAMEWORK_IDS_COVER_THE_UNION

export const isAgentFrameworkId = (value: string): value is AgentFrameworkId =>
  AGENT_FRAMEWORK_ID_SET.has(value)

// The runtimes a session can be created on. Every ACP backend is one; `builtin` is the app's own
// runtime (PureBio-agent) — it has no CLI to install and no subprocess to launch, so it is deliberately
// NOT part of `AgentFrameworkId`, whose contract is "spawn an ACP agent". Keeping the two unions apart is
// what lets the built-in runtime appear in the runtime list as a first-class choice without forcing a
// fake `spawn()` into the ACP registry.
export type AgentRuntimeId = AgentFrameworkId | 'builtin'

export const BUILTIN_AGENT_RUNTIME_ID = 'builtin' as const

// Runtimes in the order the pickers list them: the app's own first, then the ACP backends.
export const AGENT_RUNTIME_IDS = [BUILTIN_AGENT_RUNTIME_ID, ...AGENT_FRAMEWORK_IDS] as const

export const isAgentRuntimeId = (value: string): value is AgentRuntimeId =>
  value === BUILTIN_AGENT_RUNTIME_ID || isAgentFrameworkId(value)

// Narrows a stored runtime id to the ACP framework union. ACP has nothing to resume for the built-in
// runtime — it has no provider session and no subprocess — so that id must not cross this boundary.
export const toAgentFrameworkId = (
  value: AgentRuntimeId | undefined
): AgentFrameworkId | undefined => (value && value !== BUILTIN_AGENT_RUNTIME_ID ? value : undefined)

// How much reasoning effort the user asks the agent to spend. 'default' means "don't override": the
// agent keeps its own default and nothing is sent. The concrete levels form a relative scale
// (low < medium < high < xhigh < max): the active model's static profile maps the level onto its
// concrete supported rungs (e.g. 'max' becomes the model's top level).
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// Optional fixed target used only to translate image input for a text-only active model. Absence is
// disabled; unlike Subagent and Reviewer routing there is no inherited active-model mode.
export type VisionModelConfiguration = Readonly<{
  providerId: string
  model: string
  reasoningEffort: ReasoningEffort
}>

// Scenarios that can pin their own default model instead of inheriting the active model:
// - 'session-detail': conversation-detail/summary generation
// - 'subagent': sessions derived from the main session (delegate_tasks)
// - 'review': the review/fix-loop agent pass
// Absence of an id means "same as the active model" (the default). Vision is handled by the
// separate visionModel configuration because the image relay is opt-in, not inherit-by-default.
export type ScenarioModelId = 'session-detail' | 'subagent' | 'review'

export const SCENARIO_MODEL_IDS: readonly ScenarioModelId[] = [
  'session-detail',
  'subagent',
  'review'
]

// Per-scenario model override. Absence of an id in the map = inherit the active model.
export type ScenarioModelOverride = Readonly<{
  providerId: string
  model: string
  reasoningEffort?: ReasoningEffort
}>

export type ScenarioModels = Partial<Record<ScenarioModelId, ScenarioModelOverride>>

export type SetScenarioModelRequest = {
  scenario: ScenarioModelId
  // Undefined clears the override back to "same as the active model".
  configuration?: ScenarioModelOverride
}

export type SetVisionModelRequest = {
  configuration?: VisionModelConfiguration
}

export const DEFAULT_REASONING_EFFORT: ReasoningEffort = 'default'

// Desktop notifications for finished/failed agent tasks are opt-out: they only fire while the app
// is unfocused, so the default surprises no one staring at the window.
export const DEFAULT_NOTIFICATIONS_ENABLED = true

// Conversation-driven Skill package import is opt-out. When disabled, the runtime omits both the
// app-owned import MCP server and its prompt/attachment guidance from subsequent conversations.
export const DEFAULT_CONVERSATION_SKILL_IMPORT_ENABLED = true

// The RDKit-backed chemistry tools are opt-out. When the switch is off, sessions are not handed the
// chemistry MCP server at all, so the agent sees no chemistry tools instead of tools that fail on call.
export const DEFAULT_CHEMISTRY_TOOLS_ENABLED = true

const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  'default',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

// Runtime guard for untrusted values (IPC payloads, settings.json): only the known levels pass.
export const isReasoningEffort = (value: unknown): value is ReasoningEffort =>
  typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value)

// The selectable app-icon look. 'light' is the shipped default; 'dark' is its matching dark variant.
// Both are built-in assets; the independent choice is applied at runtime to non-macOS app windows and
// the Windows tray glyph. macOS instead uses its Icon Composer asset for the installed app and binds
// the running Dock icon to General > Theme (the static installed icon in Explorer/taskbar is baked in).
export type AppIconVariant = 'light' | 'dark'

export const DEFAULT_APP_ICON_VARIANT: AppIconVariant = 'light'

const APP_ICON_VARIANTS: readonly AppIconVariant[] = ['light', 'dark']

// Runtime guard for untrusted values (IPC payloads, settings.json): only the known variants pass.
export const isAppIconVariant = (value: unknown): value is AppIconVariant =>
  typeof value === 'string' && (APP_ICON_VARIANTS as readonly string[]).includes(value)

// Static, non-secret descriptor for one selectable icon variant, driving the Appearance picker.
export type AppIconVariantInfo = {
  id: AppIconVariant
  label: string
  description: string
}

// The ordered icon variants shown in Settings. The default (light) leads.
export const APP_ICON_VARIANT_INFOS: readonly AppIconVariantInfo[] = [
  { id: 'light', label: 'Light', description: 'The light PureScience logo.' },
  { id: 'dark', label: 'Dark', description: 'The dark PureScience logo.' }
]

// Renderer-facing descriptor for one selectable agent framework (built from the main registry).
export type AgentFrameworkView = {
  id: AgentFrameworkId
  // Chat endpoints this framework can drive; a provider is selectable only if it shares one. Absent ⇒
  // treat as ['anthropic'].
  supportedApiTypes?: ChatApiEndpoint[]
  displayName: string
  // Whether this framework materializes app skills; the renderer hides the skills UI when false.
  supportsSkills: boolean
}

// The user's editable memory notes, mirroring the structured memory the app uses to recall
// preferences about the user across sessions. Categories group notes (e.g. "About you"); the
// built-in "About you" category is the default landing category.
export type MemoryNote = {
  id: string
  categoryId: string
  text: string
  createdAt: number
  updatedAt: number
  // Provenance of the note: where it came from and whether it has been superseded.
  // `evidence` is a short human-readable source note (e.g. which session/artifact the fact came
  // from). `subjectVersionId` pins the artifact version the note describes, when applicable.
  // `supersededBy` is the id of a newer note that replaced this one (the older note stays readable
  // but is not recalled); `lastSurfacedAt` tracks when recall last injected it.
  evidence?: string
  subjectVersionId?: string
  supersededBy?: string
  lastSurfacedAt?: number
}

export type MemoryCategory = {
  id: string
  name: string
  createdAt: number
  // Optional "when should a note be saved here" guidance captured in the category form. Undefined
  // on the built-in category and on entries created before the form existed.
  prompt?: string
  // Whether notes in this category are eligible for automatic recall into context. Undefined
  // behaves as on (the form's default), so pre-form entries keep the recall behavior.
  autoRecall?: boolean
}

export type MemorySettings = {
  // Master switch: off means the app neither saves new notes nor recalls existing ones, but the
  // notes below stay editable. On resumes.
  enabled: boolean
  categories: MemoryCategory[]
  notes: MemoryNote[]
}

// Full renderer snapshot of settings state.
export type SettingsSnapshot = {
  // Built-in runtime (PureBio-agent) switch. Absent means off, so an older backend keeps every session on ACP.
  builtinAgent?: BuiltinAgentPreference
  claude: ClaudeInfo
  // Detected opencode executable, for the framework-aware detection card.
  opencode: OpencodeInfo
  // Detected CodeBuddy executable, for the framework-aware detection card.
  codebuddy: OpencodeInfo
  // Detection-only: Hermes has no managed install in this version, so there is no `hermesManaged`.
  hermes: OpencodeInfo
  // Detected DeepSeek Harness ACP server (`deepseek-harness-acp`, or its `dsh-acp` alias).
  deepseekHarness: OpencodeInfo
  // Detected codex-acp adapter and its paired native Codex runtime.
  codex: CodexInfo
  activeProviderId?: string
  // Last explicitly configured Claude subscription mode, used when another provider is active.
  claudeSubscriptionProviderId?: ClaudeSubscriptionProviderId
  // The active model within the active provider. For custom this mirrors the provider's own model;
  // for official providers it's the chosen catalog entry. Undefined until a provider exists.
  activeModel?: string
  // Optional fixed Vision model used to translate image input when the active backend is text-only.
  // Undefined means the image relay is disabled.
  visionModel?: VisionModelConfiguration
  // Per-scenario default-model overrides (conversation detail / subagent / review). Absence of an
  // id means that scenario inherits the active model.
  scenarioModels?: ScenarioModels
  // Per-target skill availability: what each agent framework or specialist must not load. Absence of a
  // target means it loads whatever the global setting allows.
  skillAvailability?: SkillAvailability
  // Per-function model overrides for the app's narrow, non-conversational model calls. Absence of an id
  // means that function runs on its built-in deterministic path (see shared/function-models.ts).
  functionModels?: FunctionModels
  providers: ProviderView[]
  // The selected agent backend, and the frameworks available to choose from.
  agentFrameworkId: AgentFrameworkId
  agentFrameworks: AgentFrameworkView[]
  // Whether each framework's detected runtime is the app-managed install (binary in the app's data
  // dir), which is the only case an in-app uninstall is offered — a PATH/npm binary we didn't install
  // is never removed. Derived each read from the resolved path, never persisted.
  claudeManaged: boolean
  opencodeManaged: boolean
  codebuddyManaged: boolean
  codexManaged: boolean
  // Timestamp of first-run onboarding completion; undefined until it finishes at least once.
  onboardingCompletedAt?: number
  // Non-secret package-mirror overrides (conda/pypi/cran). Absent means public hosts.
  packageMirror?: PackageMirror
  // The user's reasoning-effort preference for agent requests. 'default' leaves the agent's own
  // default untouched; concrete levels apply to subsequent requests when the agent supports them.
  reasoningEffort: ReasoningEffort
  // Whether the app posts an OS notification when an agent task finishes or fails while unfocused.
  notificationsEnabled: boolean
  // Whether conversations may detect attached Skill packages and request an app-owned import flow.
  conversationSkillImportEnabled: boolean
  // Whether sessions get the app-owned chemistry MCP server (RDKit descriptors, substructure, similarity).
  chemistryToolsEnabled: boolean
  // Saved Windows titlebar-close behavior. Undefined means ask every time.
  closePreference?: CloseActionPreference
  // The selected built-in app-icon look for non-macOS windows and the Windows tray. Defaults to 'light'.
  appIconVariant: AppIconVariant
  // 导出署名（作者/机构）与默认导出许可。undefined = 用户没填过；导出时必须保持不写。
  exportAuthor?: string
  // 署名的类型：个人（缺省，与历史行为一致）或机构。没有署名时它不产生任何写入。
  exportAuthorKind?: ExportAuthorKind
  // 作者所在机构。与署名分开存：导出里它是一个独立的 Organization 实体，让 `affiliation` 能解析到
  // 类型正确的目标（RO-Crate 1.1 §Author），而不是把机构折进 `name` 变成一句无法核验的长串。
  exportAffiliation?: string
  exportLicense?: string
  // The default permission profile for new sessions. Valid values: 'ask', 'auto', 'full'.
  // Absent or invalid falls back to 'ask' (the most restrictive mode).
  defaultPermissionProfile?: PermissionProfileId
  // The user's editable memory notes (categories + notes + master switch). Absent means memory
  // has never been written; the UI presents an empty memory with the built-in "About you" category.
  memory?: MemorySettings
  // The declared use intent for licensed skills: commercial (default) or non-commercial. Skills
  // that restrict non-commercial use ask for confirmation before loading in commercial mode.
  useIntent?: UseIntent
}

// Declared purpose for licensed skills. Commercial is the default; switching to non-commercial
// declares academic/personal use and lifts the confirmation for non-commercial-restricted skills.
export type UseIntent = 'commercial' | 'non-commercial'

// Request to set (or clear, via omitted fields) the package-mirror configuration.
export type SetPackageMirrorRequest = PackageMirror

export type SetAgentFrameworkRequest = {
  id: AgentFrameworkId
}

export type SetReasoningEffortRequest = {
  effort: ReasoningEffort
}

export type SetNotificationsEnabledRequest = {
  enabled: boolean
}

export type SetConversationSkillImportEnabledRequest = {
  enabled: boolean
}

export type SetChemistryToolsEnabledRequest = {
  enabled: boolean
}

export type SetClosePreferenceRequest = {
  preference?: CloseActionPreference
}

export type SetAppIconVariantRequest = {
  variant: AppIconVariant
}

// The interface language the renderer is showing. Not a free-text field: a bounded language tag, so a
// hand-edited value cannot put prose into main-process messages.
export type SetUiLanguageRequest = {
  language?: string
}

// 署名的类型。个人是缺省值（历史行为），机构只影响导出里的 `@type`，不改任何文本。
export type ExportAuthorKind = 'person' | 'organization'

// 导出署名与默认许可：自由文本，但会被逐个字符写进 RO-Crate，所以由主进程裁剪空白、长度封顶。
// 省略/空串表示「没填」——调用方必须把这两种情况都当成「不写这个字段」。
export type SetExportAttributionRequest = {
  value?: string
  // 只对署名那条命令有意义（许可那条忽略它）：个人还是机构。缺省 = 不改动已存的类型。
  authorKind?: ExportAuthorKind
  // 同上，只对署名那条命令有意义：作者所在机构。缺省 = 不改动已存的机构；空串 = 清掉。
  affiliation?: string
}

export type SetDefaultPermissionProfileRequest = {
  profile: PermissionProfileId
}

// A built-in icon variant plus a small preview image (data URL) generated in the main process from the
// bundled asset, so the renderer shows exactly what will be applied without shipping the asset twice.
export type AppIconPreview = AppIconVariantInfo & {
  // A small PNG data URL of the variant's icon, sized for the settings preview tile.
  previewDataUrl: string
}

// The hard startup gates. Kept as plain booleans so the wizard can target the first unmet step.
// Per-framework readiness is exposed alongside `agentReady`, which reflects the currently-selected
// framework — the gate a session actually depends on.
export type Preflight = {
  claudeReady: boolean
  opencodeReady: boolean
  codexReady: boolean
  codebuddyReady: boolean
  hermesReady: boolean
  deepseekHarnessReady: boolean
  // Readiness of the selected agent framework, plus which one it is.
  agentFrameworkId: AgentFrameworkId
  agentReady: boolean
  activeProviderReady: boolean
}

// A provider draft as entered in the renderer form. The plaintext `key` is present only when the user
// typed a new one; leaving it undefined on edit keeps the previously stored key.
export type ProviderDraft = {
  type: ProviderType
  name?: string
  baseUrl?: string
  model?: string
  // Custom model context-window size in tokens. `null` explicitly clears a saved override; omitted
  // leaves it unchanged on partial edits. A provider with no override resolves to 200k at runtime.
  contextWindow?: number | null
  // Optional custom-model input cap (max prompt tokens). `null` clears an override; omitted leaves it unchanged.
  maxInputTokens?: number | null
  // Optional custom-model output cap (max completion tokens). `null` clears an override; omitted leaves it unchanged.
  maxOutputTokens?: number | null
  supportsImageInput?: boolean
  // Opt-in for a plaintext (non-loopback http) endpoint. Omitted keeps the stored value; the refusal in
  // main names the endpoint and the reason.
  allowInsecureEndpoint?: boolean
  // Optional custom-model effort declaration. Absence defaults to the standard five-level preset.
  reasoningEffortPreset?: ReasoningEffortPresetSetting
  // Optional custom-gateway request shape. Absence defaults to the literal `reasoning_effort` field.
  reasoningEffortTransport?: CustomReasoningEffortTransport
  // Which chat APIs a custom gateway speaks (form selector). Official providers take it from the
  // registry; omitted defaults to ['anthropic'].
  apiEndpoints?: ChatApiEndpoint[]
  // Set when type is 'official': the chosen vendor and (where applicable) region. Base URL and model
  // catalog then come from the registry rather than the draft's baseUrl.
  vendorId?: OfficialVendorId
  region?: string
  key?: string
}

// Create/update request: an existing `id` edits in place, otherwise a new provider is created.
export type UpsertProviderRequest = ProviderDraft & {
  id?: string
  // Explicitly refreshes an existing imported Codex subscription from the user's CLI profile.
  // Ordinary edits remain app-owned and never cross that external profile boundary.
  reimportCodexAuthentication?: boolean
}

export type DeleteProviderRequest = {
  id: string
}

export type SetActiveProviderRequest = {
  id: string
  // Optional model to activate within the provider. Omitted (e.g. selecting a provider without a
  // specific model) falls back to the provider's default: its stored model or the vendor's first
  // catalog entry.
  model?: string
}

// Validation may target a saved provider (key resolved from storage) or an unsaved draft.
export type ValidateProviderRequest = {
  providerId?: string
  draft?: ProviderDraft
}

// Structured validation outcome so the renderer can render an actionable message per category.
// 'incompatible' is decided before any network probe: the provider's API format can't drive the
// active agent framework, so a raw auth probe would only mislead (the key is fine; the pairing isn't).
export type ValidationCategory =
  | 'ok'
  | 'network'
  | 'auth'
  | 'model-not-found'
  | 'bad-url'
  // Refused before any byte went out: a plaintext endpoint this provider never opted into.
  | 'insecure-endpoint'
  | 'timeout'
  | 'incompatible'
  | 'server-error'
  | 'unknown'

export type ValidateProviderResult = {
  ok: boolean
  category: ValidationCategory
  status?: number
  message?: string
  // Whether the outcome was actually recorded on the stored provider. A result can be authenticated
  // (`ok: true`) yet discarded — the provider was switched, deleted, or superseded by a newer test
  // while an async sign-in/probe was in flight. Callers that gate navigation on success (onboarding)
  // must treat `applied === false` as "do not advance": the stored provider does not reflect it.
  // Absent means applied (the ordinary synchronous path).
  applied?: boolean
  // Set when the user explicitly cancelled a browser sign-in. Distinct from applied:false (provider
  // changed): the login was intentionally stopped, not invalidated by a concurrent edit.
  cancelled?: boolean
}

// Request to refresh a saved provider's model list from the vendor's live API (fills the bundled
// catalog with the account's current models).
export type RefreshProviderModelsRequest = {
  providerId: string
}

// Outcome of a model-list refresh. On success `models` is the fetched list (also persisted on the
// provider); on failure the caller keeps the bundled catalog and can surface `message`.
export type RefreshProviderModelsResult = {
  ok: boolean
  models?: string[]
  category: ValidationCategory
  message?: string
}

// Selectable install sources for the one-click claude installer. `managed` is the app-driven download
// (no user Node/npm needed) and is the default; the other two are manual/advanced fallbacks.
export type ClaudeInstallSource = 'managed' | 'npm' | 'official-script'

// Trusted registries supported by the app-managed installer. The renderer can select one only from
// this fixed allow-list; arbitrary download origins never cross the IPC boundary.
export type ManagedClaudeRegistry = 'npmjs' | 'npmmirror'

// A framework that installs through a package manager other than npm. Hermes is a Python package and its
// documented install path is pipx, so its card must not be forced to offer an npm command it cannot run.
export type HermesInstallSource = 'pipx'

// Every install source id the framework cards can render. Claude's own set is a subset — the card is
// written against this union so a new backend adds a source instead of reusing an id that means
// something else on another framework.
export type FrameworkInstallSourceId = ClaudeInstallSource | HermesInstallSource

// Static, non-secret description of an install source shown in the UI (command is copyable).
export type FrameworkInstallSourceInfo = {
  id: FrameworkInstallSourceId
  label: string
  // Human-readable command shown in the UI and safe to copy/paste. Empty for the app-managed source,
  // which has no shell command (the app performs the install itself).
  displayCommand: string
  // Whether this source needs npm on PATH (drives default selection + disabled state).
  requiresNpm: boolean
  // Optional one-line explanation shown under the picker (used by the app-managed source).
  description?: string
}

export type ClaudeInstallSourceInfo = FrameworkInstallSourceInfo & { id: ClaudeInstallSource }

// Narrows a framework-wide source id back to the ones Claude's installer accepts. Cards pass their own
// source through, so this is the one place that decides what "a Claude source" means now that the shared
// union also carries sources belonging to other frameworks.
const CLAUDE_INSTALL_SOURCE_IDS: readonly FrameworkInstallSourceId[] = [
  'managed',
  'npm',
  'official-script'
]

export const isClaudeInstallSource = (id: FrameworkInstallSourceId): id is ClaudeInstallSource =>
  CLAUDE_INSTALL_SOURCE_IDS.includes(id)

// The ordered install sources for a given host platform. The app-managed download is the default and
// recommended path (self-contained binary, no user Node/npm). npm and the official installer follow as
// manual fallbacks: the npm command is identical everywhere, while the official installer differs —
// Windows uses install.ps1, other platforms install.sh. Pass the host platform (e.g.
// `window.api.platform`) so the copyable command matches what runs.
export const getClaudeInstallSources = (platform: string = 'linux'): ClaudeInstallSourceInfo[] => {
  const isWindows = platform === 'win32'

  return [
    {
      id: 'managed',
      label: 'App-managed download (recommended)',
      displayCommand: '',
      requiresNpm: false,
      description: 'Downloads a self-contained Claude — no Node.js or npm required.'
    },
    {
      id: 'npm',
      label: 'npm (global install)',
      displayCommand: 'npm i -g @anthropic-ai/claude-code',
      requiresNpm: true
    },
    {
      id: 'official-script',
      label: isWindows ? 'Official install.ps1' : 'Official install.sh',
      displayCommand: isWindows
        ? 'irm https://claude.ai/install.ps1 | iex'
        : 'curl -fsSL https://claude.ai/install.sh | bash',
      requiresNpm: false
    }
  ]
}

// Guidance for installing Node.js (which bundles npm) when the npm install source is unavailable.
// The npm path to install claude needs Node present first; a non-developer often won't have it.
export type NodeInstallHint = {
  // Copyable one-line install command for this platform, when a reliable one exists.
  command?: string
  // Official download page for a manual (GUI) installer — always available as a fallback.
  url: string
}

// Returns how to install Node.js on the given host platform. Windows uses winget (built into Windows
// 10/11); macOS suggests Homebrew; Linux is too distro-specific for a single command, so only the
// download page is offered. The installer bundles npm in every case.
export const getNodeInstallHint = (platform: string = 'linux'): NodeInstallHint => {
  if (platform === 'win32') {
    return { command: 'winget install OpenJS.NodeJS.LTS', url: 'https://nodejs.org/en/download' }
  }

  if (platform === 'darwin') {
    return { command: 'brew install node', url: 'https://nodejs.org/en/download' }
  }

  return { url: 'https://nodejs.org/en/download' }
}

export type InstallClaudeRequest = {
  source: ClaudeInstallSource
  // Optional trusted-source preference for an explicit install request. Automatic setup omits this
  // field and lets the installer try the official registry and China-friendly mirror in order.
  managedRegistry?: ManagedClaudeRegistry
}

// Install request for OpenCode. Reuses the same three source kinds as Claude; the app-managed download
// is the recommended default and the only cross-platform-guaranteed path (no user Node/npm needed).
export type InstallOpencodeRequest = {
  source: ClaudeInstallSource
}

export type CodexInstallSource = Exclude<ClaudeInstallSource, 'official-script'>

// Codex supports only an app-managed bundle or the npm-global adapter. Authentication is
// always provider API-key based; ChatGPT/local Codex login is intentionally absent.
export type InstallCodexRequest = {
  source: CodexInstallSource
}

export const getCodexInstallSources = (): ClaudeInstallSourceInfo[] => [
  {
    id: 'managed',
    label: 'App-managed download (recommended)',
    displayCommand: '',
    requiresNpm: false,
    description: 'Downloads a self-contained Codex ACP runtime — no Node.js or npm required.'
  },
  {
    id: 'npm',
    label: 'npm (global install)',
    displayCommand: 'npm i -g @agentclientprotocol/codex-acp',
    requiresNpm: true
  }
]

// CodeBuddy (Tencent AI coding CLI): official distribution is the npm-global package; there is no
// app-managed bundle yet, so the source list offers npm only (managed exists for claude/opencode/codex).
export type InstallCodebuddyRequest = {
  source: 'npm'
}

// Hermes is installed as a Python package. pipx is its own path (`pipx install hermes-agent`), and
// the app runs exactly that — no npm, no managed download: the card reports `requiresNpm: false` and the
// installer drives pipx, then asks the detector whether anything runnable appeared.
export const getHermesInstallSources = (): FrameworkInstallSourceInfo[] => [
  {
    id: 'pipx',
    label: 'pipx (PyPI)',
    displayCommand: 'pipx install hermes-agent',
    requiresNpm: false,
    description: 'Installs the official Hermes Agent package into its own isolated environment.'
  }
]

export type InstallHermesRequest = {
  source: HermesInstallSource
}

// DeepSeek Harness is distributed on npm as its standalone ACP server. The interactive `dsh` CLI lives in a
// different package (`@deepseek-ai/dsh`, published only as alpha/rc) and is not needed to drive this one.
export type InstallDeepSeekHarnessRequest = {
  source: 'npm'
}

export const getDeepSeekHarnessInstallSources = (): ClaudeInstallSourceInfo[] => [
  {
    id: 'npm',
    label: 'npm (global install)',
    displayCommand: 'npm i -g deepseek-harness-acp',
    requiresNpm: true,
    description:
      'Installs the standalone DeepSeek Harness ACP server from the npm registry. The interactive dsh CLI is a separate package and is not required.'
  }
]

export const getCodebuddyInstallSources = (): ClaudeInstallSourceInfo[] => [
  {
    id: 'npm',
    label: 'npm (global install)',
    displayCommand: 'npm i -g @tencent-ai/codebuddy-code',
    requiresNpm: true,
    description: 'Installs the official CodeBuddy CLI from the npm registry.'
  }
]

// The ordered OpenCode install sources for a host platform, mirroring getClaudeInstallSources. The
// app-managed native-binary download leads (works on every OS, including native Windows). npm follows
// (`npm i -g opencode-ai`). The shell installer (`curl … | bash`) is offered only off Windows —
// OpenCode ships no official Windows PowerShell installer, so Windows users take managed or npm.
export const getOpencodeInstallSources = (
  platform: string = 'linux'
): ClaudeInstallSourceInfo[] => {
  const isWindows = platform === 'win32'

  const sources: ClaudeInstallSourceInfo[] = [
    {
      id: 'managed',
      label: 'App-managed download (recommended)',
      displayCommand: '',
      requiresNpm: false,
      description: 'Downloads a self-contained OpenCode — no Node.js or npm required.'
    },
    {
      id: 'npm',
      label: 'npm (global install)',
      displayCommand: 'npm i -g opencode-ai',
      requiresNpm: true
    }
  ]

  if (!isWindows) {
    sources.push({
      id: 'official-script',
      label: 'Official install script',
      displayCommand: 'curl -fsSL https://opencode.ai/install | bash',
      requiresNpm: false
    })
  }

  return sources
}

// One streamed line of installer output. `installId` groups a single install run.
export type ClaudeInstallLogEvent = {
  kind: 'log'
  installId: string
  stream: 'stdout' | 'stderr' | 'system'
  chunk: string
}

// Coarse stage of an install run, used to label the progress bar.
export type ClaudeInstallPhase = 'resolving' | 'downloading' | 'extracting' | 'installing'

// One progress tick driving the install progress bar. `receivedBytes`/`totalBytes` are present only
// for a determinate download (the app-managed source, when the server reports a content length); their
// absence marks an indeterminate phase (npm/official-script, or an unknown download size).
export type ClaudeInstallProgressEvent = {
  kind: 'progress'
  installId: string
  phase: ClaudeInstallPhase
  receivedBytes?: number
  totalBytes?: number
}

// The single install-event stream: discrete log lines and progress ticks share one ordered channel,
// discriminated by `kind`. The renderer routes by kind (progress → the bar, log → the log pane).
export type ClaudeInstallEvent = ClaudeInstallLogEvent | ClaudeInstallProgressEvent

// Final result of an install run; on success the caller re-detects claude.
export type ClaudeInstallResult = {
  installId: string
  ok: boolean
  exitCode?: number
  timedOut?: boolean
  error?: string
  // The official installer returned a region-block HTML page instead of the script (common in
  // regions where claude.ai is unavailable); the installer auto-falls-back to npm when it can.
  regionBlocked?: boolean
  // The install failed with output matching a transient network fault (registry timeout, connection
  // reset); the runner retries the same source a few times before surfacing the failure.
  retryableNetworkFailure?: boolean
}

// Availability of npm on the host, used to gate the npm source.
export type NpmAvailability = {
  available: boolean
}

// Automatic first-run environment inspection. Warnings are non-blocking; failures identify setup
// requirements that prevent a supported configuration, such as unavailable secure credential storage.
export type EnvironmentCheckId =
  | 'system'
  | 'storage'
  | 'secure-storage'
  | 'install-network'
  | 'python'
  // The selected agent runtime (Claude or OpenCode); label/summary are framework-specific.
  | 'agent'
  // Whether the SELECTED backend can actually serve a turn (provider + endpoint + model + key), not just
  // whether its binary exists — a green check followed by "requires an API key" on the first turn is the
  // worst answer the check can give (measured 2026-10-29).
  | 'backend'

// What the preflight knows about the SELECTED backend being able to serve a turn. Two facts rather than one
// because they fail differently: no runtime means "install it", no provider means "configure a key/model".
export type BackendReadiness = {
  frameworkId: AgentFrameworkId
  /** The selected framework's runtime resolves AND a provider for it is compatible. */
  agentReady: boolean
  /** The active provider has a usable endpoint and (when it was validated) a usable key. */
  activeProviderReady: boolean
}

export type EnvironmentCheckStatus = 'passed' | 'warning' | 'failed'

export type EnvironmentCheckItem = {
  id: EnvironmentCheckId
  label: string
  status: EnvironmentCheckStatus
  summary: string
  detail?: string
}

export type EnvironmentCheckResult = {
  checkedAt: number
  platform: string
  architecture: string
  checks: EnvironmentCheckItem[]
  // True when no required check failed. A warning does not block the next onboarding step.
  ready: boolean
  // True when the managed runtime can be attempted using a reachable trusted source and app-owned
  // data directory. More detailed operational errors are reported by the install log.
  canAutoInstall: boolean
  recommendedRegistry?: ManagedClaudeRegistry
  // The framework this check inspected, and its runtime detection result.
  agentFrameworkId: AgentFrameworkId
  runtime: ClaudeDetectResult
}

// A bundled skill's source category: app-bundled, imported from GitHub, or user-authored.
export type SkillSource = 'featured' | 'imported' | 'personal'

// Renderer-safe view of one bundled skill (no file contents).
import type { SkillLicenseStatus } from './skill-license'

export type SkillView = {
  id: string
  name: string
  description: string
  source: SkillSource
  updatedAt: string
  enabled: boolean
  /**
   * The trigger-quality scoring of this skill's own description: pure rules, no external model, recomputable
   * offline. Computed at read time rather than stored, so a description edited outside the app cannot be
   * shown with a stale score — and so the number is the user's to reproduce, not a publisher's to assert.
   * Carried on the LIST as well as the detail: "which of these is worth opening" is a question the list
   * should answer.
   */
  triggerQuality?: SkillEvalResult
  // From the SKILL.md frontmatter; shown in the detail view's "Details" section when present.
  author?: string
  license?: string
  // Commercial classification of the license: 'allowed' (clear permissive), 'restricted'
  // (non-commercial terms), 'needs-review' (missing/unrecognised — ask before commercial use).
  licenseStatus?: SkillLicenseStatus
  thirdParty?: string
  // Trust state of learnt knowledge (see shared/skill-provenance). Absent for skills that ship with the
  // app — those are curated, not distilled from a run.
  trust?: {
    verification: SkillProvenance['verification']
    kind: SkillProvenance['kind']
    summary: string
    // Where the knowledge came from and what backs it. Both are recorded data (a run id, a command and
    // its error), not prose, so the panel can show the evidence without translating it.
    originRunId?: string
    evidence?: string[]
  }
}

// A skill view plus its SKILL.md body (frontmatter stripped) and the names of any files under its
// `references/` directory, for the detail/edit view.
/**
 * Whether an imported skill's files are still the ones that were imported. Three states, and the neutral one
 * matters: a personal skill (or one imported before signatures were recorded) has nothing to compare with, so
 * "unverified" says exactly that instead of implying the content is intact.
 */
export type SkillContentIntegrity = 'ok' | 'changed' | 'unverified'

export type SkillDetailView = SkillView & {
  /** Present when the app had something to compare against (see SkillContentIntegrity). */
  integrity?: SkillContentIntegrity
  body: string
  metadata?: Record<string, string>
  references: SkillReferenceInfo[]
}

export type ExportSkillRequest = { id: string }

export type ExportSkillResult = { saved: boolean }

// A reference file's name (basename under `references/`), without its content.
export type SkillReferenceInfo = {
  path: string
}

export type SetSkillEnabledRequest = {
  id: string
  enabled: boolean
}

// A supporting file bundled under the skill's `references/` directory. `dataBase64` carries new file
// content; when omitted (on edit), it means "keep the existing file with this path unchanged".
export type SkillReference = {
  path: string
  dataBase64?: string
}

// Create a personal (user-authored) skill from the in-app editor. `slug` is the user-chosen Skill ID
// (without the `personal-` prefix); when omitted, it is derived from the name.
export type CreateSkillRequest = {
  name: string
  description: string
  body: string
  metadata?: Record<string, string>
  slug?: string
  references?: SkillReference[]
}

// Update an existing personal skill in place.
export type UpdateSkillRequest = {
  id: string
  name: string
  description: string
  body: string
  metadata?: Record<string, string>
  references?: SkillReference[]
}

export type DeleteSkillRequest = {
  id: string
}

// Fork an imported skill into a personal one. A one-time copy, not a link: the imported skill keeps
// its bytes, and the copy's frontmatter records where it came from (`forked-from`).
export type ForkImportedSkillRequest = {
  id: string
}

// The new personal skill's id, plus the refreshed catalog so the caller does not have to re-list.
export type ForkImportedSkillResult = {
  id: string
  skills: SkillView[]
}

// Import a single skill from a public GitHub URL.
export type ImportSkillRequest = {
  url: string
}

// Import a skill from an uploaded .zip / .skill bundle (base64-encoded archive bytes). When
// `replaceId` is set, the bundle overwrites that already-imported skill in place instead of being
// imported as a new (possibly suffixed) skill.
export type ImportSkillZipRequest = {
  dataBase64: string
  filename?: string
  replaceId?: string
  subPath?: string
}

// Parse an uploaded .zip / .skill bundle without importing it, for a confirm-before-import preview.
export type PreviewSkillZipRequest = {
  dataBase64: string
}

// Read-only SKILL.md content shown before import. Every source adapter returns this renderer-safe
// shape: sourceLabel is a display path/URL (never an absolute host path), metadata contains parsed
// frontmatter fields other than name/description, and files contains relative names only.
export type SkillImportPreviewContent = {
  name: string
  description: string
  sourceLabel: string
  metadata: Record<string, string>
  body: string
  files: string[]
}

export type PreviewGitHubSkillRequest = {
  url: string
}

// Import several skills from ONE uploaded bundle in a single call, so a bundle holding many skills is
// unpacked once instead of re-decoded per skill. Each item selects a skill root by subPath (and may
// target an existing imported skill to replace).
export type ImportSkillZipBatchRequest = {
  dataBase64: string
  items: { subPath: string; replaceId?: string }[]
}

// Per-item outcome of a batch import: the same status as a single import on success, or an error
// message on failure, keyed by the requested subPath. The refreshed skill list is returned once.
// Per-item outcome: on success `status` (+ `id`) is set and `error` is absent; on failure `error` is
// set and `status`/`id` are absent. The two are mutually exclusive, so a caller keys off `error`.
export type ImportSkillZipBatchItemResult =
  | { subPath: string; status: 'imported' | 'unchanged' | 'updated'; id: string; error?: undefined }
  | { subPath: string; status?: undefined; id?: undefined; error: string }

export type ImportSkillZipBatchResult = {
  results: ImportSkillZipBatchItemResult[]
  skills: SkillView[]
}

// The parsed contents of a bundle: the skill's name/description, the files it contains, whether an
// identical bundle was already imported (same content signature), and — when the name collides with
// exactly one existing imported skill of different content — the id of that skill, offered as a
// replace target.
export type SkillBundlePreview = {
  subPath: string
  name: string
  description: string
  metadata: Record<string, string>
  body: string
  previewError?: string
  files: string[]
  alreadyImported: boolean
  replaceableId?: string
  // Present only for candidates discovered from a public GitHub repo. The approval dialog uses it
  // to load the same lazy candidate preview as Settings; the main process still owns import URLs.
  githubUrl?: string
}

// One skill the bundle contained but that couldn't be imported (too large, no SKILL.md, no name, an
// unreadable nested archive, ...). `source` identifies it within the bundle (the nested archive name
// or subPath); `reason` is a plain-English explanation shown to the user. Surfaced so a partial import
// tells the user exactly what was left out instead of failing the whole bundle.
export type SkippedSkill = {
  source: string
  reason: string
}

// Result of previewing a bundle: the importable skills, plus any that were skipped and why. A bundle
// with a mix of good and bad skills yields previews for the good ones and a skipped entry per bad one.
export type SkillBundlePreviewResult = {
  previews: SkillBundlePreview[]
  skipped: SkippedSkill[]
}

// A Skill package import requested by an agent tool. The main process owns the archive bytes and
// sends only the parsed, bounded preview to the renderer for an explicit user decision.
export type ConversationSkillImportApprovalRequest = SkillBundlePreviewResult & {
  id: string
  sessionId: string
  source: {
    kind: 'attachment' | 'github'
    label: string
  }
}

export type ConversationSkillImportSelection = {
  subPath: string
  replaceId?: string
}

export type ConversationSkillImportApprovalResponse =
  | { id: string; cancelled: true; items?: undefined }
  | { id: string; cancelled?: false; items: ConversationSkillImportSelection[] }

export type ConversationSkillImportResult = {
  status: 'imported' | 'unchanged' | 'partial' | 'cancelled'
  skills: Array<{
    id: string
    name: string
    status: 'imported' | 'unchanged' | 'updated'
  }>
  errors?: Array<{ name: string; error: string }>
}

// Search GitHub by keyword, or scan a direct repo reference for skill directories.
export type ScanRepoRequest = {
  repo: string
}

// A known user-level source that may contain installed skills. The shared Agents directory is
// available for every framework; Claude and Codex directories are available only while that
// framework is active.
export type AgentHomeSkillSource = 'agents' | 'claude' | 'codex'

// One skill found in a user-level source. Main returns renderer-safe metadata only: the source id and
// slug are sufficient to request an import, while the absolute host path remains in the main process.
export type AgentHomeSkillView = {
  source: AgentHomeSkillSource
  // The directory name under the agent's skills/ dir. Used as the candidate slug and as the
  // identifier on disk; not a renderer-visible name (the SKILL.md frontmatter supplies that).
  slug: string
  // Parsed from SKILL.md frontmatter; falls back to the slug when the name is absent or unparseable.
  name: string
  description: string
  // True when either the same source, slug, and content are already represented by an imported-skill
  // record, or a controlled legacy slug fallback claims this row, so the UI can disable its checkbox.
  alreadyImported: boolean
}

export type AgentHomeSkillRef = {
  source: AgentHomeSkillSource
  slug: string
}

export type PreviewAgentHomeSkillRequest = AgentHomeSkillRef

// Batch import selected user-level skills. Main re-derives every absolute path from the trusted
// source id + slug pair, so the renderer cannot use this interface to read arbitrary host paths.
export type ImportAgentHomeSkillsRequest = {
  skills: AgentHomeSkillRef[]
}

// One bad or concurrently removed source does not abort the rest of a checked batch.
export type ImportAgentHomeSkillItemResult =
  | (AgentHomeSkillRef & {
      status: 'imported' | 'unchanged' | 'updated'
      id: string
      error?: undefined
    })
  | (Partial<AgentHomeSkillRef> & {
      status?: undefined
      id?: undefined
      error: string
    })

export type ImportAgentHomeSkillsResult = {
  results: ImportAgentHomeSkillItemResult[]
  skills: SkillView[]
}

// One skill directory found by a repo scan, with an importable URL and whether it's already imported.
export type ScannedSkillView = {
  name: string
  path: string
  url: string
  alreadyImported: boolean
}

// Compact public-repository metadata returned when scanRepoSkills receives a keyword query.
export type GitHubRepositorySearchView = {
  fullName: string
  description: string | null
  url: string
  stars: number
}

export const GITHUB_REPOSITORY_SEARCH_TOO_LONG_MESSAGE =
  'GitHub search is limited to 256 characters. Shorten the keywords or paste an owner/repo reference.'

// The existing scan seam also handles keyword discovery. Presence of `repositories` identifies a
// search result, including the empty-results case; direct repo scans retain their original shape.
export type ScanRepoResult =
  | { skills: ScannedSkillView[]; repositories?: never }
  | { skills: []; repositories: GitHubRepositorySearchView[] }

// Outcome of an import: newly imported, refreshed from source, or an already-imported no-op. The
// refreshed skill list is included so the renderer can update in one round-trip.
export type ImportSkillResult = {
  status: 'imported' | 'unchanged' | 'updated'
  id: string
  skills: SkillView[]
}

// --- Connectors ---------------------------------------------------------------------------------

// Per-tool Connector policy. `ask` requires a matching Broker grant or a scoped approval prompt.
export type ToolPermission = 'allow' | 'ask' | 'block'

// One tool within a connector, with its current permission (derived: 'block' if blocklisted).
export type ConnectorToolView = {
  id: string // "<connector>/<method>"
  method: string
  description: string
  permission: ToolPermission
}

// Which section a bundled connector belongs to in the settings list.
export type ConnectorGroup = 'featured' | 'directory'

/**
 * The scientific area shown as a section heading in Settings → Connectors. Kept in the shared layer so the
 * main process is the only place that decides which connector is in which area.
 */
export type ConnectorDomain =
  'genomics' | 'structures' | 'omics' | 'clinical' | 'literature' | 'tools'

// Renderer-safe view of one bundled connector (no tool schemas).
export type ConnectorView = {
  id: string
  displayName: string
  description: string
  sources: string[]
  requiresNcbi: boolean
  enabled: boolean // !disabledConnectorIds.includes(id)
  autoAllow: boolean // autoAllowIds.includes(id) — "Skip approvals"
  group: ConnectorGroup
  /** Scientific area; absent only in fixtures written before the field existed. */
  domain?: ConnectorDomain
  /** How many tools this connector exposes, counted from the registry (not from the catalog). */
  toolCount?: number
}

// A connector view plus its tools and metadata, for the detail page.
export type ConnectorDetailView = ConnectorView & {
  useWhen: string
  termsUrl?: string
  tools: ConnectorToolView[]
}

// NCBI / research-service credential state surfaced to the renderer (never the plaintext key).
export type NcbiCredentialsView = { contactEmail?: string; hasApiKey: boolean }

// Unified credential store: API keys / tokens for the scientific services the app talks to.
// The 8 built-in service kinds cover the reference panel; `custom` accepts any named secret.
export type CredentialServiceId =
  'aws' | 'github' | 'gcp' | 'azure' | 'modal' | 'nvidia' | 'openalex' | 'literature' | 'custom'

// On-disk credential entry. `secretRef` is always safeStorage ciphertext (see crypto.ts); the
// renderer never receives it — it gets CredentialView instead.
export type StoredCredential = {
  id: string
  serviceId: CredentialServiceId
  // Display name; for built-in services this is the canonical service label, for custom it is
  // user-supplied.
  name: string
  // Optional non-secret identity (AWS access key id, GitHub username, contact email…).
  username?: string
  secretRef?: string
  // Masked preview of the secret (e.g. "sk-a…wxyz"), computed at write time and stored non-secret
  // so the renderer never needs to decrypt just to show a hint.
  hint?: string
  createdAt: number
  updatedAt: number
}

// Renderer-safe projection of one credential: no plaintext, no ciphertext.
export type CredentialView = {
  id: string
  serviceId: CredentialServiceId
  name: string
  username?: string
  hint?: string
  hasSecret: boolean
  createdAt: number
  updatedAt: number
}

// Upsert request. `id` absent → create; present → update in place. `secret` empty/undefined keeps
// the existing secret (edit without retyping); non-empty replaces it.
export type SetCredentialRequest = {
  id?: string
  serviceId: CredentialServiceId
  name?: string
  username?: string
  secret?: string
}

export type CredentialTestResult = {
  ok: boolean
  message: string
  detail?: string
  // Failure category used by the UI to offer targeted recovery guidance
  // ('auth': invalid/expired secret, 'network': unreachable service, 'format': malformed secret).
  kind?: 'auth' | 'network' | 'format' | 'unknown'
}

// Result of a connection test against a user-added MCP server (IC23): whether it answered, and what it
// advertises. A failure is a first-class outcome here — the point of the action is to tell "the server is
// unreachable" apart from "the server has no tools", which a bare tool list cannot express.
export type CustomServerTestResult = {
  ok: boolean
  // The tools the server advertised (present on success; an empty array is a real answer, distinct from a
  // failure — which is the whole reason this result is not just a tool list).
  tools?: string[]
  // Raw failure text, for diagnostics; the sentence the user sees is composed by the renderer (9 locales).
  detail?: string
}

// Re-export the egress allowlist schema (defined in shared/egress.ts) so consumers that import
// settings types from here keep one source.
export type { EgressSettings, EgressDomainGroupId } from './egress'
export type { ProxySettings, ProxyMode, ProxyType, ManualProxyConfig } from './proxy'
export type { ExternalComputeEndpoint, CreateExternalComputeEndpointRequest } from './compute'

// Test request: the credential id plus an optional plaintext override (empty = use the stored
// secret).
export type TestCredentialRequest = {
  id: string
  secret?: string
}

// Transport for a user-added custom MCP server: stdio (local command) or a remote HTTP variant.
export type CustomServerTransport = 'stdio' | 'streamable_http' | 'sse'

// Renderer-safe view of one user-added custom MCP server (no secret env/header values).
export type CustomServerView = {
  id: string
  // Immutable agent-facing route used by host.mcp, Specialists, and generated MCP skills.
  slug: string
  // User-facing label; spaces and punctuation are allowed.
  name: string
  description?: string
  transport: CustomServerTransport
  enabled: boolean
  // Physical availability is independent of Main's enabled toggle. An invalid persisted server may
  // remain visible to a Specialist but can never be selected or dispatched.
  availability?: 'unavailable' | 'unauthenticated'
  // Display-only config summary (the command that runs, its args, or the remote URL). env/headers
  // are intentionally omitted — they may hold secrets and stay write-only from the UI.
  command?: string
  args?: string[]
  url?: string
  hasHeaders?: boolean
  oauth?: {
    clientMetadataUrl?: string
    authorizationServerUrl?: string
    scopes?: string[]
    hasTokens: boolean
  }
}

// The connectors list plus custom servers and shared credential state, returned by list/mutation calls.
export type ConnectorsSnapshot = {
  connectors: ConnectorView[]
  customServers: CustomServerView[]
  ncbi: NcbiCredentialsView
}

export type SetConnectorEnabledRequest = { id: string; enabled: boolean }

// A bulk change is applied connector by connector and reported the same way: one outcome per requested
// connector, so a batch is never a single opaque event and a partial failure says which items failed and
// why rather than only that something did.
export type SetConnectorsEnabledRequest = {
  items: readonly { id: string; enabled: boolean }[]
}

export type SetConnectorsEnabledItemResult = {
  connector: string
  enabled: boolean
  /** False when the connector was already in the requested state — the entry is still reported. */
  changed: boolean
  error?: string
}

export type SetConnectorsEnabledResult = {
  results: readonly SetConnectorsEnabledItemResult[]
  changed: number
  unchanged: number
  failed: number
  /** When the batch was applied, so the per-item outcomes can be placed in time. */
  appliedAt: string
  snapshot: ConnectorsSnapshot
}
export type SetConnectorAutoAllowRequest = { id: string; autoAllow: boolean }
export type SetToolPermissionRequest = { toolId: string; permission: ToolPermission }
export type SetNcbiCredentialsRequest = { contactEmail?: string; apiKey?: string }

// Add a custom MCP server. stdio requires `command`; the remote transports require `url`.
export type AddCustomServerRequest = {
  name: string
  slug?: string
  description?: string
  transport: CustomServerTransport
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  oauth?: {
    clientMetadataUrl?: string
    authorizationServerUrl?: string
    scopes?: string[]
  } | null
}
export type SetCustomServerEnabledRequest = { id: string; enabled: boolean }
export type RemoveCustomServerRequest = { id: string }
export type AuthenticateCustomServerRequest = { id: string }

export const CONNECTOR_TEMPLATE_MAX_BYTES = 256 * 1024

// Versioned, credential-free exchange format for sharing one custom Connector. Secret fields list
// names only; values are always supplied locally through the trusted Add Connector form.
export type ConnectorTemplateDefinition = {
  schemaVersion: 1
  kind: 'purescience.connector'
  name: string
  slug: string
  description?: string
  transport: CustomServerTransport
  command?: string
  args?: string[]
  url?: string
  requiredSecrets?: {
    environment?: string[]
    headers?: string[]
  }
  oauth?: {
    clientMetadataUrl?: string
    authorizationServerUrl?: string
    scopes?: string[]
  }
}

export type ConnectorTemplateDiagnostic = {
  severity: 'error' | 'warning'
  code: string
  message: string
  path?: string
  /**
   * Values the sentence needs beyond the code itself (the expected type, an item count, the offending
   * name). The message above stays canonical English for logs and tests; a localized sentence is
   * assembled from `code` + these values, so no sentence needs to be parsed to be translated.
   */
  params?: Record<string, string | number>
}

export type ConnectorTemplatePreview = {
  definition?: ConnectorTemplateDefinition
  diagnostics: ConnectorTemplateDiagnostic[]
  ready: boolean
}

export type ConnectorTemplateExportPreview = ConnectorTemplatePreview & {
  connectorId: string
  digest?: string
  suggestedFileName?: string
}

export type ConnectorTemplateSelectionResult =
  { cancelled: true } | { cancelled: false; fileName: string; preview: ConnectorTemplatePreview }

export type SelectCustomServerTemplateRequest = {
  fileName: string
  contents: string
}

export type ExportCustomServerTemplateRequest = { id: string; expectedDigest: string }
export type ExportCustomServerTemplateResult = { saved: boolean }

// Edit an existing custom MCP server. The name is immutable (it is the server's identity — host.mcp
// routing, skill-doc name, and per-tool policy keys all depend on it). Omitted env/headers keep the
// stored values; providing them replaces the set.
export type UpdateCustomServerRequest = {
  id: string
  description?: string
  transport: CustomServerTransport
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  oauth?: {
    clientMetadataUrl?: string
    authorizationServerUrl?: string
    scopes?: string[]
  } | null
}

// A per-call approval request for a connector tool invocation (external data-egress gate). Sent from
// main to the renderer, which shows an approval card and responds with a decision.
export type ConnectorApprovalRequest = {
  id: string
  connector: string // bundled connector id or custom server name
  method: string
  argsPreview: string // truncated JSON preview of the call arguments
  // The session that triggered the connector call, so a desktop notification can surface and open
  // that conversation. Absent for call paths that don't carry one.
  sessionId?: string
  // Missing only when talking to an older main process during development; renderer falls back to Once.
  availableScopes?: ConnectorApprovalScope[]
  // Set only when the call leaves something behind ON THE SERVICE — it creates state the caller cannot
  // take back (a list registered on someone else's server, a job queued on a remote host) — as opposed
  // to sending a query. The card has to say so where the decision is made: the scope wording ("applies
  // to this call only") describes how long the APPROVAL lasts, which a reader can mistake for how long
  // the call's effect lasts. Absent for every tool that only reads.
  persistsOnService?: boolean
  /**
   * Set when what is being approved is an action of the APP itself rather than a connector call
   * (today: exporting the structure view). The card must then be worded from this block — it must NOT
   * print `connector`/`method` as if a connector were about to be called, because for an app action that
   * would be a false label on the very surface the user decides on. In that case `connector` carries the
   * app surface id (`structure-view`) and `method` the action id, purely so older readers have something
   * to show; the wording comes from here. Absent for every real connector call (unchanged behaviour).
   *
   * Wording is NOT carried as prose: the payload holds the facts (what it writes, whether it carries the
   * region the user marked) and the card words them with the user's own language.
   */
  appAction?: {
    surface: 'structure-view'
    action: 'export-view-image' | 'export-structure-file' | 'load-remote-structure'
    /** What the action leaves behind on disk. Empty is not a valid value — an export writes something. */
    writes: { kind: 'image' | 'structure-file'; fileName: string; extension: string }[]
    /** True when the bytes carry the region the user named/selected (so the card can say exactly that). */
    carriesMarkedRegion?: boolean
  }
}
export type ConnectorApprovalScope = 'once' | 'session' | 'project' | 'global'
export type ApprovalDecision = ConnectorApprovalScope | 'deny'
export type RespondApprovalRequest = { id: string; decision: ApprovalDecision }

// Minimal settings slice the remote-file-browser bookmark helpers depend on. Declared here in
// src/shared (not src/main) so src/shared/remote-fs.ts stays within the shared layer — the full
// StoredSettings in src/main structurally satisfies this shape.
export type ComputeBookmarkStore = { computeBookmarks?: Record<string, string[]> }
