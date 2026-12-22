import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize, parse } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import type {
  AgentFrameworkId,
  AppIconVariant,
  ChatApiEndpoint,
  ClaudeSubscriptionProviderId,
  ClaudeInfo,
  CredentialServiceId,
  ExportAuthorKind,
  MemoryCategory,
  MemoryNote,
  MemorySettings,
  ProviderType,
  ProviderValidationFailure,
  ReasoningEffort,
  StoredCredential,
  ValidationCategory
} from '../../shared/settings'
import { normalizeBuiltinAgent, type BuiltinAgentPreference } from '../../shared/builtin-agent'
import type { EgressSettings } from '../../shared/egress'
import type { ManualProxyConfig, ProxySettings } from '../../shared/proxy'
import {
  DEFAULT_EXECUTION_PROTECTION_SETTINGS,
  isRemoteUnprotectedExecutionPolicy,
  type ExecutionProtectionSettings
} from '../../shared/execution-protection'
import { sanitizeFunctionModels, type FunctionModels } from '../../shared/function-models'
import { sanitizeSkillAvailability, type SkillAvailability } from '../../shared/skill-availability'
import { isAgentFrameworkId, SCENARIO_MODEL_IDS } from '../../shared/settings'
import type { ScenarioModels } from '../../shared/settings'
import type { ExternalComputeEndpoint } from '../../shared/compute'
import {
  CLAUDE_ISOLATED_PROVIDER_ID,
  CLAUDE_SHARED_PROVIDER_ID,
  CODEX_SUBSCRIPTION_PROVIDER_ID,
  SETTINGS_FILE_VERSION,
  claudeIsolatedProviderIdentity,
  codexSubscriptionProviderIdentity,
  isAppIconVariant,
  isClaudeSubscriptionProvider,
  isClaudeSubscriptionProviderId,
  isCodexSubscriptionProvider,
  isCodexSubscriptionProviderId,
  isReasoningEffort,
  type VisionModelConfiguration
} from '../../shared/settings'
import { isOfficialVendorId } from '../../shared/provider-registry'
import { isPermissionProfileId, type PermissionProfileId } from '../../shared/permission-profiles'
import {
  isCustomReasoningEffortTransport,
  isReasoningEffortPresetSetting
} from '../../shared/reasoning-effort'
import type { PackageMirror } from '../../shared/mirror'
import type { NotebookLanguage } from '../../shared/notebook'
import type { RuntimeEnablement, RuntimeSelection } from '../../shared/notebook-runtime'
import type { CloseActionPreference } from '../../shared/window-controls'
import { customConnectorSlug, isCustomConnectorSlug } from '../../shared/custom-connector'
import { createLogger } from '../logger'
import {
  createEmptySettings,
  type StoredComputeGrant,
  type StoredConnectors,
  type StoredCodexInfo,
  type StoredCustomMcpServer,
  type StoredProvider,
  type StoredSettings
} from './types'

const SETTINGS_FILE = 'settings.json'

const log = createLogger('settings.repository')

const PROVIDER_TYPES = new Set<ProviderType>([
  'custom',
  'claude-shared',
  'claude-isolated',
  'official',
  'codex-shared',
  'codex-isolated'
])

const CREDENTIAL_SERVICE_IDS = new Set<CredentialServiceId>([
  'aws',
  'github',
  'gcp',
  'azure',
  'modal',
  'nvidia',
  'openalex',
  'literature',
  'custom'
])

const VALIDATION_CATEGORIES = new Set<ValidationCategory>([
  'ok',
  'network',
  'auth',
  'model-not-found',
  'bad-url',
  'timeout',
  'incompatible',
  'server-error',
  'unknown'
])

// Checks for plain JSON objects so untrusted settings payloads can be sanitized safely.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined

// Rebuilds a record<string,string>, dropping any key whose value isn't a string. Returns undefined
// for a non-record input or when nothing survives.
const asStringRecord = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined

  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )

  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

// Rebuilds a record<string,boolean>, dropping any key whose value isn't a boolean. Returns an empty
// record (never undefined) for a non-record input so callers get a stable, always-mergeable map.
const asBooleanRecord = (value: unknown): Record<string, boolean> => {
  if (!isRecord(value)) return {}

  const entries = Object.entries(value).filter(
    (entry): entry is [string, boolean] => typeof entry[1] === 'boolean'
  )

  return Object.fromEntries(entries)
}

const CUSTOM_MCP_TRANSPORTS = new Set<StoredCustomMcpServer['transport']>([
  'stdio',
  'streamable_http',
  'sse'
])

// Rebuilds claude metadata from allowed fields only.
const sanitizeClaudeInfo = (value: unknown): ClaudeInfo | undefined => {
  if (!isRecord(value)) return undefined

  const info: ClaudeInfo = {}
  const resolvedPath = asString(value.resolvedPath)
  const version = asString(value.version)

  if (resolvedPath) info.resolvedPath = resolvedPath
  if (version) info.version = version

  return Object.keys(info).length > 0 ? info : undefined
}

const sanitizeCodexInfo = (value: unknown): StoredCodexInfo | undefined => {
  if (!isRecord(value)) return undefined

  const info: StoredCodexInfo = {}
  const resolvedPath = asString(value.resolvedPath)
  const version = asString(value.version)
  const nativePath = asString(value.nativePath)
  const nativeVersion = asString(value.nativeVersion)

  if (resolvedPath) info.resolvedPath = resolvedPath
  if (version) info.version = version
  if (nativePath) info.nativePath = nativePath
  if (nativeVersion) info.nativeVersion = nativeVersion

  return Object.keys(info).length > 0 ? info : undefined
}

// Rebuilds a recorded validation failure, dropping it unless it has a numeric timestamp and a known
// category (status/message are optional). Without this the field would be stripped on every read.
const sanitizeValidationFailure = (value: unknown): ProviderValidationFailure | undefined => {
  if (!isRecord(value)) return undefined

  const at = asNumber(value.at)
  const category = asString(value.category) as ValidationCategory | undefined

  if (at === undefined || !category || !VALIDATION_CATEGORIES.has(category)) return undefined

  const failure: ProviderValidationFailure = { at, category }
  const status = asNumber(value.status)
  const message = asString(value.message)

  if (status !== undefined) failure.status = status
  if (message) failure.message = message

  return failure
}

// Rebuilds one provider record, dropping unknown fields and records missing required identity.
// An unknown `type` is dropped at load time and logged at WARN — usually a stale provider kind from a
// prior version (e.g. the removed 'claude-default'). A bad value must never reach the active snapshot.
const sanitizeProvider = (value: unknown): StoredProvider | undefined => {
  if (!isRecord(value)) return undefined

  const id = asString(value.id)
  const type = asString(value.type) as ProviderType | undefined
  const name = asString(value.name)

  if (!id || !type || name === undefined) return undefined

  if (!PROVIDER_TYPES.has(type)) {
    log.warn('dropping stored provider with unknown type', { id, type })

    return undefined
  }

  // An official provider without a recognizable vendor is unusable (no base URL/catalog to resolve),
  // so drop the corrupt record rather than keep a provider that can never spawn or validate.
  const vendorId = isOfficialVendorId(value.vendorId) ? value.vendorId : undefined

  if (type === 'official' && !vendorId) return undefined

  const provider: StoredProvider = { id, type, name }
  const baseUrl = asString(value.baseUrl)
  const model = asString(value.model)
  const rawContextWindow = asNumber(value.contextWindow)
  const contextWindow =
    rawContextWindow !== undefined && Number.isSafeInteger(rawContextWindow) && rawContextWindow > 0
      ? rawContextWindow
      : undefined
  const supportsImageInput = asBoolean(value.supportsImageInput)
  // Recorded permission for a plaintext endpoint. Absent (and false) both mean "not allowed": only an
  // explicit true is consent, so the gate cannot be opened by a missing field.
  const allowInsecureEndpoint = asBoolean(value.allowInsecureEndpoint)
  const reasoningEffortPreset = isReasoningEffortPresetSetting(value.reasoningEffortPreset)
    ? value.reasoningEffortPreset
    : undefined
  const reasoningEffortTransport = isCustomReasoningEffortTransport(value.reasoningEffortTransport)
    ? value.reasoningEffortTransport
    : undefined
  const region = asString(value.region)
  const keyRef = asString(value.keyRef)
  const keyMask = asString(value.keyMask)
  const lastValidatedAt = asNumber(value.lastValidatedAt)
  const lastValidationFailure = sanitizeValidationFailure(value.lastValidationFailure)
  const expiresAt = asNumber(value.expiresAt)
  const disconnectedAt = asNumber(value.disconnectedAt)
  const codexAuthMode = asString(value.codexAuthMode)
  // Keep only a clean list of non-empty string model ids.
  const fetchedModels = Array.isArray(value.fetchedModels)
    ? value.fetchedModels.filter(
        (entry): entry is string => typeof entry === 'string' && entry !== ''
      )
    : undefined

  // Resolve the provider's chat endpoints, migrating the removed scalar `apiType` on legacy records
  // ('both' meant anthropic+openai) to the explicit array. Only known endpoint values survive.
  const rawEndpoints = Array.isArray(value.apiEndpoints) ? value.apiEndpoints : []
  const knownEndpoints = rawEndpoints.filter(
    (entry): entry is ChatApiEndpoint =>
      entry === 'anthropic' || entry === 'openai' || entry === 'responses'
  )
  const legacyApiType = asString(value.apiType)
  const apiEndpoints: ChatApiEndpoint[] =
    knownEndpoints.length > 0
      ? [...new Set(knownEndpoints)]
      : legacyApiType === 'both'
        ? ['anthropic', 'openai']
        : legacyApiType === 'anthropic' ||
            legacyApiType === 'openai' ||
            legacyApiType === 'responses'
          ? [legacyApiType]
          : []

  if (baseUrl) provider.baseUrl = baseUrl
  if (model) provider.model = model
  if (contextWindow !== undefined) provider.contextWindow = contextWindow
  if (supportsImageInput !== undefined) provider.supportsImageInput = supportsImageInput
  if (allowInsecureEndpoint !== undefined) provider.allowInsecureEndpoint = allowInsecureEndpoint
  if (reasoningEffortPreset !== undefined && type === 'custom') {
    provider.reasoningEffortPreset = reasoningEffortPreset
  }
  if (reasoningEffortTransport !== undefined && type === 'custom') {
    provider.reasoningEffortTransport = reasoningEffortTransport
  }
  if (apiEndpoints.length > 0) provider.apiEndpoints = apiEndpoints
  if (vendorId) provider.vendorId = vendorId
  if (region) provider.region = region
  if (fetchedModels && fetchedModels.length > 0) provider.fetchedModels = fetchedModels
  if (keyRef) provider.keyRef = keyRef
  if (keyMask) provider.keyMask = keyMask
  if (lastValidatedAt !== undefined) provider.lastValidatedAt = lastValidatedAt
  if (lastValidationFailure) provider.lastValidationFailure = lastValidationFailure
  if (expiresAt !== undefined) provider.expiresAt = expiresAt
  if (disconnectedAt !== undefined && type === 'claude-shared') {
    provider.disconnectedAt = disconnectedAt
  }
  if (
    isCodexSubscriptionProvider(type) &&
    (codexAuthMode === 'imported' || codexAuthMode === 'isolated')
  ) {
    provider.codexAuthMode = codexAuthMode
  }

  return provider
}

