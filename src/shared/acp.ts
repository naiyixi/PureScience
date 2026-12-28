import type {
  ToolCallContent,
  ToolCallLocation,
  ToolKind,
  Usage,
  PromptResponse
} from '@agentclientprotocol/sdk'
import type { ArtifactFile, FileReference } from './artifacts'
import type { UploadedAttachment } from './uploads'
import type { ConversationAnnotation } from './annotations'
import type { StructureSelection } from './structure-selection'
import type { StructureSelectionLabel } from './structure-selection-label'
import type { StructureMeasurement } from './structure-measurement'
import type { PermissionProfileId, SessionPermissionProfileState } from './permission-profiles'
import type { AgentFrameworkId, AgentRuntimeId } from './settings'
import type { NotebookRunRiskReceipt } from './notebook'

const ACP_MESSAGE_IMAGE_MIME_TYPES = [
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp'
] as const

export type AcpMessageImageMimeType = (typeof ACP_MESSAGE_IMAGE_MIME_TYPES)[number]

export type AcpMessageImage = {
  mimeType: AcpMessageImageMimeType
  data: string
  byteLength: number
}

// Message images are embedded in runtime IPC and session JSON, so keep each block small enough to
// render without turning an agent event into an unbounded binary transport. SVG is deliberately not
// accepted because active image content does not belong in the transcript renderer.
export const MAX_ACP_MESSAGE_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_ACP_MESSAGE_IMAGES_PER_MESSAGE = 4
export const MAX_ACP_MESSAGE_IMAGE_BYTES_PER_MESSAGE = 8 * 1024 * 1024
export const MAX_ACP_SESSION_IMAGE_BYTES = 24 * 1024 * 1024
// Existing runtime projection keeps only text-bearing message events. This sentinel carries a valid
// image through that projection and is removed before transcript storage or rendering.
export const ACP_MESSAGE_IMAGE_EVENT_TEXT = '[purescience:acp-message-image]'

const ACP_MESSAGE_IMAGE_MIME_TYPE_SET = new Set<string>(ACP_MESSAGE_IMAGE_MIME_TYPES)
const BASE64_BODY_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

// Computes decoded bytes without allocating a second binary copy. Both padded and unpadded base64
// are accepted, while whitespace and malformed padding are rejected.
const getBase64ByteLength = (data: string): number | undefined => {
  if (!data || !BASE64_BODY_PATTERN.test(data)) return undefined

  const firstPaddingIndex = data.indexOf('=')
  const paddingLength = firstPaddingIndex === -1 ? 0 : data.length - firstPaddingIndex

  if (paddingLength > 0 && data.length % 4 !== 0) return undefined
  if (paddingLength === 0 && data.length % 4 === 1) return undefined

  return Math.floor((data.length * 3) / 4) - paddingLength
}

// Validates an untrusted ACP image at both runtime and persistence boundaries.
export const sanitizeAcpMessageImage = (value: unknown): AcpMessageImage | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined

  const image = value as Record<string, unknown>
  const mimeType = typeof image.mimeType === 'string' ? image.mimeType.toLowerCase() : undefined
  const data = typeof image.data === 'string' ? image.data : undefined

  if (!mimeType || !ACP_MESSAGE_IMAGE_MIME_TYPE_SET.has(mimeType) || !data) return undefined

  const byteLength = getBase64ByteLength(data)

  if (byteLength === undefined || byteLength > MAX_ACP_MESSAGE_IMAGE_BYTES) return undefined

  return {
    mimeType: mimeType as AcpMessageImageMimeType,
    data,
    byteLength
  }
}

export type AcpConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'closed'

export type AcpRuntimeEventKind =
  | 'system'
  | 'message'
  | 'thought'
  | 'tool'
  | 'plan'
  | 'permission'
  | 'artifact'
  | 'compaction'
  | 'error'
  | 'stop'
  | 'raw'

export type AcpRuntimeEventLevel = 'info' | 'warning' | 'error'

export type AcpHandoffFailure = {
  targetName: string | null
  generation: number
  failedPhase: 'stop-or-reconfigure' | 'continuation-startup'
  retryable: true
}

// Title of the error event marking a genuinely failed prompt turn. Shared between the runtime
// producer and consumers (e.g. desktop notifications) that must distinguish turn failures from
// ancillary session-scoped errors (artifact cleanup, cancel timeout) — a copy edit here updates
// both sides at once.
export const ACP_PROMPT_FAILED_EVENT_TITLE = 'Prompt failed'

