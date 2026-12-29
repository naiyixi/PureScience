import {
  Archive,
  CircleAlert,
  Clock,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  FileUp,
  X
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useEffect, useMemo, useState } from 'react'

import { formatRelativeTime } from '@/lib/format-relative-time'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { SessionPackageImportDialog } from '@/components/session-package/SessionPackageImportDialog'
import { useNavigationStore } from '@/stores/navigation-store'
import type { ChatSession } from '@/stores/session-store'
import type { PersistedChatSession } from '../../../../shared/session-persistence'
import { useSessionStore } from '@/stores/session-store'
import { isProjectLoadErrorKey, useProjectStore } from '@/stores/project-store'
import { useArchiveUndoStore } from '@/stores/archive-undo-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useUpdateStore } from '@/stores/update-store'
import { GLOBAL_SEARCH_OPEN_EVENT } from '@/lib/app-events'
import { LanguageToggleButton } from '@/components/LanguageToggleButton'
import { NetworkStatusIndicator } from '@/components/NetworkStatusIndicator'
import { ThemePreferenceMenu } from '@/components/ThemeControls'
import { NotificationBell } from '@/components/NotificationBell'
import { UpdateCapsule } from '@/components/UpdateCapsule'
import { APP } from '../../../../shared/app-config'
import type { Project, ProjectDeletionOutcome } from '../../../../shared/projects'
import { formatBytes } from '../../../../shared/update'
import type { EnvironmentCheckItem, EnvironmentCheckResult } from '../../../../shared/settings'
import { getEnvironmentRepairPanel } from '../settings/settings-navigation'

import { DeleteProjectDialog } from './DeleteProjectDialog'
import { ProjectFormDialog } from './ProjectFormDialog'

const RECENT_SESSION_LIMIT = 10

type ProjectSummary = {
  project: Project
  sessionCount: number
  lastActivityAt: number
}

type ProjectFormState = { mode: 'create' } | { mode: 'edit'; projectId: string }

// How the Home project list is ordered. 'activity' is the historic default (most recent activity
// first); the two name orders are what the reference home list offers as its sort choices.
type ProjectSort = 'activity' | 'name-asc' | 'name-desc'

type HomePageProps = {
  canDeleteProjects: boolean
  hasCompleteSessionCatalog: boolean
}

// Optional warnings (currently Python and reduced key protection) never create a Home alert. Only a
// failed check that blocks the core flow asks an existing user to revisit environment setup.
const getRequiredEnvironmentFailures = (
  environment: EnvironmentCheckResult | undefined
): EnvironmentCheckItem[] => environment?.checks.filter((check) => check.status === 'failed') ?? []

// Returns a one-line preview for a session row: the auto-generated description when
// present, otherwise the first user prompt (kept as a fallback for older sessions).
const getSessionPreview = (session: ChatSession): string => {
  if (session.description) return session.description
  return (
    session.messages
      .find((message) => message.role === 'user')
      ?.content.replace(/\s+/g, ' ')
      .trim() ?? ''
  )
}

const sectionHeadingClassName =
  'mb-2.5 flex items-center gap-2 text-[15px] font-semibold leading-5 tracking-[-0.01em] text-foreground'

const listCardClassName =
  'flex flex-col gap-1 rounded-xl border border-border bg-card p-2 shadow-card'

// A tall project/session list scrolls inside its card instead of pushing content off an unscrollable
// page: the app shell fixes the viewport, so overflow must live on the list itself.
const scrollableListClassName = 'max-h-[55vh] overflow-y-auto overscroll-contain'

const rowClassName =
  'group relative flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm leading-relaxed transition-colors duration-200 ease-out hover:bg-surface-control-hover'

const rowActionClassName =
  'relative z-10 shrink-0 rounded p-0.5 text-text-300 opacity-100 transition-[opacity,color,background-color] duration-150 ease-out hover:bg-bg-400 hover:text-text-000 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 data-[state=open]:opacity-100'

