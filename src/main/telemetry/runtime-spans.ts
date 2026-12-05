// Turns, model calls and tool calls as spans — derived from the app's own runtime event stream.
//
// Why here and not inside each backend adapter: the ACP layer already funnels every backend's events
// into one publication point, so one derivation serves claude-code / codex / hermes / deepseek-harness
// and the builtin runtime without each adapter growing a tracing copy. The cost is that the span shape
// is only as detailed as the shared event contract — stated as a boundary, not papered over:
//
//   * turn  — one span per prompt execution, from the first scoped event to its terminal stop/error.
//   * tool  — one span per toolCallId, from its first pending/in_progress event to its terminal status.
//   * model — one span per completed prompt that reports whole-turn usage. Adapters that expose only
//             whole-turn totals (ACP does not give per-request timing) cannot produce per-request
//             spans, so the span's window is the turn's and the basis is recorded as an attribute.
//
// No prompt text, tool arguments, tool output or file paths enter a span: attributes are names,
// statuses and token counts only. A self-hosted collector still should not become a second transcript.

import type { TelemetrySpan } from './otlp-exporter'

export type RuntimeTraceEvent = {
  kind: string
  timestamp: number
  level?: string
  title?: string
  text?: string
  status?: string
  sessionId?: string
  promptMessageId?: string
  runId?: string
  toolCallId?: string
  toolKind?: string
  providerToolName?: string
  terminalExitCode?: number | null
  turnUsage?: {
    inputTokens: number
    outputTokens: number
    cacheTokens?: number
    turnCount?: number
  }
  contextUsage?: { breakdown?: { model?: string } }
  // Terminal context window published on the stop event carries the same breakdown one level down.
  terminalContextWindow?: { contextWindow?: { breakdown?: { model?: string } } }
}

export type RuntimeSpanTrackerDeps = {
  emit: (span: TelemetrySpan) => void
  now?: () => number
  nextId?: (bytes: number) => string
}

export type RuntimeSpanTracker = {
  observe: (event: RuntimeTraceEvent) => void
  forget: (sessionId: string) => void
  snapshot: () => { openTurns: number; openTools: number }
}

const PROMPT_FAILED_TITLE = 'Prompt failed'
const TERMINAL_TOOL_STATUSES = new Set(['completed', 'failed', 'cancelled'])

type OpenTool = { spanId: string; name: string; toolKind?: string; startedAt: number }

type OpenTurn = {
  // `promptMessageId` when the adapter/app supplied it, otherwise the run id. Two ids that are both
  // absent mean the event cannot be attributed to a turn, and the tracker skips it rather than
  // inventing one shared pseudo-turn per session.
  turnKey: string
  traceId: string
  spanId: string
  startedAt: number
  // Carried from whichever event in the turn reported it: usage lands on the stop event, the model
  // name usually on an earlier context-usage report.
  model?: string
  // Every tool call the turn ever opened, including ones that already finished: the span attribute
  // describes the turn, so it must not shrink as tools complete.
  toolCount: number
  tools: Map<string, OpenTool>
}

