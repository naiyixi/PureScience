// Keeps the main process's used heap from floating up to the V8 ceiling on machines where that ceiling is
// larger than the RAM the app should be allowed to use.
//
// Measured 2026-12-31 (8.5 GB Mac, main.log `event loop stalled` samples): the main process ran with V8's
// default old-space limit of 4,396 MB (Electron's `--js-flags` switch from `app.commandLine.appendSwitch`
// in the main script sets it for renderers, NOT for the browser process — verified by reading
// `v8.getHeapStatistics().heap_size_limit` over `--inspect` on the packaged app: 4,396 MB before and after
// the switch, 638 MB when the same flag is passed on the command line). With that ceiling V8 has no reason
// to collect: `heapUsedMb` sat at 548 MB p50, peaked at 2,097 MB, free memory fell to 51 MB and 782 of 908
// stalls were attributed `no-cpu-in-process` (the fs canary answered in 8.8 s while our own fs queue was
// empty — the process was swapped out, not busy). Yet a 1.9 MB session's whole-save allocation peak is
// ~40 MB and all of it is reclaimable (9.9 MB → 49.3 MB → 10.2 MB after GC, 30 saves measured): there is no
// leak to find, only a collector that never runs until the ceiling is near.
//
// So the guard does what a smaller ceiling would have done: every few seconds, if the used heap is above a
// threshold, run one full collection. The cost is one GC pause (tens to a few hundred ms) paid deliberately
// at a quiet moment; the alternative measured on the real machine was hundreds of stalls of ~1 s and worse
// while swap thrashed. `--expose-gc` is not a startup flag of the packaged app, so the collector is taken
// from a fresh vm context after enabling the V8 flag at runtime (Node's documented workaround).
//
// Vitest and the MCP child processes never reach this module (it is wired from the main entry only).

import { runInNewContext } from 'node:vm'
import { setFlagsFromString } from 'node:v8'

import type { Logger } from '../logger'

// Above this used-heap reading the guard collects. 512 MB sits below the 548 MB p50 the unguarded app
// drifted to and far below the 2 GB peak; a session document is at most a few MB parsed.
export const DEFAULT_HEAP_PRESSURE_THRESHOLD_MB = 512
export const DEFAULT_HEAP_PRESSURE_INTERVAL_MS = 5_000

export type HeapPressureGuard = {
  /** Runs one threshold check now. Returns the heap reading after the check (MB), or undefined when no collector is available. */
  check: () => number | undefined
  /** Stops the periodic timer. */
  stop: () => void
  /** How many collections the guard has forced so far. */
  collections: () => number
}

export type HeapPressureGuardInput = {
  log: Pick<Logger, 'info' | 'warn'>
  thresholdMb?: number
  intervalMs?: number
  /** Collector; resolved from V8 when omitted, `null` disables collection explicitly. */
  gc?: (() => void) | null
  /** Used-heap reading in MB; `process.memoryUsage().heapUsed` by default. */
  heapUsedMb?: () => number
  /** Schedules the periodic tick; `setInterval(...).unref()` by default. Tests pass a manual scheduler. */
  schedule?: (tick: () => void, intervalMs: number) => { stop: () => void }
}

const resolveCollector = (): (() => void) | undefined => {
  try {
    setFlagsFromString('--expose-gc')
    const collector: unknown = runInNewContext('gc')
    return typeof collector === 'function' ? (collector as () => void) : undefined
  } catch {
    return undefined
  }
}

const defaultSchedule = (tick: () => void, intervalMs: number): { stop: () => void } => {
  const timer = setInterval(tick, intervalMs)
  // Never keep the event loop (or a test run) alive for the guard's sake.
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}

export const startHeapPressureGuard = (input: HeapPressureGuardInput): HeapPressureGuard => {
  const thresholdMb = input.thresholdMb ?? DEFAULT_HEAP_PRESSURE_THRESHOLD_MB
  const intervalMs = input.intervalMs ?? DEFAULT_HEAP_PRESSURE_INTERVAL_MS
  const gc = input.gc === null ? undefined : (input.gc ?? resolveCollector())
  const heapUsedMb =
    input.heapUsedMb ?? ((): number => Math.round(process.memoryUsage().heapUsed / 1e6))
  const schedule = input.schedule ?? defaultSchedule
  let collections = 0

  if (!gc) {
    input.log.warn('main heap guard disabled: no gc collector available')
  }

  const check = (): number | undefined => {
    if (!gc) return undefined
    const beforeMb = heapUsedMb()
    if (beforeMb < thresholdMb) return beforeMb
    gc()
    collections += 1
    const afterMb = heapUsedMb()
    input.log.info('main heap guard collected', {
      thresholdMb,
      beforeMb,
      afterMb,
      collections
    })
    return afterMb
  }

  const timer = gc ? schedule(check, intervalMs) : undefined

  return {
    check,
    stop: () => timer?.stop(),
    collections: () => collections
  }
}
