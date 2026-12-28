import type { AcpRuntimeEvent, AcpToolStepTokens, AcpTurnTokenUsage } from '../../shared/acp'
import { isCancellation, type CancellationToken } from '../agent-runtime/cancellation'
import type { AgentFailureShape } from '../agent-runtime/errors'
import { describeFailure } from '../agent-runtime/errors'
import type { TurnEvent } from '../agent-runtime/types'
import {
  formatDeliverySelfCheckLine,
  type DeliverySelfCheckFinding
} from '../../shared/delivery-self-check'
import { createLogger } from '../logger'

const log = createLogger('builtin-turn-runner')

// A PureBio-agent turn, published as the same events the ACP runtime publishes.
//
// The renderer does not know which runtime produced a message; it renders `message` and `tool` events.
// That is the seam this module sits on: the built-in runtime speaks the app's event language instead of
// growing a second UI path that would drift from the first.
//
// What is deliberately absent: permission prompts. A built-in turn only runs when the session's permission
// profile already allows the work (the caller decides that before building the agent), because inventing a
// second approval flow here would be an approval flow nobody reviewed.

export type BuiltinTurnAgent = {
  // The token is how a stop reaches a provider stream that is half-way through a reply. An agent that
  // ignores it still runs, but a cancel then only takes effect when the generator finishes on its own —
  // which is the pre-existing behaviour this seam exists to end.
  run(input: string, options?: { token?: CancellationToken }): AsyncGenerator<TurnEvent>
  // Who will answer this turn, as the composition resolved it when it built the agent. Recorded with
  // the turn's totals so a later reader can say which model spent them; without it the usage panel can
  // only show a session-wide total and has to guess the model from whatever the settings say today.
  usageAttribution?: { provider: string; model: string }
}

export type BuiltinTurnPublish = (event: Omit<AcpRuntimeEvent, 'id' | 'timestamp'>) => void

export type BuiltinTurnInput = {
  sessionId: string
  promptText: string
  agent: BuiltinTurnAgent
  publish: BuiltinTurnPublish
  // Optional so a caller that has not got a stop control wired (tests, one-shot runs) keeps the old shape.
  token?: CancellationToken
  // Deterministic delivery self-check (PB-5): given the final report text and this turn's tool records,
  // report unverified citations and missing artifacts. Absent ⇒ the check is skipped.
  deliveryCheck?: (input: {
    reportText: string
    toolText: string
  }) => Promise<DeliverySelfCheckFinding[]>
}

export type BuiltinTurnResult = {
  stopReason: 'end_turn' | 'cancelled'
  text: string
  toolCalls: number
  failure?: string
  // Deterministic pre-delivery findings (unverified citations / missing artifacts), when any.
  deliveryFindings?: DeliverySelfCheckFinding[]
  // Whole-turn token totals, when the provider actually reported them. Absent is "unknown", never zero:
  // the reader's usage line prints "unavailable" for an absent report, and a zero would read as free.
  turnUsage?: AcpTurnTokenUsage
}

// Tool results are shown to the reader, not archived: the transcript keeps the tool's name and status, and
// a bounded excerpt of what it returned.
const TOOL_OUTPUT_EXCERPT = 4_000

// A failure sentence carries the provider's own words, not only its verdict. The runtime already captured
// the vendor's error body in `detail` (a 400 from DeepSeek says which field it rejected); this seam used
// to publish and persist only `shape.message`, so the 6M0J run of 2026-12-27 left the reader with
// "PureBio-agent answered HTTP 400" and nothing to act on. Bounded and whitespace-folded so a long HTML
// error page cannot flood the transcript.
const MAX_FAILURE_DETAIL = 400
const failureText = (shape: AgentFailureShape): string => {
  const detail = (shape.detail ?? '').replace(/\s+/g, ' ').trim()
  if (detail === '') return shape.message
  const bounded =
    detail.length > MAX_FAILURE_DETAIL ? `${detail.slice(0, MAX_FAILURE_DETAIL)}…` : detail
  return `${shape.message} — ${bounded}`
}

