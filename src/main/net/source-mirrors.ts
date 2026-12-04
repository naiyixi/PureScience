// Mirror fallback for content downloads — the table is EVIDENCE, not inference.
//
// P0-8 measured what actually works from this network (`docs/evidence/2026-10-11-mirror-candidate-identity-probe.md`),
// and the measurement refuted the plausible-looking pairs:
//   • `ftp.wwpdb.org` as a fallback for `files.rcsb.org` — DNS does not even resolve here (HTTP 000).
//   • `ftp.ncbi.nlm.nih.gov` as a fallback for `eutils.ncbi.nlm.nih.gov` — different services (file tree vs API).
// So this table contains ONLY the pairs that were observed to work, plus an explicit never-mirror list.
//
// The one invariant that makes a fallback acceptable at all: the caller must hold a digest for the file it asked
// for. Every candidate below is a third party (or a CDN), so "same URL shape" proves nothing about the bytes —
// a mirror that serves a *different* file would silently replace a loud failure with quiet wrong data. With a
// digest, the content identity is checked by the download itself, and a mirrored download that does not match
// fails exactly like an origin one. NO DIGEST ⇒ NO FALLBACK: we would rather report the named origin failure.

import { rm } from 'node:fs/promises'

import { resilientDownload, type ResilientDownloadOpts } from './resilient-download'

export type MirrorCandidate = {
  url: string
  /** The host the bytes would actually come from (what a `via:` marker must name). */
  host: string
}

// Hosts whose failure must stay a failure: credential-bearing endpoints. Falling back would hand a key or a
// billable request to a third party, and the user would never see it happen.
const NEVER_MIRROR_HOSTS = ['api.anthropic.com', 'api.deepseek.com']

// Release-asset proxies, in the order they should be tried. Measured 2026-10-17 on a 2 MB range of the
// shipped weight asset: `gh-proxy.com` 1394 KB/s, `ghfast.top` 536 KB/s, direct origin 139 KB/s. Their
// bytes for the same release file matched the origin's `sha256` exactly (identity is checked per download
// by the caller's digest — the table only decides who gets asked second).
// Refuted the same day and therefore NOT in the table: `ghproxy.net` (30 s timeout, 32 KB/s on a 2 MB
// range), `hub.gitmirror.com` (DNS does not resolve here), `gh.llkk.cc` (connect timeout).
const GITHUB_RELEASE_PROXIES = ['https://gh-proxy.com', 'https://ghfast.top'] as const

/** `/<owner>/<repo>/releases/download/<tag>/<file>` — the only GitHub shape whose bytes we can verify. */
const GITHUB_RELEASE_ASSET_PATH = /^\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/.+$/

type MirrorRule = {
  from: string
  /** Candidate URLs for this request, in the order to try them; empty when this URL is not mirrorable. */
  rewrite: (url: URL) => string[]
}

