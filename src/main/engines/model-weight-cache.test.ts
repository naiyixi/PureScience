import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  downloadModelWeights,
  downloadModelWeightsStreaming,
  modelWeightPartialPath,
  modelWeightPath,
  sha256Of,
  sha256OfFile,
  streamUrlToFile,
  type WeightSpec
} from './model-weight-cache'

const payload = new TextEncoder().encode('pretend esmfold weights')
const spec: WeightSpec = {
  modelId: 'esmfold',
  url: 'https://example.invalid/esmfold.bin',
  bytes: payload.byteLength,
  sha256: sha256Of(payload),
  license: 'MIT'
}

const cacheDir = async (): Promise<string> => mkdtemp(join(tmpdir(), 'ps-weights-'))

describe('on-demand engine weights', () => {
  it('refuses to download without the user’s consent', async () => {
    const fetchWeights = vi.fn()
    const outcome = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: await cacheDir(),
      specs: [spec],
      consent: false,
      fetchWeights
    })
    expect(outcome.status).toBe('needs-consent')
    expect(fetchWeights).not.toHaveBeenCalled()
  })

  it('refuses when there is no pinned spec or the checksum is not a real digest', async () => {
    const fetchWeights = vi.fn()
    const missing = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: await cacheDir(),
      specs: [],
      consent: true,
      fetchWeights
    })
    expect(missing.status).toBe('unresolved')

    const bogus = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: await cacheDir(),
      specs: [{ ...spec, sha256: 'TBD' }],
      consent: true,
      fetchWeights
    })
    expect(bogus.status).toBe('unresolved')
    if (bogus.status !== 'unresolved') return
    expect(bogus.message).toContain('拒绝下载')
    expect(fetchWeights).not.toHaveBeenCalled()
  })

  it('downloads, verifies and caches, then reuses the verified file without re-downloading', async () => {
    const dir = await cacheDir()
    const fetchWeights = vi.fn(async () => payload)
    const first = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: dir,
      specs: [spec],
      consent: true,
      fetchWeights
    })
    expect(first.status).toBe('downloaded')
    if (first.status !== 'downloaded') return
    expect(first.verifiedSha256).toBe(spec.sha256)
    expect(new Uint8Array(await readFile(first.path))).toEqual(payload)

    const second = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: dir,
      specs: [spec],
      consent: true,
      fetchWeights
    })
    expect(second.status).toBe('cached')
    expect(fetchWeights).toHaveBeenCalledTimes(1)
  })

  it('discards a download whose checksum does not match', async () => {
    const dir = await cacheDir()
    const outcome = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: dir,
      specs: [spec],
      consent: true,
      fetchWeights: async () => new TextEncoder().encode('tampered payload')
    })
    expect(outcome.status).toBe('checksum-mismatch')
    if (outcome.status !== 'checksum-mismatch') return
    expect(outcome.expectedSha256).toBe(spec.sha256)
    expect(JSON.stringify(outcome)).not.toContain('cached')
    await expect(readFile(modelWeightPath(dir, 'esmfold'))).rejects.toThrow()
  })

  it('treats a corrupted cache entry as absent and re-downloads it', async () => {
    const dir = await cacheDir()
    const path = modelWeightPath(dir, 'esmfold')
    await writeFile(path, 'corrupted').catch(async () => {
      const { mkdir } = await import('node:fs/promises')
      await mkdir(join(dir, 'engine-weights', 'esmfold'), { recursive: true })
      await writeFile(path, 'corrupted')
    })
    const outcome = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: dir,
      specs: [spec],
      consent: true,
      fetchWeights: async () => payload
    })
    expect(outcome.status).toBe('downloaded')
  })

  it('reports a fetch failure without pretending the weights exist', async () => {
    const outcome = await downloadModelWeights({
      modelId: 'esmfold',
      cacheDir: await cacheDir(),
      specs: [spec],
      consent: true,
      fetchWeights: async () => {
        throw new Error('network down')
      }
    })
    expect(outcome.status).toBe('failed')
    if (outcome.status !== 'failed') return
    expect(outcome.message).toContain('未缓存')
  })
})

