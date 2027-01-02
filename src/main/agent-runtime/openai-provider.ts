import { AgentRuntimeError } from './errors'
import { OpenAiStreamAssembler, SseDecoder } from './openai-sse'
import type { CancellationToken } from './cancellation'
import type {
  AgentMessage,
  ProviderAdapter,
  ProviderDelta,
  ProviderRequest,
  ProviderStopReason
} from './types'

// The first real provider: anything that speaks OpenAI-compatible `chat/completions` with streaming.
// That covers the vendors we already hold keys for, so it is the adapter that turns the runtime from a
// test fixture into something a session can use.
//
// Two rules inherited from the shipped defects this runtime exists to fix:
//  * A non-2xx answer must say the status, the vendor and a bounded slice of the body — never just "the
//    request failed". A provider that rejects a key usually says which key in that body.
//  * An aborted request is a cancel, not a network error.

export type OpenAiCompatibleProviderOptions = {
  name: string
  // Base URL including the version segment, e.g. `https://api.deepseek.com/v1`.
  baseUrl: string
  model: string
  apiKey: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  extraHeaders?: Record<string, string>
  // Ask the vendor to end the stream with a usage chunk (`stream_options.include_usage`). On by default:
  // without it an OpenAI-compatible vendor sends no token counts at all, so every turn reads "unknown" in
  // the usage panel. A vendor that rejects the field is handled below instead of being a permanent loss.
  streamUsage?: boolean
  // Output budget sent as `max_tokens` on every request. Some OpenAI-compatible endpoints default to a
  // small cap; a long `generate_plan` JSON then arrives truncated (`{ __unparsed_arguments }`) and the
  // model blindly re-sends it (33 such calls, 2027-01-02). A vendor that rejects the field gets one
  // retry without it, the same way `stream_options` is handled.
  maxTokens?: number
  // Bounded retry policy for retryable failures (408/429/5xx, truncated stream) that happen before any
  // delta reached the caller. Default: 3 retries, 1 s base (1 s / 2 s / 4 s + jitter, Retry-After honoured).
  maxRetries?: number
  retryBaseDelayMs?: number
}

const DEFAULT_TIMEOUT_MS = 300_000
const DEFAULT_MAX_TOKENS = 8192
const ERROR_BODY_LIMIT = 400

// Retry policy (see stream()). 1 s / 2 s / 4 s + jitter, capped at 30 s; a vendor Retry-After wins when it
// is present, also capped, because an unbounded header would let a vendor stall a turn indefinitely.
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000
const MAX_RETRY_DELAY_MS = 30_000

type OpenAiToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type OpenAiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: OpenAiToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string }

export const toOpenAiMessages = (messages: AgentMessage[]): OpenAiMessage[] =>
  messages.map((message): OpenAiMessage => {
    if (message.role === 'tool') {
      return { role: 'tool', content: message.text, tool_call_id: message.toolCallId ?? '' }
    }
    if (message.role === 'assistant') {
      const calls = (message.toolCalls ?? []).map((call): OpenAiToolCall => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) }
      }))
      return calls.length > 0
        ? { role: 'assistant', content: message.text, tool_calls: calls }
        : { role: 'assistant', content: message.text }
    }
    return { role: message.role, content: message.text }
  })

export class OpenAiCompatibleProvider implements ProviderAdapter {
  readonly name: string
  private readonly options: OpenAiCompatibleProviderOptions

  constructor(options: OpenAiCompatibleProviderOptions) {
    this.options = options
    this.name = options.name
  }