// Observed working, 2026-10-11: origin timed out (HTTP 000 after 25 s), mirror answered 200.
const MIRROR_RULES: MirrorRule[] = [
  {
    from: 'huggingface.co',
    rewrite: (url) => [`https://hf-mirror.com${url.pathname}${url.search}`]
  },
  {
    from: 'raw.githubusercontent.com',
    // raw:  /<owner>/<repo>/<ref>/<path...>   →  cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path...>
    // Measured: jsDelivr's bytes for a repo file were identical to the local working copy (sha256 match).
    rewrite: (url) => {
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts.length < 4) return []
      const [owner, repo, ref, ...rest] = parts
      return [`https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${rest.join('/')}${url.search}`]
    }
  },
  {
    from: 'github.com',
    // The notebook runtime bundle, served byte-identically from our own host. Ordered before the
    // third-party proxies because it is the copy we publish and can vouch for, and it is not rate-limited
    // by anyone else's policy. Only the exact `runtime-v1` asset path is rewritten: the rest of the
    // repository's releases have no twin over there, and a 404 from a guessed path would look like an
    // outage to a first run.
    rewrite: (url) => {
      // Two asset families live on our host: the notebook runtime bundle (`runtime-v1`, a single fixed
      // tag) and the model weights (`models-<revision>`). Both are published byte-identically and both are
      // checked against a digest before use — the weight manifest carries a sha256, the runtime bundle is
      // verified by its manifest. Anything else under /releases/download/ is left alone: no twin over
      // there, and a 404 from a guessed path would look like an outage to a first run.
      const runtime = /^\/naiyixi\/PureScience\/releases\/download\/runtime-v1\/([^/]+)$/.exec(
        url.pathname
      )
      // The weight tag stays in the mirror path. A new revision republishes the same file name, and a flat
      // path (`…/download/models/<file>`) would let it overwrite the bytes an older install still holds a
      // digest for — a silent failure for every client that has not been updated yet. `models-[…]` is one
      // path segment by construction, so this cannot walk out of /download/models/.
      const weights =
        /^\/naiyixi\/PureScience\/releases\/download\/(models-[A-Za-z0-9._-]+)\/([^/]+)$/.exec(
          url.pathname
        )
      if (!runtime && !weights) return []
      if (url.search !== '' || url.username !== '' || url.password !== '') return []
      return [
        runtime
          ? `https://purescience.work/download/runtime/${runtime[1]}`
          : `https://purescience.work/download/models/${weights![1]}/${weights![2]}`
      ]
    }
  },
  {
    from: 'github.com',
    // Release assets only. This is the one GitHub URL shape whose bytes the caller can check against a
    // published digest (our weight manifest carries one); a repo page or an API call has nothing to verify
    // against, and a query string could be carrying a token — both are left alone rather than guessed at.
    rewrite: (url) => {
      if (!GITHUB_RELEASE_ASSET_PATH.test(url.pathname)) return []
      if (url.search !== '' || url.username !== '' || url.password !== '') return []
      return GITHUB_RELEASE_PROXIES.map((prefix) => `${prefix}/https://github.com${url.pathname}`)
    }
  }
]

export const mirrorCandidatesFor = (rawUrl: string): MirrorCandidate[] => {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return []
  }
  if (NEVER_MIRROR_HOSTS.includes(url.hostname)) return []
  return MIRROR_RULES.filter((rule) => rule.from === url.hostname)
    .flatMap((rule) => rule.rewrite(url))
    .map((candidate) => ({ url: candidate, host: new URL(candidate).hostname }))
}

// The one host we publish ourselves. Its bytes are ours, so it may be asked BEFORE the origin: in China the
// origin is the slow hop (a first run spent 30 s of manifest timeout before reaching a proxy), and a mirror
// we control carries the same trust as the origin rather than less. Third-party mirrors stay strictly
// after the origin, because trusting them is exactly what the digest check and the fallback ordering are
// there to limit.
export const VENDOR_MIRROR_HOSTS: readonly string[] = ['purescience.work']

export const isVendorMirrorHost = (host: string): boolean => VENDOR_MIRROR_HOSTS.includes(host)

/** Candidates we host, in table order: safe to ask before the origin. */
export const vendorMirrorCandidatesFor = (rawUrl: string): MirrorCandidate[] =>
  mirrorCandidatesFor(rawUrl).filter((candidate) => isVendorMirrorHost(candidate.host))

/** Everyone else: only asked after the origin has failed. */
export const thirdPartyMirrorCandidatesFor = (rawUrl: string): MirrorCandidate[] =>
  mirrorCandidatesFor(rawUrl).filter((candidate) => !isVendorMirrorHost(candidate.host))

export type MirrorFallbackResult = {
  path: string
  /** Where the bytes actually came from — 'origin', or the candidate's host. */
  via: string
}

export type MirrorDownloadOptions = {
  /** Injecting the download lets tests drive both hops without a network. */
  download?: typeof resilientDownload
  removeFile?: (path: string) => Promise<void>
}

/**
 * Downloads from the origin; on failure retries the mirror candidates — but only when the caller supplied a
 * digest, since that digest is the only thing standing between "the right bytes from a third party" and
 * "unknown bytes that replaced a real error".
 */