// v2.5.0 U3: the streaming path. The payload is never held in memory, so these cases assert on what is on
// disk afterwards — a partial file that survives a failure is the exact defect this path must not have.
describe('downloadModelWeightsStreaming', () => {
  const streamPayload = new TextEncoder().encode('pretend local parsing model weights')
  const streamSpec: WeightSpec = {
    modelId: 'structure-recognition-primary',
    url: 'https://example.invalid/models.zip',
    bytes: streamPayload.byteLength,
    sha256: sha256Of(streamPayload),
    license: 'CC-BY-4.0'
  }
  const specs = [streamSpec] as const

  const exists = async (path: string): Promise<boolean> => {
    try {
      await readFile(path)
      return true
    } catch {
      return false
    }
  }

  it('refuses a spec whose digest is not a published sha256, and streams nothing at all', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const streamer = vi.fn(async () => undefined)
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs: [{ ...streamSpec, sha256: 'NOT-A-DIGEST' }],
      consent: true,
      streamWeights: streamer
    })
    expect(outcome.status).toBe('unresolved')
    // The whole point: nothing was fetched. Not "fetched and discarded" — not fetched.
    expect(streamer).not.toHaveBeenCalled()
    expect(await exists(modelWeightPath(cacheDir, streamSpec.modelId))).toBe(false)
    expect(await exists(modelWeightPartialPath(cacheDir, streamSpec.modelId))).toBe(false)
  })

  it('refuses without consent, naming the size and the licence', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const streamer = vi.fn(async () => undefined)
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: false,
      streamWeights: streamer
    })
    expect(outcome.status).toBe('needs-consent')
    if (outcome.status !== 'needs-consent') return
    expect(outcome.message).toContain(String(streamSpec.bytes))
    expect(outcome.message).toContain('CC-BY-4.0')
    expect(streamer).not.toHaveBeenCalled()
  })

  it('leaves nothing behind when the transfer fails part-way', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: async (_url, dest) => {
        // A real interrupted transfer: bytes reached the disk, then the connection dropped.
        await writeFile(dest, streamPayload.subarray(0, 8))
        throw new Error('connection reset mid-transfer')
      }
    })
    expect(outcome.status).toBe('failed')
    if (outcome.status !== 'failed') return
    expect(outcome.message).toContain('已清除临时文件')
    expect(await exists(modelWeightPartialPath(cacheDir, streamSpec.modelId))).toBe(false)
    expect(await exists(modelWeightPath(cacheDir, streamSpec.modelId))).toBe(false)
  })

  it('removes the partial and reports both digests when the bytes do not match', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: async (_url, dest) => {
        await writeFile(dest, new TextEncoder().encode('tampered bytes pretending to be weights'))
      }
    })
    expect(outcome.status).toBe('checksum-mismatch')
    if (outcome.status !== 'checksum-mismatch') return
    expect(outcome.expectedSha256).toBe(streamSpec.sha256)
    expect(outcome.actualSha256).toBe(
      sha256Of(new TextEncoder().encode('tampered bytes pretending to be weights'))
    )
    expect(outcome.actualSha256).not.toBe(outcome.expectedSha256)
    expect(await exists(modelWeightPartialPath(cacheDir, streamSpec.modelId))).toBe(false)
    expect(await exists(modelWeightPath(cacheDir, streamSpec.modelId))).toBe(false)
  })

  it('verifies the digest of what actually landed on disk, then counts as cached without streaming again', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const streamer = vi.fn(async (_url: string, dest: string) => {
      await writeFile(dest, streamPayload)
    })
    const first = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: streamer
    })
    expect(first.status).toBe('downloaded')
    if (first.status !== 'downloaded') return
    // The digest came from the file on disk, not from the bytes we thought we sent.
    expect(first.verifiedSha256).toBe(
      await sha256OfFile(modelWeightPath(cacheDir, streamSpec.modelId))
    )
    expect(first.verifiedSha256).toBe(streamSpec.sha256)
    expect(await exists(modelWeightPartialPath(cacheDir, streamSpec.modelId))).toBe(false)

    const second = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: streamer
    })
    expect(second.status).toBe('cached')
    expect(streamer).toHaveBeenCalledTimes(1)
  })

  it('throws away a cached file whose bytes no longer match, then re-downloads', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const path = modelWeightPath(cacheDir, streamSpec.modelId)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(
      path,
      new TextEncoder().encode('poisoned cache that no longer matches the digest')
    )
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: async (_url, dest) => {
        await writeFile(dest, streamPayload)
      }
    })
    expect(outcome.status).toBe('downloaded')
    expect(sha256Of(await readFile(path))).toBe(streamSpec.sha256)
  })

  it('hands the published digest to the streamer and carries the serving host back', async () => {
    // The digest is what allows a mirror at all: the streamer may only fall back when the caller can verify
    // what comes back. This asserts both halves — the digest went in, the mirror name came out.
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const seen: Array<{ expectedSha256?: string } | undefined> = []
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: async (_url, dest, opts) => {
        seen.push(opts)
        await writeFile(dest, streamPayload)
        return 'gh-proxy.com'
      }
    })
    expect(seen).toEqual([{ expectedSha256: streamSpec.sha256, expectedSize: streamSpec.bytes }])
    expect(outcome.status).toBe('downloaded')
    if (outcome.status !== 'downloaded') return
    expect(outcome.via).toBe('gh-proxy.com')
  })

  it('records no serving host when the streamer does not name one', async () => {
    // A stub that returns nothing is the origin, by definition — the outcome must not invent a host.
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-stream-'))
    const outcome = await downloadModelWeightsStreaming({
      modelId: streamSpec.modelId,
      cacheDir,
      specs,
      consent: true,
      streamWeights: async (_url, dest) => {
        await writeFile(dest, streamPayload)
      }
    })
    expect(outcome.status).toBe('downloaded')
    if (outcome.status !== 'downloaded') return
    expect(outcome.via).toBeUndefined()
  })
})

