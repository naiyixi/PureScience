// IPC layer for the reviewer feature. Follows the same patterns as src/main/acp/ipc.ts and
// src/main/artifacts/ipc.ts: ipcMain.handle for renderer-callable commands and the shared renderer
// broadcaster for push events to Electron windows and optional web clients.

import { ipcMainHandle } from '../ipc-handler-registry'

import type {
  ReviewWithChecks,
  ReviewRunRequest,
  ReviewRunResult,
  ReviewUpdateEvent,
  ReviewSessionRequest,
  ReviewSuppressionEvent,
  VerificationChecklist,
  VerificationChecklistMutationRequest,
  ContextSummaryChunkView
} from '../../shared/reviewer'
import type { PersistedChatSession } from '../../shared/session-persistence'
import { REVIEWER_IPC } from '../../shared/reviewer'
import type { ReviewEvidenceRequest, ReviewEvidenceResponse } from '../../shared/review-evidence'
import type { SearchEvidenceService } from '../search/search-evidence'
import { createReviewEvidenceService } from './review-evidence-service'
import { createLogger } from '../logger'
import { runReview } from './orchestrator'
import {
  flagStaleReviews,
  ORPHANED_RUNNING_REVIEW_ERROR,
  reconcileOrphanedRunningReviews
} from './stale-reviews'
import { createReviewScopeCache } from './scope-cache'
import { ReviewRepository } from './repository'
import type { ReviewerAcpRuntime } from './acp-runtime'
import { resolveDataRoot, resolveStorageRoot } from '../storage-root'
import { getProjectDbClient } from '../projects/prisma-client'
import { SessionRepository } from '../session-persistence/repository'
import { broadcastToRenderers } from '../renderer-broadcast'
import { ArtifactProvenanceRepository } from '../artifacts/provenance-repository'
import { acquireDataRootWriter } from '../storage/migration-state'
import { cpuAttributionFields } from '../diagnostics/cpu-attribution'
import { heldSplitFields } from '../diagnostics/loop-held-windows'

const log = createLogger('reviewer:ipc')

// Channel-level logs only say `reviewer:get-for-session` was slow, never which of its three awaited
// steps waited: the reviews query (a single-connection project DB also used by the session save),
// the session document parse, or the per-review scope pass (one version resolve + one content hash
// per artifact). Replaying the path on a copy of real data put the whole thing at ~76 ms when nothing
// else runs, so a multi-second call is waiting, not working — and only segments say on what. Above
// this, the call names its own breakdown.
const SLOW_REVIEW_LOAD_MS = 250

// Sends a review update event to every open renderer window.
const broadcastReviewUpdate = (event: ReviewUpdateEvent): void => {
  broadcastToRenderers(REVIEWER_IPC.UPDATED, event)
}

// Broadcasts the loop-guard event that tells the renderer to skip the next auto-review call for the
// given session. Called just before the [Auditor] correction prompt is sent so the correction
// turn's stop does not spawn a second review run (Phase 1 single-round invariant). When clear=true
// it instead cancels a pending suppression — used when the correction turn failed to send, so the
// one-shot flag doesn't leak into the session's next real turn.
const broadcastSuppressNextAutoReview = (
  projectId: string,
  appSessionId: string,
  clear = false
): void => {
  const event: ReviewSuppressionEvent = { projectId, appSessionId, clear }
  broadcastToRenderers(REVIEWER_IPC.SUPPRESS_NEXT_AUTO_REVIEW, event)
}

// Broadcasts a fix-loop-start event: the renderer reacts by setting fixLoopActive=true on the
// session and disabling the composer send button for the duration of the loop.
const broadcastFixLoopStart = (projectId: string, appSessionId: string): void => {
  const event: ReviewSessionRequest = { projectId, appSessionId }
  broadcastToRenderers(REVIEWER_IPC.FIX_LOOP_START, event)
}

// Broadcasts a fix-loop-end event: the renderer reacts by clearing fixLoopActive on the session
// and re-enabling the composer send button.
const broadcastFixLoopEnd = (projectId: string, appSessionId: string): void => {
  const event: ReviewSessionRequest = { projectId, appSessionId }
  broadcastToRenderers(REVIEWER_IPC.FIX_LOOP_END, event)
}

