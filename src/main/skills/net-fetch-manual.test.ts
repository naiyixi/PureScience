import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ net: {} }))

const { createManualRedirectFetch } = await import('./net-fetch')

type Listener = (...args: never[]) => void

type FakeIncoming = {
  statusCode: number
  statusMessage?: string
  headers: Record<string, string | string[]>
  on: (event: string, listener: Listener) => FakeIncoming
  emit: (event: string, ...args: unknown[]) => void
}

const fakeIncoming = (init: {
  statusCode: number
  headers?: Record<string, string>
}): FakeIncoming => {
  const listeners = new Map<string, Listener[]>()
  const incoming: FakeIncoming = {
    statusCode: init.statusCode,
    statusMessage: 'OK',
    headers: init.headers ?? {},
    on: (event, listener): FakeIncoming => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return incoming
    },
    emit: (event, ...args): void => {
      for (const listener of listeners.get(event) ?? [])
        (listener as (...a: unknown[]) => void)(...args)
    }
  }
  return incoming
}

type FakeRequest = {
  setHeader: ReturnType<typeof vi.fn>
  abort: ReturnType<typeof vi.fn>
  end: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
  emit: (...args: [string, ...unknown[]]) => void
}

const fakeRequest = (): FakeRequest => {
  const listeners = new Map<string, Listener[]>()
  const request = {
    setHeader: vi.fn(),
    abort: vi.fn(),
    end: vi.fn(),
    on: vi.fn((event: string, listener: Listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return request
    }),
    emit: (...[event, ...args]: [string, ...unknown[]]): void => {
      for (const listener of listeners.get(event) ?? [])
        (listener as (...a: unknown[]) => void)(...args)
    }
  }
  return request
}

describe('createManualRedirectFetch', () => {
  it('returns a 3xx as a Response with its Location instead of rejecting like Electron net.fetch', async () => {
    const request = fakeRequest()
    const fetch = createManualRedirectFetch((() => request) as never)

    const pending = fetch('https://doi.org/10.64898/2026.07.07.737131')

    // Electron cancels a manual redirect unless the event is answered synchronously: the abort must
    // have happened by the time emit() returns, before the promise settles.
    request.emit('redirect', 302, 'GET', 'https://publisher.example/paper', {})
    expect(request.abort).toHaveBeenCalledTimes(1)

    const response = await pending
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('https://publisher.example/paper')
  })

  it('streams a 200 body and exposes status and headers', async () => {
    const request = fakeRequest()
    const fetch = createManualRedirectFetch((() => request) as never)

    const pending = fetch('https://example.org/x')
    const incoming = fakeIncoming({ statusCode: 200, headers: { 'content-type': 'text/html' } })
    request.emit('response', incoming)
    incoming.emit('data', Buffer.from('hello '))
    incoming.emit('data', Buffer.from('world'))
    incoming.emit('end')

    const response = await pending
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html')
    expect(await response.text()).toBe('hello world')
  })

  it('passes request headers through and ends the request', async () => {
    const request = fakeRequest()
    const fetch = createManualRedirectFetch((() => request) as never)

    void fetch('https://example.org/x', { method: 'POST', headers: { accept: 'text/html' } })
    expect(request.setHeader).toHaveBeenCalledWith('accept', 'text/html')
    expect(request.end).toHaveBeenCalledTimes(1)
  })

  it('rejects with an AbortError when the signal fires, and aborts the request', async () => {
    const request = fakeRequest()
    const fetch = createManualRedirectFetch((() => request) as never)
    const controller = new AbortController()

    const pending = fetch('https://example.org/slow', { signal: controller.signal })
    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(request.abort).toHaveBeenCalled()
  })

  it('rejects on a network error', async () => {
    const request = fakeRequest()
    const fetch = createManualRedirectFetch((() => request) as never)

    const pending = fetch('https://example.org/x')
    request.emit('error', new Error('ECONNRESET'))

    await expect(pending).rejects.toThrow('ECONNRESET')
  })
})
