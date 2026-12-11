import { create } from 'zustand'

import { bumpStoreCommit, setCommitLabel } from '@/lib/perf/render-counter'

import type { AcpContextUsage } from '../../../shared/acp'
import type { PermissionProfileId } from '../../../shared/permission-profiles'
import type { AgentRuntimeId } from '../../../shared/settings'
import type { PersistedChatSession } from '../../../shared/session-persistence'
import type { UpdateSessionArchiveRequest } from '../../../shared/session-persistence'
import { createSessionMessageGraphOwner } from './session-store-message-graph-owner'
import type { SessionMessageGraphActions } from './session-store-message-graph-helpers'
import {
  createSessionRunProjectionOwner,
  type SessionRunProjectionActions
} from './session-store-run-projection-owner'
import { projectDisconnectedSession } from './session-store-run-terminal-helpers'
import {
  createInitialSessionState,
  createSessionPersistenceOwner,
  hydrateSession,
  saveLastReadTimestamps,
  type ChatSession,
  type SessionPersistenceActions,
  type SessionStoreData
} from './session-store-persistence-owner'

export {
  createInitialSessionState,
  isExternallyHydratedSession,
  isSummaryOnlySession,
  markSessionDocumentLoaded,
  markSummaryOnlySession,
  toPersistedSession,
  type ActiveRun,
  type ChatMessage,
  type ChatMessageRole,
  type ChatMessageStatus,
  type ChatSession,
  type SessionHydrationSelection,
  type SessionStatus,
  type ToolActivity,
  type ToolActivityStatus
} from './session-store-persistence-owner'

export type { BranchInNewSessionInput } from './session-store-message-graph-helpers'

type SessionStore = SessionStoreData &
  SessionPersistenceActions &
  SessionMessageGraphActions &
  SessionRunProjectionActions & {
    selectSession: (sessionId: string) => void
    clearSelection: () => void
    labelRuntimeOwner: (
      sessionId: string,
      agentFrameworkId: AgentRuntimeId,
      agentBackendId?: PersistedChatSession['agentBackendId']
    ) => void
    markResumed: (
      sessionId: string,
      agentFrameworkId?: PersistedChatSession['agentFrameworkId'],
      agentBackendId?: PersistedChatSession['agentBackendId']
    ) => void
    markDisconnected: (sessionId: string, reason?: string) => void
    setBranchSwitchBlocked: (sessionId: string, blocked: boolean) => void
    clearBranchContextReset: (sessionId: string) => void
    markSpecialistSwitchResetRequired: (sessionId: string) => void
    clearSpecialistSwitchResetRequired: (sessionId: string) => void
    setPermissionPending: (sessionId: string) => void
    clearPermissionPending: (sessionId: string) => void
    setContextUsage: (sessionId: string, contextUsage: AcpContextUsage | undefined) => void
    setPermissionProfile: (sessionId: string, profile: PermissionProfileId) => void
    // Persists the per-session auto-review toggle. true = on; false = off (default).
    // Delegation switch (per-session): when off, delegate_tasks is refused fail-closed.
    setDelegationEnabled: (sessionId: string, enabled: boolean) => void
    setAutoReviewEnabled: (sessionId: string, enabled: boolean) => void
    // Sets the per-session enabled compute hosts (single-select, stored as array for extensibility).
    setEnabledComputeHosts: (sessionId: string, providerIds: string[]) => void
    // Updates the persisted specialist UUID for an existing session after reconfigure succeeds.
    // Passing undefined clears the binding (Main Agent). Persistence only stores the UUID.
    setSessionSpecialistId: (sessionId: string, specialistId: string | undefined) => void
    // Toggles whether a conversation is pinned to the top section of the sidebar.
    togglePinned: (sessionId: string) => void
    updateSessionArchive: (request: UpdateSessionArchiveRequest) => Promise<ChatSession>
    // Sets or clears the per-session fix loop active flag. When true, the composer send button is
    // disabled for this session; when false (loop ended or cancelled), send is re-enabled.
    setFixLoopActive: (sessionId: string, active: boolean) => void
    renameSession: (sessionId: string, title: string) => void
    setSessionDescription: (sessionId: string, description: string) => void
    deleteSession: (sessionId: string) => void
    removeSessionsForProject: (projectId: string) => void
    // Marks a session read (now) and persists the timestamp for the sidebar unread indicator.
    markSessionRead: (sessionId: string) => void
  }

