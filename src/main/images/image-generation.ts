// Image generation for the workspace: one call to an OpenAI-compatible `/images/generations`
// endpoint, returned as bytes ready to be written as an Artifact version.
//
// Deliberately transport-agnostic: the caller supplies the resolved endpoint and key (see
// SettingsService.resolveImageGenerationTarget) and a fetch implementation, so this module can be
// tested against a fake server and never touches the settings document or the keychain itself.

export type ImageGenerationTarget = {
  /** Full URL of the images endpoint, e.g. https://api.openai.com/v1/images/generations */
  url: string
  key?: string
  /** Model to request; omitted lets the provider pick its default. */
  model?: string
}

export type ImageGenerationRequest = {
  prompt: string
  /** Provider-specific size token, e.g. 1024x1024. Omitted uses the provider default. */
  size?: string
  /** How many images to produce; 1 by default and capped by MAX_IMAGES. */
  count?: number
}

export type GeneratedImage = {
  base64: string
  mimeType: string
}

export type ImageGenerationOutcome = {
  images: GeneratedImage[]
  /** The model the provider answered with, when it reports one. */
  model?: string
  /** The provider's rewritten prompt, when it returns one (it improves reproducibility notes). */
  revisedPrompt?: string
}

export type ImageGenerationDeps = {
  fetch?: typeof fetch
  /** Overall budget for the provider call. A hung endpoint must not pin the turn. */
  timeoutMs?: number
}

export const MAX_IMAGES = 4
const DEFAULT_TIMEOUT_MS = 120_000

type ProviderPayload = {
  data?: unknown
  model?: unknown
  // Some providers (Zhipu) carry an error object on an HTTP 200 response instead of a status error.
  error?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

// Detects the media type from the magic bytes rather than trusting the provider's label: a PNG that
// arrives labelled as JPEG would be saved with the wrong extension and fail to open downstream.
const sniffMimeType = (bytes: Buffer): string => {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e)
    return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes.length > 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF') return 'image/webp'
  return 'image/png'
}

const toBase64 = (bytes: Buffer): string => bytes.toString('base64')

const decodeInline = (value: string): GeneratedImage | undefined => {
  // Providers differ on whether they prefix the payload with a data URL header.
  const base64 = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value
  if (!base64) return undefined
  let bytes: Buffer
  try {
    bytes = Buffer.from(base64, 'base64')
  } catch {
    return undefined
  }
  if (bytes.length === 0) return undefined
  return { base64: toBase64(bytes), mimeType: sniffMimeType(bytes) }
}

const downloadToBase64 = async (
  url: string,
  fetchImpl: typeof fetch
): Promise<GeneratedImage | undefined> => {
  const response = await fetchImpl(url)
  if (!response.ok) return undefined
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0) return undefined
  return { base64: toBase64(bytes), mimeType: sniffMimeType(bytes) }
}

const describeFailure = async (response: Response): Promise<string> => {
  let detail = ''
  try {
    const text = await response.text()
    const parsed: unknown = text ? JSON.parse(text) : undefined
    if (isRecord(parsed) && isRecord(parsed.error)) {
      detail = readString(parsed.error.message) ?? ''
    } else {
      detail = text.slice(0, 300)
    }
  } catch {
    detail = ''
  }
  const status = `HTTP ${response.status}`
  return detail ? `${status}: ${detail}` : status
}

/**
 * Generates images and returns them as base64 so the caller can write them as Artifact versions.
 * Throws with a named, user-readable message for every failure the provider can produce — the
 * renderer surfaces the message as-is, so "quota exceeded" must not arrive as "failed".
 */
export const generateImages = async (
  request: ImageGenerationRequest,
  target: ImageGenerationTarget,
  deps: ImageGenerationDeps = {}
): Promise<ImageGenerationOutcome> => {
  const prompt = request.prompt?.trim()
  if (!prompt) throw new Error('Image generation needs a prompt.')

  const count = Math.min(Math.max(request.count ?? 1, 1), MAX_IMAGES)
  const fetchImpl = deps.fetch ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetchImpl(target.url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        ...(target.key ? { authorization: `Bearer ${target.key}` } : {})
      },
      body: JSON.stringify({
        prompt,
        n: count,
        response_format: 'b64_json',
        ...(request.size ? { size: request.size } : {}),
        ...(target.model ? { model: target.model } : {})
      })
    })
  } catch (error) {
    const reason =
      error instanceof Error && error.name === 'AbortError' ? 'timed out' : 'could not be reached'
    throw new Error(`The image endpoint ${reason} (${target.url}).`)
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    throw new Error(`Image generation failed: ${await describeFailure(response)}`)
  }

  let payload: ProviderPayload
  try {
    const text = await response.text()
    payload = (text ? JSON.parse(text) : {}) as ProviderPayload
  } catch {
    throw new Error('The image endpoint returned a response that is not JSON.')
  }
  // Some providers (Zhipu, for one) answer HTTP 200 with an error object and no `data` array — e.g.
  // {"error":{"message":"...getModel() is null","code":"500"}} when no model was named. The provider's
  // message is the actionable reading; "returned no images" would hide it.
  if (isRecord(payload.error)) {
    const message = readString(payload.error.message)
    if (message) throw new Error(`Image generation failed: ${message}`)
  }
  const entries = Array.isArray(payload.data) ? payload.data : []
  if (entries.length === 0) throw new Error('The image endpoint returned no images.')

  const images: GeneratedImage[] = []
  let revisedPrompt: string | undefined
  for (const entry of entries) {
    if (!isRecord(entry)) continue
    revisedPrompt ??= readString(entry.revised_prompt)
    const inline = readString(entry.b64_json)
    if (inline) {
      const decoded = decodeInline(inline)
      if (decoded) images.push(decoded)
      continue
    }
    const remote = readString(entry.url)
    if (remote) {
      const downloaded = await downloadToBase64(remote, fetchImpl)
      if (downloaded) images.push(downloaded)
    }
  }

  if (images.length === 0) throw new Error('The image endpoint returned no usable image data.')

  return {
    images,
    ...(readString(payload.model) ? { model: readString(payload.model) } : {}),
    ...(revisedPrompt ? { revisedPrompt } : {})
  }
}