// Marks a prompt failure the app can auto-recover from without user action. 'context-overflow' means
// the conversation outgrew the provider's request-size limit; the renderer tries framework-native
// compaction first, then falls back to a fresh context plus text replay. Absent on ordinary events.
// A failure the user has something to do about. 'context-overflow' already drives the neutral compacting
// note; 'provider-unreachable' says the turn died on the provider (bad key, no network to it, unknown
// model), where the recovery is a settings change or another provider rather than a retry.
export type AcpRecoverableFailure = 'context-overflow' | 'provider-unreachable'

export type AcpContextUsageCategoryKey =
  'system' | 'tools' | 'messages' | 'mcp' | 'skills' | 'other'

export type AcpContextUsageCategory = {
  key: AcpContextUsageCategoryKey
  tokens: number
  // `estimated` distinguishes locally tokenized content from the residual needed to reconcile the
  // category sum with the authoritative Agent total.
  estimated: boolean
}

// App-owned static context sections sized individually. Categories aggregate them (every MCP schema
// section lands in `mcp`), which is enough to reconcile against the Agent total but hides per-server
// definition cost - the number needed to decide what to trim. Diagnostic detail only: it never
// participates in reconciliation, so a malformed entry drops the field rather than the breakdown.
export type AcpContextUsageSection = {
  // Namespaced source of the cost, e.g. `mcp-schema:purescience_notebook` or `system:persistent`.
  sectionId: string
  category: AcpContextUsageCategoryKey
  tokens: number
}

export type AcpContextUsageBreakdown = {
  source: 'estimated' | 'native'
  // Stable tokenizer/profile id for diagnostics. Native framework reports have no local tokenizer.
  tokenizer?: 'anthropic' | 'o200k_base' | 'cl100k_base'
  model?: string
  // Sum of locally attributable categories before the Agent total is applied.
  estimatedTokens: number
  // Zero while preflight has no Agent comparison. Once reconciled, signed Agent total minus local
  // estimate: positive values become `other`; negative drift stays visible rather than being scaled.
  difference: number
  status: 'preflight' | 'reconciled'
  categories: AcpContextUsageCategory[]
  // Present only for locally attributable static sections. Omitted when the Agent's own report is
  // the source, since nothing locally sized exists to attribute.
  sections?: AcpContextUsageSection[]
}

// Current agent-context usage projected onto its logical app session. `used` remains the latest Agent
// model-input total once one exists; before the first Agent report it is the local preflight estimate.
// During later preflight updates, `agentUsed` preserves that latest authoritative reading while the
// independent breakdown keeps changing. Output/completion and cache-write tokens are excluded. `size`
// is omitted until the selected model window is known, then remains bound to that same agent-context
// generation. Both expire when that context disconnects or is replaced. Monetary cost is deliberately
// excluded.
export type AcpContextUsage = {
  used: number
  agentUsed?: number
  size?: number
  breakdown?: AcpContextUsageBreakdown
}

const asTokenCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

// A provider/model name as the runtime recorded it. Bounded so a malformed archive cannot carry a
// novel's worth of text into a ledger row the panel renders.
const asUsageLabel = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120
    ? value.trim()
    : undefined

const ACP_CONTEXT_USAGE_CATEGORY_KEYS = new Set<AcpContextUsageCategoryKey>([
  'system',
  'tools',
  'messages',
  'mcp',
  'skills',
  'other'
])
const ACP_CONTEXT_USAGE_TOKENIZERS = new Set<NonNullable<AcpContextUsageBreakdown['tokenizer']>>([
  'anthropic',
  'o200k_base',
  'cl100k_base'
])
// Section detail is diagnostic and grows with every MCP server the app exposes, so both the count and
// the id length stay bounded: it is persisted inside Session JSON alongside the reconciled breakdown.
const ACP_CONTEXT_USAGE_MAX_SECTIONS = 64
const ACP_CONTEXT_USAGE_MAX_SECTION_ID_CHARS = 200

