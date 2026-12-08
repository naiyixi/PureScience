import type {
  ToolCallContent,
  ToolCallLocation,
  ToolCallStatus,
  ToolKind
} from '@agentclientprotocol/sdk'
import type { StoreApi } from 'zustand'

import type { ActivePlanProjection } from '../../../shared/session-plan/contract'
import {
  DEFAULT_PERMISSION_PROFILE,
  type PermissionProfileId
} from '../../../shared/permission-profiles'
import {
  INTERRUPTED_SESSION_ERROR,
  materializeSessionConversationGraph,
  sanitizeActivityGroup,
  sanitizePlanHistoryProjections,
  sanitizeToolActivity,
  type PersistedActiveRun,
  type PersistedActivityGroup,
  type PersistedChatMessage,
  type PersistedChatSession,
  type PersistedMessageRole,
  type PersistedMessageStatus,
  type PersistedSessionManifest,
  type PersistedSessionStatus,
  type PersistedToolActivity,
  type PersistedUploadedAttachment
} from '../../../shared/session-persistence'

export type SessionStatus = PersistedSessionStatus
export type ChatMessageRole = PersistedMessageRole
export type ChatMessageStatus = PersistedMessageStatus
export type ChatMessage = PersistedChatMessage & {
  sortIndex?: number
}
export type ActiveRun = PersistedActiveRun
export type ToolActivityStatus = ToolCallStatus
export type ToolActivity = {
  id: string
  kind: 'tool'
  title: string
  activityGroupId?: string
  promptMessageId?: string
  status: ToolActivityStatus
  eventIds: string[]
  sortIndex: number
  providerToolName?: string
  toolKind?: ToolKind
  toolContent?: ToolCallContent[]
  toolLocations?: ToolCallLocation[]
  rawInput?: unknown
  rawOutput?: unknown
  terminalOutput?: string
  terminalExitCode?: number | null
  // Why this activity ended without an answer. Adapters only report the tool call, so a failed turn
  // used to leave a red row that said nothing; the code is localized where it is read and `detail`
  // carries whatever the turn actually said (cancellation reason, provider error text).
  failureReason?: {
    code: 'turn-failed' | 'turn-interrupted' | 'session-reset'
    detail?: string
  }
  createdAt: number
  updatedAt: number
}
export type ChatSession = Omit<
  PersistedChatSession,
  'messages' | 'activities' | 'permissionProfile'
> & {
  permissionProfile?: PermissionProfileId
  messages: ChatMessage[]
  activities?: ToolActivity[]
  activePlanProjection?: ActivePlanProjection
  planHistoryProjections?: ActivePlanProjection[]
  isPending?: boolean
  interrupted?: boolean
  fixLoopActive?: boolean
  compacting?: boolean
  agentStatus?: string
  awaitingFirstAgentOutput?: boolean
  agentPromptInFlight?: boolean
  branchContextResetRequired?: boolean
  specialistSwitchResetRequired?: boolean
  branchSwitchBlocked?: boolean
  conversationGraphSyncBlocked?: boolean
  pendingContextReplayMessageId?: string
}

export type SessionStoreData = {
  sessions: ChatSession[]
  selectedSessionId: string | undefined
  // Per-session last-read timestamp (ms) for the sidebar unread indicator. Renderer-local,
  // persisted to localStorage — deliberately not part of the durable session file.
  lastReadAtBySession: Record<string, number>
}

export type SessionHydrationSelection = {
  sessionId: string | undefined
}

export type ApplyDurableSessionProjectionInput = {
  source: ChatSession
  session: PersistedChatSession
  mode?: 'merge-upload-identities' | 'replace-persisted-if-current'
}

export type SessionPersistenceActions = {
  hydrateSessions: (
    sessions: PersistedChatSession[],
    manifest?: PersistedSessionManifest,
    selection?: SessionHydrationSelection
  ) => void
  upsertPersistedSession: (session: PersistedChatSession) => void
  applyDurableSessionProjection: (input: ApplyDurableSessionProjectionInput) => void
  // Replaces one session with the document that was read back for it (the document tier of the list/document
  // split). It goes through the same conversion hydration uses, so a fetched document satisfies the same
  // invariants as a hydrated one, and the replacement object is unmarked: the session becomes writable again
  // exactly when its content is actually in hand.
  applySessionDocument: (session: PersistedChatSession) => void
}

