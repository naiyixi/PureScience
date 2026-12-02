// What the notebook knows about the machine's memory before it runs a cell the user asked for.
//
// Why this exists: the "nominal 3.0" audit counted a memory admission in the notebook, and a later
// recheck found the claim was false — `runtime-binding.ts` admits writes, not memory. This module is the
// missing half: one reading, one policy, and one refusal the window can put in front of the user.
//
// The reading is a LEVEL, not a byte count. That is deliberate: `os.freemem()` on macOS reports free
// pages only (measured on this 8 GiB machine: 0.06 GiB free while `kern.memorystatus_vm_pressure_level`
// said 1 = normal), so a gate keyed on it would nag every healthy run. Each platform is asked the
// question it can actually answer (see `src/main/notebook/memory-pressure.ts`); where nothing can be
// read the level is 'unknown' and the gate stays open, because a missing reading must never be spent as
// a refusal.

export type NotebookMemoryLevel = 'normal' | 'warn' | 'critical' | 'unknown'

export type NotebookMemoryReading = {
  level: NotebookMemoryLevel
  // Names the signal, so a refusal can say what actually reported pressure instead of implying a number.
  signal: 'macos-vm-pressure' | 'linux-meminfo' | 'win32-freemem' | 'override' | 'unavailable'
  availableBytes?: number
  totalBytes?: number
  detail?: string
}

export type NotebookMemoryRefusal = {
  level: 'warn' | 'critical'
  reading: NotebookMemoryReading
}

// Ratios are read off platforms that answer with bytes; rounded so a threshold test does not depend on
// page-size arithmetic.
export const NOTEBOOK_MEMORY_WARN_AVAILABLE_RATIO = 0.1
export const NOTEBOOK_MEMORY_CRITICAL_AVAILABLE_RATIO = 0.05

export const NOTEBOOK_MEMORY_PRESSURE_PREFIX = 'NOTEBOOK_MEMORY_PRESSURE'

/** Only a measured pressure level asks the user; 'normal' and 'unknown' run without a dialog. */
export const requiresNotebookMemoryConfirmation = (reading: NotebookMemoryReading): boolean =>
  reading.level === 'warn' || reading.level === 'critical'

/** The message a refused run carries. JSON so the window can show the level and signal verbatim. */
export const notebookMemoryPressureMessage = (refusal: NotebookMemoryRefusal): string =>
  `${NOTEBOOK_MEMORY_PRESSURE_PREFIX} ${JSON.stringify(refusal)}`

/**
 * Reads a refusal back out of an error message. Tolerant of the wrapper Electron adds around a rejected
 * invoke ("Error invoking remote method '…': Error: <message>") and of trailing text after the payload;
 * answers undefined for anything that is not one, so a caller never mistranslates an unrelated failure.
 */
export const parseNotebookMemoryPressure = (message: string): NotebookMemoryRefusal | undefined => {
  const at = message.indexOf(NOTEBOOK_MEMORY_PRESSURE_PREFIX)
  if (at === -1) return undefined
  const tail = message.slice(at + NOTEBOOK_MEMORY_PRESSURE_PREFIX.length).trim()
  const end = tail.lastIndexOf('}')
  if (end === -1) return undefined
  try {
    const value: unknown = JSON.parse(tail.slice(0, end + 1))
    if (!value || typeof value !== 'object') return undefined
    const refusal = value as Partial<NotebookMemoryRefusal>
    if (refusal.level !== 'warn' && refusal.level !== 'critical') return undefined
    const reading = refusal.reading as Partial<NotebookMemoryReading> | undefined
    if (!reading || typeof reading.level !== 'string') return undefined
    return { level: refusal.level, reading: reading as NotebookMemoryReading }
  } catch {
    return undefined
  }
}

/** The byte-ratio policy the Linux and Windows readers both use. */
export const assessAvailableMemory = (input: {
  availableBytes: number
  totalBytes: number
  signal: NotebookMemoryReading['signal']
}): NotebookMemoryReading => {
  const { availableBytes, totalBytes, signal } = input
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return { level: 'unknown', signal: 'unavailable', detail: 'total memory was not reported' }
  }
  const ratio = Math.max(0, Math.min(1, availableBytes / totalBytes))
  const level: NotebookMemoryLevel =
    ratio < NOTEBOOK_MEMORY_CRITICAL_AVAILABLE_RATIO
      ? 'critical'
      : ratio < NOTEBOOK_MEMORY_WARN_AVAILABLE_RATIO
        ? 'warn'
        : 'normal'
  return { level, signal, availableBytes, totalBytes }
}
