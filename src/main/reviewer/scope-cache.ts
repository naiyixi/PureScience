// Cross-call memo for the expensive half of `reviewer:get-for-session`.
//
// The flag pass recomposes a turn's scope once per distinct (turn, branch) *within* a call (see
// stale-reviews.ts), but every renderer refresh — opening a session, switching a project, the review
// panel re-querying after an update — starts again from nothing and re-queries every artifact version
// and re-hashes every artifact. On the real corpus that is the 400–1,200 ms `flagMs` of the slow
// `reviewer:get-for-session` lines: the structural pass itself is 2–12 ms even on the 5.6 MB sessions.
//
// An entry is only usable while BOTH of these still hold:
//  * the session store revision is the one the scope was computed at (any durable session write bumps
//    it — the same signal search uses to know its view is stale), and
//  * every artifact file the scope was pinned to still has the same size and mtime. A content hash
//    would catch a same-size same-mtime tamper, but re-hashing on every hit is exactly the cost this
//    cache exists to remove; an external edit that rewrites bytes changes mtime, and the next real
//    recomposition re-hashes everything anyway.
// The cache is bounded LRU: the oldest entry is dropped past `limit`, so a long-lived window that
// visits many sessions and turns never accumulates scopes without bound.

import { stat } from 'node:fs/promises'

import type { TurnScope } from '../../shared/reviewer'
import { getSessionRevision } from '../session-persistence/session-revision'
import type { ScopeEvidenceFile } from './artifact-digest'

export type ReviewScopeCacheEntry = {
  scope: TurnScope
  evidenceFiles: ScopeEvidenceFile[]
  revision: number
}

export type ReviewScopeCache = {
  /** The cached scope, or undefined on a miss / invalidated entry. Never throws. */
  get(key: string): Promise<TurnScope | undefined>
  set(key: string, entry: ReviewScopeCacheEntry): void
  size(): number
  clear(): void
}

export const DEFAULT_REVIEW_SCOPE_CACHE_ENTRIES = 64

export const createReviewScopeCache = (
  limit: number = DEFAULT_REVIEW_SCOPE_CACHE_ENTRIES
): ReviewScopeCache => {
  const entries = new Map<string, ReviewScopeCacheEntry>()
  const bound = Math.max(1, Math.round(limit))

  return {
    async get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.revision !== getSessionRevision()) {
        entries.delete(key)
        return undefined
      }
      for (const file of entry.evidenceFiles) {
        const current = await stat(file.path).catch(() => undefined)
        if (!current || current.size !== file.size || current.mtimeMs !== file.mtimeMs) {
          entries.delete(key)
          return undefined
        }
      }
      // Re-insert: Map iteration order is insertion order, and eviction takes the front.
      entries.delete(key)
      entries.set(key, entry)
      return entry.scope
    },
    set(key, entry) {
      entries.delete(key)
      entries.set(key, entry)
      while (entries.size > bound) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
    },
    size: () => entries.size,
    clear: () => entries.clear()
  }
}