// Rebuilds one custom MCP server, dropping unknown fields and records missing required identity.
// Phase 1 only wires up the stdio transport end-to-end, so stdio additionally requires a non-empty
// `command`; `url` is accepted (for the remote transports) but not yet validated further.
export const sanitizeCustomMcpServer = (value: unknown): StoredCustomMcpServer | undefined => {
  if (!isRecord(value)) return undefined

  const id = asString(value.id)
  const name = asString(value.name)
  const transport = asString(value.transport) as StoredCustomMcpServer['transport'] | undefined
  const enabled = asBoolean(value.enabled)

  if (
    !id ||
    !name ||
    !transport ||
    !CUSTOM_MCP_TRANSPORTS.has(transport) ||
    enabled === undefined
  ) {
    return undefined
  }

  const command = asString(value.command)
  const url = asString(value.url)

  if (transport === 'stdio' && !command) return undefined
  if ((transport === 'streamable_http' || transport === 'sse') && !url) return undefined

  const storedSlug = asString(value.slug)
  const server: StoredCustomMcpServer = { id, name, transport, enabled }
  if (storedSlug && isCustomConnectorSlug(storedSlug)) server.slug = storedSlug

  if (command) server.command = command
  const args = asStringArray(value.args)
  if (args.length) server.args = args
  const env = asStringRecord(value.env)
  if (env) server.env = env
  const envRefs = asStringRecord(value.envRefs)
  if (envRefs) server.envRefs = envRefs
  if (url) server.url = url
  const headers = asStringRecord(value.headers)
  if (headers) server.headers = headers
  const headerRefs = asStringRecord(value.headerRefs)
  if (headerRefs) server.headerRefs = headerRefs
  if (transport !== 'stdio' && isRecord(value.oauth)) {
    const oauth: NonNullable<StoredCustomMcpServer['oauth']> = {}
    const clientMetadataUrl = asString(value.oauth.clientMetadataUrl)
    const authorizationServerUrl = asString(value.oauth.authorizationServerUrl)
    const scopes = asStringArray(value.oauth.scopes)
      .map((scope) => scope.trim())
      .filter(Boolean)
    if (clientMetadataUrl) oauth.clientMetadataUrl = clientMetadataUrl
    if (authorizationServerUrl) oauth.authorizationServerUrl = authorizationServerUrl
    if (scopes.length) oauth.scopes = [...new Set(scopes)]
    server.oauth = oauth
  }
  const oauthRef = asString(value.oauthRef)
  if (server.oauth) {
    delete server.headers
    delete server.headerRefs
    if (oauthRef) server.oauthRef = oauthRef
  }
  const trustedAt = asNumber(value.trustedAt)
  if (trustedAt !== undefined) server.trustedAt = trustedAt
  const description = asString(value.description)
  if (description) server.description = description

  return server
}

// Rebuilds one compute grant, dropping records with missing required string fields.
const sanitizeComputeGrant = (value: unknown): StoredComputeGrant | undefined => {
  if (!isRecord(value)) return undefined
  const projectId = asString(value.projectId)
  const operation = asString(value.operation)
  const providerId = asString(value.providerId)
  if (!projectId || !operation || !providerId) return undefined
  return { projectId, operation, providerId }
}

// Rebuilds the connectors block from allowed fields only.
export const sanitizeConnectors = (value: unknown): StoredConnectors | undefined => {
  if (!isRecord(value)) return undefined
  const connectors: StoredConnectors = {
    enabledIds: asStringArray(value.enabledIds),
    autoAllowIds: asStringArray(value.autoAllowIds)
  }
  const contactEmail = asString(value.contactEmail)
  const ncbiApiKeyRef = asString(value.ncbiApiKeyRef)
  if (contactEmail) connectors.contactEmail = contactEmail
  if (ncbiApiKeyRef) connectors.ncbiApiKeyRef = ncbiApiKeyRef
  const blockedToolIds = asStringArray(value.blockedToolIds)
  if (blockedToolIds.length) connectors.blockedToolIds = blockedToolIds
  const askToolIds = asStringArray(value.askToolIds)
  if (askToolIds.length) connectors.askToolIds = askToolIds
  const disabledConnectorIds = asStringArray(value.disabledConnectorIds)
  if (disabledConnectorIds.length)
    connectors.disabledConnectorIds = [...new Set(disabledConnectorIds)]
  const customMcpServers = Array.isArray(value.customMcpServers)
    ? value.customMcpServers
        .map(sanitizeCustomMcpServer)
        .filter((server): server is StoredCustomMcpServer => !!server)
    : []
  if (customMcpServers.length) connectors.customMcpServers = customMcpServers
  return connectors
}

// Rebuilds a PackageMirror from untrusted JSON, keeping only string url/path fields. Returns
// undefined when nothing valid remains (absent == public hosts default).
export const sanitizePackageMirror = (value: unknown): PackageMirror | undefined => {
  if (!isRecord(value)) return undefined

  const condaChannel = asString(value.condaChannel)
  const pypiIndex = asString(value.pypiIndex)
  const cranMirror = asString(value.cranMirror)
  const caBundle = asString(value.caBundle)
  const result: PackageMirror = {}

  if (condaChannel) result.condaChannel = condaChannel
  if (pypiIndex) result.pypiIndex = pypiIndex
  if (cranMirror) result.cranMirror = cranMirror
  if (caBundle) result.caBundle = caBundle

  return Object.keys(result).length > 0 ? result : undefined
}

// Rebuilds the stored credential list from untrusted JSON. Only entries with a valid service id
// and a non-empty name survive; secrets stay as opaque keyRef strings (validated as such by the
// service layer, never decrypted here). A malformed payload yields undefined so a corrupt write
// falls back to "never written" rather than an empty store that could mask a real credential.
export const sanitizeCredentials = (value: unknown): StoredCredential[] | undefined => {
  if (!Array.isArray(value)) return undefined

  const credentials = value
    .map((entry) => {
      if (!isRecord(entry)) return undefined
      const id = asString(entry.id)
      const name = asString(entry.name)
      const serviceId = asString(entry.serviceId)
      if (!id || !name || !serviceId) return undefined
      if (!CREDENTIAL_SERVICE_IDS.has(serviceId as CredentialServiceId)) return undefined
      const username = asString(entry.username)
      const secretRef = asString(entry.secretRef)
      const hint = asString(entry.hint)
      return {
        id,
        serviceId: serviceId as CredentialServiceId,
        name,
        ...(username !== undefined ? { username } : {}),
        ...(secretRef !== undefined ? { secretRef } : {}),
        ...(hint !== undefined ? { hint } : {}),
        createdAt: asNumber(entry.createdAt) ?? 0,
        updatedAt: asNumber(entry.updatedAt) ?? 0
      }
    })
    .filter((entry): entry is StoredCredential => entry !== undefined)

  return credentials
}

// Rebuilds the stored external compute endpoints from untrusted JSON: only valid kind/providerId
// pairs with a credential reference survive.
export const sanitizeExternalComputeEndpoints = (
  value: unknown
): ExternalComputeEndpoint[] | undefined => {
  if (!Array.isArray(value)) return undefined

  const endpoints = value
    .map((entry) => {
      if (!isRecord(entry)) return undefined
      const id = asString(entry.id)
      const providerId = asString(entry.providerId)
      const kind = asString(entry.kind)
      const displayName = asString(entry.displayName)
      const credentialId = asString(entry.credentialId)
      // Ray endpoints carry no stored secret (the CLI reads ~/.ray/auth_token), so an empty
      // credentialId is the truthful state for them rather than a corrupt record.
      const secretOptional = kind === 'ray' || kind === 'k8s'
      if (!id || !providerId || !kind || !displayName || (!credentialId && !secretOptional)) {
        return undefined
      }
      if (kind !== 'modal' && kind !== 'nvidia_nim' && kind !== 'ray' && kind !== 'k8s') {
        return undefined
      }
      if (!providerId.startsWith(`${kind}:`)) return undefined
      const baseUrl = asString(entry.baseUrl)
      const modelName = asString(entry.modelName)
      const image = asString(entry.image)
      const detailsDoc = asString(entry.detailsDoc)
      return {
        id,
        providerId,
        kind,
        displayName,
        credentialId,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(modelName !== undefined ? { modelName } : {}),
        ...(image !== undefined ? { image } : {}),
        detailsDoc: detailsDoc ?? '',
        detailsUpdatedAt: asNumber(entry.detailsUpdatedAt),
        createdAt: asNumber(entry.createdAt) ?? 0,
        updatedAt: asNumber(entry.updatedAt) ?? 0
      }
    })
    .filter((entry): entry is ExternalComputeEndpoint => entry !== undefined)

  return endpoints
}