const menuContentClassName =
  'z-modal min-w-[9rem] rounded-xl border-[0.5px] border-border-200 bg-bg-000 p-1.5 shadow-menu'

const menuItemClassName =
  'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-text-100 transition-colors duration-150 ease-out outline-none data-[highlighted]:bg-bg-200 data-[highlighted]:text-text-000'

const menuDangerItemClassName =
  'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-danger-000 transition-colors duration-150 ease-out outline-none data-[highlighted]:bg-danger-900 data-[disabled]:pointer-events-none data-[disabled]:opacity-50'

// File-type chip (MD / DOCX / CSV …) rendered next to a project row, mirroring the reference
// home surface. Decorative: the chip text is the uppercase extension itself (no dictionary key).
const fileKindChipClassName =
  'rounded-[5px] border border-border-200/70 bg-bg-200 px-1 py-px font-mono text-xs font-medium leading-3 text-text-200'

// Derives the up-to-N most recent distinct file types from a project file page (newest first).

// Landing screen: pick a project or jump back into a recent session.
const HomePage = ({
  canDeleteProjects,
  hasCompleteSessionCatalog
}: HomePageProps): React.JSX.Element => {
  const { t, lang } = useLanguage()
  const projects = useProjectStore((state) => state.projects)
  const projectsLoaded = useProjectStore((state) => state.isLoaded)
  const loadError = useProjectStore((state) => state.loadError)
  const createProject = useProjectStore((state) => state.createProject)
  const updateProject = useProjectStore((state) => state.updateProject)
  const updateProjectArchive = useProjectStore((state) => state.updateProjectArchive)
  const deleteProject = useProjectStore((state) => state.deleteProject)
  const sessions = useSessionStore((state) => state.sessions)
  const enqueueProjectArchive = useArchiveUndoStore((state) => state.enqueueProject)
  const openProject = useNavigationStore((state) => state.openProject)
  const openSession = useNavigationStore((state) => state.openSession)
  const pendingProjectCreation = useNavigationStore((state) => state.pendingProjectCreation)
  const consumeProjectCreation = useNavigationStore((state) => state.consumeProjectCreation)
  const openSettings = useSettingsStore((state) => state.openSettings)
  const environmentCheck = useSettingsStore((state) => state.environmentCheck)
  const openSettingsToPanel = useSettingsStore((state) => state.openSettingsToPanel)
  // App version shown next to the wordmark (replaces the old untranslated Beta label; the number
  // itself needs no dictionary key). Falls back to hiding when the update store has no version yet.
  const appVersion = useUpdateStore((state) => state.appInfo?.version ?? state.status.current)
  const requiredEnvironmentFailures = getRequiredEnvironmentFailures(environmentCheck)
  const environmentRepairPanel = getEnvironmentRepairPanel(requiredEnvironmentFailures)

  const [formState, setFormState] = useState<ProjectFormState | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [descriptionDraft, setDescriptionDraft] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | undefined>(undefined)
  const [projectToDelete, setProjectToDelete] = useState<Project | undefined>(undefined)
  // The package import dialog is opened per project: a package never picks its own destination.
  const [importTarget, setImportTarget] = useState<Project | undefined>(undefined)
  // Importing needs the desktop channels. Where they are absent (the web surface), the entry is not
  // painted at all rather than painted dead.
  const canImportPackages =
    typeof (window.api?.sessions as { previewPackage?: unknown } | undefined)?.previewPackage ===
    'function'
  const [isDeletingProject, setIsDeletingProject] = useState(false)
  const [deleteProjectError, setDeleteProjectError] = useState<string | undefined>(undefined)
  // What the last completed deletion removed from this machine. The deletion measured it on its way out, so
  // the user reads a figure the action itself produced instead of a promise that something happened.
  const [deletedProjectNotice, setDeletedProjectNotice] = useState<
    { name: string; outcome: ProjectDeletionOutcome } | undefined
  >(undefined)
  const [archivingProjectIds, setArchivingProjectIds] = useState<Set<string>>(() => new Set())
  const [archiveProjectError, setArchiveProjectError] = useState<string | undefined>(undefined)
  // projectId -> up-to-N distinct file-type chips (MD/DOCX/…) from the project Files catalog.
  const [projectFileKinds, setProjectFileKinds] = useState<Record<string, string[]>>({})
  // Home project list narrowing: a text filter over name/description and an order over the same
  // rows already in memory. View-only — nothing here reaches a store. Measured 2026-12-29 against
  // the reference home list (in-page filter + sort; ours had neither), UI de-AI P2 follow-up.
  const [projectQuery, setProjectQuery] = useState('')
  const [projectSort, setProjectSort] = useState<ProjectSort>('activity')

  const activeProjects = useMemo(
    () => projects.filter((project) => project.archivedAt === undefined),
    [projects]
  )
  const activeProjectIds = useMemo(
    () => new Set(activeProjects.map((project) => project.id)),
    [activeProjects]
  )

  // Non-pending sessions only; pending ones have no durable project yet.
  const persistedSessions = useMemo(
    () =>
      sessions.filter(
        (session) =>
          !session.isPending &&
          session.archivedAt === undefined &&
          activeProjectIds.has(session.projectId)
      ),
    [activeProjectIds, sessions]
  )

  // Per-project session counts and last activity, ordered by most recent activity.
  const projectSummaries = useMemo<ProjectSummary[]>(() => {
    const summaries = activeProjects.map((project) => {
      const projectSessions = persistedSessions.filter(
        (session) => session.projectId === project.id
      )
      const lastActivityAt = projectSessions.reduce(
        (latest, session) => Math.max(latest, session.updatedAt),
        project.updatedAt
      )

      return { project, sessionCount: projectSessions.length, lastActivityAt }
    })

    return summaries.sort((left, right) => right.lastActivityAt - left.lastActivityAt)
  }, [activeProjects, persistedSessions])

  const normalizedProjectQuery = projectQuery.trim().toLowerCase()
  // The rows the Projects card actually paints: filtered by name/description, then ordered. The
  // default order stays the activity order computed above, so nothing changes for anyone who does
  // not touch the controls.
  const visibleProjectSummaries = useMemo<ProjectSummary[]>(() => {
    const matched = normalizedProjectQuery
      ? projectSummaries.filter(
          ({ project }) =>
            project.name.toLowerCase().includes(normalizedProjectQuery) ||
            project.description.toLowerCase().includes(normalizedProjectQuery)
        )
      : projectSummaries

    if (projectSort === 'activity') return matched

    const direction = projectSort === 'name-asc' ? 1 : -1
    // Sort a copy: projectSummaries itself is reused (identity is a memo dependency elsewhere).
    return [...matched].sort(
      (left, right) =>
        direction *
        left.project.name.localeCompare(right.project.name, lang, { sensitivity: 'base' })
    )
  }, [lang, normalizedProjectQuery, projectSort, projectSummaries])

  const recentSessions = useMemo(
    () =>
      [...persistedSessions]
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, RECENT_SESSION_LIMIT),
    [persistedSessions]
  )

  const deleteTargetSessionCount = useMemo(
    () =>
      projectToDelete
        ? persistedSessions.filter((session) => session.projectId === projectToDelete.id).length
        : 0,
    [persistedSessions, projectToDelete]
  )

  const openCreateDialog = (): void => {
    setFormState({ mode: 'create' })
    setNameDraft('')
    setDescriptionDraft('')
    setFormError(undefined)
  }

  useEffect(() => {
    if (!pendingProjectCreation) return
    queueMicrotask(() => {
      setFormState({ mode: 'create' })
      setNameDraft('')
      setDescriptionDraft('')
      setFormError(undefined)
      consumeProjectCreation()
    })
  }, [consumeProjectCreation, pendingProjectCreation])

  // Per-project file-type chips: one batched read of the Files catalog for every visible project.
  // Absent (web build without the preload bridge, or a project with no files) renders no chips.
  useEffect(() => {
    const listKinds = window.api?.projectFiles?.listKinds
    if (!listKinds || activeProjects.length === 0) return
    let cancelled = false
    void Promise.resolve(listKinds({ projectIds: activeProjects.map((project) => project.id) }))
      .then((summaries) => {
        if (cancelled) return
        const next: Record<string, string[]> = {}
        for (const summary of summaries) {
          if (summary.kinds.length > 0) next[summary.projectId] = summary.kinds
        }
        setProjectFileKinds(next)
      })
      .catch(() => {
        // Chips are decoration: a failed read leaves the previous set rather than failing the page.
      })
    return () => {
      cancelled = true
    }
  }, [activeProjects])

  const openEditDialog = (project: Project): void => {
    setFormState({ mode: 'edit', projectId: project.id })
    setNameDraft(project.name)
    setDescriptionDraft(project.description)
    setFormError(undefined)
  }

  const openDeleteDialog = (project: Project): void => {
    if (!canDeleteProjects) return

    setDeleteProjectError(undefined)
    setProjectToDelete(project)
  }

  const closeDeleteDialog = (): void => {
    if (isDeletingProject) return

    setProjectToDelete(undefined)
    setDeleteProjectError(undefined)
  }

  const canArchiveProject = (project: Project): boolean =>
    hasCompleteSessionCatalog &&
    canDeleteProjects &&
    project.archivedAt === undefined &&
    !sessions.some(
      (session) =>
        session.projectId === project.id &&
        (session.status === 'running' ||
          session.status === 'waiting-permission' ||
          session.status === 'waiting-plan-approval')
    )

  const archiveProject = (project: Project): void => {
    if (!canArchiveProject(project) || archivingProjectIds.has(project.id)) return

    setArchivingProjectIds((current) => new Set(current).add(project.id))
    setArchiveProjectError(undefined)
    void updateProjectArchive({ id: project.id, archived: true, expectedArchivedAt: null })
      .then((archived) => enqueueProjectArchive(archived))
      .catch((error: unknown) =>
        setArchiveProjectError(
          error instanceof Error ? error.message : t('home.couldNotArchiveProject')
        )
      )
      .finally(() => {
        setArchivingProjectIds((current) => {
          const next = new Set(current)
          next.delete(project.id)
          return next
        })
      })
  }

  const closeFormDialog = (): void => {
    if (isSubmitting) return

    setFormState(null)
  }

  // Creates or renames a project. On create, navigate into the new (empty) workspace. Failures keep the
  // dialog open with an inline message instead of an unhandled rejection.
  const confirmForm = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()

    const name = nameDraft.trim()

    if (!formState || !name || isSubmitting) return

    const description = descriptionDraft.trim()
    const isCreate = formState.mode === 'create'

    setIsSubmitting(true)
    setFormError(undefined)

    const request = isCreate
      ? createProject({ name, description })
      : updateProject({ id: formState.projectId, name, description })

    void request
      .then((project) => {
        if (!project) return

        setFormState(null)

        if (isCreate) openProject(project.id, 'user')
      })
      .catch((error: unknown) => {
        setFormError(error instanceof Error ? error.message : t('home.couldNotSaveProject'))
      })
      .finally(() => {
        setIsSubmitting(false)
      })
  }

  // Main coordinates durable project/session/index cleanup; renderer state changes only after it succeeds.
  const confirmDeleteProject = (): void => {
    if (!canDeleteProjects || !projectToDelete || isDeletingProject) return

    const projectId = projectToDelete.id
    const projectName = projectToDelete.name

    // Deletion is an explicit user takeover even though it does not immediately navigate. Advance
    // the navigation revision before the async mutation so deferred startup intents cannot reopen a
    // conversation after the post-delete view has settled.
    useNavigationStore.getState().recordUserNavigation()
    setIsDeletingProject(true)
    setDeleteProjectError(undefined)

    void deleteProject(projectId)
      .then((outcome) => {
        useSessionStore.getState().removeSessionsForProject(projectId)
        setDeletedProjectNotice({ name: projectName, outcome })
        setProjectToDelete(undefined)
      })
      .catch((error: unknown) => {
        // Durable deletion failed; keep the target and in-memory sessions visible so the user can
        // inspect the failure and retry or cancel explicitly.
        setDeleteProjectError(
          error instanceof Error ? error.message : t('home.couldNotDeleteProject')
        )
      })
      .finally(() => {
        setIsDeletingProject(false)
      })
  }

  const formTitle = formState?.mode === 'edit' ? t('home.editProject') : t('home.newProject')
  const formDescription =
    formState?.mode === 'edit' ? t('home.renameProjectHint') : t('home.createProjectHint')
  const formSubmitLabel =
    formState?.mode === 'edit' ? t('home.saveChanges') : t('home.createProject')

  return (
    <main className="h-svh overflow-y-auto overscroll-contain bg-background text-foreground">
      <div className="mx-auto max-w-[980px] px-6 py-9 pb-14 sm:px-8 sm:py-9 sm:pb-14">
        <header className="flex items-start justify-between gap-3">
          <div>
            <a
              href={APP.links.website}
              target="_blank"
              rel="noreferrer"
              className="font-sans text-[22px] font-semibold leading-7 tracking-[-0.02em] text-foreground transition-colors duration-200 ease-out hover:text-text-100"
            >
              {APP.name}
            </a>
            {appVersion ? (
              <div data-slot="app-version" className="mt-2 text-xs text-muted-foreground">
                v{appVersion}
              </div>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            <button
              type="button"
              aria-label={t('home.searchSessionsAndArtifacts')}
              onClick={() => window.dispatchEvent(new Event(GLOBAL_SEARCH_OPEN_EVENT))}
              className="group inline-flex h-9 w-48 items-center gap-2 rounded-xl border border-border bg-card px-3.5 text-xs text-muted-foreground shadow-sm transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-px hover:border-border-300 hover:text-foreground/60 hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:w-72"
            >
              <Search className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left">
                {t('home.searchSessionsAndArtifacts')}
              </span>
              <kbd className="hidden shrink-0 items-center gap-0.5 rounded-md border border-border bg-bg-200 px-1.5 font-mono text-xs text-foreground sm:inline-flex">
                ⌘K
              </kbd>
            </button>
            <UpdateCapsule />
            {requiredEnvironmentFailures.length > 0 && environmentRepairPanel ? (
              <button
                type="button"
                data-slot="environment-attention"
                onClick={() => openSettingsToPanel(environmentRepairPanel)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-danger-000/25 bg-danger-900 px-3 text-xs font-medium text-danger-000 transition-colors duration-200 ease-out hover:border-danger-000/55 hover:bg-danger-900/80"
                aria-label={t('home.openEnvironmentRepair')}
              >
                <CircleAlert className="size-3.5" strokeWidth={2} aria-hidden="true" />
                <span className="hidden sm:inline">
                  {requiredEnvironmentFailures.length === 1
                    ? t('home.envAttentionOne').replace(
                        '{label}',
                        requiredEnvironmentFailures[0].label
                      )
                    : t('home.envAttentionMany').replace(
                        '{n}',
                        String(requiredEnvironmentFailures.length)
                      )}
                </span>
                <span className="sm:hidden">{t('home.environment')}</span>
              </button>
            ) : null}
            <NetworkStatusIndicator variant="pill" />
            <span className="hidden sm:inline-flex">
              <LanguageToggleButton />
            </span>
            <ThemePreferenceMenu />
            <NotificationBell />
            <button
              type="button"
              aria-label={t('home.modelSettings')}
              onClick={openSettings}
              className="inline-flex size-9 items-center justify-center rounded-xl text-muted-foreground transition-colors duration-200 ease-out hover:bg-bg-200 hover:text-foreground"
            >
              <Settings className="size-4" strokeWidth={2} aria-hidden="true" />
            </button>
            {/* Account button hidden for now; restore when the account flow lands. */}
            <Button
              variant="default"
              size="sm"
              className="h-9 gap-1.5 rounded-xl px-4 text-xs"
              onClick={openCreateDialog}
            >
              <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
              <span className="hidden sm:inline">{t('home.newProject')}</span>
            </Button>
          </div>
        </header>

        <div className="mt-7 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="relative z-10 min-w-0" aria-label={t('home.projects')}>
            <h2 className={sectionHeadingClassName}>
              <Archive className="size-4 text-text-100" strokeWidth={2} aria-hidden="true" />
              {t('home.projects')}
            </h2>
            {deletedProjectNotice ? (
              // role=status, not alert: this reports a completed action rather than a failure, and it stays
              // until dismissed so the figure is readable at the user's pace.
              <div
                className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-border bg-card px-5 py-4 text-sm leading-relaxed text-text-100 shadow-sm"
                role="status"
                data-slot="home-project-deleted"
              >
                <span>
                  {deletedProjectNotice.outcome.runData === 'refused'
                    ? t('home.projectDeletedRunDataKept', { name: deletedProjectNotice.name })
                    : deletedProjectNotice.outcome.freedBytes > 0
                      ? t('home.projectDeletedReleased', {
                          name: deletedProjectNotice.name,
                          size: formatBytes(deletedProjectNotice.outcome.freedBytes, lang)
                        })
                      : deletedProjectNotice.outcome.runData === 'not-attempted'
                        ? // Nothing was measured here (another window, or a replay this call did not run). The
                          // honest receipt states the deletion and claims nothing about bytes.
                          t('home.projectDeletedNotMeasured', { name: deletedProjectNotice.name })
                        : deletedProjectNotice.outcome.runDataBytesState === 'unreadable'
                          ? // The run data WAS removed and no size could be read for it, so the receipt says
                            // exactly that. Falling through to the sentence below would tell the user nothing
                            // was stored, which is the opposite of what happened.
                            t('home.projectDeletedReleasedUnmeasured', {
                              name: deletedProjectNotice.name
                            })
                          : t('home.projectDeletedNothingStored', {
                              name: deletedProjectNotice.name
                            })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('common.close')}
                  onClick={() => setDeletedProjectNotice(undefined)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ) : null}
            {archiveProjectError ? (
              <div
                className="mb-3 rounded-xl border border-danger-000/30 px-4 py-3 text-sm text-danger-000"
                role="alert"
              >
                {archiveProjectError}
              </div>
            ) : null}
            {loadError ? (
              <div
                className="rounded-xl border border-danger-000/30 px-4 py-6 text-center text-sm text-danger-000"
                role="alert"
              >
                {t('home.loadProjectsFailed').replace(
                  '{error}',
                  isProjectLoadErrorKey(loadError) ? t('home.loadProjectsFailedUnknown') : loadError
                )}
              </div>
            ) : !projectsLoaded ? (
              // The list arrives one IPC round-trip after the first paint. Without this branch the
              // first frame shows the empty state, so a user with projects is told they have none.
              // Skeleton rows, not a dashed text box: the list that arrives replaces rows of the same height
              // (name line, count, time, menu) so the page does not jump when loading ends.
              <div
                className={cn(listCardClassName, scrollableListClassName)}
                data-testid="home-projects-loading"
                aria-busy="true"
              >
                <span className="sr-only">{t('home.loadingProjects')}</span>
                {[0, 1, 2, 3].map((row) => (
                  <div key={row} className={rowClassName} aria-hidden="true">
                    <Skeleton className="h-4 w-1/3" />
                    <span className="flex-1" />
                    <Skeleton className="h-3 w-14" />
                    <Skeleton className="hidden h-3 w-10 sm:block" />
                    <Skeleton className="size-4" />
                  </div>
                ))}
              </div>
            ) : projectSummaries.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-200/70 px-4 py-10 text-center text-sm text-muted-foreground">
                {t('home.noProjects')}
              </div>
            ) : (
              <>
                {/* In-page narrowing for the project list (measured gap: neither a filter nor an
                    order control existed). Shown only once there is a list to narrow. */}
                <div
                  className="mb-2 flex flex-wrap items-center gap-2"
                  data-testid="home-projects-toolbar"
                >
                  <div className="relative min-w-0 flex-1">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      value={projectQuery}
                      onChange={(event) => setProjectQuery(event.target.value)}
                      placeholder={t('home.filterProjects')}
                      aria-label={t('home.filterProjects')}
                      className="h-8 pl-8 text-sm"
                    />
                    {projectQuery ? (
                      <button
                        type="button"
                        onClick={() => setProjectQuery('')}
                        aria-label={t('common.clear')}
                        className="absolute right-2 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <select
                    aria-label={t('home.sortProjects')}
                    data-testid="home-projects-sort"
                    className="h-8 shrink-0 rounded-lg border border-border bg-card px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    value={projectSort}
                    onChange={(event) => setProjectSort(event.target.value as ProjectSort)}
                  >
                    <option value="activity">{t('home.sortRecentActivity')}</option>
                    <option value="name-asc">{t('home.sortNameAsc')}</option>
                    <option value="name-desc">{t('home.sortNameDesc')}</option>
                  </select>
                </div>
                {visibleProjectSummaries.length === 0 ? (
                  <div
                    className="rounded-xl border border-dashed border-border-200/70 px-4 py-10 text-center text-sm text-muted-foreground"
                    data-testid="home-projects-no-match"
                  >
                    {t('home.noMatchingProjects', { query: projectQuery.trim() })}
                  </div>
                ) : (
                  <div className={cn(listCardClassName, scrollableListClassName)}>
                    {visibleProjectSummaries.map(({ project, sessionCount, lastActivityAt }) => (
                      <div
                        key={project.id}
                        className={rowClassName}
                        title={project.description || project.name}
                        data-testid="home-project-row"
                      >
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left after:absolute after:inset-0 after:content-['']"
                          onClick={() => openProject(project.id, 'user')}
                        >
                          <span
                            className="truncate font-semibold text-text-000"
                            data-testid="home-project-name"
                          >
                            {project.name}
                          </span>
                          {project.isExample ? (
                            <span className="shrink-0 rounded bg-bg-300 px-1.5 py-0.5 text-xs font-medium text-text-100">
                              {t('home.example')}
                            </span>
                          ) : null}
                        </button>
                        {projectFileKinds[project.id]?.length ? (
                          <span
                            aria-hidden="true"
                            className="hidden shrink-0 items-center gap-1 sm:flex"
                          >
                            {projectFileKinds[project.id].map((kind) => (
                              <span key={kind} className={fileKindChipClassName}>
                                {kind}
                              </span>
                            ))}
                          </span>
                        ) : null}
                        <span className="shrink-0 text-xs text-text-100">
                          {hasCompleteSessionCatalog
                            ? (sessionCount === 1
                                ? t('home.sessionCountOne')
                                : t('home.sessionCount')
                              ).replace('{n}', String(sessionCount))
                            : t('home.sessionCountUnavailable')}
                        </span>
                        <span className="hidden w-8 shrink-0 text-right text-xs text-text-300 sm:inline">
                          {formatRelativeTime(lastActivityAt)}
                        </span>
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger asChild>
                            <button
                              type="button"
                              className={rowActionClassName}
                              aria-label={t('aria.openActionsFor').replace('{name}', project.name)}
                            >
                              <MoreVertical
                                className="size-3.5"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            </button>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.Content
                              aria-label={t('home.projectActions')}
                              className={menuContentClassName}
                              align="end"
                              sideOffset={6}
                            >
                              <DropdownMenu.Item
                                className={menuItemClassName}
                                onSelect={() => openEditDialog(project)}
                              >
                                <Pencil className="size-4" strokeWidth={2} aria-hidden="true" />
                                {t('workspace.rename')}
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className={menuItemClassName}
                                disabled={
                                  !canArchiveProject(project) || archivingProjectIds.has(project.id)
                                }
                                onSelect={() => archiveProject(project)}
                              >
                                <Archive className="size-4" strokeWidth={2} aria-hidden="true" />
                                {archivingProjectIds.has(project.id)
                                  ? t('home.archiving')
                                  : t('home.archive')}
                              </DropdownMenu.Item>
                              {canImportPackages ? (
                                <DropdownMenu.Item
                                  className={menuItemClassName}
                                  onSelect={() => setImportTarget(project)}
                                >
                                  <FileUp className="size-4" strokeWidth={2} aria-hidden="true" />
                                  {t('sessions.packageImport.title')}
                                </DropdownMenu.Item>
                              ) : null}
                              <DropdownMenu.Separator className="mx-1 my-1 h-px bg-border-300" />
                              <DropdownMenu.Item
                                className={menuDangerItemClassName}
                                disabled={!canDeleteProjects}
                                onSelect={() => openDeleteDialog(project)}
                              >
                                <Trash2 className="size-4" strokeWidth={2} aria-hidden="true" />
                                {t('common.delete')}
                              </DropdownMenu.Item>
                            </DropdownMenu.Content>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Root>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>

          {importTarget ? (
            <SessionPackageImportDialog
              open
              targetProjectId={importTarget.id}
              onClose={() => setImportTarget(undefined)}
              // 导入写出的会话在这一页要当场出现：主进程会广播 `session:created`，但发事件的那个窗口
              // 自己不会因为「我发过」而刷新，所以这里把落盘后的那条读回来塞进 store —— 少了这一步，
              // 用户导完只看到「已导入」，列表里没有它（重启才出现）。
              onImported={async (sessionId) => {
                const raw = await window.api.sessions.loadAll()
                const list = (
                  Array.isArray(raw)
                    ? raw
                    : ((raw as { sessions?: PersistedChatSession[] }).sessions ?? [])
                ) as PersistedChatSession[]
                const landed = list.find((session) => session.id === sessionId)
                if (landed) useSessionStore.getState().upsertPersistedSession(landed)
              }}
            />
          ) : null}

          <section className="relative z-0 min-w-0" aria-label={t('ui.recentsessions')}>
            <h2 className={sectionHeadingClassName}>
              <Clock className="size-4 text-text-100" strokeWidth={2} aria-hidden="true" />
              {t('home.recentSessions')}
            </h2>
            {recentSessions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-200/70 px-4 py-10 text-center text-sm text-muted-foreground">
                {t('home.sessionsPlaceholder')}
              </div>
            ) : (
              <div className={cn(listCardClassName, scrollableListClassName)}>
                {recentSessions.map((session) => {
                  const preview = getSessionPreview(session)

                  return (
                    <button
                      key={session.id}
                      type="button"
                      className={cn(rowClassName, 'cursor-pointer items-start')}
                      onClick={() => openSession(session.projectId, session.id, 'user')}
                      title={session.title}
                    >
                      <span
                        className="mt-1 inline-flex size-3 shrink-0 items-center justify-center"
                        aria-hidden="true"
                      >
                        <span className="size-[7px] rounded-full border border-text-100" />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium text-text-000">
                          {session.title}
                        </span>
                        {preview ? (
                          <span className="truncate text-xs text-text-100">{preview}</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-xs text-text-300">
                        {formatRelativeTime(session.updatedAt)}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <ProjectFormDialog
        open={formState !== null}
        title={formTitle}
        description={formDescription}
        submitLabel={formSubmitLabel}
        nameDraft={nameDraft}
        descriptionDraft={descriptionDraft}
        isSubmitting={isSubmitting}
        error={formError}
        onNameChange={setNameDraft}
        onDescriptionChange={setDescriptionDraft}
        onCancel={closeFormDialog}
        onConfirm={confirmForm}
      />

      <DeleteProjectDialog
        project={projectToDelete}
        sessionCount={deleteTargetSessionCount}
        hasCompleteSessionCatalog={hasCompleteSessionCatalog}
        canDelete={canDeleteProjects}
        isDeleting={isDeletingProject}
        error={deleteProjectError}
        onCancel={closeDeleteDialog}
        onConfirmDelete={confirmDeleteProject}
      />
    </main>
  )
}

export { HomePage }
