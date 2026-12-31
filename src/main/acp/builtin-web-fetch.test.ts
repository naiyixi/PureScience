import { describe, expect, it, vi } from 'vitest'

// `net-fetch` reads Electron's `net` at call time, but the import itself must resolve before any test
// injects its own fetch. The mock is only here so the module can be loaded under node.
vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))

const { createWebFetcher } = await import('./builtin-web-fetch')

const html = (
  body: string,
  init: { status?: number; contentType?: string; location?: string } = {}
): Response => {
  const headers = new Headers({ 'content-type': init.contentType ?? 'text/html; charset=utf-8' })
  if (init.location !== undefined) headers.set('location', init.location)
  return new Response(init.status !== undefined && init.status >= 300 ? null : body, {
    status: init.status ?? 200,
    headers
  })
}

describe('createWebFetcher', () => {
  it('reduces an HTML page to its readable text and drops scripts', async () => {
    const fetchImpl = vi.fn(async () =>
      html(
        '<html><head><title>T</title><script>steal()</script><style>.a{}</style></head>' +
          '<body><h1>Results</h1><p>N = 42</p><noscript>off</noscript></body></html>'
      )
    )
    const fetch = createWebFetcher({ fetchImpl: fetchImpl as unknown as typeof globalThis.fetch })

    const result = await fetch('https://example.org/paper')

    expect(result.status).toBe(200)
    expect(result.contentType).toBe('text/html')
    expect(result.text).toContain('Results')
    expect(result.text).toContain('N = 42')
    expect(result.text).not.toContain('steal()')
    expect(result.text).not.toContain('.a{}')
  })

  it('keeps block elements on separate lines instead of running them together', async () => {
    const fetchImpl = vi.fn(async () =>
      html('<body><h1>Abstract</h1><p>ratio 1.84</p><p>n = 240</p></body>')
    )
    const fetch = createWebFetcher({ fetchImpl: fetchImpl as unknown as typeof globalThis.fetch })

    const result = await fetch('https://example.org/paper')

    expect(result.text).toBe('Abstract\nratio 1.84\nn = 240')
  })

  it('leaves a plain-text body alone', async () => {
    const fetchImpl = vi.fn(async () => html('a,b\n1,2\n', { contentType: 'text/plain' }))
    const fetch = createWebFetcher({ fetchImpl: fetchImpl as unknown as typeof globalThis.fetch })

    const result = await fetch('https://example.org/table.csv')

    expect(result.text).toBe('a,b\n1,2\n')
    expect(result.bytes).toBe(8)
  })

  it('refuses a scheme that is not http(s)', async () => {
    const fetch = createWebFetcher({ fetchImpl: vi.fn() as unknown as typeof globalThis.fetch })
    await expect(fetch('file:///etc/passwd')).rejects.toThrow(/only http\(s\)/)
    await expect(fetch('not a url')).rejects.toThrow(/not a valid URL/)
  })

  it('refuses credentials embedded in the URL', async () => {
    const fetch = createWebFetcher({ fetchImpl: vi.fn() as unknown as typeof globalThis.fetch })
    await expect(fetch('https://user:pass@example.org/x')).rejects.toThrow(/credentials/)
  })

  it('refuses a host the network policy does not permit, and names the setting', async () => {
    const fetchImpl = vi.fn()
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      hostAllowed: () => false
    })

    await expect(fetch('https://blocked.example.org/x')).rejects.toMatchObject({
      kind: 'tool',
      message: expect.stringContaining('not permitted by the network policy'),
      detail: expect.stringContaining('Settings')
    })
    // The refusal happens before any request is made.
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('re-checks the policy after a redirect instead of trusting the first host', async () => {
    const fetchImpl = vi.fn(async () =>
      html('', { status: 302, location: 'https://elsewhere.example/x' })
    )
    const allowed: string[] = []
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      hostAllowed: (host) => {
        allowed.push(host)
        return host === 'example.org'
      }
    })

    await expect(fetch('https://example.org/start')).rejects.toThrow(/not permitted/)
    expect(allowed).toEqual(['example.org', 'elsewhere.example'])
  })

  it('follows one redirect to a permitted host', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(html('', { status: 301, location: '/final' }))
      .mockResolvedValueOnce(html('done', { contentType: 'text/plain' }))
    const fetch = createWebFetcher({ fetchImpl: fetchImpl as unknown as typeof globalThis.fetch })

    const result = await fetch('https://example.org/start')

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://example.org/final')
    expect(result.text).toBe('done')
  })

  it('refuses a response larger than the byte budget', async () => {
    const fetchImpl = vi.fn(async () => html('x'.repeat(2_000), { contentType: 'text/plain' }))
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      maxResponseBytes: 1_000
    })

    await expect(fetch('https://example.org/big')).rejects.toThrow(/too large/)
  })

  it('caps the text it returns and says how much it showed', async () => {
    const fetchImpl = vi.fn(async () => html('y'.repeat(500), { contentType: 'text/plain' }))
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      maxTextChars: 100
    })

    const result = await fetch('https://example.org/long')
    expect(result.text).toContain('[truncated: showing 100 of 500 characters]')
  })

  it('turns a hung request into a named timeout', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      timeoutMs: 20
    })

    await expect(fetch('https://example.org/slow')).rejects.toThrow(/timed out after 20 ms/)
  })

  it('retries a connection that drops mid-request and returns the next attempt (S5-A)', async () => {
    // Without the retry the first rejection ends the call and the URL never resolves: the assertion
    // on the returned text and on the call count both fail by name.
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('net::ERR_CONNECTION_RESET'))
      .mockResolvedValueOnce(html('recovered', { contentType: 'text/plain' }))
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      retryBackoffMs: 0
    })

    const result = await fetch('https://example.org/flaky')

    expect(result.text).toBe('recovered')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('stops after the bounded attempts and keeps the network cause', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('read ECONNRESET')
    })
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      retryBackoffMs: 0
    })

    await expect(fetch('https://example.org/down')).rejects.toThrow(/ECONNRESET/)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('does not retry a refusal: an HTTP 404 is a fact about the URL', async () => {
    const fetchImpl = vi.fn(async () => html('', { status: 404, contentType: 'text/plain' }))
    const fetch = createWebFetcher({
      fetchImpl: fetchImpl as unknown as typeof globalThis.fetch,
      retryBackoffMs: 0
    })

    await expect(fetch('https://example.org/missing')).rejects.toThrow(/HTTP 404/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