  // Retries: a provider answering 408/429/5xx, or a stream that ends without a finish reason before any
  // delta reached the caller, produced nothing the UI saw — so the request is re-issued after a bounded
  // exponential backoff (1 s / 2 s / 4 s + jitter, or the vendor's Retry-After when it sends one). Once a
  // delta has been yielded a retry would duplicate text, so the error surfaces instead. Each retry emits a
  // `retry` delta so a turn that is waiting is visibly waiting, not hung. Cancelling the token ends the
  // wait at once (the pending timer is cleared).
  async *stream(request: ProviderRequest, token: CancellationToken): AsyncIterable<ProviderDelta> {
    const maxRetries = Math.max(0, this.options.maxRetries ?? DEFAULT_MAX_RETRIES)
    const baseDelayMs = Math.max(0, this.options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
    let emitted = false
    for (let attempt = 0; ; attempt += 1) {
      try {
        for await (const delta of this.attempt(request, token)) {
          emitted = true
          yield delta
        }
        return
      } catch (error) {
        if (
          token.cancelled ||
          emitted ||
          attempt >= maxRetries ||
          !isRetryableProviderError(error)
        ) {
          throw error
        }
        const retryAfterMs = error instanceof AgentRuntimeError ? error.retryAfterMs : undefined
        const delayMs = nextRetryDelayMs(attempt, retryAfterMs, baseDelayMs)
        await waitForRetry(delayMs, token)
        yield {
          kind: 'retry',
          attempt: attempt + 1,
          delayMs,
          reason: error instanceof Error ? error.message : String(error)
        }
      }
    }
  }

  // One request/stream attempt; stream() above owns the retry loop.
  private async *attempt(
    request: ProviderRequest,
    token: CancellationToken
  ): AsyncIterable<ProviderDelta> {
    const fetchImpl = this.options.fetchImpl ?? fetch
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const controller = new AbortController()
    const onCancel = (): void => controller.abort()
    token.signal.addEventListener('abort', onCancel, { once: true })
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const payload = {
        model: this.options.model,
        stream: true,
        messages: toOpenAiMessages(request.messages),
        ...(request.tools.length === 0
          ? {}
          : {
              tools: request.tools.map((tool) => ({
                type: 'function',
                function: {
                  name: tool.name,
                  description: tool.description,
                  // The argument schema travels with every tool. Without it the model only sees a name and
                  // a sentence, guesses parameter names, and the call fails validation (measured 2026-12-27:
                  // `update_step_status` called with `step_title` instead of `title`).
                  parameters: tool.parameters ?? { type: 'object', properties: {} }
                }
              })),
              tool_choice: 'auto'
            })
      }
      const maxTokens = this.options.maxTokens ?? DEFAULT_MAX_TOKENS
      const send = (opts: { askForUsage: boolean; sendMaxTokens: boolean }): Promise<Response> =>
        fetchImpl(`${this.options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.options.apiKey}`,
            ...this.options.extraHeaders
          },
          // `max_tokens` states the output budget (see OpenAiCompatibleProviderOptions.maxTokens); only the
          // OpenAI-compatible streaming extension reports token counts at all, so `stream_options` rides
          // along when asked. The fallbacks just below keep a vendor that rejects either field from
          // turning this request into a failed turn.
          body: JSON.stringify({
            ...payload,
            ...(opts.sendMaxTokens ? { max_tokens: maxTokens } : {}),
            ...(opts.askForUsage ? { stream_options: { include_usage: true } } : {})
          }),
          signal: controller.signal
        })