// Re-validates the last known context snapshot before restoring it from Session JSON.
export const sanitizeAcpContextUsage = (value: unknown): AcpContextUsage | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined

  const usage = value as Record<string, unknown>
  const used = asTokenCount(usage.used)
  if (used === undefined) return undefined

  const sanitized: AcpContextUsage = { used }
  const agentUsed = asTokenCount(usage.agentUsed)
  const size = asTokenCount(usage.size)
  if (agentUsed !== undefined) sanitized.agentUsed = agentUsed
  if (size !== undefined && size > 0) sanitized.size = size

  if (typeof usage.breakdown !== 'object' || usage.breakdown === null) return sanitized
  const breakdown = usage.breakdown as Record<string, unknown>
  const estimatedTokens = asTokenCount(breakdown.estimatedTokens)
  const difference = breakdown.difference
  const source = breakdown.source
  const status = breakdown.status
  if (
    (source !== 'estimated' && source !== 'native') ||
    estimatedTokens === undefined ||
    typeof difference !== 'number' ||
    !Number.isSafeInteger(difference) ||
    (status !== 'preflight' && status !== 'reconciled') ||
    !Array.isArray(breakdown.categories)
  ) {
    return sanitized
  }

  const categories: AcpContextUsageCategory[] = []
  const categoryKeys = new Set<AcpContextUsageCategoryKey>()
  for (const value of breakdown.categories) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return sanitized
    const category = value as Record<string, unknown>
    const key = category.key as AcpContextUsageCategoryKey
    const tokens = asTokenCount(category.tokens)
    if (
      !ACP_CONTEXT_USAGE_CATEGORY_KEYS.has(key) ||
      categoryKeys.has(key) ||
      tokens === undefined ||
      typeof category.estimated !== 'boolean'
    ) {
      return sanitized
    }
    categoryKeys.add(key)
    categories.push({ key, tokens, estimated: category.estimated })
  }

  const tokenizer = breakdown.tokenizer as AcpContextUsageBreakdown['tokenizer']
  const model = typeof breakdown.model === 'string' && breakdown.model ? breakdown.model : undefined
  // Diagnostic detail, so a malformed entry is dropped with the field instead of discarding the
  // reconciled breakdown the categories already carry.
  const sections: AcpContextUsageSection[] = []
  if (Array.isArray(breakdown.sections)) {
    for (const value of breakdown.sections) {
      if (sections.length >= ACP_CONTEXT_USAGE_MAX_SECTIONS) break
      if (typeof value !== 'object' || value === null || Array.isArray(value)) break
      const section = value as Record<string, unknown>
      const sectionId = section.sectionId
      const tokens = asTokenCount(section.tokens)
      const category = section.category as AcpContextUsageCategoryKey
      if (
        typeof sectionId !== 'string' ||
        !sectionId ||
        sectionId.length > ACP_CONTEXT_USAGE_MAX_SECTION_ID_CHARS ||
        !ACP_CONTEXT_USAGE_CATEGORY_KEYS.has(category) ||
        tokens === undefined
      ) {
        sections.length = 0
        break
      }
      sections.push({ sectionId, category, tokens })
    }
  }
  sanitized.breakdown = {
    source,
    ...(tokenizer && ACP_CONTEXT_USAGE_TOKENIZERS.has(tokenizer) ? { tokenizer } : {}),
    ...(model ? { model } : {}),
    estimatedTokens,
    difference,
    status,
    categories,
    ...(sections.length > 0 ? { sections } : {})
  }
  return sanitized
}

// Provider-reported totals for one completed prompt turn. `cacheTokens` stays as the comparable
// provider-neutral total. Read/write details are present as a pair only when the adapter reports both
// categories separately.
export type AcpTurnTokenUsage = {
  inputTokens: number
  cacheTokens: number
  cachedReadTokens?: number
  cachedWriteTokens?: number
  outputTokens: number
  // Number of model inference turns performed during this completed agent run. Optional because
  // ACP adapters do not all expose a reliable request count.
  turnCount?: number
  // Who produced these tokens, when the runtime knows. The built-in runtime always does; the CLI
  // adapters report totals without naming the backend that served them. Absent is "not recorded" —
  // never the model the settings happen to show now, because a session that switched models would
  // then credit the old spend to the new model.
  provider?: string
  model?: string
}

// Tokens the provider reported for the model step that proposed one tool call.
//
// The provider reports per request, not per call: a step that proposed three calls was one request.
// `stepCalls` records how many calls that step proposed so a reader can state a call's share as a
// division of a reported number instead of inventing a per-call measurement. Absent when the vendor
// reported no usage for the step (or only half of it) — "unknown", never zero.
export type AcpToolStepTokens = {
  inputTokens: number
  outputTokens: number
  cacheTokens?: number
  stepCalls: number
}

