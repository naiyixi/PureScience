import { net } from 'electron'

import { withCorrelatedFetch } from '../net/request-correlation'
import type { FetchLike } from './github-import'

// Routes GitHub skill imports through Electron's Chromium network stack, which honors the system/VPN
// proxy the user's browser uses. Node's global fetch (undici) ignores that proxy and takes a direct
// path, so in proxied environments GitHub returns 403 for the direct requests while net.fetch succeeds.
// Every request is tagged with a correlation id so command/session/run logs can
// be joined across the request's lifecycle.
export const netFetch: FetchLike = withCorrelatedFetch((url, init) =>
  net.fetch(url, init)
) as unknown as FetchLike

// A `typeof fetch`-shaped view of net.fetch for callers that need the full Response API (`.text()`,
// AbortSignal, arbitrary headers) rather than the narrow FetchLike shape — e.g. the provider-validation
// probe, which reads the error body and aborts on timeout. Same proxy-honoring Chromium stack, same
// correlation tagging. A lazy arrow wrapper (like netFetch) so `net.fetch` is only read at call time —
// reading it eagerly at module load crashes any test whose electron mock omits `net` — while the
// method call preserves the receiver.
export const netFetchStandard = withCorrelatedFetch(((input, init) =>
  net.fetch(input as string, init)) as typeof fetch)

// --- redirects you can inspect ------------------------------------------------------------------------
//
// Electron's `net.fetch` REJECTS any request that passes `redirect: 'manual'` and meets a 3xx:
// `Error: Redirect was cancelled`. The Chromium transport cancels the hop unless the `redirect` event
// gets a synchronous followRedirect()/abort(), and Fetch callers have no access to that event
// (electron/electron#43715; fixed only in later Electron lines). That made the built-in agent's `fetch`
// unable to open any redirecting URL: measured 2026-12-28 on 3.2.6, `https://doi.org/10.1016/...`-style
// DOI links and `https://doi.org/10.64898/2026.07.07.737131` both ended as `tool "fetch" failed:
// Error — Redirect was cancelled` in sessions ses_d56f5a6b / 3bcd559a.
//
// Callers that MUST see each hop (the egress allowlist is re-checked per destination) get the hop
// instead of an exception: this drives `net.request` directly, aborts inside the redirect event — the
// one synchronous answer Chromium accepts — and hands the 3xx back as a Response with its Location.

export type ManualRedirectInit = {
  method?: string
  headers?: Record<string, string>
  signal?: AbortSignal
}

export type ManualRedirectFetch = (url: string, init?: ManualRedirectInit) => Promise<Response>

type RedirectEvent = (
  statusCode: number,
  method: string,
  redirectUrl: string,
  responseHeaders: Record<string, string[]>
) => void

type IncomingResponseLike = {
  statusCode: number
  statusMessage?: string
  headers: Record<string, string | string[]>
  on(event: string, listener: (...args: never[]) => void): unknown
}

type RequestLike = {
  setHeader(name: string, value: string): void
  on(event: 'redirect', listener: RedirectEvent): unknown
  on(event: 'response', listener: (response: IncomingResponseLike) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  abort(): void
  end(): void
}

export type ManualRequestFactory = (options: {
  url: string
  method: string
  redirect: 'manual'
}) => RequestLike

const NO_BODY_STATUSES = new Set([204, 205, 304])

const headersFrom = (source: Record<string, string[] | string>): Headers => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(source)) {
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item)
  }
  return headers
}

export const createManualRedirectFetch = (request: ManualRequestFactory): ManualRedirectFetch => {
  return (url, init = {}) =>
    new Promise<Response>((resolve, reject) => {
      const method = (init.method ?? 'GET').toUpperCase()
      const client = request({ url, method, redirect: 'manual' })
      const signal = init.signal
      let settled = false
      let abortStream: (() => void) | undefined

      const onAbort = (): void => {
        // Chromium cancels the in-flight request; an already-delivered body errors through its stream.
        client.abort()
        abortStream?.()
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        reject(new DOMException('The request was aborted', 'AbortError'))
      }

      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      for (const [name, value] of Object.entries(init.headers ?? {})) client.setHeader(name, value)

      client.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
        if (settled) return
        // Synchronous abort inside the event: that is what stops Chromium from following the hop and
        // from rejecting with `Redirect was cancelled`.
        client.abort()
        const headers = headersFrom(responseHeaders ?? {})
        headers.set('location', redirectUrl)
        settled = true
        signal?.removeEventListener('abort', onAbort)
        resolve(new Response(null, { status: statusCode, headers }))
      })

      client.on('response', (incoming) => {
        if (settled) return
        const status = incoming.statusCode
        const bodyless = NO_BODY_STATUSES.has(status) || method === 'HEAD'
        let body: ReadableStream<Uint8Array> | null = null
        if (!bodyless) {
          body = new ReadableStream<Uint8Array>({
            start(controller) {
              incoming.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
              incoming.on('end', () => controller.close())
              incoming.on('error', (error: Error) => controller.error(error))
              incoming.on('aborted', () =>
                controller.error(new DOMException('The response was aborted', 'AbortError'))
              )
              abortStream = () => {
                try {
                  controller.error(new DOMException('The request was aborted', 'AbortError'))
                } catch {
                  // The stream already closed; nothing to signal.
                }
              }
            }
          })
        }
        settled = true
        signal?.removeEventListener('abort', onAbort)
        resolve(
          new Response(body, {
            status,
            statusText: incoming.statusMessage ?? '',
            headers: headersFrom(incoming.headers ?? {})
          })
        )
      })

      client.on('error', (error) => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      })

      client.end()
    })
}

// The production binding: Electron's Chromium stack (system/VPN proxy honoured), manual redirects.
export const netFetchManual: ManualRedirectFetch = (url, init) =>
  createManualRedirectFetch((options) => net.request(options) as unknown as RequestLike)(url, init)
