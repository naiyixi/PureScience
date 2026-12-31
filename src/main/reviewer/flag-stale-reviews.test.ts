import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createLinearConversationGraph } from '../../shared/conversation-graph'
import type { ReviewWithChecks } from '../../shared/reviewer'
import type { PersistedChatSession } from '../../shared/session-persistence'
import { bumpSessionRevision } from '../session-persistence/session-revision'
import {
  flagStaleReviews,
  ORPHANED_RUNNING_REVIEW_ERROR,
  reconcileOrphanedRunningReviews
} from './stale-reviews'
import { resolveTurnScopeWithArtifactDigests } from './artifact-digest'
import { createReviewScopeCache } from './scope-cache'

let storageRoot: string | undefined

afterEach(async () => {
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true })
    storageRoot = undefined
  }
})

const buildSession = (): PersistedChatSession => ({
  id: 'session-1',
  projectId: 'project-1',
  title: 'Session',
  cwd: '/tmp',
  status: 'idle',
  messages: [
    {
      id: 'u1',
      role: 'user',
      content: 'go',
      status: 'complete',
      eventIds: [],
      createdAt: 1000,
      updatedAt: 1000
    },
    {
      id: 'a1',
      role: 'agent',
      content: 'done',
      status: 'complete',
      eventIds: [],
      artifactIds: ['session-1:a1:report.csv'],
      createdAt: 1002,
      updatedAt: 1002
    }
  ],
  createdAt: 1000,
  updatedAt: 1002
})

const buildReview = (
  scope: Awaited<ReturnType<typeof resolveTurnScopeWithArtifactDigests>>,
  overrides: Partial<ReviewWithChecks> = {}
): ReviewWithChecks => ({
  id: 'review-1',
  projectId: 'project-1',
  sessionId: 'session-1',
  turnMessageId: 'a1',
  scope,
  lifecycle: 'complete',
  outcome: 'pass',
  model: 'test',
  reviewerLog: [],
  checks: [],
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides
})

const writeArtifact = async (root: string, contents: string): Promise<void> => {
  const dir = join(root, 'artifacts', 'project-1', 'session-1', 'a1')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'report.csv'), contents, 'utf8')
}

