import { CancellationToken, isCancellation } from './cancellation'
import { AgentRuntimeError, describeFailure } from './errors'
import type { ToolRegistry } from './tool-registry'
import type {
  AgentMessage,
  ContextCompactor,
  ProviderAdapter,
  ProviderDelta,
  ProviderStopReason,
  ToolCall,
  ToolResult,
  TurnEvent
} from './types'

// The turn loop.
//
// Shape of one run: user message in, then alternating model turn → tool turns until the model stops
// asking for tools. Everything the caller needs to render (text as it arrives, each tool start/finish,
// compaction, cancellation, failure) leaves through one ordered event stream — there is no side channel,
// because a second channel is how a UI ends up showing a tool result the transcript never received.
//
// Deliberate omissions for this skeleton: no prompt construction, no provider dialect, no persistence,
// no gate implementation. Those attach at the seams this file already exposes (ProviderAdapter,
// ToolRegistry + ToolGate, ContextCompactor) so the loop can be tested without a model or a disk.

export type AgentRuntimeOptions = {
  provider: ProviderAdapter
  registry: ToolRegistry
  maxTurns?: number
  compactor?: ContextCompactor
  // Messages above this count get compacted before the next model turn. Only consulted when a compactor
  // is wired; the default is deliberately absent rather than silently truncating context.
  contextLimitMessages?: number
  // Characters above which the transcript is compacted too. A single `read` of a large file can blow a
  // provider's context long before the message count is reached, and that failure is a 400 from the vendor,
  // not a compaction. Measured the same way the policy measures it (text length), and absent ⇒ off.
  contextLimitCharacters?: number
  now?: () => number
  idFactory?: () => string
}

export type RunOptions = {
  token?: CancellationToken
  // Prior turns, when the caller keeps history. The runtime does not own conversation state yet.
  history?: AgentMessage[]
  // Every message this run saw and produced, handed back once the run ends — including a run that was
  // cancelled or failed, because what already happened is still what the next prompt has to see. The
  // caller owns the store (see src/main/acp/builtin-conversations.ts for why it cannot live in the agent).
  onMessages?: (messages: readonly AgentMessage[]) => void
}

// A research turn is not a chat reply: one literature pass can take a dozen tool rounds on its own, and
// a 24-turn ceiling ended every real task mid-flight (measured 2026-12-25: three built-in sessions all
// stopped after ~7 minutes with 26–29 tool activities, no answer, and "turn limit reached after 24
// turns"). The limit still exists to stop a runaway loop, so it stays high enough for the work but
// finite. Callers can override it per runtime.
const DEFAULT_MAX_TURNS = 200

// How many concurrencySafe calls in one model step may overlap. 4 is the measured sweet spot: big enough
// that four literature/database reads stop costing four round trips, small enough that a 12-call step does
// not open a dozen sockets or hit a provider's per-host rate limit.
const MAX_TOOL_CONCURRENCY = 4

// Third consecutive identical failure (same tool, same arguments, failed or empty) earns this line at the
// end of the tool result. It does not stop the tool from running — the model may have a reason — it just
// names the loop the transcript is in.
const REPEAT_FAILURE_NOTICE_THRESHOLD = 3
export const REPEAT_FAILURE_NOTICE =
  '[runtime notice: this tool call has failed 3 times with identical arguments; stop repeating it, change strategy, inspect inputs, or ask the user]'

// An identical call right after one that timed out is answered from that failure instead of being sent
// again: nothing about the request changed between the two, so the second attempt only buys the same wait.
// Measured 2026-12-29 (PB-13, run pb13-full4 T5): `fetch` on the EBI `fullTextXML` endpoint timed out at
// 25 s and the model re-issued the identical URL a second later — 25 s more for the same timeout; a third
// URL on the same endpoint burned another 25 s. The threshold stays one: a retry after a *different* call,
// or after the arguments change, still runs normally (see the tests).
export const REPEAT_TIMEOUT_NOTICE =
  '[runtime notice: not re-run — the identical call just timed out; the same wait would repeat. Change the URL/source, narrow the request, or use a connector/other tool]'

const TIMEOUT_TEXT = /(timed out|timeout|exceeded \d+ ms)/i

