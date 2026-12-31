// Staleness detection for persisted reviews, kept free of electron/IPC imports so it is directly
// unit-testable and usable from any loader (IPC handler, CLI, future batch job).

import type { Review, ReviewWithChecks, TurnScope } from '../../shared/reviewer'
import type { PersistedChatSession } from '../../shared/session-persistence'
import { getSessionRevision } from '../session-persistence/session-revision'
import { resolveTurnScopeWithArtifactEvidence } from './artifact-digest'
import type { ArtifactVersionContentResolver } from './host-sdk'
import type { ReviewScopeCache } from './scope-cache'
import { isTurnScopeStale } from './scope'

// A review row is inserted as `running` before its reviewer session starts, and the UI renders that as a
// spinner. Nothing ever expired a row an earlier process left behind: measured 2026-12-25 the Reviews
// table held three `running` rows from 12-21, 12-23 and 12-25, one of them spinning for eight hours after
// its reviewer session hung at MCP readiness. A `running` row older than this window cannot still belong
// to a live reviewer turn (the drive loop has a 15-minute wall clock), so reloading it settles it with a
// named failure instead of an endless spinner.
export const REVIEWER_RUNNING_STALE_MS = 30 * 60 * 1000

export const ORPHANED_RUNNING_REVIEW_ERROR =
  'Reviewer never finished: the run stopped before submitting findings. Reloading marked it failed so it can be re-run.'

// Settles persisted `running` rows that no live reviewer turn can still own. `persist` writes the
// transition and returns the stored row; an implementation that throws leaves the row as it was.
export const reconcileOrphanedRunningReviews = async (
  reviews: ReviewWithChecks[],
  persist: (reviewId: string) => Promise<Review>,
  now: number = Date.now(),
  staleMs: number = REVIEWER_RUNNING_STALE_MS
): Promise<ReviewWithChecks[]> => {
  if (!reviews.some((review) => review.lifecycle === 'running')) return reviews
  const cutoff = now - staleMs
  const reconciled: ReviewWithChecks[] = []
  for (const review of reviews) {
    if (review.lifecycle !== 'running' || review.updatedAt > cutoff) {
      reconciled.push(review)
      continue
    }
    try {
      const updated = await persist(review.id)
      reconciled.push({ ...updated, checks: review.checks })
    } catch {
      reconciled.push(review)
    }
  }
  return reconciled
}

// How many recompositions this call actually ran versus how many reviews asked for one. Reported by the
// load path so a later reading can tell "sixty reviews cost sixty recomputations" from "sixty reviews
// cost thirty-three" without re-deriving it from the review list.
type StaleReviewScopeStats = {
  scopeComputations: number
  scopeReuses: number
  // Reuses that came from the across-calls cache rather than from another review on the same turn.
  // Optional so a caller that never passes a cache keeps the two-field reading it always had.
  scopeCacheHits?: number
}

