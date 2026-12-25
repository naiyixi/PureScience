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

export class AgentRuntime {
  private readonly provider: ProviderAdapter
  private readonly registry: ToolRegistry
  private readonly maxTurns: number
  private readonly compactor: ContextCompactor | undefined
  private readonly contextLimitMessages: number
  private readonly contextLimitCharacters: number | undefined
  private readonly now: () => number
  private readonly idFactory: () => string
  private sequence = 0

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
    this.idFactory = options.idFactory ?? (() => `rt-${(this.sequence += 1)}`)
  }

  async *run(input: string, options: RunOptions = {}): AsyncGenerator<TurnEvent> {
    const token = options.token ?? new CancellationToken()
    const runId = this.idFactory()
    const messages: AgentMessage[] = [...(options.history ?? [])]
    messages.push({ id: this.idFactory(), role: 'user', text: input, createdAt: this.now() })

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

        for (const call of calls) {
          stage = `tool ${call.name}`
          yield { kind: 'tool-started', turn, call, stepCalls: calls.length }
          // `dispatch` returns failures as results instead of throwing, so a denied or broken tool still
          // produces a message the model can read.
          const result = await this.registry.dispatch(call, { token, turn })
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

  private collect(delta: ProviderDelta, text: string[], calls: ToolCall[]): void {
    if (delta.kind === 'text') text.push(delta.text)
    if (delta.kind === 'tool-call') calls.push(delta.call)
  }
}
