import { describe, expect, it, vi } from 'vitest'

import { MAX_IMAGES, generateImages } from './image-generation'

// A 1x1 PNG, so the magic-byte sniff has something real to look at.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const target = { url: 'https://images.example/v1/images/generations', key: 'k-1', model: 'img-1' }

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

describe('generateImages', () => {
  it('posts the prompt to the resolved endpoint and returns base64 with a sniffed media type', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ b64_json: PNG_BASE64 }] }))

    const outcome = await generateImages(
      { prompt: 'a mitochondrion, watercolor', size: '1024x1024', count: 2 },
      target,
      { fetch: fetchMock as unknown as typeof fetch }
    )

    expect(outcome.images).toHaveLength(1)
    expect(outcome.images[0]?.base64).toBe(PNG_BASE64)
    // Sniffed from the bytes, not taken from any provider label.
    expect(outcome.images[0]?.mimeType).toBe('image/png')

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(target.url)
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer k-1')
    expect(JSON.parse(String(init.body))).toMatchObject({
      prompt: 'a mitochondrion, watercolor',
      n: 2,
      size: '1024x1024',
      model: 'img-1',
      response_format: 'b64_json'
    })
  })

  it('clamps the requested count instead of trusting it', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ data: [{ b64_json: PNG_BASE64 }] }))
    await generateImages({ prompt: 'x', count: 99 }, target, {
      fetch: fetchMock as unknown as typeof fetch
    })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(String(init.body)).n).toBe(MAX_IMAGES)
  })

  it('downloads url-style responses rather than dropping them', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === target.url
        ? jsonResponse({ data: [{ url: 'https://cdn.example/a.png' }] })
        : new Response(Buffer.from(PNG_BASE64, 'base64'))
    )

    const outcome = await generateImages({ prompt: 'x' }, target, {
      fetch: fetchMock as unknown as typeof fetch
    })

    expect(outcome.images).toHaveLength(1)
    expect(outcome.images[0]?.mimeType).toBe('image/png')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('surfaces the provider message instead of a bare status', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { message: 'Your quota is exhausted.' } }, 429)
    )

    await expect(
      generateImages({ prompt: 'x' }, target, { fetch: fetchMock as unknown as typeof fetch })
    ).rejects.toThrow(/HTTP 429: Your quota is exhausted\./)
  })

  it('names an unreachable endpoint and a timeout differently', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(
      generateImages({ prompt: 'x' }, target, { fetch: offline as unknown as typeof fetch })
    ).rejects.toThrow(/could not be reached/)

    const slow = vi.fn(
      async (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        })
    )
    await expect(
      generateImages({ prompt: 'x' }, target, {
        fetch: slow as unknown as typeof fetch,
        timeoutMs: 5
      })
    ).rejects.toThrow(/timed out/)
  })

  it('refuses an empty prompt and an empty payload', async () => {
    await expect(generateImages({ prompt: '   ' }, target)).rejects.toThrow(/needs a prompt/)
    const empty = vi.fn(async () => jsonResponse({ data: [] }))
    await expect(
      generateImages({ prompt: 'x' }, target, { fetch: empty as unknown as typeof fetch })
    ).rejects.toThrow(/returned no images/)
  })
})
