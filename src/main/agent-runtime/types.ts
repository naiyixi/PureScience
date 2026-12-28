import type { CancellationToken } from './cancellation'
import type { AgentFailureShape } from './errors'

// The vocabulary the runtime speaks. Deliberately narrow: this is the part a provider adapter, a tool,
// and the UI all have to agree on, so anything that only one of them needs stays out of it.

export type AgentRole = 'system' | 'user' | 'assistant' | 'tool'

export type ToolCall = {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export type AgentMessage = {
  id: string
  role: AgentRole
  text: string
  // Assistant messages may carry calls; tool messages must carry the id they answer.
  toolCalls?: ToolCall[]
  toolCallId?: string
  // The tool a `tool` message answers. The compactor decides from this whether the output can be fetched
  // again by calling the tool (compaction.ts), so it has to be the tool's name — a call id (which is all a
  // tool message used to carry) tells it nothing and silently disabled eliding for every real transcript.
  toolName?: string
  createdAt: number
}

export type ToolResult = {
  callId: string
  name: string
  ok: boolean
  text: string
  meta?: Record<string, unknown>
  failure?: AgentFailureShape
}

export type ProviderStopReason = 'end' | 'tool-calls' | 'length' | 'unknown'

export type ProviderUsage = {
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
}

export type ProviderDelta =
  | { kind: 'text'; text: string }
  | { kind: 'tool-call'; call: ToolCall }
  // Reported usage, when the provider sends it. A provider that never reports is not reported as zero.
  | { kind: 'usage'; usage: ProviderUsage }
  // Emitted by a provider adapter after a retryable failure, once the backoff has elapsed and before the
  // re-issued attempt starts producing deltas. Lets the UI say "retrying" instead of looking hung.
  | { kind: 'retry'; attempt: number; delayMs: number; reason: string }
  | { kind: 'done'; stopReason: ProviderStopReason }

export type ProviderRequest = {
  messages: AgentMessage[]
  tools: ReadonlyArray<{
    name: string
    description: string
    // JSON Schema of the argument object. Required since 2026-12-27: a vendor that only receives a name
    // and a description leaves the model guessing parameter names (a 6M0J run sent `step_title` where the
    // plan tool requires `title`).
    parameters?: Record<string, unknown>
  }>
}

// A provider is a stream, not a promise: text has to reach the transcript while it is being produced,
// and a cancel has to be able to stop it mid-flight.
export interface ProviderAdapter {
  readonly name: string
  stream(request: ProviderRequest, token: CancellationToken): AsyncIterable<ProviderDelta>
}

export type CompactionResult = {
  messages: AgentMessage[]
  compacted: boolean
  // Why it compacted — surfaced so a user can see that context was shortened rather than silently lost.
  reason?: string
}

export interface ContextCompactor {
  compact(messages: AgentMessage[]): Promise<CompactionResult>
}

export type TurnEvent =
  | { kind: 'run-started'; runId: string; at: number }
  | { kind: 'turn-started'; turn: number; at: number }
  | { kind: 'text-delta'; turn: number; text: string }
  | {
      kind: 'tool-started'
      turn: number
      call: ToolCall
      // How many calls this model step proposed. One request can ask for several calls; a reader that
      // attributes the step's reported tokens to a call needs the count to say what share it took.
      stepCalls: number
    }
  | { kind: 'tool-finished'; turn: number; result: ToolResult }
  | { kind: 'compacted'; at: number; reason: string }
  | { kind: 'usage'; turn: number; usage: ProviderUsage }
  | {
      kind: 'provider-retry'
      turn: number
      attempt: number
      delayMs: number
      reason: string
      at: number
    }
  | { kind: 'turn-finished'; turn: number; stopReason: ProviderStopReason; at: number }
  | { kind: 'run-finished'; runId: string; turns: number; at: number }
  | { kind: 'cancelled'; at: number; stage: string }
  | { kind: 'failure'; at: number; failure: AgentFailureShape }
