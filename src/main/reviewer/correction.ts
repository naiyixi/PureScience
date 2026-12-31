// Auditor correction: after a review with warn/fail findings completes,
// injects one [Auditor] message into the main session.
//
// Phase 3: correction.ts no longer hardcodes unaddressed resolutions.
// The fix loop in orchestrator.ts drives re-review and sets resolutions from those results.

import type { ReviewerAcpRuntime } from './acp-runtime'
import { createLogger } from '../logger'
import type { AcpPromptRequest } from '../../shared/acp'
import type { ReviewCheck } from '../../shared/reviewer'
import { classifyFindingCategory, isMustCloseCheck } from './finding-severity'

const log = createLogger('reviewer:correction')

// Builds the [Auditor] message body per design.md §6:
//
//   [Auditor] A fresh-context reviewer traced your work and found N issues:
//     1. [fail] "<claim>"  — <evidence>
//     2. [warn] ...
//   Acknowledge in one line and make the fix (or rebut in one line if a finding is wrong). Don't restate or narrate your evaluation.
export const buildAuditorMessage = (checks: ReviewCheck[]): string => {
  const n = checks.length
  const issueWord = n === 1 ? 'issue' : 'issues'
  const header = `[Auditor] A fresh-context reviewer traced your work and found ${n} ${issueWord}:`

  const lines = checks.map((c, i) => {
    const num = i + 1
    return `  ${num}. [${c.status}] "${c.claim}"  — ${c.evidence}`
  })

  const footer =
    "Acknowledge in one line and make the fix (or rebut in one line if a finding is wrong). Don't restate or narrate your evaluation."

  // PB-5: substance findings (fact / numeric / unit / citation / statistical definition) must not be left
  // unanswered. The reply has to either fix them (and the re-review has to pass) or rebut them with the
  // original source — the fix loop's disposition notes say when neither happened.
  const substance = checks.filter((check) => isMustCloseCheck(check))
  const substanceLines =
    substance.length === 0
      ? []
      : [
          '',
          `For the ${substance.length} substance finding(s) above (${substance
            .map((check) => classifyFindingCategory(check))
            .join(', ')}), you must do ONE of the following in this reply:`,
          '  a) fix the artifact or report and state what changed, or',
          '  b) rebut it explicitly with the original source (PMID / DOI / URL / file:line) and the quoted sentence.',
          'Do not leave a substance finding unanswered.'
        ]

  return [header, ...lines, footer, ...substanceLines].join('\n')
}

// Why a correction prompt never reached the main session. Named rather than collapsed into one message:
// `session-busy` means another turn was already streaming in this session (retriable in principle),
// `provenance-failed` means the message could not be attributed, and `send-failed` is the residual case.
// Measured on the real machine (2026-11-09): 19 `An ACP prompt is already running for this session`
// failures were reported as "The correction prompt failed." — the user could not tell a collision from a
// broken provider, and neither could the next investigation.
export type CorrectionFailureReason = 'session-busy' | 'provenance-failed' | 'send-failed'

const SESSION_BUSY_ERROR = 'already running for this session'

export const classifyCorrectionFailure = (message: string): CorrectionFailureReason =>
  message.includes(SESSION_BUSY_ERROR) ? 'session-busy' : 'send-failed'

// The review starts when the turn's text is persisted, which can be before that turn has left the wire. A
// correction sent in that window answers `An ACP prompt is already running for this session`, and its checks
// are then marked unaddressed for a reason that has nothing to do with the answer: the review simply arrived
// early. Waiting for the interaction to be released makes the injection land.
//
// Why a wait rather than a retry: the caller that failed still owns the single-flight slot while it works, so
// a retry keeps the takeover lane blocked — the two-lane test below pins that behaviour down, and a retry
// variant of this fix made it fail. Ordering the send after the turn is over is the fix; guessing with
// back-off is not.
const CORRECTION_IDLE_POLL_MS = 200
const CORRECTION_IDLE_POLL_ATTEMPTS = 40

export const mainSessionIsOnTheWire = (
  runtime: { getActivePromptSessions?: () => { sessionId: string }[] },
  mainSessionId: string
): boolean => (runtime.getActivePromptSessions?.() ?? []).some((s) => s.sessionId === mainSessionId)