export const downloadWithMirrorFallback = async (
  url: string,
  destPath: string,
  opts: ResilientDownloadOpts,
  options: MirrorDownloadOptions = {}
): Promise<MirrorFallbackResult> => {
  const download = options.download ?? resilientDownload
  const remove = options.removeFile ?? (async (path: string) => rm(path, { force: true }))

  const vendorFirst = opts.expectedSha256 ? vendorMirrorCandidatesFor(url) : []
  for (const candidate of vendorFirst) {
    try {
      return { path: await download(candidate.url, destPath, opts), via: candidate.host }
    } catch {
      // Our own host is allowed to fail like anyone else; the origin is the next thing to ask, and its
      // answer decides whether a third party is ever involved.
      await remove(`${destPath}.part`).catch(() => undefined)
    }
  }

  try {
    return { path: await download(url, destPath, opts), via: 'origin' }
  } catch (originError) {
    const candidates = opts.expectedSha256 ? thirdPartyMirrorCandidatesFor(url) : []
    if (candidates.length === 0) throw originError

    // The failed attempt may have left a partial file for THIS origin's bytes. Resuming it against a
    // different server would splice two sources into one file, so the partial is dropped first.
    await remove(`${destPath}.part`).catch(() => undefined)

    let lastError: unknown = originError
    for (const candidate of candidates) {
      try {
        return { path: await download(candidate.url, destPath, opts), via: candidate.host }
      } catch (candidateError) {
        lastError = candidateError
        await remove(`${destPath}.part`).catch(() => undefined)
      }
    }
    throw lastError
  }
}

/** One streaming attempt: pulls `url` into `destPath` (creating, or resuming from what is already there). */
export type StreamAttempt = (
  url: string,
  destPath: string,
  opts?: { expectedSha256?: string; expectedSize?: number }
) => Promise<void>

/**
 * The streaming twin of `downloadWithMirrorFallback`: same rule, applied at the layer where the bytes
 * land on disk instead of going through the resumable downloader.
 *
 * The digest is not optional decoration here — it is the whole reason a fallback is allowed at all. With
 * one, a mirror that serves different bytes fails exactly as loudly as the origin (the caller hashes the
 * landed file right after this returns); without one, we report the origin's failure and never try a
 * third party.
 *
 * `opts` reaches every attempt unchanged, so a caller that knows the expected size can have a short read
 * detected per host rather than only after the whole chain fails.
 */
export const streamWithMirrorFallback = async (
  url: string,
  destPath: string,
  opts: { expectedSha256?: string; expectedSize?: number },
  deps: { stream: StreamAttempt; removeFile?: (path: string) => Promise<void> }
): Promise<MirrorFallbackResult> => {
  const remove = deps.removeFile ?? (async (path: string) => rm(path, { force: true }))
  const digest = opts.expectedSha256

  // The copy we publish is asked first, under the same rule as the resumable downloader above: we serve
  // these bytes ourselves, and the origin is the slow hop from this network. It is still only asked when
  // the caller holds a digest — the digest is what makes asking anyone but the origin safe.
  for (const candidate of digest ? vendorMirrorCandidatesFor(url) : []) {
    try {
      await deps.stream(candidate.url, destPath, opts)
      return { path: destPath, via: candidate.host }
    } catch {
      // Our own host fails like anyone else. The origin answers next, and its answer decides whether a
      // third party is ever involved.
      await remove(destPath).catch(() => undefined)
    }
  }

  try {
    await deps.stream(url, destPath, opts)
    return { path: destPath, via: 'origin' }
  } catch (originError) {
    // Third-party proxies stay strictly after the origin, and the vendor copy is not retried: it was the
    // first thing asked, so a second attempt would only lengthen the same outage.
    const candidates = digest ? thirdPartyMirrorCandidatesFor(url) : []
    if (candidates.length === 0) throw originError

    // Whatever the failed attempt wrote belongs to the origin's byte stream. Gluing a mirror's bytes onto
    // it would splice two sources into one file, so the partial is dropped before the source changes.
    await remove(destPath).catch(() => undefined)

    let lastError: unknown = originError
    for (const candidate of candidates) {
      try {
        await deps.stream(candidate.url, destPath, opts)
        return { path: destPath, via: candidate.host }
      } catch (candidateError) {
        lastError = candidateError
        await remove(destPath).catch(() => undefined)
      }
    }
    throw lastError
  }
}
