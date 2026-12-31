import { describe, expect, it, vi } from 'vitest'

import { startHeapPressureGuard } from './heap-pressure-guard'

type LogMethod = (message: string, data?: unknown) => void

const logger = (): {
  info: ReturnType<typeof vi.fn<LogMethod>>
  warn: ReturnType<typeof vi.fn<LogMethod>>
} => ({
  info: vi.fn<LogMethod>(),
  warn: vi.fn<LogMethod>()
})

describe('main heap pressure guard', () => {
  it('collects once the used heap crosses the threshold and reports both readings', () => {
    const log = logger()
    const readings = [640, 180]
    const gc = vi.fn()
    const guard = startHeapPressureGuard({
      log,
      gc,
      heapUsedMb: () => readings.shift() ?? 180,
      schedule: () => ({ stop: () => {} })
    })

    expect(guard.check()).toBe(180)

    expect(gc).toHaveBeenCalledTimes(1)
    expect(guard.collections()).toBe(1)
    expect(log.info).toHaveBeenCalledWith(
      'main heap guard collected',
      expect.objectContaining({ thresholdMb: 512, beforeMb: 640, afterMb: 180, collections: 1 })
    )
  })

  it('leaves the heap alone while it is below the threshold', () => {
    const log = logger()
    const gc = vi.fn()
    const guard = startHeapPressureGuard({
      log,
      gc,
      heapUsedMb: () => 300,
      schedule: () => ({ stop: () => {} })
    })

    expect(guard.check()).toBe(300)
    expect(gc).not.toHaveBeenCalled()
    expect(log.info).not.toHaveBeenCalled()
  })

  it('warns once and never ticks when no collector is available', () => {
    const log = logger()
    const schedule = vi.fn(() => ({ stop: () => {} }))
    const guard = startHeapPressureGuard({ log, gc: null, schedule })

    expect(guard.check()).toBeUndefined()
    expect(guard.collections()).toBe(0)
    expect(log.warn).toHaveBeenCalledWith('main heap guard disabled: no gc collector available')
    expect(schedule).not.toHaveBeenCalled()
  })

  it('stops ticking when stopped, and the injected scheduler is used', () => {
    let tick: (() => void) | undefined
    const stop = vi.fn()
    const gc = vi.fn()
    const guard = startHeapPressureGuard({
      log: logger(),
      gc,
      heapUsedMb: () => 900,
      schedule: (fn) => {
        tick = fn
        return { stop }
      }
    })
    tick?.()
    expect(gc).toHaveBeenCalledTimes(1)

    guard.stop()
    expect(stop).toHaveBeenCalledTimes(1)
  })
})