const externallyHydratedSessions = new WeakSet<ChatSession>()

// Sessions the store holds as list-tier summaries: identity and metadata, but not the active Branch's
// content (messages, conversationGraph, activities). A summary differs from its durable document, so a save
// would happily write the summary over the real one — silently truncating a conversation — which is why the
// saver refuses to write a marked session (forced flushes included).
//
// The mark is keyed by session id, NOT by object identity. It used to be a WeakSet of session objects, and
// that was a real data-loss bug rather than a theoretical one: every store update replaces the object
// (`togglePinned` maps to `{ ...session, pinned: !session.pinned }`), so the first immutable edit produced an
// unmarked object and the saver wrote a document with no messages over the durable one. Measured on a real
// run of the app: pinning a session that had never been opened truncated its transcript to its metadata
// (9 messages -> 0, both the flat list and the conversation graph). The mark is dropped only when that
// session's document has actually been read back into the store (id-keyed, so it also survives the
// replacement).
const summaryOnlySessionIds = new Set<string>()

// Builds the empty in-memory state used by the app and isolated tests.
export const createInitialSessionState = (): SessionStoreData => {
  // A store that starts empty cannot be holding a summary, so the marks are cleared with it. They are keyed
  // by session id now, which means a reset no longer drops them implicitly — and an id left behind would
  // silently refuse the writes of a session that a later hydration (or an imported package) created fresh.
  summaryOnlySessionIds.clear()
  return {
    sessions: [],
    selectedSessionId: undefined,
    lastReadAtBySession: loadLastReadTimestamps()
  }
}

const LAST_READ_STORAGE_KEY = 'purescience.session-last-read.v1'

const loadLastReadTimestamps = (): Record<string, number> => {
  try {
    const raw = window.localStorage.getItem(LAST_READ_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[id] = value
    }
    return out
  } catch {
    return {}
  }
}

export const saveLastReadTimestamps = (timestamps: Record<string, number>): void => {
  try {
    window.localStorage.setItem(LAST_READ_STORAGE_KEY, JSON.stringify(timestamps))
  } catch {
    // storage unavailable — keep the in-memory state only
  }
}

export const stripTransientMessageState = (message: ChatMessage): PersistedChatMessage => {
  const { sortIndex, ...persistedMessage } = message

  void sortIndex

  return persistedMessage
}

// Serializes one in-memory session into the durable per-file projection saved by the main process.
export const toPersistedSession = (session: ChatSession): PersistedChatSession => {
  if (session.conversationGraphSyncBlocked) {
    throw new Error(
      'Session persistence is blocked after conversation graph synchronization failed.'
    )
  }

  const {
    activities,
    activityGroups,
    isPending,
    interrupted,
    fixLoopActive,
    compacting,
    agentStatus,
    awaitingFirstAgentOutput,
    agentPromptInFlight,
    branchContextResetRequired,
    specialistSwitchResetRequired,
    branchSwitchBlocked,
    conversationGraphSyncBlocked,
    pendingContextReplayMessageId,
    activePlanProjection,
    planHistoryProjections,
    runtimeContext,
    messages,
    ...persistedSession
  } = session

  void isPending
  void interrupted
  void fixLoopActive
  void compacting
  void agentStatus
  void awaitingFirstAgentOutput
  void agentPromptInFlight
  void branchContextResetRequired
  void specialistSwitchResetRequired
  void branchSwitchBlocked
  void conversationGraphSyncBlocked
  void pendingContextReplayMessageId
  void activePlanProjection
  void runtimeContext

  const persistedPlanHistory = sanitizePlanHistoryProjections(planHistoryProjections)
  const persistedActivities = activities
    ?.map(sanitizeToolActivity)
    .filter((activity): activity is PersistedToolActivity => !!activity)
  const persistedActivityGroups = activityGroups
    ?.map(sanitizeActivityGroup)
    .filter((group): group is PersistedActivityGroup => !!group)

  return materializeSessionConversationGraph({
    ...persistedSession,
    messages: messages.map(stripTransientMessageState),
    ...(persistedPlanHistory ? { planHistoryProjections: persistedPlanHistory } : {}),
    ...(persistedActivities && persistedActivities.length > 0
      ? { activities: persistedActivities }
      : {}),
    ...(persistedActivityGroups && persistedActivityGroups.length > 0
      ? { activityGroups: persistedActivityGroups }
      : {})
  })
}

