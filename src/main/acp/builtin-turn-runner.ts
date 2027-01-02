import type { AcpRuntimeEvent, AcpToolStepTokens, AcpTurnTokenUsage } from '../../shared/acp'
import { isCancellation, type CancellationToken } from '../agent-runtime/cancellation'
import type { AgentFailureShape } from '../agent-runtime/errors'
import { describeFailure } from '../agent-runtime/errors'
import type { TurnEvent } from '../agent-runtime/types'
import {
  formatDeliverySelfCheckLine,
  type DeliverySelfCheckFinding
} from '../../shared/delivery-self-check'
import type { VisionCritique } from '../vision/vision-critic'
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
  // Releases everything the agent holds open (bridges, RPC tokens, stdio children). Called once by the
  // runner after the last pass of the turn — the S6.1 self-heal and S6.2 vision passes re-run `run` on
  // the same agent and still need those bridges. Absent ⇒ nothing to release (tests, one-shot agents).
  close?: () => Promise<void>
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
  // Bounded self-heal (S6.1): when the check reports findings, the agent is given up to this many extra
  // rounds with the findings spelled out — produce the missing file / verify the citation, or drop the
  // claim and say `not reported`. 0 (the default) keeps the PB-5 behaviour: report the findings only.
  maxDeliveryHealRounds?: number
  // Visual Critic (S6.2): asked once per chart image a pass produced (paths named by the notebook
  // bridge placeholder). `defect` is fed back as one more bounded pass; `unavailable` is only logged —
  // a reviewer that could not answer must not be turned into a demand on the agent.
  chartCritique?: (imagePath: string) => Promise<VisionCritique>
  // S6.2 second source of chart images: real turns usually save the chart through the artifact channel
  // (write_artifact_file), so no `saved at` marker ever reaches the tool text. The runtime hands in a
  // lister of image files that appeared under this session's artifacts since a timestamp.
  listTurnImages?: (sinceMs: number) => Promise<string[]>
  maxVisionCriticRounds?: number
}