// A dropped 299 MB transfer has to continue from the last byte instead of restarting: a dead host is what
// the mirror fallback is for, but the far more common failure is one host that drops mid-stream. These run
// against a real socket (no fetch stub), so the `Range` handshake asserted here is what an HTTP server
// actually received — the same stack the app uses, minus Electron.
describe('resume through the shared resilient core', () => {
  type Handler = (
    request: { range?: string | undefined },
    response: {
      writeHead: (status: number, headers: Record<string, string>) => void
      write: (chunk: Buffer) => void
      end: (chunk?: Buffer) => void
      destroy: () => void
    },
    index: number
  ) => void

  const serve = async (
    behaviour: Handler
  ): Promise<{ url: string; requests: Array<{ range?: string }>; close: () => Promise<void> }> => {
    const requests: Array<{ range?: string }> = []
    const server = createServer((request, response) => {
      const index = requests.push({ range: request.headers.range }) - 1
      behaviour(
        { range: request.headers.range },
        {
          writeHead: (status, headers) => response.writeHead(status, headers),
          write: (chunk) => response.write(chunk),
          end: (chunk) => response.end(chunk),
          destroy: () => response.destroy()
        },
        index
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    return {
      url: `http://127.0.0.1:${address.port}/weights.bin`,
      requests,
      close: () => new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  const weightsForTest = (): Buffer => {
    const body = Buffer.alloc(3 * 1024 * 1024)
    for (let index = 0; index < body.length; index += 1) body[index] = index % 251
    return body
  }

  const startOf = (range: string | undefined): number =>
    Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)

  const headersFor = (
    body: Buffer,
    start: number,
    range: string | undefined
  ): Record<string, string> => {
    const headers: Record<string, string> = {
      'content-type': 'application/octet-stream',
      'content-length': String(body.length - start)
    }
    if (range !== undefined) {
      headers['content-range'] = `bytes ${start}-${body.length - 1}/${body.length}`
    }
    return headers
  }

  it('continues from the last byte after one host drops the connection', async () => {
    const body = weightsForTest()
    const cutAt = 1024 * 1024
    const served = await serve((request, response, index) => {
      const start = startOf(request.range)
      response.writeHead(
        request.range === undefined ? 200 : 206,
        headersFor(body, start, request.range)
      )
      if (index === 0) {
        // Bytes really landed on disk, then the socket died — not a clean end of stream.
        response.write(body.subarray(0, cutAt))
        setTimeout(() => response.destroy(), 10)
        return
      }
      response.end(body.subarray(start))
    })
    const dest = join(await mkdtemp(join(tmpdir(), 'mw-resume-')), 'weights.bin.partial')
    try {
      await streamUrlToFile(served.url, dest, {
        expectedSha256: sha256Of(body),
        expectedSize: body.length
      })
      expect(served.requests.length).toBeGreaterThanOrEqual(2)
      // The second request asked for the rest: it carried a Range starting past byte 0 (so it continued
      // rather than restarting), and never past what the first response actually handed over. The exact
      // resume point is whatever the OS had flushed to disk when the socket died — Windows flushes less
      // than the socket was handed — so pinning it to `cutAt` was a false failure.
      const resumedAt = startOf(served.requests[1]?.range)
      expect(resumedAt).toBeGreaterThan(0)
      expect(resumedAt).toBeLessThanOrEqual(cutAt)
      expect(sha256Of(await readFile(dest))).toBe(sha256Of(body))
    } finally {
      await served.close()
    }
  })

  it('does not resume a scratch left by an earlier run, because its source is unknown', async () => {
    const body = Buffer.from('published weight bytes for the stale-scratch case')
    const served = await serve((request, response) => {
      const start = startOf(request.range)
      response.writeHead(
        request.range === undefined ? 200 : 206,
        headersFor(body, start, request.range)
      )
      response.end(body.subarray(start))
    })
    const cacheDir = await mkdtemp(join(tmpdir(), 'mw-resume-'))
    const dest = modelWeightPartialPath(cacheDir, 'esmfold')
    await mkdir(dirname(dest), { recursive: true })
    // A crashed run left both the partial and the core's scratch behind.
    await writeFile(dest, Buffer.from('bytes from some other host'))
    await writeFile(`${dest}.part`, Buffer.from('bytes from some other host'))
    const outcome = await downloadModelWeightsStreaming({
      modelId: 'esmfold',
      cacheDir,
      specs: [
        {
          modelId: 'esmfold',
          url: served.url,
          bytes: body.length,
          sha256: sha256Of(body),
          license: 'MIT'
        }
      ],
      consent: true,
      streamWeights: streamUrlToFile
    })
    try {
      expect(outcome.status).toBe('downloaded')
      // The first request had no Range: nothing was appended to bytes of unknown provenance.
      expect(served.requests[0]?.range).toBeUndefined()
      expect(sha256Of(await readFile(modelWeightPath(cacheDir, 'esmfold')))).toBe(sha256Of(body))
      expect(await readFile(`${dest}.part`).catch(() => null)).toBeNull()
    } finally {
      await served.close()
    }
  })

  it('starts over when the host ignores Range, and still lands the published bytes', async () => {
    const body = weightsForTest()
    const served = await serve((_request, response, index) => {
      // A host that ignores Range answers 200 with the whole body, however the request was phrased.
      response.writeHead(200, headersFor(body, 0, undefined))
      if (index === 0) {
        response.write(body.subarray(0, 512 * 1024))
        setTimeout(() => response.destroy(), 10)
        return
      }
      response.end(body)
    })
    const dest = join(await mkdtemp(join(tmpdir(), 'mw-resume-')), 'weights.bin.partial')
    try {
      await streamUrlToFile(served.url, dest, {
        expectedSha256: sha256Of(body),
        expectedSize: body.length
      })
      expect(served.requests.length).toBeGreaterThanOrEqual(2)
      // The retry still asked to continue from the bytes on disk; the host answered 200 with the whole
      // body, so the client had to discard and restart. Same rule as above: the resume point is the
      // flushed size, never `cutAt` exactly.
      const resumedAt = startOf(served.requests[1]?.range)
      expect(resumedAt).toBeGreaterThan(0)
      expect(resumedAt).toBeLessThanOrEqual(512 * 1024)
      // No splice: the landed file is the full body, from byte 0.
      expect(sha256Of(await readFile(dest))).toBe(sha256Of(body))
    } finally {
      await served.close()
    }
  })
})