// Re-validates a persisted per-step attribution before restoring it from Session JSON.
export const sanitizeAcpToolStepTokens = (value: unknown): AcpToolStepTokens | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined

  const tokens = value as Record<string, unknown>
  const inputTokens = asTokenCount(tokens.inputTokens)
  const outputTokens = asTokenCount(tokens.outputTokens)
  const stepCalls = asTokenCount(tokens.stepCalls)
  if (inputTokens === undefined || outputTokens === undefined) return undefined
  if (stepCalls === undefined || stepCalls < 1) return undefined

  const cacheTokens = asTokenCount(tokens.cacheTokens)
  return {
    inputTokens,
    outputTokens,
    ...(cacheTokens === undefined ? {} : { cacheTokens }),
    stepCalls
  }
}

// Private PromptResponse metadata used by the managed Codex adapter to keep whole-turn totals
// separate from ACP's latest-request usage snapshot.
export const ACP_TURN_TOKEN_USAGE_META_KEY = 'purescience/turn-usage'
export const ACP_MODEL_TURN_COUNT_META_KEY = 'purescience/model-turn-count'

// Tool activity name of a completed native context compaction . Used by the
// context-window trend to mark the terminal outcome that owns a visible context drop.
export const ACP_CONTEXT_COMPACTION_ACTIVITY_TOOL_NAME = 'ContextCompaction'

// Context-window composition insights : a frozen context snapshot published
// with the terminal runtime event of each visible prompt execution. The renderer binds it to the
// owning user Message (`contextWindowSamples`) and renders the trend dialog.
export type AcpPromptStopReason = PromptResponse['stopReason']

export type AcpPromptTermination =
  { kind: 'stop'; stopReason: AcpPromptStopReason } | { kind: 'error' }

export type AcpContextWindowSampleSource =
  'provider-response' | 'provider-update' | 'local-estimate'

// Frozen context facts for one visible prompt execution. Main publishes this with the terminal
// runtime event before context cleanup can restore a checkpoint; Renderer later supplies durable
// event/runtime identity when binding it to the owning user Message.
export type AcpTerminalContextWindow = {
  termination: AcpPromptTermination
  contextWindow: AcpContextUsage
  source: AcpContextWindowSampleSource
}

// Branch-bound terminal sample persisted on the user Message. This is a terminal context snapshot,
// never a sum across model steps; whole-turn totals remain in `AcpTurnTokenUsage`.
export type AcpContextWindowSample = AcpTerminalContextWindow & {
  id: string
  timestamp: number
  runtimeSegmentId?: string
}

const ACP_PROMPT_STOP_REASONS = new Set<AcpPromptStopReason>([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled'
])
const ACP_CONTEXT_WINDOW_SAMPLE_SOURCES = new Set<AcpContextWindowSampleSource>([
  'provider-response',
  'provider-update',
  'local-estimate'
])

const sanitizeAcpPromptTermination = (value: unknown): AcpPromptTermination | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const termination = value as Record<string, unknown>
  if (termination.kind === 'error') return { kind: 'error' }
  if (termination.kind !== 'stop') return undefined
  const stopReason = termination.stopReason as AcpPromptStopReason
  if (!ACP_PROMPT_STOP_REASONS.has(stopReason)) return undefined
  return { kind: 'stop', stopReason }
}

const asSampleSource = (value: unknown): AcpContextWindowSampleSource | undefined =>
  typeof value === 'string' &&
  ACP_CONTEXT_WINDOW_SAMPLE_SOURCES.has(value as AcpContextWindowSampleSource)
    ? (value as AcpContextWindowSampleSource)
    : undefined

const asSampleId = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : undefined

const asSampleTimestamp = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

// Re-validates a terminal context-window snapshot before restoring it from Session JSON.
export const sanitizeAcpTerminalContextWindow = (
  value: unknown
): AcpTerminalContextWindow | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const window = value as Record<string, unknown>
  const termination = sanitizeAcpPromptTermination(window.termination)
  const contextWindow = sanitizeAcpContextUsage(window.contextWindow)
  const source = asSampleSource(window.source)
  if (!termination || !contextWindow || !source) return undefined
  return { termination, contextWindow, source }
}

// Re-validates one persisted sample (termination + usage + durable identity) before restore.
export const sanitizeAcpContextWindowSample = (
  value: unknown
): AcpContextWindowSample | undefined => {
  const terminal = sanitizeAcpTerminalContextWindow(value)
  if (!terminal) return undefined
  const sample = value as Record<string, unknown>
  const id = asSampleId(sample.id)
  const timestamp = asSampleTimestamp(sample.timestamp)
  if (!id || timestamp === undefined) return undefined
  const runtimeSegmentId =
    typeof sample.runtimeSegmentId === 'string' ? sample.runtimeSegmentId : undefined
  return { ...terminal, id, timestamp, ...(runtimeSegmentId ? { runtimeSegmentId } : {}) }
}

