import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ReviewRunRequest } from '../../shared/reviewer'
import { REVIEWER_IPC } from '../../shared/reviewer'
import type { AcpRuntime } from '../acp/runtime'
import { sharedLoopHeldWindows } from '../diagnostics/loop-held-windows'

// Distinct roots so a config-vs-data mix-up is unambiguous: artifacts must read from the data root.
const CONFIG_ROOT = '/tmp/purescience-config-root'
const DATA_ROOT = '/tmp/purescience-data-root'

// Capture every ipcMain.handle registration so handlers can be invoked directly in the test.
const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) => {
      handlers.set(channel, handler)
    }
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

vi.mock('../storage-root', () => ({
  resolveStorageRoot: () => CONFIG_ROOT,
  resolveDataRoot: () => DATA_ROOT
}))

// Capture reviewer:ipc warnings so the segment breakdown that reaches the field log can be asserted.
const { loggerWarnings } = vi.hoisted(() => ({
  loggerWarnings: [] as { message: string; payload: Record<string, unknown> }[]
}))
vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: () => undefined,
    info: () => undefined,
    warn: (message: string, payload: Record<string, unknown>) => {
      loggerWarnings.push({ message, payload })
    },
    error: () => undefined
  })
}))

const runReview = vi.fn().mockResolvedValue(undefined)
vi.mock('./orchestrator', () => ({
  runReview: (options: unknown) => runReview(options)
}))

// Controllable review lookup so a test can make main's auto-idempotency check find an existing review.
// The thunk passed to ReviewRepository (`() => getProjectDbClient(storageRoot)`) closes over the
// resolved storageRoot. Capturing the thunk in the constructor lets the injected-config-root test
// invoke it directly and observe which storageRoot the thunk was constructed against.
const reviewRepositoryThunks: Array<() => unknown> = []
const getReviewsForSession = vi.fn().mockResolvedValue([])
vi.mock('./repository', () => ({
  ReviewRepository: class {
    constructor(thunk: () => unknown) {
      reviewRepositoryThunks.push(thunk)
    }
    getReviewsForSession = getReviewsForSession
    getReviewsForProjectSession = getReviewsForSession
  }
}))

// Spies on getProjectDbClient so the injected-config-root test can assert that
// registerReviewerIpcHandlers really passes options.storageRoot into the prisma-client getter that
// the ReviewRepository's lazy thunk captures. A regression that re-introduces resolveStorageRoot()
// here would otherwise slip past unnoticed.
const getProjectDbClient = vi.fn()
vi.mock('../projects/prisma-client', () => ({
  getProjectDbClient: (...args: unknown[]) =>
    (getProjectDbClient as unknown as (...a: unknown[]) => unknown)(...args)
}))

// Shared, controllable session loader so a test can make the pre-runReview session load fail.
// Same capture pattern as ReviewRepository above.
const sessionRepositoryRoots: string[] = []
const sessionLoadAll = vi.fn().mockResolvedValue({ sessions: [] })
const sessionLoadOne = vi.fn().mockResolvedValue({ id: 'session-1' })
vi.mock('../session-persistence/repository', () => ({
  SessionRepository: class {
    constructor(root: string) {
      sessionRepositoryRoots.push(root)
    }
    loadAll = sessionLoadAll
    loadSession = sessionLoadOne
  },
  // storage-root imports these names from the same module in production; keep them defined.
  DEV_SESSION_DIR_NAME: 'dev',
  PROD_SESSION_DIR_NAME: 'prod',
  getSessionPersistenceDir: () => CONFIG_ROOT
}))

// Capture broadcasts so a test can assert the start-failure error review reaches the renderer.
const broadcastToRenderers = vi.fn()
vi.mock('../renderer-broadcast', () => ({ broadcastToRenderers }))

// Treat stale-review detection as a no-op identity function so GET_FOR_SESSION tests stay focused
// on the IPC wiring (no scope resolution / file IO). Tests that exercise staleness use a real
// repository-driven setup, not this stubbed path. The mock forwards ALL args so the spy records the
// full call (reviews, session, dataRoot) the way the production function receives it.
const flagStaleReviews = vi.fn(async (reviews: unknown) => reviews)
vi.mock('./stale-reviews', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./stale-reviews')>()
  return {
    ...actual,
    flagStaleReviews: (...args: unknown[]) =>
      (flagStaleReviews as unknown as (...a: unknown[]) => unknown)(...args)
  }
})

const { createReviewerCommandOwner, registerReviewerIpcHandlers } = await import('./ipc')
const { beginMigration, clearMigrationPending } = await import('../storage/migration-state')

const acpRuntime = {} as AcpRuntime
// Evidence verification is required by the reviewer owner; these tests exercise other paths, so the
// stub answers the way a missing block would, which is the honest answer when nothing is pinned.
const searchEvidence = {
  verify: vi.fn(async () => ({
    status: 'unavailable' as const,
    reason: 'message-not-found' as const
  }))
}

const createRequest = (): ReviewRunRequest => ({
  sessionId: 'session-1',
  turnMessageId: 'message-1',
  projectId: 'project-1'
})

