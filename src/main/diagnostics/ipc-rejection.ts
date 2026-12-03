import type { CallerContext } from '../caller-context'
import { diagnosticErrorFields, type Logger } from '../logger'
import { cpuAttributionFields, type CpuUsageSample } from './cpu-attribution'
import { sharedIpcChannelLatency } from './ipc-channel-latency'
import { heldSplitForMonotonicWindow, sharedLoopHeldWindows } from './loop-held-windows'
import { sharedSlowOperations, type SlowOperationFacts } from './slow-operation-ring'

// `info` is optional so a caller that only supplied `warn` keeps compiling; the turn-scoped line below
// falls back to `warn` in that case rather than dropping the reading.
type IpcRejectionLogger = Pick<Logger, 'warn'> & Partial<Pick<Logger, 'info'>>

// Above this, a successful IPC handler is worth a log line. The renderer's session/file calls do NOT go
// through the application-command router (they are Electron IPC), so this is the only place a first-open
// cost can be attributed in main. Chosen below the 130-430 ms first-open hitches and above ordinary reads.
const SLOW_IPC_HANDLER_THRESHOLD_MS = 50

/**
 * Channels whose promise settles when the *user-visible operation* ends, not when the handler finishes
 * touching data: `acp:send-prompt` resolves at the end of a whole agent turn, `update:download` at the end
 * of a whole download. Their wall duration is therefore the operation's duration.
 *
 * Measured 2026-12-04 over three rotated packaged logs (2026-11-09 → 12-03): of 5,982 "ipc handler was
 * slow" rows summing 164,294 s, `acp:send-prompt` carried 33 rows / 144,074 s (87.7%) and
 * `update:download` 24 rows / 13,145 s (8.0%), at cpuShare 0.01–0.25 — the loop was mostly idle. Reading
 * those as "the handler was slow" turns a two-hour turn into two hours of blocked IPC and buries the
 * channels that really are slow (`sessions:save-session`: 3,992 rows / 3,697 s in the same corpus).
 *
 * They are still timed and still recorded in the latency accumulator (their distribution is a real
 * reading); they are reported under their own name so the two cannot be summed as one.
 */
const TURN_SCOPED_IPC_CHANNELS: ReadonlySet<string> = new Set([
  'acp:send-prompt',
  'update:download'
])
export const isTurnScopedIpcChannel = (channel: string): boolean =>
  TURN_SCOPED_IPC_CHANNELS.has(channel)

// Below this a turn-scoped call is ordinary work and gets no line at all (it is still timed). A minute is
// where "a turn" stops being something the reader would call fast.
const TURN_SCOPED_IPC_REPORT_MS = 60_000
// The line's own name. Kept distinct from SLOW_IPC_HANDLER_THRESHOLD's message on purpose: corpora and the
// support bundle group by message, and the whole point is that these rows must not be summed with the slow
// ones (see `scripts/log-corpus-attribution.mjs`).
export const TURN_SCOPED_IPC_MESSAGE = 'ipc handler spanned a long operation'

type IpcRejectionDiagnosticInput<T> = {
  channel: string
  callerContext: Pick<CallerContext, 'surface' | 'location' | 'principalKind' | 'actionOrigin'>
  invoke: () => T | PromiseLike<T>
  log: IpcRejectionLogger
  now?: () => number
  // How much of [startMs, endMs] the process was not running at all (loop-stall windows). Defaults to the
  // shared registry the watchdog writes; tests inject their own answer.
  heldMs?: (startMs: number, endMs: number) => number
  // How far back those windows are complete. The ring drops its oldest entries, so a long handler can start
  // before the retained coverage; without this the line would call that window "loop free". Defaults to the
  // shared registry, injected only by tests.
  heldCoverageStartMs?: () => number | undefined
  // Process CPU around the same window, so a slow handler can say whether the time was ours or the process
  // was not running (see `cpu-attribution`). Injected only by tests.
  cpuUsage?: () => CpuUsageSample
  // Where a slow record is remembered for the support bundle, in the same fields the log line carries (see
  // `slow-operation-ring`). Defaults to the shared ring, so the record exists in production and not only
  // where a test hands a sink over. Injected only by tests.
  slowOperationSink?: (facts: SlowOperationFacts) => void
  // Where *every* completion is counted, not only the ones over the threshold (see `ipc-channel-latency`).
  // The threshold above is what makes this necessary: a channel's ordinary cost has no other record anywhere
  // in the product, so "median under 80 ms" was unverifiable by construction. Defaults to the shared
  // accumulator; injected only by tests.
  latencySink?: (channel: string, durationMs: number, outcome: { rejected: boolean }) => void
}