// An identical successful call to a tool that declared `reobtainable` is answered with a pointer to the
// result it already got in this session instead of being dispatched again and re-injected. Measured
// 2026-12-30 (run pb18-full-2026-12-30, T5): 64 tool calls, 7 of them exact repeats of a
// `connector_pubmed_get_full_text_article` call already answered in the same run — 288,786 of the run's
// 1,295,625 result characters (22%) were the same article text put into the transcript twice, and the
// transcript is resent to the provider on every one of the 48 steps (3.1M input tokens for that question).
// Scope is deliberately narrow: only tools whose own spec says the result can be had again with the same
// arguments (`reobtainable`), only when the earlier result is still verbatim in the transcript (compaction
// replaces bodies with a marker, and then the call runs again), and only for results big enough that
// repeating them costs tokens (REPEAT_SUCCESS_MIN_CHARS). A call to any tool that is NOT reobtainable — a
// write, an edit, a shell command, a notebook cell — clears every recorded result, because after a
// mutation an earlier read is no longer known to describe the current state.
export const REPEAT_SUCCESS_NOTICE =
  '[runtime notice: not re-run — an identical call to this tool already succeeded in this session and its result is still above in the transcript. Read that result instead of calling again]'

const REPEAT_SUCCESS_MIN_CHARS = 4_000

// A tool that declared `maxCallsPerRun` (ToolSpec, PB-21) is not dispatched past that many calls in one
// run: the loop answers with this notice instead. `fetch` declares 12 — the instruction text has said
// "no more than 12 fetch calls per question" since PB-10, and measured on run pb18-full-2026-12-30 the T6
// answer still made 39, 27 and 18, so the sentence alone was not a limit.
export const BUDGET_SPENT_NOTICE =
  "[runtime notice: this tool's budget for this question is spent, so the call was not run. Do not call it again — answer with the evidence already in the transcript and state plainly what could not be retrieved]"

// A timeout reaches the loop in two shapes: the registry's own guard reports kind "timeout", while a
// timeout inside the tool (fetch's AbortSignal, a socket that never answers) surfaces as a tool failure
// whose text says so. Both are recognised; a successful result never is.
const isTimeoutResult = (result: ToolResult): boolean =>
  !result.ok && (result.failure?.kind === 'timeout' || TIMEOUT_TEXT.test(result.text))

// Stable key order so {a:1,b:2} and {b:2,a:1} are one signature: the check is about the call repeating,
// not about JSON key order drifting between turns.
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0
    )
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

// Message ids have to be unique for the whole process, not per runtime: the app builds a runtime per turn
// and hands the previous run's messages back as `history` (see builtin-conversations.ts), so a per-instance
// counter restarts at `rt-1` every turn. Measured 2026-12-29 (PB-16, real window): twelve turns produced
// four distinct ids for 48 messages, and the compactor's id-keyed lookup then paired each tool result with
// the wrong assistant call — the twelve assistant messages all left the window carrying `call-read-12`.
const nextMessageId = (): string => {
  messageSequence += 1
  return `rt-${messageSequence}`
}
let messageSequence = 0

export class AgentRuntime {
  private readonly provider: ProviderAdapter
  private readonly registry: ToolRegistry
  private readonly maxTurns: number
  private readonly compactor: ContextCompactor | undefined
  private readonly contextLimitMessages: number
  private readonly contextLimitCharacters: number | undefined
  private readonly now: () => number
  private readonly idFactory: () => string
  // Repeat-failure window (see applyRepeatFailureNotice): the last failed call's signature and how many
  // times in a row the identical call has failed.
  private lastFailureSignature: string | undefined
  private lastFailureCount = 0
  // The immediately preceding call, when it timed out: its signature and the failure text, so an
  // identical call can be answered with that result instead of waiting through the same timeout again.
  private lastTimeout:
    { signature: string; text: string; failure: ToolResult['failure'] } | undefined
  // Successful results big enough to be worth not injecting twice, by `name:canonicalJson(arguments)`.
  // Cleared wholesale when a call to a tool that is not reobtainable runs (see recordRepeatableResult).
  private readonly repeatableResults = new Map<string, { callId: string; text: string }>()
  // Dispatched calls per tool name in the current run, for ToolSpec.maxCallsPerRun.
  private readonly callsThisRun = new Map<string, number>()

  constructor(options: AgentRuntimeOptions) {
    this.provider = options.provider
    this.registry = options.registry
    this.maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS
    this.compactor = options.compactor
    // A turn is three messages on average (assistant, tool result, next assistant), so 80 messages
    // compacted after ~26 turns — a research pass that reaches its own answer without ever approaching
    // the model's context window. Same reasoning as DEFAULT_MAX_TURNS: fold only when the transcript
    // actually grows past a research-sized conversation.
    this.contextLimitMessages = options.contextLimitMessages ?? 200
    this.contextLimitCharacters = options.contextLimitCharacters
    this.now = options.now ?? (() => Date.now())
    this.idFactory = options.idFactory ?? nextMessageId
  }

