import { createHash } from 'node:crypto'

import {
  READING_FINGERPRINT_PREFIX,
  readingDigestInput,
  type ConnectorReadingFingerprint
} from '../../shared/reading-fingerprint'
import type { ConnectorCredentials, ToolContext, ToolDescriptor } from './types'
import { annotateEgressFailure } from '../net/egress-failure'
import { createLogger } from '../logger'

const log = createLogger('connector-engine')

const DEFAULT_TIMEOUT_MS = 30_000

// Transient-failure retry policy shared by every connector call. Public bio APIs (PubChem PUG-REST,
// GTEx, NCBI) routinely return 429/5xx or a brief timeout under load; a couple of backed-off retries
// turn those blips into successes instead of surfacing them to the notebook.
const DEFAULT_RETRIES = 2
const DEFAULT_BACKOFF_MS = 400
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])

// A Retry-After longer than this is a "come back later today", not a blip: the retry sleeps below
// cap at 5 s each with at most `retries` of them, so waiting cannot succeed inside one tool call.
const LONG_RETRY_AFTER_MS = 15_000

/** Retry-After as milliseconds (seconds form or HTTP-date), or null when absent/unparseable. */
const retryAfterWaitMs = (header: string | null): number | null => {
  if (!header) return null
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const at = Date.parse(header)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null
}

// Public APIs explain refusals in the body (OpenAlex: "Insufficient budget… add an API key"; NCBI:
// "API rate limit exceeded"). That sentence used to be thrown away with the body, leaving the agent
// and the reader with a bare "HTTP 429". Kept to one short line so the message stays readable.
const readFailureDetail = async (res: Response): Promise<string> => {
  const raw = (res as { text?: () => Promise<string> }).text
  if (typeof raw !== 'function') return ''
  let text: string
  try {
    text = await (res as Response).text()
  } catch {
    return ''
  }
  if (!text) return ''
  let message = text
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error?: unknown; detail?: unknown }
    const stated = parsed.message ?? parsed.error ?? parsed.detail
    if (typeof stated === 'string' && stated.trim()) message = stated
  } catch {
    // Not JSON: keep the raw body.
  }
  const line = message.replace(/\s+/g, ' ').trim()
  return line.length > 240 ? `${line.slice(0, 240)}…` : line
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Some public APIs (e.g. AlphaFold EBI) reject requests without a User-Agent; send a stable one.
// Exported so a re-issue sends the SAME request the reading came from: a different agent can get a
// different body, which would be reported as a mismatch that is not the source's doing.
export const USER_AGENT =
  'Mozilla/5.0 (compatible; PureScience/1.0; +https://github.com/zerolink/purescience)'

// Builds the NCBI E-utilities etiquette query suffix; empty when unset (calls still work).
export function ncbiEtiquette(credentials: ConnectorCredentials): string {
  const parts: string[] = []
  if (credentials.ncbiEmail) parts.push(`email=${encodeURIComponent(credentials.ncbiEmail)}`)
  if (credentials.ncbiApiKey) parts.push(`api_key=${encodeURIComponent(credentials.ncbiApiKey)}`)
  return parts.length ? `&${parts.join('&')}` : ''
}

// Host as it appears to the reader of a deadline line: only for the log, never for a judgement.
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

// Strips credential query params (NCBI email/api_key) from a URL before it can land in an error
// message, a log or a recorded reading. Returns the NAMES it removed as well: the names are not
// secrets, and a reading whose URL was stripped is not the request that was sent, so a verifier has to
// know that rather than re-issue the remainder and call the answer a reproduction. The removed values
// never travel. Falling back to the raw string if it doesn't parse as a URL removes nothing.
function redactUrl(url: string): { url: string; stripped: string[] } {
  try {
    const parsed = new URL(url)
    const stripped: string[] = []
    for (const name of ['email', 'api_key']) {
      if (!parsed.searchParams.has(name)) continue
      parsed.searchParams.delete(name)
      stripped.push(name)
    }
    return { url: parsed.toString(), stripped }
  } catch {
    return { url, stripped: [] }
  }
}

