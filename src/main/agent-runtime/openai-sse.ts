import type { ProviderDelta, ProviderStopReason, ProviderUsage, ToolCall } from './types'
import { AgentRuntimeError } from './errors'

// Server-sent events, as an OpenAI-compatible endpoint actually emits them.
//
// Split out from the transport on purpose: frame parsing and tool-call assembly are the parts that go
// wrong quietly (a split frame, an arguments string delivered in five pieces, a `[DONE]` that never
// arrives), and they are pure functions over strings. The HTTP call is the part that needs a network.

export class SseDecoder {
  private buffer = ''

  // Returns the `data:` payloads completed by this chunk. A frame split across chunk boundaries stays in
  // the buffer — treating each chunk as a whole frame is how a streamed JSON body ends up truncated at
  // exactly the byte boundary of the transport.
  push(chunk: string): string[] {
    this.buffer += chunk
    const payloads: string[] = []
    let newline = this.buffer.indexOf('\n')
    while (newline >= 0) {
      const rawLine = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (line.startsWith('data:')) {
        payloads.push(line.slice(5).trimStart())
      } else if (line.startsWith(':') || line.length === 0) {
        // Comments (`: keep-alive`) and blank separators carry no payload.
      }
      newline = this.buffer.indexOf('\n')
    }
    return payloads
  }
}

export type ChunkTranslation = {
  deltas: ProviderDelta[]
  // Counted rather than thrown: one unparsable frame in a long answer must not destroy the answer, but a
  // stream that yields nothing but unparsable frames must not look like an empty answer either.
  malformed?: { payload: string; reason: string }
}

const parseUsage = (parsed: unknown): ProviderUsage | undefined => {
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const raw = (parsed as { usage?: unknown }).usage
  if (typeof raw !== 'object' || raw === null) return undefined
  const record = raw as Record<string, unknown>
  const prompt = record.prompt_tokens
  const completion = record.completion_tokens
  const details = record.prompt_tokens_details
  const cached =
    typeof details === 'object' && details !== null
      ? (details as Record<string, unknown>).cached_tokens
      : undefined

  const usage: ProviderUsage = {
    ...(typeof prompt === 'number' ? { inputTokens: prompt } : {}),
    ...(typeof completion === 'number' ? { outputTokens: completion } : {}),
    ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {})
  }
  return Object.keys(usage).length === 0 ? undefined : usage
}

type ToolCallAccumulator = {
  id: string
  name: string
  argumentsText: string
}

// Accumulates one OpenAI streaming turn: text deltas pass straight through; tool calls arrive spread over
// many frames, keyed by index, with the arguments string appended piece by piece.
export class OpenAiStreamAssembler {
  private readonly text: ProviderDelta[] = []
  private readonly calls = new Map<number, ToolCallAccumulator>()
  private finishReason: ProviderStopReason | undefined
  private malformedCount = 0
  private closed = false

  get malformed(): number {
    return this.malformedCount
  }

  get seenDeltas(): number {
    return this.text.length + this.calls.size
  }

  accept(payload: string): ChunkTranslation {
    if (payload === '[DONE]') {
      return { deltas: this.close() }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch (error) {
      this.malformedCount += 1
      return {
        deltas: [],
        malformed: {
          payload: payload.slice(0, 200),
          reason: error instanceof Error ? error.message : 'unparsable frame'
        }
      }
    }

    const deltas: ProviderDelta[] = []
    // Usage arrives on the final chunk, tags as `usage` at the top level (not inside `choices`), so it must be
    // read before the "no choice" early return — the last frame of a stream often carries no choice at all.
    const usage = parseUsage(parsed)
    if (usage) deltas.push({ kind: 'usage', usage })

    const choice = firstChoice(parsed)
    if (!choice) return { deltas }

    const content = choice.delta?.content
    if (typeof content === 'string' && content.length > 0) {
      deltas.push({ kind: 'text', text: content })
      this.text.push(deltas[deltas.length - 1] as ProviderDelta)
    }

    for (const call of choice.delta?.tool_calls ?? []) {
      const index = typeof call.index === 'number' ? call.index : this.calls.size
      const accumulator = this.calls.get(index) ?? { id: '', name: '', argumentsText: '' }
      if (typeof call.id === 'string' && call.id.length > 0) accumulator.id = call.id
      if (typeof call.function?.name === 'string' && call.function.name.length > 0) {
        // A name can also arrive split; appending matches how providers actually emit it.
        accumulator.name += call.function.name
      }
      if (typeof call.function?.arguments === 'string')
        accumulator.argumentsText += call.function.arguments
      this.calls.set(index, accumulator)
    }

    if (typeof choice.finish_reason === 'string') {
      this.finishReason = mapFinishReason(choice.finish_reason)
      deltas.push(...this.close())
    }

    return { deltas }
  }

  // Emits each assembled tool call exactly once, then the terminal `done`. Closing twice is a no-op: a
  // `[DONE]` after a `finish_reason` must not produce a second terminal delta, or a consumer that counts
  // `done` events sees two ends for one answer.
  close(): ProviderDelta[] {
    if (this.closed) return []
    this.closed = true
    const deltas: ProviderDelta[] = []
    for (const [index, accumulator] of [...this.calls.entries()].sort((a, b) => a[0] - b[0])) {
      if (!accumulator.name) continue
      deltas.push({
        kind: 'tool-call',
        call: {
          id: accumulator.id || `call-${index}`,
          name: accumulator.name,
          arguments: parseArguments(accumulator.argumentsText)
        }
      })
    }
    this.calls.clear()
    deltas.push({
      kind: 'done',
      stopReason: this.finishReason ?? (deltas.length > 0 ? 'tool-calls' : 'end')
    })
    this.text.length = 0
    return deltas
  }
}

export const emptyArgumentsError = (): AgentRuntimeError =>
  new AgentRuntimeError('protocol', 'a tool call arrived without usable arguments', {
    detail: 'the stream ended before the arguments JSON was complete'
  })

const parseArguments = (text: string): Record<string, unknown> => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return { value: parsed }
  } catch {
    // Keep the raw text rather than dropping the call: the tool's argument validation reports what is
    // wrong, and the user sees which call was broken instead of a tool that silently never ran.
    return { __unparsed_arguments: trimmed }
  }
}

const mapFinishReason = (reason: string): ProviderStopReason => {
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool-calls'
  if (reason === 'length') return 'length'
  if (reason === 'stop') return 'end'
  return 'unknown'
}

type StreamChoice = {
  delta?: {
    content?: unknown
    tool_calls?: Array<{
      index?: unknown
      id?: unknown
      function?: { name?: unknown; arguments?: unknown }
    }>
  }
  finish_reason?: unknown
}

const firstChoice = (parsed: unknown): StreamChoice | undefined => {
  if (parsed === null || typeof parsed !== 'object') return undefined
  const choices = (parsed as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return undefined
  const choice = choices[0]
  if (choice === null || typeof choice !== 'object') return undefined
  return choice as StreamChoice
}

export type { ToolCall }
