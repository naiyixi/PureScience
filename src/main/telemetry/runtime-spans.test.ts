import { describe, expect, it } from 'vitest'

import type { TelemetrySpan } from './otlp-exporter'
import { createRuntimeSpanTracker, type RuntimeTraceEvent } from './runtime-spans'

const ids = (): ((bytes: number) => string) => {
  let counter = 0
  return (bytes) => {
    counter += 1
    return counter.toString(16).padStart(bytes * 2, '0')
  }
}

const harness = (
  now = 1_000
): { spans: TelemetrySpan[]; tracker: ReturnType<typeof createRuntimeSpanTracker> } => {
  const spans: TelemetrySpan[] = []
  const tracker = createRuntimeSpanTracker({
    emit: (span) => spans.push(span),
    now: () => now,
    nextId: ids()
  })
  return { spans, tracker }
}

const turn = (overrides: Partial<RuntimeTraceEvent> = {}): RuntimeTraceEvent => ({
  kind: 'message',
  timestamp: 1_000,
  sessionId: 'session-1',
  promptMessageId: 'prompt-1',
  ...overrides
})

describe('runtime span tracker', () => {
  it('emits one turn span from the first scoped event to the stop event', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(turn({ kind: 'stop', timestamp: 1_700, status: 'end_turn' }))
    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      name: 'acp.turn',
      kind: 'internal',
      startTimeMs: 1_000,
      endTimeMs: 1_700,
      status: 'ok',
      statusMessage: 'stop: end_turn'
    })
    expect(spans[0].traceId).toHaveLength(32)
    expect(spans[0].spanId).toHaveLength(16)
  })

  it('pairs a tool call by id and keeps intermediate updates from splitting it', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Bash',
        toolKind: 'execute',
        status: 'pending',
        timestamp: 1_100
      })
    )
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Bash',
        status: 'in_progress',
        timestamp: 1_200
      })
    )
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Bash',
        status: 'completed',
        terminalExitCode: 0,
        timestamp: 1_400
      })
    )
    tracker.observe(turn({ kind: 'stop', timestamp: 1_500, status: 'end_turn' }))
    const turnSpan = spans.find((span) => span.name === 'acp.turn')
    const tool = spans.find((span) => span.name === 'tool.Bash')
    expect(tool).toMatchObject({
      kind: 'internal',
      startTimeMs: 1_100,
      endTimeMs: 1_400,
      status: 'ok'
    })
    expect(tool?.attributes).toMatchObject({
      'gen_ai.tool.name': 'Bash',
      'purescience.tool.kind': 'execute',
      'purescience.tool.status': 'completed',
      'purescience.tool.exit_code': 0
    })
    expect(tool?.parentSpanId).toBe(turnSpan?.spanId)
    expect(tool?.traceId).toBe(turnSpan?.traceId)
    // The count describes the turn (1), not the tools still open (0) — it must not shrink as calls finish.
    expect(turnSpan?.attributes['purescience.turn.tools']).toBe(1)
  })

  it('marks a failed tool as an error span', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Read',
        status: 'in_progress',
        timestamp: 1_100
      })
    )
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Read',
        status: 'failed',
        timestamp: 1_200
      })
    )
    const tool = spans.find((span) => span.name === 'tool.Read')
    expect(tool?.status).toBe('error')
  })

  it('emits a model span carrying the usage totals and says its window is the turn', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn({ contextUsage: { breakdown: { model: 'claude-sonnet-4' } } }))
    tracker.observe(
      turn({
        kind: 'stop',
        timestamp: 2_000,
        status: 'end_turn',
        turnUsage: { inputTokens: 1_234, outputTokens: 56, cacheTokens: 1_000, turnCount: 3 }
      })
    )
    const model = spans.find((span) => span.kind === 'client')
    expect(model).toMatchObject({
      name: 'gen_ai.chat claude-sonnet-4',
      startTimeMs: 1_000,
      endTimeMs: 2_000,
      status: 'ok'
    })
    expect(model?.attributes).toMatchObject({
      'gen_ai.request.model': 'claude-sonnet-4',
      'gen_ai.usage.input_tokens': 1_234,
      'gen_ai.usage.output_tokens': 56,
      'gen_ai.usage.cached_tokens': 1_000,
      'purescience.model.requests': 3,
      'purescience.model.span_basis': 'turn-usage'
    })
  })

  it('reads the model from the terminal context window when no earlier event carried it', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(
      turn({
        kind: 'stop',
        timestamp: 1_700,
        status: 'end_turn',
        terminalContextWindow: { contextWindow: { breakdown: { model: 'gpt-5-codex' } } },
        turnUsage: { inputTokens: 10, outputTokens: 2 }
      })
    )
    const model = spans.find((span) => span.kind === 'client')
    expect(model?.name).toBe('gen_ai.chat gpt-5-codex')
    expect(model?.attributes['gen_ai.request.model']).toBe('gpt-5-codex')
  })

  it('does not invent a model span when the adapter reports no usage', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(turn({ kind: 'stop', timestamp: 1_500 }))
    expect(spans.some((span) => span.kind === 'client')).toBe(false)
  })

  it('ends the turn as an error only for a genuine prompt failure', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(
      turn({
        kind: 'error',
        level: 'error',
        title: 'Artifact cleanup failed',
        text: 'ENOENT',
        timestamp: 1_200
      })
    )
    expect(spans).toHaveLength(0)
    tracker.observe(
      turn({
        kind: 'error',
        level: 'error',
        title: 'Prompt failed',
        text: 'provider said no',
        timestamp: 1_300
      })
    )
    expect(spans).toHaveLength(1)
    expect(spans[0].status).toBe('error')
    expect(spans[0].statusMessage).toContain('provider said no')
  })

  it('closes a superseded turn instead of leaking an unterminated span', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn())
    tracker.observe(turn({ promptMessageId: 'prompt-2', timestamp: 1_900 }))
    expect(spans).toHaveLength(1)
    expect(spans[0].statusMessage).toBe('superseded by a newer prompt')
    expect(tracker.snapshot().openTurns).toBe(1)
  })

  it('skips events that cannot be attributed to a turn', () => {
    const { spans, tracker } = harness()
    tracker.observe({ kind: 'message', timestamp: 1_000, sessionId: 'session-1' })
    tracker.observe({ kind: 'message', timestamp: 1_000, promptMessageId: 'prompt-1' })
    expect(spans).toHaveLength(0)
    expect(tracker.snapshot().openTurns).toBe(0)
  })

  it('closes the open turn when the session goes away', () => {
    const { spans, tracker } = harness(3_000)
    tracker.observe(turn())
    tracker.forget('session-1')
    expect(spans).toHaveLength(1)
    expect(spans[0].endTimeMs).toBe(3_000)
    expect(tracker.snapshot().openTurns).toBe(0)
  })

  it('never copies prompt or tool payload text into a span', () => {
    const { spans, tracker } = harness()
    tracker.observe(turn({ text: 'my patient CSV is at /secret/path.csv' }))
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Read',
        status: 'in_progress',
        text: 'reading /secret/path.csv',
        timestamp: 1_100
      })
    )
    tracker.observe(
      turn({
        kind: 'tool',
        toolCallId: 't1',
        providerToolName: 'Read',
        status: 'completed',
        timestamp: 1_200
      })
    )
    const serialised = JSON.stringify(spans)
    expect(serialised).not.toContain('/secret/path.csv')
    expect(serialised).not.toContain('my patient CSV')
  })
})
