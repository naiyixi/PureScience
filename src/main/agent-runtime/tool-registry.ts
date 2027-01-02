import type { CancellationToken } from './cancellation'
import { asRuntimeError, AgentRuntimeError, describeFailure, isAgentRuntimeError } from './errors'
import type { ToolCall, ToolResult } from './types'

// Tool dispatch, with the two things the external adapters left to chance:
//
//  1. An authorization decision is part of dispatch, not a caller's responsibility. A tool that can run
//     without passing the gate is a tool that will eventually run without it.
//  2. A tool failure is data, not an exception. The loop must keep going and the model must see why the
//     call failed — otherwise the transcript shows a tool call with no result and the next turn is built
//     on a hole.

export type ToolOutput = {
  text: string
  meta?: Record<string, unknown>
}

export type ToolContext = {
  token: CancellationToken
  // Bumped by the runtime so a tool knows which turn it belongs to in its own logs.
  turn: number
}

export type ToolSpec = {
  name: string
  description: string
  // Only presence is enforced here. Type/range checking belongs to the tool, which knows its own grammar;
  // inventing a second schema language in the transport would only drift from it.
  requiredArguments?: string[]
  // The JSON Schema the provider is shown for this tool's arguments. Until 2026-12-27 this field did not
  // exist and the provider only received name + description: measured on a real 6M0J run, the model had to
  // guess argument names and called `update_step_status` with `step_title` while the tool requires `title`
  // ("missing required arguments — missing title; received {step_title, status}"). Derived from
  // `requiredArguments` when a tool does not declare one; a bridged MCP tool passes its own inputSchema.
  parameters?: Record<string, unknown>
  defaultTimeoutMs?: number
  // Whether two calls to this tool may overlap without changing the answer. Default false: a write, a
  // shell command, a notebook cell or a plan change must stay strictly ordered with its neighbours. The
  // turn loop batches consecutive concurrencySafe calls (MAX_TOOL_CONCURRENCY) and still writes every
  // tool message back in the model's original call order.
  concurrencySafe?: boolean
  // Whether a result can be obtained again by calling the tool with the same arguments (PB-4). Declared by
  // the tool, not hard-coded in compaction.ts: `fetch`, the read-only knowledge queries and mounted
  // connector reads qualify; `shell`, `verify` and every write do not. Default false.
  reobtainable?: boolean
  // How many times this tool may be dispatched in one run (PB-21). Declared by the tool, enforced by the
  // turn loop: a call past the limit is not dispatched and is answered with BUDGET_SPENT_NOTICE instead.
  // `fetch` declares 12 — measured on run pb18-full-2026-12-30 T6 the model made 39, 27 and 18 fetch
  // calls while the instruction text said "no more than 12", so the sentence alone did not hold.
  // Failed calls count too: the point is how often the tool was asked to go out. Default: no limit.
  maxCallsPerRun?: number
  run(arguments_: Record<string, unknown>, context: ToolContext): Promise<ToolOutput | string>
}

export type GateDecision = { decision: 'allow' } | { decision: 'deny'; reason: string }

export interface ToolGate {
  authorize(call: ToolCall, spec: ToolSpec): Promise<GateDecision>
}

// Deny-by-default gate. Wiring a runtime without a gate must not silently grant full access, so the
// default answers "no" with a reason a user can act on rather than throwing at construction time.
export const denyAllGate: ToolGate = {
  authorize: async () => ({
    decision: 'deny',
    reason: 'no authorization source is wired for this run'
  })
}

const DEFAULT_TOOL_TIMEOUT_MS = 120_000

const visibleArguments = (call: ToolCall): string => {
  const keys = Object.keys(call.arguments)
  if (keys.length === 0) return '{}'
  return `{${keys.join(', ')}}`
}

// Fallback argument schema for a tool that does not declare one: every required argument as a string
// property. It is deliberately permissive (additionalProperties) so a tool with optional arguments keeps
// accepting them; a tool that knows its own grammar declares `parameters` instead (the two plan tools and
// the bridged notebook MCP tools do).
export const deriveParametersSchema = (required: readonly string[]): Record<string, unknown> => ({
  type: 'object',
  properties: Object.fromEntries(required.map((key) => [key, { type: 'string' }])),
  ...(required.length === 0 ? {} : { required: [...required] }),
  additionalProperties: true
})

export class ToolRegistry {
  private readonly specs = new Map<string, ToolSpec>()

  constructor(private readonly gate: ToolGate = denyAllGate) {}

  register(spec: ToolSpec): void {
    if (this.specs.has(spec.name)) {
      throw new AgentRuntimeError('internal', `tool "${spec.name}" is already registered`, {
        detail: 'two tools with the same name would make dispatch silent about which one ran'
      })
    }
    this.specs.set(spec.name, spec)
  }

  has(name: string): boolean {
    return this.specs.has(name)
  }

