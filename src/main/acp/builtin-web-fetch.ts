// The built-in agent's `fetch`: one http(s) request through the app's own network stack, reduced to the
// text a reader would see.
//
// Three things this module owns and the tool set does not:
//  * the network stack — Electron's Chromium `net`, so the user's system/VPN proxy is honoured (node's
//    global fetch takes a direct path and fails in exactly the environments this app is used in);
//  * the policy — the egress deny list always applies, and when egress restrictions are on, a host off
//    the allowlist is refused by name instead of quietly bypassing them. A built-in turn has no approval
//    card, so "ask the user" is not an option here; the refusal says where the setting lives;
//  * the budget — a timeout, a byte cap, a redirect limit and an output cap. A page that never ends, or
//    one that is 40 MB of HTML, must not become a hung turn or an exhausted context window.
//
// What it is deliberately not: a browser. No scripts run (JSDOM does not execute them), no subresources
// load, nothing is cached, and the response is text — never pixels or a PDF blob.

import { JSDOM } from 'jsdom'

import { AgentRuntimeError } from '../agent-runtime/errors'
import type { FetchResult } from '../agent-runtime/tools'
import { isEgressHostAllowed } from '../net/egress-runtime'
import { netFetchManual } from '../skills/net-fetch'

// Electron's `net.fetch` throws `Redirect was cancelled` on any 3xx when `redirect: 'manual'` is set
// (electron/electron#43715), which is every redirecting URL — measured 2026-12-28 on 3.2.6: a DOI link
// (`https://doi.org/…`) came back as `tool "fetch" failed: Error — Redirect was cancelled`. `netFetchManual`
// drives `net.request` instead, so each hop is still inspected by the egress policy below.
const headersToRecord = (headers: HeadersInit): Record<string, string> => {
  if (headers instanceof Headers) return Object.fromEntries(headers.entries())
  if (Array.isArray(headers)) return Object.fromEntries(headers)
  return headers
}