// Normalizes ACP's experimental PromptResponse usage into the stable, provider-neutral projection the
// renderer persists. Missing cache categories mean zero; malformed totals suppress the entire footer.
export const toAcpTurnTokenUsage = (value: unknown): AcpTurnTokenUsage | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined

  const usage = value as Partial<Usage>

  const inputTokens = asTokenCount(usage.inputTokens)
  const outputTokens = asTokenCount(usage.outputTokens)
  const cachedReadTokens = asTokenCount(usage.cachedReadTokens ?? 0)
  const cachedWriteTokens = asTokenCount(usage.cachedWriteTokens ?? 0)

  if (
    inputTokens === undefined ||
    outputTokens === undefined ||
    cachedReadTokens === undefined ||
    cachedWriteTokens === undefined
  ) {
    return undefined
  }

  const cacheTokens = cachedReadTokens + cachedWriteTokens
  if (!Number.isSafeInteger(cacheTokens)) return undefined

  const hasCacheBreakdown = usage.cachedReadTokens != null && usage.cachedWriteTokens != null
  return {
    inputTokens,
    cacheTokens,
    ...(hasCacheBreakdown ? { cachedReadTokens, cachedWriteTokens } : {}),
    outputTokens
  }
}

// Re-validates the durable projection when loading session JSON, dropping unknown or unsafe values.
export const sanitizeAcpTurnTokenUsage = (value: unknown): AcpTurnTokenUsage | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined

  const usage = value as Record<string, unknown>
  const inputTokens = asTokenCount(usage.inputTokens)
  const cacheTokens = asTokenCount(usage.cacheTokens)
  const outputTokens = asTokenCount(usage.outputTokens)
  const turnCount = asTokenCount(usage.turnCount)

  if (inputTokens === undefined || cacheTokens === undefined || outputTokens === undefined) {
    return undefined
  }

  const cachedReadTokens = asTokenCount(usage.cachedReadTokens)
  const cachedWriteTokens = asTokenCount(usage.cachedWriteTokens)
  const hasCacheBreakdown =
    cachedReadTokens !== undefined &&
    cachedWriteTokens !== undefined &&
    Number.isSafeInteger(cachedReadTokens + cachedWriteTokens) &&
    cachedReadTokens + cachedWriteTokens === cacheTokens
  const provider = asUsageLabel(usage.provider)
  const model = asUsageLabel(usage.model)

  return {
    inputTokens,
    cacheTokens,
    ...(hasCacheBreakdown ? { cachedReadTokens, cachedWriteTokens } : {}),
    outputTokens,
    ...(turnCount !== undefined && turnCount > 0 ? { turnCount } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {})
  }
}

