import { describe, expect, it, vi } from 'vitest'

import {
  CRITIC_PROMPT,
  parseVisionCritique,
  requestVisionCritique,
  type VisionChatTarget
} from './vision-critic'

const TARGET: VisionChatTarget = {
  url: 'https://example.test/v1/chat/completions',
  model: 'vision-mini',
  key: 'sk-test',
  providerName: 'Example'
}

const jsonResponse = (content: string): Response =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('parseVisionCritique', () => {
  it('accepts a bare verdict object and strips nothing from the issues', () => {
    expect(
      parseVisionCritique('{"verdict":"defect","issues":["X axis tick labels overlap"]}')
    ).toEqual({
      verdict: 'defect',
      issues: ['X axis tick labels overlap']
    })
    expect(parseVisionCritique('{"verdict":"ok","issues":[]}')).toEqual({
      verdict: 'ok',
      issues: []
    })
    // Issues on an "ok" verdict are dropped: the contract is ok means nothing to fix.
    expect(parseVisionCritique('{"verdict":"ok","issues":["a"]}')).toEqual({
      verdict: 'ok',
      issues: []
    })
  })

  it('reads a verdict wrapped in prose or fences and caps the issue list', () => {
    const fenced =
      'Here is my review:\n```json\n{"verdict":"defect","issues":["a","b","c","d","e","f"]}\n```\nThanks.'
    expect(parseVisionCritique(fenced)).toEqual({
      verdict: 'defect',
      issues: ['a', 'b', 'c', 'd', 'e']
    })
  })

  it('refuses anything that is not a usable verdict — never a silent ok', () => {
    expect(parseVisionCritique('looks fine to me')).toBeUndefined()
    expect(parseVisionCritique('{"verdict":"maybe","issues":[]}')).toBeUndefined()
    expect(parseVisionCritique('{"verdict":"defect","issues":[]}')).toBeUndefined()
    expect(parseVisionCritique('{"verdict":"defect","issues":["  "]}')).toBeUndefined()
    expect(parseVisionCritique('{not json}')).toBeUndefined()
  })
})

describe('requestVisionCritique', () => {
  it('posts the image as a data URL to the exact endpoint with the bearer key', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse('{"verdict":"ok","issues":[]}'))
    const critique = await requestVisionCritique({
      target: TARGET,
      imagePath: 'chart.png',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      readBytes: async () => PNG_BYTES
    })

    expect(critique).toEqual({ status: 'ok', issues: [] })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(TARGET.url)
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test')
    const body = JSON.parse(String(init.body)) as {
      model: string
      temperature: number
      messages: Array<{
        content: Array<{ type: string; text?: string; image_url?: { url: string } }>
      }>
    }
    expect(body.model).toBe('vision-mini')
    expect(body.temperature).toBe(0)
    const parts = body.messages[0]!.content
    expect(parts[0]).toEqual({ type: 'text', text: CRITIC_PROMPT })
    expect(parts[1]!.type).toBe('image_url')
    expect(parts[1]!.image_url!.url).toBe(
      `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`
    )
  })

  it('reports a defect with its issues', async () => {
    const critique = await requestVisionCritique({
      target: TARGET,
      imagePath: 'results/fig.png',
      fetchImpl: (async () =>
        jsonResponse(
          '{"verdict":"defect","issues":["legend lists 3 series but 2 are plotted"]}'
        )) as unknown as typeof fetch,
      readBytes: async () => PNG_BYTES
    })
    expect(critique).toEqual({
      status: 'defect',
      issues: ['legend lists 3 series but 2 are plotted']
    })
  })

  it('returns unavailable — not ok — for a non-raster file, HTTP failure, unparsable answer and read error', async () => {
    const svg = await requestVisionCritique({
      target: TARGET,
      imagePath: 'figure.svg',
      fetchImpl: (async () =>
        jsonResponse('{"verdict":"ok","issues":[]}')) as unknown as typeof fetch,
      readBytes: async () => PNG_BYTES
    })
    expect(svg.status).toBe('unavailable')
    expect(svg.detail).toContain('svg')

    const http = await requestVisionCritique({
      target: TARGET,
      imagePath: 'chart.png',
      fetchImpl: (async () => new Response('nope', { status: 502 })) as unknown as typeof fetch,
      readBytes: async () => PNG_BYTES
    })
    expect(http).toMatchObject({ status: 'unavailable', detail: 'Example answered HTTP 502' })

    const prose = await requestVisionCritique({
      target: TARGET,
      imagePath: 'chart.png',
      fetchImpl: (async () => jsonResponse('The chart looks fine.')) as unknown as typeof fetch,
      readBytes: async () => PNG_BYTES
    })
    expect(prose.status).toBe('unavailable')
    expect(prose.detail).toContain('unparsable verdict')

    const missing = await requestVisionCritique({
      target: TARGET,
      imagePath: 'chart.png',
      fetchImpl: (async () =>
        jsonResponse('{"verdict":"ok","issues":[]}')) as unknown as typeof fetch,
      readBytes: async () => {
        throw new Error('ENOENT: no such file')
      }
    })
    expect(missing.status).toBe('unavailable')
    expect(missing.detail).toContain('image unreadable')
  })
})