// Restores a persisted tool activity into the richer runtime shape the UI derives its rows from.
export const hydrateToolActivity = (activity: PersistedToolActivity): ToolActivity => ({
  ...activity,
  toolKind: activity.toolKind as ToolKind | undefined,
  toolContent: activity.toolContent as ToolCallContent[] | undefined,
  toolLocations: activity.toolLocations as ToolCallLocation[] | undefined
})

// Maps a persisted session (with bounded activities) back into the in-memory chat session shape.
export const hydrateSession = (session: PersistedChatSession): ChatSession => ({
  ...session,
  permissionProfile: session.permissionProfile ?? DEFAULT_PERMISSION_PROFILE,
  activities: session.activities?.map(hydrateToolActivity),
  interrupted: session.error === INTERRUPTED_SESSION_ERROR ? true : undefined
})

const matchesPersistedPlanProjection = (
  projection: ActivePlanProjection | undefined,
  session: PersistedChatSession
): projection is ActivePlanProjection => {
  const runtimeContext = session.runtimeContext
  const plan = runtimeContext?.plan
  return Boolean(
    projection &&
    plan &&
    projection.revision === runtimeContext.revision &&
    projection.artifactId === plan.artifactId &&
    projection.artifactVersionId === plan.artifactVersionId &&
    projection.artifactChecksum === plan.artifactChecksum &&
    projection.approval === plan.approval
  )
}

const withTransientSessionState = (
  session: PersistedChatSession,
  source: ChatSession
): ChatSession => {
  const sourceMessages = new Map(source.messages.map((message) => [message.id, message]))
  const hydrated = hydrateSession(session)
  return {
    ...hydrated,
    messages: hydrated.messages.map((message) => ({
      ...message,
      sortIndex: sourceMessages.get(message.id)?.sortIndex
    })),
    isPending: source.isPending,
    interrupted: source.interrupted,
    fixLoopActive: source.fixLoopActive,
    compacting: source.compacting,
    agentStatus: source.agentStatus,
    awaitingFirstAgentOutput: source.awaitingFirstAgentOutput,
    agentPromptInFlight: source.agentPromptInFlight,
    branchContextResetRequired: source.branchContextResetRequired,
    specialistSwitchResetRequired: source.specialistSwitchResetRequired,
    branchSwitchBlocked: source.branchSwitchBlocked,
    conversationGraphSyncBlocked: source.conversationGraphSyncBlocked,
    pendingContextReplayMessageId: source.pendingContextReplayMessageId
  }
}

const isSameSubmittedUpload = (
  current: PersistedUploadedAttachment,
  submitted: PersistedUploadedAttachment
): boolean =>
  current.id === submitted.id &&
  current.versionId === submitted.versionId &&
  current.sessionId === submitted.sessionId &&
  current.name === submitted.name &&
  current.originalName === submitted.originalName &&
  current.path === submitted.path &&
  current.mimeType === submitted.mimeType &&
  current.size === submitted.size