  async *run(input: string, options: RunOptions = {}): AsyncGenerator<TurnEvent> {
    const token = options.token ?? new CancellationToken()
    const runId = this.idFactory()
    const messages: AgentMessage[] = [...(options.history ?? [])]
    messages.push({ id: this.idFactory(), role: 'user', text: input, createdAt: this.now() })
    this.lastFailureSignature = undefined
    this.lastFailureCount = 0
    this.lastTimeout = undefined
    this.repeatableResults.clear()
    this.callsThisRun.clear()

    let stage = 'run start'
    let turns = 0

    yield { kind: 'run-started', runId, at: this.now() }

    try {
      for (let turn = 1; turn <= this.maxTurns; turn += 1) {
        stage = 'turn start'
        token.throwIfCancelled(stage)
        turns = turn
        yield { kind: 'turn-started', turn, at: this.now() }

        const characters = messages.reduce((total, message) => total + message.text.length, 0)
        const overMessageCount = messages.length >= this.contextLimitMessages
        const overCharacters =
          this.contextLimitCharacters !== undefined && characters >= this.contextLimitCharacters
        if (this.compactor && (overMessageCount || overCharacters)) {
          stage = 'compaction'
          // Measured before the compact, and named after what actually crossed the line: reporting the
          // message count after compaction made a character-triggered fold read as a message-count one.
          const measured =
            `${messages.length} message(s)` +
            (overCharacters ? ` / ${characters} character(s)` : '')
          const result = await token.guard(stage, this.compactor.compact(messages))
          if (result.compacted) {
            messages.splice(0, messages.length, ...result.messages)
            yield {
              kind: 'compacted',
              at: this.now(),
              reason: result.reason ?? `context reached ${measured}`
            }
          }
        }

        const text: string[] = []
        const calls: ToolCall[] = []
        let stopReason: ProviderStopReason = 'unknown'

        stage = `model stream (turn ${turn})`
        for await (const delta of this.provider.stream(
          { messages, tools: this.registry.list() },
          token
        )) {
          token.throwIfCancelled(stage)
          this.collect(delta, text, calls)
          if (delta.kind === 'text') yield { kind: 'text-delta', turn, text: delta.text }
          if (delta.kind === 'usage') {
            // The event stream is the only accounting path: the caller puts these numbers on the turn's
            // message, which is what the panel and the exported record read. A second in-memory ledger
            // here would be a counter nobody reads, and would drift from the messages it duplicates.
            yield { kind: 'usage', turn, usage: delta.usage }
          }
          if (delta.kind === 'retry') {
            yield {
              kind: 'provider-retry',
              turn,
              attempt: delta.attempt,
              delayMs: delta.delayMs,
              reason: delta.reason,
              at: this.now()
            }
          }
          if (delta.kind === 'done') stopReason = delta.stopReason
        }

        messages.push({
          id: this.idFactory(),
          role: 'assistant',
          text: text.join(''),
          ...(calls.length === 0 ? {} : { toolCalls: calls }),
          createdAt: this.now()
        })

        if (calls.length === 0) {
          yield {
            kind: 'turn-finished',
            turn,
            stopReason: stopReason === 'unknown' ? 'end' : stopReason,
            at: this.now()
          }
          yield { kind: 'run-finished', runId, turns, at: this.now() }
          return
        }

        // A cancel that arrives while the model is proposing tools stops the tools, not an answer that has
        // already been produced: if this turn ends without calls the user already has what they asked for.
        if (calls.length > 0) {
          stage = 'tool start'
          token.throwIfCancelled(stage)
        }

        // A maximal run of consecutive concurrencySafe calls (read/list/search/repo_map/fetch, the
        // read-only knowledge queries, mounted connector reads) overlaps up to MAX_TOOL_CONCURRENCY;
        // anything else — write, edit, undo, shell, notebook_execute, plan changes — stays one at a time
        // and in order. Even inside a concurrent run the tool-started events, the tool-finished events and
        // the tool messages are written in the model's original call order, so the transcript and the event
        // stream are the same as they would have been serially.
        for (let index = 0; index < calls.length;) {
          const first = calls[index]!
          const safe = this.registry.concurrencySafe(first.name)
          const batch: ToolCall[] = [first]
          if (safe) {
            while (
              batch.length < MAX_TOOL_CONCURRENCY &&
              index + batch.length < calls.length &&
              this.registry.concurrencySafe(calls[index + batch.length]!.name)
            ) {
              batch.push(calls[index + batch.length]!)
            }
          }
          for (const call of batch) {
            stage = `tool ${call.name}`
            yield { kind: 'tool-started', turn, call, stepCalls: calls.length }
          }
          // `dispatch` returns failures as results instead of throwing, so a denied or broken tool still
          // produces a message the model can read.
          // A call that repeats the one that just timed out is not dispatched again: it is answered from
          // that timeout (see REPEAT_TIMEOUT_NOTICE). Everything else runs exactly as before.
          const cachedHit = batch.map(
            (call) => this.cachedTimeoutResult(call) ?? this.cachedSuccessResult(call, messages)
          )
          // Budget refusals are decided for the whole batch before anything is dispatched, so two calls in
          // one batch cannot both slip under the same remaining slot.
          const budgetHit = this.budgetRefusals(batch, cachedHit)
          const runnable = batch.filter(
            (_, offset) => cachedHit[offset] === undefined && budgetHit[offset] === undefined
          )
          const freshResults =
            runnable.length === 0
              ? []
              : runnable.length === 1
                ? [await this.registry.dispatch(runnable[0]!, { token, turn })]
                : await this.dispatchConcurrently(runnable, token, turn)
          let freshIndex = 0
          const results = batch.map(
            (_, offset) => cachedHit[offset] ?? budgetHit[offset] ?? freshResults[freshIndex++]!
          )
          for (const call of runnable) {
            this.callsThisRun.set(call.name, (this.callsThisRun.get(call.name) ?? 0) + 1)
          }
          token.throwIfCancelled('tool batch')
          // The timeout record is about the immediately preceding call: every completed call rewrites it.
          this.recordTimeout(runnable, freshResults)
          // A repeating read is recorded so a later identical call can point at it instead of re-running.
          this.recordRepeatableResults(runnable, freshResults)
          for (let offset = 0; offset < batch.length; offset += 1) {
            const call = batch[offset]!
            const result = this.applyRepeatFailureNotice(call, results[offset]!)
            yield { kind: 'tool-finished', turn, result }
            messages.push({
              id: this.idFactory(),
              role: 'tool',
              text: result.text,
              toolCallId: call.id,
              toolName: result.name,
              createdAt: this.now()
            })
          }
          index += batch.length
        }

        yield { kind: 'turn-finished', turn, stopReason: 'tool-calls', at: this.now() }
      }

      yield {
        kind: 'failure',
        at: this.now(),
        failure: new AgentRuntimeError(
          'protocol',
          `turn limit reached after ${this.maxTurns} turns without a final answer`,
          {
            detail:
              'raise maxTurns only when the task genuinely needs more steps; a run that hits this ' +
              'limit is usually looping on a failing tool'
          }
        ).toShape()
      }
    } catch (error) {
      if (isCancellation(error)) {
        yield { kind: 'cancelled', at: this.now(), stage }
        return
      }
      yield { kind: 'failure', at: this.now(), failure: describeFailure(error) }
    } finally {
      // Hand the conversation back even when the run was cancelled, failed, or the consumer stopped
      // listening: the next prompt must see what the user already saw in the transcript.
      options.onMessages?.(messages)
    }
  }

