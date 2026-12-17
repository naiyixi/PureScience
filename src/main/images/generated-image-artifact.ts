// The composer's explicit Generate image action: call the configured provider's images endpoint and
// store each returned image as an Artifact Version of the named session.
//
// This path has no assistant turn behind it, so it cannot use the runtime's
// `writeArtifactForCurrentRun` (that requires an open turn to own the write). It writes the same way
// the artifact tool path does: a pending file under a run id it mints itself, then a Provenance
// Version whose frame/branch/segment ids are the linear-projection defaults a Session without a
// graph materializes into (copied from ArtifactTurnOwner.createTurn). No agent turn will finalize the
// Version, so it is finalized immediately, like a user edit.
//
// The pending file is written before `createVersion` rather than inside
// `withPendingFileTransaction`: createVersion publishes compatibility routing for the same pending
// path, which takes the same per-file write lock the transaction holds, so calling it from inside the
// transaction deadlocks.

import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import type {
  GenerateImageArtifactRequest,
  GenerateImageArtifactResult
} from '../../shared/artifacts'
import type { ArtifactProvenanceRepository } from '../artifacts/provenance-repository'
import type { ArtifactRepository } from '../artifacts/repository'
import { generateImages, type ImageGenerationTarget } from './image-generation'

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
}

// Keeps a suggested filename safe for the artifact layout (no separators, no leading dots). Same
// rules as the connector preview's image handler: a provider- or user-supplied name never becomes a
// path.
const toSafeBase = (raw: unknown, fallback: string): string => {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const base = (text || fallback)
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return base.slice(0, 64).replace(/_+$/, '') || 'generated_image'
}

const baseFromPrompt = (prompt: string): string => {
  const words = prompt
    .trim()
    .split(/\s+/)
    .filter((word) => /[A-Za-z0-9]/.test(word))
    .slice(0, 6)
  return words.join('_') || 'generated_image'
}

const sha256Hex = (value: Buffer | string): string =>
  createHash('sha256').update(value).digest('hex')

export type GenerateImageArtifactDependencies = {
  /** Resolves the provider endpoint/key; undefined means no image-capable provider is configured. */
  resolveTarget: () => Promise<ImageGenerationTarget | undefined>
  repository: Pick<ArtifactRepository, 'writePendingFile'>
  provenance: Pick<ArtifactProvenanceRepository, 'createVersion' | 'finalizeGeneratedVersion'>
  /** Overridable in tests; the default posts to the resolved endpoint. */
  generate?: typeof generateImages
}

const NO_PROVIDER_MESSAGE =
  'No image-capable provider is configured. Set an OpenAI-compatible provider with an images endpoint, then retry.'

export const generateImageArtifact = async (
  request: GenerateImageArtifactRequest,
  dependencies: GenerateImageArtifactDependencies
): Promise<GenerateImageArtifactResult> => {
  const projectId = typeof request.projectId === 'string' ? request.projectId.trim() : ''
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
  if (!projectId || !sessionId) {
    throw new Error('Generating an image needs an active session to store the result in.')
  }
  const prompt = typeof request.prompt === 'string' ? request.prompt.trim() : ''
  if (!prompt) throw new Error('Image generation needs a prompt.')

  const resolved = await dependencies.resolveTarget()
  if (!resolved) throw new Error(NO_PROVIDER_MESSAGE)
  const model = typeof request.model === 'string' ? request.model.trim() : ''
  const target: ImageGenerationTarget = model ? { ...resolved, model } : resolved
  const size = typeof request.size === 'string' ? request.size.trim() : ''

  const outcome = await (dependencies.generate ?? generateImages)(
    { prompt, count: 1, ...(size ? { size } : {}) },
    target
  )

  const base = toSafeBase(request.filename, baseFromPrompt(prompt))
  const images: GenerateImageArtifactResult['images'] = []
  for (const [index, image] of outcome.images.entries()) {
    // Only the single-image case keeps the bare base name, so a follow-up generation with the same
    // filename becomes the next Version of the same artifact instead of a sibling file.
    const suffix = outcome.images.length > 1 ? `-${index + 1}` : ''
    // The extension follows the sniffed bytes (generateImages sniffs magic), never the provider's label.
    const extension = EXTENSIONS[image.mimeType] ?? 'png'
    const filename = `${base}${suffix}.${extension}`
    const runId = `artifact-run-${randomUUID()}`
    const writeOperationId = `artifact-write-${randomUUID()}`

    const pendingFile = await dependencies.repository.writePendingFile(
      {
        projectName: projectId,
        sessionId,
        runId,
        filename,
        mimeType: image.mimeType,
        source: { kind: 'inline', content: image.base64, encoding: 'base64' }
      },
      {}
    )

    let created: Awaited<ReturnType<ArtifactProvenanceRepository['createVersion']>>
    try {
      const contentChecksum = sha256Hex(await readFile(pendingFile.path))
      const writeRequestChecksum = sha256Hex(
        JSON.stringify({
          contentChecksum,
          contentType: image.mimeType ?? null,
          filename,
          producerRunId: null,
          sourceKind: 'inline',
          sourceFileObservation: null
        })
      )
      created = await dependencies.provenance.createVersion({
        projectId,
        appSessionId: sessionId,
        artifactStorageSessionId: sessionId,
        artifactRunId: runId,
        writeOperationId,
        writeRequestChecksum,
        rootFrameId: `root-frame-${sessionId}`,
        agentFrameId: `root-frame-${sessionId}`,
        messageBranchId: `message-branch-${sessionId}`,
        runtimeSegmentId: `runtime-segment-${sessionId}`,
        promptMessageId: `prompt-${runId}`,
        sourceKind: 'inline',
        filename,
        contentType: image.mimeType
      })
    } catch (error) {
      // No Version row exists yet; drop the pending file and its unique run directory so a failed
      // write does not linger in the Files listing.
      await rm(pendingFile.path, { force: true }).catch(() => undefined)
      await rm(dirname(pendingFile.path), { recursive: true, force: true }).catch(() => undefined)
      throw error
    }

    const version = await dependencies.provenance.finalizeGeneratedVersion({
      projectId,
      appSessionId: sessionId,
      versionId: created.versionId
    })
    images.push({
      artifactId: version.artifactId,
      filename: version.name,
      mimeType: image.mimeType
    })
  }

  return {
    images,
    ...(outcome.model ? { model: outcome.model } : {}),
    ...(outcome.revisedPrompt ? { revisedPrompt: outcome.revisedPrompt } : {})
  }
}
