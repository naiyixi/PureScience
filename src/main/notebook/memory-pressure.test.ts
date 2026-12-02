import { describe, expect, it } from 'vitest'

import {
  NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV,
  readNotebookMemoryPressure
} from './memory-pressure'

// These cases exercise the platform readers, so they hand the reader an EMPTY environment: the unit
// suite as a whole sets the product's override seam to `normal` (test/setup-host-signals.ts), so that a
// test machine under memory pressure cannot decide whether an unrelated suite passes.
const NO_OVERRIDE: NodeJS.ProcessEnv = {}

const linuxMeminfo = (totalKb: number, availableKb: number): string =>
  [
    'MemTotal:       ' + totalKb + ' kB',
    'MemFree:         100 kB',
    'MemAvailable:   ' + availableKb + ' kB',
    'Buffers:          10 kB'
  ].join('\n')

describe('readNotebookMemoryPressure', () => {
  it('reads macOS from the kernel pressure level, not from free pages', async () => {
    const read = (stdout: string) => () => Promise.resolve(stdout)
    await expect(
      readNotebookMemoryPressure({ platform: 'darwin', env: NO_OVERRIDE, runCommand: read('1\n') })
    ).resolves.toEqual({ level: 'normal', signal: 'macos-vm-pressure' })
    await expect(
      readNotebookMemoryPressure({ platform: 'darwin', env: NO_OVERRIDE, runCommand: read('2') })
    ).resolves.toEqual({ level: 'warn', signal: 'macos-vm-pressure' })
    await expect(
      readNotebookMemoryPressure({ platform: 'darwin', env: NO_OVERRIDE, runCommand: read('4\n') })
    ).resolves.toEqual({ level: 'critical', signal: 'macos-vm-pressure' })
  })

  it('calls an unparseable macOS answer a missing reading, not a pass', async () => {
    const reading = await readNotebookMemoryPressure({
      platform: 'darwin',
      env: NO_OVERRIDE,
      runCommand: () => Promise.resolve('unknown\n')
    })
    expect(reading.level).toBe('unknown')
    expect(reading.detail).toContain('unknown')
  })

  it('reads Linux from MemAvailable over MemTotal', async () => {
    const read = (text: string) => () => Promise.resolve(text)
    await expect(
      readNotebookMemoryPressure({
        platform: 'linux',
        env: NO_OVERRIDE,
        readTextFile: read(linuxMeminfo(16_000_000, 9_000_000))
      })
    ).resolves.toMatchObject({ level: 'normal', signal: 'linux-meminfo' })
    await expect(
      readNotebookMemoryPressure({
        platform: 'linux',
        env: NO_OVERRIDE,
        readTextFile: read(linuxMeminfo(16_000_000, 1_200_000))
      })
    ).resolves.toMatchObject({ level: 'warn' })
    await expect(
      readNotebookMemoryPressure({
        platform: 'linux',
        env: NO_OVERRIDE,
        readTextFile: read(linuxMeminfo(16_000_000, 500_000))
      })
    ).resolves.toMatchObject({ level: 'critical' })
  })

  it('reads Windows from freemem over totalmem', async () => {
    const reading = await readNotebookMemoryPressure({
      platform: 'win32',
      env: NO_OVERRIDE,
      freeBytes: () => 4_000_000,
      totalBytes: () => 16_000_000
    })
    expect(reading).toMatchObject({ level: 'normal', signal: 'win32-freemem' })
  })

  it('does not turn a meminfo without MemAvailable into a zero', async () => {
    const reading = await readNotebookMemoryPressure({
      platform: 'linux',
      env: NO_OVERRIDE,
      readTextFile: () => Promise.resolve('MemTotal: 16000000 kB\nMemFree: 42 kB\n')
    })
    expect(reading.level).toBe('unknown')
    expect(reading.detail).toContain('MemAvailable')
  })

  it('treats a failed read as unknown, with the reason attached', async () => {
    const reading = await readNotebookMemoryPressure({
      platform: 'darwin',
      env: NO_OVERRIDE,
      runCommand: () => Promise.reject(new Error('sysctl: Operation not permitted'))
    })
    expect(reading.level).toBe('unknown')
    expect(reading.detail).toContain('Operation not permitted')
  })

  it('lets the acceptance lane force a level, and only a known one', async () => {
    const forced = await readNotebookMemoryPressure({
      platform: 'darwin',
      env: { [NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV]: 'WARN' },
      runCommand: () => Promise.reject(new Error('must not be consulted'))
    })
    expect(forced.level).toBe('warn')
    expect(forced.signal).toBe('override')

    const ignored = await readNotebookMemoryPressure({
      platform: 'darwin',
      env: { [NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV]: 'yes-please' },
      runCommand: () => Promise.resolve('1\n')
    })
    expect(ignored.level).toBe('normal')
  })

  it('reports no signal on a platform it has no reader for', async () => {
    const reading = await readNotebookMemoryPressure({ platform: 'aix', env: NO_OVERRIDE })
    expect(reading.level).toBe('unknown')
    expect(reading.detail).toContain('aix')
  })
})
