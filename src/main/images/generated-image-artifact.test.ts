import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ArtifactProvenanceRepository } from '../artifacts/provenance-repository'
import { ArtifactRepository } from '../artifacts/repository'
import { createProjectDbClient, ensureProjectSchema } from '../projects/prisma-client'
import { generateImageArtifact } from './generated-image-artifact'
import { generateImages } from './image-generation'

// A 1x1 PNG, so the magic-byte sniff has something real to look at.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const target = { url: 'https://images.example/v1/images/generations', key: 'k-1' }

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

let storageRoot: string | undefined
let disconnect: (() => Promise<void>) | undefined

afterEach(async () => {
  await disconnect?.()
  disconnect = undefined
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true })
    storageRoot = undefined
  }
})

const createRealStores = async (): Promise<{
  repository: ArtifactRepository
  provenance: ArtifactProvenanceRepository
}> => {
  storageRoot = await mkdtemp(join(tmpdir(), 'purescience-generated-image-'))
  const client = createProjectDbClient(storageRoot)
  disconnect = () => client.$disconnect()
  await ensureProjectSchema(client)
  const repository = new ArtifactRepository(storageRoot)
  const provenance = new ArtifactProvenanceRepository({
    storageRoot,
    getClient: () => Promise.resolve(client),
    compatibilityRepository: repository
  })
  return { repository, provenance }
}

describe('generateImageArtifact', () => {
  it('calls the provider through a fake fetch and writes one finalized Version with session provenance ids', async () => {
    const { repository, provenance } = await createRealStores()
    const createVersion = vi.spyOn(provenance, 'createVersion')
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(target.url)
      expect(JSON.parse(String(init?.body))).toMatchObject({
        prompt: 'a mitochondrion, watercolor',
        n: 1,
        model: 'cogview-3-flash'
      })
      return jsonResponse({ data: [{ b64_json: PNG_BASE64 }], model: 'cogview-3-flash' })
    })

    const result = await generateImageArtifact(
      {
        projectId: 'project-1',
        sessionId: 'session-1',
        prompt: 'a mitochondrion, watercolor',
        filename: 'My Figure',
        model: 'cogview-3-flash'
      },
      {
        resolveTarget: async () => target,
        repository,
        provenance,
        generate: (request, resolved) =>
          generateImages(request, resolved, { fetch: fetchMock as unknown as typeof fetch })
      }
    )

    expect(result.images).toEqual([
      { artifactId: expect.any(String), filename: 'My_Figure.png', mimeType: 'image/png' }
    ])
    expect(result.model).toBe('cogview-3-flash')
    expect(createVersion).toHaveBeenCalledOnce()
    const [request] = createVersion.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(request).toMatchObject({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'session-1',
      filename: 'My_Figure.png',
      contentType: 'image/png',
      rootFrameId: 'root-frame-session-1',
      agentFrameId: 'root-frame-session-1',
      messageBranchId: 'message-branch-session-1',
      runtimeSegmentId: 'runtime-segment-session-1',
      sourceKind: 'inline'
    })
    expect(request.artifactRunId).toMatch(/^artifact-run-/)
    expect(request.promptMessageId).toBe(`prompt-${String(request.artifactRunId)}`)
    expect(request.writeOperationId).toMatch(/^artifact-write-/)
    expect(request.writeRequestChecksum).toMatch(/^[a-f0-9]{64}$/)

    // The Version is finalized (no turn will ever do it) and the stored bytes are the image itself.
    const versions = await provenance.listRunVersions({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactRunId: String(request.artifactRunId)
    })
    expect(versions).toHaveLength(1)
    expect(versions[0]?.mimeType).toBe('image/png')
    await expect(readFile(versions[0]!.path)).resolves.toEqual(Buffer.from(PNG_BASE64, 'base64'))
    const recorded = await provenance.readVersionContentForRestore(
      { projectId: 'project-1', versionId: versions[0]!.versionId },
      1024 * 1024
    )
    expect(recorded).toMatchObject({ state: 'read', encoding: 'base64' })
  })

  it('versions a second generation under the same filename as Version 2 of the same artifact', async () => {
    const { repository, provenance } = await createRealStores()
    const deps = {
      resolveTarget: async () => target,
      repository,
      provenance,
      generate: ((request, resolved) =>
        generateImages(request, resolved, {
          fetch: vi.fn(async () =>
            jsonResponse({ data: [{ b64_json: PNG_BASE64 }] })
          ) as unknown as typeof fetch
        })) as typeof generateImages
    }

    const first = await generateImageArtifact(
      { projectId: 'project-1', sessionId: 'session-1', prompt: 'one', filename: 'sunset' },
      deps
    )
    const second = await generateImageArtifact(
      { projectId: 'project-1', sessionId: 'session-1', prompt: 'two', filename: 'sunset' },
      deps
    )

    expect(second.images[0]?.artifactId).toBe(first.images[0]?.artifactId)
    expect(second.images[0]?.filename).toBe('sunset.png')
    const lineage = await provenance.getLineage({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: first.images[0]!.artifactId
    })
    expect(lineage?.versions.map((version) => version.versionNumber)).toEqual([1, 2])
  })

  it('names the missing provider configuration instead of calling a made-up endpoint', async () => {
    const { repository, provenance } = await createRealStores()
    await expect(
      generateImageArtifact(
        { projectId: 'project-1', sessionId: 'session-1', prompt: 'x' },
        { resolveTarget: async () => undefined, repository, provenance }
      )
    ).rejects.toThrow(
      'No image-capable provider is configured. Set an OpenAI-compatible provider with an images endpoint, then retry.'
    )
  })

  it('surfaces the provider error message as thrown', async () => {
    const { repository, provenance } = await createRealStores()
    const fetchMock = vi.fn(async () =>
      jsonResponse({ error: { message: 'Invalid API key.' } }, 401)
    )
    await expect(
      generateImageArtifact(
        { projectId: 'project-1', sessionId: 'session-1', prompt: 'x' },
        {
          resolveTarget: async () => target,
          repository,
          provenance,
          generate: (request, resolved) =>
            generateImages(request, resolved, { fetch: fetchMock as unknown as typeof fetch })
        }
      )
    ).rejects.toThrow('Image generation failed: HTTP 401: Invalid API key.')
  })

  it('refuses an empty prompt before touching the provider', async () => {
    const resolveTarget = vi.fn(async () => target)
    const { repository, provenance } = await createRealStores()
    await expect(
      generateImageArtifact(
        { projectId: 'project-1', sessionId: 'session-1', prompt: '   ' },
        { resolveTarget, repository, provenance }
      )
    ).rejects.toThrow('Image generation needs a prompt.')
    expect(resolveTarget).not.toHaveBeenCalled()
  })
})
