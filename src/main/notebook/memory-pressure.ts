import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { freemem, totalmem } from 'node:os'

import {
  assessAvailableMemory,
  notebookMemoryPressureMessage,
  type NotebookMemoryReading,
  type NotebookMemoryRefusal
} from '../../shared/notebook-memory'

// One reading of "is this machine under memory pressure", asked of the platform in the way that
// platform can answer it. Kept out of `execution-owner` so the gate calls a name, not a recipe, and so
// the recipe can be exercised with injected fixtures instead of a real low-memory machine.
//
// Measured on the development box (8 GiB, macOS): `os.freemem()` answered 0.06 GiB (0.7% of total)
// while `kern.memorystatus_vm_pressure_level` answered 1 (`normal`). That is why macOS is read from the
// kernel's pressure level rather than free pages: reclaimable file cache makes "free" a false alarm.

/**
 * Exercises the refusal path on a healthy machine (the acceptance lane needs it; a test box is never
 * actually out of memory). Production never sets it, and it is named for the refusal it forces, so a
 * lane that leaves it on cannot be mistaken for a real reading.
 */
export const NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV = 'PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE'

/**
 * The refusal a pressured user run throws before anything is provisioned or dispatched. The message is
 * the shared encoding, so the window can read the level back without a second channel.
 */
class NotebookMemoryPressureError extends Error {
  constructor(readonly refusal: NotebookMemoryRefusal) {
    super(notebookMemoryPressureMessage(refusal))
    this.name = 'NotebookMemoryPressureError'
  }
}

export { NotebookMemoryPressureError }

const READ_TIMEOUT_MS = 2_000

export type NotebookMemoryProbeDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Test seam: the child-process runner. Production leaves it unset. */
  runCommand?: (command: string, args: string[]) => Promise<string>
  /** Test seam: the file reader (Linux `/proc/meminfo`). */
  readTextFile?: (path: string) => Promise<string>
  /** Test seam: the byte counters (Windows / fallback). */
  freeBytes?: () => number
  totalBytes?: () => number
}

const runCommandDefault = (command: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout: READ_TIMEOUT_MS }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })

const overrideReading = (env: NodeJS.ProcessEnv): NotebookMemoryReading | undefined => {
  const value = (env[NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV] ?? '').trim().toLowerCase()
  if (value === 'warn' || value === 'critical') {
    return {
      level: value,
      signal: 'override',
      detail: `forced by ${NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV}`
    }
  }
  if (value === 'normal') return { level: 'normal', signal: 'override' }
  return undefined
}

// macOS: 1 = normal, 2 = warning, 3/4 = critical (kern.memorystatus_vm_pressure_level). Any other
// answer is not a reading — an unparseable level must not be spent as either a pass or a refusal.
const macosReading = async (
  runCommand: NotebookMemoryProbeDeps['runCommand']
): Promise<NotebookMemoryReading> => {
  const stdout = await (runCommand ?? runCommandDefault)('sysctl', [
    '-n',
    'kern.memorystatus_vm_pressure_level'
  ])
  const level = Number.parseInt(stdout.trim(), 10)
  if (level === 1) return { level: 'normal', signal: 'macos-vm-pressure' }
  if (level === 2) return { level: 'warn', signal: 'macos-vm-pressure' }
  if (level === 3 || level === 4) return { level: 'critical', signal: 'macos-vm-pressure' }
  return {
    level: 'unknown',
    signal: 'unavailable',
    detail: `kern.memorystatus_vm_pressure_level read ${JSON.stringify(stdout.trim())}`
  }
}

const meminfoValueKb = (text: string, field: string): number | undefined => {
  const match = new RegExp(`^${field}:\\s+(\\d+)\\s+kB$`, 'm').exec(text)
  return match ? Number(match[1]) : undefined
}

const linuxReading = async (
  readTextFile: NotebookMemoryProbeDeps['readTextFile']
): Promise<NotebookMemoryReading> => {
  const text = await (readTextFile ?? ((path: string) => readFile(path, 'utf8')))('/proc/meminfo')
  const totalKb = meminfoValueKb(text, 'MemTotal')
  // MemAvailable is the kernel's own reclaim estimate; MemFree alone would repeat the macOS mistake.
  const availableKb = meminfoValueKb(text, 'MemAvailable')
  if (totalKb === undefined || availableKb === undefined) {
    return {
      level: 'unknown',
      signal: 'unavailable',
      detail: '/proc/meminfo lacked MemTotal/MemAvailable'
    }
  }
  return assessAvailableMemory({
    availableBytes: availableKb * 1024,
    totalBytes: totalKb * 1024,
    signal: 'linux-meminfo'
  })
}

// Windows: Node's `freemem()` reports available physical memory there (unlike macOS), so the ratio is
// a real reading. Same ratio policy as Linux.
const byteCounterReading = (deps: NotebookMemoryProbeDeps): NotebookMemoryReading => {
  const free = (deps.freeBytes ?? freemem)()
  const total = (deps.totalBytes ?? totalmem)()
  return assessAvailableMemory({ availableBytes: free, totalBytes: total, signal: 'win32-freemem' })
}

/**
 * Reads the current pressure level. A failed read is `unknown` with the reason attached — never zero,
 * never a refusal, and never silent.
 */
export const readNotebookMemoryPressure = async (
  deps: NotebookMemoryProbeDeps = {}
): Promise<NotebookMemoryReading> => {
  const forced = overrideReading(deps.env ?? process.env)
  if (forced) return forced

  const platform = deps.platform ?? process.platform
  try {
    if (platform === 'darwin') return await macosReading(deps.runCommand)
    if (platform === 'linux') return await linuxReading(deps.readTextFile)
    if (platform === 'win32') return byteCounterReading(deps)
    return {
      level: 'unknown',
      signal: 'unavailable',
      detail: `no memory-pressure signal on ${platform}`
    }
  } catch (error) {
    return {
      level: 'unknown',
      signal: 'unavailable',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}
