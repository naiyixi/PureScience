import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

// Visual Critic request (S6.2): one chart image in, one verdict out.
//
// The host already had a Vision model setting (VisionModelConfiguration) but no main-process way to
// ask it a question — the setting was only projected to external CLI runtimes. This module is the
// missing call: an OpenAI-compatible /chat/completions POST carrying the image as a data URL, with a
// deliberately narrow prompt so the answer is a machine-checkable verdict instead of prose.
//
// Contract:
//   - `unavailable` is NOT `ok`. A missing Vision model, an HTTP error, a timeout or an unparsable
//     answer all come back as `unavailable` with a detail string, so the caller never reports "the
//     chart was reviewed and is fine" when nothing was reviewed.
//   - `defect` means the reviewer named at least one hard defect (see CRITIC_PROMPT). Issues are the
//     verbatim short strings from the model, capped at 5.

export type VisionChatTarget = Readonly<{
  url: string
  model: string
  key?: string
  providerName?: string
}>

export type VisionCritique = Readonly<{
  status: 'ok' | 'defect' | 'unavailable'
  issues: string[]
  detail?: string
}>

// Only raster types a chat model can actually see. SVG is text and is deliberately left out: sending
// its bytes as an image would ask the model to judge binary it never sees.
const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

export const CRITIC_PROMPT = [
  'You are reviewing one chart image produced by a data-analysis agent for the reader of its report.',
  'Answer with a single JSON object and nothing else: {"verdict":"ok"|"defect","issues":["..."]}.',
  'Answer "defect" only for hard, objective faults: missing or garbled labels, text or shapes clipped',
  'at the edges, a blank or half-rendered canvas, a legend that does not match the plotted series, an',
  'axis whose tick values contradict the plotted magnitudes, overlapping panels that hide data, or a',
  'placeholder frame in place of a chart. Do not report style preferences, palette taste, or font',
  'choices. When you answer "defect", list each fault as one short concrete sentence (at most 5).',
  'When there is no hard fault, answer {"verdict":"ok","issues":[]}.'
].join(' ')

export const DETECTABLE_IMAGE_EXTENSIONS = new Set(Object.keys(MEDIA_TYPES))

// Tolerant reader: models wrap JSON in fences or add a sentence before it. Extract the first balanced
// {...} object and require both keys to have the right shape; anything else is undefined (unavailable),
// never a silent "ok".
export const parseVisionCritique = (
  text: string
): { verdict: 'ok' | 'defect'; issues: string[] } | undefined => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const record = parsed as { verdict?: unknown; issues?: unknown }
  if (record.verdict !== 'ok' && record.verdict !== 'defect') return undefined
  const issues: string[] = []
  if (Array.isArray(record.issues)) {
    for (const entry of record.issues) {
      if (typeof entry !== 'string') continue
      const trimmed = entry.trim()
      if (trimmed.length === 0) continue
      issues.push(trimmed.slice(0, 300))
      if (issues.length === 5) break
    }
  }
  // A "defect" with no issue text cannot be acted on; treat it as unusable rather than inventing one.
  if (record.verdict === 'defect' && issues.length === 0) return undefined
  return { verdict: record.verdict, issues: record.verdict === 'ok' ? [] : issues }
}

const errorDetail = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error)

export const requestVisionCritique = async (input: {
  target: VisionChatTarget
  imagePath: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  // Injected for tests; the real reader is node's readFile.
  readBytes?: (path: string) => Promise<Uint8Array>
}): Promise<VisionCritique> => {
  const mediaType = MEDIA_TYPES[extname(input.imagePath).toLowerCase()]
  if (mediaType === undefined) {
    return {
      status: 'unavailable',
      issues: [],
      detail: `not a raster image type the reviewer can read: ${extname(input.imagePath) || '(none)'}`
    }
  }
  const readBytes = input.readBytes ?? ((path: string) => readFile(path))
  let bytes: Uint8Array
  try {
    bytes = await readBytes(input.imagePath)
  } catch (error) {
    return { status: 'unavailable', issues: [], detail: `image unreadable: ${errorDetail(error)}` }
  }
  const dataUrl = `data:${mediaType};base64,${Buffer.from(bytes).toString('base64')}`
  const controller = new AbortController()
  const timeoutMs = input.timeoutMs ?? 30_000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const fetchImpl = input.fetchImpl ?? fetch
  try {
    const response = await fetchImpl(input.target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(input.target.key ? { authorization: `Bearer ${input.target.key}` } : {})
      },
      body: JSON.stringify({
        model: input.target.model,
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: CRITIC_PROMPT },
              { type: 'image_url', image_url: { url: dataUrl } }
            ]
          }
        ]
      }),
      signal: controller.signal
    })
    const bodyText = await response.text()
    if (!response.ok) {
      const who = input.target.providerName ?? input.target.model
      return {
        status: 'unavailable',
        issues: [],
        detail: `${who} answered HTTP ${String(response.status)}`
      }
    }
    let answer: string | undefined
    try {
      const payload = JSON.parse(bodyText) as {
        choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>
      }
      const content = payload.choices?.[0]?.message?.content
      if (typeof content === 'string') answer = content
      else if (Array.isArray(content)) answer = content.map((part) => part.text ?? '').join('')
    } catch {
      return { status: 'unavailable', issues: [], detail: 'response was not JSON' }
    }
    if (answer === undefined) {
      return { status: 'unavailable', issues: [], detail: 'response carried no message content' }
    }
    const parsed = parseVisionCritique(answer)
    if (parsed === undefined) {
      return {
        status: 'unavailable',
        issues: [],
        detail: `unparsable verdict: ${answer.trim().slice(0, 160)}`
      }
    }
    return parsed.verdict === 'ok'
      ? { status: 'ok', issues: [] }
      : { status: 'defect', issues: parsed.issues }
  } catch (error) {
    return { status: 'unavailable', issues: [], detail: `request failed: ${errorDetail(error)}` }
  } finally {
    clearTimeout(timer)
  }
}
