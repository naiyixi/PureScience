import type {
  ActiveSession,
  ContentBlock,
  PromptResponse,
  SessionNotification
} from '@agentclientprotocol/sdk'

import { toAcpTurnTokenUsage } from '../../shared/acp'
import type { AgentFrameworkId } from '../../shared/settings'
import type { AcpBackendGenerationOwner } from './backend-generation-owner'
import { claudeCodeTurnAdapter } from './claude-turn-adapter'
import { createCodexTurnAdapter } from './codex-turn-adapter'
import { AcpOpenCodeTurnAdapter } from './opencode-turn-adapter'
import { fetchOpenCodeUsageSnapshot } from './opencode-turn-usage'
import { TurnSilenceAbortError } from './turn-silence-watchdog'
import type {
  AcpProviderTurnAdapter,
  AcpProviderTurnProbe,
  AcpProviderTurnResult
} from './provider-turn-adapter'

type ProviderPromptObservationStage = 'accepted' | 'begin' | 'cancel' | 'finalize' | 'observe'

type ProviderPromptExecutionInput = Readonly<{
  session: Pick<ActiveSession, 'sessionId' | 'prompt' | 'nextUpdate'>
  content: string | ContentBlock[]
  cwd: string
  frameworkId: AgentFrameworkId
  isCurrent: () => boolean
  /**
   * Aborted when the turn must end from outside the provider. A bare abort (user cancel, supersede,
   * teardown) keeps the wait below in flight — the cancellation path is pinned to waiting for the
   * provider's stop response. The silence watchdog's `TurnSilenceAbortError` settles it: without that,
   * a silent provider left `nextUpdate()` and `promptRequest` both pending forever (measured 2026-12-26:
   * a prompt started 15:41:50Z, the watchdog said `prompt turn went silent; stopping it` at 15:53:37Z,
   * and the turn did not finalize until the agent disconnected 34.9 h later — `ipc handler rejected
   * acp:send-prompt durationMs 125675141`).
   */
  signal: AbortSignal
  beforeDispatch: () => Promise<'active' | 'cancelled'>
  captureStop: () => boolean
  onAccepted: () => void
  routeNotification: (notification: SessionNotification) => void
  reportBestEffortFailure?: (stage: ProviderPromptObservationStage, error: unknown) => void
}>

type AcpProviderPromptExecutorOptions = Readonly<{
  backendGeneration: Pick<AcpBackendGenerationOwner, 'openCodeUsageApi'>
  opencodeUsageFetch?: typeof fetch
}>

type ProviderPromptOutcome =
  | Readonly<{ kind: 'not-dispatched' }>
  | Readonly<{ kind: 'superseded'; response: PromptResponse }>
  | Readonly<{ kind: 'stopped'; response: PromptResponse; facts: AcpProviderTurnResult }>

type ActiveObservation = Readonly<{
  token: symbol
  probe: AcpProviderTurnProbe
  report?: ProviderPromptExecutionInput['reportBestEffortFailure']
}>

const EMPTY_FACTS: AcpProviderTurnResult = Object.freeze({})
const NOOP_PROBE: AcpProviderTurnProbe = Object.freeze({
  finalize: () => EMPTY_FACTS,
  cancel: () => undefined
})

const reportBestEffort = (
  report: ProviderPromptExecutionInput['reportBestEffortFailure'],
  stage: ProviderPromptObservationStage,
  error: unknown
): void => {
  try {
    report?.(stage, error)
  } catch {
    // Diagnostics must not replace the provider outcome.
  }
}

const normalizeFacts = (
  response: PromptResponse,
  facts: AcpProviderTurnResult
): AcpProviderTurnResult => {
  const turnUsage = facts.turnUsage ?? toAcpTurnTokenUsage(response.usage)
  return Object.freeze({
    ...(turnUsage ? { turnUsage: Object.freeze({ ...turnUsage }) } : {}),
    ...(facts.modelTurnCount === undefined ? {} : { modelTurnCount: facts.modelTurnCount }),
    ...(facts.contextUsedTokens === undefined ? {} : { contextUsedTokens: facts.contextUsedTokens })
  })
}

class AcpProviderPromptExecutor {
  private readonly observations = new Map<string, ActiveObservation>()

  constructor(private readonly options: AcpProviderPromptExecutorOptions) {}

  observeProviderMessage(message: unknown): void {
    if (typeof message !== 'object' || message === null || Array.isArray(message)) return
    const providerSessionId = (message as { sessionId?: unknown }).sessionId
    if (typeof providerSessionId !== 'string') return
    const observation = this.observations.get(providerSessionId)
    if (!observation?.probe.observe) return
    try {
      observation.probe.observe(message)
    } catch (error) {
      reportBestEffort(observation.report, 'observe', error)
    }
  }