// Counts the user turns that come after a message, read on demand instead of being pushed down as a
// transcript prop. The destructive-resend warning keys off turns, not raw messages, and it is only ever
// needed at the moment the user confirms an edit — computing it then keeps a per-turn number out of
// every row's props (docs/plan-2026-11-05-transcript-render-architecture.md §5.1).
export const countUserTurnsAfter = (sessionId: string | undefined, messageId: string): number => {
  if (!sessionId) return 0
  const session = useSessionStore
    .getState()
    .sessions.find((candidate) => candidate.id === sessionId)
  if (!session) return 0
  const index = session.messages.findIndex((message) => message.id === messageId)
  if (index < 0) return 0
  return session.messages.slice(index + 1).filter((message) => message.role === 'user').length
}

// Stores all transient workspace conversation state for the renderer process.
export const useSessionStore = create<SessionStore>((rawSet, get) => {
  // Every write bumps a perf commit counter (no-op unless a perf spec installed the bucket). Row renders
  // record which commit was current, which separates "one write invalidated the transcript" from "renders
  // with no write behind them at all".
  const set = ((...args: Parameters<typeof rawSet>): ReturnType<typeof rawSet> => {
    // Count a commit only when the store state actually changed identity. Setters that return the current
    // state for a no-op (setContextUsage does) do not wake subscribers, so counting the call would inflate
    // the number this perf run is trying to explain.
    const previous = get()
    const result = rawSet(...args)
    if (!Object.is(get(), previous)) bumpStoreCommit()
    return result
  }) as typeof rawSet

  return {
    ...createInitialSessionState(),

    // Selects only existing sessions so deleted ids cannot remain active.
    selectSession: (sessionId) => {
      if (!get().sessions.some((session) => session.id === sessionId)) return

      set({ selectedSessionId: sessionId })
      get().markSessionRead(sessionId)
    },

    // Marks a session read (now) and persists the timestamp for the sidebar unread indicator.
    markSessionRead: (sessionId) => {
      const current = get().lastReadAtBySession[sessionId]
      const now = Date.now()
      if (current !== undefined && current >= now) return
      set({ lastReadAtBySession: { ...get().lastReadAtBySession, [sessionId]: now } })
      saveLastReadTimestamps(get().lastReadAtBySession)
    },

    // Clears visible conversation selection without deleting session history.
    clearSelection: () => {
      set({ selectedSessionId: undefined })
    },

    ...createSessionMessageGraphOwner<SessionStore>(set, get),
    ...createSessionPersistenceOwner<SessionStore>(set),

    ...createSessionRunProjectionOwner<SessionStore>(set, get),

    // Records who actually served the last turn. The session is created from the settings selector, which
    // cannot express the built-in runtime, so a PureBio session used to keep `claude-code` on its face and
    // in the usage panel. Only the two identity fields move: status/error belong to the run projection.
    labelRuntimeOwner: (sessionId, agentFrameworkId, agentBackendId) => {
      set((state) => {
        const session = state.sessions.find((item) => item.id === sessionId)
        if (!session) return state
        if (
          session.agentFrameworkId === agentFrameworkId &&
          (agentBackendId === undefined || session.agentBackendId === agentBackendId)
        ) {
          return state
        }
        // 会话标签是一半，另一半是**这一轮所在的 Runtime Segment**：用量脚注读的是 segment，不是会话。
        // 注意目标不是「最新的那个 segment」而是「这一轮消息真正指向的那个」：归属是在收尾时才知道的，
        // 收尾前投影已经按会话旧身份建过一条段，消息挂在那条上；再往末尾追加一条只会变成没人引用的孤儿。
        const relabelGraph = (
          graph: NonNullable<ChatSession['conversationGraph']>
        ): NonNullable<ChatSession['conversationGraph']> => {
          const segments = graph.runtimeSegments
          if (segments.length === 0) return graph
          const referenced = new Set(
            graph.messages
              .map((message) => message.runtimeSegmentId)
              .filter((id): id is string => Boolean(id))
          )
          const newestMessageSegmentId = [...graph.messages]
            .reverse()
            .map((message) => message.runtimeSegmentId)
            .find((id): id is string => Boolean(id) && segments.some((segment) => segment.id === id))
          const fallback = [...segments].sort((left, right) => right.startedAt - left.startedAt)[0]
          const targetId = newestMessageSegmentId ?? fallback.id
          const orphans = segments.filter(
            (segment) => segment.id !== targetId && !referenced.has(segment.id)
          )
          const orphanIds = new Set(orphans.map((segment) => segment.id))
          return {
            ...graph,
            runtimeSegments: segments
              .filter((segment) => !orphanIds.has(segment.id))
              .map((segment) =>
                segment.id === targetId
                  ? {
                      ...segment,
                      frameworkId: agentFrameworkId,
                      ...(agentBackendId === undefined ? {} : { backendId: agentBackendId }),
                      // 被折回的那条段可能已经被孤儿段收过尾，这里一并解开，避免出现「已结束还在服务」。
                      ...(orphanIds.size > 0 ? { endedAt: undefined } : {})
                    }
                  : segment
              )
          }
        }

        return {
          sessions: state.sessions.map((item) =>
            item.id === sessionId
              ? {
                  ...item,
                  agentFrameworkId,
                  agentBackendId: agentBackendId ?? item.agentBackendId,
                  ...(item.conversationGraph
                    ? { conversationGraph: relabelGraph(item.conversationGraph) }
                    : {})
                }
              : item
          )
        }
      })
    },

    // Clears the interrupted/error state after a successful resume so the composer is usable again.
    markResumed: (sessionId, agentFrameworkId, agentBackendId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                status: 'idle',
                error: undefined,
                errorReportable: undefined,
                interrupted: undefined,
                agentFrameworkId: agentFrameworkId ?? session.agentFrameworkId,
                agentBackendId: agentBackendId ?? session.agentBackendId,
                compacting: undefined,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Flags a session dropped by a live connection loss so the Resume banner appears; like failRun it
    // settles any half-streamed message/open tool so nothing hangs in a perpetually-running state.
    markDisconnected: (sessionId, reason) => {
      // Preserve the specific failure cause (e.g. "Connection timeout") when the caller has one,
      // while keeping the Resume affordance. Fall back to a generic message otherwise.
      const trimmedReason = reason?.trim()
      const error = trimmedReason
        ? `${trimmedReason} — Resume to reconnect and continue.`
        : 'Connection lost — Resume to reconnect and continue.'
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? projectDisconnectedSession(session, error) : session
        )
      }))
    },

    setBranchSwitchBlocked: (sessionId, blocked) => {
      // Returning early matters: an unconditional set() allocates a new state object even when the flag is
      // already right, and every allocation wakes every store subscriber — this flag is written on each
      // edit-availability change, so no-op writes used to dominate the commit count.
      const session = get().sessions.find((candidate) => candidate.id === sessionId)
      if (!session || Boolean(session.branchSwitchBlocked) === blocked) return
      set((state) => ({
        sessions: state.sessions.map((candidate) =>
          candidate.id === sessionId
            ? { ...candidate, branchSwitchBlocked: blocked || undefined }
            : candidate
        )
      }))
    },

    clearBranchContextReset: (sessionId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, branchContextResetRequired: undefined } : session
        )
      }))
    },

    // Marks that a specialist switch replaced the live agent session; the next send replays history
    // into the fresh session so the new specialist keeps conversation continuity. Distinct from
    // branchContextResetRequired because it must NOT shut down the notebook kernel.
    markSpecialistSwitchResetRequired: (sessionId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, specialistSwitchResetRequired: true } : session
        )
      }))
    },

    clearSpecialistSwitchResetRequired: (sessionId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? { ...session, specialistSwitchResetRequired: undefined }
            : session
        )
      }))
    },

    // Marks a session as blocked on a user permission decision.
    setPermissionPending: (sessionId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                status: 'waiting-permission',
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Restores a permission-blocked session to running or idle state.
    clearPermissionPending: (sessionId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                status: session.activeRun ? 'running' : 'idle',
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Stores the approval posture with the conversation so resumes and provider switches reapply it.
    setPermissionProfile: (sessionId, profile) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                permissionProfile: profile,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Persists the per-session auto-review toggle so finishRun can skip a review when disabled.
    setDelegationEnabled: (sessionId, enabled) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                delegationEnabled: enabled,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    setAutoReviewEnabled: (sessionId, enabled) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                autoReviewEnabled: enabled,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    setContextUsage: (sessionId, contextUsage) => {
      set((state) => {
        const session = state.sessions.find((candidate) => candidate.id === sessionId)
        if (!session || JSON.stringify(session.contextUsage) === JSON.stringify(contextUsage)) {
          return state
        }

        return {
          sessions: state.sessions.map((candidate) =>
            candidate.id === sessionId ? { ...candidate, contextUsage } : candidate
          )
        }
      })
    },

    setEnabledComputeHosts: (sessionId, providerIds) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                enabledComputeHosts: providerIds.length > 0 ? providerIds : undefined,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Updates the persisted specialist UUID for an existing session (called after reconfigure succeeds).
    // Passing undefined clears the binding (Main Agent). Session persistence stores only the UUID.
    setSessionSpecialistId: (sessionId, specialistId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                specialistId: specialistId ?? undefined,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Flips the pinned flag so the sidebar can float the conversation into its pinned section. The flag
    // is persisted via the durable projection, but updatedAt is deliberately left untouched so pinning
    // never disturbs the "last active" ordering within a section.
    togglePinned: (sessionId) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, pinned: !session.pinned } : session
        )
      }))
    },

    updateSessionArchive: async (request) => {
      const persisted = await window.api.sessions.updateArchive(request)
      let updated: ChatSession | undefined

      set((state) => {
        const existing = state.sessions.find((session) => session.id === persisted.id)
        if (existing) {
          const withoutPreviousArchive = { ...existing }
          delete withoutPreviousArchive.archivedAt
          updated =
            persisted.archivedAt === undefined
              ? withoutPreviousArchive
              : { ...withoutPreviousArchive, archivedAt: persisted.archivedAt }
        } else {
          updated = hydrateSession(persisted)
        }
        return {
          sessions: state.sessions.map((session) =>
            session.id === persisted.id ? updated! : session
          )
        }
      })

      return updated ?? hydrateSession(persisted)
    },

    // Sets or clears the per-session fix loop active flag. The flag is transient (never persisted)
    // and gates canSendMessage in WorkspacePage: true blocks send for the duration of the fix loop.
    setFixLoopActive: (sessionId, active) => {
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                fixLoopActive: active,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Renames a session while ignoring blank titles.
    renameSession: (sessionId, title) => {
      const trimmedTitle = title.trim()

      if (!trimmedTitle) return

      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                title: trimmedTitle,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Updates a session's summary description (blank clears it).
    setSessionDescription: (sessionId, description) => {
      const trimmed = description.trim()

      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                description: trimmed.length > 0 ? trimmed : undefined,
                updatedAt: Date.now()
              }
            : session
        )
      }))
    },

    // Removes a session and falls selection back to the next session within the same project.
    deleteSession: (sessionId) => {
      set((state) => {
        const deletedSession = state.sessions.find((session) => session.id === sessionId)
        if (!deletedSession) return state

        const sessions = state.sessions.filter((session) => session.id !== sessionId)

        if (state.selectedSessionId !== sessionId) {
          return {
            sessions,
            selectedSessionId: state.selectedSessionId
          }
        }

        // Fall back within the deleted session's own project. `sessions` is newest-first, so this picks the
        // most recent sibling. Using the global sessions[0] could select another project's conversation,
        // which the project-scoped workspace then filters out — leaving a blank center panel.
        const fallbackSession = deletedSession
          ? sessions.find((session) => session.projectId === deletedSession.projectId)
          : undefined

        return {
          sessions,
          selectedSessionId: fallbackSession?.id
        }
      })
    },

    // Drops every session belonging to a deleted project; the persistence bridge removes their files.
    removeSessionsForProject: (projectId) => {
      set((state) => {
        const sessions = state.sessions.filter((session) => session.projectId !== projectId)
        if (sessions.length === state.sessions.length) return state

        const selectedRemoved = !sessions.some((session) => session.id === state.selectedSessionId)

        return {
          sessions,
          selectedSessionId: selectedRemoved ? sessions[0]?.id : state.selectedSessionId
        }
      })
    }
  }
})

// Perf attribution only: bracket every store action so a commit can be traced to the action that caused it.
// No-op in production (setCommitLabel only records while a perf spec installed the bucket).
{
  const state = useSessionStore.getState() as unknown as Record<string, unknown>
  for (const [key, value] of Object.entries(state)) {
    if (typeof value !== 'function') continue
    const original = value as (...args: unknown[]) => unknown
    state[key] = (...args: unknown[]) => {
      setCommitLabel(key)
      try {
        return original(...args)
      } finally {
        setCommitLabel(null)
      }
    }
  }
}