describe('flagStaleReviews', () => {
  it('flags a completed review when the artifact it audited was edited afterward', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scopeAtReviewTime = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scopeAtReviewTime)

    // The artifact is edited outside the app after the review completed.
    await writeArtifact(storageRoot, 'a,b\n9,9\n')

    const [flagged] = await flagStaleReviews([review], session, storageRoot)

    expect(flagged.stale).toBe(true)
  })

  it('does not flag a completed review when nothing about its turn has changed', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)

    const [result] = await flagStaleReviews([review], session, storageRoot)

    // Computed-not-stale is an explicit false (distinct from "couldn't compute" = undefined).
    expect(result.stale).toBe(false)
  })

  it('never flags a running or errored review (no verdict to invalidate)', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const running = buildReview(scope, { lifecycle: 'running', outcome: null })
    const errored = buildReview(scope, { lifecycle: 'error', outcome: null })

    await writeArtifact(storageRoot, 'a,b\n9,9\n')

    const [flaggedRunning, flaggedErrored] = await flagStaleReviews(
      [running, errored],
      session,
      storageRoot
    )

    expect(flaggedRunning.stale).toBeUndefined()
    expect(flaggedErrored.stale).toBeUndefined()
  })

  it('fails open (unflagged) when the session is missing, instead of hiding the verdict', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)

    const [result] = await flagStaleReviews([review], undefined, storageRoot)

    expect(result.stale).toBeUndefined()
  })

  it('fails closed when active-session Artifact evidence cannot be recomputed', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-unavailable-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)
    await rm(join(storageRoot, 'artifacts'), { recursive: true, force: true })

    const [result] = await flagStaleReviews([review], session, storageRoot)

    expect(result.stale).toBe(true)
  })

  it('recomputes against scope.turnMessageId, so a fix-loop review is not falsely stale', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')

    // A fix-loop re-review: its SCOPE is the correction turn (a1), but the row is grouped under the
    // ORIGINAL turn id (u1). Recomputing with review.turnMessageId (u1) would resolve a different turn
    // and always mismatch; recomputing with scope.turnMessageId (a1) correctly matches when unchanged.
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const fixLoopReview = buildReview(scope, { turnMessageId: 'u1' })

    const [result] = await flagStaleReviews([fixLoopReview], session, storageRoot)

    // Correctly resolves the correction turn (a1) and finds it unchanged → explicit not-stale.
    expect(result.stale).toBe(false)
  })

  it('recomputes one scope for reviews of the same turn instead of one per review', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-shared-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    // The shape a real Session produces: a fix-loop re-review of the same turn, grouped with the first.
    const first = buildReview(scope)
    const reReview = buildReview(scope, { id: 'review-2' })
    const artifactPath = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      'a1',
      'report.csv'
    )
    let versionResolves = 0
    const stats = { scopeComputations: 0, scopeReuses: 0 }

    const [flaggedFirst, flaggedReReview] = await flagStaleReviews(
      [first, reReview],
      session,
      storageRoot,
      () => {
        versionResolves += 1
        return Promise.resolve({ path: artifactPath, filename: 'report.csv' })
      },
      stats
    )

    // The artifact bytes and the version lookup are read once for the pair, not once per review.
    expect(versionResolves).toBe(1)
    expect(stats).toEqual({ scopeComputations: 1, scopeReuses: 1 })
    expect(flaggedFirst.stale).toBe(false)
    expect(flaggedReReview.stale).toBe(false)
  })

  it('still recomputes separately for reviews of different turns', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-distinct-'))
    const session = buildSession()
    session.messages.push({
      id: 'a2',
      role: 'agent',
      content: 'second answer',
      status: 'complete',
      eventIds: [],
      artifactIds: [],
      createdAt: 1003,
      updatedAt: 1003
    })
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const firstScope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const secondScope = await resolveTurnScopeWithArtifactDigests(session, 'a2', storageRoot)
    const stats = { scopeComputations: 0, scopeReuses: 0 }

    const [flaggedFirst, flaggedSecond] = await flagStaleReviews(
      [buildReview(firstScope), buildReview(secondScope, { id: 'review-2', turnMessageId: 'a2' })],
      session,
      storageRoot,
      undefined,
      stats
    )

    expect(stats).toEqual({ scopeComputations: 2, scopeReuses: 0 })
    expect(flaggedFirst.stale).toBe(false)
    expect(flaggedSecond.stale).toBe(false)
  })

  it('fails closed on every review sharing a turn whose evidence cannot be recomputed', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-shared-unavailable-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const first = buildReview(scope)
    const reReview = buildReview(scope, { id: 'review-2' })
    await rm(join(storageRoot, 'artifacts'), { recursive: true, force: true })
    const stats = { scopeComputations: 0, scopeReuses: 0 }

    const [flaggedFirst, flaggedReReview] = await flagStaleReviews(
      [first, reReview],
      session,
      storageRoot,
      undefined,
      stats
    )

    // A shared recomposition that failed is not shared as a success: both reviews fail closed, and the
    // same inputs are not retried for the second review.
    expect(flaggedFirst.stale).toBe(true)
    expect(flaggedReReview.stale).toBe(true)
    expect(stats).toEqual({ scopeComputations: 1, scopeReuses: 1 })
  })

  it('recomputes a historical review against its frozen Branch after the active Branch changes', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-historical-branch-'))
    const session = buildSession()
    const reviewedMessage = session.messages.find((message) => message.id === 'a1')!
    reviewedMessage.artifactIds = undefined
    const graph = createLinearConversationGraph({
      sessionId: session.id,
      messages: session.messages,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt
    })
    session.conversationGraph = graph
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)

    const frame = graph.frames[0]
    const originalBranch = graph.branches[0]
    const runtimeSegmentId = graph.runtimeSegments[0].id
    const editedBranchId = 'edited-branch'
    graph.branches.push({
      id: editedBranchId,
      agentFrameId: frame.id,
      parentBranchId: originalBranch.id,
      supersededMessageId: 'u1',
      headMessageId: 'a1-edited',
      createdAt: 2000,
      updatedAt: 2002
    })
    graph.messages.push(
      {
        id: 'u1-edited',
        role: 'user',
        content: 'different prompt',
        status: 'complete',
        eventIds: [],
        createdAt: 2000,
        updatedAt: 2000,
        agentFrameId: frame.id,
        introducedOnBranchId: editedBranchId,
        revisionRootMessageId: 'u1',
        supersedesMessageId: 'u1',
        runtimeSegmentId
      },
      {
        id: 'a1-edited',
        role: 'agent',
        content: 'different answer',
        status: 'complete',
        eventIds: [],
        createdAt: 2002,
        updatedAt: 2002,
        agentFrameId: frame.id,
        introducedOnBranchId: editedBranchId,
        parentMessageId: 'u1-edited',
        runtimeSegmentId
      }
    )
    frame.activeBranchId = editedBranchId

    const [result] = await flagStaleReviews([review], session, storageRoot)

    expect(result.stale).toBe(false)
  })

  it('reuses a scope across calls while nothing changed, and recomputes when the artifact is edited', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-cache-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const artifactPath = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      'a1',
      'report.csv'
    )
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)
    const cache = createReviewScopeCache()
    let versionResolves = 0
    const resolver = (): Promise<{ path: string; filename: string }> => {
      versionResolves += 1
      return Promise.resolve({ path: artifactPath, filename: 'report.csv' })
    }

    const firstStats = { scopeComputations: 0, scopeReuses: 0 }
    const [first] = await flagStaleReviews(
      [review],
      session,
      storageRoot,
      resolver,
      firstStats,
      cache
    )
    const secondStats = { scopeComputations: 0, scopeReuses: 0 }
    const [second] = await flagStaleReviews(
      [review],
      session,
      storageRoot,
      resolver,
      secondStats,
      cache
    )

    // Second call: no version query, no re-hash — the scope came from the cache.
    expect(versionResolves).toBe(1)
    expect(firstStats).toEqual({ scopeComputations: 1, scopeReuses: 0 })
    expect(secondStats).toEqual({ scopeComputations: 0, scopeReuses: 1, scopeCacheHits: 1 })
    expect(first.stale).toBe(false)
    expect(second.stale).toBe(false)

    // Editing the artifact invalidates the cached scope on the next call: it is recomputed and the
    // stored review is now correctly reported as stale.
    await writeArtifact(storageRoot, 'a,b\n1,2\n3,4\n')
    const thirdStats = { scopeComputations: 0, scopeReuses: 0 }
    const [third] = await flagStaleReviews(
      [review],
      session,
      storageRoot,
      resolver,
      thirdStats,
      cache
    )

    expect(versionResolves).toBe(2)
    expect(thirdStats).toEqual({ scopeComputations: 1, scopeReuses: 0 })
    expect(third.stale).toBe(true)
  })

  it('drops a cached scope after a durable session write bumps the revision', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-cache-revision-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)
    const cache = createReviewScopeCache()

    await flagStaleReviews([review], session, storageRoot, undefined, undefined, cache)
    bumpSessionRevision()
    const stats = { scopeComputations: 0, scopeReuses: 0 }
    await flagStaleReviews([review], session, storageRoot, undefined, stats, cache)

    expect(stats).toEqual({ scopeComputations: 1, scopeReuses: 0 })
  })

  it('does not cache a scope whose recomposition failed', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'flag-stale-cache-failed-'))
    const session = buildSession()
    await writeArtifact(storageRoot, 'a,b\n1,2\n')
    const scope = await resolveTurnScopeWithArtifactDigests(session, 'a1', storageRoot)
    const review = buildReview(scope)
    const cache = createReviewScopeCache()
    await rm(join(storageRoot, 'artifacts'), { recursive: true, force: true })

    const [first] = await flagStaleReviews(
      [review],
      session,
      storageRoot,
      undefined,
      undefined,
      cache
    )

    expect(first.stale).toBe(true)
    expect(cache.size()).toBe(0)
  })
})