// Rebuilds the stored egress allowlist settings from untrusted JSON: only boolean group flags and
// string domains survive. A malformed payload yields undefined ("unrestricted default").
export const sanitizeEgressSettings = (value: unknown): EgressSettings | undefined => {
  if (!isRecord(value)) return undefined

  const groups: Record<string, boolean> = {}
  if (isRecord(value.groups)) {
    for (const [key, enabled] of Object.entries(value.groups)) {
      if (typeof enabled === 'boolean') groups[key] = enabled
    }
  }
  const customDomains = asStringArray(value.customDomains)
    .map((domain) =>
      domain
        .toLowerCase()
        .trim()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
    )
    .filter(Boolean)

  return { enabled: value.enabled === true, groups, customDomains }
}

// Rebuilds the stored execution-protection preferences from untrusted JSON. An unknown policy value
// resolves to the default ("ask explicitly") rather than being dropped: a settings file edited by
// hand must not be able to make unprotected remote execution silent.
export const sanitizeExecutionProtectionSettings = (
  value: unknown
): ExecutionProtectionSettings | undefined => {
  if (!isRecord(value)) return undefined
  return {
    remoteUnprotectedPolicy: isRemoteUnprotectedExecutionPolicy(value.remoteUnprotectedPolicy)
      ? value.remoteUnprotectedPolicy
      : DEFAULT_EXECUTION_PROTECTION_SETTINGS.remoteUnprotectedPolicy
  }
}

// Rebuilds the stored child-process proxy settings from untrusted JSON: mode must be
// 'system' or 'manual', and a manual entry only survives with a known type, a non-empty
// host, and a port in 1..65535. A malformed payload yields undefined (follow system).
export const sanitizeProxySettings = (value: unknown): ProxySettings | undefined => {
  if (!isRecord(value)) return undefined

  const mode = value.mode === 'manual' ? 'manual' : value.mode === 'system' ? 'system' : undefined
  if (!mode) return undefined

  if (mode === 'system') return { mode: 'system' }

  const manual = isRecord(value.manual) ? value.manual : undefined
  if (!manual) return undefined

  const type =
    manual.type === 'http' || manual.type === 'https' || manual.type === 'socks5'
      ? manual.type
      : undefined
  const host = asString(manual.host)?.trim()
  const port = asNumber(manual.port)
  if (!type || !host || port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
    return undefined
  }

  const noProxy = asStringArray(manual.noProxy)
    .map((entry) => entry.trim())
    .filter(Boolean)
  const config: ManualProxyConfig = { type, host, port, ...(noProxy.length > 0 ? { noProxy } : {}) }

  return { mode: 'manual', manual: config }
}

// Rebuilds the per-scenario model overrides from untrusted JSON: only the three known scenario ids
// survive, and each override needs a non-empty providerId + model. Unknown ids/entries are dropped
// (they inherit the active model); a malformed payload yields undefined (no overrides).

// Rebuilds the Vision relay target from untrusted JSON. Until this existed the field was written but
// never read back: every getSettings() went through this whitelist, which did not carry it, so the
// picker's choice was persisted to disk and then discarded on the next read — the dropdown snapped back
// to "禁用" and the relay never engaged, with no error anywhere to explain it.

// Agent CLI locations recorded by detection and by one-click install. These used to be written and then
// dropped on the next read by this whitelist, which is why a machine with all three installed kept showing
// "未安装" cards: pipx/npm succeeded, detection found the binary, the path landed in settings.json — and the
// very next getSettings() discarded it, so the status card and the preflight both saw nothing.
const AGENT_PATH_FIELDS = [
  'codebuddyPath',
  'codebuddyVersion',
  'hermesPath',
  'hermesVersion',
  'deepseekHarnessPath',
  'deepseekHarnessVersion'
] as const

const keepAgentPaths = (value: Record<string, unknown>, settings: StoredSettings): void => {
  for (const field of AGENT_PATH_FIELDS) {
    const recorded = asString(value[field])?.trim()

    if (recorded) settings[field] = recorded
  }
}

export const sanitizeVisionModel = (value: unknown): VisionModelConfiguration | undefined => {
  if (!isRecord(value)) return undefined

  const providerId = asString(value.providerId)?.trim()
  const model = asString(value.model)?.trim()
  if (!providerId || !model) return undefined

  const effort = value.reasoningEffort
  const reasoningEffort =
    effort === 'default' ||
    effort === 'low' ||
    effort === 'medium' ||
    effort === 'high' ||
    effort === 'xhigh' ||
    effort === 'max'
      ? effort
      : 'default'

  return { providerId, model, reasoningEffort }
}

