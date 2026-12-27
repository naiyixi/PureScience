// Machine load at the moment a slow line is written, so the line can say whether the machine was
// thrashing. Measured 2026-12-27 (this 8-core machine, one session): a 89.7 s
// `session runtime context read was slow` (heldMs 83,946 / ownMs 5,811 / attribution
// `no-cpu-in-process`), a 7.6 s `session save was slow`, and a 17 s `event loop stalled` all sat under
// loadAvg1m 53–70 with freeMem 71–215 MB. The `heldMs / attribution` pair already says the process was
// not on CPU; these two numbers say whose CPU it was instead, which is the question a reader asks next.
import { freemem, loadavg } from 'node:os'

/**
 * `freeMemMb` is always present (a missing reading is not a zero, but freemem has no failure mode);
 * `loadAvg1m` is omitted on platforms that report a non-finite load average.
 */
export const hostLoadFields = (): Record<string, number> => {
  const load = loadavg()[0]
  const fields: Record<string, number> = { freeMemMb: Math.round(freemem() / 1e6) }
  if (Number.isFinite(load)) fields.loadAvg1m = Number(load.toFixed(2))
  return fields
}