// Creates the shared ReviewRepository backed by the production SQLite client. The injected
// storageRoot (when provided) MUST be respected — registerReviewerIpcHandlers threads its
// options.storageRoot through here so reviewers can be wired against a non-default config root
// (e.g. a relocated user data dir).
const createDefaultReviewRepository = (
  storageRoot: string,
  snapshotStorageRoot?: string
): ReviewRepository => {
  return new ReviewRepository(() => getProjectDbClient(storageRoot), { snapshotStorageRoot })
}

type ReviewerIpcOptions = {
  // The ACP runtime used to spawn reviewer sessions.
  acpRuntime: ReviewerAcpRuntime
  mcpEntryPath?: string
  // Optional override for the config root (DB/sessions) (for testing).
  storageRoot?: string
  // Optional override for the data root (artifacts) (for testing).
  dataRoot?: string
  artifactProvenanceRepository?: Pick<ArtifactProvenanceRepository, 'resolveVersionContent'>
  withSessionMutation?: <Result>(
    projectId: string,
    sessionId: string,
    mutation: () => Promise<Result>,
    label?: string
  ) => Promise<Result>
  // Optional loader for the session's folded-context chunks (fold timeline UI). Absent ⇒ the
  // reviewer command returns an empty list (feature not wired).
  contextSummaryChunks?: (sessionId: string) => Promise<ContextSummaryChunkView[]>
  // Verifies a pinned block against the transcript. Required: without it a pin could not be checked,
  // and an unchecked pin would be worse than none.
  searchEvidence: Pick<SearchEvidenceService, 'verify'>
}

type ReviewerCommandOwner = Readonly<{
  run: (request: ReviewRunRequest) => Promise<ReviewRunResult>
  triggerReview: (request: ReviewRunRequest) => Promise<ReviewRunResult>
  getForSession: (request: ReviewSessionRequest) => Promise<ReviewWithChecks[]>
  abortFixLoop: (request: ReviewSessionRequest) => void
  getChecklist: (request: ReviewSessionRequest) => Promise<VerificationChecklist>
  mutateChecklist: (request: VerificationChecklistMutationRequest) => Promise<void>
  getChunks: (request: ReviewSessionRequest) => Promise<ContextSummaryChunkView[]>
  // Pins a verified search-hit line to a review, or lists what is pinned.
  evidence: (request: ReviewEvidenceRequest) => Promise<ReviewEvidenceResponse>
}>