// Waits (bounded) for the main session's own turn to leave the wire, so the correction is not refused by the
// interaction it still holds. Polling is what the runtime offers: `getActivePromptSessions` is the same state
// `sendPrompt` reads when it answers `already running`, so a session absent from it is one the send can enter.
const waitForMainSessionIdle = async (
  runtime: { getActivePromptSessions?: () => { sessionId: string }[] },
  mainSessionId: string,
  waitForIdle: (() => Promise<void>) | undefined
): Promise<void> => {
  log.info('[Auditor] correction waiting for the turn in front to leave the wire', {
    mainSessionId
  })
  const poll =
    waitForIdle ??
    (() => new Promise<void>((resolve) => setTimeout(resolve, CORRECTION_IDLE_POLL_MS)))
  for (let attempt = 0; attempt < CORRECTION_IDLE_POLL_ATTEMPTS; attempt += 1) {
    await poll()
    if (!mainSessionIsOnTheWire(runtime, mainSessionId)) return
  }
  log.warn('[Auditor] the turn in front is still on the wire after waiting; injecting anyway', {
    mainSessionId,
    attempts: CORRECTION_IDLE_POLL_ATTEMPTS
  })
}

// Whether this call put a correction turn on the wire, or stepped aside for one that was already
// running in the same main session.
//
// Why single-flight rather than a retry: the measured collision (2026-11-09, two review lanes over
// the same session) is not a transient provider fault — both lanes wanted to inject a nearly
// identical [Auditor] message, and the loser's prompt turned into `An ACP prompt is already running
// for this session` plus its checks marked unaddressed. Waiting for the running turn and then
// re-reviewing it is the honest answer: the session gets ONE correction, and the second lane judges
// its own checks against that correction's output.
export type CorrectionInjectionResult =
  | { kind: 'injected' }
  | { kind: 'no-findings' }
  | { kind: 'deferred'; waitedOn: 'completed' | 'failed' | 'still-in-flight' }

type InFlightCorrection = Promise<'completed' | 'failed'>

// How many times a caller will wait for the running turn and retry the slot after a failed send.
// Small by design: a third lane waiting behind two failures is a symptom, not a queue.
const MAX_DEFERRAL_HOPS = 3

// Keyed by the MAIN session id: that is the resource a correction turn occupies. Module-level
// because the reviewers that inject are started from several places in the main process; the
// alternative (threading a registry through every caller) makes the guard skippable.
const inFlightCorrections = new Map<string, InFlightCorrection>()

// How many caller lanes are contending for one main session's correction slot right now, including
// the one this map is being read from. A lone lane may resend after a `session-busy` refusal; a lane
// with company must not, because the other lane is waiting on THIS promise to decide whether it takes
// the slot over (the takeover case above is exactly that). Module-level for the same reason as the
// single-flight map: the slot is per main session, not per call chain.
const correctionLanes = new Map<string, number>()

// How many times a lone lane resends after the ACP runtime answered `already running for this
// session`. Bounded and short: the window this covers is the turn's own stop handler still settling,
// measured in milliseconds — 20 × 200 ms is already far past it, and a longer wait would delay the
// honest failure the user has to see. Not a back-off queue: it never runs while another lane waits.
// Used only when the runtime offers no idle event to wait on; with `waitForSessionIdle` the lane
// waits for the release instead (see DEFAULT_CORRECTION_IDLE_TIMEOUT_MS).
const MAX_BUSY_RESEND_ATTEMPTS = 20

// S1 (2026-12-31): with an event-driven wait the refusal is not a millisecond race any more, it is
// "the user's next turn is running". Measured in the packaged log that day: a review's correction
// hit `session-busy` after `busyResends: 20` (≈4 s of blind retries) and its numeric/fact/fact
// findings were persisted as unaddressed, while the main session simply kept working. Waiting on
// the session's own idle event costs nothing while the turn runs and lands the correction once it
// ends. The timeout is the bound: a wedged session must not pin a review open forever.
const DEFAULT_CORRECTION_IDLE_TIMEOUT_MS = 10 * 60_000

// Even a long turn ends; two busy answers around a full idle wait mean the session is being kept
// busy on purpose (user typing / another loop), and the named failure is the honest answer.
const MAX_EVENT_BUSY_WAITS = 2