// Default: a review that "starts" (signals onStarted so triggerReview resolves started:true) and
// completes immediately. Individual tests override runReview for held/failed runs.
beforeEach(() => {
  runReview.mockReset()
  runReview.mockImplementation((opts?: { onStarted?: () => void }) => {
    opts?.onStarted?.()
    return Promise.resolve(undefined)
  })
  broadcastToRenderers.mockClear()
  flagStaleReviews.mockReset()
  flagStaleReviews.mockImplementation(async (reviews: unknown) => reviews)
  sessionLoadAll.mockReset()
  sessionLoadAll.mockResolvedValue({ sessions: [{ id: 'session-1' }] })
  sessionLoadOne.mockReset()
  // Default: the requested session exists, so triggerReview proceeds to runReview.
  sessionLoadOne.mockResolvedValue({ id: 'session-1' })
  getReviewsForSession.mockReset()
  // Default: no prior review for the turn, so the auto-idempotency check lets the run proceed.
  getReviewsForSession.mockResolvedValue([])
})

afterEach(() => clearMigrationPending())

/**
 * How long a coordination wait may take.
 *
 * Every `vi.waitFor` in this file is a *coordination* wait: it waits for the side effect of a promise
 * that is already in flight (a fake agent receiving the prompt, the runtime reporting a terminal
 * status, a spy being called, the process being killed), never for something that may never happen.
 * The only thing the window has to cover is how long a loaded machine takes to schedule that
 * continuation -- so the default 1s is a quiet-machine budget, not a correctness budget. Measured on
 * this repository: under load a coordinated wait took up to 704ms (34 samples, p90 = 361ms), and the
 * one site that carries a note below failed at ~1.1s under load average ~70 while passing on a quiet
 * machine.
 *
 * 30s matches the window this repository already uses for load-sensitive waits, and it stays well below
 * vitest's 60s per-test timeout, so an assertion that is genuinely stuck still fails as a failure
 * instead of hanging.
 */
const COORDINATION_WINDOW_MS = 30_000

