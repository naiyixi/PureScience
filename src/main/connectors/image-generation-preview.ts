import type { ImageGenerationTarget } from '../images/image-generation'
import { generateImages } from '../images/image-generation'

// Minimal view of the app runtime's artifact writer, so this handler stays testable with a fake. The
// session id routes the write to the run of the session that invoked the tool; `encoding: 'base64'`
// is what keeps the PNG bytes from being stored as base64 text.
export type ImageArtifactWriter = {
  writeArtifactForCurrentRun(
    sessionId: string,
    input: {
      filename: string
      content: string
      mimeType?: string
      encoding?: 'utf8' | 'base64'
    }
  ): Promise<{ id: string; name: string; path: string }>
}

export type ImageGenerationHandlerDeps = {
  /**
   * Resolves the endpoint and key of the provider the user is running. Undefined means no image-capable
   * provider is configured — reported by name rather than by calling a made-up endpoint.
   */
  resolveTarget: () => Promise<ImageGenerationTarget | undefined>
  writer: ImageArtifactWriter
  generate?: typeof generateImages
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp'
}

// Keeps a suggested filename safe for the artifact layout (no separators, no leading dots).
const toSafeBase = (raw: unknown, fallback: string): string => {
  const text = typeof raw === 'string' ? raw.trim() : ''
  // Any run of characters that is not alphanumeric becomes one separator, so "nucleus / with" does not
  // turn into three underscores; a trailing separator is trimmed after the length cap, not before it.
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

/**
 * Handles `image/generate_image`: generate, then attach each result to the current turn as an Artifact.
 * Reusing `filename` reuses the Artifact, so a second generation becomes Version 2 — which is exactly
 * what the compare/rollback surfaces read.
 */
export const createImageGenerationHandler =
  (deps: ImageGenerationHandlerDeps) =>
  async (args: Record<string, unknown>, context: { sessionId?: string } = {}): Promise<unknown> => {
    if (!context.sessionId) {
      throw new Error('generate_image requires an active session to attach the image to.')
    }

    const target = await deps.resolveTarget()
    if (!target) {
      throw new Error(
        'No image-capable provider is configured. Set an OpenAI-compatible provider with an images endpoint, then retry.'
      )
    }

    const prompt = typeof args.prompt === 'string' ? args.prompt : ''
    const outcome = await (deps.generate ?? generateImages)(
      {
        prompt,
        ...(typeof args.size === 'string' && args.size.trim() ? { size: args.size.trim() } : {}),
        ...(typeof args.count === 'number' && Number.isFinite(args.count)
          ? { count: args.count }
          : {})
      },
      target
    )

    const base = toSafeBase(args.filename, baseFromPrompt(prompt))
    const saved: Array<{ artifact_id: string; filename: string; mime_type: string }> = []
    for (const [index, image] of outcome.images.entries()) {
      // Multiple images in one call must not overwrite each other, so only the single-image case keeps
      // the bare base name — that is the case a follow-up run is expected to version.
      const suffix = outcome.images.length > 1 ? `-${index + 1}` : ''
      const extension = EXTENSIONS[image.mimeType] ?? 'png'
      const artifact = await deps.writer.writeArtifactForCurrentRun(context.sessionId, {
        filename: `${base}${suffix}.${extension}`,
        content: image.base64,
        mimeType: image.mimeType,
        encoding: 'base64'
      })
      saved.push({ artifact_id: artifact.id, filename: artifact.name, mime_type: image.mimeType })
    }

    return {
      images: saved,
      ...(outcome.model ? { model: outcome.model } : {}),
      ...(outcome.revisedPrompt ? { revised_prompt: outcome.revisedPrompt } : {})
    }
  }