export const sanitizeScenarioModels = (value: unknown): ScenarioModels | undefined => {
  if (!isRecord(value)) return undefined

  const result: ScenarioModels = {}
  for (const scenario of SCENARIO_MODEL_IDS) {
    const entry = isRecord(value[scenario]) ? value[scenario] : undefined
    if (!entry) continue
    const providerId = asString(entry.providerId)?.trim()
    const model = asString(entry.model)?.trim()
    if (!providerId || !model) continue
    const reasoningEffort =
      entry.reasoningEffort === 'default' ||
      entry.reasoningEffort === 'low' ||
      entry.reasoningEffort === 'medium' ||
      entry.reasoningEffort === 'high' ||
      entry.reasoningEffort === 'xhigh' ||
      entry.reasoningEffort === 'max'
        ? entry.reasoningEffort
        : undefined
    result[scenario] = {
      providerId,
      model,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

// Rebuilds MemorySettings from untrusted JSON: only string id/name/text and numeric timestamps
// survive; notes pointing at a missing category are dropped; an empty enabled flag defaults to
// false so memory never silently resumes after a corrupt write.
export const sanitizeMemorySettings = (value: unknown): MemorySettings | undefined => {
  if (!isRecord(value)) return undefined

  const categories = Array.isArray(value.categories)
    ? value.categories
        .map((entry) => {
          if (!isRecord(entry)) return undefined
          const id = asString(entry.id)
          const name = asString(entry.name)
          if (!id || !name) return undefined
          const prompt = asString(entry.prompt)
          const autoRecall = asBoolean(entry.autoRecall)
          return {
            id,
            name,
            createdAt: asNumber(entry.createdAt) ?? 0,
            ...(prompt !== undefined ? { prompt } : {}),
            ...(autoRecall !== undefined ? { autoRecall } : {})
          }
        })
        .filter((entry): entry is MemoryCategory => entry !== undefined)
    : []

  const categoryIds = new Set(categories.map((category) => category.id))
  const notes = Array.isArray(value.notes)
    ? value.notes
        .map((entry) => {
          if (!isRecord(entry)) return undefined
          const id = asString(entry.id)
          const categoryId = asString(entry.categoryId)
          const text = asString(entry.text)
          // Empty text is a valid mid-edit state: the panel creates notes through a composer, but a
          // user can also clear an existing note's text and retype it. Dropping empty notes here
          // used to silently delete the note being edited, so only a non-string text is rejected.
          if (!id || !categoryId || text === undefined || !categoryIds.has(categoryId)) {
            return undefined
          }
          return {
            id,
            categoryId,
            text,
            createdAt: asNumber(entry.createdAt) ?? 0,
            updatedAt: asNumber(entry.updatedAt) ?? 0,
            // Provenance fields are optional; preserve them when present.
            ...(asString(entry.evidence) !== undefined
              ? { evidence: asString(entry.evidence) }
              : {}),
            ...(asString(entry.subjectVersionId) !== undefined
              ? { subjectVersionId: asString(entry.subjectVersionId) }
              : {}),
            ...(asString(entry.supersededBy) !== undefined
              ? { supersededBy: asString(entry.supersededBy) }
              : {}),
            ...(asNumber(entry.lastSurfacedAt) !== undefined
              ? { lastSurfacedAt: asNumber(entry.lastSurfacedAt) }
              : {})
          }
        })
        .filter((entry): entry is MemoryNote => entry !== undefined)
    : []

  // Categories and notes are deliberately non-optional: a hand-edited file that drops the arrays
  // yields an empty memory rather than an undefined one the UI would have to treat as "never set".
  return {
    enabled: value.enabled === true,
    categories,
    notes
  }
}

// Rebuilds the whole settings document, keeping activeProviderId only when it points at a provider.
// 与 settings/transport-validation.ts 的 ATTRIBUTION_MAX_LENGTH 同一个数：写入时封顶，读回时复核。
// 两处各写一遍常量是刻意的 —— 一条规则两个执行点，任何一处漏了都能被这里的用例抓到。
const EXPORT_ATTRIBUTION_MAX_LENGTH = 200

const sanitizeSettings = (value: unknown): StoredSettings => {
  if (!isRecord(value)) return createEmptySettings()

  const sanitizedProviders = Array.isArray(value.providers)
    ? value.providers
        .map(sanitizeProvider)
        .filter((provider): provider is StoredProvider => !!provider)
    : []
  const legacyActiveProviderId = asString(value.activeProviderId)
  const codexProviders = sanitizedProviders.filter((provider) =>
    isCodexSubscriptionProvider(provider.type)
  )
  const activeCodexProvider = codexProviders.find(
    (provider) => provider.id === legacyActiveProviderId
  )
  const selectedCodexProvider = activeCodexProvider ?? codexProviders[0]
  const migratedCodexProvider = selectedCodexProvider
    ? {
        ...selectedCodexProvider,
        id: CODEX_SUBSCRIPTION_PROVIDER_ID,
        // `codex-shared` is legacy setup input only. Runtime always uses the app-owned
        // subscription home, so sanitized/newly persisted state has one isolated form.
        type: 'codex-isolated' as const,
        // Releases before codexAuthMode normalized both setup choices to the subscription id, so
        // that shape is ambiguous. Prefer isolated to preserve the established runtime behavior;
        // legacy shared users can explicitly re-import into the new app-owned profile.
        codexAuthMode: selectedCodexProvider.codexAuthMode ?? 'isolated',
        name: codexSubscriptionProviderIdentity().name
      }
    : undefined

  // A legacy shared provider's validation describes credentials in the user's global Codex home,
  // not the isolated home selected above. Do not present that stale state as an app-owned login;
  // the Settings card will offer a fresh sign-in instead.
  if (selectedCodexProvider?.type === 'codex-shared' && migratedCodexProvider) {
    delete migratedCodexProvider.lastValidatedAt
    delete migratedCodexProvider.lastValidationFailure
    delete migratedCodexProvider.expiresAt
  }

  const providers = [
    ...sanitizedProviders.filter((provider) => !isCodexSubscriptionProvider(provider.type)),
    ...(migratedCodexProvider ? [migratedCodexProvider] : [])
  ]
  const settings: StoredSettings = {
    version: SETTINGS_FILE_VERSION,
    providers
  }
  const claudeSubscriptionProviderId = asString(value.claudeSubscriptionProviderId)

  if (
    claudeSubscriptionProviderId &&
    isClaudeSubscriptionProviderId(claudeSubscriptionProviderId) &&
    providers.some(
      (provider) =>
        provider.id === claudeSubscriptionProviderId && isClaudeSubscriptionProvider(provider.type)
    )
  ) {
    settings.claudeSubscriptionProviderId = claudeSubscriptionProviderId
  }
  const claude = sanitizeClaudeInfo(value.claude)
  const codex = sanitizeCodexInfo(value.codex)
  const activeProviderId =
    legacyActiveProviderId && isCodexSubscriptionProviderId(legacyActiveProviderId)
      ? CODEX_SUBSCRIPTION_PROVIDER_ID
      : legacyActiveProviderId

  if (claude) settings.claude = claude
  if (codex) settings.codex = codex
  if (activeProviderId && providers.some((provider) => provider.id === activeProviderId)) {
    settings.activeProviderId = activeProviderId

    // activeModel migration: v2 stores it explicitly; a pre-v2 file has none, so backfill from the
    // active provider's own model (which was the only model it could run).
    const activeProvider = providers.find((provider) => provider.id === activeProviderId)
    const activeModel = asString(value.activeModel) ?? activeProvider?.model

    if (activeModel) settings.activeModel = activeModel
  }

  const onboardingCompletedAt = asNumber(value.onboardingCompletedAt)

  if (onboardingCompletedAt !== undefined) {
    settings.onboardingCompletedAt = onboardingCompletedAt
  }

  const disabledSkillIds = Array.isArray(value.disabledSkillIds)
    ? [
        ...new Set(
          value.disabledSkillIds.filter(
            (entry): entry is string => typeof entry === 'string' && entry !== ''
          )
        )
      ]
    : []

  if (disabledSkillIds.length > 0) {
    settings.disabledSkillIds = disabledSkillIds
  }

  const skillAvailability = sanitizeSkillAvailability(value.skillAvailability)

  if (skillAvailability) settings.skillAvailability = skillAvailability

  const trustedSkillIds = Array.isArray(value.trustedSkillIds)
    ? [
        ...new Set(
          value.trustedSkillIds.filter(
            (entry): entry is string => typeof entry === 'string' && entry !== ''
          )
        )
      ]
    : []

  if (trustedSkillIds.length > 0) {
    settings.trustedSkillIds = trustedSkillIds
  }

  const connectors = sanitizeConnectors(value.connectors)

  if (connectors) settings.connectors = connectors

  const packageMirror = sanitizePackageMirror(value.packageMirror)

  if (packageMirror) settings.packageMirror = packageMirror

  const memory = sanitizeMemorySettings(value.memory)

  if (memory) settings.memory = memory

  const credentials = sanitizeCredentials(value.credentials)

  if (credentials) settings.credentials = credentials

  const egress = sanitizeEgressSettings(value.egress)

  if (egress) settings.egress = egress

  const executionProtection = sanitizeExecutionProtectionSettings(value.executionProtection)

  if (executionProtection) settings.executionProtection = executionProtection

  const functionModels = sanitizeFunctionModels(value.functionModels)

  if (functionModels) settings.functionModels = functionModels

  const proxy = sanitizeProxySettings(value.proxy)

  if (proxy) settings.proxy = proxy

  const autoApplyUpdate = value.autoApplyUpdate

  if (typeof autoApplyUpdate === 'boolean') settings.autoApplyUpdate = autoApplyUpdate

  const scenarioModels = sanitizeScenarioModels(value.scenarioModels)

  if (scenarioModels) settings.scenarioModels = scenarioModels

  const visionModel = sanitizeVisionModel(value.visionModel)

  if (visionModel) settings.visionModel = visionModel

  keepAgentPaths(value, settings)

  if (isRecord(value.computeBookmarks)) {
    const bookmarks: Record<string, string[]> = {}

    for (const [providerId, paths] of Object.entries(value.computeBookmarks)) {
      const kept = Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
        : []

      if (kept.length > 0) bookmarks[providerId] = kept
    }

    if (Object.keys(bookmarks).length > 0) settings.computeBookmarks = bookmarks
  }

  const externalComputeEndpoints = sanitizeExternalComputeEndpoints(value.externalComputeEndpoints)

  if (externalComputeEndpoints) settings.externalComputeEndpoints = externalComputeEndpoints

  const pathsNormalizedAt = asNumber(value.pathsNormalizedAt)

  if (pathsNormalizedAt !== undefined) {
    settings.pathsNormalizedAt = pathsNormalizedAt
  }

  const legacyDataMovePromptDismissedAt = asNumber(value.legacyDataMovePromptDismissedAt)

  if (legacyDataMovePromptDismissedAt !== undefined) {
    settings.legacyDataMovePromptDismissedAt = legacyDataMovePromptDismissedAt
  }

  // Only accept an absolute, normalized dataRoot. A relative path (corrupt or hand-edited
  // settings.json) would make the entire data tree resolve against process.cwd(); drop it so
  // initDataRoot falls back to the default. Mirrors the PURESCIENCE_STORAGE_ROOT absolute contract.
  const dataRoot = asString(value.dataRoot)?.trim()

  if (dataRoot && isAbsolute(dataRoot)) {
    // normalize collapses redundant separators; strip any trailing separator so the stored form
    // matches dataRootForPicked's canonical (no-trailing-slash) output — samePath() compares exact
    // strings, so a stray trailing slash would wrongly fail the "is default" check. Never strip past a
    // filesystem root, though: turning "C:\" into "C:" would make an absolute path drive-relative.
    const normalized = normalize(dataRoot)
    const { root } = parse(normalized)
    settings.dataRoot =
      normalized.length > root.length ? normalized.replace(/[\\/]+$/, '') : normalized
  }

  // Selected agent backend; only the known ids survive so a bad value can't leak through.
  const agentFrameworkId = asString(value.agentFrameworkId)

  // Every id in the AgentFrameworkId union is admissible. This used to hard-code three of the four, so a
  // successfully persisted `codebuddy` selection was dropped the next time the document was parsed — which
  // is why `settings:set-agent-framework` answered ok and the setting stayed claude-code.
  if (agentFrameworkId && isAgentFrameworkId(agentFrameworkId)) {
    settings.agentFrameworkId = agentFrameworkId
  }

  // Reasoning-effort preference; only the known levels survive so a bad value can't leak through.
  const reasoningEffort = asString(value.reasoningEffort)

  if (isReasoningEffort(reasoningEffort)) {
    settings.reasoningEffort = reasoningEffort
  }

  // Built-in runtime preference; a bad shape falls back to the default rather than half-applying.
  if (value.builtinAgent !== undefined) {
    settings.builtinAgent = normalizeBuiltinAgent(value.builtinAgent)
  }

  // Desktop-notification preference; only a real boolean survives.
  const notificationsEnabled = asBoolean(value.notificationsEnabled)

  if (notificationsEnabled !== undefined) {
    settings.notificationsEnabled = notificationsEnabled
  }

  // Conversation Skill import preference; only a real boolean survives.
  const conversationSkillImportEnabled = asBoolean(value.conversationSkillImportEnabled)

  if (conversationSkillImportEnabled !== undefined) {
    settings.conversationSkillImportEnabled = conversationSkillImportEnabled
  }

  // Chemistry (RDKit) MCP server preference; only a real boolean survives.
  const chemistryToolsEnabled = asBoolean(value.chemistryToolsEnabled)

  if (chemistryToolsEnabled !== undefined) {
    settings.chemistryToolsEnabled = chemistryToolsEnabled
  }

  const closePreference = asString(value.closePreference)

  if (closePreference === 'minimize' || closePreference === 'quit') {
    settings.closePreference = closePreference
  }

  // App-icon look; only a known variant survives so a bad value can't leak through.
  const appIconVariant = value.appIconVariant

  if (isAppIconVariant(appIconVariant)) {
    settings.appIconVariant = appIconVariant
  }

  // Interface language the renderer reported. Free-form but bounded: a language tag, not prose.
  const uiLanguage = asString(value.uiLanguage)?.trim()

  if (uiLanguage !== undefined && uiLanguage.length > 0 && uiLanguage.length <= 35) {
    settings.uiLanguage = uiLanguage
  }

  // 导出署名 / 机构 / 许可：这三个字段会被逐字写进导出包，所以只在通过同一套规则时保留
  // （裁空白、非空、长度封顶；控制字符由 transport 层在入参处就挡掉了，手改文件里的则在这里被丢弃）。
  // 缺了这段，`setExportAuthor` 写下的值读回来就没了 —— 用户填的署名永远进不了导出包，
  // 而只用 harness 直连 writer 的测试看不出这件事。
  const exportAuthor = asString(value.exportAuthor)?.trim()
  if (
    exportAuthor &&
    exportAuthor.length > 0 &&
    exportAuthor.length <= EXPORT_ATTRIBUTION_MAX_LENGTH
  ) {
    settings.exportAuthor = exportAuthor
    const exportAuthorKind = value.exportAuthorKind
    if (exportAuthorKind === 'person' || exportAuthorKind === 'organization') {
      settings.exportAuthorKind = exportAuthorKind
    }
    const exportAffiliation = asString(value.exportAffiliation)?.trim()
    if (
      exportAffiliation &&
      exportAffiliation.length > 0 &&
      exportAffiliation.length <= EXPORT_ATTRIBUTION_MAX_LENGTH
    ) {
      settings.exportAffiliation = exportAffiliation
    }
  }
  const exportLicense = asString(value.exportLicense)?.trim()
  if (
    exportLicense &&
    exportLicense.length > 0 &&
    exportLicense.length <= EXPORT_ATTRIBUTION_MAX_LENGTH
  ) {
    settings.exportLicense = exportLicense
  }

  // New-conversation approval default; only known profiles survive hand-edited settings.json.
  const defaultPermissionProfile = value.defaultPermissionProfile

  if (isPermissionProfileId(defaultPermissionProfile)) {
    settings.defaultPermissionProfile = defaultPermissionProfile
  }

  const useIntent = value.useIntent

  if (useIntent === 'commercial' || useIntent === 'non-commercial') {
    settings.useIntent = useIntent
  }

  const opencodePath = asString(value.opencodePath)

  if (opencodePath) {
    settings.opencodePath = opencodePath

    const opencodeVersion = asString(value.opencodeVersion)
    if (opencodeVersion) settings.opencodeVersion = opencodeVersion
  }

  const notebookRuntimes = sanitizeNotebookRuntimes(value.notebookRuntimes)

  if (notebookRuntimes) {
    settings.notebookRuntimes = notebookRuntimes
  }

  const notebookRuntimeEnablement = sanitizeRuntimeEnablement(value.notebookRuntimeEnablement)

  if (notebookRuntimeEnablement) {
    settings.notebookRuntimeEnablement = notebookRuntimeEnablement
  }

  const notebookManualInterpreters = sanitizeManualInterpreters(value.notebookManualInterpreters)

  if (notebookManualInterpreters) {
    settings.notebookManualInterpreters = notebookManualInterpreters
  }

  // Persist project-scope compute grants. Unknown/corrupt entries are dropped; well-formed ones
  // are preserved. Empty array is omitted (same as absent).
  const computeGrants = Array.isArray(value.computeGrants)
    ? value.computeGrants
        .map(sanitizeComputeGrant)
        .filter((g): g is StoredComputeGrant => g !== undefined)
    : undefined

  if (computeGrants && computeGrants.length > 0) {
    settings.computeGrants = computeGrants
  }

  return settings
}

// Validates the per-language manual-interpreter catalog: a map of language -> array of non-empty,
// de-duplicated absolute-ish path strings. Non-string / empty entries are dropped; an empty result for
// a language is omitted, and an empty overall map returns undefined (so it is not persisted).
const sanitizeManualInterpreters = (
  value: unknown
): Partial<Record<NotebookLanguage, string[]>> | undefined => {
  if (!isRecord(value)) return undefined
  const result: Partial<Record<NotebookLanguage, string[]>> = {}
  for (const language of ['python', 'r'] as const) {
    const paths = asStringArray(value[language])
    const cleaned = [...new Set((paths ?? []).map((p) => p.trim()).filter((p) => p.length > 0))]
    if (cleaned.length > 0) result[language] = cleaned
  }
  return Object.keys(result).length > 0 ? result : undefined
}

// Validates one persisted RuntimeSelection. 'managed' carries no extra fields; 'external' requires a
// non-empty interpreter path and coerces the two boolean flags (default false — a persisted external
// env is read-only and not an app overlay unless explicitly recorded). Anything else -> undefined
// (dropped), so a corrupt entry can never grant unexpected package-write authority.
const sanitizeRuntimeSelection = (value: unknown): RuntimeSelection | undefined => {
  if (!isRecord(value)) return undefined
  if (value.source === 'managed') return { source: 'managed' }
  if (value.source === 'external') {
    const interpreterPath = asString(value.interpreterPath)
    if (!interpreterPath) return undefined
    const interpreterArgs = asStringArray(value.interpreterArgs)
    return {
      source: 'external',
      interpreterPath,
      ...(interpreterArgs.length > 0 ? { interpreterArgs } : {}),
      appOwnedOverlay: value.appOwnedOverlay === true,
      packageInstallAuthorized: value.packageInstallAuthorized === true
    }
  }
  return undefined
}

// Per-language runtime selections; only the known languages are kept, invalid entries dropped. Returns
// undefined when nothing valid is present so the field stays absent (== "use the managed default").
const sanitizeNotebookRuntimes = (
  value: unknown
): Partial<Record<NotebookLanguage, RuntimeSelection>> | undefined => {
  if (!isRecord(value)) return undefined
  const result: Partial<Record<NotebookLanguage, RuntimeSelection>> = {}
  for (const language of ['python', 'r'] as const) {
    const selection = sanitizeRuntimeSelection(value[language])
    // R is managed-only in v1 (the external resolver + overlay are Python-specific), so an external R
    // selection is rejected here rather than reaching a broken code path from a hand-edited file.
    if (!selection) continue
    if (language === 'r' && selection.source === 'external') continue
    result[language] = selection
  }
  return Object.keys(result).length > 0 ? result : undefined
}

// Rebuilds one language's RuntimeEnablement, keeping only string->boolean entries in both maps and
// dropping any non-object input. A hand-edited or corrupt entry can therefore never grant unexpected
// enablement or package-write authority (a bad value simply falls back to the provenance default).
const sanitizeRuntimeEnablementEntry = (value: unknown): RuntimeEnablement => ({
  enabled: asBooleanRecord(isRecord(value) ? value.enabled : undefined),
  installAuthorized: asBooleanRecord(isRecord(value) ? value.installAuthorized : undefined)
})

// Per-language v4 enablement; only the known languages are kept, empty entries dropped. Returns
// undefined when nothing valid is present so the field stays absent (== "use the provenance default").
const sanitizeRuntimeEnablement = (
  value: unknown
): Partial<Record<NotebookLanguage, RuntimeEnablement>> | undefined => {
  if (!isRecord(value)) return undefined
  const result: Partial<Record<NotebookLanguage, RuntimeEnablement>> = {}
  for (const language of ['python', 'r'] as const) {
    const entry = sanitizeRuntimeEnablementEntry(value[language])
    if (
      Object.keys(entry.enabled).length === 0 &&
      Object.keys(entry.installAuthorized).length === 0
    ) {
      continue
    }
    result[language] = entry
  }
  return Object.keys(result).length > 0 ? result : undefined
}

// Publishing settings.json replaces a destination that another process may hold open — on Windows a
// real-time scanner, the search indexer, or a second app instance. `rename` then fails with EPERM/EBUSY
// even though nothing about our write is wrong, and a single unretried attempt turned every such
// collision into a lost mutation: one Windows P0 run logged
// `EPERM: operation not permitted, rename '…settings.json.<n>.tmp' -> '…settings.json'` in 103 of its 257
// spec processes, each leaving its temp file behind. The condition is transient, so retry it with
// backoff (the shape agent-config-files.ts already uses for the same class of failure) and give up only
// once the window is exhausted — the caller still sees the original error when it is.
const SETTINGS_RENAME_RETRY_DELAYS_MS = [25, 50, 100, 200, 400] as const
const TRANSIENT_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EEXIST', 'ENOTEMPTY'])

// Injection seams for the retry, so tests can drive the transient-failure branches without touching the
// filesystem's locking. Production passes neither and gets the module-level defaults above.
type SettingsWriteOptions = {
  // Narrower than `typeof rename` on purpose: this only ever moves the temp path we just wrote, and the
  // narrow signature keeps the test seam free of PathLike.
  renameFile?: (from: string, to: string) => Promise<void>
  retryDelaysMs?: readonly number[]
}

// Owns durable reads/writes of the single settings.json document. Writes are serialized through a
// queue and made atomic (temp + rename); an unreadable file falls back to empty settings so the app
// still boots into onboarding. All secret handling lives above this layer (crypto.ts / service.ts);
// the repository only persists whatever records it is given.
class SettingsRepository {
  private saveQueue: Promise<void> = Promise.resolve()
  private writeSequence = 0

  constructor(
    private readonly storageDir: string,
    private readonly writeOptions: SettingsWriteOptions = {}
  ) {}

  private get settingsPath(): string {
    return join(this.storageDir, SETTINGS_FILE)
  }

  // Reads and sanitizes the settings document, returning empty settings when nothing is stored yet.
  async getSettings(): Promise<StoredSettings> {
    try {
      const raw = await readFile(this.settingsPath, 'utf8')

      return sanitizeSettings(JSON.parse(raw) as unknown)
    } catch {
      return createEmptySettings()
    }
  }

  // Inserts or replaces a provider by id, then returns the persisted document. An existing provider is
  // replaced in place so the list keeps its creation order (editing or re-testing must not reorder it);
  // a new provider is appended.
  async upsertProvider(provider: StoredProvider): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const index = settings.providers.findIndex((existing) => existing.id === provider.id)
      const providers = [...settings.providers]

      if (index >= 0) providers[index] = provider
      else providers.push(provider)

      return {
        ...settings,
        providers,
        ...(isClaudeSubscriptionProvider(provider.type) &&
        isClaudeSubscriptionProviderId(provider.id)
          ? { claudeSubscriptionProviderId: provider.id }
          : {})
      }
    })
  }

  // Updates the single claude-isolated provider record (id is fixed at builtin-claude-isolated).
  // The patch carries only the key-bearing fields the controller writes — model/lastValidatedAt/etc
  // stay on whatever the renderer/service previously set, so a paste does not stomp the validated-at
  // timestamp the validation flow recorded. When the record does not exist yet (a fresh install's
  // first paste) it is created with the fixed id/name, mirroring codex's single subscription record.
  async upsertClaudeIsolatedProvider(
    patch: Partial<
      Pick<StoredProvider, 'keyRef' | 'keyMask' | 'lastValidatedAt' | 'lastValidationFailure'>
    >
  ): Promise<StoredSettings> {
    const identity = claudeIsolatedProviderIdentity()

    return this.mutate((settings) => {
      const index = settings.providers.findIndex(
        (existing) => existing.id === CLAUDE_ISOLATED_PROVIDER_ID
      )

      if (index >= 0) {
        const providers = [...settings.providers]

        providers[index] = { ...providers[index], ...patch }
        return { ...settings, providers }
      }

      const created: StoredProvider = {
        id: identity.id,
        type: 'claude-isolated',
        name: identity.name
      }

      return { ...settings, providers: [...settings.providers, { ...created, ...patch }] }
    })
  }

  async updateClaudeIsolatedCredentialsIfExists(
    patch: Pick<StoredProvider, 'keyRef' | 'keyMask'>
  ): Promise<boolean> {
    let applied = false

    await this.mutate((settings) => {
      const index = settings.providers.findIndex(
        (provider) => provider.id === CLAUDE_ISOLATED_PROVIDER_ID
      )
      if (index < 0) return settings

      const providers = [...settings.providers]
      providers[index] = { ...providers[index], ...patch }
      applied = true

      return { ...settings, providers }
    })

    return applied
  }

  // Records a probe result only while the credential that was probed is still current. Login probes
  // run a subprocess and can overlap logout, deletion, edits, or a second paste; comparing inside the
  // serialized mutation prevents a stale result from restoring an old provider snapshot or marking a
  // replacement token as verified.
  async updateClaudeIsolatedValidationIfKeyMatches(
    expectedKeyRef: string | undefined,
    patch: Pick<StoredProvider, 'expiresAt' | 'lastValidatedAt' | 'lastValidationFailure'>
  ): Promise<boolean> {
    let applied = false

    await this.mutate((settings) => {
      const index = settings.providers.findIndex(
        (provider) => provider.id === CLAUDE_ISOLATED_PROVIDER_ID
      )
      if (index < 0 || settings.providers[index].keyRef !== expectedKeyRef) return settings

      const providers = [...settings.providers]
      providers[index] = { ...providers[index], ...patch }
      applied = true

      return { ...settings, providers }
    })

    return applied
  }

  async updateClaudeSharedValidationIfUnchanged(
    expectedProvider: StoredProvider,
    expectedPreferredMode: ClaudeSubscriptionProviderId | undefined,
    expectedResolvedModel: string | undefined,
    patch: Pick<StoredProvider, 'disconnectedAt' | 'lastValidatedAt' | 'lastValidationFailure'>
  ): Promise<boolean> {
    let applied = false

    await this.mutate((settings) => {
      const index = settings.providers.findIndex(
        (provider) => provider.id === CLAUDE_SHARED_PROVIDER_ID
      )
      if (index < 0) return settings

      const currentProvider = settings.providers[index]
      // Only the effective shared-Claude target belongs in this CAS. Models selected on unrelated
      // active providers do not change what the completed shared probe actually verified.
      const currentResolvedModel =
        settings.activeProviderId === CLAUDE_SHARED_PROVIDER_ID
          ? (settings.activeModel ?? currentProvider?.model)
          : currentProvider?.model
      if (
        settings.claudeSubscriptionProviderId !== expectedPreferredMode ||
        currentResolvedModel !== expectedResolvedModel ||
        !isDeepStrictEqual(currentProvider, expectedProvider)
      ) {
        return settings
      }

      const providers = [...settings.providers]
      providers[index] = { ...providers[index], ...patch }
      applied = true

      return { ...settings, providers }
    })

    return applied
  }

  // Removes a provider and clears the active pointer (and model) when it referenced the removed one.
  // Claude's two fixed records are one collapsed provider in the UI, so deleting either id removes
  // the whole subscription group atomically, including its persisted display preference.
  async deleteProvider(id: string): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const deletingClaudeSubscription = isClaudeSubscriptionProviderId(id)
      const removedIds = new Set(
        settings.providers
          .filter(
            (provider) =>
              provider.id === id ||
              (deletingClaudeSubscription && isClaudeSubscriptionProvider(provider.type))
          )
          .map((provider) => provider.id)
      )
      const providers = settings.providers.filter((provider) => !removedIds.has(provider.id))
      const clearedActive =
        settings.activeProviderId !== undefined && removedIds.has(settings.activeProviderId)
      const activeProviderId = clearedActive ? undefined : settings.activeProviderId
      const activeModel = clearedActive ? undefined : settings.activeModel

      return {
        ...settings,
        providers,
        activeProviderId,
        activeModel,
        ...(deletingClaudeSubscription ? { claudeSubscriptionProviderId: undefined } : {})
      }
    })
  }

  // Sets (or clears) the active provider pointer and its model, ignoring ids that do not exist. The
  // caller (service) resolves the concrete model, so an undefined model here clears it.
  async setActiveProvider(id: string | undefined, model?: string): Promise<StoredSettings> {
    return this.mutate((settings) => {
      if (id !== undefined && !settings.providers.some((provider) => provider.id === id)) {
        return settings
      }

      return {
        ...settings,
        activeProviderId: id,
        activeModel: id === undefined ? undefined : model,
        ...(id !== undefined && isClaudeSubscriptionProviderId(id)
          ? { claudeSubscriptionProviderId: id }
          : {})
      }
    })
  }

  // Records the detected claude executable metadata for later spawns.
  async setClaudeInfo(claude: ClaudeInfo): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, claude }))
  }

  // Sets (or clears back to public hosts when empty) the package-mirror configuration.
  async setPackageMirror(mirror: PackageMirror): Promise<StoredSettings> {
    const sanitized = sanitizePackageMirror(mirror)

    return this.mutate((settings) => ({ ...settings, packageMirror: sanitized }))
  }

  // Persists the user's editable memory notes. Sanitized before write so a malformed payload can
  // never persist (a note referencing a missing category would silently vanish on next read).
  async setMemory(memory: MemorySettings): Promise<StoredSettings> {
    const sanitized = sanitizeMemorySettings(memory) ?? {
      enabled: false,
      categories: [],
      notes: []
    }

    return this.mutate((settings) => ({ ...settings, memory: sanitized }))
  }

  // Records that recall injected these notes just now, by stamping each one's `lastSurfacedAt`.
  //
  // A TARGETED mutation rather than `setMemory(...)`: the panel can be editing notes at the very moment a
  // session starts, and rewriting the whole memory blob from a background caller would clobber that edit.
  // Sanitising is deliberately skipped — this changes one numeric field on notes that are already
  // persisted, and it must not silently drop a note the sanitiser would disagree with mid-edit.
  async markNotesSurfaced(noteIds: readonly string[], at: number): Promise<StoredSettings> {
    const ids = new Set(noteIds)
    if (ids.size === 0) return this.getSettings()
    return this.mutate((settings) => {
      const memory = settings.memory
      if (!memory) return settings
      let changed = false
      const notes = memory.notes.map((note) => {
        if (!ids.has(note.id) || note.lastSurfacedAt === at) return note
        changed = true
        return { ...note, lastSurfacedAt: at }
      })
      return changed ? { ...settings, memory: { ...memory, notes } } : settings
    })
  }

  async setUseIntent(useIntent: 'commercial' | 'non-commercial'): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, useIntent }))
  }

  // Replaces the whole credential list (single-writer for the store; the service encrypts each
  // secret before it reaches here).
  async setCredentials(credentials: StoredCredential[]): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, credentials }))
  }

  // Persists the network egress allowlist settings. Sanitized before write.
  async setEgress(egress: EgressSettings): Promise<StoredSettings> {
    const sanitized = sanitizeEgressSettings(egress) ?? {
      enabled: false,
      groups: {},
      customDomains: []
    }
    return this.mutate((settings) => ({ ...settings, egress: sanitized }))
  }

  // Persists the execution-protection preferences. Sanitized before write, so an unknown policy can
  // never reach disk (it resolves to the default "ask explicitly" instead).
  // Persists the per-target skill availability. Sanitized before write; a map whose targets are all empty or
  // malformed clears it, which is what "every target loads what the global setting allows" already means.
  async setSkillAvailability(availability: SkillAvailability): Promise<StoredSettings> {
    const sanitized = sanitizeSkillAvailability(availability)
    return this.mutate((settings) => {
      if (sanitized) return { ...settings, skillAvailability: sanitized }
      const { skillAvailability: _dropped, ...rest } = settings

      return rest
    })
  }

  // Persists the per-function model overrides. Sanitized before write; a map whose slots are all unknown to
  // this build (or malformed) clears the overrides, which is what "no function model" already means.
  async setFunctionModels(functionModels: FunctionModels): Promise<StoredSettings> {
    const sanitized = sanitizeFunctionModels(functionModels)
    return this.mutate((settings) => {
      if (sanitized) return { ...settings, functionModels: sanitized }
      const { functionModels: _dropped, ...rest } = settings

      return rest
    })
  }

  async setExecutionProtection(protection: ExecutionProtectionSettings): Promise<StoredSettings> {
    const sanitized = sanitizeExecutionProtectionSettings(protection) ?? {
      ...DEFAULT_EXECUTION_PROTECTION_SETTINGS
    }
    return this.mutate((settings) => ({ ...settings, executionProtection: sanitized }))
  }

  // Persists the child-process proxy settings. Sanitized before write; a malformed
  // payload falls back to the default (follow system).
  async setProxy(proxy: ProxySettings): Promise<StoredSettings> {
    const sanitized = sanitizeProxySettings(proxy) ?? { mode: 'system' }
    return this.mutate((settings) => ({ ...settings, proxy: sanitized }))
  }

  // Persists the per-scenario model override map. Sanitized before write; an empty or
  // malformed map clears the overrides (every scenario inherits the active model).
  async setScenarioModels(scenarioModels: ScenarioModels): Promise<StoredSettings> {
    const sanitized = sanitizeScenarioModels(scenarioModels)
    const next = sanitized && Object.keys(sanitized).length > 0 ? sanitized : undefined
    return this.mutate((settings) => {
      const { scenarioModels: _dropped, ...rest } = settings
      return next ? { ...rest, scenarioModels: next } : rest
    })
  }

  // Persists the opt-in update auto-apply flag. Absence means off (manual apply), so false is
  // dropped rather than stored — the default state is simply the field's absence.
  async setAutoApplyUpdate(enabled: boolean): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const { autoApplyUpdate: _dropped, ...rest } = settings
      return enabled ? { ...rest, autoApplyUpdate: true } : rest
    })
  }

  // Replaces the external compute endpoints list.
  async setExternalComputeEndpoints(endpoints: ExternalComputeEndpoint[]): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, externalComputeEndpoints: endpoints }))
  }

  // Persists the selected agent backend; applied on the next reconnect.
  async setAgentFramework(id: AgentFrameworkId): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, agentFrameworkId: id }))
  }

  // Persists the reasoning-effort preference; applied to sessions created after the next reconnect.
  async setReasoningEffort(effort: ReasoningEffort): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, reasoningEffort: effort }))
  }

  // Persists the desktop-notification preference; read fresh at notification time so it applies
  // immediately, without a restart.
  async setBuiltinAgent(preference: BuiltinAgentPreference): Promise<StoredSettings> {
    return this.mutate((settings) => ({
      ...settings,
      builtinAgent: normalizeBuiltinAgent(preference)
    }))
  }

  async setNotificationsEnabled(enabled: boolean): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, notificationsEnabled: enabled }))
  }

  // Persists whether subsequent conversations receive the Skill import MCP and its instructions.
  async setConversationSkillImportEnabled(enabled: boolean): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, conversationSkillImportEnabled: enabled }))
  }

  // Persists whether subsequent sessions are handed the app-owned chemistry MCP server.
  async setChemistryToolsEnabled(enabled: boolean): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, chemistryToolsEnabled: enabled }))
  }

  // Persists the Windows titlebar-close behavior; undefined restores the confirmation dialog.
  async setClosePreference(preference: CloseActionPreference | undefined): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, closePreference: preference }))
  }

  // Persists the selected app-icon look; applied live to the window and dock/taskbar by the caller.
  async setAppIconVariant(variant: AppIconVariant): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, appIconVariant: variant }))
  }

  // Persists the interface language the renderer is showing, so main-process prose (a background
  // delivery's continuation turn) can speak the same language even with no window open.
  async setUiLanguage(language: string): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, uiLanguage: language }))
  }

  // 导出署名：RO-Crate 的 author 只能来自用户自己填的内容。空串与空白一律存成 undefined，
  // 因为「用户清空了这一栏」和「从没填过」在下游是同一件事：都不写这个字段。
  // 类型（个人/机构）与文字分开存：它只决定导出里的 `@type`。没给就保留已存的那一个，
  // 清空署名时也一并清掉——没有署名时留着一个类型是悬空的偏好。
  async setExportAuthor(
    author: string | undefined,
    kind?: ExportAuthorKind,
    affiliation?: string
  ): Promise<StoredSettings> {
    const trimmed = author?.trim()
    const trimmedAffiliation = affiliation?.trim()
    return this.mutate((settings) => {
      // 三种情况必须分得开（否则「清空机构」与「这次没提机构」会落到同一个存储结果）：
      //   affiliation === undefined → 这次只改署名，已存的机构保留；
      //   affiliation === '' 或空白 → 用户清空了机构，存 undefined；
      //   没有署名 → 机构一并清掉，留着是悬空的偏好。
      const hasAuthor = Boolean(trimmed && trimmed.length > 0)
      const nextAffiliation = !hasAuthor
        ? undefined
        : affiliation === undefined
          ? settings.exportAffiliation
          : trimmedAffiliation && trimmedAffiliation.length > 0
            ? trimmedAffiliation
            : undefined
      return {
        ...settings,
        exportAuthor: hasAuthor ? trimmed : undefined,
        exportAuthorKind: hasAuthor ? (kind ?? settings.exportAuthorKind) : undefined,
        exportAffiliation: nextAffiliation
      }
    })
  }

  // 导出许可：同上。不提供默认许可证——猜一个许可证比缺一个更糟。
  async setExportLicense(license: string | undefined): Promise<StoredSettings> {
    const trimmed = license?.trim()
    return this.mutate((settings) => ({
      ...settings,
      exportLicense: trimmed && trimmed.length > 0 ? trimmed : undefined
    }))
  }

  // Persists the approval profile applied to conversations created after this preference changes.
  async setDefaultPermissionProfile(profile: PermissionProfileId): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, defaultPermissionProfile: profile }))
  }

  // Persists the optional Vision model relay target; undefined disables the relay. Validation of
  // the target (provider exists, supports image input, framework-compatible) happens in the
  // VisionModelOwner before this write, so the repository stores whatever it is given.
  async setVisionModel(
    configuration: VisionModelConfiguration | undefined
  ): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, visionModel: configuration }))
  }

  // Records the detected opencode executable path + version for later spawns + the settings status card.
  async setOpencodeInfo(resolvedPath: string, version?: string): Promise<StoredSettings> {
    return this.mutate((settings) => ({
      ...settings,
      opencodePath: resolvedPath,
      opencodeVersion: version
    }))
  }

  // Records the detected CodeBuddy executable path + version for later spawns + the settings status card.
  async setCodebuddyInfo(resolvedPath: string, version?: string): Promise<StoredSettings> {
    return this.mutate((settings) => ({
      ...settings,
      codebuddyPath: resolvedPath,
      codebuddyVersion: version
    }))
  }

  // Forgets the recorded CodeBuddy executable so the status card and gates reflect an uninstall.
  async clearCodebuddyInfo(): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const { codebuddyPath, codebuddyVersion, ...rest } = settings

      void codebuddyPath
      void codebuddyVersion

      return rest
    })
  }

  // Records the detected Hermes executable path + version for later spawns + the settings status card.
  async setHermesInfo(resolvedPath: string, version?: string): Promise<StoredSettings> {
    return this.mutate((settings) => ({
      ...settings,
      hermesPath: resolvedPath,
      hermesVersion: version
    }))
  }

  // Forgets the recorded Hermes executable so the status card reflects an uninstall.
  async clearHermesInfo(): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const { hermesPath, hermesVersion, ...rest } = settings

      void hermesPath
      void hermesVersion

      return rest
    })
  }

  async setDeepSeekHarnessInfo(resolvedPath: string, version?: string): Promise<StoredSettings> {
    return this.mutate((settings) => ({
      ...settings,
      deepseekHarnessPath: resolvedPath,
      deepseekHarnessVersion: version
    }))
  }

  // Forgets the recorded DeepSeek Harness server so the card reflects an uninstall.
  async clearDeepSeekHarnessInfo(): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const { deepseekHarnessPath, deepseekHarnessVersion, ...rest } = settings

      void deepseekHarnessPath
      void deepseekHarnessVersion

      return rest
    })
  }

  async setCodexInfo(codex: StoredCodexInfo): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, codex }))
  }

  async clearCodexInfo(): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const { codex, ...rest } = settings

      void codex
      return rest
    })
  }

  // Forgets the recorded opencode executable so the status card and gates reflect an uninstall. Called
  // when a re-detect finds nothing; otherwise a stale path lingers and a spawn against the gone binary
  // fails with EPIPE.
  async clearOpencodeInfo(): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const { opencodePath, opencodeVersion, ...rest } = settings

      void opencodePath
      void opencodeVersion

      return rest
    })
  }

  // Stamps the onboarding-completed time exactly once; later calls leave the first value intact.
  async markOnboardingComplete(timestamp: number): Promise<StoredSettings> {
    return this.mutate((settings) =>
      settings.onboardingCompletedAt === undefined
        ? { ...settings, onboardingCompletedAt: timestamp }
        : settings
    )
  }

  // Stamps the legacy-path-normalization completion time exactly once; later calls leave the first
  // value intact, so a caller can safely call this every launch once the pass has succeeded.
  async markPathsNormalized(timestamp: number): Promise<StoredSettings> {
    return this.mutate((settings) =>
      settings.pathsNormalizedAt === undefined
        ? { ...settings, pathsNormalizedAt: timestamp }
        : settings
    )
  }

  // Stamps the legacy-data-move prompt as answered exactly once (moved, relocated, or declined);
  // later calls leave the first value intact, so the prompt is never shown again.
  async markLegacyDataMovePromptDismissed(timestamp: number): Promise<StoredSettings> {
    return this.mutate((settings) =>
      settings.legacyDataMovePromptDismissedAt === undefined
        ? { ...settings, legacyDataMovePromptDismissedAt: timestamp }
        : settings
    )
  }

  // Persists the new data-root path after a successful migration (see storage/migration-service.ts).
  // Unlike the marker fields above this is not idempotent-once: each call overwrites the prior value.
  async setDataRoot(path: string): Promise<StoredSettings> {
    return this.mutate((settings) => ({ ...settings, dataRoot: path }))
  }

  // Sets (or clears, when `selection` is null) the persisted runtime choice for one language. The
  // value is run through the SAME sanitizer used on read, so a bad selection can never be persisted;
  // external R is rejected here too (managed-only in v1, mirroring sanitizeNotebookRuntimes). Clearing
  // deletes the language's entry and drops the whole `notebookRuntimes` map when it becomes empty, so
  // an absent map keeps meaning "use the managed default".
  async setRuntimeSelection(
    language: NotebookLanguage,
    selection: RuntimeSelection | null
  ): Promise<StoredSettings> {
    const sanitized = selection === null ? null : sanitizeRuntimeSelection(selection)

    if (selection !== null && !sanitized) {
      throw new Error('Invalid runtime selection.')
    }
    if (sanitized && language === 'r' && sanitized.source === 'external') {
      throw new Error('R only supports the managed runtime.')
    }

    return this.mutate((settings) => {
      const current: Partial<Record<NotebookLanguage, RuntimeSelection>> = {
        ...settings.notebookRuntimes
      }

      if (sanitized === null) delete current[language]
      else current[language] = sanitized

      const notebookRuntimes = Object.keys(current).length > 0 ? current : undefined

      return { ...settings, notebookRuntimes }
    })
  }

  // Replaces one language's v4 RuntimeEnablement (the explicit enabled-override + install-auth maps).
  // The value is run through the SAME sanitizer used on read, so a corrupt entry can never be
  // persisted. An entry that sanitizes to empty (both maps empty) deletes the language's entry, and
  // the whole `notebookRuntimeEnablement` map is dropped once it becomes empty, so an absent map keeps
  // meaning "use the provenance default".
  async setRuntimeEnablement(
    language: NotebookLanguage,
    enablement: RuntimeEnablement
  ): Promise<StoredSettings> {
    const sanitized = sanitizeRuntimeEnablementEntry(enablement)
    const isEmpty =
      Object.keys(sanitized.enabled).length === 0 &&
      Object.keys(sanitized.installAuthorized).length === 0

    return this.mutate((settings) => {
      const current: Partial<Record<NotebookLanguage, RuntimeEnablement>> = {
        ...settings.notebookRuntimeEnablement
      }

      if (isEmpty) delete current[language]
      else current[language] = sanitized

      const notebookRuntimeEnablement = Object.keys(current).length > 0 ? current : undefined

      return { ...settings, notebookRuntimeEnablement }
    })
  }

  // Replaces one language's manual-interpreter catalog (the paths the user added via "Add interpreter…").
  // Sanitized like on read (trim + dedupe + drop empties); an empty list deletes the language's entry,
  // and the whole map is dropped once empty, so an absent map keeps meaning "no manual interpreters".
  async setManualInterpreters(
    language: NotebookLanguage,
    paths: string[]
  ): Promise<StoredSettings> {
    const cleaned = [...new Set(paths.map((p) => p.trim()).filter((p) => p.length > 0))]

    return this.mutate((settings) => {
      const current: Partial<Record<NotebookLanguage, string[]>> = {
        ...settings.notebookManualInterpreters
      }

      if (cleaned.length === 0) delete current[language]
      else current[language] = cleaned

      const notebookManualInterpreters = Object.keys(current).length > 0 ? current : undefined

      return { ...settings, notebookManualInterpreters }
    })
  }

  // Adds or removes a skill id from the disabled set (default-on model), returning the new document.
  // `trusted` records an explicit allow for a learnt skill that nothing has verified: such skills are
  // withheld from sessions by the verification gate, so "enabled" alone would be a lie.
  async setSkillEnabled(id: string, enabled: boolean, trusted = false): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const current = new Set(settings.disabledSkillIds ?? [])
      const allowed = new Set(settings.trustedSkillIds ?? [])

      if (enabled) {
        current.delete(id)
        if (trusted) allowed.add(id)
        else allowed.delete(id)
      } else {
        current.add(id)
        allowed.delete(id)
      }

      const disabledSkillIds = [...current]
      const trustedSkillIds = [...allowed]

      return {
        ...settings,
        disabledSkillIds: disabledSkillIds.length > 0 ? disabledSkillIds : undefined,
        trustedSkillIds: trustedSkillIds.length > 0 ? trustedSkillIds : undefined
      }
    })
  }

  // Adds or removes a bundled connector id from the disabled set (default-on model).
  async setConnectorDisabled(id: string, disabled: boolean): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      const set = new Set(connectors.disabledConnectorIds ?? [])
      if (disabled) set.add(id)
      else set.delete(id)
      connectors.disabledConnectorIds = set.size > 0 ? [...set] : undefined
    })
  }

  // Adds or removes a connector id from the "skip approvals" auto-allow set.
  async setConnectorAutoAllow(id: string, autoAllow: boolean): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      const set = new Set(connectors.autoAllowIds ?? [])
      if (autoAllow) set.add(id)
      else set.delete(id)
      connectors.autoAllowIds = [...set]
    })
  }

  // Adds or removes a "<connector>/<method>" id from the per-tool blocklist.
  async setToolBlocked(toolId: string, blocked: boolean): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      const set = new Set(connectors.blockedToolIds ?? [])
      if (blocked) set.add(toolId)
      else set.delete(toolId)
      connectors.blockedToolIds = set.size > 0 ? [...set] : undefined
    })
  }

  // Sets a tool's full policy (ask / blocked) in one write. A tool is never in both sets; a tool in
  // neither is at the default (allow, no prompt).
  async setToolPolicy(toolId: string, ask: boolean, blocked: boolean): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      const askSet = new Set(connectors.askToolIds ?? [])
      const block = new Set(connectors.blockedToolIds ?? [])
      if (ask) askSet.add(toolId)
      else askSet.delete(toolId)
      if (blocked) block.add(toolId)
      else block.delete(toolId)
      connectors.askToolIds = askSet.size > 0 ? [...askSet] : undefined
      connectors.blockedToolIds = block.size > 0 ? [...block] : undefined
    })
  }

  // Sets or clears the shared research-service contact email and the NCBI API key reference.
  async setNcbiCredentials(
    contactEmail: string | undefined,
    apiKeyRef: string | undefined
  ): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      connectors.contactEmail = contactEmail || undefined
      connectors.ncbiApiKeyRef = apiKeyRef || undefined
    })
  }

  // Appends a fully-formed custom MCP server record.
  async addCustomServer(server: StoredCustomMcpServer): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      connectors.customMcpServers = [...(connectors.customMcpServers ?? []), server]
    })
  }

  // Removes a custom MCP server by id and every policy alias owned by its local id/public identity.
  async removeCustomServer(id: string): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      const removed = (connectors.customMcpServers ?? []).find((s) => s.id === id)
      connectors.customMcpServers = (connectors.customMcpServers ?? []).filter((s) => s.id !== id)
      if (!removed) return

      const aliases = new Set([removed.id, customConnectorSlug(removed), removed.name])
      connectors.autoAllowIds = connectors.autoAllowIds.filter((entry) => !aliases.has(entry))
      const withoutToolAliases = (entries: string[] | undefined): string[] | undefined => {
        const kept = (entries ?? []).filter(
          (entry) => !Array.from(aliases).some((alias) => entry.startsWith(`${alias}/`))
        )
        return kept.length > 0 ? kept : undefined
      }
      connectors.blockedToolIds = withoutToolAliases(connectors.blockedToolIds)
      connectors.askToolIds = withoutToolAliases(connectors.askToolIds)
    })
  }

  // Enables or disables one custom MCP server by id.
  async setCustomServerEnabled(id: string, enabled: boolean): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      connectors.customMcpServers = (connectors.customMcpServers ?? []).map((s) =>
        s.id === id ? { ...s, enabled } : s
      )
    })
  }

  // Replaces one custom MCP server record (identity fields must be preserved by the caller).
  async updateCustomServer(id: string, server: StoredCustomMcpServer): Promise<StoredSettings> {
    return this.mutateConnectors((connectors) => {
      connectors.customMcpServers = (connectors.customMcpServers ?? []).map((s) =>
        s.id === id ? server : s
      )
    })
  }

  // Sets the bookmark folders for a provider_id in settings.computeBookmarks. Replaces the full
  // array for that provider; pass [] to clear. Used by the remote file browser Go-to/Pin feature.
  async setComputeBookmarks(providerId: string, folders: string[]): Promise<StoredSettings> {
    return this.mutate((settings) => ({
      ...settings,
      computeBookmarks: {
        ...(settings.computeBookmarks ?? {}),
        [providerId]: folders
      }
    }))
  }

  // Read-modify-write over the connectors block, seeding an empty block on first mutation.
  private mutateConnectors(fn: (connectors: StoredConnectors) => void): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const connectors: StoredConnectors = {
        enabledIds: [],
        autoAllowIds: [],
        ...settings.connectors
      }
      fn(connectors)
      return { ...settings, connectors }
    })
  }

  // Adds a project-scope compute grant if one with the same key does not already exist.
  // Deduplicates so repeated calls are idempotent. Grant key = (projectId, operation, providerId).
  async addComputeGrant(grant: StoredComputeGrant): Promise<StoredSettings> {
    return this.mutate((settings) => {
      const existing = settings.computeGrants ?? []
      const alreadyPresent = existing.some(
        (g) =>
          g.projectId === grant.projectId &&
          g.operation === grant.operation &&
          g.providerId === grant.providerId
      )
      if (alreadyPresent) return settings
      return { ...settings, computeGrants: [...existing, grant] }
    })
  }

  // Returns true when a project-scope grant matching (projectId, operation, providerId) exists.
  async hasComputeGrant(grant: StoredComputeGrant): Promise<boolean> {
    const settings = await this.getSettings()
    return (settings.computeGrants ?? []).some(
      (g) =>
        g.projectId === grant.projectId &&
        g.operation === grant.operation &&
        g.providerId === grant.providerId
    )
  }

  async listComputeGrants(): Promise<StoredComputeGrant[]> {
    return [...((await this.getSettings()).computeGrants ?? [])]
  }

  async clearComputeGrants(): Promise<void> {
    await this.mutate((settings) => {
      const next = { ...settings }
      delete next.computeGrants
      return next
    })
  }

  // Serializes a read-modify-write cycle so concurrent callers cannot clobber each other.
  private mutate(update: (settings: StoredSettings) => StoredSettings): Promise<StoredSettings> {
    const run = this.saveQueue.then(async () => {
      const current = await this.getSettings()
      const next = update(current)

      await this.writeSettings(next)

      return next
    })

    // Keep the queue chained even when a write rejects so later mutations still run.
    this.saveQueue = run.then(
      () => undefined,
      () => undefined
    )

    return run
  }

  // Writes through a unique temp file, then atomically replaces settings.json. The temp file is removed
  // whatever happens: a rename that never succeeded used to leave one behind per failed mutation.
  private async writeSettings(settings: StoredSettings): Promise<void> {
    await mkdir(this.storageDir, { recursive: true })

    this.writeSequence += 1
    const temporaryPath = `${this.settingsPath}.${Date.now()}-${this.writeSequence}.tmp`

    await writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
    try {
      await this.publishSettingsFile(temporaryPath)
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
    }
  }

  // Renames the temp file over settings.json, retrying the transient lock failures described above. A
  // non-transient error, or a transient one outliving the retry window, is rethrown unchanged so the
  // caller still learns the write did not land.
  private async publishSettingsFile(temporaryPath: string): Promise<void> {
    const renameFile = this.writeOptions.renameFile ?? rename
    const retryDelaysMs = this.writeOptions.retryDelaysMs ?? SETTINGS_RENAME_RETRY_DELAYS_MS

    for (let attempt = 0; ; attempt += 1) {
      try {
        await renameFile(temporaryPath, this.settingsPath)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        const retryDelayMs = retryDelaysMs[attempt]
        if (!TRANSIENT_RENAME_ERROR_CODES.has(code ?? '') || retryDelayMs === undefined) throw error
        log.warn('settings rename hit a transient lock; retrying', {
          attempt: attempt + 1,
          code,
          delayMs: retryDelayMs
        })
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs))
      }
    }
  }
}

export { SettingsRepository, sanitizeSettings }