// Generic executor shared by every connector: declarative { url, parse } or a run() escape hatch.
export class ParserEngine {
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly retries: number
  private readonly backoffMs: number
  private readonly subAgent?: ToolContext['runSubAgent']

  constructor(opts?: {
    fetchImpl?: typeof fetch
    timeoutMs?: number
    retries?: number
    retryBackoffMs?: number
    subAgent?: ToolContext['runSubAgent']
  }) {
    this.fetchImpl = opts?.fetchImpl ?? fetch
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.retries = opts?.retries ?? DEFAULT_RETRIES
    this.backoffMs = opts?.retryBackoffMs ?? DEFAULT_BACKOFF_MS
    this.subAgent = opts?.subAgent
  }

  async call(
    descriptor: ToolDescriptor,
    args: Record<string, unknown>,
    credentials: ConnectorCredentials,
    // Receives one fingerprint per HTTP response this call read. Optional, so a caller that only wants
    // the value pays nothing and behaves exactly as before.
    onReading?: (reading: ConnectorReadingFingerprint) => void
  ): Promise<unknown> {
    for (const key of descriptor.required ?? []) {
      if (args[key] == null) throw new Error(`missing required arg: ${key}`)
    }
    const ctx = this.makeContext(credentials, descriptor, onReading)
    if (descriptor.run) return descriptor.run(ctx, args)
    if (!descriptor.url || !descriptor.parse) {
      throw new Error(`descriptor ${descriptor.id} needs either run() or url()+parse()`)
    }
    const url = descriptor.url(args)
    const raw = descriptor.format === 'text' ? await ctx.fetchText(url) : await ctx.fetchJson(url)
    return descriptor.parse(raw, args)
  }

  private makeContext(
    credentials: ConnectorCredentials,
    descriptor: ToolDescriptor,
    onReading?: (reading: ConnectorReadingFingerprint) => void
  ): ToolContext {
    // Delay before the next attempt: honour a numeric Retry-After (seconds, capped), else exponential
    // backoff with jitter off the configured base.
    const nextDelay = (attempt: number, retryAfter: string | null): number => {
      const ra = retryAfter ? Number(retryAfter) : NaN
      if (Number.isFinite(ra) && ra >= 0) return Math.min(ra * 1000, 5_000)
      // HTTP-date form (RFC 9110): some gateways send it; ignoring it meant retrying inside the vendor's
      // own cooldown, which is how a 429 turns into a burst of 429s.
      if (retryAfter) {
        const at = Date.parse(retryAfter)
        if (Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), 5_000)
      }
      return Math.min(this.backoffMs * 2 ** attempt, 4_000) + Math.random() * this.backoffMs
    }

    // The response body AS BYTES, when the transport can hand them over — which a real fetch always can
    // and a test double usually cannot. `undefined` is not a failure: it means this transport has no byte
    // view, so no fingerprint can be taken and the caller keeps using the transport's own json()/text(),
    // exactly as before this module existed.
    type ReadBody = { bytes: Uint8Array; text: string }

    const readBody = async (res: Response): Promise<ReadBody | undefined> => {
      if (typeof (res as { arrayBuffer?: unknown }).arrayBuffer !== 'function') return undefined
      const bytes = new Uint8Array(await res.arrayBuffer())
      return { bytes, text: new TextDecoder().decode(bytes) }
    }

    // sha256 over the published recipe, the request, and the response bytes — the same composition a
    // verifier outside the app reproduces (see shared/reading-fingerprint.ts).
    const fingerprintBytes = (
      url: string,
      method: 'GET' | 'POST',
      status: number,
      bytes: Uint8Array
    ): string => {
      const digest = createHash('sha256')
        .update(readingDigestInput(method, redactUrl(url).url, status))
        .update(bytes)
        .digest('hex')
      return `${READING_FINGERPRINT_PREFIX}${digest}`
    }