      const rejected = async (response: Response, body: string): Promise<AgentRuntimeError> =>
        new AgentRuntimeError('provider', `${this.options.name} answered HTTP ${response.status}`, {
          detail: body || '(empty body)',
          retryable: response.status === 408 || response.status === 429 || response.status >= 500,
          retryAfterMs: parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null)
        })

      let askForUsage = this.options.streamUsage !== false
      let sendMaxTokens = true
      let response = await send({ askForUsage, sendMaxTokens })
      while (!response.ok && (response.status === 400 || response.status === 422)) {
        // Two vendors in this market parse the body strictly and answer 400 to a field they do not know.
        // Asking for usage, or naming an output budget, must not cost the turn: the body has to *name*
        // the field before it is dropped, so a genuine 400 (bad model, bad key format) still surfaces the
        // vendor's own words. Each field is dropped at most once, so this loop always terminates.
        const body = await readLimited(response)
        const dropUsage = askForUsage && /stream[_-]?options|include_usage/i.test(body)
        const dropMaxTokens = sendMaxTokens && /max[ _-]?tokens|max[ _-]?output/i.test(body)
        if (!dropUsage && !dropMaxTokens) throw await rejected(response, body)
        if (dropUsage) {
          askForUsage = false
          console.warn(
            `${this.options.name} rejected stream_options (HTTP ${response.status}) — retrying without token usage`
          )
        }
        if (dropMaxTokens) {
          sendMaxTokens = false
          console.warn(
            `${this.options.name} rejected max_tokens (HTTP ${response.status}) — retrying without an output budget`
          )
        }
        response = await send({ askForUsage, sendMaxTokens })
      }
      if (!response.ok) throw await rejected(response, await readLimited(response))

      const stream = response.body
      if (!stream) {
        throw new AgentRuntimeError('protocol', `${this.options.name} returned no stream body`, {
          detail: 'streaming was requested but the response carried no readable body'
        })
      }

      const decoder = new SseDecoder()
      const assembler = new OpenAiStreamAssembler()
      const reader = stream.getReader()
      const textDecoder = new TextDecoder()
      let stopReason: ProviderStopReason | undefined
      let emitted = 0

      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          const frames = decoder.push(textDecoder.decode(value, { stream: true }))
          for (const frame of frames) {
            const translation = assembler.accept(frame)
            for (const delta of translation.deltas) {
              emitted += 1
              if (delta.kind === 'done') stopReason = delta.stopReason
              yield delta
            }
          }
          token.throwIfCancelled(`model stream (${this.options.name})`)
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }

      if (emitted === 0) {
        throw new AgentRuntimeError('protocol', `${this.options.name} streamed nothing usable`, {
          detail:
            assembler.malformed > 0
              ? `${assembler.malformed} frame(s) were not JSON — the vendor may have answered with an error page`
              : 'the stream closed before any content or tool call arrived'
        })
      }
      if (stopReason === undefined) {
        // A stream that ends without `finish_reason` or `[DONE]` is truncated, not finished. Saying so is
        // the difference between "the answer is short" and "the answer was cut off".
        throw new AgentRuntimeError(
          'transport',
          `${this.options.name} stream ended without a finish reason`,
          {
            detail: 'the last frame carried neither finish_reason nor [DONE]',
            retryable: true
          }
        )
      }
    } catch (error) {
      if (isAbort(error) || token.cancelled) {
        throw new AgentRuntimeError(
          'cancel',
          `cancelled while streaming from ${this.options.name}`,
          {
            detail: token.cancelled ? 'cancelled by caller' : `no response within ${timeoutMs} ms`
          }
        )
      }
      throw error
    } finally {
      clearTimeout(timer)
      token.signal.removeEventListener('abort', onCancel)
    }
  }
}

const isAbort = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')

// Only errors the provider itself marked retryable are retried; a cancel never is.
export const isRetryableProviderError = (error: unknown): boolean =>
  error instanceof Error &&
  (error as { retryable?: unknown }).retryable === true &&
  (error as { kind?: unknown }).kind !== 'cancel'

// Retry-After is either delta-seconds ("2") or an HTTP-date (RFC 9110). Anything unparsable is ignored
// rather than turned into a zero delay.
export const parseRetryAfterMs = (value: string | null): number | undefined => {
  if (!value) return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const at = Date.parse(trimmed)
  if (Number.isFinite(at)) return Math.max(0, at - Date.now())
  return undefined
}

export const nextRetryDelayMs = (
  attempt: number,
  retryAfterMs: number | undefined,
  baseDelayMs: number
): number => {
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs)) {
    return Math.min(Math.max(0, retryAfterMs), MAX_RETRY_DELAY_MS)
  }
  const backoff = baseDelayMs * 2 ** attempt
  const jitter = Math.floor(Math.random() * Math.min(Math.max(baseDelayMs, 1), 250))
  return Math.min(backoff, MAX_RETRY_DELAY_MS) + jitter
}

// Wait for the backoff without ignoring a cancel: the timer is cleared and the promise rejects the moment
// the token aborts, so a stopped turn does not sit out a 4 s (or 30 s) delay.
const waitForRetry = (ms: number, token: CancellationToken): Promise<void> => {
  if (token.cancelled) {
    return Promise.reject(new AgentRuntimeError('cancel', 'cancelled while waiting to retry'))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const onCancel = (): void => {
      clearTimeout(timer)
      reject(new AgentRuntimeError('cancel', 'cancelled while waiting to retry'))
    }
    const timer = setTimeout(() => {
      token.signal.removeEventListener('abort', onCancel)
      resolve()
    }, ms)
    token.signal.addEventListener('abort', onCancel, { once: true })
  })
}

const readLimited = async (response: Response): Promise<string> => {
  try {
    const text = await response.text()
    return text.slice(0, ERROR_BODY_LIMIT)
  } catch {
    return ''
  }
}