  // Runs one batch of concurrencySafe calls with at most MAX_TOOL_CONCURRENCY in flight; results land in
  // their original slots so callers can emit them in order. Every dispatch gets the same token, so a
  // cancel stops whichever calls are still running.
  private async dispatchConcurrently(
    batch: readonly ToolCall[],
    token: CancellationToken,
    turn: number
  ): Promise<ToolResult[]> {
    const results: ToolResult[] = new Array(batch.length)
    let next = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const slot = next
        next += 1
        if (slot >= batch.length) return
        results[slot] = await this.registry.dispatch(batch[slot]!, { token, turn })
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(MAX_TOOL_CONCURRENCY, batch.length) }, () => worker())
    )
    return results
  }

  // The failure text of the immediately preceding timed-out call, when this call is that same call again.
  private cachedTimeoutResult(call: ToolCall): ToolResult | undefined {
    const timeout = this.lastTimeout
    if (timeout === undefined) return undefined
    if (`${call.name}:${canonicalJson(call.arguments)}` !== timeout.signature) return undefined
    return {
      callId: call.id,
      name: call.name,
      ok: false,
      text: `${timeout.text}\n${REPEAT_TIMEOUT_NOTICE}`,
      ...(timeout.failure === undefined ? {} : { failure: timeout.failure })
    }
  }

  // Records the timeout of the last dispatched call (or forgets the previous one when that call did not
  // time out). An all-cached batch changes nothing: no call was made.
  private recordTimeout(calls: ToolCall[], results: ToolResult[]): void {
    if (calls.length === 0) return
    const last = calls[calls.length - 1]!
    const result = results[results.length - 1]
    if (result !== undefined && isTimeoutResult(result)) {
      this.lastTimeout = {
        signature: `${last.name}:${canonicalJson(last.arguments)}`,
        text: result.text,
        failure: result.failure
      }
      return
    }
    this.lastTimeout = undefined
  }

  // Tracks consecutive identical failures (failed or empty result, same tool, canonical same arguments)
  // and appends REPEAT_FAILURE_NOTICE from the third one on. Any different or successful call resets the
  // window: the notice is about a loop, not about a tool that failed twice for two reasons.
  private applyRepeatFailureNotice(call: ToolCall, result: ToolResult): ToolResult {
    const failed = !result.ok || result.text.trim().length === 0
    if (!failed) {
      this.lastFailureSignature = undefined
      this.lastFailureCount = 0
      return result
    }
    const signature = `${call.name}:${canonicalJson(call.arguments)}`
    if (signature === this.lastFailureSignature) this.lastFailureCount += 1
    else {
      this.lastFailureSignature = signature
      this.lastFailureCount = 1
    }
    if (this.lastFailureCount < REPEAT_FAILURE_NOTICE_THRESHOLD) return result
    return { ...result, text: `${result.text}\n${REPEAT_FAILURE_NOTICE}` }
  }

  // Refusals for calls that would exceed their tool's per-run budget; undefined where the call may run.
  private budgetRefusals(
    batch: readonly ToolCall[],
    cachedHit: readonly (ToolResult | undefined)[]
  ): (ToolResult | undefined)[] {
    const planned = new Map<string, number>()
    return batch.map((call, offset) => {
      if (cachedHit[offset] !== undefined) return undefined
      const limit = this.registry.maxCallsPerRun(call.name)
      if (limit === undefined) return undefined
      const used = (this.callsThisRun.get(call.name) ?? 0) + (planned.get(call.name) ?? 0)
      if (used < limit) {
        planned.set(call.name, (planned.get(call.name) ?? 0) + 1)
        return undefined
      }
      return {
        callId: call.id,
        name: call.name,
        ok: false,
        text: `${BUDGET_SPENT_NOTICE} (${call.name}: ${limit} call(s) allowed per question)`,
        failure: {
          kind: 'tool',
          name: 'BudgetSpent',
          message: `${call.name} was called ${limit} time(s) in this run; the call was not run`,
          retryable: false
        }
      }
    })
  }

  // The earlier result of an identical successful call, when it is still verbatim in the transcript.
  private cachedSuccessResult(call: ToolCall, messages: AgentMessage[]): ToolResult | undefined {
    if (!this.registry.reobtainable(call.name)) return undefined
    const key = `${call.name}:${canonicalJson(call.arguments)}`
    const cached = this.repeatableResults.get(key)
    if (cached === undefined) return undefined
    // Compaction swaps a folded body for a marker, so the pointer is only honest while the earlier tool
    // message still carries the same text. Once it is gone, drop the record and let the call run.
    const stillInTranscript = messages.some(
      (message) =>
        message.role === 'tool' &&
        message.toolCallId === cached.callId &&
        message.text === cached.text
    )
    if (!stillInTranscript) {
      this.repeatableResults.delete(key)
      return undefined
    }
    return {
      callId: call.id,
      name: call.name,
      ok: true,
      text: `${REPEAT_SUCCESS_NOTICE} (that result, ${cached.text.length} characters, is the reply to tool call ${cached.callId})`,
      meta: { repeatOf: cached.callId }
    }
  }

  // Records successful results that a repeat would otherwise inject a second time. A dispatched call to a
  // tool that is not reobtainable clears everything recorded so far: a write or a shell command may have
  // changed what a read returns, and this record makes no attempt to know which files it touched.
  private recordRepeatableResults(calls: ToolCall[], results: ToolResult[]): void {
    for (let index = 0; index < calls.length; index += 1) {
      const call = calls[index]!
      const result = results[index]
      if (result === undefined) continue
      if (!this.registry.reobtainable(call.name)) {
        this.repeatableResults.clear()
        continue
      }
      if (!result.ok || result.text.length < REPEAT_SUCCESS_MIN_CHARS) continue
      const key = `${call.name}:${canonicalJson(call.arguments)}`
      if (!this.repeatableResults.has(key)) {
        this.repeatableResults.set(key, { callId: result.callId, text: result.text })
      }
    }
  }

  private collect(delta: ProviderDelta, text: string[], calls: ToolCall[]): void {
    if (delta.kind === 'text') text.push(delta.text)
    if (delta.kind === 'tool-call') calls.push(delta.call)
  }
}