// Owns reviewer arbitration and fix-loop cancellation independently from any command transport.
// The triggerReview alias preserves the existing direct-call result returned by IPC registration.
const createReviewerCommandOwner = (options: ReviewerIpcOptions): ReviewerCommandOwner => {
  const storageRoot = options.storageRoot ?? resolveStorageRoot()
  const dataRoot = options.dataRoot ?? resolveDataRoot()
  const reviewRepository = createDefaultReviewRepository(storageRoot, dataRoot)
  // Human-pinned evidence lives in its own table, verified against the transcript through the same
  // check the palette offers — a stored pin always describes a block that matched when it was pinned.
  const reviewEvidence = createReviewEvidenceService({
    reviews: {
      findReviewById: (reviewId) => reviewRepository.findReviewById(reviewId),
      listReviewEvidence: (reviewIds) => reviewRepository.listReviewEvidence(reviewIds),
      appendReviewEvidence: (input) => reviewRepository.appendReviewEvidence(input)
    },
    searchEvidence: options.searchEvidence
  })
  const sessionRepository = new SessionRepository(storageRoot)
  const artifactProvenanceRepository =
    options.artifactProvenanceRepository ??
    new ArtifactProvenanceRepository({
      storageRoot: dataRoot,
      getClient: () => getProjectDbClient(storageRoot),
      loadSession: (projectId, appSessionId) =>
        sessionRepository.loadSession(projectId, appSessionId)
    })
  // Per-session AbortControllers for active fix loops. Keyed by the main session id (not the
  // reviewer session id). Entries are created when a fix loop starts and deleted when it ends.
  const fixLoopAbortControllers = new Map<string, AbortController>()

  // Guards against concurrent reviews of the same turn — e.g. a double-clicked "Re-run review" or two
  // stale cards fired at once. Project is part of the key because Session ids are not globally owned.
  // The renderer also disables its button, but this is the authoritative guard.
  const inFlightReviewKeys = new Set<string>()

  // Scopes already recomposed on an earlier get-for-session, reused while the session revision and the
  // artifacts' size+mtime are unchanged (see scope-cache.ts). Bounded LRU, so panel refreshes and
  // project switches cost a stat per artifact instead of a version query + full re-hash.
  const scopeCache = createReviewScopeCache()

  // Loads persisted reviews for a session at startup, flagging any whose
  // audited turn has since changed (e.g. an artifact was edited after the review completed) so the UI
  // does not present a stale verdict as current.
  const getForSession = async (request: ReviewSessionRequest): Promise<ReviewWithChecks[]> => {
    const startedAt = Date.now()
    // The segments above answer "which step", not "was the process running while it accrued" — the same
    // question every other slow line in the app now answers. Sampled at the same instant as `startedAt` so
    // both cover one window.
    const cpuStartedAt = process.cpuUsage()
    const reviews = await reconcileOrphanedRunningReviews(
      await reviewRepository.getReviewsForProjectSession(request.projectId, request.appSessionId),
      (reviewId) =>
        reviewRepository.updateReview(reviewId, {
          lifecycle: 'error',
          errorMessage: ORPHANED_RUNNING_REVIEW_ERROR
        })
    )
    const reviewsQueryMs = Date.now() - startedAt
    let session: PersistedChatSession | undefined
    const loadStartedAt = Date.now()
    try {
      session = await sessionRepository.loadSession(request.projectId, request.appSessionId)
    } catch {
      // Unchanged behaviour (a deleted/unreadable Session has no evidence to recompute), but the
      // segments still go out: "the session could not be read" and "the session was read fast" look
      // identical to the channel log otherwise.
      const sessionLoadMs = Date.now() - loadStartedAt
      const unavailableTotalMs = Date.now() - startedAt
      const unavailableCpuEndedAt = process.cpuUsage()
      log.warn('review load segments', {
        projectId: request.projectId,
        appSessionId: request.appSessionId,
        reviews: reviews.length,
        reviewsQueryMs,
        sessionLoadMs,
        sessionUnavailable: true,
        flagMs: 0,
        totalMs: unavailableTotalMs,
        ...cpuAttributionFields(cpuStartedAt, unavailableCpuEndedAt, unavailableTotalMs),
        ...heldSplitFields(startedAt, unavailableTotalMs)
      })
      return reviews
    }
    const sessionLoadMs = Date.now() - loadStartedAt
    const flagStartedAt = Date.now()
    // Counted by the flag pass itself: how many scope recompositions the reviews actually needed. The
    // same session can hold sixty completed reviews over thirty-three turns, and the difference is what
    // an earlier reading could not see (it only ever showed one flagMs for the whole list).
    const scopeStats = { scopeComputations: 0, scopeReuses: 0, scopeCacheHits: 0 }
    const flagged = await flagStaleReviews(
      reviews,
      session,
      dataRoot,
      (versionRequest) => artifactProvenanceRepository.resolveVersionContent(versionRequest),
      scopeStats,
      scopeCache
    )
    const flagMs = Date.now() - flagStartedAt
    const totalMs = Date.now() - startedAt
    // Sampled at the same instant as `totalMs`: the three segments are wall clock only.
    const cpuEndedAt = process.cpuUsage()
    if (totalMs >= SLOW_REVIEW_LOAD_MS) {
      log.warn('review load segments', {
        projectId: request.projectId,
        appSessionId: request.appSessionId,
        reviews: reviews.length,
        reviewsQueryMs,
        sessionLoadMs,
        flagMs,
        totalMs,
        // How many recompositions the flag pass needed for those reviews. Present only on this slow line,
        // so an ordinary load's record is unchanged.
        ...(scopeStats.scopeComputations > 0 ? { ...scopeStats } : {}),
        ...cpuAttributionFields(cpuStartedAt, cpuEndedAt, totalMs),
        ...heldSplitFields(startedAt, totalMs)
      })
    }
    return flagged
  }

  const abortFixLoop = (request: ReviewSessionRequest): void => {
    const key = `${request.projectId}\0${request.appSessionId}`
    const controller = fixLoopAbortControllers.get(key)
    if (controller) {
      log.info('fix loop abort requested', request)
      controller.abort()
    } else {
      log.warn('abort-fix-loop: no active fix loop found for session', request)
    }
  }

  // Loads the session's aggregated verification checklist (all warn/fail claims across reviews).
  const getChecklist = async (request: ReviewSessionRequest): Promise<VerificationChecklist> => {
    return reviewRepository.getVerificationChecklist(request.projectId, request.appSessionId)
  }

  // Marks a checklist claim addressed (or reopens it). After the mutation the session's reviews
  // are re-pushed so every open window sees the flipped resolution immediately.
  const mutateChecklist = async (request: VerificationChecklistMutationRequest): Promise<void> => {
    await reviewRepository.updateChecklistClaimResolution(
      request.projectId,
      request.appSessionId,
      request.rootFindingId,
      request.resolution
    )
    const reviews = await getForSession(request)
    for (const review of reviews) broadcastReviewUpdate({ review })
  }

  // Loads the session's folded-context chunks (fold timeline). Returns [] when the feature is not
  // wired or the session has no chunks.
  const getChunks = async (request: ReviewSessionRequest): Promise<ContextSummaryChunkView[]> => {
    if (!options.contextSummaryChunks) return []
    return options.contextSummaryChunks(request.appSessionId)
  }

  // Returns whether a review actually STARTED. The session is loaded up front (not in the background)
  // so a load failure — or an already-in-flight run for this turn — is reported as started:false with
  // NO Review row created. That lets a caller (e.g. the ReviewerCard "Re-run") release its pending
  // state and leave the turn retriable, instead of us fabricating a non-retriable error review.
  const triggerReview = async (request: ReviewRunRequest): Promise<ReviewRunResult> => {
    const { sessionId, turnMessageId, scopeTurnMessageId, projectId, mainSessionId, model } =
      request

    // Ownership gate, and it is a STATE check rather than a timing one: `fixLoopAbortControllers` is
    // written by onFixLoopStart/onFixLoopEnd, so an active key means a fix loop currently owns this
    // session. The [Auditor] correction prompt is a normal prompt turn, so its stop is indistinguishable
    // from a user turn's — auto-review used to start a second review of the very turn the loop was
    // re-reviewing (measured on the real machine: two concurrent reviewer sessions, 143 tool calls each,
    // then the duplicate loop's injection failed with `An ACP prompt is already running for this session`
    // and its checks were marked unaddressed). Manual reviews stay allowed: the user may force one.
    if (request.origin === 'auto') {
      const ownerKey = `${projectId}\0${mainSessionId ?? sessionId}`
      if (fixLoopAbortControllers.has(ownerKey)) {
        log.info('auto review skipped: the fix loop owns this session', {
          sessionId,
          turnMessageId,
          mainSessionId: mainSessionId ?? sessionId
        })
        return { started: false, reason: 'fix-loop-active' }
      }
    }

    // Reserve the turn SYNCHRONOUSLY (before any await) so a double-click / multiple stale cards can't
    // both pass the guard before the key is set. Released on the start-failure paths and, on success,
    // in the background run's finally.
    const inFlightKey = `${projectId}\0${sessionId}\0${turnMessageId}`
    if (inFlightReviewKeys.has(inFlightKey)) {
      log.info('review skipped: already in flight for this turn', { sessionId, turnMessageId })
      // The turn IS being handled by the in-flight run — this is NOT a retry candidate. Retrying
      // after the lock releases would launch a duplicate review (and possibly a second fix loop).
      return { started: false, reason: 'already-in-flight' }
    }
    inFlightReviewKeys.add(inFlightKey)

    // Atomic per-turn idempotency for auto-review. The in-flight key (reserved synchronously above)
    // serializes concurrent starts; this DB check — running while we hold that key — covers the other
    // half: a run by another entry that has already COMPLETED and released its key. main is the single
    // process every renderer's IPC funnels through, so together they are the real mutex the renderer's
    // store check could only approximate (that check races across processes). If any review already
    // exists for this turn, an auto request is a duplicate → refuse. Manual re-runs (Request review,
    // stale/error Re-run) set origin='manual' and skip this so the user can force a fresh review.
    if (request.origin === 'auto') {
      try {
        const existing = await reviewRepository.getReviewsForProjectSession(projectId, sessionId)
        if (existing.some((review) => review.turnMessageId === turnMessageId)) {
          inFlightReviewKeys.delete(inFlightKey)
          log.info('auto review skipped: turn already has a review', { sessionId, turnMessageId })
          return { started: false, reason: 'already-reviewed' }
        }
      } catch (error) {
        // Fail CLOSED: if the lookup itself threw we cannot confirm the turn is un-reviewed, and
        // proceeding could create a second review/fix-loop for a turn that already has one — exactly the
        // cross-entry duplicate this check exists to prevent. Release the lock and report a retryable
        // failure so the auto path re-runs the (now hopefully recovered) check instead of duplicating.
        inFlightReviewKeys.delete(inFlightKey)
        log.warn('auto-review idempotency check failed; refusing to start (fail-closed)', {
          sessionId,
          turnMessageId,
          error: error instanceof Error ? error.message : String(error)
        })
        return { started: false, reason: 'idempotency-check-failed' }
      }
    }

    // Direct, repeatable loader used both for the start gate and every fix-loop refresh. The previous
    // closure returned the `session` variable below forever, so a correction turn could never appear.
    const loadCurrentSession = async (): Promise<PersistedChatSession | undefined> => {
      if (projectId) return sessionRepository.loadSession(projectId, sessionId)
      const { sessions } = await sessionRepository.loadAll()
      return sessions.find((candidate) => candidate.id === sessionId)
    }

    let session: PersistedChatSession | undefined
    try {
      session = await loadCurrentSession()
    } catch (error) {
      // No Review row exists to update, so surface the failure only as started:false — the renderer
      // keeps the (stale) card and its Re-run affordance so the user can try again.
      inFlightReviewKeys.delete(inFlightKey)
      log.error('review start failed: could not load session', {
        sessionId,
        turnMessageId,
        error: error instanceof Error ? error.message : String(error)
      })
      // Transient store read failure — no Review row, lock released. Safe (and worth) retrying.
      return { started: false, reason: 'load-failed' }
    }

    // Session load succeeded but the id is gone (deleted between the card render and the click).
    // Bail out exactly like the load-failure path: release the lock and report started:false with NO
    // Review row. Falling through to runReview would create a non-retriable error card that replaces
    // the (stale) card the user was trying to re-run, and an earlier turn has no composer entry to
    // recover from — so the turn would be stuck. started:false keeps the existing card and its Re-run.
    if (!session) {
      inFlightReviewKeys.delete(inFlightKey)
      log.warn('review start failed: session not found', { sessionId, turnMessageId })
      // The session may simply not be flushed to disk yet (async persistence queue) — a retry can
      // catch it once the write lands, so report the race-shaped reason rather than a hard failure.
      return { started: false, reason: 'not-found' }
    }

    log.info('review triggered', { sessionId, turnMessageId })

    let releaseDataRootWriter: (() => void) | undefined
    try {
      // The review can publish immutable scope snapshots after `triggerReview` has already returned
      // started:true. Hold a migration writer lease until the background review/fix loop actually
      // settles, so storage cutover cannot race that late sidecar write.
      releaseDataRootWriter = acquireDataRootWriter()
    } catch {
      inFlightReviewKeys.delete(inFlightKey)
      return { started: false, reason: 'run-failed' }
    }

    // Resolve `started` only once the running Review row has actually been created and pushed
    // (runReview's onStarted). If runReview fails BEFORE that (scope resolution or the DB insert), it
    // settles without onStarted → started:false, so the caller (Re-run) stays retriable. The full
    // review (reviewer session + fix loop) continues in the background regardless.
    return await new Promise<ReviewRunResult>((resolveStart) => {
      let settled = false
      const settle = (result: ReviewRunResult): void => {
        if (settled) return
        settled = true
        resolveStart(result)
      }

      // Create an AbortController for this review's fix loop. The controller is registered
      // before runReview starts so the abort-fix-loop handler can find it immediately.
      const abortController = new AbortController()
      const effectiveMainSessionId = mainSessionId ?? sessionId
      const effectiveMainSessionKey = `${projectId}\0${effectiveMainSessionId}`

      void runReview({
        sessionId,
        turnMessageId,
        scopeTurnMessageId,
        projectId,
        mainSessionId,
        model: model ?? '',
        supervisor: request.supervisor,
        // The renderer derives the supervisor wake-ups from the session's own activities and sends them
        // with the request; without this line the ledger dies at this boundary and the reviewer silently
        // never sees it (measured: 12 reviews started, 0 ledgers attached, while the policy did fire on
        // the same recorded activities).
        // Reload on every orchestrator request. In particular, the post-correction read must observe
        // the newly persisted [Auditor] and agent messages instead of the review-start snapshot.
        getSession: loadCurrentSession,
        reviewRepository,
        runSessionMutation: options.withSessionMutation
          ? (mutation) =>
              options.withSessionMutation!(projectId, sessionId, mutation, 'review-persist')
          : undefined,
        acpRuntime: options.acpRuntime,
        // Artifacts live under the relocatable data root; DB/sessions stay on the config root.
        artifactStorageRoot: dataRoot,
        artifactVersionContentResolver: (request) =>
          artifactProvenanceRepository.resolveVersionContent(request),
        reviewerMcpEntryPath: options.mcpEntryPath,
        onStarted: () => settle({ started: true }),
        onReviewUpdate: (review: ReviewWithChecks) => {
          broadcastReviewUpdate({ review })
        },
        // Before the correction prompt is sent, suppress the next auto-review for the main
        // session so the [Auditor] correction turn's stop event does not re-trigger a review.
        onCorrectionPrompt: () => {
          if (mainSessionId) {
            broadcastSuppressNextAutoReview(projectId, mainSessionId)
          }
        },
        // If the correction turn fails to send, its stop never arrives — clear the suppression so
        // the session's next real turn still gets auto-reviewed.
        onCorrectionFailed: () => {
          if (mainSessionId) {
            broadcastSuppressNextAutoReview(projectId, mainSessionId, true)
          }
        },
        // Broadcast fix-loop lifecycle events and register/deregister the abort controller.
        onFixLoopStart: () => {
          fixLoopAbortControllers.set(effectiveMainSessionKey, abortController)
          broadcastFixLoopStart(projectId, effectiveMainSessionId)
        },
        onFixLoopEnd: () => {
          fixLoopAbortControllers.delete(effectiveMainSessionKey)
          broadcastFixLoopEnd(projectId, effectiveMainSessionId)
        },
        fixLoopAbortSignal: abortController.signal
      })
        .catch((error: unknown) => {
          // runReview records expected failures as lifecycle='error' itself; an unexpected throw here
          // (e.g. the createReview insert failed before onStarted) is logged and reported as not-started.
          log.error('runReview threw unexpectedly', {
            sessionId,
            turnMessageId,
            error: error instanceof Error ? error.message : String(error)
          })
        })
        .finally(() => {
          // If the run ended without ever signalling onStarted, no review actually began — this is a
          // genuine pre-push failure (scope/insert), not a persistence race, so it is not auto-retried.
          settle({ started: false, reason: 'run-failed' })
          inFlightReviewKeys.delete(inFlightKey)
          releaseDataRootWriter?.()
        })
    })
  }

  return {
    run: triggerReview,
    triggerReview,
    getForSession,
    abortFixLoop,
    getChecklist,
    mutateChecklist,
    getChunks,
    evidence: reviewEvidence.handle
  }
}