    const doFetch = async (
      url: string,
      accept: string,
      init?: RequestInit
    ): Promise<{ res: Response; body: ReadBody | undefined }> => {
      const method: 'GET' | 'POST' = init?.method === 'POST' ? 'POST' : 'GET'
      for (let attempt = 0; ; attempt++) {
        const controller = new AbortController()
        // Deadline wins even if the transport ignores the abort signal: a stalled request must
        // fail fast with a clear explanation (timeouts are not retried), never hang until the
        // process-level timeout.
        let timer: ReturnType<typeof setTimeout> | undefined
        // Which half of the request the budget was spent on. A slow source and a stalled source are
        // different failures and the agent can only act on the difference if the sentence says which.
        let phase: 'headers' | 'body' = 'headers'
        let deadlineFired = false
        const deadlineMessage = (): string =>
          `Request timed out after ${this.timeoutMs}ms for ${redactUrl(url).url} (deadline reached while waiting for the ${phase === 'body' ? 'response body' : 'response headers'}; not retried)`
        const deadline = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            deadlineFired = true
            // Logged because a connector deadline used to leave no trace anywhere: the sentence went
            // to the agent and vanished with the turn, so no reading could ever count these calls.
            log.warn('connector call deadline reached', {
              connector: descriptor.connector,
              tool: descriptor.id,
              host: hostOf(url),
              phase,
              budgetMs: this.timeoutMs
            })
            controller.abort()
            reject(new Error(deadlineMessage()))
          }, this.timeoutMs)
        })
        let res: Response
        try {
          res = await Promise.race([
            this.fetchImpl(url, {
              ...init,
              headers: { accept, 'user-agent': USER_AGENT, ...init?.headers },
              signal: controller.signal
            }),
            deadline
          ])
        } catch (err) {
          // The timer belongs to one request, not to the wait between requests: disarm it before any
          // backoff sleep, or a pending deadline would reject while nobody is racing it.
          clearTimeout(timer)
          // A stalled request fails fast (deadline above); transient network errors (connection
          // refused, DNS, etc.) still retry with backoff.
          if (err instanceof Error && /timed out after/.test(err.message)) {
            throw annotateEgressFailure(err, redactUrl(url).url)
          }
          if (attempt < this.retries) {
            await sleep(nextDelay(attempt, null))
            continue
          }
          // The failure the agent sees must carry the cause: `fetch failed` alone cannot distinguish a
          // source this machine cannot resolve from a source that refused the connection, so every
          // retry was a guess. The original message is kept verbatim in front (existing matchers and
          // the reading fingerprint path are unaffected).
          throw annotateEgressFailure(err, redactUrl(url).url)
        }
        // The deadline stays armed across this line ON PURPOSE: headers arriving is not the request
        // finishing. It used to be cleared in a `finally` right here, so a source that sent headers
        // and then stalled mid-body had no deadline at all — the exact hang the comment above claims
        // to prevent. The body read is raced against the same promise, and the abort reaches it via
        // the controller (a real transport errors the body stream on abort; either path lands below).
        if (res.ok) {
          let body: ReadBody | undefined
          phase = 'body'
          try {
            body = await Promise.race([readBody(res), deadline])
          } catch (err) {
            clearTimeout(timer)
            // Whichever of the two errors lands first, the reader sees the one named sentence.
            if (deadlineFired) {
              throw annotateEgressFailure(new Error(deadlineMessage()), redactUrl(url).url)
            }
            // A transport that dropped mid-body (ECONNRESET / EPIPE / "terminated" on the stream) is the
            // same transient blip as a refused handshake and gets the same bounded retry budget. GET only:
            // a POST whose body was already accepted may have been acted on, so re-sending it is not
            // ours to decide. Measured 2026-12-31: 119 egress drops in one week's main.log, all after the
            // tunnel was established, none retried by any layer because this catch had no retry at all.
            if (attempt < this.retries && method === 'GET') {
              await sleep(nextDelay(attempt, null))
              continue
            }
            throw annotateEgressFailure(err, redactUrl(url).url)
          }
          clearTimeout(timer)
          // Recorded only from the received bytes. A transport that handed us no bytes gets no reading:
          // a digest of a re-serialisation would not reproduce against what the service actually sent,
          // and the verifier reports the absence as `not-recorded` rather than as a pass.
          if (onReading && body) {
            const recorded = redactUrl(url)
            onReading({
              service: descriptor.connector,
              tool: descriptor.id,
              request: {
                method,
                url: recorded.url,
                // Always recorded, even when empty: "checked, nothing removed" and "this record predates
                // the field" are different facts, and the second one must not read as the first.
                credentials_stripped: recorded.stripped,
                accept
              },
              response: {
                status: res.status,
                bytes: body.bytes.byteLength,
                sha256: fingerprintBytes(url, method, res.status, body.bytes)
              }
            })
          }
          return { res, body }
        }
        // Retry only transient source statuses; client errors (4xx except 429) fail fast. A 429 that
        // names a wait longer than the whole retry budget is final: sleeping to it can only end in the
        // same 429. Measured 2026-12-29 (PB-12): OpenAlex with its free daily budget spent answers
        // `retry-after: 42702`, and every literature_review_search paid 12.8 s of capped 5 s sleeps
        // for nothing before reporting the error.
        clearTimeout(timer)
        const retryAfter = res.headers?.get?.('retry-after') ?? null
        const waitMs = retryAfterWaitMs(retryAfter)
        if (
          attempt < this.retries &&
          RETRYABLE_STATUS.has(res.status) &&
          !(waitMs !== null && waitMs > LONG_RETRY_AFTER_MS)
        ) {
          await sleep(nextDelay(attempt, retryAfter))
          continue
        }
        const detail = await readFailureDetail(res)
        const waited =
          waitMs !== null && waitMs > LONG_RETRY_AFTER_MS
            ? ` — source asks to wait ${Math.round(waitMs / 1000)}s before the next request (not retried)`
            : waitMs !== null && waitMs > 0
              ? ` — source asks to wait ${Math.round(waitMs / 1000)}s before the next request`
              : ''
        throw new Error(
          `HTTP ${res.status} for ${redactUrl(url).url}${waited}${detail ? ` — ${detail}` : ''}`
        )
      }
    }

    // Without a byte view the transport's own accessors are used, which is what every call did before
    // this module existed — so a transport that cannot be fingerprinted still behaves identically.
    const bodyText = async ({
      res,
      body
    }: {
      res: Response
      body: ReadBody | undefined
    }): Promise<string> => (body ? body.text : res.text())

    const bodyJson = async ({
      res,
      body
    }: {
      res: Response
      body: ReadBody | undefined
    }): Promise<unknown> => (body ? JSON.parse(body.text) : res.json())

    return {
      credentials,
      runSubAgent: this.subAgent,
      fetchJson: async (url) => bodyJson(await doFetch(url, 'application/json')),
      fetchJsonWithHeaders: async (url) => {
        const fetched = await doFetch(url, 'application/json')
        return { body: await bodyJson(fetched), headers: fetched.res.headers }
      },
      fetchText: async (url) => bodyText(await doFetch(url, 'text/plain, application/xml, */*')),
      postJson: async (url, body) =>
        bodyJson(
          await doFetch(url, 'application/json', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
          })
        ),
      // The multipart boundary is set by fetch itself, so no content-type header is passed here: setting one
      // by hand is the classic way this request answers "no multipart boundary param in Content-Type".
      postForm: async (url, form) =>
        bodyJson(await doFetch(url, 'application/json', { method: 'POST', body: form }))
    }
  }
}