describe('reviewer IPC handlers', () => {
  it('shares one in-flight arbitration owner between direct and IPC commands', async () => {
    let finishRun: (() => void) | undefined
    let backgroundRun: Promise<void> | undefined
    runReview.mockImplementation((options?: { onStarted?: () => void }) => {
      backgroundRun = new Promise<void>((resolve) => {
        options?.onStarted?.()
        finishRun = resolve
      })
      return backgroundRun
    })
    const options = { acpRuntime, searchEvidence }
    const owner = createReviewerCommandOwner(options)
    registerReviewerIpcHandlers(options, owner)

    await expect(owner.run(createRequest())).resolves.toEqual({ started: true })
    await expect(handlers.get(REVIEWER_IPC.RUN)?.({}, createRequest())).resolves.toEqual({
      started: false,
      reason: 'already-in-flight'
    })
    expect(runReview).toHaveBeenCalledTimes(1)

    finishRun?.()
    await backgroundRun
  })

  it('runs reviews with artifacts rooted at the data root, not the config root', async () => {
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    expect(runHandler).toBeDefined()

    runHandler?.({}, createRequest())

    // triggerReview is fire-and-forget; wait for the background session load + runReview call.
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })

    const passed = runReview.mock.calls[0][0] as { artifactStorageRoot: string }
    expect(passed.artifactStorageRoot).toBe(DATA_ROOT)
    expect(passed.artifactStorageRoot).not.toBe(CONFIG_ROOT)
  })

  it('carries the renderer supervisor plan into the run instead of dropping it at this boundary', async () => {
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const supervisor = {
      wakes: [
        {
          kind: 'repeated-tool-failure' as const,
          atTurn: 3,
          evidenceHandle: 'activity:call_1',
          detail: 'notebook_bind_runtime failed 3 times in a row'
        }
      ]
    }
    handlers.get(REVIEWER_IPC.RUN)?.({}, { ...createRequest(), supervisor })

    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })

    // Measured on a real session before this test existed: the policy fired on the recorded activities and
    // 12 reviews started, yet no ledger was ever attached - the plan died in the option list assembled here.
    expect((runReview.mock.calls[0][0] as { supervisor?: unknown }).supervisor).toEqual(supervisor)
  })

  it('leaves the run without a supervisor plan when the turn earned no wake-up', async () => {
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    handlers.get(REVIEWER_IPC.RUN)?.({}, createRequest())

    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })

    // An ordinary turn must stay byte-identical: no empty ledger object, no stray key.
    expect((runReview.mock.calls[0][0] as { supervisor?: unknown }).supervisor).toBeUndefined()
  })

  it('lets injected options override the config/data split independently', async () => {
    runReview.mockClear()
    // Reset the captured-roots recorders so this test only observes its own wiring.
    reviewRepositoryThunks.length = 0
    sessionRepositoryRoots.length = 0
    getProjectDbClient.mockReset()
    registerReviewerIpcHandlers({
      acpRuntime,
      searchEvidence,
      storageRoot: '/tmp/injected-config',
      dataRoot: '/tmp/injected-data'
    })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    runHandler?.({}, createRequest())

    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })

    const passed = runReview.mock.calls[0][0] as { artifactStorageRoot: string }
    expect(passed.artifactStorageRoot).toBe('/tmp/injected-data')
    // ReviewRepository is constructed against the injected config root, not the resolveStorageRoot()
    // default. The repository captures a thunk `() => getProjectDbClient(storageRoot)`; invoke it
    // and assert the captured storageRoot surfaces through the getProjectDbClient spy.
    expect(reviewRepositoryThunks).toHaveLength(1)
    reviewRepositoryThunks[0]?.()
    expect(getProjectDbClient).toHaveBeenCalledWith('/tmp/injected-config')
    expect(getProjectDbClient).not.toHaveBeenCalledWith(CONFIG_ROOT)
    // SessionRepository takes a plain root string, captured by the mock constructor.
    expect(sessionRepositoryRoots).toEqual(['/tmp/injected-config'])
  })

  it('forwards scopeTurnMessageId so a re-run audits the scope turn, grouped under turnMessageId', async () => {
    runReview.mockClear()
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    // Re-running a fix-loop review: grouped under the original turn, but audit the correction turn.
    runHandler?.(
      {},
      { ...createRequest(), turnMessageId: 'original', scopeTurnMessageId: 'correction' }
    )

    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })

    const passed = runReview.mock.calls[0][0] as {
      turnMessageId: string
      scopeTurnMessageId?: string
    }
    expect(passed.turnMessageId).toBe('original')
    expect(passed.scopeTurnMessageId).toBe('correction')
  })

  it('passes a live session loader to the orchestrator instead of a review-start snapshot', async () => {
    sessionLoadOne
      .mockResolvedValueOnce({ id: 'session-1', messages: [{ id: 'original-turn' }] })
      .mockResolvedValueOnce({ id: 'session-1', messages: [{ id: 'correction-turn' }] })
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    await runHandler?.({}, createRequest())
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })

    const passed = runReview.mock.calls[0][0] as {
      getSession: () => Promise<{ messages: Array<{ id: string }> } | undefined>
    }
    const refreshed = await passed.getSession()

    expect(refreshed?.messages[0]?.id).toBe('correction-turn')
    expect(sessionLoadOne).toHaveBeenCalledTimes(2)
    expect(sessionLoadOne).toHaveBeenNthCalledWith(1, 'project-1', 'session-1')
    expect(sessionLoadOne).toHaveBeenNthCalledWith(2, 'project-1', 'session-1')
  })

  it('dedupes concurrent reviews of the same turn (double-click / multiple stale cards)', async () => {
    runReview.mockClear()
    // Hold runReview open so both synchronous triggers overlap in flight.
    let resolveRun: (() => void) | undefined
    runReview.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRun = () => resolve()
        })
    )
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    runHandler?.({}, createRequest())
    // Same turn, still in flight → dropped with the non-retryable already-in-flight reason so the
    // auto path does NOT retry it into a duplicate review.
    const dropped = await runHandler?.({}, createRequest())
    expect(dropped).toEqual({ started: false, reason: 'already-in-flight' })

    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })
    resolveRun?.()
    await Promise.resolve()
    expect(runReview).toHaveBeenCalledTimes(1)
  })

  it('returns started:false without a review row or broadcast when the session load fails', async () => {
    // The pre-runReview session load throws (e.g. DB/FS unavailable).
    sessionLoadOne.mockRejectedValueOnce(new Error('session store unavailable'))
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, { ...createRequest(), turnMessageId: 'message-1' })

    // No fabricated error review, no broadcast — started:false with a retryable reason.
    expect(result).toEqual({ started: false, reason: 'load-failed' })
    expect(runReview).not.toHaveBeenCalled()
    expect(broadcastToRenderers).not.toHaveBeenCalled()
  })

  it('returns started:false without calling runReview when the session id is gone', async () => {
    // The direct session load succeeds but the session was deleted between card render and click. Falling
    // through to runReview would create a non-retriable error card that replaces the stale card the
    // user was re-running; instead we bail with started:false so the existing card + Re-run survive.
    sessionLoadOne.mockResolvedValueOnce(undefined)
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, createRequest())

    expect(result).toEqual({ started: false, reason: 'not-found' })
    expect(runReview).not.toHaveBeenCalled()
    expect(broadcastToRenderers).not.toHaveBeenCalled()
  })

  it('releases the in-flight lock on a not-found start so a retry after the session appears starts', async () => {
    // Models the persistence race: the first load misses the not-yet-flushed session (started:false),
    // the retry sees it. The retry starting proves the not-found bail released the dedup lock (a stuck
    // lock would drop the retry as "already in flight").
    sessionLoadOne.mockReset()
    sessionLoadOne.mockResolvedValueOnce(undefined).mockResolvedValue({ id: 'session-1' })
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)

    const first = await runHandler?.({}, createRequest())
    expect(first).toEqual({ started: false, reason: 'not-found' })
    expect(runReview).not.toHaveBeenCalled()

    const second = await runHandler?.({}, createRequest())
    expect(second).toEqual({ started: true })
    expect(runReview).toHaveBeenCalledTimes(1)
  })

  it('returns started:false when runReview fails before signalling onStarted', async () => {
    // e.g. scope resolution or the createReview insert throws before the running row is pushed.
    runReview.mockReset()
    runReview.mockRejectedValueOnce(new Error('createReview failed'))
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, createRequest())

    // A genuine pre-push failure — not a persistence race, so not auto-retried.
    expect(result).toEqual({ started: false, reason: 'run-failed' })
  })

  it('returns started:true when a review begins', async () => {
    runReview.mockClear()
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, createRequest())

    expect(result).toEqual({ started: true })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })
  })

  it('does not start a Review sidecar writer while data-root migration is pending', async () => {
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })
    beginMigration()

    const result = await handlers.get(REVIEWER_IPC.RUN)?.({}, createRequest())

    expect(result).toEqual({ started: false, reason: 'run-failed' })
    expect(runReview).not.toHaveBeenCalled()
  })

  it('refuses an auto review for a turn that already has a review (atomic idempotency)', async () => {
    // The cross-renderer TOCTOU: even if the caller's local store looked empty, main is the single
    // serialization point — a review already exists for this turn, so an auto request is a duplicate.
    getReviewsForSession.mockResolvedValue([{ turnMessageId: 'message-1' }])
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, { ...createRequest(), origin: 'auto' })

    expect(result).toEqual({ started: false, reason: 'already-reviewed' })
    expect(runReview).not.toHaveBeenCalled()
  })

  it('runs an auto review when no review exists yet for the turn', async () => {
    getReviewsForSession.mockResolvedValue([{ turnMessageId: 'a-different-turn' }])
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, { ...createRequest(), origin: 'auto' })

    expect(result).toEqual({ started: true })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })
  })

  it('fails closed when the idempotency lookup throws: no run, lock released, retryable', async () => {
    // The lookup can't confirm the turn is un-reviewed — proceeding risks a duplicate, so refuse.
    getReviewsForSession.mockRejectedValueOnce(new Error('db read failed'))
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, { ...createRequest(), origin: 'auto' })

    expect(result).toEqual({ started: false, reason: 'idempotency-check-failed' })
    expect(runReview).not.toHaveBeenCalled()

    // The lock must have been released: a follow-up auto request (lookup now recovered, no prior
    // review) is not dropped as already-in-flight — it proceeds and starts.
    const retry = await runHandler?.({}, { ...createRequest(), origin: 'auto' })
    expect(retry).toEqual({ started: true })
    await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
      timeout: COORDINATION_WINDOW_MS
    })
  })

  it('lets a manual re-run bypass idempotency even when the turn already has a review', async () => {
    // Manual stale/error Re-run must force a fresh review — it never consults the auto-idempotency check.
    getReviewsForSession.mockResolvedValue([{ turnMessageId: 'message-1' }])
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

    const runHandler = handlers.get(REVIEWER_IPC.RUN)
    const result = await runHandler?.({}, { ...createRequest(), origin: 'manual' })

    expect(result).toEqual({ started: true })
    expect(getReviewsForSession).not.toHaveBeenCalled()
    expect(runReview).toHaveBeenCalledTimes(1)
  })

  it('refuses an automatic review while a fix loop owns the session (state gate, not timing)', async () => {
    // The [Auditor] correction prompt is a normal prompt turn, so its stop looks like a user turn's: an
    // automatic review of it used to start a SECOND review of the very turn the fix loop re-reviews
    // (measured on the real machine: two concurrent reviewer sessions, 143 tool calls each, then the
    // duplicate loop's injection failed with `An ACP prompt is already running for this session` and two
    // checks were persisted as unaddressed). The gate reads the fix loop's own lifecycle state.
    let loop: { onFixLoopStart?: () => void; onFixLoopEnd?: () => void } = {}
    runReview.mockReset()
    runReview.mockImplementation(
      (opts?: {
        onStarted?: () => void
        onFixLoopStart?: () => void
        onFixLoopEnd?: () => void
      }) => {
        loop = opts ?? {}
        opts?.onStarted?.()
        return Promise.resolve(undefined)
      }
    )
    registerReviewerIpcHandlers({ acpRuntime, searchEvidence })
    const runHandler = handlers.get(REVIEWER_IPC.RUN)

    await expect(runHandler?.({}, createRequest())).resolves.toEqual({ started: true })

    // A correction is injected: the fix loop opens for (project-1, session-1).
    loop.onFixLoopStart?.()
    runReview.mockClear()

    const autoDuringLoop = runHandler?.(
      {},
      {
        sessionId: 'session-1',
        turnMessageId: 'message-2',
        projectId: 'project-1',
        mainSessionId: 'session-1',
        origin: 'auto'
      }
    )
    await expect(autoDuringLoop).resolves.toEqual({ started: false, reason: 'fix-loop-active' })
    expect(runReview).not.toHaveBeenCalled()

    // Manual stays available: the user may force a review while the loop runs.
    await expect(
      runHandler?.({}, { ...createRequest(), turnMessageId: 'message-3', origin: 'manual' })
    ).resolves.toEqual({ started: true })
    expect(runReview).toHaveBeenCalledTimes(1)

    // Loop settles → the same automatic request for the next turn starts normally.
    loop.onFixLoopEnd?.()
    runReview.mockClear()
    await expect(
      runHandler?.(
        {},
        {
          sessionId: 'session-1',
          turnMessageId: 'message-4',
          projectId: 'project-1',
          mainSessionId: 'session-1',
          origin: 'auto'
        }
      )
    ).resolves.toEqual({ started: true })
    expect(runReview).toHaveBeenCalledTimes(1)
  })

  describe('reviewer:get-for-session handler', () => {
    it('loads persisted reviews and runs them through the stale-review detector', async () => {
      const reviews = [
        { id: 'review-1', turnMessageId: 'message-1' },
        { id: 'review-2', turnMessageId: 'message-1' }
      ]
      const flagged = [
        { ...reviews[0], stale: false },
        { ...reviews[1], stale: true }
      ]
      getReviewsForSession.mockResolvedValue(reviews)
      // The default sessionLoadAll mock returns [{ id: 'session-1' }], which matches the request.
      flagStaleReviews.mockResolvedValue(flagged as never)
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      const getHandler = handlers.get(REVIEWER_IPC.GET_FOR_SESSION)
      expect(getHandler).toBeDefined()

      const result = await getHandler?.(
        {},
        {
          projectId: 'project-1',
          appSessionId: 'session-1'
        }
      )

      expect(getReviewsForSession).toHaveBeenCalledWith('project-1', 'session-1')
      expect(flagStaleReviews).toHaveBeenCalledWith(
        reviews,
        expect.objectContaining({ id: 'session-1' }),
        DATA_ROOT,
        expect.any(Function),
        // The load path also hands the flag pass a collector for how many recompositions it needed.
        expect.objectContaining({ scopeComputations: expect.any(Number) }),
        // ... and the owner's across-calls scope cache, so panel refreshes reuse a recomposition.
        expect.objectContaining({ get: expect.any(Function), set: expect.any(Function) })
      )
      expect(result).toEqual(flagged)
    })

    it('returns unflagged reviews when the session is not in the loaded list', async () => {
      const reviews = [{ id: 'review-1', turnMessageId: 'message-1' }]
      getReviewsForSession.mockResolvedValue(reviews)
      // sessionLoadAll returns [{ id: 'session-1' }] by default; look up a different session id.
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      const getHandler = handlers.get(REVIEWER_IPC.GET_FOR_SESSION)
      sessionLoadOne.mockResolvedValueOnce(undefined)
      const result = await getHandler?.(
        {},
        {
          projectId: 'project-1',
          appSessionId: 'missing-session'
        }
      )

      expect(sessionLoadOne).toHaveBeenCalledWith('project-1', 'missing-session')
      // flagStaleReviews is fail-open: a missing session means staleness was not computed, so the
      // reviews pass through without modification.
      expect(flagStaleReviews).toHaveBeenCalledWith(
        reviews,
        undefined,
        DATA_ROOT,
        expect.any(Function),
        expect.objectContaining({ scopeComputations: expect.any(Number) }),
        expect.objectContaining({ get: expect.any(Function), set: expect.any(Function) })
      )
      expect(result).toBe(reviews)
    })

    it('returns reviews unflagged when the session load throws', async () => {
      const reviews = [{ id: 'review-1', turnMessageId: 'message-1' }]
      getReviewsForSession.mockResolvedValue(reviews)
      sessionLoadOne.mockRejectedValueOnce(new Error('session store unavailable'))
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      const getHandler = handlers.get(REVIEWER_IPC.GET_FOR_SESSION)
      const result = await getHandler?.(
        {},
        {
          projectId: 'project-1',
          appSessionId: 'session-1'
        }
      )

      expect(result).toBe(reviews)
      // Fail-open: a load failure must not hide stale findings by leaving the detector un-runnable.
      expect(flagStaleReviews).not.toHaveBeenCalled()
    })

    // The channel log only says the call was slow. These two pin that a slow one names its own
    // breakdown, and that a normal one stays quiet (a log line per panel open would be noise).
    it('names its own segments when the load is slow', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-10-19T00:00:00.000Z'))
        getReviewsForSession.mockImplementation(async () => {
          vi.setSystemTime(new Date('2026-10-19T00:00:00.100Z'))
          return []
        })
        sessionLoadOne.mockImplementationOnce(async () => {
          vi.setSystemTime(new Date('2026-10-19T00:00:00.150Z'))
          return { id: 'session-1' }
        })
        flagStaleReviews.mockImplementationOnce(async (reviews: unknown) => {
          vi.setSystemTime(new Date('2026-10-19T00:00:00.350Z'))
          return reviews
        })
        registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

        loggerWarnings.length = 0
        await handlers.get(REVIEWER_IPC.GET_FOR_SESSION)?.(
          {},
          { projectId: 'project-1', appSessionId: 'session-1' }
        )

        expect(loggerWarnings).toHaveLength(1)
        const [entry] = loggerWarnings
        expect(entry.message).toBe('review load segments')
        expect(entry.payload).toMatchObject({
          projectId: 'project-1',
          appSessionId: 'session-1',
          reviews: 0,
          reviewsQueryMs: 100,
          sessionLoadMs: 50,
          flagMs: 200,
          totalMs: 350
        })
        // The CPU reading rides on the same line. Its value is whatever the machine did, so only the key set
        // and the vocabulary are pinned here — the two verdicts themselves are pinned in
        // session-persistence/coordinator.test.ts.
        expect(Object.keys(entry.payload)).toEqual(
          expect.arrayContaining(['cpuMs', 'cpuShare', 'attribution'])
        )
        expect(['cpu-bound-in-process', 'no-cpu-in-process', 'inconclusive']).toContain(
          entry.payload.attribution
        )
      } finally {
        vi.useRealTimers()
      }
    })

    it('stays quiet when the load is fast', async () => {
      // Frozen Date, for the same reason the slow leg above fakes it: the claim is "under the threshold
      // reports nothing", and reading that off the real clock turns it into a claim about this runner's
      // load instead of about the predicate.
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-10-19T00:00:01.000Z'))
        getReviewsForSession.mockResolvedValue([{ id: 'review-1', turnMessageId: 'message-1' }])
        registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

        loggerWarnings.length = 0
        await handlers.get(REVIEWER_IPC.GET_FOR_SESSION)?.(
          {},
          { projectId: 'project-1', appSessionId: 'session-1' }
        )

        expect(loggerWarnings.filter((w) => w.message === 'review load segments')).toEqual([])
      } finally {
        vi.useRealTimers()
      }
    })

    it('logs the segments (with sessionUnavailable) when the session cannot be read', async () => {
      getReviewsForSession.mockResolvedValue([{ id: 'review-1', turnMessageId: 'message-1' }])
      sessionLoadOne.mockRejectedValueOnce(new Error('session store unavailable'))
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      loggerWarnings.length = 0
      await handlers.get(REVIEWER_IPC.GET_FOR_SESSION)?.(
        {},
        { projectId: 'project-1', appSessionId: 'session-1' }
      )

      const [entry] = loggerWarnings.filter((w) => w.message === 'review load segments')
      expect(entry?.payload).toMatchObject({
        projectId: 'project-1',
        appSessionId: 'session-1',
        reviews: 1,
        sessionUnavailable: true,
        flagMs: 0
      })
      // The failure branch carries the same three fields: a line that exists to explain a failure must not be
      // the one place where "was the process running" is missing.
      expect(Object.keys(entry?.payload ?? {})).toEqual(
        expect.arrayContaining(['cpuMs', 'cpuShare', 'attribution'])
      )
    })
    // Both branches of that line are separate call sites, and the split has to be proven per site: deleting
    // the spread from one leaves the other green. The window is written on the loop's own clock (what the
    // stall watchdog records) and covers the whole measurement, so the line has to account for all of it as
    // held time and none of it as this handler's own work.
    it('says how much of each branch the loop was held for', async () => {
      const heldStart = performance.now() - 5_000
      sharedLoopHeldWindows.record(heldStart, heldStart + 65_000)
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-10-19T00:00:00.000Z'))
        getReviewsForSession
          .mockImplementationOnce(async () => {
            vi.setSystemTime(new Date('2026-10-19T00:00:00.300Z'))
            return []
          })
          .mockImplementationOnce(async () => {
            vi.setSystemTime(new Date('2026-10-19T00:00:00.600Z'))
            return []
          })
        registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

        loggerWarnings.length = 0
        await handlers.get(REVIEWER_IPC.GET_FOR_SESSION)?.(
          {},
          { projectId: 'project-1', appSessionId: 'session-1' }
        )
        // The same line on the branch where the session cannot be read: that branch exists to explain a
        // failure, so it must not be the one place where the held split is missing.
        sessionLoadOne.mockRejectedValueOnce(new Error('session store unavailable'))
        await handlers.get(REVIEWER_IPC.GET_FOR_SESSION)?.(
          {},
          { projectId: 'project-1', appSessionId: 'session-1' }
        )

        const segments = loggerWarnings.filter((w) => w.message === 'review load segments')
        expect(segments).toHaveLength(2)
        const [normal, unavailable] = segments
        expect(normal.payload).toMatchObject({ totalMs: 300, heldMs: 300, ownMs: 0 })
        expect(unavailable.payload).toMatchObject({
          sessionUnavailable: true,
          heldMs: 300,
          ownMs: 0
        })
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('reviewer:abort-fix-loop handler', () => {
    it('is registered and a no-op (with a warn log) when no fix loop is active for the session', () => {
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      const abortHandler = handlers.get(REVIEWER_IPC.ABORT_FIX_LOOP)
      expect(abortHandler).toBeDefined()

      // No throw + no return value — the renderer awaits only to confirm Electron processed it.
      expect(
        abortHandler?.({}, { projectId: 'project-1', appSessionId: 'session-without-loop' })
      ).toBeUndefined()
    })

    it('aborts the active fix loop controller when one is registered by the orchestrator', async () => {
      // Capture the runReview options so we can drive the orchestrator callbacks ourselves.
      let captured: {
        onStarted?: () => void
        onFixLoopStart?: () => void
        onFixLoopEnd?: () => void
        fixLoopAbortSignal?: AbortSignal
      } = {}
      runReview.mockReset()
      runReview.mockImplementation((opts?: typeof captured) => {
        captured = opts ?? {}
        opts?.onStarted?.()
        return Promise.resolve(undefined)
      })

      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      // Trigger a review so the orchestrator options are captured.
      const runHandler = handlers.get(REVIEWER_IPC.RUN)
      const promise = runHandler?.({}, createRequest())
      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
        timeout: COORDINATION_WINDOW_MS
      })

      // The orchestrator would call onFixLoopStart when the loop actually starts; we simulate it.
      captured.onFixLoopStart?.()
      expect(captured.fixLoopAbortSignal).toBeDefined()
      // The signal is the one the IPC layer handed to runReview — the handler's abort call must
      // reach it through fixLoopAbortControllers look-up keyed by effectiveMainSessionId.
      const abortEvent = vi.fn()
      captured.fixLoopAbortSignal?.addEventListener('abort', abortEvent)

      const abortHandler = handlers.get(REVIEWER_IPC.ABORT_FIX_LOOP)
      const abortRequest = { projectId: 'project-1', appSessionId: 'session-1' }
      expect(abortHandler?.({}, abortRequest)).toBeUndefined()
      expect(abortEvent).toHaveBeenCalledTimes(1)

      // The fix-loop-end callback deregisters the controller so a second abort is a no-op
      // (matches the warn-log path above).
      captured.onFixLoopEnd?.()
      const second = abortHandler?.({}, abortRequest)
      expect(abortEvent).toHaveBeenCalledTimes(1)
      expect(second).toBeUndefined()

      // Settle the original review promise so the mock's pending state is released.
      await expect(promise).resolves.toEqual({ started: true })
    })
  })

  describe('orchestrator callback wiring', () => {
    type OrchestratorCallbacks = {
      onStarted?: () => void
      onReviewUpdate?: (review: unknown) => void
      onCorrectionPrompt?: () => void
      onCorrectionFailed?: () => void
      onFixLoopStart?: () => void
      onFixLoopEnd?: () => void
    }

    const captureCallbacks = (): { captured: OrchestratorCallbacks; promise: Promise<unknown> } => {
      const captured: OrchestratorCallbacks = {}
      runReview.mockReset()
      runReview.mockImplementation((opts?: OrchestratorCallbacks) => {
        Object.assign(captured, opts)
        opts?.onStarted?.()
        return Promise.resolve(undefined)
      })
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })
      const runHandler = handlers.get(REVIEWER_IPC.RUN)
      // Fire-and-forget the triggerReview call so vi.waitFor can flush the microtask queue. The
      // synchronous call path resolves either with started:true (no in-flight lock) or one of the
      // started:false reasons; we cast the handler's `unknown` return into a typed Promise so the
      // test sites can await it cleanly.
      const promise = runHandler?.({}, createRequest()) as unknown as Promise<unknown>
      return { captured, promise }
    }

    it('broadcasts REVIEWER_IPC.UPDATED when the orchestrator reports a review update', async () => {
      const { captured, promise } = captureCallbacks()

      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
        timeout: COORDINATION_WINDOW_MS
      })

      const review = { id: 'review-1', turnMessageId: 'message-1' }
      captured.onReviewUpdate?.(review)

      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.UPDATED, { review })
      await expect(promise).resolves.toEqual({ started: true })
    })

    it('broadcasts SUPPRESS_NEXT_AUTO_REVIEW for the main session when the correction prompt fires', async () => {
      const { captured, promise } = captureCallbacks()

      // The orchestrator only carries mainSessionId when the renderer supplied one; this is the
      // real path used by the auto-review follow-up after a flagged review.
      const runHandler = handlers.get(REVIEWER_IPC.RUN)
      const second = runHandler?.(
        {},
        {
          sessionId: 'reviewer-session-1',
          turnMessageId: 'message-1',
          projectId: 'project-1',
          mainSessionId: 'main-session-1'
        }
      )
      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(2), {
        timeout: COORDINATION_WINDOW_MS
      })

      // The second invocation's callbacks are the ones the triggerReview returned; invoke them.
      // (triggerReview is fire-and-forget; we read off the most recent runReview call's options.)
      const latest = runReview.mock.calls[1]?.[0] as OrchestratorCallbacks
      latest.onCorrectionPrompt?.()

      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.SUPPRESS_NEXT_AUTO_REVIEW, {
        projectId: 'project-1',
        appSessionId: 'main-session-1',
        clear: false
      })
      expect(captured.onCorrectionPrompt).toBeDefined() // run-1 captured too, but unused here
      await expect(second).resolves.toEqual({ started: true })
      await expect(promise).resolves.toEqual({ started: true })
    })

    it('clears the auto-review suppression (clear:true) when the correction turn fails to send', async () => {
      const { promise } = captureCallbacks()

      const runHandler = handlers.get(REVIEWER_IPC.RUN)
      await runHandler?.(
        {},
        {
          sessionId: 'reviewer-session-1',
          turnMessageId: 'message-1',
          projectId: 'project-1',
          mainSessionId: 'main-session-1'
        }
      )
      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(2), {
        timeout: COORDINATION_WINDOW_MS
      })

      const latest = runReview.mock.calls[1]?.[0] as OrchestratorCallbacks
      latest.onCorrectionFailed?.()

      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.SUPPRESS_NEXT_AUTO_REVIEW, {
        projectId: 'project-1',
        appSessionId: 'main-session-1',
        clear: true
      })
      await expect(promise).resolves.toEqual({ started: true })
    })

    it('falls back to the reviewer sessionId for fix-loop broadcasts when no mainSessionId is provided', async () => {
      // Triggers line 225: `const effectiveMainSessionId = mainSessionId ?? sessionId`. No mainSessionId
      // means the fix-loop start/end broadcasts (and the abort lookup) must use sessionId directly.
      const { captured, promise } = captureCallbacks()

      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
        timeout: COORDINATION_WINDOW_MS
      })

      captured.onFixLoopStart?.()
      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.FIX_LOOP_START, {
        projectId: 'project-1',
        appSessionId: 'session-1'
      })

      captured.onFixLoopEnd?.()
      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.FIX_LOOP_END, {
        projectId: 'project-1',
        appSessionId: 'session-1'
      })

      await expect(promise).resolves.toEqual({ started: true })
    })

    it('broadcasts FIX_LOOP_START/END keyed by mainSessionId when one is supplied', async () => {
      // Same as above but with mainSessionId, confirming the wiring picks the supplied value over the
      // reviewer sessionId when deciding where the renderer should lock the composer send button.
      const { promise } = captureCallbacks()
      const runHandler = handlers.get(REVIEWER_IPC.RUN)
      await runHandler?.(
        {},
        {
          sessionId: 'reviewer-session-1',
          turnMessageId: 'message-1',
          projectId: 'project-1',
          mainSessionId: 'main-session-9'
        }
      )
      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(2), {
        timeout: COORDINATION_WINDOW_MS
      })

      const latest = runReview.mock.calls[1]?.[0] as OrchestratorCallbacks
      latest.onFixLoopStart?.()
      latest.onFixLoopEnd?.()

      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.FIX_LOOP_START, {
        projectId: 'project-1',
        appSessionId: 'main-session-9'
      })
      expect(broadcastToRenderers).toHaveBeenCalledWith(REVIEWER_IPC.FIX_LOOP_END, {
        projectId: 'project-1',
        appSessionId: 'main-session-9'
      })
      await expect(promise).resolves.toEqual({ started: true })
    })

    it('skips correction broadcasts when no mainSessionId is supplied', () => {
      // The IPC layer only suppresses the next auto-review for the MAIN session; a reviewer that
      // was spawned without a mainSessionId (e.g. an ad-hoc CLI) has no parent to suppress for.
      const { captured } = captureCallbacks()

      // captureCallbacks already kicked off a run; wait a microtask for runReview to be invoked.
      // (vi.advanceTimersByTime is not used here — we wait the actual microtask flush.)
      return Promise.resolve().then(() => {
        captured.onCorrectionPrompt?.()
        captured.onCorrectionFailed?.()

        const suppressCalls = broadcastToRenderers.mock.calls.filter(
          ([channel]) => channel === REVIEWER_IPC.SUPPRESS_NEXT_AUTO_REVIEW
        )
        expect(suppressCalls).toEqual([])
      })
    })
  })

  describe('triggerReview session loading', () => {
    it('falls back to loadAll when the request omits projectId', async () => {
      // Lines 174-176: no projectId means the per-project loadSession path is unavailable, so the
      // loader scans every session file. Make sure that branch is exercised and the right loader wins.
      const loadAllSpy = vi.fn().mockResolvedValue({ sessions: [{ id: 'session-1' }] })
      sessionLoadAll.mockImplementation(loadAllSpy)
      sessionLoadOne.mockClear()

      runReview.mockClear()
      registerReviewerIpcHandlers({ acpRuntime, searchEvidence })

      const runHandler = handlers.get(REVIEWER_IPC.RUN)
      const result = await runHandler?.({}, { sessionId: 'session-1', turnMessageId: 'message-1' })

      expect(result).toEqual({ started: true })
      // No projectId → the per-project loadSession path must NOT be called.
      expect(sessionLoadOne).not.toHaveBeenCalled()
      expect(loadAllSpy).toHaveBeenCalled()
      await vi.waitFor(() => expect(runReview).toHaveBeenCalledTimes(1), {
        timeout: COORDINATION_WINDOW_MS
      })
    })
  })
})