export const runBuiltinTurn = async ({
  sessionId,
  promptText,
  agent,
  publish,
  token,
  deliveryCheck
}: BuiltinTurnInput): Promise<BuiltinTurnResult> => {
  let text = ''
  let toolCalls = 0
  // Tool arguments + outputs of this turn, kept only for the delivery self-check's citation corpus.
  const toolRecords: string[] = []
  let failure: string | undefined
  let stopReason: BuiltinTurnResult['stopReason'] = 'end_turn'
  const started = new Map<string, string>()
  // Usage arrives once per model step, so a turn with two tool rounds reports two samples; the reader sees
  // one line per message, which is the sum. `reported` counts the fields a vendor actually sent: a vendor
  // that never sends input tokens must not produce `inputTokens: 0`.
  const usage = {
    samples: 0,
    input: 0,
    output: 0,
    cached: 0,
    reportedInput: false,
    reportedOutput: false
  }
  // Usage of the model step whose calls are being published now. A new turn resets it: a step that
  // reports nothing must not inherit the previous step's numbers just because it came second.
  let stepUsage:
    { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number } | undefined
  const recordUsage = (sample: {
    inputTokens?: number
    outputTokens?: number
    cachedInputTokens?: number
  }): void => {
    usage.samples += 1
    if (sample.inputTokens !== undefined) {
      usage.input += sample.inputTokens
      usage.reportedInput = true
    }
    if (sample.outputTokens !== undefined) {
      usage.output += sample.outputTokens
      usage.reportedOutput = true
    }
    if (sample.cachedInputTokens !== undefined) usage.cached += sample.cachedInputTokens
  }
  const turnUsage = (): AcpTurnTokenUsage | undefined => {
    // Both halves are required for a per-message total to mean anything: reporting `0 in / 45 out` for a
    // vendor that only sends completion tokens would be a fabricated half-truth.
    if (!usage.reportedInput || !usage.reportedOutput) return undefined
    return {
      inputTokens: usage.input,
      cacheTokens: usage.cached,
      outputTokens: usage.output,
      turnCount: usage.samples,
      ...(agent.usageAttribution
        ? {
            provider: agent.usageAttribution.provider,
            model: agent.usageAttribution.model
          }
        : {})
    }
  }

  // The step's reported totals, for the calls it proposed. Same both-halves rule as the turn total:
  // a vendor that sent only one half reports unknown, not a zero next to a real number.
  const stepTokens = (stepCalls: number): AcpToolStepTokens | undefined => {
    if (stepUsage?.inputTokens === undefined || stepUsage.outputTokens === undefined)
      return undefined
    return {
      inputTokens: stepUsage.inputTokens,
      outputTokens: stepUsage.outputTokens,
      ...(stepUsage.cachedInputTokens === undefined
        ? {}
        : { cacheTokens: stepUsage.cachedInputTokens }),
      stepCalls
    }
  }

  const handle = (event: TurnEvent): void => {
    switch (event.kind) {
      case 'turn-started':
        stepUsage = undefined
        break
      case 'text-delta':
        text += event.text
        publish({
          kind: 'message',
          level: 'info',
          sessionId,
          role: 'assistant',
          text: event.text
        })
        break
      case 'tool-started': {
        toolCalls += 1
        toolRecords.push(`[call ${event.call.name}] ${JSON.stringify(event.call.arguments)}`)
        started.set(event.call.id, event.call.name)
        const attributed = stepTokens(event.stepCalls)
        publish({
          kind: 'tool',
          level: 'info',
          sessionId,
          toolCallId: event.call.id,
          title: event.call.name,
          // `providerToolName` is the provider's own tool name. This used to be the runtime's family
          // label (`purebio`), which is what turned every built-in call into one row in the tool-usage
          // table (`toolActivityName` groups by this field first) and one `byTool` bucket in the audit
          // record sheet, whatever tool actually ran.
          providerToolName: event.call.name,
          // Published on the started event only: the finished event carries the outcome, and the
          // renderer merges so the attribution survives to the row that gets persisted.
          ...(attributed ? { toolStepTokens: attributed } : {}),
          toolKind: 'other',
          status: 'in_progress',
          rawInput: event.call.arguments
        })
        break
      }
      case 'tool-finished': {
        toolRecords.push(`[result ${event.result.name}] ${event.result.text}`)
        const name = started.get(event.result.callId) ?? event.result.name
        publish({
          kind: 'tool',
          level: event.result.ok ? 'info' : 'warning',
          sessionId,
          toolCallId: event.result.callId,
          title: name,
          providerToolName: name,
          toolKind: 'other',
          status: event.result.ok ? 'completed' : 'failed',
          rawOutput: event.result.text.slice(0, TOOL_OUTPUT_EXCERPT)
        })
        break
      }
      case 'compacted':
        publish({
          kind: 'compaction',
          level: 'info',
          sessionId,
          // A built-in compaction happens synchronously inside the turn, so it is published already
          // finished. Sending `in_progress` would clear the active run and flip the session to idle
          // while the turn is still running. The reason lets the renderer date the event the same way
          // it dates a native compaction.
          status: 'completed',
          compactionReason: 'automatic',
          title: 'Context compacted',
          text: event.reason
        })
        break
      case 'failure':
        failure = failureText(event.failure)
        publish({
          kind: 'error',
          level: 'error',
          sessionId,
          title: 'Prompt failed',
          text: failure,
          ...(event.failure.kind === 'provider' ? { providerError: true } : {})
        })
        break
      case 'cancelled':
        stopReason = 'cancelled'
        break
      case 'provider-retry':
        // Observable but not a transcript message: the retry delta already reached the runtime's event
        // stream, so the turn is not silently hanging. Logged with the delay for post-hoc reads.
        log.info('provider retry scheduled', {
          sessionId,
          attempt: event.attempt,
          delayMs: event.delayMs,
          reason: event.reason
        })
        break
      case 'usage':
        // Recorded, not published: the reader's usage line is bound to the message when the turn stops, so
        // publishing a per-step chunk would render several lines for one answer. Kept aside for the step's
        // tool events, which is where the per-tool attribution reads it from.
        recordUsage(event.usage)
        stepUsage = event.usage
        break
      default:
        break
    }
  }

  try {
    for await (const event of agent.run(promptText, token ? { token } : {})) {
      handle(event)
    }
  } catch (error) {
    // An agent that throws has to end the turn too. Without this the caller's `await sendPrompt` rejects
    // and no `stop` event is ever published, so the renderer keeps the session "running" forever — the
    // same shape the stop event was added to fix. A cancellation is a decision, not a failure.
    if (isCancellation(error)) {
      stopReason = 'cancelled'
    } else {
      const shape = describeFailure(error)
      failure = failureText(shape)
      publish({
        kind: 'error',
        level: 'error',
        sessionId,
        title: 'Prompt failed',
        text: failure,
        ...(shape.kind === 'provider' ? { providerError: true } : {})
      })
    }
  }

  // PB-5 deterministic delivery self-check. Logged here and returned on the result; the reviewer
  // recomputes the same findings from the persisted turn when it builds its prompt (delivery-precheck.ts).
  let deliveryFindings: DeliverySelfCheckFinding[] = []
  if (deliveryCheck !== undefined && failure === undefined) {
    try {
      deliveryFindings = await deliveryCheck({
        reportText: text,
        toolText: toolRecords.join('\n')
      })
    } catch (error) {
      log.warn('delivery self-check failed', {
        sessionId,
        detail: error instanceof Error ? error.message : String(error)
      })
    }
    if (deliveryFindings.length > 0) {
      log.warn('delivery self-check findings', {
        sessionId,
        findings: deliveryFindings.map((finding) => formatDeliverySelfCheckLine(finding))
      })
    }
  }

  const totals = turnUsage()
  return {
    stopReason,
    text,
    toolCalls,
    ...(failure === undefined ? {} : { failure }),
    ...(deliveryFindings.length > 0 ? { deliveryFindings } : {}),
    ...(totals === undefined ? {} : { turnUsage: totals })
  }
}