// Registers the legacy Electron adapter against an injectable owner. A future Host command
// registrar can receive the same owner instance without duplicating arbitration state.
const registerReviewerIpcHandlers = (
  options: ReviewerIpcOptions,
  owner: ReviewerCommandOwner = createReviewerCommandOwner(options)
): ReviewerCommandOwner => {
  ipcMainHandle(REVIEWER_IPC.RUN, (_event, request: ReviewRunRequest) => owner.run(request))
  ipcMainHandle(REVIEWER_IPC.GET_FOR_SESSION, (_event, request: ReviewSessionRequest) =>
    owner.getForSession(request)
  )
  ipcMainHandle(REVIEWER_IPC.ABORT_FIX_LOOP, (_event, request: ReviewSessionRequest) =>
    owner.abortFixLoop(request)
  )
  ipcMainHandle(REVIEWER_IPC.GET_CHECKLIST, (_event, request: ReviewSessionRequest) =>
    owner.getChecklist(request)
  )
  ipcMainHandle(
    REVIEWER_IPC.MUTATE_CHECKLIST,
    (_event, request: VerificationChecklistMutationRequest) => owner.mutateChecklist(request)
  )
  ipcMainHandle(REVIEWER_IPC.GET_CHUNKS, (_event, request: ReviewSessionRequest) =>
    owner.getChunks(request)
  )
  ipcMainHandle(REVIEWER_IPC.EVIDENCE, (_event, request: ReviewEvidenceRequest) =>
    owner.evidence(request)
  )
  return owner
}

export type { ReviewerCommandOwner, ReviewerIpcOptions }
export { registerReviewerIpcHandlers, createReviewerCommandOwner, createDefaultReviewRepository }