const safeNow = (now: () => number): number => {
  try {
    const value = now()
    return Number.isFinite(value) ? value : 0
  } catch {
    return 0
  }
}

const safeHeldMs = (
  source: (startMs: number, endMs: number) => number,
  startMs: number,
  endMs: number
): number => {
  try {
    const value = source(startMs, endMs)
    return Number.isFinite(value) ? value : 0
  } catch {
    // A diagnostic must never replace the handler's result; an unknown split stays a plain duration.
    return 0
  }
}

/**
 * Adds the universal rejected-request floor around an IPC invocation.
 *
 * This adapter deliberately has no access to the request arguments or result. Its entire diagnostic
 * vocabulary is fixed caller metadata plus a coarse error category, and all diagnostic work is
 * best-effort so it can never replace the handler's authoritative result or rejection.
 */
export const invokeWithIpcRejectionDiagnostics = <T>(
  input: IpcRejectionDiagnosticInput<T>
): T | PromiseLike<T> => {
  const now = input.now ?? performance.now.bind(performance)
  const heldMsWithin =
    input.heldMs ??
    ((startMs: number, endMs: number): number => sharedLoopHeldWindows.heldMsWithin(startMs, endMs))
  const heldCoverageStartMs =
    input.heldCoverageStartMs ?? ((): number | undefined => sharedLoopHeldWindows.coverageStartMs())
  // Defaults to the shared ring here rather than at the call site so every production IPC path records
  // without each caller having to know the ring exists.
  const slowOperationSink =
    input.slowOperationSink ??
    ((facts: SlowOperationFacts): void => sharedSlowOperations.record(facts))
  // Same reason, for the every-call window: production must not have to opt in.
  const latencySink =
    input.latencySink ??
    ((channel: string, durationMs: number, outcome: { rejected: boolean }): void =>
      sharedIpcChannelLatency.record(channel, durationMs, outcome))
  const startedAt = safeNow(now)
  const cpuUsage = input.cpuUsage ?? ((): CpuUsageSample => process.cpuUsage())
  const cpuStart = cpuUsage()
  // Counted for *every* completion, before the slow threshold can return early. A diagnostic must never
  // replace the handler's result, so a sink that throws is swallowed here rather than at each call site.
  const recordLatency = (durationMs: number, rejected: boolean): void => {
    try {
      latencySink(input.channel, durationMs, { rejected })
    } catch {
      // The result (or the rejection) the caller is about to receive is authoritative.
    }
  }
  const recordRejection = (error: unknown): void => {
    try {
      const durationMs = Math.max(0, safeNow(now) - startedAt)
      recordLatency(durationMs, true)
      input.log.warn('ipc handler rejected', {
        channel: input.channel,
        surface: input.callerContext.surface,
        location: input.callerContext.location,
        principalKind: input.callerContext.principalKind,
        actionOrigin: input.callerContext.actionOrigin,
        durationMs,
        ...diagnosticErrorFields(error)
      })
    } catch {
      // Diagnostic failures must never replace the handler's original rejection.
    }
  }

  // Best-effort, and deliberately carries no request arguments or result: this adapter never sees them.
  const recordSlowSuccess = (): void => {
    try {
      const endedAt = safeNow(now)
      const durationMs = Math.max(0, endedAt - startedAt)
      // Before the threshold: a 12 ms call is exactly what the median is made of.
      recordLatency(durationMs, false)
      if (durationMs < SLOW_IPC_HANDLER_THRESHOLD_MS) return
      // A turn-scoped call that finished inside a minute is ordinary work: it gets no line at all (the
      // latency record above already has it). Without this, every agent turn over 50 ms was reported.
      if (isTurnScopedIpcChannel(input.channel) && durationMs < TURN_SCOPED_IPC_REPORT_MS) return
      // Split the wall duration by the same windows the stall watchdog reports. A settings-mount burst where
      // five channels all finish together is one blocked loop, not five slow handlers: without this split
      // every one of them reads as app work and the next round optimizes a channel that did nothing.
      const held = heldSplitForMonotonicWindow(startedAt, endedAt, durationMs, {
        // Guarded here rather than in the shared helper: a source that throws must still leave the line with
        // its duration, which is what `safeHeldMs` did at this call site before the arithmetic moved.
        heldMsWithin: (startMs: number, endMs: number): number =>
          safeHeldMs(heldMsWithin, startMs, endMs),
        coverageStartMs: heldCoverageStartMs
      })
      // Measured once and spread into both consumers: a second `process.cpuUsage()` call would describe a
      // different window, and the log line and the bundle record would then disagree about the same call.
      const cpuFields = cpuAttributionFields(cpuStart, cpuUsage(), durationMs)
      const fields = {
        channel: input.channel,
        surface: input.callerContext.surface,
        location: input.callerContext.location,
        durationMs,
        // Was this window ours? The held split above says how much of the wall time the loop was not running;
        // this says what the process actually consumed. Five channels finishing together after a settings
        // mount read as five slow handlers before, and the CPU share is what separates "we worked for 21 s"
        // from "we were suspended for 21 s" without the next reader having to guess.
        ...cpuFields,
        // Present only when there is something to split, so an ordinary slow handler's line is unchanged.
        ...(held ?? {})
      }
      if (isTurnScopedIpcChannel(input.channel)) {
        // Named apart from the slow line: this row's duration is the operation's, not the handler's. It is
        // deliberately kept out of the slow-operation ring too — that ring is what the support bundle
        // exports as "slow operations", and a two-hour turn listed there would be the same category error
        // one level down.
        const line = { ...fields, turnScoped: true as const }
        // `info` when the caller supplied it (production does); a warn-only caller still gets the reading.
        if (input.log.info) input.log.info(TURN_SCOPED_IPC_MESSAGE, line)
        else input.log.warn(TURN_SCOPED_IPC_MESSAGE, line)
        return
      }
      input.log.warn('ipc handler was slow', fields)
      // The same record, machine-readable, for the support bundle: the log this line lands in is capped and
      // rotated, and the bundle is exported right when someone needs this call explained (see
      // `slow-operation-ring`). Best-effort like the line itself.
      slowOperationSink({
        kind: 'ipc',
        name: input.channel,
        surface: input.callerContext.surface,
        location: input.callerContext.location,
        durationMs,
        ...cpuFields,
        ...(held ?? {})
      })
    } catch {
      // Diagnostic failures must never replace the handler's authoritative result.
    }
  }

  try {
    const result = input.invoke()
    if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
      const then = (result as { then?: unknown }).then
      if (typeof then !== 'function') {
        recordSlowSuccess()
        return result
      }

      // Promise.resolve(result) would read a thenable's `then` getter a second time. Assimilate the
      // cached function on a microtask instead, matching native timing while preserving one-shot or
      // side-effectful thenables and their authoritative rejection value.
      const assimilated = new Promise<T>((resolve, reject) => {
        queueMicrotask(() => {
          try {
            // Log on the way in rather than by chaining another .then: no extra microtask hop, and the
            // value the caller receives is unchanged.
            Reflect.apply(then, result, [
              (value: T) => {
                recordSlowSuccess()
                resolve(value)
              },
              reject
            ])
          } catch (error) {
            reject(error)
          }
        })
      })
      return assimilated.catch((error: unknown) => {
        recordRejection(error)
        throw error
      })
    }
    // Anything that is not an object or function (a string, a number, a boolean, null) lands here, so the
    // timing has to be reported on this path too — the sync case fell through it untimed before this test.
    recordSlowSuccess()
    return result
  } catch (error) {
    recordRejection(error)
    throw error
  }
}

export type { IpcRejectionDiagnosticInput, IpcRejectionLogger }
