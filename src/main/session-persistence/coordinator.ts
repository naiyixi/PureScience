import { createHash, randomUUID } from 'node:crypto'

import { resolveActiveConversationMessages } from '../../shared/conversation-graph'
import type { ProjectFilesChangedEvent } from '../../shared/project-files'
import type { ProjectFileSource } from '../../shared/project-files'
import type { ArtifactVersionFile } from '../../shared/artifact-provenance'
import type {
  LoadAllSessionsResult,
  PersistedArtifact,
  PersistedChatMessage,
  PersistedChatSession,
  PersistedSessionStatus,
  SaveSessionOptions,
  SaveSessionManifestRequest,
  UpdateSessionArchiveRequest,
  SessionRuntimeContext,
  SessionRuntimeContextPatch,
  SessionLoadFailure,
  SessionLoadWarning,
  LoadAllSessionsOptions
} from '../../shared/session-persistence'
import type { ManagedFileSoftDeleteToken } from '../project-files/repository'
import type { SessionFileSyncOutcome } from '../project-files/mutation-projection'
import type { SessionCatalogResult } from '../../shared/session-catalog-summary'
import type {
  ProjectSessionDeletionState,
  RuntimeContextIndexLookup,
  SaveAuthorityLookup,
  SessionWritePhases
} from './repository'
import {
  materializeSessionConversationGraph,
  sanitizeSessionRuntimeContext
} from '../../shared/session-persistence'
import {
  FinalizedArtifactBindingConflictError,
  type SessionDeletionReceipt
} from '../artifacts/provenance-message-snapshot'
import type { ArtifactProjectReconciliationSnapshot } from '../artifacts/provenance-repository'
import { cpuAttributionFields, type CpuUsageSample } from '../diagnostics/cpu-attribution'
import { publishSessionSaved } from './save-signal'
import { inFlightFsOperationCount } from '../diagnostics/fs-queue-probe'
import { heldSplitFields } from '../diagnostics/loop-held-windows'
import { hostLoadFields } from '../diagnostics/host-load'
import { createLogger, diagnosticErrorFields, type Logger } from '../logger'

// `sessions:save-session` is the most frequent slow handler in nine days of real-machine logs (4,282 calls,
// p95 939 ms, max 50.0 s) and the router's line for it names the channel but not the phase — so the tail
// reports its own split and the difference can be attributed without a profiler. The threshold sits above
// the router's (50 ms) on purpose: the whole population already gets one line per slow call, and a second
// line for the median would just be noise.
//
// The first hypothesis — a 100 ms median beside a 50 s maximum must be queueing — is REFUTED by the phase
// split itself: across 159 slow saves on a real machine (2026-10-17, packaged build, current + previous
// log) `queuedMs` had p90 = 50 ms and only three samples above 500 ms, while `authorityMs` (39.9 s),
// `writeMs` (44.6 s) and `aftermathMs` (37.0 s) shared the 142.7 s total. So the cost is the work itself,
// not the wait, and the next optimization must target the read, the whole-file write, or the tail — not
// the queue. The tail is split further below for that reason.
const SLOW_SESSION_SAVE_THRESHOLD_MS = 200
// Same rule for the read through this queue: the IPC channel already reports every call over 50 ms, so the
// phase split only speaks for the tail (200 ms), where "waiting" and "parsing the durable JSON" are still
// distinguishable. A second line at the median would be noise.
const SLOW_SESSION_RUNTIME_READ_THRESHOLD_MS = 200
// The queue is strictly serial, so a session-scoped side effect that runs for seconds blocks every save and
// every read queued behind it. Until now those side effects were enqueued under
// `save-session-specialist-binding` — a label no binding save ever produced (that path goes through
// `save-session`), while it covered Upload finalization, artifact writes and review persistence alike. Nine
// days of real logs therefore read "specialist binding held the queue for 17,212 ms" with no way to tell
// whether any binding save had happened at all, and each investigation began by distrusting the wrong
// operation. Two changes fix that: the label now comes from the caller (`SessionMutationLabel`), and a
// mutation that holds the queue past this threshold says so in its own line instead of only appearing inside
// somebody else's `queueBlockers`. Threshold above the save's (200 ms) because these are rarer and each one
// is a queue-wide stall by construction.
const SLOW_SESSION_MUTATION_THRESHOLD_MS = 1_000
// What an unlabeled call is reported as. Named for what it is, so a caller that forgets to pass a label
// cannot be misread as a specific operation.
const DEFAULT_SESSION_MUTATION_LABEL = 'session-mutation'
import { repairHistoricalArtifactAliases } from './artifact-alias-repair'
import { startDiagnosticOperation, type DiagnosticOperation } from '../diagnostics/operation'
import {
  OrphanLegacyUploadAuthorityMissingError,
  UnsafeLegacyUploadResidualError
} from '../uploads/repository'
import { delegationRegistry } from '../connectors/delegation-registry'

type ProjectSessionDeletionResult =
  { status: 'completed' } | { status: 'orphan-retained'; reason: 'missing-upload-authority' }

type SessionMetadata = Readonly<Pick<PersistedChatSession, 'id' | 'projectId' | 'title'>>

type SessionMetadataSnapshot = Readonly<{
  sessions: readonly SessionMetadata[]
  isComplete: boolean
}>

type SessionMutationRepository = {
  loadAllWithDiagnostics(options?: { mode?: 'repair' | 'read-only' }): Promise<{
    result: LoadAllSessionsResult
    isComplete: boolean
    warnings?: SessionLoadWarning[]
    failure?: SessionLoadFailure
  }>
  loadCatalogWithDiagnostics(): Promise<{
    result: SessionCatalogResult
    isComplete: boolean
    warnings: SessionLoadWarning[]
    index: { hits: number; parsedDocuments: number }
  }>
  loadProjectWithDiagnostics(projectId: string): Promise<{
    sessions: PersistedChatSession[]
    isComplete: boolean
  }>
  loadCommittedProjectWithDiagnostics(projectId: string): Promise<{
    sessions: PersistedChatSession[]
    isComplete: boolean
  }>
  loadSessionWithDiagnostics(
    projectId: string,
    sessionId: string
  ): Promise<
    | { status: 'found'; session: PersistedChatSession }
    | { status: 'missing' }
    | { status: 'unreadable' }
  >
  // The narrow read a whole-Session save needs: the main-owned fields only, answered from the list-tier
  // index when it can prove it describes the file on disk and from the document otherwise. `missing` and
  // `unreadable` keep the same meaning they have on the document read.
  loadSaveAuthority(projectId: string, sessionId: string): Promise<SaveAuthorityLookup>
  saveSession(
    session: PersistedChatSession,
    onWritePhases?: (phases: SessionWritePhases) => void
  ): Promise<void>
  // Answers "does this Session carry a Plan?" from the validated list-tier projection; `unavailable`
  // means the caller must read the document (absent or stale summary, or a context the sanitizer
  // rejects). Reads stay in this queue — only where the answer comes from changes.
  loadRuntimeContextFromSummary(
    projectId: string,
    sessionId: string
  ): Promise<RuntimeContextIndexLookup>
  saveCommittedProjectSession(session: PersistedChatSession): Promise<void>
  deleteSession(projectId: string, sessionId: string): Promise<void>
  deleteProjectSessions(projectId: string): Promise<void>
  getProjectSessionDeletionState(projectId: string): Promise<ProjectSessionDeletionState>
  markCommittedProjectSessionsPrepared(projectId: string): Promise<void>
  completeProjectSessionDeletion(projectId: string): Promise<void>
  listLegacyProjectSessionTombstones(): Promise<string[]>
  saveManifest(request: SaveSessionManifestRequest): Promise<void>
}

type SessionFileIndex = {
  syncSession(
    session: PersistedChatSession,
    options?: {
      force?: boolean
      onOutcome?: (outcome: SessionFileSyncOutcome) => void
    }
  ): Promise<ProjectFileSource[]>
  softDeleteSession(projectId: string, sessionId: string): Promise<ManagedFileSoftDeleteToken>
  restoreSession(
    projectId: string,
    sessionId: string,
    token: ManagedFileSoftDeleteToken
  ): Promise<void>
  softDeleteProject(projectId: string): Promise<ManagedFileSoftDeleteToken>
  reconcileActiveSessions(sessions: PersistedChatSession[]): Promise<void>
  markReconciliationIncomplete(): void
}

type SessionProvenancePersistence = {
  validateFinalizedMessageBindings(session: PersistedChatSession): Promise<void>
  captureFinalizedMessages(session: PersistedChatSession): Promise<void>
  reconcileSessionDeletions(activeSessions: PersistedChatSession[]): Promise<void>
  prepareSessionDeletion(session: PersistedChatSession): Promise<SessionDeletionReceipt>
  completeSessionDeletion(receipt: SessionDeletionReceipt): Promise<void>
  abortSessionDeletion(receipt: SessionDeletionReceipt): Promise<void>
}

type SessionPermissionGrantReconciliation = {
  reconcileSessions(
    sessions: ReadonlyArray<{ projectId: string; sessionId: string }>
  ): Promise<void>
}

type SessionUploadPersistence = {
  upgradeLegacySessionUploads(
    session: PersistedChatSession,
    options?: { mode?: 'reconcile' | 'live-save' | 'orphan-recovery' | 'terminal-delete' }
  ): Promise<PersistedChatSession>
}

type RecoveredMessageArtifacts = { messageId: string; artifacts: ArtifactVersionFile[] }

type ArtifactStorageReconciler = {
  prepareProjectReconciliation(projectId: string): Promise<ArtifactProjectReconciliationSnapshot>
  reconcileSession(
    projectId: string,
    sessionId: string,
    durableSession: PersistedChatSession,
    options?: {
      removeOrphanStaging?: boolean
      markUnpublishedRuns?: boolean
      projectReconciliation?: ArtifactProjectReconciliationSnapshot
    }
  ): Promise<
    | {
        recoveredMessageArtifacts: RecoveredMessageArtifacts[]
        // Versions named `unpublished` during this pass: a run that closed without ever writing its
        // publication intent. Optional because a reconciler that predates the field reports none.
        unpublishedVersionIds?: string[]
        // Why candidate runs were left alone, by named reason. Reported so a refusal can be read instead
        // of being indistinguishable from "nothing to do".
        finalizationSkipCounts?: Record<string, number>
      }
    | undefined
  >
}

type SessionDeletionHandlers = {
  commit(sessionIds: string[]): Promise<void>
  reconcile(existingSessionIds: string[], archivedSessionIds: string[]): Promise<void>
}

const ARCHIVE_BLOCKING_SESSION_STATUSES = new Set<PersistedSessionStatus>([
  'running',
  'waiting-permission',
  'waiting-plan-approval'
])

const assertArchiveExpectedAt = (value: number | null, target: 'Project' | 'Session'): void => {
  if (value !== null && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new Error(`${target} archive state is invalid.`)
  }
}

const isSessionArchiveBlocked = (session: PersistedChatSession): boolean =>
  ARCHIVE_BLOCKING_SESSION_STATUSES.has(session.status)