describe('reconcileOrphanedRunningReviews', () => {
  const running = (overrides: Partial<ReviewWithChecks> = {}): ReviewWithChecks =>
    buildReview({} as never, {
      lifecycle: 'running',
      outcome: null,
      updatedAt: 1_000,
      ...overrides
    })

  it('settles a running row older than the window with a named error', async () => {
    // Measured 2026-12-25: three `running` rows were still spinning on reload — one eight hours after
    // its reviewer hung at MCP readiness. They must become a retriable error, not an endless spinner.
    const persisted: string[] = []
    const stale = running({ id: 'stale' })
    const fresh = running({ id: 'fresh', updatedAt: 9_500 })

    const [settled, kept] = await reconcileOrphanedRunningReviews(
      [stale, fresh],
      async (reviewId) => {
        persisted.push(reviewId)
        return {
          ...stale,
          lifecycle: 'error',
          errorMessage: ORPHANED_RUNNING_REVIEW_ERROR,
          checks: undefined
        } as unknown as Awaited<ReturnType<typeof buildReview>>
      },
      10_000,
      1_000
    )

    expect(persisted).toEqual(['stale'])
    expect(settled.lifecycle).toBe('error')
    expect(settled.errorMessage).toBe(ORPHANED_RUNNING_REVIEW_ERROR)
    expect(settled.checks).toEqual([])
    expect(kept.lifecycle).toBe('running')
  })

  it('keeps the row as it was when the write fails, and never touches non-running reviews', async () => {
    const stale = running({ id: 'stale' })
    const done = buildReview({} as never, { lifecycle: 'complete', updatedAt: 1_000 })
    const persisted: string[] = []

    const [settled] = await reconcileOrphanedRunningReviews(
      [stale],
      async (reviewId) => {
        persisted.push(reviewId)
        throw new Error('db down')
      },
      10_000,
      1_000
    )

    expect(persisted).toEqual(['stale'])
    expect(settled.lifecycle).toBe('running')
    expect(
      await reconcileOrphanedRunningReviews([done], async () => {
        throw new Error('must not be called')
      })
    ).toEqual([done])
  })
})