// Injects the [Auditor] message into the main session and waits for the correction turn to complete.
// At most ONE correction turn runs per main session: a call that arrives while another one is on the
// wire waits for it and reports `{ kind: 'deferred' }` instead of colliding with it.
// Resolution updates are NOT performed here — Phase 3 orchestrator drives re-review and sets
// resolutions from the re-review outcome.
//
// Errors are isolated: a failed correction is logged but does NOT crash the review lifecycle.
export const injectAuditorMessage = async (options: {
  sessionId: string
  mainSessionId: string
  findings: ReviewCheck[] // the full checks list; only warn/fail are injected
  acpRuntime: ReviewerAcpRuntime
  // The durable anchor the correction turn's artifacts are claimed under. Absent when the session has
  // no Prompt the ownership proof would accept (see `resolveInheritablePromptContext`): the turn still
  // runs, but it must not carry an invented identity, because that refusal is terminal.
  provenanceContext?: NonNullable<AcpPromptRequest['provenanceContext']>
  // Optional hook for tests to capture the injected message text.
  onCorrectionPrompt?: (text: string) => void
  // Optional hook called when this lane steps aside for a correction turn that is already in flight
  // for the same main session. Tests use it to order two lanes deterministically: the deferral is
  // announced by an event, so a test never has to sleep and hope the other lane got there first.
  onCorrectionDeferred?: () => void
  // Called if the correction sendPrompt fails, so the caller can undo pre-emptive suppression and say
  // WHY in the persisted disposition.
  onCorrectionFailed?: (reason: CorrectionFailureReason) => void
  // Replaces the poll between idle checks; tests use it instead of sleeping.
  waitForIdle?: () => Promise<void>
  // How long a lone correction lane waits for the main session to go idle (event-driven, when the
  // runtime offers `waitForSessionIdle`) before giving up as `session-busy`. Tests shrink it.
  idleTimeoutMs?: number
}): Promise<CorrectionInjectionResult> => {
  const {
    sessionId,
    mainSessionId,
    findings,
    acpRuntime,
    provenanceContext,
    onCorrectionPrompt,
    onCorrectionDeferred,
    onCorrectionFailed
  } = options

  // Only inject for warn/fail checks.
  const warnFailChecks = findings.filter((c) => c.status === 'warn' || c.status === 'fail')
  if (warnFailChecks.length === 0) {
    log.info('no warn/fail checks; skipping auditor injection', { sessionId })
    return { kind: 'no-findings' }
  }

  const message = buildAuditorMessage(warnFailChecks)

  log.info('injecting [Auditor] message into main session', {
    sessionId,
    mainSessionId,
    findingCount: warnFailChecks.length
  })

  // Single-flight, resolved SYNCHRONOUSLY (a lookup followed by a registration with no await in
  // between), so two lanes arriving in the same turn cannot both pass the check.
  //
  // The lane count is what answers "may this call resend after a `session-busy` refusal", and it is
  // registered before the handshake so a lane that is only waiting is still counted.
  correctionLanes.set(mainSessionId, (correctionLanes.get(mainSessionId) ?? 0) + 1)
  try {
    let waitedOnFailure = false
    for (let attempt = 0; attempt <= MAX_DEFERRAL_HOPS; attempt += 1) {
      const inFlight = inFlightCorrections.get(mainSessionId)
      if (!inFlight) break
      if (attempt === MAX_DEFERRAL_HOPS) {
        return { kind: 'deferred', waitedOn: waitedOnFailure ? 'failed' : 'still-in-flight' }
      }
      log.info(
        '[Auditor] correction deferred: another correction turn is already in flight for this session',
        { sessionId, mainSessionId, findingCount: warnFailChecks.length }
      )
      onCorrectionDeferred?.()
      const outcome = await inFlight
      if (outcome === 'completed') {
        // The other lane's turn is the correction this session got. Its own re-review is what judges
        // that text; this lane re-reviews the same correction turn instead of stacking a second one.
        return { kind: 'deferred', waitedOn: 'completed' }
      }
      // The other lane's send failed, so the session still needs a correction: take the slot. The
      // owning call's own `finally` may not have run yet, so release the settled-and-failed entry
      // here — waiting on a dead flight would just burn the retry budget.
      waitedOnFailure = true
      if (inFlightCorrections.get(mainSessionId) === inFlight) {
        inFlightCorrections.delete(mainSessionId)
      }
    }

    // Notify test hooks (if any).
    onCorrectionPrompt?.(message)

    const pause =
      options.waitForIdle ??
      (() => new Promise<void>((resolve) => setTimeout(resolve, CORRECTION_IDLE_POLL_MS)))

    // The pre-send wait below reads the runtime's own in-flight list, and on the installed build that
    // list can be empty while the ACP session still refuses a prompt. Measured from the packaged logs
    // (three rotations, 2026-11-05 → 2026-11-22): 70 injections, 21 refusals, and the pre-send wait
    // logged its line ZERO times — so whatever it reads, it never sees the state that refuses the
    // send. The refusal itself is therefore the signal: resend, bounded, and only while this lane is
    // alone (with a second lane waiting, handing the slot over is the designed behaviour).
    //
    // What a resend cannot fix is named below where the failure is logged: on 2026-11-22T16:01:53Z the
    // refusal was a turn that ran another 32 s, i.e. the user had already sent the next message. That
    // case stays a named failure rather than an injection into a live turn.
    let busyResends = 0
    let idleWaits = 0
    const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_CORRECTION_IDLE_TIMEOUT_MS
    const sendCorrection = async (): Promise<void> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          // Inject through the main-session sendPrompt path (design.md cross-cutting requirement).
          // This is a normal prompt turn that the user sees in the conversation.
          await acpRuntime.sendPrompt({
            sessionId: mainSessionId,
            text: message,
            provenanceContext
          })
          return
        } catch (error) {
          const refusedMessage = error instanceof Error ? error.message : String(error)
          const alone = (correctionLanes.get(mainSessionId) ?? 1) <= 1
          if (classifyCorrectionFailure(refusedMessage) !== 'session-busy' || !alone) {
            throw error
          }
          // S1 (2026-12-31): prefer the session's own idle event over a timer. The refusal means a
          // turn is live right now; its release is the moment this send can enter, however long the
          // turn takes. A timeout (or a second refusal after a full wait) is still reported as the
          // named `session-busy` failure.
          const waitForSessionIdle = acpRuntime.waitForSessionIdle
          if (waitForSessionIdle) {
            if (idleWaits >= MAX_EVENT_BUSY_WAITS) throw error
            idleWaits += 1
            log.info(
              '[Auditor] correction refused while another turn was live; waiting on the session idle event',
              {
                mainSessionId,
                wait: idleWaits,
                maxWaits: MAX_EVENT_BUSY_WAITS,
                timeoutMs: idleTimeoutMs,
                error: refusedMessage
              }
            )
            const outcome = await waitForSessionIdle.call(acpRuntime, mainSessionId, idleTimeoutMs)
            if (outcome !== 'idle') {
              log.warn('[Auditor] the main session did not go idle within the wait budget', {
                mainSessionId,
                wait: idleWaits,
                timeoutMs: idleTimeoutMs,
                outcome,
                error: refusedMessage
              })
              throw error
            }
            busyResends += 1
            continue
          }
          if (attempt >= MAX_BUSY_RESEND_ATTEMPTS) throw error
          busyResends += 1
          log.info(
            '[Auditor] correction refused while the turn in front was still on the wire; resending',
            {
              mainSessionId,
              attempt: attempt + 1,
              maxAttempts: MAX_BUSY_RESEND_ATTEMPTS,
              error: refusedMessage
            }
          )
          await pause()
        }
      }
    }

    const turn: InFlightCorrection = (async () => {
      try {
        // Checked synchronously: when nothing is on the wire the send must go out in the same tick, or a caller
        // that registers its slot and looks at the wire next statement would see an empty one.
        if (mainSessionIsOnTheWire(acpRuntime, mainSessionId)) {
          if (acpRuntime.waitForSessionIdle) {
            // Wait on the release event; a timeout here still tries the send so the refusal (if any)
            // is decided by the runtime rather than by a second timer.
            const outcome = await acpRuntime.waitForSessionIdle(mainSessionId, idleTimeoutMs)
            if (outcome !== 'idle') {
              log.warn('[Auditor] main session still held an interaction before the correction', {
                mainSessionId,
                timeoutMs: idleTimeoutMs,
                outcome
              })
            }
          } else {
            await waitForMainSessionIdle(acpRuntime, mainSessionId, options.waitForIdle)
          }
        }
        await sendCorrection()
        log.info('[Auditor] correction turn complete', { mainSessionId })
        return 'completed' as const
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error)
        const reason = classifyCorrectionFailure(errorMsg)
        log.error('[Auditor] correction sendPrompt failed', {
          mainSessionId,
          reason,
          // How many resends the refusal survived. Printed so the next real-machine failure says which
          // shape it was: `0` = never retried (another lane owned the slot), `>0` = the turn in front
          // outlived the budget.
          busyResends,
          error: errorMsg
        })
        // Error handling: a failed correction does NOT spin into a re-review loop.
        // The correction turn never produced a stop, so undo the pre-emptive auto-review suppression.
        onCorrectionFailed?.(reason)
        return 'failed' as const
      }
    })()
    inFlightCorrections.set(mainSessionId, turn)
    try {
      await turn
    } finally {
      if (inFlightCorrections.get(mainSessionId) === turn) {
        inFlightCorrections.delete(mainSessionId)
      }
    }
    return { kind: 'injected' }
  } finally {
    const remaining = (correctionLanes.get(mainSessionId) ?? 1) - 1
    if (remaining > 0) correctionLanes.set(mainSessionId, remaining)
    else correctionLanes.delete(mainSessionId)
  }
}