const randomHex = (bytes: number): string => {
  // W3C trace ids are 16 bytes, span ids 8. `randomUUID` is not hex-shaped, so take the CSPRNG directly.
  const buffer = new Uint8Array(bytes)
  globalThis.crypto.getRandomValues(buffer)
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const turnKeyOf = (event: RuntimeTraceEvent): string | undefined =>
  event.promptMessageId ?? event.runId

const modelOf = (event: RuntimeTraceEvent): string | undefined =>
  event.contextUsage?.breakdown?.model ??
  event.terminalContextWindow?.contextWindow?.breakdown?.model

const tail = (text: string, limit = 160): string =>
  text.length > limit ? `${text.slice(0, limit)}…` : text

export const createRuntimeSpanTracker = (deps: RuntimeSpanTrackerDeps): RuntimeSpanTracker => {
  const now = deps.now ?? (() => Date.now())
  const nextId = deps.nextId ?? randomHex
  const turns = new Map<string, OpenTurn>()

  const closeTurn = (
    sessionId: string,
    turn: OpenTurn,
    endedAt: number,
    status: 'ok' | 'error',
    message?: string
  ): void => {
    deps.emit({
      traceId: turn.traceId,
      spanId: turn.spanId,
      name: 'acp.turn',
      kind: 'internal',
      startTimeMs: turn.startedAt,
      endTimeMs: endedAt,
      attributes: {
        'purescience.turn.tools': turn.toolCount
      },
      status,
      ...(message ? { statusMessage: tail(message) } : {})
    })
    turns.delete(sessionId)
  }

  const openTurn = (sessionId: string, turnKey: string, at: number): OpenTurn => {
    const turn: OpenTurn = {
      turnKey,
      traceId: nextId(16),
      spanId: nextId(8),
      startedAt: at,
      toolCount: 0,
      tools: new Map()
    }
    turns.set(sessionId, turn)
    return turn
  }

  const observe = (event: RuntimeTraceEvent): void => {
    const sessionId = event.sessionId
    const turnKey = turnKeyOf(event)
    if (!sessionId || !turnKey) return
    const at = event.timestamp

    let turn = turns.get(sessionId)
    if (turn && turn.turnKey !== turnKey) {
      // A new prompt started before the previous one reported its terminal event: close the old turn
      // as ok with the reason visible, otherwise its span would never be exported.
      closeTurn(sessionId, turn, at, 'ok', 'superseded by a newer prompt')
      turn = undefined
    }
    if (!turn) turn = openTurn(sessionId, turnKey, at)
    const reportedModel = modelOf(event)
    if (reportedModel && !turn.model) turn.model = reportedModel

    if (event.kind === 'tool' && event.toolCallId) {
      const status = event.status ?? 'pending'
      const open = turn.tools.get(event.toolCallId)
      if (!open) {
        turn.toolCount += 1
        turn.tools.set(event.toolCallId, {
          spanId: nextId(8),
          name: event.providerToolName ?? event.toolKind ?? 'tool',
          ...(event.toolKind ? { toolKind: event.toolKind } : {}),
          startedAt: at
        })
        return
      }
      if (!TERMINAL_TOOL_STATUSES.has(status)) return
      turn.tools.delete(event.toolCallId)
      deps.emit({
        traceId: turn.traceId,
        spanId: open.spanId,
        parentSpanId: turn.spanId,
        name: `tool.${open.name}`,
        kind: 'internal',
        startTimeMs: open.startedAt,
        endTimeMs: at,
        attributes: {
          'gen_ai.tool.name': open.name,
          ...(open.toolKind ? { 'purescience.tool.kind': open.toolKind } : {}),
          'purescience.tool.status': status,
          ...(typeof event.terminalExitCode === 'number'
            ? { 'purescience.tool.exit_code': event.terminalExitCode }
            : {})
        },
        status: status === 'completed' ? 'ok' : 'error'
      })
      return
    }

    if (event.kind === 'stop') {
      const usage = event.turnUsage
      const model = turn.model
      if (usage) {
        deps.emit({
          traceId: turn.traceId,
          spanId: nextId(8),
          parentSpanId: turn.spanId,
          name: model ? `gen_ai.chat ${model}` : 'gen_ai.chat',
          kind: 'client',
          startTimeMs: turn.startedAt,
          endTimeMs: at,
          attributes: {
            ...(model ? { 'gen_ai.request.model': model } : {}),
            'gen_ai.usage.input_tokens': usage.inputTokens,
            'gen_ai.usage.output_tokens': usage.outputTokens,
            ...(usage.cacheTokens !== undefined
              ? { 'gen_ai.usage.cached_tokens': usage.cacheTokens }
              : {}),
            ...(usage.turnCount !== undefined
              ? { 'purescience.model.requests': usage.turnCount }
              : {}),
            // Says what the window actually is: ACP reports whole-turn totals, not per-request timing.
            'purescience.model.span_basis': 'turn-usage'
          },
          status: 'ok'
        })
      }
      const stopReason = event.status ?? event.text
      closeTurn(sessionId, turn, at, 'ok', stopReason ? `stop: ${stopReason}` : undefined)
      return
    }

    if (event.kind === 'error' && event.title === PROMPT_FAILED_TITLE) {
      // Only a genuine prompt failure ends the turn as an error; ancillary session-scoped errors
      // (artifact cleanup, cancel timeout) are published on the same stream and do not.
      closeTurn(sessionId, turn, at, 'error', event.text ?? event.status ?? 'prompt failed')
    }
  }

  return {
    observe,
    forget: (sessionId) => {
      const turn = turns.get(sessionId)
      if (turn) closeTurn(sessionId, turn, now(), 'ok', 'session closed')
    },
    snapshot: () => ({
      openTurns: turns.size,
      openTools: Array.from(turns.values()).reduce((sum, turn) => sum + turn.tools.size, 0)
    })
  }
}