export type AcpRuntimeEvent = {
  id: string
  timestamp: number
  kind: AcpRuntimeEventKind
  level: AcpRuntimeEventLevel
  // Present only on a usage_update-derived event; the runtime records it per session and does not push
  // the event into the visible conversation.
  contextUsage?: AcpContextUsage
  // Present on a completed prompt's stop event when the Agent reports whole-turn token totals.
  turnUsage?: AcpTurnTokenUsage
  // PB-5/PB-7: deterministic pre-delivery self-check findings for a built-in turn (unverified citations /
  // claimed files that do not exist). Present on the stop event only when the check found something.
  deliveryFindings?: import('./delivery-self-check').DeliverySelfCheckFinding[]
  // Frozen context-window snapshot published with the terminal event of each visible prompt
  // execution . The renderer binds it to the owning user Message.
  terminalContextWindow?: AcpTerminalContextWindow
  // Identifies who owns a native compaction lifecycle so overflow recovery can keep its retry gate
  // active until the replacement prompt takes over, even if control-turn events arrive first.
  compactionReason?: 'automatic' | 'manual' | 'overflow-recovery'
  // Set on an error event the app can auto-recover from, so the renderer compacts-and-retries instead
  // of surfacing a dead-end error.
  recoverable?: AcpRecoverableFailure
  // App-owned, fail-closed Specialist handoff failures are visible to the renderer but use a
  // separate recovery path from automatic context-overflow compaction. Completion contents and
  // prompt text deliberately remain in the main-process recovery store, not this event.
  handoffFailure?: AcpHandoffFailure
  planProjection?: import('./session-plan/contract').ActivePlanProjection
  // Set on an error event whose failure originates source of the app — the agent relayed a
  // model/provider error (bad key, rate limit, quota, provider 5xx/overloaded, wrong model id). The
  // renderer uses this to withhold the "Report error" affordance: a provider-side problem is the user's
  // or provider's to resolve, not an app bug worth a GitHub issue. Absent (falsy) means the failure came
  // from the ACP layer itself (our runtime) and stays reportable unless it is one of our own crafted,
  // actionable reminder messages.
  providerError?: boolean
  sessionId?: string
  messageId?: string
  role?: 'assistant' | 'user'
  text?: string
  image?: AcpMessageImage
  title?: string
  status?: string
  toolCallId?: string
  providerToolName?: string
  // Present on a tool event whose proposing model step reported its token usage. The numbers are the
  // step's totals and `stepCalls` the calls it proposed; the per-tool columns divide by it.
  toolStepTokens?: AcpToolStepTokens
  toolKind?: ToolKind
  toolContent?: ToolCallContent[]
  toolLocations?: ToolCallLocation[]
  // Raw tool arguments/results let the activity UI show what a tool executed and returned.
  rawInput?: unknown
  rawOutput?: unknown
  // Terminal metadata carries Bash stdout/stderr and exit code when terminal output is streamed.
  terminalOutput?: string
  terminalExitCode?: number | null
  // Prompt identity scopes chat, tool/activity, stop/error, and Artifact events to the originating
  // user turn. App-owned continuations retain it after the renderer's ordinary active run has settled.
  runId?: string
  promptMessageId?: string
  // Who actually served this turn. A new session is created from the settings selector, which cannot name
  // the built-in runtime — so without this the store labels a built-in session `claude-code` and the usage
  // footer and token panel credit the wrong agent. Main is the only side that knows, so it says it here.
  frameworkId?: string
  backendId?: string
  artifactSessionId?: string
  artifactClaimId?: string
  artifacts?: ArtifactFile[]
  raw?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Reads an image from either the normalized field or the bounded raw fallback retained by the
// existing runtime event projection. Both paths pass through the same validator.
export const getAcpRuntimeEventImage = (event: AcpRuntimeEvent): AcpMessageImage | undefined => {
  const directImage = sanitizeAcpMessageImage(event.image)

  if (directImage) return directImage
  if (!isRecord(event.raw) || !isRecord(event.raw.update)) return undefined

  return sanitizeAcpMessageImage(event.raw.update.content)
}

// Hides the internal image sentinel while preserving every ordinary text event verbatim.
export const getAcpRuntimeEventText = (event: AcpRuntimeEvent): string | undefined =>
  getAcpRuntimeEventImage(event) && event.text === ACP_MESSAGE_IMAGE_EVENT_TEXT
    ? undefined
    : event.text

const CLAUDE_CODE_USAGE_POLICY_REFUSAL_PREFIX =
  'API Error: Claude Code is unable to respond to this request, which appears to violate our Usage Policy (https://www.anthropic.com/legal/aup).'
const PROVIDER_NEUTRAL_REFUSAL_PREFIX =
  'The selected model declined to complete this response under its safety policy.'

export const normalizeClaudeCodeRefusalText = (text: string): string =>
  text.startsWith(CLAUDE_CODE_USAGE_POLICY_REFUSAL_PREFIX)
    ? `${PROVIDER_NEUTRAL_REFUSAL_PREFIX}${text.slice(CLAUDE_CODE_USAGE_POLICY_REFUSAL_PREFIX.length)}`
    : text

export type AcpPermissionScope = 'once' | 'session' | 'project' | 'global'
export type AcpPermissionGrantScope = Exclude<AcpPermissionScope, 'once'>

export type AcpPermissionOption = {
  optionId: string
  name: string
  kind: string
  scope?: AcpPermissionScope
}

export type AcpPermissionRequest = {
  requestId: string
  sessionId: string
  toolCallId: string
  title: string
  status?: string
  providerToolName?: string
  // Set by the permission broker after framework-aware classification so the renderer never has to
  // infer MCP origin from provider-specific titles or tool kinds.
  isMcp?: boolean
  // Broker-resolved MCP server/tool identity (`server/tool`), projected only for display. This
  // keeps presentation stable across provider-specific titles without exposing the protocol name.
  mcpIdentity?: string
  toolKind?: ToolKind
  toolLocations?: ToolCallLocation[]
  // Structured argv prefix whose remembered scopes authorize a command group. This is transient
  // approval context only; permission grants persist an opaque digest instead of these tokens.
  commandPrefix?: string[]
  rawInput?: unknown
  // v2.1.0: what the per-run notebook risk review found, when this request is the approval gate for a
  // notebook cell run. Absent means the review did not run for this call — "not assessed", never
  // "nothing found" (same note as NotebookRunRecord.riskReview, which stores the same receipt).
  riskReview?: NotebookRunRiskReceipt
  options: AcpPermissionOption[]
}

// An PureScience-owned tool grant. `categoryKey` is the broker's opaque matcher key;
// `label`/`kind` are the display projection and `scope` reserves future project/global ownership.
export type AcpPermissionGrant = {
  categoryKey: string
  label: string
  kind: 'shell' | 'mcp' | 'tool'
  scope: AcpPermissionGrantScope
}

export type AcpStateSnapshot = {
  status: AcpConnectionStatus
  // A coordinator may keep multiple framework generations alive. Callers handling one session should
  // prefer its owning runtime status over the active generation's top-level compatibility status.
  sessionConnectionStatuses?: Partial<Record<string, AcpConnectionStatus>>
  cwd: string
  sessionId?: string
  sessionIds: string[]
  error?: string
  events: AcpRuntimeEvent[]
  pendingPermissions: AcpPermissionRequest[]
  permissionProfiles: Record<string, SessionPermissionProfileState>
  // PureScience-owned grants by app conversation, so the UI can show and revoke them.
  permissionGrants: Record<string, AcpPermissionGrant[]>
  // Latest context-window usage for each logical app session's current agent-context generation.
  // Missing means unknown or invalidated; framework switches and reconnects clear the old generation.
  contextUsageBySession: Record<string, AcpContextUsage>
  // Sessions whose attached framework exposes a native compaction control turn. Missing is accepted
  // from an older main process during a rolling dev reload.
  nativeContextCompactionSessionIds?: string[]
  promptInFlight: boolean
  // True while the runtime is taking a provider change through: its connection is being rebuilt, so the
  // next prompt runs against the new provider. Optional so an older main process stays readable.
  providerReconnectPending?: boolean
  // Prompt-only ownership for first-output UI. `promptInFlightSessionIds` remains the broader
  // interaction lock and also contains framework compaction control turns.
  agentPromptInFlightSessionIds?: string[]
  promptInFlightSessionIds: string[]
}

export type AcpConnectRequest = {
  cwd?: string
}

export type AcpCreateSessionRequest = {
  cwd?: string
  // Scopes generated artifacts / notebooks to a project's storage subtree. Defaults per runtime.
  projectName?: string
  permissionProfile?: PermissionProfileId
  // Immutable Specialist UUID to bind on first turn. Main process resolves the latest Profile at
  // session-creation time — the renderer MUST NOT send systemPrompt or capability data, only the
  // stable UUID. Absent or undefined means no specialist; use Main Agent.
  specialistId?: string
  // Optional per-session model override. When present, the session is configured to use this model
  // instead of the backend's currently selected model (used by sub-agent/task sessions so a
  // delegation can pin its own model independently of the main conversation).
  modelId?: string
}

export type AcpCreateSessionResponse = {
  sessionId: string
  cwd?: string
  // `builtin` means the app's own runtime ran the session: no CLI was spawned, so the id cannot be treated
  // as an ACP framework. Consumers narrow with toAgentFrameworkId before touching ACP state.
  frameworkId?: AgentRuntimeId
  backendId?: string
  // True when a resume could not reattach the agent's own session and a fresh one was adopted under the
  // same app id (framework switch, or a restart the agent could not resume). Agent-side context is gone,
  // so the caller may replay a transcript preamble into the next prompt to restore continuity.
  contextReset?: boolean
  /**
   * Canonical app-owned MCP server names this session was handed. Absent when the framework was given no
   * capability servers, or the observation was not available — consumers must keep those apart.
   */
  capabilities?: { servers: string[] }
}

export type AcpResumeSessionRequest = {
  sessionId: string
  cwd: string
  projectName?: string
  permissionProfile?: PermissionProfileId
  previousFrameworkId?: AgentFrameworkId
  previousBackendId?: string
  // Durable session binding, supplied on restore so session/resume reissues the Specialist whitelist.
  specialistId?: string
}

export type AcpContinueInterruptedTurnRequest = {
  sessionId: string
  projectId: string
  promptMessageId: string
  // Present only when session/resume adopted a fresh provider context. Main validates the Runtime
  // Segment against the persisted active Conversation Branch before using the replay policy.
  contextReset?: {
    runtimeSegmentId: string
    historyReplayTarget: import('./history-preamble').HistoryReplayTarget
    contextWindow?: number
    supportsImageInput?: boolean
  }
}

export type AcpCompactSessionRequest = {
  sessionId: string
  reason?: 'manual' | 'overflow-recovery'
}

export type AcpSetPermissionProfileRequest = {
  sessionId: string
  profile: PermissionProfileId
}

export type AcpPromptRequest = {
  sessionId: string
  text: string
  // Closed, application-owned behavior requested for this Conversation Turn only.
  turnIntent?: 'plan-first'
  // Explicit, immutable identity for a Plan-bound interaction. Main validates it before admitting
  // the prompt. An already-approved continuation grants execution authority; pending recovery
  // actions are handled below and never infer authority from ordinary message text.
  planContinuation?: {
    projectId: string
    artifactVersionId: string
    expectedRevision: number
    // A restored pending Plan starts a fresh interaction. Main either commits the explicit card
    // decision after activation or exposes pending context for feedback without granting authority.
    // Missing means an already-approved Plan continuation.
    pendingAction?: 'review' | 'approve' | 'reject'
  }
  // An application-owned continuation retains the originating user request but must not create a
  // second visible user-message event. It is never accepted from renderer IPC.
  continuation?: {
    kind: 'specialist-handoff'
    originatingTurnToken: string
    targetName: string | null
    completion: { kind: 'returned'; value: unknown } | { kind: 'threw'; errorMessage: string }
  }
  // Application-owned continuations may send provider context without projecting a second user
  // message. The original user turn remains the visible/provenance owner.
  suppressUserMessage?: boolean
  // Immutable conversation-graph binding for Artifact Provenance. Older callers may omit it; the
  // runtime supplies a root-frame/root-branch compatibility binding during the Session JSON v2
  // rollout.
  provenanceContext?: {
    promptMessageId: string
    rootFrameId?: string
    agentFrameId?: string
    messageBranchId?: string
    messageBranchAncestry?: string[]
    messageAncestry?: string[]
    runtimeSegmentId?: string
  }
  attachments?: UploadedAttachment[]
  // User-selected workspace context (transcript / preview text) attached to this turn as
  // explicitly-cited annotation cards; injected into the agent prompt and persisted with the
  // user message.
  annotations?: ConversationAnnotation[]
  // Skills the user explicitly picked in the composer; the runtime force-loads and nudges them.
  forcedSkillIds?: string[]
  // Existing files referenced via composer `@` mentions; appended as prompt content blocks.
  referencedArtifacts?: FileReference[]
  // Transcript of prior turns injected only into the content sent to the agent (never the user-facing
  // message), so a freshly-adopted session after a framework switch keeps conversational continuity.
  historyPreamble?: string
  historyAttachments?: UploadedAttachment[]
  historyImages?: AcpMessageImage[]
  // Transient prompt-boundary signal: the provider context was replaced, so live application state
  // must be handed off even when there are no replayable transcript turns. Never persisted.
  contextReset?: boolean
  // D2: the structure region the user had selected in the viewer when this turn was sent. It is
  // application context: it rides in the provider content (never appended to `text`, which is what the
  // user's own message is recorded from), and the main process normalizes it before trusting it —
  // a renderer cannot hand the agent a half-formed selection.
  structureSelection?: StructureSelection
  /**
   * D4：用户给这一段起的名字（可带标记色）。与 `structureSelection` 分开送：
   * 名字**不进**选择的指纹（指纹回答「这是哪一段」），但它要能进上下文块与证据链。
   */
  structureSelectionLabel?: StructureSelectionLabel
  // D3: a geometry the user measured in the viewer (distance between two atoms, or the angle across
  // three), travelling the same way as the selection — application context in the provider content,
  // never appended to `text`. Normalized in the main process before it is trusted.
  structureMeasurement?: StructureMeasurement
  // Prepared by the renderer for an internal skill-triggered reconnect. Used only if that reconnect
  // cannot resume the agent session and must adopt a fresh one.
  resumeFallback?: {
    historyPreamble?: string
    historyAttachments?: UploadedAttachment[]
    historyImages?: AcpMessageImage[]
  }
}

export type AcpCancelPromptRequest = {
  sessionId: string
}

export type AcpDeleteSessionRequest = {
  sessionId: string
}

export type AcpPermissionResponse = {
  requestId: string
  optionId?: string
  cancelled?: boolean
}

export type AcpRevokePermissionGrantRequest = {
  sessionId: string
  categoryKey: string
}