const mergeDurableUploadProjection = <Message extends PersistedChatMessage>(
  currentMessages: Message[],
  submittedMessages: PersistedChatMessage[],
  durableMessages: PersistedChatMessage[]
): { messages: Message[]; changed: boolean } => {
  const submittedById = new Map(submittedMessages.map((message) => [message.id, message]))
  const durableById = new Map(durableMessages.map((message) => [message.id, message]))
  let changed = false
  const messages = currentMessages.map((message) => {
    const submitted = submittedById.get(message.id)
    const durable = durableById.get(message.id)
    if (!message.uploads || !submitted?.uploads || !durable?.uploads) return message
    const submittedUploads = new Map(submitted.uploads.map((upload) => [upload.id, upload]))
    const durableUploads = new Map(durable.uploads.map((upload) => [upload.id, upload]))
    let uploadsChanged = false
    const uploads = message.uploads.map((upload) => {
      const submittedUpload = submittedUploads.get(upload.id)
      const durableUpload = durableUploads.get(upload.id)
      if (
        !submittedUpload ||
        !durableUpload?.versionId ||
        submittedUpload.versionId ||
        !isSameSubmittedUpload(upload, submittedUpload)
      ) {
        return upload
      }
      uploadsChanged = true
      return durableUpload
    })
    if (!uploadsChanged) return message
    changed = true
    return { ...message, uploads } as Message
  })
  return { messages, changed }
}