type PatchSessionRuntimeContextCommand = Readonly<{
  projectId: string
  sessionId: string
  expectedRevision: number
  patch: SessionRuntimeContextPatch
  sessionStatus?: PersistedSessionStatus
  beforePersist?: () => void
}>

type AppendUserMessageToInteractionCommand = Readonly<{
  projectId: string
  sessionId: string
  interactionId: string
  content: string
  beforePersist?: () => void
}>

class SessionRuntimeContextRevisionConflictError extends Error {
  readonly code = 'revision-conflict' as const

  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number
  ) {
    super(
      `Session runtime context revision conflict: expected ${expectedRevision}, actual ${actualRevision}.`
    )
    this.name = 'SessionRuntimeContextRevisionConflictError'
  }
}

// A Session whose durable JSON does not exist yet has no runtime context to read. That is an ordinary
// state — a window asks for a Session's Plan projection as soon as it opens — so callers that only need
// a display answer must be able to tell this apart from an unreadable JSON, which is a real condition.
// The name stays `Error` on purpose: the rejected-IPC diagnostic vocabulary maps error names to
// categories, and renaming this would silently move these lines from `error` to `object`.
class SessionRuntimeContextMissingError extends Error {
  readonly code = 'session-missing' as const

  constructor(readonly operation: 'read' | 'patch') {
    super(`Cannot ${operation} runtime context for a missing Session.`)
  }
}

const emptySessionRuntimeContext = (): SessionRuntimeContext => ({ version: 1, revision: 0 })

const cloneRuntimeContext = (context: SessionRuntimeContext): SessionRuntimeContext =>
  structuredClone(context)

const hasLegacySessionUpload = (session: PersistedChatSession): boolean =>
  [...session.messages, ...(session.conversationGraph?.messages ?? [])].some((message) =>
    message.uploads?.some((upload) => !upload.versionId)
  )

const toPersistedArtifact = (artifact: ArtifactVersionFile): PersistedArtifact => ({
  id: artifact.id,
  artifactId: artifact.artifactId,
  versionId: artifact.versionId,
  versionNumber: artifact.versionNumber,
  kind: 'managed-file',
  path: artifact.path,
  fileUrl: artifact.fileUrl,
  name: artifact.name,
  mimeType: artifact.mimeType,
  size: artifact.size,
  mtimeMs: artifact.mtimeMs,
  sha256: artifact.checksum
})

const persistedArtifactsEqual = (left: PersistedArtifact, right: PersistedArtifact): boolean =>
  Object.entries(right).every(([field, value]) => left[field as keyof PersistedArtifact] === value)