export type BuiltinTurnResult = {
  stopReason: 'end_turn' | 'cancelled'
  text: string
  toolCalls: number
  failure?: string
  // Deterministic pre-delivery findings (unverified citations / missing artifacts), when any.
  deliveryFindings?: DeliverySelfCheckFinding[]
  // How many self-heal rounds were run before delivery (S6.1). Absent when none were needed/allowed.
  deliveryHealRounds?: number
  // How many charts the Visual Critic actually reviewed this turn, and how many rounds its defects cost.
  visionCritique?: { reviewed: number; defects: number; rounds: number }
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
  deliveryCheck,
  maxDeliveryHealRounds = 0,
  chartCritique,
  listTurnImages,
  maxVisionCriticRounds = 0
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

  // One agent pass: the prompt, its tool loop, and its error handling. Called again for each bounded
  // self-heal round, with the findings spelled out as the next prompt (S6.1).
  const runPass = async (input: string): Promise<void> => {
    try {
      for await (const event of agent.run(input, token ? { token } : {})) {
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
  }

  // The self-heal instruction: every finding by name, and the two honest ways out — produce/verify it, or
  // remove the claim and say so. Kept as one constant sentence frame so the agent sees the same shape
  // however many rounds it gets.
  const healPrompt = (findings: DeliverySelfCheckFinding[]): string =>
    [
      'Delivery self-check found problems in your report:',
      ...findings.map((finding) => `- ${formatDeliverySelfCheckLine(finding)}`),
      'Fix each one now: either produce the missing file with your tools (and state the path you actually wrote), or verify the citation through a tool that returns it, or remove the unsupported claim from the report and write "not reported" for it. Then give the corrected final report.'
    ].join('\n')

  // The chart critic instruction (S6.2): what the reviewer saw and what to do about it.
  const chartPrompt = (defects: Array<{ path: string; issues: string[] }>): string =>
    [
      'Visual review of the chart images produced in this turn found hard defects:',
      ...defects.flatMap((entry) => [
        `- ${entry.path}`,
        ...entry.issues.map((issue) => `  - ${issue}`)
      ]),
      'Fix the plotting code, re-run the cell that draws it so the image is actually redrawn, then give the corrected final report.'
    ].join('\n')

  // The notebook bridge names each image it saved in the tool result text
  // (`[image/png: N base64 chars omitted; …; saved at /path]`); this reads those paths back.
  const SAVED_IMAGE = /saved at ([^\]]+\.(?:png|jpe?g|webp))\]/g

  // PB-5 deterministic delivery self-check, now as a bounded loop (S6.1), with the Visual Critic
  // (S6.2) riding the same loop: after a pass whose report passes the self-check, the charts it
  // produced are reviewed; defects buy at most `maxVisionCriticRounds` more passes. Findings are
  // always judged on the LAST pass's report — that is the deliverable (and exactly what the reviewer
  // re-checks from the persisted turn), while earlier passes stay in the transcript.
  let deliveryFindings: DeliverySelfCheckFinding[] = []
  let healRounds = 0
  let visionRounds = 0
  let visionReviewed = 0
  let visionDefects = 0
  const reviewedImages = new Set<string>()
  let passPrompt = promptText
  try {
    for (;;) {
      const passStart = text.length
      const toolStart = toolRecords.length
      const passStartedAt = Date.now()
      await runPass(passPrompt)
      const passText = text.slice(passStart)
      const passTools = toolRecords.slice(toolStart).join('\n')
      // Read through a function: TypeScript narrows a `let` compared directly to its initial literal.
      const wasCancelled = (): boolean => stopReason === 'cancelled'
      if (
        (deliveryCheck === undefined && chartCritique === undefined) ||
        failure !== undefined ||
        wasCancelled()
      ) {
        break
      }

      if (deliveryCheck !== undefined) {
        try {
          deliveryFindings = await deliveryCheck({
            reportText: passText,
            toolText: toolRecords.join('\n')
          })
        } catch (error) {
          log.warn('delivery self-check failed', {
            sessionId,
            detail: error instanceof Error ? error.message : String(error)
          })
          break
        }
      }
      if (deliveryFindings.length > 0) {
        log.warn('delivery self-check findings', {
          sessionId,
          round: healRounds,
          findings: deliveryFindings.map((finding) => formatDeliverySelfCheckLine(finding))
        })
        if (healRounds >= maxDeliveryHealRounds) break
        healRounds += 1
        passPrompt = healPrompt(deliveryFindings)
        // Published as the user-role message it is: the transcript must show what the agent was told to fix,
        // otherwise a reader sees it answer a request nobody made.
        publish({
          kind: 'message',
          level: 'info',
          sessionId,
          role: 'user',
          text: passPrompt
        })
        continue
      }

      if (chartCritique === undefined) break
      const markedImages = Array.from(passTools.matchAll(SAVED_IMAGE), (m) => m[1]!)
      let artifactImages: string[] = []
      if (listTurnImages !== undefined) {
        try {
          artifactImages = await listTurnImages(passStartedAt)
        } catch (error) {
          log.warn('chart critic image listing failed', {
            sessionId,
            detail: error instanceof Error ? error.message : String(error)
          })
        }
      }
      const fresh = Array.from(new Set([...markedImages, ...artifactImages]))
        .filter((imagePath) => !reviewedImages.has(imagePath))
        .slice(0, 2)
      if (fresh.length === 0) {
        log.info('chart critic idle: no new chart images in this pass', {
          sessionId,
          marked: markedImages.length,
          artifacts: artifactImages.length
        })
        break
      }
      const defects: Array<{ path: string; issues: string[] }> = []
      for (const imagePath of fresh) {
        reviewedImages.add(imagePath)
        visionReviewed += 1
        let critique: VisionCritique
        try {
          critique = await chartCritique(imagePath)
        } catch (error) {
          log.warn('chart critic failed', {
            sessionId,
            imagePath,
            detail: error instanceof Error ? error.message : String(error)
          })
          continue
        }
        log.info('chart critic reviewed chart', {
          sessionId,
          imagePath,
          status: critique.status,
          issues: critique.issues.length
        })
        if (critique.status === 'defect') {
          defects.push({ path: imagePath, issues: critique.issues })
          visionDefects += 1
        } else if (critique.status === 'unavailable') {
          log.warn('chart critic unavailable', { sessionId, imagePath, detail: critique.detail })
        }
      }
      if (defects.length === 0 || visionRounds >= maxVisionCriticRounds) break
      visionRounds += 1
      passPrompt = chartPrompt(defects)
      publish({
        kind: 'message',
        level: 'info',
        sessionId,
        role: 'user',
        text: passPrompt
      })
    }
  } finally {
    // One close for the whole turn: every self-heal / vision pass has finished (or the turn threw) by the
    // time we get here, so nothing that still needs the notebook RPC token can find it revoked.
    try {
      await agent.close?.()
    } catch (error) {
      log.warn('builtin agent close failed', {
        sessionId,
        detail: error instanceof Error ? error.message : String(error)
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
    ...(healRounds > 0 ? { deliveryHealRounds: healRounds } : {}),
    ...(visionReviewed > 0
      ? {
          visionCritique: { reviewed: visionReviewed, defects: visionDefects, rounds: visionRounds }
        }
      : {}),
    ...(totals === undefined ? {} : { turnUsage: totals })
  }
}