export const createSessionPersistenceOwner = <State extends SessionStoreData>(
  set: StoreApi<State>['setState']
): SessionPersistenceActions => ({
  hydrateSessions: (sessions, manifest, selection) => {
    const hydrated = [...sessions]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map(hydrateSession)
    const hasExplicitSelection = selection !== undefined
    const requestedSelection = hasExplicitSelection ? selection.sessionId : manifest?.lastSessionId
    const selectedSessionId = hydrated.some((session) => session.id === requestedSelection)
      ? requestedSelection
      : hasExplicitSelection
        ? undefined
        : hydrated[0]?.id

    set({ sessions: hydrated, selectedSessionId } as Partial<State>)
  },

  applySessionDocument: (session) => {
    const document = hydrateSession(session)
    // The document is in hand, so this session may be written again. With the mark keyed by id, the
    // replacement object does not drop it by construction: it has to be cleared explicitly, or the summary
    // would keep refusing saves for a session whose content is right there in the store.
    markSessionDocumentLoaded(document)
    set((state) => {
      const existing = state.sessions.find((candidate) => candidate.id === session.id)
      // A document that arrives for a session the store no longer holds (deleted meanwhile) is dropped
      // rather than resurrected: deletion is authoritative and the fetch is only a read.
      if (!existing) return {}
      return {
        sessions: state.sessions.map((candidate) =>
          candidate.id === session.id ? document : candidate
        )
      } as Partial<State>
    })
  },

  upsertPersistedSession: (session) => {
    set((state) => {
      const existing = state.sessions.find((candidate) => candidate.id === session.id)
      if (existing && existing.updatedAt > session.updatedAt) {
        if (existing.archivedAt === session.archivedAt) return state
        const withoutPreviousArchive = { ...existing }
        delete withoutPreviousArchive.archivedAt
        const projected: ChatSession = {
          ...withoutPreviousArchive,
          ...(session.archivedAt === undefined ? {} : { archivedAt: session.archivedAt })
        }
        externallyHydratedSessions.add(projected)
        return {
          sessions: state.sessions.map((candidate) =>
            candidate.id === session.id ? projected : candidate
          )
        } as Partial<State>
      }
      if (existing && existing.updatedAt === session.updatedAt) {
        const flat = mergeDurableUploadProjection(
          existing.messages,
          existing.messages,
          session.messages
        )
        const graph = existing.conversationGraph
          ? mergeDurableUploadProjection(
              existing.conversationGraph.messages,
              existing.conversationGraph.messages,
              session.conversationGraph?.messages ?? session.messages
            )
          : undefined
        const archiveChanged = existing.archivedAt !== session.archivedAt
        if (!flat.changed && !graph?.changed && !archiveChanged) return state
        const withoutPreviousArchive = { ...existing }
        delete withoutPreviousArchive.archivedAt
        const projected: ChatSession = {
          ...withoutPreviousArchive,
          ...(session.archivedAt === undefined ? {} : { archivedAt: session.archivedAt }),
          messages: flat.messages,
          ...(graph?.changed
            ? {
                conversationGraph: {
                  ...existing.conversationGraph!,
                  messages: graph.messages
                }
              }
            : {})
        }
        externallyHydratedSessions.add(projected)
        return {
          sessions: state.sessions.map((candidate) =>
            candidate.id === session.id ? projected : candidate
          )
        } as Partial<State>
      }

      const hydratedSession = hydrateSession(session)
      const currentPlanProjection = matchesPersistedPlanProjection(
        existing?.activePlanProjection,
        session
      )
        ? { activePlanProjection: existing.activePlanProjection }
        : {}
      const retainedPlanHistory =
        !hydratedSession.planHistoryProjections && existing?.planHistoryProjections
          ? { planHistoryProjections: existing.planHistoryProjections }
          : {}
      const hydratedWithTransientState = {
        ...hydratedSession,
        ...retainedPlanHistory,
        ...currentPlanProjection
      }
      externallyHydratedSessions.add(hydratedWithTransientState)
      const nextSessions = [
        hydratedWithTransientState,
        ...state.sessions.filter((candidate) => candidate.id !== session.id)
      ].sort((left, right) => right.updatedAt - left.updatedAt)

      return { sessions: nextSessions } as Partial<State>
    })
  },

  applyDurableSessionProjection: ({ source, session, mode = 'merge-upload-identities' }) => {
    // A projection that carries messages is a document, so the session is no longer summary-only and must
    // stop being refused. A projection with none is left alone: it cannot be told apart from a summary, and
    // refusing a write is the safe side of that ambiguity.
    if ((session.messages?.length ?? 0) > 0) markSessionDocumentLoaded(session)
    set((state) => {
      const current = state.sessions.find((candidate) => candidate.id === session.id)
      if (!current) return state

      let projected: ChatSession
      if (current === source && mode === 'replace-persisted-if-current') {
        projected = withTransientSessionState(session, current)
      } else if (current === source) {
        const flat = mergeDurableUploadProjection(
          source.messages,
          source.messages,
          session.messages
        )
        const graph = source.conversationGraph
          ? mergeDurableUploadProjection(
              source.conversationGraph.messages,
              source.conversationGraph.messages,
              session.conversationGraph?.messages ?? session.messages
            )
          : undefined
        if (!flat.changed && !graph?.changed) return state
        projected = withTransientSessionState(session, current)
      } else {
        const flat = mergeDurableUploadProjection(
          current.messages,
          source.messages,
          session.messages
        )
        const graph = current.conversationGraph
          ? mergeDurableUploadProjection(
              current.conversationGraph.messages,
              source.conversationGraph?.messages ?? source.messages,
              session.conversationGraph?.messages ?? session.messages
            )
          : undefined
        if (!flat.changed && !graph?.changed) return state
        projected = {
          ...current,
          messages: flat.messages,
          ...(graph?.changed
            ? {
                conversationGraph: {
                  ...current.conversationGraph!,
                  messages: graph.messages
                }
              }
            : {})
        }
      }

      externallyHydratedSessions.add(projected)
      return {
        sessions: state.sessions.map((candidate) =>
          candidate.id === session.id ? projected : candidate
        )
      } as Partial<State>
    })
  }
})

export const isExternallyHydratedSession = (session: ChatSession): boolean =>
  externallyHydratedSessions.has(session)

// The mark is about a session's identity, so these take the id and nothing else — which is also what makes
// them survive an update that replaces the object.
export const markSummaryOnlySession = (session: Pick<ChatSession, 'id'>): void => {
  summaryOnlySessionIds.add(session.id)
}

// Called when a session's full document has replaced its summary. Keyed by id, this has to be explicit —
// the replacement object is unmarked by construction, but the id it carries must stop being refused.
export const markSessionDocumentLoaded = (session: Pick<ChatSession, 'id'>): void => {
  summaryOnlySessionIds.delete(session.id)
}

export const isSummaryOnlySession = (session: Pick<ChatSession, 'id'>): boolean =>
  summaryOnlySessionIds.has(session.id)
