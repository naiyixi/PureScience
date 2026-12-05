import type { AcpRuntimeEvent } from '../../shared/acp'
import { isCancellation, type CancellationToken } from '../agent-runtime/cancellation'
import { describeFailure } from '../agent-runtime/errors'
import type { TurnEvent } from '../agent-runtime/types'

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
}

export type BuiltinTurnPublish = (event: Omit<AcpRuntimeEvent, 'id' | 'timestamp'>) => void

export type BuiltinTurnInput = {
  sessionId: string
  promptText: string
  agent: BuiltinTurnAgent
  publish: BuiltinTurnPublish
  // Optional so a caller that has not got a stop control wired (tests, one-shot runs) keeps the old shape.
  token?: CancellationToken
}

export type BuiltinTurnResult = {
  stopReason: 'end_turn' | 'cancelled'
  text: string
  toolCalls: number
  failure?: string
}

// Tool results are shown to the reader, not archived: the transcript keeps the tool's name and status, and
// a bounded excerpt of what it returned.
const TOOL_OUTPUT_EXCERPT = 4_000

export const runBuiltinTurn = async ({
  sessionId,
  promptText,
  agent,
  publish,
  token
}: BuiltinTurnInput): Promise<BuiltinTurnResult> => {
  let text = ''
  let toolCalls = 0
  let failure: string | undefined
  let stopReason: BuiltinTurnResult['stopReason'] = 'end_turn'
  const started = new Map<string, string>()

  const handle = (event: TurnEvent): void => {
    switch (event.kind) {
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
      case 'tool-started':
        toolCalls += 1
        started.set(event.call.id, event.call.name)
        publish({
          kind: 'tool',
          level: 'info',
          sessionId,
          toolCallId: event.call.id,
          title: event.call.name,
          providerToolName: 'purebio',
          toolKind: 'other',
          status: 'in_progress',
          rawInput: event.call.arguments
        })
        break
      case 'tool-finished': {
        const name = started.get(event.result.callId) ?? event.result.name
        publish({
          kind: 'tool',
          level: event.result.ok ? 'info' : 'warning',
          sessionId,
          toolCallId: event.result.callId,
          title: name,
          providerToolName: 'purebio',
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
          title: 'Context compacted',
          text: event.reason
        })
        break
      case 'failure':
        failure = event.failure.message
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
      failure = shape.message
      publish({
        kind: 'error',
        level: 'error',
        sessionId,
        title: 'Prompt failed',
        text: shape.message,
        ...(shape.kind === 'provider' ? { providerError: true } : {})
      })
    }
  }

  return {
    stopReason,
    text,
    toolCalls,
    ...(failure === undefined ? {} : { failure })
  }
}