  async execute(input: ProviderPromptExecutionInput): Promise<ProviderPromptOutcome> {
    const providerSessionId = input.session.sessionId
    const token = Symbol(providerSessionId)
    const adapter = this.adapterFor(input.frameworkId)
    let probe = NOOP_PROBE
    try {
      probe = await adapter.begin({ providerSessionId, cwd: input.cwd })
    } catch (error) {
      reportBestEffort(input.reportBestEffortFailure, 'begin', error)
    }

    this.observations.set(providerSessionId, {
      token,
      probe,
      report: input.reportBestEffortFailure
    })
    let probeState: 'open' | 'cancelled' | 'finalized' = 'open'
    const releaseObservation = (): void => {
      if (this.observations.get(providerSessionId)?.token === token) {
        this.observations.delete(providerSessionId)
      }
    }
    const cancelProbe = async (): Promise<void> => {
      if (probeState !== 'open') return
      probeState = 'cancelled'
      releaseObservation()
      try {
        await probe.cancel()
      } catch (error) {
        reportBestEffort(input.reportBestEffortFailure, 'cancel', error)
      }
    }

    // A provider that goes silent can leave `nextUpdate()` and `promptRequest` both pending forever, so
    // the wait is raced with the turn's abort signal — but only the silence watchdog's named reason
    // (`TurnSilenceAbortError`) settles it. A bare abort (user cancel, supersede, teardown) still means
    // "keep waiting for the provider's stop response", which the cancellation path is pinned to.
    const signal = input.signal
    let detachAbort = (): void => undefined
    const aborted = new Promise<never>((_, reject) => {
      const settleIfSilentStop = (): boolean => {
        if (signal.reason instanceof TurnSilenceAbortError) {
          reject(signal.reason)
          return true
        }
        return false
      }
      if (signal.aborted) {
        settleIfSilentStop()
        return
      }
      const onAbort = (): void => {
        settleIfSilentStop()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      detachAbort = () => signal.removeEventListener('abort', onAbort)
    })
    // Nobody may be racing it any more when the abort fires after the turn already ended.
    aborted.catch(() => undefined)

    try {
      const dispatch = await input.beforeDispatch()
      if (dispatch === 'cancelled' || !input.isCurrent()) {
        await cancelProbe()
        return Object.freeze({ kind: 'not-dispatched' })
      }
      if (signal.aborted && signal.reason instanceof TurnSilenceAbortError) throw signal.reason

      let promptRequest: Promise<unknown>
      try {
        promptRequest = input.session.prompt(input.content)
      } catch (error) {
        await cancelProbe()
        throw error
      }
      const promptFailure = promptRequest.then(
        () => new Promise<never>(() => undefined),
        (error) => Object.freeze({ kind: 'provider-rejection' as const, error })
      )
      let accepted = false

      for (;;) {
        const message = await Promise.race([input.session.nextUpdate(), promptFailure, aborted])
        if (message.kind === 'provider-rejection') throw message.error

        if (!input.isCurrent()) {
          if (message.kind !== 'stop') continue
          await cancelProbe()
          return Object.freeze({ kind: 'superseded', response: message.response })
        }

        if (!accepted) {
          accepted = true
          try {
            input.onAccepted()
          } catch (error) {
            reportBestEffort(input.reportBestEffortFailure, 'accepted', error)
          }
        }
        if (message.kind !== 'stop') {
          input.routeNotification(message.notification)
          continue
        }
        if (!input.captureStop()) {
          await cancelProbe()
          return Object.freeze({ kind: 'superseded', response: message.response })
        }

        probeState = 'finalized'
        releaseObservation()
        let facts = EMPTY_FACTS
        try {
          facts = await probe.finalize({ response: message.response })
        } catch (error) {
          reportBestEffort(input.reportBestEffortFailure, 'finalize', error)
        }
        return Object.freeze({
          kind: 'stopped',
          response: message.response,
          facts: normalizeFacts(message.response, facts)
        })
      }
    } finally {
      detachAbort()
      await cancelProbe()
      releaseObservation()
    }
  }

  private adapterFor(frameworkId: AgentFrameworkId): AcpProviderTurnAdapter {
    if (frameworkId === 'claude-code') return claudeCodeTurnAdapter
    if (frameworkId === 'codex') return createCodexTurnAdapter()

    // Capture one generation's immutable API before adapter.begin awaits. Re-reading the owner for
    // the final snapshot could mix credentials or lose usage after a generation switch.
    const usageApi = this.options.backendGeneration.openCodeUsageApi()
    return new AcpOpenCodeTurnAdapter((providerSessionId, cwd) =>
      usageApi
        ? fetchOpenCodeUsageSnapshot(
            usageApi,
            providerSessionId,
            cwd,
            this.options.opencodeUsageFetch
          )
        : Promise.resolve(undefined)
    )
  }
}

export { AcpProviderPromptExecutor }
export type { ProviderPromptExecutionInput, ProviderPromptObservationStage, ProviderPromptOutcome }