const appendUnique = (existing: string[] | undefined, incoming: readonly string[]): string[] => {
  const result = [...(existing ?? [])]
  const seen = new Set(result)
  for (const value of incoming) {
    if (seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

const rebaseSafeSessionFields = (
  authoritative: PersistedChatSession,
  submitted: PersistedChatSession,
  fields: NonNullable<SaveSessionOptions['conflictRebaseFields']>
): PersistedChatSession => {
  const rebased = { ...authoritative }
  for (const field of fields) {
    switch (field) {
      case 'title':
        rebased.title = submitted.title
        break
      case 'permissionProfile':
        rebased.permissionProfile = submitted.permissionProfile
        break
      case 'autoReviewEnabled':
        rebased.autoReviewEnabled = submitted.autoReviewEnabled
        break
      case 'delegationEnabled':
        rebased.delegationEnabled = submitted.delegationEnabled !== false
        delegationRegistry.setEnabled(authoritative.id, submitted.delegationEnabled !== false)
        break
      case 'enabledComputeHosts':
        rebased.enabledComputeHosts = submitted.enabledComputeHosts
          ? [...submitted.enabledComputeHosts]
          : undefined
        break
      case 'pinned':
        rebased.pinned = submitted.pinned
        break
      case 'specialistId':
        rebased.specialistId = submitted.specialistId
        break
    }
  }
  rebased.updatedAt = Math.max(authoritative.updatedAt, submitted.updatedAt) + 1
  return rebased
}

const sessionBindingTopologyHash = (session: PersistedChatSession): string => {
  const graph = session.conversationGraph
  const topology = graph
    ? {
        rootFrameId: graph.rootFrameId,
        branches: graph.branches.map(({ id, agentFrameId, headMessageId }) => ({
          id,
          agentFrameId,
          headMessageId
        })),
        messages: graph.messages.map(({ id, agentFrameId, parentMessageId }) => ({
          id,
          agentFrameId,
          parentMessageId
        }))
      }
    : null
  return createHash('sha256').update(JSON.stringify(topology)).digest('hex')
}

type FinalizedArtifactBindingValidation =
  | { status: 'valid' }
  | { status: 'unavailable' }
  | { status: 'conflict'; error: FinalizedArtifactBindingConflictError }

const validateFinalizedArtifactBindings = async (
  provenance: SessionProvenancePersistence | undefined,
  session: PersistedChatSession,
  log: Logger
): Promise<FinalizedArtifactBindingValidation> => {
  if (!provenance) return { status: 'valid' }

  try {
    await provenance.validateFinalizedMessageBindings(session)
    return { status: 'valid' }
  } catch (error) {
    if (error instanceof FinalizedArtifactBindingConflictError) {
      return { status: 'conflict', error }
    }
    // Provenance is derived from authoritative Session JSON. A transient lookup failure must not
    // regress the JSON-first durability guarantee; capture/indexing keep their post-save retry path.
    emitRecoverableDiagnostic(log, 'pre-save provenance validation unavailable', {
      operation: 'session-save',
      phase: 'validate-provenance',
      outcome: 'degraded',
      ...diagnosticErrorFields(error)
    })
    return { status: 'unavailable' }
  }
}

const emitRecoverableDiagnostic = (
  log: Logger,
  message: string,
  fields: Record<string, string | number | boolean | null | undefined>
): void => {
  try {
    log.warn(message, fields)
  } catch {
    // Diagnostics must never change Session durability or recovery behavior.
  }
}

// Reattach native Versions through the Session authority, preserving graph-only inactive Branches.
const attachRecoveredMessageArtifacts = (
  session: PersistedChatSession,
  recoveries: RecoveredMessageArtifacts[]
): PersistedChatSession => {
  if (recoveries.length === 0) return session

  const materialized = materializeSessionConversationGraph(session)
  const messageIds = new Set([
    ...materialized.messages.map((message) => message.id),
    ...(materialized.conversationGraph?.messages.map((message) => message.id) ?? [])
  ])
  const recoveredByMessage = new Map<string, Map<string, PersistedArtifact>>()
  for (const recovery of recoveries) {
    if (!messageIds.has(recovery.messageId)) continue
    const artifacts = recoveredByMessage.get(recovery.messageId) ?? new Map()
    for (const artifact of recovery.artifacts) {
      artifacts.set(artifact.id, toPersistedArtifact(artifact))
    }
    if (artifacts.size > 0) recoveredByMessage.set(recovery.messageId, artifacts)
  }
  if (recoveredByMessage.size === 0) return session

  const nextArtifacts = [...(materialized.artifacts ?? [])]
  const artifactIndexes = new Map(nextArtifacts.map((artifact, index) => [artifact.id, index]))
  let artifactsChanged = false
  for (const artifacts of recoveredByMessage.values()) {
    for (const artifact of artifacts.values()) {
      const index = artifactIndexes.get(artifact.id)
      if (index === undefined) {
        artifactIndexes.set(artifact.id, nextArtifacts.length)
        nextArtifacts.push(artifact)
        artifactsChanged = true
      } else if (!persistedArtifactsEqual(nextArtifacts[index], artifact)) {
        nextArtifacts[index] = artifact
        artifactsChanged = true
      }
    }
  }

  const now = Date.now()
  let flatMessagesChanged = false
  const messages = materialized.messages.map((message) => {
    const artifacts = recoveredByMessage.get(message.id)
    if (!artifacts) return message
    const artifactIds = appendUnique(message.artifactIds, [...artifacts.keys()])
    if (artifactIds.length === (message.artifactIds?.length ?? 0)) return message
    flatMessagesChanged = true
    return { ...message, artifactIds, updatedAt: now }
  })
  let graphMessagesChanged = false
  const conversationGraph = materialized.conversationGraph
    ? {
        ...materialized.conversationGraph,
        messages: materialized.conversationGraph.messages.map((message) => {
          const artifacts = recoveredByMessage.get(message.id)
          if (!artifacts) return message
          const artifactIds = appendUnique(message.artifactIds, [...artifacts.keys()])
          if (artifactIds.length === (message.artifactIds?.length ?? 0)) return message
          graphMessagesChanged = true
          return { ...message, artifactIds, updatedAt: now }
        })
      }
    : undefined

  if (!artifactsChanged && !flatMessagesChanged && !graphMessagesChanged) return session
  return {
    ...materialized,
    artifacts: nextArtifacts,
    messages,
    conversationGraph,
    filesRevision: (materialized.filesRevision ?? 0) + 1,
    updatedAt: now
  }
}

// Serializes authoritative session JSON and derived file-index mutations through one queue. This is
// the consistency boundary that prevents a late save from racing or reviving a durable deletion.
// The full load is expensive: on a real data root it moves ~55 MB and takes ~1.4 s, and the task API asks
// for it on every request. Callers that tolerate a catalog up to this old may opt in and be served from
// memory; the hydration path never opts in, because it is the one that decides what the user sees.
//
// Opt-in rather than automatic on purpose: the catalog also depends on things this coordinator does not own
// (artifact recovery, upload storage, the file index), so no invalidation hook here can be complete — the
// startup-recovery test proved that by recovering a Version through a path that listed neither. A caller
// that cannot afford staleness must not be given a cached answer, and now cannot be.
const CATALOG_CACHE_TTL_MS = 1000

/**
 * A span's held/own split under field names of its own. `heldSplitFields` answers in the vocabulary of one
 * window, and a slow save now has three — folding a sub-span into `heldMs` would let the sub-span's silence
 * read as the whole save's, which is the reading this split exists to prevent.
 */
const prefixHeldSplit = (
  prefix: string,
  wallStartMs: number,
  windowMs: number
): Record<string, number | string> => {
  const split = heldSplitFields(wallStartMs, windowMs)
  if (split.heldUnmeasured !== undefined)
    return { [`${prefix}HeldUnmeasured`]: split.heldUnmeasured }
  if (split.heldMs === undefined || split.ownMs === undefined) return {}
  return { [`${prefix}HeldMs`]: split.heldMs, [`${prefix}OwnMs`]: split.ownMs }
}

class SessionPersistenceCoordinator {
  private queue: Promise<unknown> = Promise.resolve()
  private catalogCache: { at: number; result: LoadAllSessionsResult } | undefined
  private readonly deletedSessions = new Set<string>()
  private readonly deletedProjects = new Set<string>()
  private readonly validatedBindingTopologies = new Map<string, string>()
  private sessionMetadata = new Map<string, SessionMetadata>()
  private isSessionMetadataComplete = false
  // A hydration pass already running: the next caller waits for that answer instead of paying for a
  // second scan of the same 151 documents. See the reading in `loadAll`.
  private loadAllInFlight: Promise<LoadAllSessionsResult> | undefined
  private destructiveStartupWindowOpen = true
  private sessionDeletionHandlers: SessionDeletionHandlers | undefined

  constructor(
    private readonly repository: SessionMutationRepository,
    private readonly fileIndex: SessionFileIndex,
    private readonly onFilesChanged?: (event: ProjectFilesChangedEvent) => void,
    private readonly provenance?: SessionProvenancePersistence,
    private readonly uploads?: SessionUploadPersistence,
    private readonly artifactStorage?: ArtifactStorageReconciler,
    private readonly permissionGrants?: SessionPermissionGrantReconciliation,
    private readonly log: Logger = createLogger('session-persistence')
  ) {}

  containsMessageOnActiveBranch(
    projectId: string,
    sessionId: string,
    messageId: string
  ): Promise<boolean> {
    return this.enqueue('contains-message-on-active-branch', async () => {
      const loaded = await this.repository.loadSessionWithDiagnostics(projectId, sessionId)
      if (loaded.status !== 'found') {
        throw new Error(`Cannot read active Message Branch for a ${loaded.status} Session.`)
      }
      const graph = materializeSessionConversationGraph(loaded.session).conversationGraph
      return graph
        ? resolveActiveConversationMessages(graph).some((message) => message.id === messageId)
        : false
    })
  }

  // Binds unread cleanup to authoritative Session mutations. Reconciliation is called only with a
  // complete live Session catalog, while commit runs only after deletion succeeds.
  setSessionDeletionHandlers(handlers: SessionDeletionHandlers): void {
    this.sessionDeletionHandlers = handlers
  }

  sessionMetadataSnapshot(): Promise<SessionMetadataSnapshot> {
    return this.enqueue('session-metadata-snapshot', async () => ({
      sessions: [...this.sessionMetadata.values()],
      isComplete: this.isSessionMetadataComplete
    }))
  }

  private replaceSessionMetadata(
    sessions: readonly PersistedChatSession[],
    isComplete: boolean
  ): void {
    this.sessionMetadata = new Map(
      sessions.map((session) => [
        session.id,
        { id: session.id, projectId: session.projectId, title: session.title }
      ])
    )
    this.isSessionMetadataComplete = isComplete
  }

  private upsertSessionMetadata(session: PersistedChatSession): void {
    this.sessionMetadata.set(session.id, {
      id: session.id,
      projectId: session.projectId,
      title: session.title
    })
  }

  private removeSessionMetadata(sessionId: string): void {
    this.sessionMetadata.delete(sessionId)
  }

  private removeProjectSessionMetadata(projectId: string): void {
    for (const [sessionId, metadata] of this.sessionMetadata) {
      if (metadata.projectId === projectId) this.sessionMetadata.delete(sessionId)
    }
  }

  /**
   * Reads the Session authority without running recovery or derived-state reconciliation. This is
   * the degraded path used when an earlier startup prerequisite failed: healthy transcripts remain
   * navigable, while the incomplete marker keeps writes blocked until a full retry succeeds.
   */
  loadAllReadOnly(): Promise<LoadAllSessionsResult> {
    return this.enqueue('load-all-read-only', async () => {
      this.validatedBindingTopologies.clear()
      // Once any renderer has observed a degraded snapshot, later loads are no longer allowed to
      // treat the process as an untouched startup boundary for destructive cleanup.
      this.destructiveStartupWindowOpen = false
      this.fileIndex.markReconciliationIncomplete()
      const operation = startDiagnosticOperation(this.log, {
        operation: 'session-hydration',
        fields: { mode: 'read-only', startupCleanupEligible: false }
      })
      operation.phase('load-authority')
      let scan: Awaited<ReturnType<SessionMutationRepository['loadAllWithDiagnostics']>>
      try {
        scan = await this.repository.loadAllWithDiagnostics({ mode: 'read-only' })
      } catch (error) {
        operation.fail(error, { status: 'failed', hydrationAvailable: false })
        throw error
      }
      this.replaceSessionMetadata(scan.result.sessions, false)
      operation.complete({
        status: 'degraded',
        sessionCount: scan.result.sessions.length,
        warningCount: scan.warnings?.length ?? 0
      })

      return {
        ...scan.result,
        diagnostics: {
          isComplete: false,
          warnings: scan.warnings ?? [],
          failure: 'startup-reconciliation-failed'
        }
      }
    })
  }

  /**
   * The list tier's read: every Session's identity and metadata, plus the last-open pointer.
   *
   * Answered from the repository's on-disk index, so a cold start constructs the session list without
   * parsing documents. Two things it deliberately does NOT do, both of which the list used to pay for
   * on every read:
   *
   *   - no derived-state reconciliation (Uploads upgrade, artifact recovery, the file projection,
   *     permission-grant cleanup). That pass reads every document in full, so it cannot be part of a
   *     metadata read; it runs once per process on its own, at startup, off this path.
   *   - no queue entry. Holding the coordinator's mutation queue for the app's most frequent read would
   *     serialize it behind a save; the scan only stats and reads files, and every write it can race is
   *     atomic, so the worst case is one extra parse on a fingerprint mismatch.
   *
   * Nor does it publish metadata completeness: `sessionMetadataSnapshot` stays owned by the
   * reconciliation pass, which is the only thing that has seen every session.
   */
  loadCatalog(): Promise<SessionCatalogResult> {
    return this.repository.loadCatalogWithDiagnostics().then((scan) => {
      // One line per read, with the two counters that say how it was answered — an entry count that
      // claims "index only" is worth nothing without them.
      this.log.debug('session catalog read', {
        operation: 'session-catalog',
        phase: 'read-index',
        outcome: scan.isComplete ? 'ready' : 'partial',
        sessionCount: scan.result.sessions.length,
        indexHits: scan.index.hits,
        parsedDocuments: scan.index.parsedDocuments,
        warningCount: scan.warnings.length
      })
      return scan.result
    })
  }

  /**
   * Loads durable sessions, reconciles Upload storage, and backfills the file projection only after a
   * complete scan has restored active ownership. Chat hydration remains available on any failure.
   *
   * Where the time actually went, from the real-machine log (2026-10-24, 22 h window): 81 reconcile
   * passes, 2,336.8 s of queue occupancy between them, and every one of the 73 saves that waited more
   * than a second was waiting on one of them (median wait 20.1 s, max 97.9 s, against a write that never
   * exceeded 40 ms of disk time). So the occupant was never a swarm of short operations — it was this
   * pass, run again and again: the auto-review trigger alone asked for it up to six times per finished
   * turn to find one Session, and each attempt re-scanned and re-migrated all 151.
   *
   * What follows from that reading, in this pass and in its callers:
   *
   *   1. a pass already running answers later callers instead of stacking a second scan of the same
   *      corpus behind it;
   *   2. the authority scan reads WITHOUT the mutation queue, so a save no longer waits out a 21 s scan
   *      before it can be written. The ordering it gives up is small and named: a save that lands while
   *      the scan is reading another Session's file is picked up by that save's own write path, not by
   *      this snapshot;
   *   3. the write half stays queued and stays re-runnable — artifact finalization recovery needs a later
   *      pass to see a marker a crash left behind — but it is no longer what a per-turn reader asks for:
   *      `readSessionById` answers "that one Session" without this pass at all.
   */
  loadAll(options: LoadAllSessionsOptions = {}): Promise<LoadAllSessionsResult> {
    const inFlight = this.loadAllInFlight
    // Same question, already being answered: a second scan of the same corpus would queue up behind the
    // first only to repeat it, which is what made a 20 s pass into a 40 s one.
    if (inFlight) return inFlight
    const pass = this.loadAllPass(options).finally(() => {
      if (this.loadAllInFlight === pass) this.loadAllInFlight = undefined
    })
    this.loadAllInFlight = pass
    return pass
  }

  private async loadAllPass(options: LoadAllSessionsOptions): Promise<LoadAllSessionsResult> {
    const cached = this.catalogCache
    if (
      options.allowCachedCatalog === true &&
      cached &&
      Date.now() - cached.at < CATALOG_CACHE_TTL_MS
    ) {
      return cached.result
    }
    this.validatedBindingTopologies.clear()
    // Public loadAll can be called by multiple renderers/tasks. Only the first invocation in this
    // process is a startup boundary; consume it before any await so failures and partial scans cannot
    // reopen destructive cleanup while live clients may already hold the legacy projection.
    const mayRunDestructiveStartupCleanup = this.destructiveStartupWindowOpen
    this.destructiveStartupWindowOpen = false
    const operation = startDiagnosticOperation(this.log, {
      operation: 'session-hydration',
      fields: {
        mode: 'reconcile',
        startupCleanupEligible: mayRunDestructiveStartupCleanup
      }
    })
    operation.phase('load-authority')
    // Timed, because this is the half of the startup pass that had no number: the phases report their own
    // durations, and the scan ran before the first one. Without it, "the startup pass takes 2.5 s" cannot
    // be split into scanning documents and reconciling derived state — which is the difference between a
    // watermark increment being worth writing and not.
    const authorityStartedAt = Date.now()
    let scanDurationMs = 0
    let scan: Awaited<ReturnType<SessionMutationRepository['loadAllWithDiagnostics']>>
    try {
      scan = await this.repository.loadAllWithDiagnostics()
      scanDurationMs = Date.now() - authorityStartedAt
    } catch (error) {
      operation.fail(error, { status: 'failed', hydrationAvailable: false })
      throw error
    }
    this.replaceSessionMetadata(scan.result.sessions, scan.isComplete)
    scan.result.diagnostics = {
      isComplete: scan.isComplete,
      warnings: scan.warnings ?? [],
      failure: scan.failure
    }
    const result = scan.result
    const sessions = scan.result.sessions

    if (!scan.isComplete) {
      // Without the full active-session set, syncing could let a readable duplicate steal a row from
      // a soft-deleted owner whose JSON was merely unreadable during this scan.
      this.fileIndex.markReconciliationIncomplete()
      operation.complete({
        status: 'partial',
        sessionCount: sessions.length,
        warningCount: scan.warnings?.length ?? 0,
        scanDurationMs
      })
      return result
    }

    // The read half above ran without the queue. The write half takes one slot — it is a bounded pass and
    // serializing it is what keeps the migration correct.
    return this.enqueue('load-all-reconcile', () =>
      this.reconcileScannedSessions({
        sessions,
        result,
        warnings: scan.warnings ?? [],
        operation,
        mayRunDestructiveStartupCleanup,
        scanDurationMs
      })
    )
  }

  /**
   * The write half of the hydration pass: Uploads upgrade, artifact recovery, stale-status repair,
   * permission-grant cleanup and the file projection. Split out of {@link loadAll} so the scan can run
   * without the mutation queue while these writes keep it.
   */
  private async reconcileScannedSessions(input: {
    sessions: PersistedChatSession[]
    result: LoadAllSessionsResult
    warnings: SessionLoadWarning[]
    operation: DiagnosticOperation
    mayRunDestructiveStartupCleanup: boolean
    scanDurationMs: number
  }): Promise<LoadAllSessionsResult> {
    const { operation, mayRunDestructiveStartupCleanup, scanDurationMs, warnings } = input
    let { sessions, result } = input

    let degradedReconciliationCount = 0
    // Versions whose run never published them: named during startup reconciliation. Counted so the
    // completion log says how many files a reader may find in that state, instead of leaving it silent.
    let unpublishedArtifactVersionCount = 0
    const finalizationSkipCounts: Record<string, number> = {}
    operation.phase('reconcile-unread-sessions')
    try {
      await this.sessionDeletionHandlers?.reconcile(
        sessions.map((session) => session.id),
        sessions.filter((session) => session.archivedAt !== undefined).map((session) => session.id)
      )
    } catch (error) {
      degradedReconciliationCount += 1
      // Unread metadata is a recoverable projection and must not block Session hydration.
      emitRecoverableDiagnostic(this.log, 'unread Session reconciliation failed', {
        operation: 'session-hydration',
        phase: 'reconcile-unread-sessions',
        outcome: 'degraded',
        ...diagnosticErrorFields(error)
      })
    }

    if (mayRunDestructiveStartupCleanup && this.permissionGrants) {
      operation.phase('reconcile-permission-grants')
      try {
        await this.permissionGrants.reconcileSessions(
          sessions.map((session) => ({ projectId: session.projectId, sessionId: session.id }))
        )
      } catch (error) {
        degradedReconciliationCount += 1
        // Chat hydration remains available. The Registry is still fail-closed by exact live scope
        // matching, and the complete scan will retry cleanup on the next process startup.
        emitRecoverableDiagnostic(this.log, 'permission grant reconciliation failed', {
          operation: 'session-hydration',
          phase: 'reconcile-permission-grants',
          outcome: 'degraded',
          ...diagnosticErrorFields(error)
        })
      }
    }

    // A Session that was mid-run when the process died keeps its interactive status on disk forever:
    // the window then shows a spinner and refuses input with no way back (observed: two Sessions still
    // `running` ten hours after their last message completed). No ACP run survives a process restart,
    // so any interactive status found during startup hydration is stale by definition — record it as
    // an interrupted turn instead of pretending it is still working.
    if (mayRunDestructiveStartupCleanup) {
      const staleStatuses = new Set<PersistedSessionStatus>([
        'running',
        'waiting-permission',
        'waiting-plan-approval'
      ])
      const staleIndexes = sessions
        .map((session, index) => (staleStatuses.has(session.status) ? index : -1))
        .filter((index) => index >= 0)
      // Only announce the phase when it has work: an empty phase in the startup aggregate reads as a
      // step that ran, and the aggregate is compared against the phases the app actually performed.
      if (staleIndexes.length > 0) operation.phase('reconcile-stale-session-status')
      for (const index of staleIndexes) {
        const session = sessions[index]
        const interrupted: PersistedChatSession = {
          ...session,
          status: 'error',
          updatedAt: Date.now()
        }
        await this.repository.saveSession(interrupted)
        sessions = sessions.map((candidate, candidateIndex) =>
          candidateIndex === index ? interrupted : candidate
        )
        result = { ...result, sessions }
      }
    }

    operation.phase('reconcile-derived-state')
    try {
      if (this.uploads) {
        for (let index = 0; index < sessions.length; index += 1) {
          const session = sessions[index]
          const requiresProjectionWrite = hasLegacySessionUpload(session)
          if (requiresProjectionWrite) {
            // Build the complete immutable projection without consuming any source. Promise.all
            // publication may otherwise strand successful Uploads when a sibling upgrade fails.
            const upgradedSession = await this.uploads.upgradeLegacySessionUploads(session, {
              mode: 'live-save'
            })
            // Advance hydration before attempting the JSON write so a save failure still hands
            // callers the readable immutable projection produced by the completed live-save.
            sessions = sessions.map((candidate, candidateIndex) =>
              candidateIndex === index ? upgradedSession : candidate
            )
            result = { ...result, sessions }
            // Persist every immutable identity before startup reconciliation can consume a legacy
            // source. A failed write remains retryable because live-save preserved every source.
            await this.repository.saveSession(upgradedSession)
            if (mayRunDestructiveStartupCleanup) {
              await this.uploads.upgradeLegacySessionUploads(upgradedSession, {
                mode: 'reconcile'
              })
            }
          } else {
            await this.uploads.upgradeLegacySessionUploads(session, {
              mode: mayRunDestructiveStartupCleanup ? 'reconcile' : 'live-save'
            })
          }
        }
      }

      await this.provenance?.reconcileSessionDeletions(sessions)
      const projectReconciliations = new Map<string, ArtifactProjectReconciliationSnapshot>()
      if (this.artifactStorage) {
        for (const projectId of new Set(sessions.map((session) => session.projectId))) {
          projectReconciliations.set(
            projectId,
            await this.artifactStorage.prepareProjectReconciliation(projectId)
          )
        }
      }
      for (let index = 0; index < sessions.length; index += 1) {
        const session = sessions[index]
        const artifactRecovery = await this.artifactStorage?.reconcileSession(
          session.projectId,
          session.id,
          session,
          {
            // Only the first process-level load is a startup boundary. Later renderer/task readers
            // may inspect recovery state but cannot destructively clean storage held by live clients.
            removeOrphanStaging: mayRunDestructiveStartupCleanup,
            // Same boundary, same reason: naming a run unpublished is only safe before this process
            // can have a turn that is still closing and about to write its publication intent.
            markUnpublishedRuns: mayRunDestructiveStartupCleanup,
            projectReconciliation: projectReconciliations.get(session.projectId)!
          }
        )
        const attachedSession = attachRecoveredMessageArtifacts(
          session,
          artifactRecovery?.recoveredMessageArtifacts ?? []
        )
        // Optional on the port's shape: a reconciler that predates this field simply reports none.
        unpublishedArtifactVersionCount += artifactRecovery?.unpublishedVersionIds?.length ?? 0
        for (const [reason, count] of Object.entries(
          artifactRecovery?.finalizationSkipCounts ?? {}
        )) {
          finalizationSkipCounts[reason] = (finalizationSkipCounts[reason] ?? 0) + count
        }
        const recoveredSession = repairHistoricalArtifactAliases(attachedSession, {
          // One reconciliation pass writes one JSON revision even when recovery and historical
          // alias repair both contribute to the same atomic Session update.
          advanceFilesRevision: attachedSession === session
        })
        if (recoveredSession !== session) {
          sessions = sessions.map((candidate, candidateIndex) =>
            candidateIndex === index ? recoveredSession : candidate
          )
          result = { ...result, sessions }
          // Capture immutable Message evidence before JSON. If either write fails, the unchanged
          // Session remains an attachment witness on the next startup and the whole sequence retries.
          await this.provenance?.captureFinalizedMessages(recoveredSession)
          await this.repository.saveSession(recoveredSession)
        }
      }
      // Reconciliation restores active owners left soft-deleted by an interrupted delete before any
      // scan-order-dependent sync can offer their canonical rows to another session.
      await this.fileIndex.reconcileActiveSessions(sessions)
      for (const session of sessions) {
        await this.fileIndex.syncSession(session)
      }
    } catch (error) {
      this.isSessionMetadataComplete = false
      this.fileIndex.markReconciliationIncomplete()
      operation.fail(error, {
        status: 'degraded',
        hydrationAvailable: true,
        sessionCount: sessions.length,
        warningCount: warnings.length,
        degradedReconciliationCount,
        scanDurationMs
      })
      // Keep chat hydration available while Files remains explicitly incomplete and retryable.
      result.diagnostics = {
        isComplete: false,
        warnings,
        failure: 'startup-reconciliation-failed'
      }
      return result
    }

    // Recorded only on the success path is not a thing this pass can promise: it stays re-runnable on
    // purpose (artifact finalization recovery depends on a later pass seeing a marker a crash left behind),
    // so the fix below is fewer callers and one shared pass — never "migrate once and hope".
    operation.complete({
      status: degradedReconciliationCount > 0 ? 'degraded' : 'ready',
      sessionCount: sessions.length,
      warningCount: warnings.length,
      degradedReconciliationCount,
      unpublishedArtifactVersionCount,
      // The half of this pass that is scanning rather than reconciling — see the timer above.
      scanDurationMs,
      // Diagnostics take primitives: report the reasons as one readable line, in a stable order, and
      // only when something was actually refused.
      ...(Object.keys(finalizationSkipCounts).length > 0
        ? {
            finalizationSkips: Object.entries(finalizationSkipCounts)
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([reason, count]) => `${reason}=${count}`)
              .join(',')
          }
        : {})
    })
    // Only a complete, healthy scan is worth serving again; a degraded one is retryable and short-lived.
    this.catalogCache = { at: Date.now(), result }
    return result
  }

  private async loadRuntimeContextSession(
    projectId: string,
    sessionId: string,
    operation: 'read' | 'patch'
  ): Promise<PersistedChatSession> {
    const loaded = await this.repository.loadSessionWithDiagnostics(projectId, sessionId)
    if (loaded.status === 'unreadable') {
      throw new Error(
        `Cannot ${operation} Session runtime context because its durable JSON is unreadable.`
      )
    }
    if (loaded.status === 'missing') {
      throw new SessionRuntimeContextMissingError(operation)
    }
    return loaded.session
  }

  readSessionRuntimeContext(projectId: string, sessionId: string): Promise<SessionRuntimeContext> {
    // Clock starts BEFORE `enqueue`: this read is serialized behind every other Session mutation, and a
    // clock started inside the task body would put the whole queue wait outside the reading. The renderer's
    // "does this Session have a Plan" question is this path, and it is the second most frequent slow IPC
    // channel (726 calls, median 3,819 ms in nine days of development logs), so the tail has to say whether
    // that time is the wait or the durable-JSON load — the two answer different units.
    const requestedAt = Date.now()
    // Same window rule as the save line: the CPU sample is taken at the call so the reported `totalMs` can
    // say whether those 3.8 s were the process working or the process not running at all. Without it a
    // suspended laptop and a 3.8 s summary read are the same number.
    const cpuRequestedAt = process.cpuUsage()
    let startedAt = requestedAt
    return this.enqueue('read-session-runtime-context', async () => {
      startedAt = Date.now()
      // The index answers the question without opening the document at all, which is the whole point:
      // on the real corpus 65 of 66 Sessions have no runtime context, so every one of those opens used
      // to parse a megabyte-scale JSON to learn "nothing to project". The document is still read when
      // the index cannot prove it describes the current bytes, so no answer got weaker — only cheaper.
      const summarized = await this.repository.loadRuntimeContextFromSummary(projectId, sessionId)
      const context =
        summarized.status === 'answered'
          ? (summarized.runtimeContext ?? emptySessionRuntimeContext())
          : ((await this.loadRuntimeContextSession(projectId, sessionId, 'read')).runtimeContext ??
            emptySessionRuntimeContext())
      const readAt = Date.now()
      const cloned = cloneRuntimeContext(context)
      this.reportSlowRuntimeContextRead({
        sessionId,
        requestedAt,
        cpuRequestedAt,
        startedAt,
        readAt,
        finishedAt: Date.now(),
        hasPlan: cloned.plan !== undefined,
        source: summarized.status === 'answered' ? 'index' : 'document'
      })
      return cloned
    })
  }

  /**
   * One line for the slow tail of `readSessionRuntimeContext`, naming the wait and the load separately.
   * Best-effort on the same rule the save line follows: a diagnostic must never replace the result it is
   * describing. `hasPlan` is a boolean, never the Plan itself — the line answers "was this one of the
   * Sessions that have nothing to project", which is the question the caller was asking.
   *
   * `sessionId` is carried because the caller asks per Session and the same window can ask about several:
   * without it, "how many times did one open ask" cannot be cut out of the log at all, and that count is
   * the whole point of the exercise (a Session that has no Plan is the ordinary answer, not a failure).
   * `source` says which tier answered, so a slow read that came from the index is not misread as a slow
   * document parse (and the reverse): the phase split alone cannot tell those apart.
   */
  private reportSlowRuntimeContextRead(times: {
    sessionId: string
    requestedAt: number
    /** Process CPU sampled at `requestedAt`, for the same "was this window ours" answer as the save line. */
    cpuRequestedAt: CpuUsageSample
    startedAt: number
    readAt: number
    finishedAt: number
    hasPlan: boolean
    source: 'index' | 'document'
  }): void {
    const totalMs = times.finishedAt - times.requestedAt
    if (totalMs < SLOW_SESSION_RUNTIME_READ_THRESHOLD_MS) return
    try {
      this.log.warn('session runtime context read was slow', {
        sessionId: times.sessionId,
        queuedMs: times.startedAt - times.requestedAt,
        loadMs: times.readAt - times.startedAt,
        cloneMs: times.finishedAt - times.readAt,
        totalMs,
        // Same three fields as the save line, over the same window it reports. `source` says which tier
        // answered, so a slow read that was not running at all cannot be read as a slow document parse.
        ...cpuAttributionFields(times.cpuRequestedAt, process.cpuUsage(), totalMs),
        // `source` says which tier answered, so a slow read that came from the index is not misread as a slow
        // document parse (and the reverse). The held split answers the third question — whether the loop was
        // running at all while those three phases accrued.
        ...heldSplitFields(times.requestedAt, totalMs),
        // Whose CPU it was when it was not ours.
        ...hostLoadFields(),
        hasPlan: times.hasPlan,
        source: times.source
      })
    } catch {
      // Best-effort: a logging failure must never fail a read the caller is waiting on.
    }
  }

  patchSessionRuntimeContext(
    command: PatchSessionRuntimeContextCommand
  ): Promise<SessionRuntimeContext> {
    return this.enqueue('patch-session-runtime-context', async () => {
      const { projectId, sessionId, expectedRevision, patch, sessionStatus } = command
      if (this.deletedProjects.has(projectId)) {
        throw new Error('Cannot mutate a session whose project has been deleted.')
      }
      if (this.deletedSessions.has(sessionKey(projectId, sessionId))) {
        throw new Error('Cannot mutate a session that has been deleted.')
      }
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new Error('Session runtime context expected revision must be a non-negative integer.')
      }
      if (Object.keys(patch).some((owner) => owner !== 'plan')) {
        throw new Error('Session runtime context patch contains an unknown authority owner.')
      }

      const session = await this.loadRuntimeContextSession(projectId, sessionId, 'patch')
      const current = session.runtimeContext ?? emptySessionRuntimeContext()
      if (current.revision !== expectedRevision) {
        throw new SessionRuntimeContextRevisionConflictError(expectedRevision, current.revision)
      }
      command.beforePersist?.()

      const candidate: Record<string, unknown> = { ...current }
      for (const [owner, value] of Object.entries(patch)) {
        if (value === undefined) delete candidate[owner]
        else candidate[owner] = value
      }
      candidate.revision = current.revision + 1
      const runtimeContext = sanitizeSessionRuntimeContext(candidate)
      if (!runtimeContext) throw new Error('Session runtime context patch is not JSON-safe.')

      await this.repository.saveSession({
        ...session,
        ...(sessionStatus ? { status: sessionStatus } : {}),
        runtimeContext,
        updatedAt: Math.max(session.updatedAt + 1, Date.now())
      })
      return cloneRuntimeContext(runtimeContext)
    })
  }

  appendUserMessageToInteraction(
    command: AppendUserMessageToInteractionCommand
  ): Promise<PersistedChatMessage> {
    return this.enqueue('append-user-message-to-interaction', async () => {
      const { projectId, sessionId, interactionId } = command
      const content = command.content.trim()
      if (!content) throw new Error('User Message content must be non-empty.')
      if (this.deletedProjects.has(projectId)) {
        throw new Error('Cannot mutate a session whose project has been deleted.')
      }
      if (this.deletedSessions.has(sessionKey(projectId, sessionId))) {
        throw new Error('Cannot mutate a session that has been deleted.')
      }
      const session = await this.loadRuntimeContextSession(projectId, sessionId, 'patch')
      command.beforePersist?.()
      const timestamp = Math.max(session.updatedAt + 1, Date.now())
      const message: PersistedChatMessage = {
        id: `message-${randomUUID()}`,
        role: 'user',
        content,
        status: 'complete',
        eventIds: [],
        responseToMessageId: interactionId,
        createdAt: timestamp,
        updatedAt: timestamp
      }
      const durable = materializeSessionConversationGraph({
        ...session,
        messages: [...session.messages, message],
        updatedAt: timestamp
      })
      await this.repository.saveSession(durable)
      this.upsertSessionMetadata(durable)
      return message
    })
  }

  // Project archive must fail closed when even one child Session cannot be read. A partial catalog
  // cannot prove that an omitted Session is idle, so it is unsafe to hide the whole Project.
  assertProjectArchivable(
    projectId: string,
    isRuntimeBusy: (sessionId: string) => boolean = () => false
  ): Promise<string[]> {
    return this.enqueue('assert-project-archivable', async () => {
      const loaded = await this.repository.loadProjectWithDiagnostics(projectId)
      if (!loaded.isComplete) {
        throw new Error('Cannot archive a Project while its Session catalog is incomplete.')
      }
      if (
        loaded.sessions.some(
          (session) => isSessionArchiveBlocked(session) || isRuntimeBusy(session.id)
        )
      ) {
        throw new Error('Finish or stop active sessions before archiving this project.')
      }
      return loaded.sessions.map((session) => session.id)
    })
  }

  // Used by runtime admission checks after resolving a known project/session pair. It is intentionally
  // read-only: restoring an item never attaches or resumes an agent session by itself.
  assertSessionAvailable(projectId: string, sessionId: string): Promise<void> {
    return this.enqueue('assert-session-available', async () => {
      const loaded = await this.repository.loadSessionWithDiagnostics(projectId, sessionId)
      if (loaded.status === 'unreadable') {
        throw new Error('Cannot use a Session whose durable JSON is unreadable.')
      }
      if (loaded.status === 'missing') return
      if (loaded.session.archivedAt !== undefined) {
        throw new Error('Restore this archived Session before continuing.')
      }
    })
  }

  // Finds a persisted Session's owner for runtime admission. Fresh, unsaved sessions have no durable
  // archive state and deliberately return undefined.
  sessionProjectId(sessionId: string): Promise<string | undefined> {
    return this.enqueue(
      'session-project-id',
      async () => this.sessionMetadata.get(sessionId)?.projectId
    )
  }

  // Dedicated main-owned archive mutation. Unlike full renderer saves it preserves updatedAt and
  // never allows a stale renderer projection to alter archive state.
  updateArchive(
    request: UpdateSessionArchiveRequest,
    isRuntimeBusy: () => boolean = () => false
  ): Promise<PersistedChatSession> {
    return this.enqueue('update-archive', async () => {
      assertArchiveExpectedAt(request.expectedArchivedAt, 'Session')
      if (this.deletedProjects.has(request.projectId)) {
        throw new Error('Cannot archive a Session whose project has been deleted.')
      }
      if (this.deletedSessions.has(sessionKey(request.projectId, request.sessionId))) {
        throw new Error('Cannot archive a Session that has been deleted.')
      }

      const loaded = await this.repository.loadSessionWithDiagnostics(
        request.projectId,
        request.sessionId
      )
      if (loaded.status === 'missing') throw new Error('Session not found.')
      if (loaded.status === 'unreadable') {
        throw new Error('Cannot archive a Session whose durable JSON is unreadable.')
      }

      const currentArchivedAt = loaded.session.archivedAt ?? null
      if (currentArchivedAt !== request.expectedArchivedAt) {
        throw new Error('Session archive state changed elsewhere.')
      }
      if (request.archived && (isSessionArchiveBlocked(loaded.session) || isRuntimeBusy())) {
        throw new Error('Finish or stop this session before archiving.')
      }
      if (request.archived === (currentArchivedAt !== null)) return loaded.session

      const next: PersistedChatSession = { ...loaded.session }
      if (request.archived) next.archivedAt = Date.now()
      else delete next.archivedAt
      await this.repository.saveSession(next)
      this.upsertSessionMetadata(next)
      return next
    })
  }

  // Persists authoritative JSON before updating the derived index. If indexing fails, the save stays
  // durable, the caller receives the error for its normal retry path, and Files is reset to show its
  // incomplete state rather than silently presenting stale metadata as complete.
  saveSession(
    session: PersistedChatSession,
    options: SaveSessionOptions = {}
  ): Promise<PersistedChatSession> {
    // Measured from the CALL, not from inside the queued task: the wait for the queue is precisely what a
    // 50 s maximum beside a 100 ms median looks like, and it is invisible if the clock starts after
    // dequeuing. Every phase below is captured on the way past, so a slow save can say where it went.
    //
    // The CPU sample is taken at the same instant, because `totalMs` is the window it has to answer for: a
    // save that waited 23 s behind another write and wrote in 15 ms used to read as 23 s of save work, and
    // only the pair (wall clock, process CPU) separates "we were busy" from "the process was not running".
    // While this save waits, the queue holder's work is still this process's CPU — `queuedMs` and
    // `queueBlockers` are what name the holder, so the two readings do not compete for the same question.
    const requestedAt = Date.now()
    const cpuRequestedAt = process.cpuUsage()
    // Ticket for "who held the queue while this save waited". The queue is strictly serial, so the
    // operations recorded after this mark are exactly the ones that delayed the save.
    const queueMark = this.markQueueTrace()
    return this.enqueue('save-session', async () => {
      const startedAt = Date.now()
      if (this.deletedProjects.has(session.projectId)) {
        throw new Error('Cannot save a session whose project has been deleted.')
      }
      if (this.deletedSessions.has(sessionKey(session.projectId, session.id))) {
        throw new Error('Cannot save a session that has been deleted.')
      }

      // Whole-session saves are renderer-owned projections. Resolve main authority on every save so
      // a window holding an old snapshot cannot clear, forge, or roll back runtime context. An
      // unreadable primary fails closed because overwriting it would silently destroy that authority.
      //
      // Only four fields are main-owned, and the list-tier index carries all of them, so this asks the
      // narrow question: the whole document is parsed only when the index cannot prove it describes the
      // file on disk. `authorityMs` was 41% of 1,118.9 s of slow saves on the real machine, and what
      // this removes from it is the per-save read + parse of a document (real corpus: 68.99 MB across 66
      // files, read + parse p50 4.0 ms / p90 8.3 ms / max 19.0 ms warm, against p50 0.27 ms for the
      // index). The phase is wall clock, so whatever else fills that window (event-loop starvation, a
      // cold page, the quarantine listing) is measured but not touched here — `authoritySource` on the
      // slow line says which side answered, so the next installed reading can tell them apart.
      const authoritative = await this.repository.loadSaveAuthority(session.projectId, session.id)
      const readAt = Date.now()
      const authoritySource = authoritative.status === 'found' ? authoritative.source : undefined
      if (authoritative.status === 'unreadable') {
        throw new Error(
          'Cannot save Session projection because main-owned runtime context is unreadable.'
        )
      }
      const rendererOwnedSession: PersistedChatSession = { ...session }
      delete rendererOwnedSession.runtimeContext
      delete rendererOwnedSession.archivedAt
      const authority = authoritative.status === 'found' ? authoritative.authority : undefined
      const mainOwnedStatus =
        authority?.status === 'waiting-plan-approval' ||
        rendererOwnedSession.status === 'waiting-plan-approval'
          ? (authority?.status ?? 'idle')
          : undefined
      const mergedSession: PersistedChatSession = {
        ...rendererOwnedSession,
        ...(authority?.runtimeContext ? { runtimeContext: authority.runtimeContext } : {}),
        ...(authority?.archivedAt ? { archivedAt: authority.archivedAt } : {}),
        // Awaiting Plan approval is main-owned blocking state and must survive the same stale save.
        ...(mainOwnedStatus ? { status: mainOwnedStatus } : {}),
        updatedAt:
          authority?.runtimeContext || mainOwnedStatus
            ? Math.max(rendererOwnedSession.updatedAt, (authority?.updatedAt ?? -1) + 1, Date.now())
            : rendererOwnedSession.updatedAt
      }

      const materializedSession = materializeSessionConversationGraph(mergedSession)
      let durableSession = this.uploads
        ? await this.uploads.upgradeLegacySessionUploads(materializedSession, {
            mode: 'live-save'
          })
        : materializedSession
      const key = sessionKey(session.projectId, session.id)
      let bindingTopology = sessionBindingTopologyHash(durableSession)
      let bindingValidation: FinalizedArtifactBindingValidation =
        this.validatedBindingTopologies.get(key) === bindingTopology
          ? { status: 'valid' }
          : await validateFinalizedArtifactBindings(this.provenance, durableSession, this.log)
      // Reject a stale graph before it can replace the authoritative Session JSON. Capture remains
      // after the durable write so immutable evidence never includes Message bytes that were not saved.
      // Streaming payload changes preserve this topology, avoiding a database lookup on every chunk.
      if (bindingValidation.status === 'conflict') {
        const conflictRebaseFields = options.conflictRebaseFields ?? []
        if (conflictRebaseFields.length === 0) throw bindingValidation.error

        const authoritative = await this.repository.loadSessionWithDiagnostics(
          session.projectId,
          session.id
        )
        if (authoritative.status !== 'found') throw bindingValidation.error

        const rebasedSession = rebaseSafeSessionFields(
          authoritative.session,
          durableSession,
          conflictRebaseFields
        )
        durableSession = this.uploads
          ? await this.uploads.upgradeLegacySessionUploads(rebasedSession, { mode: 'live-save' })
          : rebasedSession
        bindingTopology = sessionBindingTopologyHash(durableSession)
        bindingValidation =
          this.validatedBindingTopologies.get(key) === bindingTopology
            ? { status: 'valid' }
            : await validateFinalizedArtifactBindings(this.provenance, durableSession, this.log)
        if (bindingValidation.status === 'conflict') throw bindingValidation.error
      }
      const preparedAt = Date.now()
      // The repository measures its own write; this is where those numbers are picked up so the slow-save
      // line can say whether the seconds were serialization, disk, or the rename that makes the write visible.
      let writePhases: SessionWritePhases | undefined
      await this.repository.saveSession(durableSession, (phases) => {
        writePhases = phases
      })
      this.upsertSessionMetadata(durableSession)
      // S1 (2026-12-31): the durable write is the receipt a waiting fix loop needs (see save-signal).
      publishSessionSaved(durableSession)
      const writtenAt = Date.now()
      // Read at the instant the write returned, on the same rule the stall verdict uses: the count is the
      // operations of ours *still* waiting on the shared pool, not a depth and not this save's own work.
      // Zero therefore reads "nothing else of ours was queued", never "the pool was idle".
      const peerFsOperations = inFlightFsOperationCount()
      // Cache only confirmed topology. A transient validation failure keeps the old fingerprint so
      // the next autosave retries the narrow lookup instead of silently treating it as acknowledged.
      if (bindingValidation.status === 'valid') {
        this.validatedBindingTopologies.set(key, bindingTopology)
      }
      await this.provenance?.captureFinalizedMessages(durableSession)
      // The aftermath is split because the real machine says it is as expensive as the write itself:
      // across 159 slow saves the tail after the JSON was durable was 37.0 s of 142.7 s total. Naming the
      // two halves is what turns "the save is slow" into "this half is slow" without a profiler.
      const capturedAt = Date.now()
      let changedSources: ProjectFileSource[]
      // Which path the projection took, reported by the index itself. The save line cannot infer it, and the
      // two paths differ by orders of magnitude in work, so the number alone is unreadable without it.
      let fileSyncOutcome: SessionFileSyncOutcome | undefined
      try {
        changedSources = await this.fileIndex.syncSession(durableSession, {
          onOutcome: (outcome): void => {
            fileSyncOutcome = outcome
          }
        })
      } catch (error) {
        this.isSessionMetadataComplete = false
        // The JSON is already durable. Tell open Files views to surface the incomplete projection,
        // then preserve the rejection so the normal persistence retry path remains active.
        this.notifyFilesChanged({
          projectId: session.projectId,
          sources: ['artifact', 'upload'],
          kind: 'reset'
        })
        throw error
      }
      if (changedSources.length > 0) {
        this.notifyFilesChanged({
          projectId: session.projectId,
          sessionId: session.id,
          sources: changedSources,
          kind: 'upsert'
        })
      }
      this.reportSlowSessionSave({
        requestedAt,
        cpuRequestedAt,
        blockers: this.blockersSince(queueMark),
        startedAt,
        readAt,
        authoritySource,
        preparedAt,
        writtenAt,
        peerFsOperations,
        capturedAt,
        indexedAt: Date.now(),
        fileSyncOutcome,
        writePhases
      })
      return durableSession
    })
  }

  /**
   * One line for the slow tail of `saveSession`, naming each phase. Best-effort, on the same rule the
   * repository reads follow: a diagnostic must never replace the result it is describing.
   */
  private reportSlowSessionSave(times: {
    requestedAt: number
    /** Process CPU sampled at `requestedAt`, so this window can say whether it was work or not running. */
    cpuRequestedAt: CpuUsageSample
    /** Which queued operations ran ahead of this save — the answer to "what held the queue". */
    blockers?: string
    startedAt: number
    readAt: number
    /** Which side answered the authority question: the list-tier index or the document. */
    authoritySource?: 'index' | 'document' | 'write-memo'
    preparedAt: number
    writtenAt: number
    /**
     * Our file-system operations still in flight when this write returned. The same reading the stall verdict
     * gates on: with the save path reporting itself, "fs-queue-saturated" can now be decided for the channel
     * whose slow rows dominate, instead of only for preview acquires.
     */
    peerFsOperations?: number
    capturedAt: number
    indexedAt: number
    fileSyncOutcome?: SessionFileSyncOutcome
    writePhases?: SessionWritePhases
  }): void {
    const finishedAt = Date.now()
    const totalMs = finishedAt - times.requestedAt
    if (totalMs < SLOW_SESSION_SAVE_THRESHOLD_MS) return
    try {
      this.log.warn('session save was slow', {
        queuedMs: times.startedAt - times.requestedAt,
        ...(times.blockers ? { queueBlockers: times.blockers } : {}),
        // Was that window ours? The three fields describe `totalMs` exactly — the wait included, because that
        // is the number this line reports and the one a reader acts on. A 50 s save on a suspended laptop now
        // says `no-cpu-in-process` instead of reading as 50 s of serialization, and a save whose queue
        // wait was filled by the holder's CPU still says `cpu-bound-in-process` (with `queueBlockers` naming
        // who held it) — the two readings answer different questions rather than one masking the other.
        ...cpuAttributionFields(times.cpuRequestedAt, process.cpuUsage(), totalMs),
        // The other half of the same question: `session save` is the slowest channel in the real logs, and a
        // save that waited inside a window where the loop never ran is not a save that serialized for 50 s.
        ...heldSplitFields(times.requestedAt, totalMs),
        // Whose CPU it was when it was not ours.
        ...hostLoadFields(),
        authorityMs: times.readAt - times.startedAt,
        // Said next to the number it explains: the same `authorityMs` means different things when the
        // index answered (nothing was parsed) and when the document did (that save's own work).
        ...(times.authoritySource ? { authoritySource: times.authoritySource } : {}),
        prepareMs: times.preparedAt - times.readAt,
        writeMs: times.writtenAt - times.preparedAt,
        // Printed next to the write because it is the half the disk numbers cannot say: `writeDiskMs` is a wall
        // clock around `writeFile`, and on this machine a 3.1 MB document writes in 1.9 ms with fsync — so a
        // 360 ms p90 is not bytes. What is left is queueing, and this is the count that tells the two apart.
        ...(times.peerFsOperations === undefined
          ? {}
          : { peerFsOperations: times.peerFsOperations }),
        // How `writeMs` divides up. `writeUnaccountedMs` is the remainder the five parts do not explain — the
        // clock here is 1 ms, and the revision bump runs inside the same span — printed rather than folded in
        // so nobody reads the parts as covering the whole when they do not.
        ...(times.writePhases
          ? {
              writeQueueMs: times.writePhases.queueMs,
              writeMaterializeMs: times.writePhases.materializeMs,
              writeSerializeMs: times.writePhases.serializeMs,
              writeDiskMs: times.writePhases.diskWriteMs,
              writeReplaceMs: times.writePhases.replaceMs,
              writeUnaccountedMs: Math.max(
                0,
                times.writtenAt -
                  times.preparedAt -
                  (times.writePhases.queueMs +
                    times.writePhases.materializeMs +
                    times.writePhases.serializeMs +
                    times.writePhases.diskWriteMs +
                    times.writePhases.replaceMs)
              )
            }
          : {}),
        // The two halves that were folded into `aftermathMs` before the real-machine reading showed the
        // tail costs as much as the write. `aftermathMs` keeps its old meaning (everything after the JSON
        // was durable) so an older reading and a newer one are still comparable.
        provenanceMs: times.capturedAt - times.writtenAt,
        fileIndexMs: times.indexedAt - times.capturedAt,
        // Which projection path answered. On a copy of the real corpus the revision path costs four small
        // reads (p50 0.47 ms) while the reprojection path extracts every file and rewrites rows — so the same
        // `fileIndexMs` means opposite things, and no reader can infer the path from the number.
        ...(times.fileSyncOutcome
          ? {
              fileIndexPath: times.fileSyncOutcome.path,
              fileIndexPathReason: times.fileSyncOutcome.reason
            }
          : {}),
        // The same reads measured at half a millisecond, against a real-machine p50 of 127 ms and p90 of
        // 416 ms for this segment (18.4 % of the slow-save tail). The seconds are therefore a wait, and the
        // two candidates — the single Project connection busy, or this process not running — are told apart
        // by splitting each span against the loop-held windows. Prefixed rather than folded into `heldMs`,
        // which keeps meaning "the save's whole window".
        ...prefixHeldSplit('authority', times.startedAt, times.readAt - times.startedAt),
        ...prefixHeldSplit('fileIndex', times.capturedAt, times.indexedAt - times.capturedAt),
        aftermathMs: finishedAt - times.writtenAt,
        totalMs
      })
    } catch {
      // Best-effort: a logging failure must not fail a save whose bytes are already durable.
    }
  }

  // Specialist switching reads the latest durable Session and changes only this safe binding. Keep
  // that intent inside the persistence boundary so every caller receives graph-conflict recovery.
  saveSessionSpecialistBinding(
    session: PersistedChatSession,
    specialistId: string | undefined
  ): Promise<PersistedChatSession> {
    return this.saveSession(
      { ...session, specialistId },
      { conflictRebaseFields: ['specialistId'] }
    )
  }

  // Joins late Session-owned side effects (for example Upload finalization) to the same ordering
  // boundary as JSON save and deletion. The mutation is rejected after a Session/Project tombstone.
  // `label` is the caller's name for that side effect: it is what a save waiting behind it prints in
  // `queueBlockers`, and what the mutation's own slow line reports.
  runSessionMutation<Result>(
    projectId: string,
    sessionId: string,
    mutation: () => Promise<Result>,
    label: string = DEFAULT_SESSION_MUTATION_LABEL
  ): Promise<Result> {
    return this.enqueue(label, async () => {
      const startedAt = Date.now()
      const cpuBefore = process.cpuUsage()
      try {
        if (this.deletedProjects.has(projectId)) {
          throw new Error('Cannot mutate a session whose project has been deleted.')
        }
        if (this.deletedSessions.has(sessionKey(projectId, sessionId))) {
          throw new Error('Cannot mutate a session that has been deleted.')
        }
        try {
          return await mutation()
        } finally {
          // Artifact finalization can add a new binding without changing the Session graph. Force the
          // next save to validate that new database scope before reusing a topology fingerprint.
          this.validatedBindingTopologies.delete(sessionKey(projectId, sessionId))
        }
      } finally {
        this.logSlowSessionMutation(label, startedAt, cpuBefore)
      }
    })
  }

  // One line for a session mutation that held the serial queue long enough to delay saves behind it. The
  // mutation's own hold used to be visible only through a *different* operation's `queueBlockers`, which
  // meant a 17 s hold was reported against the save that waited rather than the side effect that ran — and
  // the CPU share belongs to the holder, so it is reported here rather than inferred from the waiter.
  private logSlowSessionMutation(
    label: string,
    startedAt: number,
    cpuBefore: CpuUsageSample
  ): void {
    const ranMs = Date.now() - startedAt
    if (ranMs < SLOW_SESSION_MUTATION_THRESHOLD_MS) return
    try {
      this.log.warn('session mutation held the queue', {
        label,
        ranMs,
        ...cpuAttributionFields(cpuBefore, process.cpuUsage(), ranMs)
      })
    } catch {
      // Best-effort: a logging failure must never fail a mutation that already ran.
    }
  }

  // A path-only projection must become durable before terminal cleanup may consume its source.
  // Keeping the live-save source through the JSON commit makes a failed save safely retryable; once
  // the path-free identity is durable, terminal cleanup can run without stranding an active Session.
  private async prepareSessionUploadsForTerminalDelete(
    session: PersistedChatSession
  ): Promise<PersistedChatSession> {
    if (!this.uploads) return session

    if (!hasLegacySessionUpload(session)) {
      return this.uploads.upgradeLegacySessionUploads(session, { mode: 'terminal-delete' })
    }

    const upgradedSession = await this.uploads.upgradeLegacySessionUploads(session, {
      mode: 'live-save'
    })
    await this.repository.saveSession(upgradedSession)
    return this.uploads.upgradeLegacySessionUploads(upgradedSession, {
      mode: 'terminal-delete'
    })
  }

  // A whole-Project intent may retain only a positively identified unowned replacement. Path-only
  // JSON must first be durably upgraded before terminal cleanup consumes its source: the later atomic
  // Session-directory removal can still fail and restore a live Project. Every authority,
  // publication, filesystem, save, and private-claim failure aborts that reversible phase.
  private async prepareProjectSessionUploadsForTerminalDelete(
    session: PersistedChatSession,
    saveUpgradedSession: (session: PersistedChatSession) => Promise<void> = (upgraded) =>
      this.repository.saveSession(upgraded),
    requireExistingUploadAuthority = false
  ): Promise<{ hasUnsafeResidual: boolean }> {
    if (!this.uploads) return { hasUnsafeResidual: false }

    let terminalSession = session
    if (hasLegacySessionUpload(session)) {
      terminalSession = await this.uploads.upgradeLegacySessionUploads(session, {
        mode: requireExistingUploadAuthority ? 'orphan-recovery' : 'live-save'
      })
      await saveUpgradedSession(terminalSession)
    }

    try {
      await this.uploads.upgradeLegacySessionUploads(terminalSession, {
        mode: 'terminal-delete'
      })
      return { hasUnsafeResidual: false }
    } catch (error) {
      if (error instanceof UnsafeLegacyUploadResidualError) {
        return { hasUnsafeResidual: true }
      }
      throw error
    }
  }

  /**
   * Completes the Session/index phase of an intent-authorized whole-Project deletion.
   *
   * This is deliberately not a general batch-Session delete. A durable Project deletion intent owns
   * eventual cleanup of Project-scoped Versions and provenance after this method atomically removes
   * Session authority. Per-Session deletion retains its stricter fail-closed contract.
   */
  deleteProjectSessions(
    projectId: string,
    options: { requireExistingUploadAuthority?: boolean } = {}
  ): Promise<ProjectSessionDeletionResult> {
    return this.enqueue('delete-project-sessions', async () => {
      this.deletedProjects.add(projectId)
      let deletedSessionIds: string[] = []

      try {
        if (options.requireExistingUploadAuthority && !this.uploads) {
          throw new Error('Upload recovery is unavailable for an orphaned Project tombstone.')
        }
        const deletionState = await this.repository.getProjectSessionDeletionState(projectId)
        // Read the same live or committed authority used by Project deletion before its atomic
        // transition. Partial scans still contribute safe IDs; a later complete global scan removes
        // any unread rows that could not be named here.
        const scan =
          deletionState === 'legacy-committed' || deletionState === 'prepared'
            ? await this.repository.loadCommittedProjectWithDiagnostics(projectId)
            : await this.repository.loadProjectWithDiagnostics(projectId)
        deletedSessionIds = [...new Set(scan.sessions.map((session) => session.id))]

        if (this.uploads && deletionState !== 'prepared') {
          // Terminal deletion is the final point at which Session JSON and Upload SQLite authority
          // coexist. Reconcile retained live-save copies before either authority is removed.
          if (!scan.isComplete) {
            if (options.requireExistingUploadAuthority) {
              throw new Error(
                'Cannot adopt a legacy Project tombstone with incomplete Session authority.'
              )
            }
            // Whole-Project deletion is backed by a durable user intent and may discard opaque
            // Session authority. Still terminal-clean every readable Session below; unknown legacy
            // bytes are deliberately retained rather than guessed from a possibly-colliding runtime
            // Session id, while the atomic Project directory removal keeps recovery progressing.
            this.fileIndex.markReconciliationIncomplete()
          }
          for (const session of scan.sessions) {
            let cleanup: { hasUnsafeResidual: boolean }
            try {
              cleanup = await this.prepareProjectSessionUploadsForTerminalDelete(
                session,
                deletionState === 'legacy-committed'
                  ? (upgraded) => this.repository.saveCommittedProjectSession(upgraded)
                  : undefined,
                options.requireExistingUploadAuthority === true
              )
            } catch (error) {
              if (
                options.requireExistingUploadAuthority &&
                error instanceof OrphanLegacyUploadAuthorityMissingError
              ) {
                this.fileIndex.markReconciliationIncomplete()
                // Sibling Upload work has fully settled before this typed error is surfaced. Commit
                // derived index deletion now so a recovered Version cannot remain visible for a
                // logically deleted Project whose legacy tombstone must be retained.
                await this.fileIndex.softDeleteProject(projectId)
                await this.notifySessionsDeleted(deletedSessionIds)
                return { status: 'orphan-retained', reason: 'missing-upload-authority' }
              }
              throw error
            }
            if (cleanup.hasUnsafeResidual) {
              // Never guess-delete a positively identified replacement. The Project intent can still
              // commit because immutable Version authority exists and the unrelated bytes are kept.
              this.fileIndex.markReconciliationIncomplete()
            }
          }
        }
        if (deletionState === 'legacy-committed') {
          await this.repository.markCommittedProjectSessionsPrepared(projectId)
        }
        // The marked directory rename is the sole authoritative commit. Derived index deletion runs
        // afterward so any failure is replayable from the durable Project intent and tombstone.
        await this.repository.deleteProjectSessions(projectId)
        this.removeProjectSessionMetadata(projectId)
        for (const sessionId of deletedSessionIds) {
          this.validatedBindingTopologies.delete(sessionKey(projectId, sessionId))
        }
        await this.fileIndex.softDeleteProject(projectId)
      } catch (error) {
        try {
          const state = await this.repository.getProjectSessionDeletionState(projectId)
          if (state === 'live' || state === 'absent') {
            this.deletedProjects.delete(projectId)
          }
        } catch {
          // Unknown durable state is treated as committed: retain the in-memory tombstone and intent.
          this.fileIndex.markReconciliationIncomplete()
        }
        throw error
      }

      this.notifyFilesChanged({
        projectId,
        sources: ['artifact', 'upload'],
        kind: 'reset'
      })
      await this.notifySessionsDeleted(deletedSessionIds)
      return { status: 'completed' }
    })
  }

  getProjectSessionDeletionState(projectId: string): Promise<ProjectSessionDeletionState> {
    return this.enqueue('get-project-session-deletion-state', () =>
      this.repository.getProjectSessionDeletionState(projectId)
    )
  }

  markCommittedProjectSessionsPrepared(projectId: string): Promise<void> {
    return this.enqueue('mark-committed-project-sessions-prepared', () =>
      this.repository.markCommittedProjectSessionsPrepared(projectId)
    )
  }

  completeProjectSessionDeletion(projectId: string): Promise<void> {
    return this.enqueue('complete-project-session-deletion', () =>
      this.repository.completeProjectSessionDeletion(projectId)
    )
  }

  listLegacyProjectSessionTombstones(): Promise<string[]> {
    return this.enqueue('list-legacy-project-session-tombstones', () =>
      this.repository.listLegacyProjectSessionTombstones()
    )
  }

  /**
   * Explicitly repairs the global file projection from a complete session scan.
   *
   * Every project is synchronized before the global reconciliation marker can be cleared. A second
   * pass handles rows released by reconciliation. Errors are tracked per session so a transient first
   * failure that succeeds on the final pass does not make the repair IPC report a false failure.
   */
  repairProjectFiles(projectId: string): Promise<void> {
    return this.enqueue('repair-project-files', async () => {
      const scan = await this.repository.loadAllWithDiagnostics()
      if (!scan.isComplete) {
        this.fileIndex.markReconciliationIncomplete()
        this.notifyFilesChanged({
          projectId,
          sources: ['artifact', 'upload'],
          kind: 'reset'
        })
        throw new Error(
          'Project files cannot be repaired until the sessions directory is readable.'
        )
      }

      const syncErrors = new Map<string, unknown>()
      for (const session of scan.result.sessions) {
        try {
          await this.fileIndex.syncSession(session, { force: true })
        } catch (error) {
          syncErrors.set(sessionKey(session.projectId, session.id), error)
        }
      }

      let reconciliationSucceeded = false
      let reconciliationError: unknown
      try {
        await this.fileIndex.reconcileActiveSessions(scan.result.sessions)
        reconciliationSucceeded = true
      } catch (error) {
        reconciliationError = error
      }

      if (reconciliationSucceeded) {
        for (const session of scan.result.sessions) {
          const key = sessionKey(session.projectId, session.id)
          try {
            await this.fileIndex.syncSession(session, { force: true })
            syncErrors.delete(key)
          } catch (error) {
            syncErrors.set(key, error)
          }
        }
      }

      // One reset refreshes overview and all cursor layers after the explicit repair attempt.
      this.notifyFilesChanged({
        projectId,
        sources: ['artifact', 'upload'],
        kind: 'reset'
      })

      if (reconciliationError) throw reconciliationError
      const finalSyncError = syncErrors.values().next().value
      if (finalSyncError) throw finalSyncError
    })
  }

  /**
   * Re-projects one session's file index from what is durable now (its JSON + the finalized Artifact
   * Version catalog) and broadcasts whatever changed. Used after a write that no renderer save follows:
   * the composer's Generate image action finalizes a Version in main only, so without this the Files
   * view would keep showing the projection from before that Version until something else forced a sync.
   *
   * Enqueued like every other coordinator task. A caller that already runs inside the queue (any
   * `runSessionMutation` handler, e.g. the artifact handler wrapping Generate image) must NOT await
   * this: the task would wait for the queue to drain behind its own caller. Start it and let the
   * broadcast tell the window when the projection is ready.
   */
  resyncSessionFiles(projectId: string, sessionId: string): Promise<void> {
    return this.enqueue('resync-session-files', async () => {
      const loaded = await this.repository.loadSessionWithDiagnostics(projectId, sessionId)
      if (loaded.status !== 'found') return
      const changed = await this.fileIndex.syncSession(loaded.session, { force: true })
      if (changed.length > 0) {
        this.notifyFilesChanged({ projectId, sessionId, sources: changed, kind: 'upsert' })
      }
    })
  }

  saveManifest(request: SaveSessionManifestRequest): Promise<void> {
    return this.enqueue('save-manifest', () => this.repository.saveManifest(request))
  }

  /**
   * Deletes one session with reversible index-first ordering.
   *
   * After JSON deletion succeeds, surviving sessions in the project are retried because legacy
   * duplicates may now claim canonical file rows. Their changed sources are broadcast before the
   * deleted-owner event so already loaded renderer pages invalidate in the same operation.
   */
  deleteSession(projectId: string, sessionId: string): Promise<void> {
    return this.enqueue('delete-session', async () => {
      const key = sessionKey(projectId, sessionId)
      this.deletedSessions.add(key)
      let token: ManagedFileSoftDeleteToken | undefined
      let receipt: SessionDeletionReceipt = { kind: 'ordinary', projectId, sessionId }
      let jsonDeleted = false

      try {
        const loadedSession = await this.repository.loadSessionWithDiagnostics(projectId, sessionId)
        if (loadedSession.status === 'unreadable') {
          throw new Error('Cannot delete a Session whose durable JSON is unreadable.')
        }
        let session = loadedSession.status === 'found' ? loadedSession.session : undefined
        if (session && this.uploads) {
          session = await this.prepareSessionUploadsForTerminalDelete(session)
        }
        if (session && this.provenance) {
          receipt = await this.provenance.prepareSessionDeletion(session)
        }
        if (receipt.kind === 'ordinary') {
          token = await this.fileIndex.softDeleteSession(projectId, sessionId)
        }
        await this.repository.deleteSession(projectId, sessionId)
        jsonDeleted = true
        this.removeSessionMetadata(sessionId)
        this.validatedBindingTopologies.delete(key)
        await this.provenance?.completeSessionDeletion(receipt)
      } catch (error) {
        try {
          if (!jsonDeleted) {
            if (receipt.kind === 'retained') {
              await this.provenance?.abortSessionDeletion(receipt)
            }
            if (token) await this.fileIndex.restoreSession(projectId, sessionId, token)
          } else {
            // A missing JSON file plus a deleting origin is an intentional recovery state. Startup
            // reconciliation completes it; reverting to active would expose a dead navigation target.
            this.fileIndex.markReconciliationIncomplete()
          }
        } catch (restoreError) {
          this.fileIndex.markReconciliationIncomplete()
          throw restoreError
        } finally {
          this.deletedSessions.delete(key)
        }
        throw error
      }

      const survivorChanges: Array<{
        sessionId: string
        sources: ProjectFileSource[]
      }> = []
      try {
        const scan = await this.repository.loadAllWithDiagnostics()
        if (scan.isComplete) {
          this.replaceSessionMetadata(scan.result.sessions, true)
          // The deleted session may have owned a canonical row referenced by a surviving legacy
          // session. Retry the project's revision ledgers after the owner is durably gone.
          for (const session of scan.result.sessions) {
            if (session.projectId !== projectId) continue
            const changedSources = await this.fileIndex.syncSession(session).catch(() => undefined)
            if (changedSources?.length) {
              survivorChanges.push({ sessionId: session.id, sources: changedSources })
            }
          }
          // A complete scan is the commit point for clearing the deleted session's incomplete marker
          // and any other stale ledgers that no longer have authoritative JSON.
          await this.fileIndex.reconcileActiveSessions(scan.result.sessions)
        } else {
          this.isSessionMetadataComplete = false
          this.fileIndex.markReconciliationIncomplete()
        }
      } catch {
        this.isSessionMetadataComplete = false
        this.fileIndex.markReconciliationIncomplete()
      }

      for (const change of survivorChanges) {
        this.notifyFilesChanged({
          projectId,
          sessionId: change.sessionId,
          sources: change.sources,
          kind: 'upsert'
        })
      }

      this.notifyFilesChanged({
        projectId,
        sessionId,
        sources: ['artifact', 'upload'],
        kind: receipt.kind === 'retained' ? 'upsert' : 'delete'
      })
      await this.notifySessionsDeleted([sessionId])
    })
  }

  // Rejections are absorbed only by the queue tail, not by the returned task promise. Later mutations
  // therefore continue in order while each caller still receives its own failure.
  // Serialized queue bookkeeping. A save that waits 23 s while writing in 15 ms is waiting on *other*
  // work, and "queuedMs: 23294" names no culprit — so every enqueued operation carries a label and its
  // own wait/run times, and a slow save reports who was ahead of it.
  private readonly queueTrace: { label: string; waitedMs: number; ranMs: number }[] = []
  private queueTraceTotal = 0

  private markQueueTrace(): number {
    return this.queueTraceTotal
  }

  /**
   * The operations that ran — or were still running — between `mark` and now. They are exactly the ones
   * that delayed the caller, because this queue is strictly serial.
   */
  private blockersSince(mark: number): string {
    const recent = this.queueTrace.slice(
      Math.max(0, mark - (this.queueTraceTotal - this.queueTrace.length))
    )
    const named = recent
      .map((entry) => `${entry.label}=${Math.round(entry.ranMs)}ms`)
      .sort(
        (left, right) =>
          Number(/(\d+)ms$/.exec(right)?.[1] ?? 0) - Number(/(\d+)ms$/.exec(left)?.[1] ?? 0)
      )
      .slice(0, 4)
    return named.join(',')
  }

  private enqueue<Result>(label: string, task: () => Promise<Result>): Promise<Result> {
    const requestedAt = Date.now()
    const labeled = async (): Promise<Result> => {
      const startedAt = Date.now()
      try {
        return await task()
      } finally {
        this.queueTrace.push({
          label,
          waitedMs: startedAt - requestedAt,
          ranMs: Date.now() - startedAt
        })
        if (this.queueTrace.length > 64) this.queueTrace.shift()
        this.queueTraceTotal += 1
      }
    }
    const run = this.queue.then(labeled, labeled)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  // Renderer notifications are derived state. They must never change the result of an authoritative
  // JSON/index mutation that has already committed; the next Files request can refresh if delivery fails.
  private notifyFilesChanged(event: ProjectFilesChangedEvent): void {
    try {
      this.onFilesChanged?.(event)
    } catch {
      // A closed window or test sink may reject synchronously after the durable mutation succeeds.
    }
  }

  // Runs only after authoritative Session deletion commits. Cleanup failures are repaired by the next
  // complete catalog reconciliation and never roll back the user-visible deletion.
  private async notifySessionsDeleted(sessionIds: string[]): Promise<void> {
    try {
      await this.sessionDeletionHandlers?.commit(sessionIds)
    } catch {
      // A later complete Session scan retries the projection cleanup from authoritative JSON state.
    }
  }
}

const sessionKey = (projectId: string, sessionId: string): string => `${projectId}:${sessionId}`

export {
  SessionPersistenceCoordinator,
  SessionRuntimeContextMissingError,
  SessionRuntimeContextRevisionConflictError
}
export type {
  PatchSessionRuntimeContextCommand,
  ProjectSessionDeletionResult,
  SessionDeletionHandlers,
  SessionFileIndex,
  SessionMetadata,
  SessionMetadataSnapshot,
  SessionMutationRepository,
  SessionProvenancePersistence
}