// Marks each completed review whose audited turn no longer matches its current scope (e.g. an artifact
// was edited after the review ran). A deleted Session has no live evidence to recompute; a failure while
// reading an active Session's evidence instead fails closed as stale. Running/error reviews have no
// verdict to invalidate. With `cache` (see scope-cache.ts) a turn recomposed on an earlier call is
// reused while the session revision and every artifact's size+mtime are unchanged.
export const flagStaleReviews = async (
  reviews: ReviewWithChecks[],
  session: PersistedChatSession | undefined,
  artifactStorageRoot: string,
  resolveArtifactVersion?: ArtifactVersionContentResolver,
  stats?: StaleReviewScopeStats,
  cache?: ReviewScopeCache
): Promise<ReviewWithChecks[]> => {
  if (reviews.length === 0 || !session) return reviews
  const currentSession = session

  // A review's current scope depends only on (Session, scope.turnMessageId, scope.messageBranchId), and a
  // real Session hands this function many reviews over the same few turns: a fix-loop re-review is grouped
  // under the ORIGINAL turn id but flags against the same recomposed scope, and one measured Session held
  // 60 completed reviews across 33 distinct (turn, branch) pairs. Without sharing, each of those re-reads
  // and re-hashes the same artifact bytes and repeats the same version queries — the flag pass has been
  // measured at 52 s on one load. Keyed by exactly the inputs the recomposition depends on, so two reviews
  // share a result only when they would have been recomputed from identical inputs.
  const scopeByTurn = new Map<string, Promise<TurnScope>>()

  // Sequential across reviews: resolveTurnScopeWithArtifactDigests already bounds concurrency *within*
  // one scope, but a Promise.all here would multiply that by the number of reviews and could exhaust
  // file descriptors on a session with a long review history (then fail-open, hiding staleness).
  const flagged: ReviewWithChecks[] = []
  for (const review of reviews) {
    flagged.push(
      await flagOne(
        review,
        currentSession,
        artifactStorageRoot,
        scopeByTurn,
        resolveArtifactVersion,
        stats,
        cache
      )
    )
  }
  return flagged
}

// The key a recomposition is shared under. Both parts are read from the STORED scope (not from the
// review row's turnMessageId), because that is what the recomposition is resolved against.
const scopeKey = (review: ReviewWithChecks): string =>
  `${review.scope.turnMessageId}\u0000${review.scope.messageBranchId ?? ''}`

// Recomputes one review's scope and returns it with a DEFINITIVE stale flag (true/false) on success.
// A non-complete review has no verdict to invalidate. A completed review that cannot be recomputed is
// explicitly stale: continuing to present its old verdict as current would be a false audit claim.
const flagOne = async (
  review: ReviewWithChecks,
  session: PersistedChatSession,
  artifactStorageRoot: string,
  scopeByTurn: Map<string, Promise<TurnScope>>,
  resolveArtifactVersion?: ArtifactVersionContentResolver,
  stats?: StaleReviewScopeStats,
  cache?: ReviewScopeCache
): Promise<ReviewWithChecks> => {
  if (review.lifecycle !== 'complete') return review
  const key = scopeKey(review)
  let current = scopeByTurn.get(key)
  if (current) {
    // A rejected recomposition stays in the map on purpose: the same turn with the same evidence fails
    // the same way, and every review on it must fail closed rather than be presented as current.
    if (stats) stats.scopeReuses += 1
  } else {
    const cacheKey = `${session.projectId}\u0000${session.id}\u0000${key}`
    const cached = cache ? await cache.get(cacheKey) : undefined
    if (cached) {
      if (stats) {
        stats.scopeReuses += 1
        stats.scopeCacheHits = (stats.scopeCacheHits ?? 0) + 1
      }
      current = Promise.resolve(cached)
    } else {
      if (stats) stats.scopeComputations += 1
      // Revision read BEFORE the recomposition starts: a save that lands while the hashes are being
      // computed makes this scope already-old, so the entry must never outlive that save.
      const revision = getSessionRevision()
      // Recompute against the turn the stored scope was actually resolved for, not review.turnMessageId:
      // a fix-loop re-review is grouped under the ORIGINAL turn id but its scope belongs to the correction
      // turn, so using review.turnMessageId would resolve a different turn and mark it stale every time.
      current = resolveTurnScopeWithArtifactEvidence(
        session,
        review.scope.turnMessageId,
        artifactStorageRoot,
        resolveArtifactVersion,
        review.scope.messageBranchId
      ).then(({ scope, evidenceFiles }) => {
        if (cache && evidenceFiles) cache.set(cacheKey, { scope, evidenceFiles, revision })
        return scope
      })
    }
    scopeByTurn.set(key, current)
  }
  try {
    const resolved = await current
    return { ...review, stale: isTurnScopeStale(review.scope, resolved) }
  } catch {
    return { ...review, stale: true }
  }
}

export type { StaleReviewScopeStats }
