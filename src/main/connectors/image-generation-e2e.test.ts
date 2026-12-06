import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ArtifactRepository } from '../artifacts/repository'
import { ArtifactRunRegistry } from '../artifacts/run-registry'
import { ArtifactTurnOwner } from '../acp/artifact-turn-owner'
import { createImageGenerationHandler } from './image-generation-preview'

// End-to-end through the parts that actually touch the world: a real HTTP server standing in for the
// images endpoint (so the request body, the auth header and the JSON shape are exercised for real),
// the real handler, and the real artifact writer writing to a real directory. No provider SDK and no
// mocked fetch — the only thing simulated is the vendor.

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const roots: string[] = []

const servers: Array<{ close: () => Promise<void> }> = []

const startStubEndpoint = async (
  handler: (body: Record<string, unknown>) => { status: number; body: unknown }
): Promise<{
  url: string
  requests: Array<{ authorization?: string; body: Record<string, unknown> }>
}> => {
  const requests: Array<{ authorization?: string; body: Record<string, unknown> }> = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += String(chunk)
    })
    request.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>
      requests.push({ authorization: request.headers.authorization, body })
      const result = handler(body)
      response.writeHead(result.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(result.body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  servers.push({
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  })
  return { url: `http://127.0.0.1:${port}/v1/images/generations`, requests }
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close()
  while (roots.length > 0) {
    const root = roots.pop()
    if (root) await rm(root, { recursive: true, force: true })
  }
})

describe('image generation end to end', () => {
  it('posts to the endpoint it was given and leaves the PNG bytes in the artifact file', async () => {
    const { url, requests } = await startStubEndpoint(() => ({
      status: 200,
      body: { data: [{ b64_json: PNG.toString('base64') }] }
    }))

    const dataRoot = await mkdtemp(join(tmpdir(), 'image-e2e-'))
    roots.push(dataRoot)
    const owner = new ArtifactTurnOwner({
      dataRoot,
      repository: new ArtifactRepository(dataRoot),
      runRegistry: new ArtifactRunRegistry(),
      now: () => 1_700
    })
    const turn = await owner.open({
      appSessionId: 'session-image',
      artifactStorageSessionId: 'artifact-session-image',
      projectId: 'project-image',
      agentName: 'OpenCode'
    })
    const paths: string[] = []
    const handler = createImageGenerationHandler({
      resolveTarget: async () => ({ url, key: 'test-key' }),
      writer: {
        writeArtifactForCurrentRun: async (sessionId, input) => {
          const written = await owner.writeForActiveTurn(sessionId, input)
          paths.push(written.path)
          return { id: written.id, name: written.name, path: written.path }
        }
      }
    })

    const out = (await handler(
      { prompt: 'a mitochondrion, watercolor', size: '1024x1024', filename: 'mitochondrion' },
      { sessionId: 'session-image' }
    )) as { images: Array<{ filename: string; mime_type: string }> }

    // The request that left this process, not a description of one.
    expect(requests).toHaveLength(1)
    expect(requests[0]?.authorization).toBe('Bearer test-key')
    expect(requests[0]?.body).toMatchObject({
      prompt: 'a mitochondrion, watercolor',
      n: 1,
      size: '1024x1024',
      response_format: 'b64_json'
    })

    expect(out.images).toEqual([
      {
        artifact_id: expect.any(String) as unknown as string,
        filename: 'mitochondrion.png',
        mime_type: 'image/png'
      }
    ])
    const onDisk = await readFile(paths[0] ?? '')
    expect(onDisk.equals(PNG)).toBe(true)

    await owner.dispose(turn)
  })

  it('writes nothing when the endpoint answers with a refusal', async () => {
    const { url } = await startStubEndpoint(() => ({
      status: 429,
      body: { error: { message: 'Your quota is exhausted.' } }
    }))

    const dataRoot = await mkdtemp(join(tmpdir(), 'image-e2e-'))
    roots.push(dataRoot)
    const owner = new ArtifactTurnOwner({
      dataRoot,
      repository: new ArtifactRepository(dataRoot),
      runRegistry: new ArtifactRunRegistry(),
      now: () => 1_700
    })
    const turn = await owner.open({
      appSessionId: 'session-refused',
      artifactStorageSessionId: 'artifact-session-refused',
      projectId: 'project-image',
      agentName: 'OpenCode'
    })
    const writes: string[] = []
    const handler = createImageGenerationHandler({
      resolveTarget: async () => ({ url }),
      writer: {
        writeArtifactForCurrentRun: async (sessionId, input) => {
          writes.push(input.filename)
          const written = await owner.writeForActiveTurn(sessionId, input)
          return { id: written.id, name: written.name, path: written.path }
        }
      }
    })

    await expect(
      handler({ prompt: 'x', filename: 'refused' }, { sessionId: 'session-refused' })
    ).rejects.toThrow(/HTTP 429: Your quota is exhausted\./)
    expect(writes).toHaveLength(0)

    await owner.dispose(turn)
  })
})