const defaultFetch = ((url: string, init?: RequestInit) =>
  netFetchManual(url, {
    ...(init?.method === undefined ? {} : { method: init.method }),
    ...(init?.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
    ...(init?.headers === undefined ? {} : { headers: headersToRecord(init.headers) })
  })) as unknown as typeof fetch

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_MAX_RESPONSE_BYTES = 2_000_000
const DEFAULT_MAX_TEXT_CHARS = 12_000
const MAX_REDIRECTS = 5

// S5-A: a request whose connection dropped (ECONNRESET / EPIPE / socket hang up) used to fail the whole
// tool call on the first try. Measured 2026-12-31: 119 egress drops in one week's main.log, all after
// the tunnel was established, and no layer retried them. A GET is idempotent, so a bounded retry costs
// nothing and turns those blips into answers. Timeouts are NOT retried (PB-14: an identical retry is
// answered from the turn's timeout record, and the message already says to try another source).
const MAX_ATTEMPTS = 3
const DEFAULT_RETRY_BACKOFF_MS = 250
const TRANSIENT_NETWORK_ERROR =
  /ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|terminated|net::ERR_(CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_REFUSED|EMPTY_RESPONSE|SOCKET_NOT_CONNECTED|NETWORK_CHANGED)/i

const isTransientNetworkError = (error: unknown): boolean =>
  error instanceof Error && TRANSIENT_NETWORK_ERROR.test(error.message)

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type WebFetcherOptions = {
  // Injected so the unit tests own the wire; the default is Electron's Chromium stack.
  fetchImpl?: typeof fetch
  // Injected so the allowlist decision can be asserted without a running proxy.
  hostAllowed?: (host: string) => boolean
  timeoutMs?: number
  maxResponseBytes?: number
  maxTextChars?: number
  // Injected so the retry tests do not wait out the real backoff.
  retryBackoffMs?: number
}

export type WebFetcher = (url: string) => Promise<FetchResult>

const refusal = (message: string, detail?: string): AgentRuntimeError =>
  new AgentRuntimeError('tool', message, detail === undefined ? {} : { detail })

// Elements that end a line on screen. `textContent` knows nothing about layout, so without these markers a
// page's paragraphs run together into one string ("Abstracthazard ratio …") — the reading that introduced
// the fetch tool printed exactly that.
const BLOCK_ELEMENTS = [
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'blockquote',
  'pre',
  'ul',
  'ol',
  'li',
  'table',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'br'
]

// Reduces an HTML document to the text a reader would see. Scripts never execute under JSDOM, so their
// payloads are inert; the non-content elements are dropped so a page's boilerplate does not look like
// content to the model.
const htmlToText = (html: string, url: string): { title?: string; text: string } => {
  const dom = new JSDOM(html, { url })
  const document = dom.window.document
  const title = document.title?.trim() || undefined
  for (const selector of ['script', 'style', 'noscript', 'template', 'svg']) {
    for (const node of document.querySelectorAll(selector)) node.remove()
  }
  // A line break after each block keeps the text's shape. Cells stay on their row: a table row is one line.
  for (const selector of BLOCK_ELEMENTS) {
    for (const node of document.querySelectorAll(selector)) {
      node.after(document.createTextNode('\n'))
    }
  }
  for (const node of document.querySelectorAll('td, th')) {
    node.after(document.createTextNode(' '))
  }
  const text = (document.body?.textContent ?? '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  dom.window.close()
  return { title, text }
}

const parsedUrl = (value: string): URL => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw refusal(
      `"${value}" is not a valid URL`,
      'pass an absolute http(s) URL, including the scheme'
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw refusal(
      `only http(s) URLs can be fetched, not "${url.protocol}"`,
      'file:, data: and app schemes are refused'
    )
  }
  if (url.username !== '' || url.password !== '') {
    throw refusal(
      'the URL carries credentials',
      'credentials in a URL would be sent to the server and kept in the transcript'
    )
  }
  return url
}

export const createWebFetcher = (options: WebFetcherOptions = {}): WebFetcher => {
  const fetchImpl = options.fetchImpl ?? defaultFetch
  const hostAllowed = options.hostAllowed ?? isEgressHostAllowed
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  const maxTextChars = options.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS
  const backoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS

  const assertPermitted = (url: URL): void => {
    const host = url.hostname.toLowerCase()
    if (!hostAllowed(host)) {
      throw refusal(
        `host "${host}" is not permitted by the network policy`,
        'the egress allowlist is on and this host is not on it; add it under Settings → Network restrictions, or turn the restriction off'
      )
    }
  }

  // One attempt = redirect chain + body read, under one deadline. The retry loop below owns the budget
  // between attempts; a refusal (policy, HTTP status, timeout) is a fact about the URL, never retried.
  const attemptOnce = async (rawUrl: string): Promise<FetchResult> => {
    let current = parsedUrl(rawUrl)
    assertPermitted(current)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      let response: Response | undefined
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        response = await fetchImpl(current.href, {
          signal: controller.signal,
          // Redirects are followed by hand: each hop is a new destination, and a hop to a denied host or
          // an unlisted one must be refused like the first request would have been.
          redirect: 'manual',
          headers: {
            accept:
              'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
            'user-agent': 'PureScience-agent/1.0'
          }
        })

        const location = response.headers.get('location')
        if (!REDIRECT_STATUSES.has(response.status) || !location) break
        // Nothing from this response is used; releasing it keeps the socket from hanging around.
        await response.body?.cancel().catch(() => undefined)
        if (hop === MAX_REDIRECTS) {
          throw refusal(
            `too many redirects (more than ${MAX_REDIRECTS})`,
            'the page keeps pointing elsewhere'
          )
        }
        current = parsedUrl(new URL(location, current).href)
        assertPermitted(current)
      }

      if (!response) {
        throw refusal('the fetch produced no response', 'the network stack returned nothing')
      }
      if (!response.ok) {
        throw refusal(
          `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
          'the server refused the request'
        )
      }

      const contentTypeHeader = response.headers.get('content-type') ?? ''
      const contentType = contentTypeHeader.split(';')[0]?.trim() ?? ''
      const declaredLength = Number(response.headers.get('content-length') ?? 0)
      if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
        throw refusal(
          `response is too large (${declaredLength} bytes; limit ${maxResponseBytes})`,
          'fetch a narrower page, or download the file through the shell and read it in pieces'
        )
      }

      const body = await response.text()
      const bytes = Buffer.byteLength(body, 'utf8')
      if (bytes > maxResponseBytes) {
        throw refusal(
          `response is too large (${bytes} bytes; limit ${maxResponseBytes})`,
          'fetch a narrower page, or download the file through the shell and read it in pieces'
        )
      }

      const isHtml = contentType === 'text/html' || contentType === 'application/xhtml+xml'
      const reduced = isHtml ? htmlToText(body, current.href) : { text: body }
      const text =
        reduced.text.length <= maxTextChars
          ? reduced.text
          : `${reduced.text.slice(0, maxTextChars)}\n…[truncated: showing ${maxTextChars} of ${reduced.text.length} characters]`

      return {
        // The final URL after redirects, not the one asked for: a citation has to name where the bytes came from.
        url: response.url || current.href,
        status: response.status,
        contentType,
        bytes,
        text
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw refusal(
          `fetch timed out after ${timeoutMs} ms`,
          // Not "retry": an identical retry is answered from the turn's timeout record, so the honest
          // advice is a different URL/source (measured 2026-12-29, PB-14).
          'the server did not answer in time; try another URL or source (an API/connector), or the shell downloader for a large file'
        )
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  return async (rawUrl: string): Promise<FetchResult> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await attemptOnce(rawUrl)
      } catch (error) {
        // Refusals (policy, HTTP status, timeout) are AgentRuntimeError and are never retried.
        if (error instanceof AgentRuntimeError) throw error
        if (!isTransientNetworkError(error) || attempt + 1 >= MAX_ATTEMPTS) throw error
        await sleep(backoffMs * 2 ** attempt)
      }
    }
  }
}

// The production binding: one fetcher per call site, sharing the app's network stack and policy.
export const createBuiltinWebFetcher = (): WebFetcher => createWebFetcher()