  // Unknown tools answer false: a tool that is not registered cannot be asserted safe to overlap.
  concurrencySafe(name: string): boolean {
    return this.specs.get(name)?.concurrencySafe === true
  }

  // Unknown tools answer false: compaction must not assume it can drop an output it cannot name.
  reobtainable(name: string): boolean {
    return this.specs.get(name)?.reobtainable === true
  }

  // Undefined when the tool declares no per-run limit (see ToolSpec.maxCallsPerRun).
  maxCallsPerRun(name: string): number | undefined {
    const limit = this.specs.get(name)?.maxCallsPerRun
    return typeof limit === 'number' && limit > 0 ? limit : undefined
  }

  list(): ReadonlyArray<{
    name: string
    description: string
    parameters: Record<string, unknown>
  }> {
    return [...this.specs.values()].map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters ?? deriveParametersSchema(spec.requiredArguments ?? [])
    }))
  }

  async dispatch(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const spec = this.specs.get(call.name)
    if (!spec) {
      return this.failure(call, 'tool', `unknown tool "${call.name}"`, {
        detail: `registered tools: ${[...this.specs.keys()].sort().join(', ') || '(none)'}`
      })
    }

    // A stream cut at max_tokens leaves the raw partial JSON in the arguments object under
    // `__unparsed_arguments` (openai-sse.ts `parseArguments`). Without this the model only reads
    // `missing task_summary; received {__unparsed_arguments}` and re-sends the same oversized call:
    // 33 such calls in 68 real sessions (measured 2027-01-02).
    if (typeof call.arguments.__unparsed_arguments === 'string') {
      return this.failure(call, 'tool', `tool "${call.name}" arguments were cut off mid-JSON`, {
        detail:
          '[tool call arguments were truncated because your output hit max_tokens; shorten text fields to concise 1-sentence bullets (< 800 chars total) before calling this tool again]'
      })
    }

    const missing = (spec.requiredArguments ?? []).filter(
      (key) => call.arguments[key] === undefined || call.arguments[key] === null
    )
    if (missing.length > 0) {
      return this.failure(call, 'tool', `tool "${call.name}" is missing required arguments`, {
        detail: `missing ${missing.join(', ')}; received ${visibleArguments(call)}`
      })
    }

    let decision: GateDecision
    try {
      decision = await this.gate.authorize(call, spec)
    } catch (error) {
      const shape = describeFailure(error)
      return this.failure(
        call,
        'permission',
        `authorization for "${call.name}" could not be decided`,
        {
          detail: `${shape.name}: ${shape.message}`
        }
      )
    }
    if (decision.decision === 'deny') {
      return this.failure(call, 'permission', `"${call.name}" was not authorized`, {
        detail: decision.reason
      })
    }

    const timeoutMs = spec.defaultTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
    try {
      const output = await context.token.guard(
        `tool ${call.name}`,
        withTimeout(
          Promise.resolve(spec.run(call.arguments, context)),
          timeoutMs,
          () =>
            new AgentRuntimeError('timeout', `tool "${call.name}" exceeded ${timeoutMs} ms`, {
              detail: `arguments ${visibleArguments(call)} — cut off at its ${timeoutMs} ms budget; narrow or split the work instead of re-running the same call`,
              retryable: true
            })
        )
      )
      const normalized = typeof output === 'string' ? { text: output } : output
      return {
        callId: call.id,
        name: call.name,
        ok: true,
        text: normalized.text,
        ...(normalized.meta === undefined ? {} : { meta: normalized.meta })
      }
    } catch (error) {
      // An AgentRuntimeError already carries the right kind (a timeout stays a timeout); only foreign
      // throws need to be wrapped into this vocabulary.
      const runtimeError = isAgentRuntimeError(error)
        ? error
        : asRuntimeError('tool', error, `tool "${call.name}"`)
      return this.failure(call, runtimeError.kind, runtimeError.message, {
        detail: runtimeError.detail ?? runtimeError.causeName,
        cause: error
      })
    }
  }

  private failure(
    call: ToolCall,
    kind: Parameters<typeof asRuntimeError>[0],
    message: string,
    options: { detail?: string; cause?: unknown } = {}
  ): ToolResult {
    const error = new AgentRuntimeError(kind, message, options)
    // A failed call still returns text: the model reads it as the tool's answer and can correct course,
    // which is the whole point of keeping failures as data.
    return {
      callId: call.id,
      name: call.name,
      ok: false,
      text: `[${kind}] ${error.message}${error.detail ? ` — ${error.detail}` : ''}`,
      failure: error.toShape()
    }
  }
}

const withTimeout = async <T>(
  work: Promise<T>,
  timeoutMs: number,
  onTimeout: () => AgentRuntimeError
): Promise<T> => {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(onTimeout()), timeoutMs)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
