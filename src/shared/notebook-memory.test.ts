import { describe, expect, it } from 'vitest'

import {
  NOTEBOOK_MEMORY_PRESSURE_PREFIX,
  notebookMemoryPressureMessage,
  parseNotebookMemoryPressure,
  requiresNotebookMemoryConfirmation,
  assessAvailableMemory,
  type NotebookMemoryReading
} from './notebook-memory'

const reading = (level: NotebookMemoryReading['level']): NotebookMemoryReading => ({
  level,
  signal: 'macos-vm-pressure'
})

describe('notebook memory pressure', () => {
  it('requires confirmation only for the two pressured levels', () => {
    expect(requiresNotebookMemoryConfirmation(reading('warn'))).toBe(true)
    expect(requiresNotebookMemoryConfirmation(reading('critical'))).toBe(true)
    expect(requiresNotebookMemoryConfirmation(reading('normal'))).toBe(false)
    // An unmeasurable machine is not a pressured machine: the gate fails open and says so.
    expect(requiresNotebookMemoryConfirmation(reading('unknown'))).toBe(false)
  })

  it('roundtrips a refusal through the error message a refused IPC call carries', () => {
    const value = { level: 'critical' as const, reading: reading('critical') }
    const message = notebookMemoryPressureMessage(value)
    expect(message.startsWith(NOTEBOOK_MEMORY_PRESSURE_PREFIX)).toBe(true)
    expect(parseNotebookMemoryPressure(message)).toEqual(value)
  })

  it('finds the payload inside the wrapper Electron puts around a rejected invoke', () => {
    const value = { level: 'warn' as const, reading: reading('warn') }
    const wrapped = `Error invoking remote method 'notebook:run-cell': NotebookMemoryPressureError: ${notebookMemoryPressureMessage(value)}`
    expect(parseNotebookMemoryPressure(wrapped)).toEqual(value)
  })

  it('answers undefined for messages that are not a memory refusal', () => {
    expect(parseNotebookMemoryPressure('ENOENT: no such file or directory')).toBeUndefined()
    expect(
      parseNotebookMemoryPressure(`${NOTEBOOK_MEMORY_PRESSURE_PREFIX} not-json`)
    ).toBeUndefined()
    expect(
      parseNotebookMemoryPressure(`${NOTEBOOK_MEMORY_PRESSURE_PREFIX} {"level":"normal"}`)
    ).toBe(undefined)
  })

  it('maps an available-memory ratio onto the same two levels the platform signal uses', () => {
    expect(
      assessAvailableMemory({ availableBytes: 1500, totalBytes: 10_000, signal: 'linux-meminfo' })
        .level
    ).toBe('normal')
    expect(
      assessAvailableMemory({ availableBytes: 1000, totalBytes: 10_000, signal: 'linux-meminfo' })
        .level
    ).toBe('normal')
    expect(
      assessAvailableMemory({ availableBytes: 800, totalBytes: 10_000, signal: 'linux-meminfo' })
        .level
    ).toBe('warn')
    expect(
      assessAvailableMemory({ availableBytes: 400, totalBytes: 10_000, signal: 'linux-meminfo' })
        .level
    ).toBe('critical')
    // A reading without a denominator is not a ratio; it must not be read as zero usage.
    expect(
      assessAvailableMemory({ availableBytes: 400, totalBytes: 0, signal: 'linux-meminfo' }).level
    ).toBe('unknown')
  })
})
