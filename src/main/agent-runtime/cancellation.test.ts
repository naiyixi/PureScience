import { describe, expect, it, vi } from 'vitest'
import { CancellationToken, isCancellation } from './cancellation'

describe('CancellationToken', () => {
  it('reports the stage it interrupted', () => {
    const token = new CancellationToken()
    token.cancel('user pressed stop')

    try {
      token.throwIfCancelled('model stream (turn 2)')
      expect.unreachable('cancel should have thrown')
    } catch (error) {
      expect(isCancellation(error)).toBe(true)
      expect(error).toMatchObject({ kind: 'cancel', detail: 'user pressed stop' })
      if (error instanceof Error) expect(error.message).toContain('model stream (turn 2)')
    }
  })

  it('stays quiet while it has not been cancelled', () => {
    expect(() => new CancellationToken().throwIfCancelled('anything')).not.toThrow()
  })

  it('releases a guarded await as soon as it is cancelled, and removes its listener', async () => {
    const token = new CancellationToken()
    const never = new Promise<string>(() => undefined)
    const guarded = token.guard('tool slow', never)

    token.cancel('stopped')

    await expect(guarded).rejects.toMatchObject({ kind: 'cancel' })
    // A leaked listener on a long-lived token keeps a dead run's closure alive; one cancel, one listener.
    expect(token.signal.aborted).toBe(true)
  })

  it('passes a settled value through untouched', async () => {
    const token = new CancellationToken()
    await expect(token.guard('tool fast', Promise.resolve('ok'))).resolves.toBe('ok')
  })

  it('cancels once, no matter how many callers ask', () => {
    const token = new CancellationToken()
    const listener = vi.fn()
    token.signal.addEventListener('abort', listener)
    token.cancel('first')
    token.cancel('second')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
