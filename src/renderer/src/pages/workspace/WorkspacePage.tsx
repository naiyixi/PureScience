import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLanguage } from '@/i18n'
import { animate } from 'motion'
import { MessagesSquare, PanelLeft, PanelRight } from 'lucide-react'
import type { PanelImperativeHandle, PanelSize } from 'react-resizable-panels'

import type { NotebookSessionReference } from '../../../../shared/notebook'
import type { ElicitationAnswer, ElicitationRequestView } from '../../../../shared/elicitation'
import type { EgressApprovalDecision, EgressApprovalRequest } from '../../../../shared/egress'
import {
  ANNOTATION_MAX_PER_MESSAGE,
  ANNOTATION_MAX_SOURCE_LENGTH,
  ANNOTATION_MAX_TEXT_LENGTH,
  isValidAnnotationRegion,
  type AnnotationImageRef,
  type AnnotationRegion,
  type ConversationAnnotation
} from '../../../../shared/annotations'
import {
  DEFAULT_PERMISSION_PROFILE,
  type PermissionProfileId
} from '../../../../shared/permission-profiles'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useSessionImportPosture } from '@/hooks/useSessionImportPosture'
import { useWorkspaceAgentRuntime } from '@/lib/acp/useWorkspaceAgentRuntime'
import { usePreviewPersistence } from '@/lib/preview-persistence/preview-persistence'
import { useNavigationStore } from '@/stores/navigation-store'
import { useArchiveUndoStore } from '@/stores/archive-undo-store'
import { ReferencesLibraryDialog } from '../../components/references/ReferencesLibraryDialog'
import { SessionBookmarksDialog } from './SessionBookmarksDialog'
import { createPreviewFileItemFromBookmarkLocator } from './preview-file-item'
import { parseArtifactVersionLocator } from '../../../../shared/artifact-provenance'
import { useProjectStore } from '@/stores/project-store'
import { useSettingsStore } from '@/stores/settings-store'
import {
  createNotebookPreviewItem,
  createProjectFilesPreviewItem,
  PROJECT_FILES_PREVIEW_ID,
  usePreviewWorkbenchStore
} from '@/stores/preview-workbench-store'
import type { ChatSession } from '@/stores/session-store'
import { useSessionStore } from '@/stores/session-store'
import { useSpecialistStore } from '@/stores/specialist-store'
import { selectProjectSessionReviews, useReviewStore } from '@/stores/review-store'
import { buildTraceExportFromSession } from './trace-export-document'
import type { ConversationExportTrace } from '../../../../shared/conversation-export'
import {
  assembleReviewRunRequest,
  suppressNextAutoReview,
  clearSuppressNextAutoReview
} from '@/lib/acp/workspace-events'
import type { UploadedAttachment } from '../../../../shared/uploads'
import {
  resolveEffectiveSpecialistSkills,
  type CompletionHandoffLifecycleEvent
} from '../../../../shared/specialist'

import { planComposerAttachmentIntake } from './composer-attachment-intake'
import { stageComposerFile, type ComposerUploadTransfer } from './composer-upload-transfer'
import {
  appendArtifactMention,
  docArtifactCount,
  docIsEmpty,
  docToArtifactRefs,
  docToSessionRefs,
  docToSkillIds,
  docToText,
  emptyDoc,
  MAX_COMPOSER_ARTIFACT_MENTIONS,
  type ComposerDoc
} from './composer/composer-doc'
import {
  buildSessionComposerHistory,
  buildStarterComposerHistory,
  normalizeHistorySkills,
  type ComposerHistoryEntry
} from './composer/composer-history'
import { buildCustomizePrefillDoc } from '@/lib/customize-chat'
import { sessionDeletionMessage, type SessionDeletionNotice } from '@/lib/session-deletion-notice'
import { ConversationPanel } from './ConversationPanel'
import { SessionImportPostureBanner } from '@/components/session-package/SessionImportPostureBanner'
import { useRenderSessions } from './use-render-sessions'
import { FolderGrantsPanel } from '@/components/FolderGrantsPanel'
import { DeleteSessionDialog } from './DeleteSessionDialog'
import { MobilePreviewSheet } from './MobilePreviewSheet'
import { DownloadSessionArtifactsDialog } from './DownloadSessionArtifactsDialog'
import {
  ExportConversationDialog,
  type ExportConversationOptions
} from './ExportConversationDialog'
import { SessionPackageExportDialog } from './SessionPackageExportDialog'
import { RoCrateExportDialog } from './RoCrateExportDialog'
import { FilePreviewDialog } from './FilePreviewDialog'
import { PreviewPanel } from './PreviewPanel'
import { SideChatPanel } from './SideChatPanel'
import { isOfficialVendorId, isVendorModelMultimodal } from '../../../../shared/provider-registry'

// Draft undo/redo coalescing window (ms) and stack depth cap.
const DRAFT_UNDO_COALESCE_MS = 800
const DRAFT_HISTORY_LIMIT = 100
import { RenameSessionDialog } from './RenameSessionDialog'
import { SessionNotebookDialog } from './SessionNotebookDialog'
import { JobDetailModal } from '@/components/JobDetailModal'
import { getVisiblePermissionRequests } from './session-permissions'
import { WorkspaceSidebar } from './WorkspaceSidebar'
import { selectActiveBranchPlan } from './session-plan/active-branch-plan'
import { recordEditInputs } from '@/lib/perf/render-counter'

type WorkspacePageProps = {
  isSessionPersistenceHydrated: boolean
  isSessionPersistenceReady: boolean
  canDeleteConversations: boolean
}

type ComposerHistoryNavigation = {
  entries: ComposerHistoryEntry[]
  cursorId: string
  scratch: ComposerDoc
}

// Converts unknown async failures into composer-visible text.
const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const compareHandoffEventOrder = (
  left: Pick<CompletionHandoffLifecycleEvent, 'commitOrder' | 'observedAt' | 'sequence' | 'id'>,
  right: Pick<CompletionHandoffLifecycleEvent, 'commitOrder' | 'observedAt' | 'sequence' | 'id'>
): number =>
  (left.commitOrder !== undefined || right.commitOrder !== undefined
    ? left.commitOrder === undefined
      ? -1
      : right.commitOrder === undefined
        ? 1
        : left.commitOrder - right.commitOrder
    : left.observedAt - right.observedAt) ||
  left.sequence - right.sequence ||
  left.id.localeCompare(right.id)

// New-conversation drafts are project-scoped so switching projects never leaks unsent intent.
const newConversationDraftKeyFor = (projectId: string): string => `new:${projectId}`

const PANEL_COLLAPSED_SIZE = 0
const PANEL_COLLAPSED_SIZE_CSS = `${PANEL_COLLAPSED_SIZE}%`
const PANEL_COLLAPSED_THRESHOLD = 0.1

const SIDEBAR_PANEL_DEFAULT_SIZE = 16
const SIDEBAR_PANEL_DEFAULT_SIZE_CSS = `${SIDEBAR_PANEL_DEFAULT_SIZE}%`
const SIDEBAR_PANEL_MIN_OPEN_SIZE = 16
const SIDEBAR_PANEL_MIN_OPEN_SIZE_CSS = `${SIDEBAR_PANEL_MIN_OPEN_SIZE}%`
const SIDEBAR_PANEL_ANIMATING_MIN_SIZE = PANEL_COLLAPSED_SIZE_CSS
const SIDEBAR_TOGGLE_RIGHT_INSET = 38

const PREVIEW_PANEL_DEFAULT_SIZE = 40
const PREVIEW_PANEL_DEFAULT_SIZE_CSS = `${PREVIEW_PANEL_DEFAULT_SIZE}%`
const PREVIEW_PANEL_MIN_OPEN_SIZE = 30
const PREVIEW_PANEL_MIN_OPEN_SIZE_CSS = `${PREVIEW_PANEL_MIN_OPEN_SIZE}%`
const PREVIEW_PANEL_ANIMATING_MIN_SIZE = PANEL_COLLAPSED_SIZE_CSS
const previewPanelAnimation = {
  duration: 0.22,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number]
}

const prefersReducedMotion = (): boolean =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

type ResizablePanelState = 'open' | 'collapsed'
type PanelAnimationDirection = 'opening' | 'closing'

type AnimatedResizablePanelOptions = {
  panelState: ResizablePanelState
  defaultOpenSize: number
  minOpenSize: number
  collapsedSize: number
  collapsedThreshold: number
  requestVersion?: number
  onPanelStateChange: (state: ResizablePanelState) => void
  onPixelWidthChange?: (width: number) => void
  collapseFocusTargetRef: React.RefObject<HTMLButtonElement | null>
}

// Shares the imperative animation lifecycle while each panel keeps ownership of its business state.
const useAnimatedResizablePanel = ({
  panelState,
  defaultOpenSize,
  minOpenSize,
  collapsedSize,
  collapsedThreshold,
  requestVersion = 0,
  onPanelStateChange,
  onPixelWidthChange,
  collapseFocusTargetRef
}: AnimatedResizablePanelOptions): {
  panelRef: React.RefObject<PanelImperativeHandle | null>
  separatorRef: React.RefObject<HTMLDivElement | null>
  isAnimationMinSizeRelaxed: boolean
  syncPanelResize: (panelSize: PanelSize, previousPanelSize: PanelSize | undefined) => void
} => {
  const panelRef = useRef<PanelImperativeHandle | null>(null)
  const separatorRef = useRef<HTMLDivElement | null>(null)
  const animationRef = useRef<{ stop: () => void } | null>(null)
  const animationFrameRef = useRef<number | null>(null)
  const animationDirectionRef = useRef<PanelAnimationDirection | null>(null)
  const lastOpenSizeRef = useRef(defaultOpenSize)
  const hasSyncedInitialSizeRef = useRef(false)
  const [isAnimationMinSizeRelaxed, setIsAnimationMinSizeRelaxed] = useState(false)

  const animatePanelSize = useCallback(
    (
      targetSize: number,
      direction: PanelAnimationDirection,
      options?: { animate?: boolean }
    ): void => {
      const panel = panelRef.current
      if (!panel) return

      animationRef.current?.stop()
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }

      const resizePanel = (size: number): boolean => {
        const currentPanel = panelRef.current

        // Ignore motion callbacks that outlive the panel handle they were created for.
        if (currentPanel !== panel) return false

        currentPanel.resize(`${Number(size.toFixed(3))}%`)
        return true
      }

      const startFromSize = (currentSize: number): void => {
        if (
          options?.animate === false ||
          Math.abs(currentSize - targetSize) <= collapsedThreshold ||
          prefersReducedMotion()
        ) {
          resizePanel(targetSize)
          if (direction === 'opening') lastOpenSizeRef.current = targetSize
          animationDirectionRef.current = null
          animationRef.current = null
          setIsAnimationMinSizeRelaxed(false)
          return
        }

        animationDirectionRef.current = direction
        setIsAnimationMinSizeRelaxed(true)
        animationFrameRef.current = window.requestAnimationFrame(() => {
          animationFrameRef.current = null
          const nextPanel = panelRef.current
          if (!nextPanel) return

          const nextCurrentSize = nextPanel.getSize().asPercentage
          animationRef.current = animate(nextCurrentSize, targetSize, {
            ...previewPanelAnimation,
            onUpdate: resizePanel,
            onComplete: () => {
              const didResize = resizePanel(targetSize)
              if (didResize && direction === 'opening') lastOpenSizeRef.current = targetSize
              animationDirectionRef.current = null
              animationRef.current = null
              setIsAnimationMinSizeRelaxed(false)
            }
          })
        })
      }

      try {
        startFromSize(panel.getSize().asPercentage)
      } catch {
        // react-resizable-panels can briefly expose the handle before its layout is registered.
        // Retry once on the next frame instead of dropping the requested restored state.
        animationFrameRef.current = window.requestAnimationFrame(() => {
          animationFrameRef.current = null
          const nextPanel = panelRef.current
          if (nextPanel !== panel) return

          try {
            startFromSize(nextPanel.getSize().asPercentage)
          } catch {
            // A detached/unregistered panel will be synchronized by the next state/layout pass.
          }
        })
      }
    },
    [collapsedThreshold]
  )

  const syncPanelResize = useCallback(
    (panelSize: PanelSize, previousPanelSize: PanelSize | undefined): void => {
      onPixelWidthChange?.(panelSize.inPixels)

      const isNearCollapsedSize = panelSize.asPercentage <= collapsedThreshold
      const animationDirection = animationDirectionRef.current
      const isOpeningAnimationResize =
        animationDirection === 'opening' &&
        (previousPanelSize === undefined ||
          panelSize.asPercentage >= previousPanelSize.asPercentage)
      const isClosingAnimationResize =
        animationDirection === 'closing' &&
        (previousPanelSize === undefined ||
          panelSize.asPercentage <= previousPanelSize.asPercentage)

      // Ignore same-direction intermediate sizes, but allow an opposite drag to interrupt animation.
      if (isNearCollapsedSize && isOpeningAnimationResize) return
      if (!isNearCollapsedSize && isClosingAnimationResize) return

      if (!isNearCollapsedSize && animationDirection === null) {
        lastOpenSizeRef.current = panelSize.asPercentage
      }

      // A keyboard collapse must not leave focus on the separator that is about to be hidden.
      if (isNearCollapsedSize && document.activeElement === separatorRef.current) {
        collapseFocusTargetRef.current?.focus()
      }

      onPanelStateChange(isNearCollapsedSize ? 'collapsed' : 'open')
    },
    [collapseFocusTargetRef, collapsedThreshold, onPanelStateChange, onPixelWidthChange]
  )

  // The first layout pass synchronizes restored state without introducing an entrance animation.
  useLayoutEffect(() => {
    const shouldAnimate = hasSyncedInitialSizeRef.current
    hasSyncedInitialSizeRef.current = true

    if (panelState === 'collapsed') {
      animatePanelSize(collapsedSize, 'closing', { animate: shouldAnimate })
      return
    }

    const targetSize = Math.max(lastOpenSizeRef.current, minOpenSize)
    animatePanelSize(targetSize, 'opening', { animate: shouldAnimate })
  }, [animatePanelSize, collapsedSize, minOpenSize, panelState, requestVersion])

  useEffect(
    () => () => {
      animationRef.current?.stop()
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
      }
    },
    []
  )

  return { panelRef, separatorRef, isAnimationMinSizeRelaxed, syncPanelResize }
}

// Mirrors the right preview toggle while staying outside the collapsible sidebar panel.
const SidebarPanelToggleButton = ({
  buttonRef,
  isCollapsed,
  left,
  onToggle
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>
  isCollapsed: boolean
  left: string
  onToggle: () => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="workspace-sidebar-toggle"
      className="absolute top-0 z-40 flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-transparent text-action-panel-toggle shadow-none hover:bg-surface-control-hover"
      style={{ left }}
      aria-label={isCollapsed ? t('ws.expandSidebarPanel') : t('ws.collapseSidebarPanel')}
      aria-expanded={!isCollapsed}
      aria-controls="left-panel"
      title={isCollapsed ? t('ws.expandSidebarPanel') : t('ws.collapseSidebarPanel')}
      onClick={onToggle}
    >
      <PanelLeft className="size-4" strokeWidth={2} fill="none" aria-hidden="true" />
    </button>
  )
}

// The preview toggle lives outside the collapsible panel so it remains clickable at 0% width.
const PreviewPanelToggleButton = ({
  buttonRef,
  isCollapsed,
  onToggle
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>
  isCollapsed: boolean
  onToggle: () => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="workspace-preview-toggle"
      className={`flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg ${
        isCollapsed
          ? 'bg-transparent shadow-none text-action-panel-toggle hover:bg-surface-control-hover'
          : 'bg-primary/20 shadow-card backdrop-blur text-action-panel-toggle'
      }`}
      aria-label={isCollapsed ? t('ws.expandPreviewPanel') : t('ws.collapsePreviewPanel')}
      aria-expanded={!isCollapsed}
      aria-controls="right-panel"
      title={isCollapsed ? t('ws.expandPreviewPanel') : t('ws.collapsePreviewPanel')}
      onClick={onToggle}
    >
      <PanelRight className="size-4" strokeWidth={2} fill="none" aria-hidden="true" />
    </button>
  )
}

// Side-chat toggle: a fixed button beside the preview toggle that opens the advisory panel.
const SideChatToggleButton = ({
  isOpen,
  onToggle
}: {
  isOpen: boolean
  onToggle: () => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <button
      type="button"
      data-testid="workspace-side-chat-toggle"
      // The workspace top-controls cluster owns the placement (it steps left of the open panel through
      // `--side-chat-panel`), so this button is a plain flex item — it never sits on top of the panel's
      // own header, the preview tab strip, or the conversation header's folder button.
      className={`flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg ${
        isOpen
          ? 'bg-primary/20 shadow-card backdrop-blur text-action-panel-toggle'
          : 'bg-transparent shadow-none text-action-panel-toggle hover:bg-surface-control-hover'
      }`}
      aria-label={isOpen ? t('ws.closeSideChat') : t('ws.openSideChat')}
      aria-expanded={isOpen}
      title={isOpen ? t('ws.closeSideChat') : t('ws.openSideChat')}
      onClick={onToggle}
    >
      <MessagesSquare className="size-4" strokeWidth={2} fill="none" aria-hidden="true" />
    </button>
  )
}

// One flex cluster for the preview toggle and the side-chat toggle. Both used to be absolutely
// positioned at hand-tuned right offsets (right-2 / right-11 / right-[20.5rem]); with the side chat
// open, or with many preview tabs, those offsets landed on top of the side-chat close button, the
// last tab's close button, and the conversation header's folder button. Laid out as siblings with a
// shared right inset, they keep a fixed spacing and move together left of the side-chat panel.
// The panels underneath reserve exactly this cluster's width (preview top bar `pr-[4.5rem]`, the
// conversation header `md:pr-[calc(5.5rem_+_var(--side-chat-panel,0rem))]`).
const WorkspaceTopControls = ({
  previewToggleRef,
  showPreviewToggle,
  previewCollapsed,
  onTogglePreview,
  sideChatOpen,
  onToggleSideChat
}: {
  previewToggleRef: React.RefObject<HTMLButtonElement | null>
  showPreviewToggle: boolean
  previewCollapsed: boolean
  onTogglePreview: () => void
  sideChatOpen: boolean
  onToggleSideChat: () => void
}): React.JSX.Element => (
  <div
    data-testid="workspace-top-controls"
    className="pointer-events-none absolute top-[10px] z-50 flex items-center gap-1"
    style={{ right: 'calc(var(--side-chat-panel, 0rem) + 0.5rem)' }}
  >
    {showPreviewToggle ? (
      <div className="pointer-events-auto">
        <PreviewPanelToggleButton
          buttonRef={previewToggleRef}
          isCollapsed={previewCollapsed}
          onToggle={onTogglePreview}
        />
      </div>
    ) : null}
    <div className="pointer-events-auto">
      <SideChatToggleButton isOpen={sideChatOpen} onToggle={onToggleSideChat} />
    </div>
  </div>
)

// Provides stable names for pasted images, which often arrive without a useful filename.
const getUploadFilename = (file: File, index: number): string => {
  const fileName = file.name.trim()

  return fileName || `pasted-image-${Date.now()}-${index + 1}.png`
}

// Renders the workspace shell and bridges the chat surface to the session store.
const WorkspacePage = ({
  isSessionPersistenceHydrated,
  isSessionPersistenceReady,
  canDeleteConversations
}: WorkspacePageProps): React.JSX.Element => {
  const { t, lang } = useLanguage()
  const [sidebarPanelState, setSidebarPanelState] = useState<'open' | 'collapsed'>('open')
  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null)
  const previewToggleRef = useRef<HTMLButtonElement | null>(null)
  const [isLibraryOpen, setIsLibraryOpen] = useState(false)
  const [isBookmarksOpen, setIsBookmarksOpen] = useState(false)
  const syncSidebarTogglePosition = useCallback((panelWidth: number): void => {
    const toggle = sidebarToggleRef.current
    if (!toggle) return

    toggle.style.left = `${Math.max(0, panelWidth - SIDEBAR_TOGGLE_RIGHT_INSET)}px`
  }, [])
  const {
    panelRef: sidebarPanelRef,
    separatorRef: sidebarSeparatorRef,
    isAnimationMinSizeRelaxed: isSidebarPanelAnimationMinSizeRelaxed,
    syncPanelResize: syncSidebarPanelResize
  } = useAnimatedResizablePanel({
    panelState: sidebarPanelState,
    defaultOpenSize: SIDEBAR_PANEL_DEFAULT_SIZE,
    minOpenSize: SIDEBAR_PANEL_MIN_OPEN_SIZE,
    collapsedSize: PANEL_COLLAPSED_SIZE,
    collapsedThreshold: PANEL_COLLAPSED_THRESHOLD,
    onPanelStateChange: setSidebarPanelState,
    onPixelWidthChange: syncSidebarTogglePosition,
    collapseFocusTargetRef: sidebarToggleRef
  })
  const isMobile = useMediaQuery('(max-width: 767px)')
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false)
  const [isSideChatOpen, setIsSideChatOpen] = useState(false)

  // The active project scopes which sessions are visible and stamps newly created ones. The workspace
  // is only reachable via openProject/openSession (which set it); '' is a defensive sentinel that
  // matches no session and triggers the redirect below.
  const activeProjectId = useNavigationStore((state) => state.activeProjectId)
  const pendingCustomizePrefill = useNavigationStore((state) => state.pendingCustomizePrefill)
  const pendingArtifactMention = useNavigationStore((state) => state.pendingArtifactMention)
  const consumeCustomizePrefill = useNavigationStore((state) => state.consumeCustomizePrefill)
  const consumeArtifactMention = useNavigationStore((state) => state.consumeArtifactMention)
  const setArtifactMentionAvailability = useNavigationStore(
    (state) => state.setArtifactMentionAvailability
  )
  const goHome = useNavigationStore((state) => state.goHome)
  const openProject = useNavigationStore((state) => state.openProject)
  const projects = useProjectStore((state) => state.projects)
  const openSettings = useSettingsStore((state) => state.openSettings)
  const defaultPermissionProfile = useSettingsStore((state) => state.defaultPermissionProfile)
  const catalogSkills = useSettingsStore((state) => state.skills)
  const loadSkills = useSettingsStore((state) => state.loadSkills)
  // Whether this conversation can take an image at all. Two ways it can: the active model reads images
  // itself, or a vision model is configured to turn them into text evidence the main model can read (the
  // relay in `image-input-compatibility-owner`). The gate used to consult only the provider-level flag, so a
  // DeepSeek account with a vision model configured was told "not configured for image input" while the
  // main process was ready to relay — the disabled picker in the report.
  const acceptsImageInput = useSettingsStore((state) => {
    const provider = state.providers.find((candidate) => candidate.id === state.activeProviderId)
    const modelReadsImages =
      provider?.vendorId !== undefined && isOfficialVendorId(provider.vendorId)
        ? isVendorModelMultimodal(provider.vendorId, state.activeModel ?? provider.model ?? '')
        : provider?.supportsImageInput === true
    return modelReadsImages || state.visionModel !== undefined
  })
  const scopedProjectId = activeProjectId ?? ''
  const activeProject = useProjectStore((state) =>
    state.projects.find((project) => project.id === scopedProjectId)
  )

  // Specialist catalog for new-conversation draft validation.
  const specialistItems = useSpecialistStore((state) => state.items)
  const specialistCatalogLoaded = useSpecialistStore((state) => state.isLoaded)
  const loadSpecialists = useSpecialistStore((state) => state.load)
  // Deliberately not `useSessionStore((state) => state.sessions)`: a streamed chunk rewrites the list
  // several times a second for text that only one message renders, and subscribing to it directly
  // re-rendered this whole page per chunk. See use-render-sessions.ts for the invariant and for what a
  // content consumer must do instead.
  const allSessions = useRenderSessions()
  const selectedSessionId = useSessionStore((state) => state.selectedSessionId)
  const newConversationDraftKey = newConversationDraftKeyFor(scopedProjectId)
  const currentDraftKey = selectedSessionId ?? newConversationDraftKey
  const clearSelection = useSessionStore((state) => state.clearSelection)
  const renameSession = useSessionStore((state) => state.renameSession)
  const setSessionDescription = useSessionStore((state) => state.setSessionDescription)
  const togglePinned = useSessionStore((state) => state.togglePinned)
  const updateSessionArchive = useSessionStore((state) => state.updateSessionArchive)
  const enqueueSessionArchive = useArchiveUndoStore((state) => state.enqueueSession)
  const setAutoReviewEnabled = useSessionStore((state) => state.setAutoReviewEnabled)
  const setDelegationEnabled = useSessionStore((state) => state.setDelegationEnabled)
  const setEnabledComputeHosts = useSessionStore((state) => state.setEnabledComputeHosts)
  const setSessionSpecialistId = useSessionStore((state) => state.setSessionSpecialistId)
  const markSpecialistSwitchResetRequired = useSessionStore(
    (state) => state.markSpecialistSwitchResetRequired
  )
  const setFixLoopActive = useSessionStore((state) => state.setFixLoopActive)
  const setActivePlanProjection = useSessionStore((state) => state.setActivePlanProjection)
  // Only sessions belonging to the active project are shown in this workspace.
  const sessions = useMemo(
    () =>
      activeProject?.archivedAt === undefined
        ? allSessions.filter(
            (session) => session.projectId === scopedProjectId && session.archivedAt === undefined
          )
        : [],
    [activeProject?.archivedAt, allSessions, scopedProjectId]
  )
  // Menus in the sidebar hand a session back the way it was rendered — the frozen snapshot this page
  // renders from (see use-render-sessions). Anything that *reads* the conversation's text must resolve the
  // live session instead, otherwise an export started while a turn is streaming would miss that turn's
  // text and export the transcript as of the last structural change.
  const liveSession = (session: ChatSession): ChatSession =>
    useSessionStore.getState().sessions.find((candidate) => candidate.id === session.id) ?? session

  const previewPanelState = usePreviewWorkbenchStore((state) => state.panelState)
  const previewItems = usePreviewWorkbenchStore((state) => state.items)
  const [initialPreviewPanelDefaultSize] = useState(() =>
    previewPanelState === 'collapsed' ? PANEL_COLLAPSED_SIZE_CSS : PREVIEW_PANEL_DEFAULT_SIZE_CSS
  )
  const activePreviewItemId = usePreviewWorkbenchStore((state) => state.activeItemId)
  const previewOpenRequestVersion = usePreviewWorkbenchStore((state) => state.openRequestVersion)
  const fileDialogItem = usePreviewWorkbenchStore((state) => state.fileDialogItem)
  const openFileDialog = usePreviewWorkbenchStore((state) => state.openFileDialog)

  // A bookmarked passage names one Artifact Version. Reopening asks the version's own lineage whether it
  // still exists: a version that is gone opens nothing, because showing whatever carries the file name
  // now would put different bytes behind the reader's saved passage.
  const openBookmarkedVersion = async (locator: string): Promise<void> => {
    const identity = parseArtifactVersionLocator(locator)
    if (!identity) return
    try {
      const lineage = await window.api.artifacts.getLineage({
        projectId: identity.projectId,
        appSessionId: identity.appSessionId,
        artifactId: identity.artifactId
      })
      const item = lineage ? createPreviewFileItemFromBookmarkLocator(locator, lineage) : undefined
      if (item) openFileDialog(item)
    } catch {
      // An unresolvable pointer is not an error to shout about: the reader sees the preview simply not
      // open, and the bookmark list still shows what they saved.
    }
  }
  const closeFileDialog = usePreviewWorkbenchStore((state) => state.closeFileDialog)
  const upsertPreviewItem = usePreviewWorkbenchStore((state) => state.upsertItem)
  const upsertAndActivatePreviewItem = usePreviewWorkbenchStore(
    (state) => state.upsertAndActivateItem
  )
  const togglePreviewPanel = usePreviewWorkbenchStore((state) => state.togglePanel)
  const syncPreviewPanelState = usePreviewWorkbenchStore((state) => state.syncPanelState)
  const {
    panelRef: previewPanelRef,
    separatorRef: previewSeparatorRef,
    isAnimationMinSizeRelaxed: isPreviewPanelAnimationMinSizeRelaxed,
    syncPanelResize: syncPreviewPanelResize
  } = useAnimatedResizablePanel({
    panelState: previewPanelState,
    defaultOpenSize: PREVIEW_PANEL_DEFAULT_SIZE,
    minOpenSize: PREVIEW_PANEL_MIN_OPEN_SIZE,
    collapsedSize: PANEL_COLLAPSED_SIZE,
    collapsedThreshold: PANEL_COLLAPSED_THRESHOLD,
    requestVersion: previewOpenRequestVersion,
    onPanelStateChange: syncPreviewPanelState,
    collapseFocusTargetRef: previewToggleRef
  })
  const {
    actionError,
    pendingPermissions,
    permissionProfiles,
    permissionGrants,
    contextUsageBySession,
    promptInFlightSessionIds = [],
    sendPreparationInFlightSessionIds = [],
    nativeContextCompactionSessionIds,
    compactContext,
    sendMessage,
    resendEditedMessage,
    cancelRun,
    resumeInterruptedSession,
    continueInterruptedSession,
    deleteRuntimeSession,
    respondToPermission,
    setPermissionProfile,
    revokePermissionGrant
  } = useWorkspaceAgentRuntime()

  const [draftDoc, setDraftDoc] = useState<ComposerDoc>(emptyDoc)
  const draftDocRef = useRef<ComposerDoc>(emptyDoc)
  useEffect(() => {
    draftDocRef.current = draftDoc
  }, [draftDoc])
  const [historySkillCatalogReady, setHistorySkillCatalogReady] = useState(
    () => catalogSkills.length > 0 || !window.api?.settings?.listSkills
  )
  const previousDraftKeyRef = useRef<string>(currentDraftKey)
  const composerHistoryRef = useRef<Record<string, ComposerHistoryNavigation>>({})
  // Draft undo/redo stacks (mirrors the unified draft history). Consecutive edits within
  // the coalescing window collapse into one undo step so typing does not flood the stack.
  const draftUndoRef = useRef<ComposerDoc[]>([])
  const draftRedoRef = useRef<ComposerDoc[]>([])
  const lastDraftEditAtRef = useRef(0)
  const [historyBrowsingKey, setHistoryBrowsingKey] = useState<string | undefined>(undefined)
  const [historyStatus, setHistoryStatus] = useState('')
  const clearComposerHistory = useCallback(
    (draftKey: string): void => {
      delete composerHistoryRef.current[draftKey]
      setHistoryBrowsingKey((current) => (current === draftKey ? undefined : current))
      if (previousDraftKeyRef.current === draftKey) setHistoryStatus('')
    },
    [previousDraftKeyRef, setHistoryBrowsingKey, setHistoryStatus]
  )
  const [newConversationPermissionProfile, setNewConversationPermissionProfile] =
    useState<PermissionProfileId>(defaultPermissionProfile)
  // Draft auto-review state for a not-yet-created conversation. Auto-review defaults ON, so a new
  // conversation starts with the audit enabled; the user can toggle it off before sending. On send it
  // is stamped onto the created session (see sendCurrentMessage).
  const [newConversationAutoReviewEnabled, setNewConversationAutoReviewEnabled] = useState(true)
  // Delegation defaults ON for new conversations; the user can switch it off before sending.
  const [newConversationDelegationEnabled, setNewConversationDelegationEnabled] = useState(true)
  // Draft compute hosts for a not-yet-created conversation. Cleared when a new conversation draft
  // is started, and stamped onto the session when the first message is sent (see sendCurrentMessage).
  const [newConversationEnabledComputeHosts, setNewConversationEnabledComputeHosts] = useState<
    string[]
  >([])
  // Draft specialist selection for a not-yet-created conversation. Stored in memory only (not
  // persisted across restarts). Reset when clicking New; restored when switching back to the draft.
  // On first send, the UUID is forwarded to createSession; the main process resolves the latest Profile.
  const [newConversationSpecialistId, setNewConversationSpecialistId] = useState<
    string | undefined
  >(undefined)
  // Keep availability derived from the current catalog, rather than caching it at click time: a profile
  // can be disabled or deleted while a new-conversation draft is open.
  const newConversationSpecialistUnavailable =
    specialistCatalogLoaded &&
    newConversationSpecialistId !== undefined &&
    !specialistItems.some(
      (item) => item.kind === 'custom' && item.enabled && item.id === newConversationSpecialistId
    )

  // Consume the `Chat with agent` prefill intent in the render phase (matching the pending-skill /
  // pending-panel pattern): land the exact `/customize` ComposerDoc on the New Conversation draft once,
  // clear any Specialist binding for that fresh draft, then clear the store intent below. The intent is
  // navigation/prefill only — it never sends, creates a session, or implies mutation approval. The
  // appliedCustomizePrefill state tracks the intent already applied so a re-render does not clobber an
  // edited draft.
  const [appliedCustomizePrefill, setAppliedCustomizePrefill] = useState<string | undefined>(
    undefined
  )
  if (
    pendingCustomizePrefill !== undefined &&
    pendingCustomizePrefill === activeProjectId &&
    selectedSessionId === undefined &&
    appliedCustomizePrefill !== pendingCustomizePrefill
  ) {
    setAppliedCustomizePrefill(pendingCustomizePrefill)
    setHistoryBrowsingKey(undefined)
    setHistoryStatus('')
    setDraftDoc(buildCustomizePrefillDoc())
    // A fresh New Conversation draft carries no Specialist binding (no badge, no Customize Profile).
    setNewConversationSpecialistId(undefined)
  }

  useLayoutEffect(() => {
    if (appliedCustomizePrefill === activeProjectId) {
      delete composerHistoryRef.current[newConversationDraftKey]
    }
  }, [activeProjectId, appliedCustomizePrefill, composerHistoryRef, newConversationDraftKey])

  // Per-session pending specialist selection for existing conversations.
  // Key: sessionId. Value: the pending UUID (or undefined to clear binding).
  // The pending value is the user's last selection; it takes effect on the next send via reconfigure
  // barrier. Multiple switches before send only keep the last one (last-write-wins).
  const [pendingSessionSpecialist, setPendingSessionSpecialist] = useState<
    Record<string, string | undefined>
  >({})

  // Latest specialist catalog, mirrored into a ref so the pending-switch broadcast subscription
  // stays stable (subscribes once on mount) while still reading fresh data when a host.agents.switch()
  // broadcast arrives. Set in an effect (never during render) to comply with the react-hooks/refs rule.
  const specialistItemsRef = useRef(specialistItems)

  // Reconfigure failure state: set when a user-initiated pre-send dispose/resume fails.
  // Approved handoff failures belong solely to their transcript lifecycle row, which owns Retry.
  // This keeps a single handoff failure from rendering a second composer banner.
  const [reconfigureError, setReconfigureError] = useState<{
    sessionId: string
    specialistName: string
    message: string
  } | null>(null)
  // Per-session set of session IDs currently running the reconfigure barrier (async send in flight).
  // The Set is reactive (drives canSendMessage) so a second Enter press disables send after the first
  // barrier starts. The ref mirrors it for synchronous reads inside the event handler itself.
  const [barrierInFlightSessions, setBarrierInFlightSessions] = useState<ReadonlySet<string>>(
    new Set()
  )
  const barrierInFlightRef = useRef<Set<string>>(new Set())
  // Unsent composer state (rich doc + staged attachments) is kept per session (and per new conversation)
  // so switching away and back restores it. The active key's state is live; this map holds inactive keys.
  const composerDraftsRef = useRef<
    Record<
      string,
      {
        doc: ComposerDoc
        attachments: UploadedAttachment[]
        attachmentTransfers: ComposerUploadTransfer[]
      }
    >
  >({})
  // Closes the synchronous gap before the hook's reactive preparation state re-renders this page.
  // A second submit for the same draft key returns without clearing its possibly newer local draft.
  const sendRequestsInFlightRef = useRef(new Set<string>())
  // Mutable cleanup ledgers bridge the async runtime-deletion window. Uploads that finish or queue
  // after confirmation are added here so a successful deletion cannot strand staged files.
  const sessionDeletionCleanupRef = useRef<
    Record<
      string,
      {
        attachments: UploadedAttachment[]
        attachmentTransfers: ComposerUploadTransfer[]
      }
    >
  >({})
  // Tracks user-authored mutations separately from optimistic send clearing and conversation switches.
  // A failed prepared send may restore its captured draft only if this version has not advanced.
  const composerDraftVersionsRef = useRef<Record<string, number>>({})
  const markComposerDraftChanged = useCallback(
    (draftKey = previousDraftKeyRef.current): void => {
      composerDraftVersionsRef.current[draftKey] =
        (composerDraftVersionsRef.current[draftKey] ?? 0) + 1
    },
    [composerDraftVersionsRef, previousDraftKeyRef]
  )
  const changeComposerDraftDoc = useCallback(
    (doc: ComposerDoc): void => {
      clearComposerHistory(previousDraftKeyRef.current)
      markComposerDraftChanged()
      // Coalesce rapid typing into one undo step: push only when the previous edit is older than
      // the coalescing window or the doc actually diverges structurally from the stack top.
      const now = Date.now()
      const coalescing = now - lastDraftEditAtRef.current < DRAFT_UNDO_COALESCE_MS
      lastDraftEditAtRef.current = now
      const top = draftUndoRef.current[draftUndoRef.current.length - 1]
      if (!coalescing || !top || JSON.stringify(top.nodes) !== JSON.stringify(doc.nodes)) {
        const previous = draftDocRef.current
        if (previous && JSON.stringify(previous.nodes) !== JSON.stringify(doc.nodes)) {
          draftUndoRef.current.push(previous)
          if (draftUndoRef.current.length > DRAFT_HISTORY_LIMIT) {
            draftUndoRef.current.shift()
          }
        }
        draftRedoRef.current = []
      }
      setDraftDoc(doc)
    },
    [clearComposerHistory, markComposerDraftChanged, previousDraftKeyRef, setDraftDoc, draftDocRef]
  )

  // Undo/redo restore previous draft states (Cmd+Z / Cmd+Shift+Z) — completes the unified draft
  // history shared by text, pasted text, and attachments.
  const handleComposerUndo = useCallback((): void => {
    const previous = draftUndoRef.current.pop()
    if (!previous) return
    const current = draftDocRef.current
    draftRedoRef.current.push(current)
    clearComposerHistory(previousDraftKeyRef.current)
    markComposerDraftChanged()
    setDraftDoc(previous)
  }, [clearComposerHistory, markComposerDraftChanged, previousDraftKeyRef, setDraftDoc])

  const handleComposerRedo = useCallback((): void => {
    const next = draftRedoRef.current.pop()
    if (!next) return
    const current = draftDocRef.current
    draftUndoRef.current.push(current)
    clearComposerHistory(previousDraftKeyRef.current)
    markComposerDraftChanged()
    setDraftDoc(next)
  }, [clearComposerHistory, markComposerDraftChanged, previousDraftKeyRef, setDraftDoc])
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([])
  // User-selected workspace context cards staged for the next message (annotations.ts).
  const [pendingAnnotations, setPendingAnnotations] = useState<ConversationAnnotation[]>([])
  const [attachmentTransfers, setAttachmentTransfers] = useState<ComposerUploadTransfer[]>([])
  const attachmentTransfersRef = useRef<ComposerUploadTransfer[]>([])
  const attachmentTransferControllersRef = useRef<Record<string, AbortController>>({})
  const cancelledAttachmentTransfersRef = useRef(new Set<string>())
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [notebookReferences, setNotebookReferences] = useState<
    Record<string, NotebookSessionReference>
  >({})
  const [sessionToRename, setSessionToRename] = useState<ChatSession | undefined>(undefined)
  const [renameDraft, setRenameDraft] = useState('')
  const [descriptionDraft, setDescriptionDraft] = useState('')
  const [sessionToDownloadArtifacts, setSessionToDownloadArtifacts] = useState<
    ChatSession | undefined
  >(undefined)
  const [sessionToDelete, setSessionToDelete] = useState<ChatSession | undefined>(undefined)
  // What the last completed deletion released, held as the receipt (not as a pre-rendered sentence) so
  // a language switch re-renders it instead of leaving the old wording on screen.
  const [sessionDeletionNotice, setSessionDeletionNotice] = useState<
    SessionDeletionNotice | undefined
  >(undefined)
  const [sessionDeletionInProgressIds, setSessionDeletionInProgressIds] = useState<
    ReadonlySet<string>
  >(new Set())
  const [archivingSessionIds, setArchivingSessionIds] = useState<ReadonlySet<string>>(new Set())
  const [sessionToViewNotebook, setSessionToViewNotebook] = useState<ChatSession | undefined>(
    undefined
  )
  const [sessionToExport, setSessionToExport] = useState<ChatSession | undefined>(undefined)
  const [sessionToExportPackage, setSessionToExportPackage] = useState<ChatSession | undefined>(
    undefined
  )
  // RO-Crate export is project-scoped, so its dialogue is a plain switch rather than a payload slot.
  const [roCrateExportOpen, setRoCrateExportOpen] = useState(false)
  const [jobListModal, setJobListModal] = useState({ open: false, sessionId: '' })

  useEffect(() => {
    attachmentTransfersRef.current = attachmentTransfers
  }, [attachmentTransfers])

  useEffect(
    () => () => {
      const transferIds = new Set(Object.keys(attachmentTransferControllersRef.current))
      for (const transfer of attachmentTransfersRef.current) transferIds.add(transfer.transferId)
      for (const draft of Object.values(composerDraftsRef.current)) {
        for (const transfer of draft.attachmentTransfers) transferIds.add(transfer.transferId)
      }
      for (const transferId of transferIds) {
        cancelledAttachmentTransfersRef.current.add(transferId)
        attachmentTransferControllersRef.current[transferId]?.abort()
        void window.api.uploads.abortTransfer({ transferId })
      }
    },
    []
  )
  // The selected session is the only conversation rendered in the center panel.
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === selectedSessionId),
    [selectedSessionId, sessions]
  )
  const composerHistoryEntries = useMemo(
    () =>
      activeSession
        ? buildSessionComposerHistory(activeSession)
        : buildStarterComposerHistory(sessions),
    [activeSession, sessions]
  )
  const historySpecialistId = activeSession
    ? Object.hasOwn(pendingSessionSpecialist, activeSession.id)
      ? pendingSessionSpecialist[activeSession.id]
      : activeSession.specialistId
    : newConversationSpecialistId
  const catalogSkillIds = useMemo(
    () => new Set(catalogSkills.map((skill) => skill.id)),
    [catalogSkills]
  )
  const historyAllowedSkillIds = useMemo(() => {
    if (historySpecialistId === undefined) return undefined
    const specialist = specialistItems.find(
      (item) => item.kind === 'custom' && item.enabled && item.id === historySpecialistId
    )
    if (specialist?.kind !== 'custom') return new Set<string>()
    const effective = resolveEffectiveSpecialistSkills(
      specialist,
      catalogSkills.map((skill) => ({
        id: skill.id,
        frameworkName: skill.source === 'featured' ? skill.id : skill.name,
        displayName: skill.name
      }))
    )
    return effective.kind === 'specialist' ? new Set(effective.skillIds) : new Set<string>()
  }, [catalogSkills, historySpecialistId, specialistItems])
  const navigateComposerHistory = useCallback(
    (direction: 'previous' | 'next'): boolean => {
      if (attachments.length > 0 || attachmentTransfers.length > 0) return false

      let navigation = composerHistoryRef.current[currentDraftKey]
      if (!navigation) {
        if (direction === 'next' || composerHistoryEntries.length === 0) return false
        navigation = {
          entries: composerHistoryEntries,
          cursorId: composerHistoryEntries[0].id,
          scratch: draftDoc
        }
        composerHistoryRef.current[currentDraftKey] = navigation
      } else {
        const cursor = navigation.entries.findIndex((entry) => entry.id === navigation.cursorId)
        if (cursor < 0) return false
        if (direction === 'next' && cursor === 0) {
          delete composerHistoryRef.current[currentDraftKey]
          markComposerDraftChanged(currentDraftKey)
          setDraftDoc(navigation.scratch)
          setHistoryBrowsingKey(undefined)
          setHistoryStatus(t('ws.draftRestored'))
          return true
        }
        const nextCursor = direction === 'previous' ? cursor + 1 : cursor - 1
        if (nextCursor < 0 || nextCursor >= navigation.entries.length) return false
        navigation.cursorId = navigation.entries[nextCursor].id
      }

      const cursor = navigation.entries.findIndex((entry) => entry.id === navigation.cursorId)
      const entry = navigation.entries[cursor]
      if (!entry) return false
      if (
        entry.doc.nodes.some((node) => node.type === 'skill') &&
        (!historySkillCatalogReady ||
          (historySpecialistId !== undefined && !specialistCatalogLoaded))
      ) {
        delete composerHistoryRef.current[currentDraftKey]
        if (!historySkillCatalogReady) {
          void loadSkills()
            .then(() => setHistorySkillCatalogReady(true))
            .catch(() => undefined)
        }
        if (historySpecialistId !== undefined && !specialistCatalogLoaded) {
          void loadSpecialists()
        }
        setHistoryStatus('Prompt history is loading. Press Up Arrow again shortly.')
        return false
      }

      const normalized = normalizeHistorySkills(entry.doc, catalogSkillIds, historyAllowedSkillIds)
      markComposerDraftChanged(currentDraftKey)
      setDraftDoc(normalized.doc)
      setHistoryBrowsingKey(currentDraftKey)
      setHistoryStatus(
        `History item ${cursor + 1} of ${navigation.entries.length}${
          normalized.unavailableSkillNames.length > 0
            ? `. ${normalized.unavailableSkillNames.map((name) => `/${name}`).join(', ')} unavailable`
            : ''
        }`
      )
      return true
    },
    [
      attachmentTransfers.length,
      attachments.length,
      catalogSkillIds,
      composerHistoryRef,
      composerHistoryEntries,
      currentDraftKey,
      draftDoc,
      historyAllowedSkillIds,
      historySkillCatalogReady,
      historySpecialistId,
      loadSkills,
      loadSpecialists,
      markComposerDraftChanged,
      setDraftDoc,
      setHistoryBrowsingKey,
      setHistorySkillCatalogReady,
      setHistoryStatus,
      specialistCatalogLoaded,
      t
    ]
  )

  // Catalog or Specialist policy can change after a prompt was recalled; remove newly-invalid chips
  // before the user can send a turn that the runtime would reject after optimistic append.
  useEffect(() => {
    if (
      historyBrowsingKey !== currentDraftKey ||
      !historySkillCatalogReady ||
      (historySpecialistId !== undefined && !specialistCatalogLoaded)
    ) {
      return
    }
    const navigation = composerHistoryRef.current[currentDraftKey]
    const cursor = navigation?.entries.findIndex((entry) => entry.id === navigation.cursorId) ?? -1
    const entry = navigation?.entries[cursor]
    if (!navigation || !entry) return
    const normalized = normalizeHistorySkills(entry.doc, catalogSkillIds, historyAllowedSkillIds)
    if (JSON.stringify(normalized.doc) !== JSON.stringify(draftDoc)) {
      markComposerDraftChanged(currentDraftKey)
      setDraftDoc(normalized.doc)
    }
    setHistoryStatus(
      `History item ${cursor + 1} of ${navigation.entries.length}${
        normalized.unavailableSkillNames.length > 0
          ? `. ${normalized.unavailableSkillNames.map((name) => `/${name}`).join(', ')} unavailable`
          : ''
      }`
    )
  }, [
    catalogSkillIds,
    currentDraftKey,
    draftDoc,
    historyAllowedSkillIds,
    historyBrowsingKey,
    historySkillCatalogReady,
    historySpecialistId,
    markComposerDraftChanged,
    specialistCatalogLoaded
  ])

  // A Branch switch or deleted starter source replaces the visible history projection; abandon the
  // frozen round and restore its scratch instead of exposing prompts from a no-longer-visible source.
  useEffect(() => {
    if (historyBrowsingKey !== currentDraftKey) return
    const navigation = composerHistoryRef.current[currentDraftKey]
    if (!navigation) return
    const visibleIds = new Set(composerHistoryEntries.map((entry) => entry.id))
    const frozenSourcesStillVisible = navigation.entries.every((entry) => visibleIds.has(entry.id))
    if (
      frozenSourcesStillVisible &&
      (!activeSession || navigation.entries.length === composerHistoryEntries.length)
    ) {
      return
    }
    delete composerHistoryRef.current[currentDraftKey]
    markComposerDraftChanged(currentDraftKey)
    setDraftDoc(navigation.scratch)
    setHistoryBrowsingKey(undefined)
    setHistoryStatus(t('ws.draftRestored'))
  }, [
    activeSession,
    composerHistoryEntries,
    currentDraftKey,
    historyBrowsingKey,
    markComposerDraftChanged,
    t
  ])
  // 「这个会话有计划吗」每次**打开**只问一次。
  //
  // 这个问题的答案只与「打开的是哪个会话」有关（外加一种真实的迁移：状态进入等批准 —— 下面那条修复
  // 路线要靠它），而 effect 原来的依赖是整个 `activeSession` 对象。修一次卡住的会话会让这个对象换一次
  // 身份（`finishRun` 改状态），于是同一次「打开」里会再问一遍，把刚刚拿到的答案重新取一次：主进程每次
  // 回答都要进全局持久化队列、把会话 JSON 整份读出来解析（真机 `acp:get-plan-projection` 726 条 ≥50ms、
  // 中位 3,825ms），而这次重问没有任何新信息。账本按「打开」重置：切走再切回来算新的一次打开。
  const planAskLedger = useRef<{ sessionId: string; askedStatuses: Set<string> }>({
    sessionId: '',
    askedStatuses: new Set()
  })
  const planAskSessionId = activeSession?.id
  const planAskProjectId = activeSession?.projectId
  const planAskStatus = activeSession?.status
  const planAskHasPlan = Boolean(activeSession?.activePlanProjection)
  useEffect(() => {
    const getPlanProjection = window.api.acp?.getPlanProjection
    if (!planAskSessionId || !planAskProjectId || planAskHasPlan || !getPlanProjection) {
      return
    }
    if (planAskLedger.current.sessionId !== planAskSessionId) {
      planAskLedger.current = { sessionId: planAskSessionId, askedStatuses: new Set() }
    }
    const askedStatus = planAskStatus ?? 'unknown'
    if (planAskLedger.current.askedStatuses.has(askedStatus)) return
    planAskLedger.current.askedStatuses.add(askedStatus)
    let cancelled = false
    void getPlanProjection(planAskProjectId, planAskSessionId)
      .then((projection) => {
        if (cancelled) return
        if (projection) {
          setActivePlanProjection(planAskSessionId, projection)
          return
        }
        const current = useSessionStore
          .getState()
          .sessions.find((session) => session.id === planAskSessionId)
        if (current?.status === 'waiting-plan-approval' && !current.activePlanProjection) {
          useSessionStore.getState().finishRun(planAskSessionId)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [planAskSessionId, planAskProjectId, planAskStatus, planAskHasPlan, setActivePlanProjection])
  // The read-only posture an imported session carries, read from the record beside it whenever the
  // session is opened: the session itself says where it came from and that nothing here verified it —
  // not only the dialog that once imported it. The read is keyed on the two identities below (never on
  // the session object, which the store replaces on every committed chunk); the hook drops an answer
  // that no longer belongs to the session on screen.
  const importPosture = useSessionImportPosture(activeSession?.projectId, activeSession?.id)
  const activeSessionHasSendPreparation = activeSession
    ? sendPreparationInFlightSessionIds.includes(activeSession.id)
    : false
  const activeSessionHasRuntimeInteraction = activeSession
    ? promptInFlightSessionIds.includes(activeSession.id) || activeSessionHasSendPreparation
    : false
  const canArchiveSession = (session: ChatSession): boolean => {
    const hasUnfinishedTransfer = (transfers: readonly ComposerUploadTransfer[]): boolean =>
      transfers.some(
        (transfer) =>
          transfer.status === 'queued' ||
          transfer.status === 'uploading' ||
          transfer.status === 'cancelling'
      )

    return (
      isSessionPersistenceReady &&
      !session.isPending &&
      session.archivedAt === undefined &&
      !archivingSessionIds.has(session.id) &&
      !sessionDeletionInProgressIds.has(session.id) &&
      !promptInFlightSessionIds.includes(session.id) &&
      !sendPreparationInFlightSessionIds.includes(session.id) &&
      session.status !== 'running' &&
      session.status !== 'waiting-permission' &&
      session.status !== 'waiting-plan-approval' &&
      !hasUnfinishedTransfer(
        session.id === activeSessionId
          ? attachmentTransfers
          : (composerDraftsRef.current[session.id]?.attachmentTransfers ?? [])
      )
    )
  }
  const visiblePermissionRequests = useMemo(
    () => getVisiblePermissionRequests(pendingPermissions, activeSession?.id),
    [activeSession?.id, pendingPermissions]
  )
  // Structured clarification (ACP elicitation) cards, scoped to the visible session. The broker
  // broadcasts each pending request on its own channel; the renderer keeps a local copy until the
  // user answers, declines, or the broker settles it (returns false on respond).
  const [pendingElicitations, setPendingElicitations] = useState<ElicitationRequestView[]>([])
  useEffect(() => {
    // Optional for surfaces whose preload predates the elicitation channel (and tests that mock
    // window.api partially): without the capability there is nothing to subscribe to.
    return window.api.acp?.onElicitationRequest?.((request) => {
      setPendingElicitations((current) => [
        ...current.filter((item) => item.id !== request.id),
        request
      ])
    })
  }, [])
  // Blocked egress destinations broadcast by the main process surface as in-conversation cards;
  // answering settles the suspended request (deny / allow once / allow always).
  //
  // A card must not outlive the request behind it. The proxy refuses a suspended request when its deadline
  // passes (APPROVAL_TIMEOUT_MS in net/egress-proxy.ts) and the main process reports that deadline as
  // `expiresInSec` — so the card is retired on it. Before this, only `settled === true` removed a card and
  // the call had no `.catch`, so a request that had already timed out left three buttons that settled
  // nothing and never went away: a control that looks live but cannot do anything. The refusal itself is not
  // hidden by retiring the card — the proxy answers 403 to the child process, so the notebook's own output
  // carries the failure, and retrying raises a fresh card.
  const [pendingEgressApprovalEntries, setPendingEgressApprovalEntries] = useState<
    Array<{ sessionId: string | undefined; request: EgressApprovalRequest }>
  >([])
  // The conversation a card belongs to. A card raised in one conversation must not follow the user
  // into another one (measured: it stayed on screen after switching conversations and reappeared in a
  // brand-new conversation of the same project, where nothing could answer it).
  const activeSessionIdRef = useRef<string | undefined>(undefined)
  // Deadlines that already passed. Such a request is refused by the proxy, and the card states that instead of
  // vanishing without a word.
  const [expiredEgressApprovals, setExpiredEgressApprovals] = useState<string[]>([])
  const expireEgressApproval = useCallback((requestId: string): void => {
    setExpiredEgressApprovals((current) =>
      current.includes(requestId) ? current : [...current, requestId]
    )
  }, [])
  const dropEgressApproval = useCallback((requestId: string): void => {
    setPendingEgressApprovalEntries((current) =>
      current.filter((entry) => entry.request.requestId !== requestId)
    )
  }, [])
  // How long a card stays after its deadline with the "already refused" note before it goes away by
  // itself. Measured 2026-12-23: an expired card stayed in the conversation for the rest of the
  // session — and followed the user into a new conversation in the same project — so a dead request
  // kept asking them to answer. The notebook's own output already records the refusal, so the card is
  // only worth a short note and must not outlive the conversation that raised it.
  const EGRESS_EXPIRED_CARD_LINGER_MS = 6_000
  useEffect(() => {
    const deadlines = new Map<string, ReturnType<typeof setTimeout>>()
    const dismissals = new Map<string, ReturnType<typeof setTimeout>>()
    const unsubscribe = window.api.egress?.onApprovalRequest?.((request) => {
      setPendingEgressApprovalEntries((current) => [
        ...current.filter((entry) => entry.request.requestId !== request.requestId),
        { sessionId: activeSessionIdRef.current, request }
      ])
      const previous = deadlines.get(request.requestId)
      if (previous) clearTimeout(previous)
      deadlines.set(
        request.requestId,
        setTimeout(
          () => {
            deadlines.delete(request.requestId)
            expireEgressApproval(request.requestId)
            dismissals.set(
              request.requestId,
              setTimeout(() => {
                dismissals.delete(request.requestId)
                dropEgressApproval(request.requestId)
              }, EGRESS_EXPIRED_CARD_LINGER_MS)
            )
          },
          Math.max(0, request.expiresInSec) * 1000
        )
      )
    })

    return () => {
      for (const timer of deadlines.values()) clearTimeout(timer)
      for (const timer of dismissals.values()) clearTimeout(timer)
      unsubscribe?.()
    }
  }, [expireEgressApproval, dropEgressApproval])
  const respondToEgressApproval = useCallback(
    (requestId: string, decision: EgressApprovalDecision): void => {
      void window.api.egress
        .respondApproval({ requestId, decision })
        .then((settled) => {
          // Either way the card goes: answered, or already settled by the proxy's own deadline. Keeping a
          // card up after the request is gone is what turned a dead control into a mute one.
          if (!settled) {
            console.warn('egress approval was no longer pending', { requestId, decision })
          }
          dropEgressApproval(requestId)
        })
        .catch((error: unknown) => {
          // A rejected invoke used to be swallowed by `void …then(…)`: no card change, no message, nothing.
          console.warn('egress approval could not be delivered', {
            requestId,
            decision,
            detail: error instanceof Error ? error.message : String(error)
          })
          dropEgressApproval(requestId)
        })
    },
    [dropEgressApproval]
  )
  const respondToElicitation = useCallback(
    (elicitationId: string, action: 'accept' | 'decline', answers?: ElicitationAnswer): void => {
      void window.api.acp.respondElicitation({ elicitationId, action, answers }).then((settled) => {
        if (settled) {
          setPendingElicitations((current) => current.filter((item) => item.id !== elicitationId))
        }
      })
    },
    []
  )
  const visibleElicitations = useMemo(
    () => pendingElicitations.filter((request) => request.sessionId === activeSession?.id),
    [activeSession?.id, pendingElicitations]
  )
  // Annotation staging: user-selected workspace context cards attached to the next message.
  const addAnnotation = useCallback((source: string, text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    setPendingAnnotations((current) => {
      if (current.length >= ANNOTATION_MAX_PER_MESSAGE) return current
      return [
        ...current,
        {
          id: `annotation-${Date.now()}-${current.length}`,
          kind: 'text',
          source: source.slice(0, ANNOTATION_MAX_SOURCE_LENGTH),
          text: trimmed.slice(0, ANNOTATION_MAX_TEXT_LENGTH),
          createdAt: Date.now()
        }
      ]
    })
  }, [])
  // Image region annotations arrive from the per-image region picker with a normalized region.
  const addImageAnnotation = useCallback(
    (image: AnnotationImageRef, region: AnnotationRegion) => {
      if (!isValidAnnotationRegion(region)) return
      setPendingAnnotations((current) => {
        if (current.length >= ANNOTATION_MAX_PER_MESSAGE) return current
        return [
          ...current,
          {
            id: `annotation-${Date.now()}-${current.length}`,
            kind: 'image',
            source: t('ws.annotationImageRegionLabel'),
            image: { mediaPath: image.mediaPath.slice(0, ANNOTATION_MAX_SOURCE_LENGTH) },
            region,
            createdAt: Date.now()
          }
        ]
      })
    },
    [t]
  )
  const removeAnnotation = useCallback((annotationId: string) => {
    setPendingAnnotations((current) => current.filter((item) => item.id !== annotationId))
  }, [])
  // User-linked folder grants dialog (`@path/to/folder`): grant management + agent read access.
  const [folderGrantsOpen, setFolderGrantsOpen] = useState(false)
  const activeNotebookReference = activeSession ? notebookReferences[activeSession.id] : undefined
  const activePermissionProfile =
    activeSession?.permissionProfile ?? newConversationPermissionProfile
  const activePermissionProfileState = activeSession
    ? permissionProfiles?.[activeSession.id]
    : undefined
  // Session grants only exist for a bound Agent session; new conversations have none yet.
  const activePermissionGrants = activeSession ? (permissionGrants?.[activeSession.id] ?? []) : []
  const activeContextUsage = activeSession
    ? (contextUsageBySession?.[activeSession.id] ?? activeSession.contextUsage)
    : undefined
  const activeSessionSupportsNativeCompaction = activeSession
    ? nativeContextCompactionSessionIds?.includes(activeSession.id) === true
    : false
  // Auto-review is on by default: an existing session is disabled only when explicitly turned off;
  // a new conversation starts from the draft toggle, which also starts on.
  const activeAutoReviewEnabled = activeSession
    ? activeSession.autoReviewEnabled !== false
    : newConversationAutoReviewEnabled
  const activeDelegationEnabled = activeSession
    ? activeSession.delegationEnabled !== false
    : newConversationDelegationEnabled
  // Per-session enabled compute hosts (providerIds like "ssh:<alias>"). Empty when no host is selected.
  // New conversations use the draft state, which is cleared when a new conversation draft is started.
  const activeEnabledComputeHosts = activeSession
    ? (activeSession.enabledComputeHosts ?? [])
    : newConversationEnabledComputeHosts
  // True while any review for the active session is in the 'running' lifecycle.
  // Select the Project-scoped review array so pushes stay reactive without cross-Project collisions.
  const activeSessionId = activeSession?.id
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId
  }, [activeSessionId])
  // Cards are scoped to the conversation that raised them: the state keeps every request (the proxy may
  // still settle it), but only the visible conversation's cards are rendered.
  const visiblePendingEgressApprovals = useMemo(
    () =>
      pendingEgressApprovalEntries
        .filter((entry) => entry.sessionId === activeSessionId)
        .map((entry) => entry.request),
    [pendingEgressApprovalEntries, activeSessionId]
  )
  const visibleExpiredEgressApprovals = useMemo(() => {
    const visibleIds = new Set(visiblePendingEgressApprovals.map((request) => request.requestId))
    return expiredEgressApprovals.filter((requestId) => visibleIds.has(requestId))
  }, [expiredEgressApprovals, visiblePendingEgressApprovals])
  // Auto-continuation of an approved Plan. Measured 2026-12-23 (the user's report, and every one of the
  // sessions they sent): a Plan approved in one turn had its first step recorded and then the turn
  // ended, and nothing asked the agent for the next step — the Plan sat at step 1 of 6 until the user
  // typed again, and typing again did not help either: the execution binding belongs to the approving
  // interaction, so a fresh turn could not call update_step_status (`continuation-required`). Here the
  // renderer, after a turn of the visible session ends, re-sends the continuation through the same
  // authorized path the approve button uses (`planContinuation` without a pending action = continue the
  // already-approved Plan). Bounded: at most 12 continuations per Plan version, and two consecutive
  // turns without a newly completed step leave the Plan to the user; a user cancel disarms it.
  const planAutoContinueRef = useRef<{
    sessionId?: string
    artifactVersionId?: string
    attempts: number
    lastCompleted: number
    stalled: number
  }>({ attempts: 0, lastCompleted: 0, stalled: 0 })
  const planAutoContinueCancelledRef = useRef<Set<string>>(new Set())
  const previousPromptInFlightRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const nowInFlight = new Set(promptInFlightSessionIds)
    const previous = previousPromptInFlightRef.current
    previousPromptInFlightRef.current = nowInFlight
    for (const endedSessionId of previous) {
      if (nowInFlight.has(endedSessionId)) continue
      if (planAutoContinueCancelledRef.current.has(endedSessionId)) {
        planAutoContinueCancelledRef.current.delete(endedSessionId)
        continue
      }
      if (!activeSession || endedSessionId !== activeSession.id) continue
      const plan = selectActiveBranchPlan(activeSession)
      if (!plan || plan.approval !== 'approved') continue
      if (plan.lifecycle === 'completed' || plan.lifecycle === 'rejected') continue
      // An interrupted Plan may only be resumed on an explicit user continuation.
      if (plan.requiresExplicitContinuation) continue
      const unfinished = plan.counts.steps - plan.counts.completed
      if (unfinished <= 0) continue
      const state = planAutoContinueRef.current
      if (
        state.sessionId !== activeSession.id ||
        state.artifactVersionId !== plan.artifactVersionId
      ) {
        planAutoContinueRef.current = {
          sessionId: activeSession.id,
          artifactVersionId: plan.artifactVersionId,
          attempts: 0,
          lastCompleted: plan.counts.completed,
          stalled: 0
        }
      }
      const current = planAutoContinueRef.current
      if (current.attempts >= 12) continue
      if (plan.counts.completed > current.lastCompleted) {
        current.lastCompleted = plan.counts.completed
        current.stalled = 0
      } else {
        current.stalled += 1
      }
      if (current.stalled >= 2) continue
      current.attempts += 1
      void sendMessage({
        sessionId: activeSession.id,
        text: t('ws.planAutoContinue'),
        planContinuation: {
          artifactVersionId: plan.artifactVersionId,
          revision: plan.revision
        },
        attachments: [],
        cwd: activeSession.cwd,
        projectId: activeSession.projectId,
        projectName: activeSession.projectId,
        permissionProfile: activeSession.permissionProfile ?? DEFAULT_PERMISSION_PROFILE
      })
    }
  }, [promptInFlightSessionIds, activeSession, sendMessage, t])
  const isReviewing = useReviewStore((state) => {
    if (!activeSessionId) return false
    const reviews = selectProjectSessionReviews(
      state.reviewsBySession,
      activeSession?.projectId,
      activeSessionId
    )
    return reviews.some((review) => review.lifecycle === 'running')
  })
  // "Request review" is disabled when:
  //   - there is no active session or no completed agent turn yet, OR
  //   - the last turn already has a NON-STALE review (no duplicate reviews), OR
  //   - any review for this session is currently running (no concurrency).
  // A stale last-turn review (its turn changed after it ran) does NOT disable the button — re-running
  // is the explicit refresh path the stale notice points the user to.
  const isRequestReviewDisabled = useReviewStore((state) => {
    if (!activeSessionId) return true
    if (!activeSession) return true
    const lastAgentMessage = [...activeSession.messages].reverse().find((m) => m.role === 'agent')
    if (!lastAgentMessage) return true
    if (isReviewing) return true
    const reviews = selectProjectSessionReviews(
      state.reviewsBySession,
      activeSession.projectId,
      activeSessionId
    )
    // Newest-first, so find() returns the most recent review for the last turn. Only a fresh,
    // completed verdict blocks a new review; a stale one (turn changed) or an errored one must stay
    // retriable so the user isn't stuck without any review entry point.
    const lastTurnReview = reviews.find((r) => r.turnMessageId === lastAgentMessage.id)
    if (lastTurnReview && lastTurnReview.lifecycle === 'complete' && !lastTurnReview.stale) {
      return true
    }
    return false
  })
  const handleReviewUpdate = useReviewStore((state) => state.handleReviewUpdate)
  // Composer controls follow only the selected session and persistence readiness.
  const canEditDraft =
    isSessionPersistenceReady &&
    !activeSessionHasSendPreparation &&
    activeSession?.status !== 'waiting-plan-approval'
  const isUploadingAttachments = attachmentTransfers.some(
    (transfer) =>
      transfer.status === 'queued' ||
      transfer.status === 'uploading' ||
      transfer.status === 'cancelling'
  )
  // Sending is disabled while the current session is running, awaiting a decision, or locked by the
  // fix loop (fixLoopActive). The fix loop lock persists across both the reviewer-review sub-phase and
  // the main agent-fix sub-phase; typing does not override the lock.
  const canSendMessage =
    isSessionPersistenceReady &&
    attachmentTransfers.length === 0 &&
    (!docIsEmpty(draftDoc) || attachments.length > 0) &&
    activeSession?.status !== 'running' &&
    activeSession?.status !== 'waiting-permission' &&
    !activeSessionHasRuntimeInteraction &&
    !activeSession?.fixLoopActive &&
    // A graph-integrity failure keeps only the in-memory terminal projection. Require restart before
    // another prompt can mutate or persist this Session over its last valid durable Branch graph.
    !activeSession?.conversationGraphSyncBlocked &&
    // Auto-recovery drops the session to idle while it resets context and replays the transcript; block
    // sends in that window so a manual prompt can't race the recovery resend into the same session.
    !activeSession?.compacting &&
    // Block while the reconfigure barrier is running (async, between Enter and sendMessage). This
    // prevents a second Enter press from racing the first one through the same pending-switch barrier.
    !barrierInFlightSessions.has(activeSession?.id ?? '')

  // Make the composer-owned mention capability available to Global Search without exposing its draft.
  // The value is transient and Project-scoped; cleanup prevents a stale Project from accepting an
  // Artifact after navigation.
  useEffect(() => {
    if (!activeProjectId) {
      setArtifactMentionAvailability(undefined)
      return
    }
    setArtifactMentionAvailability({
      projectId: activeProjectId,
      canMention: canEditDraft && docArtifactCount(draftDoc) < MAX_COMPOSER_ARTIFACT_MENTIONS
    })
    return () => setArtifactMentionAvailability(undefined)
  }, [activeProjectId, canEditDraft, draftDoc, setArtifactMentionAvailability])

  // Global Search can only request a same-Project mention. Consume it once in the composer owner so
  // a palette never reaches into this page's local draft state or carries a reference across routing.
  useEffect(() => {
    if (!pendingArtifactMention) return
    const file = consumeArtifactMention()
    if (!file || file.projectId !== activeProjectId || !canEditDraft) return

    changeComposerDraftDoc(
      appendArtifactMention(draftDoc, {
        id: file.id,
        name: file.name,
        path: file.path,
        source: file.source,
        mimeType: file.mimeType,
        versionId: file.sourceVersionId
      })
    )
  }, [
    activeProjectId,
    canEditDraft,
    changeComposerDraftDoc,
    consumeArtifactMention,
    draftDoc,
    pendingArtifactMention
  ])
  // Re-editing a sent prompt is allowed under the same settled-run conditions as sending, so the
  // resent prompt can never overlap an in-flight turn, permission wait, fix loop, or compaction.
  const canEditMessage =
    isSessionPersistenceReady &&
    attachmentTransfers.length === 0 &&
    activeSession?.status !== 'running' &&
    activeSession?.status !== 'waiting-permission' &&
    !activeSessionHasRuntimeInteraction &&
    !isReviewing &&
    !activeSession?.fixLoopActive &&
    !activeSession?.conversationGraphSyncBlocked &&
    !activeSession?.compacting &&
    !sessionDeletionInProgressIds.has(activeSession?.id ?? '')
  // Perf only (no-op outside a perf spec): names which input moved, since each move writes the store.
  recordEditInputs({
    persistence: isSessionPersistenceReady,
    transfers: attachmentTransfers.length,
    status: activeSession?.status ?? 'none',
    runtimeInteraction: activeSessionHasRuntimeInteraction,
    reviewing: isReviewing,
    fixLoop: Boolean(activeSession?.fixLoopActive),
    graphSync: Boolean(activeSession?.conversationGraphSyncBlocked),
    compacting: Boolean(activeSession?.compacting),
    deleting: sessionDeletionInProgressIds.has(activeSession?.id ?? '')
  })
  const canEditMessageRef = useRef(canEditMessage)
  useLayoutEffect(() => {
    canEditMessageRef.current = canEditMessage
  }, [canEditMessage])
  useEffect(() => {
    const sessionId = activeSession?.id
    if (!sessionId) return
    useSessionStore.getState().setBranchSwitchBlocked(sessionId, !canEditMessage)
    // The reset belongs to unmount / session change only. Cleaning up on every value change wrote
    // `false` and then `true` for each flip, doubling the commits this flag produces.
  }, [activeSession?.id, canEditMessage])
  useEffect(() => {
    const sessionId = activeSession?.id
    if (!sessionId) return
    return () => useSessionStore.getState().setBranchSwitchBlocked(sessionId, false)
  }, [activeSession?.id])
  const canChangeAgentControls =
    isSessionPersistenceReady &&
    activeSession?.status !== 'running' &&
    activeSession?.status !== 'waiting-permission' &&
    !activeSessionHasRuntimeInteraction &&
    !activeSession?.compacting
  const canChangePermissionProfile =
    isSessionPersistenceReady && !activeSessionHasSendPreparation && !activeSession?.compacting
  const canCompactContext =
    isSessionPersistenceReady &&
    activeSessionSupportsNativeCompaction &&
    activeSession?.status === 'idle' &&
    !activeSessionHasRuntimeInteraction &&
    !activeSession.interrupted &&
    !activeSession.fixLoopActive &&
    !activeSession.compacting
  const compactContextDisabledReason = !activeSessionSupportsNativeCompaction
    ? t('ws.reconnectBeforeCompacting')
    : activeSession?.status === 'error'
      ? t('ws.resolveErrorBeforeCompacting')
      : t('ws.waitForActivityBeforeCompacting')
  const visibleActionError = attachmentError ?? exportError ?? (activeSession ? null : actionError)

  const compactActiveContext = useCallback((): void => {
    if (!activeSession || !canCompactContext) return
    void compactContext?.(activeSession.id)
  }, [activeSession, canCompactContext, compactContext])

  // The workspace requires an active project; if none is set (e.g. after a project delete), go home.
  useEffect(() => {
    if (!activeProjectId) goHome('automatic')
  }, [activeProjectId, goHome])

  useEffect(() => {
    if (activeProject?.archivedAt === undefined) return
    clearSelection()
    goHome('automatic')
  }, [activeProject?.archivedAt, clearSelection, goHome])

  // Switches the preview panel to the active project's own tabs (never another project's stale
  // previews) and persists/restores each project's panel state across switches and restarts.
  usePreviewPersistence(activeProjectId, isSessionPersistenceReady)

  // Clear the consumed `Chat with agent` prefill intent from the store once it has been applied in the
  // render phase above, so a later normal open starts fresh. (Calling a store action — not a React
  // setter — so this does not trip the set-state-in-effect rule.)
  useEffect(() => {
    if (pendingCustomizePrefill !== undefined) consumeCustomizePrefill()
  }, [pendingCustomizePrefill, consumeCustomizePrefill])

  // History can revive executable Skill chips, so resolve the catalog before recalling such entries.
  useEffect(() => {
    if (!window.api?.settings?.listSkills) return
    let active = true
    void loadSkills()
      .then(() => {
        if (active) setHistorySkillCatalogReady(true)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [loadSkills])

  // Escape closes the mobile navigation drawer without touching the active session or draft.
  useEffect(() => {
    if (!isMobile || !isMobileSidebarOpen) return

    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setIsMobileSidebarOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [isMobile, isMobileSidebarOpen])
  // Save the outgoing draft and load the incoming one whenever the selected session changes, covering
  // every selection path (session list, new conversation, project switch, deletes) in one place.
  useEffect(() => {
    const previousDraftKey = previousDraftKeyRef.current

    if (currentDraftKey === previousDraftKey) return

    const outgoingHistory = composerHistoryRef.current[previousDraftKey]
    composerDraftsRef.current[previousDraftKey] = {
      doc: outgoingHistory?.scratch ?? draftDoc,
      attachments,
      attachmentTransfers
    }
    delete composerHistoryRef.current[previousDraftKey]
    setHistoryBrowsingKey(undefined)
    setHistoryStatus('')
    // When the selection lands on the New Conversation key while a `Chat with agent` prefill is
    // pending for the active project, the render-phase consumer above has already set the exact
    // `/customize` doc. This effect runs AFTER that render-phase write, so loading the stored/empty
    // draft here would clobber the prefill (the last writer wins). Bail out instead: advance the
    // tracked key so a later switch still saves the prefill draft, and clear any attachments that
    // leaked from the previously-selected session so the fresh draft starts clean.
    const customizePrefillPending =
      currentDraftKey === newConversationDraftKey &&
      pendingCustomizePrefill !== undefined &&
      pendingCustomizePrefill === activeProjectId
    if (customizePrefillPending) {
      // The render-phase consumer above has already landed the exact `/customize` doc. Only the
      // attachments need clearing here (they may have leaked from the previously-selected session).
      // Do NOT reload the stored/empty draft doc — that would clobber the prefill (last writer wins).
      const freshDraft = composerDraftsRef.current[currentDraftKey] ?? {
        doc: emptyDoc,
        attachments: [],
        attachmentTransfers: []
      }
      setAttachments(freshDraft.attachments)
      setAttachmentTransfers(freshDraft.attachmentTransfers)
      previousDraftKeyRef.current = currentDraftKey
      return
    }
    const nextDraft = composerDraftsRef.current[currentDraftKey] ?? {
      doc: emptyDoc,
      attachments: [],
      attachmentTransfers: []
    }
    setDraftDoc(nextDraft.doc)
    setAttachments(nextDraft.attachments)
    setAttachmentTransfers(nextDraft.attachmentTransfers)
    previousDraftKeyRef.current = currentDraftKey
  }, [
    currentDraftKey,
    newConversationDraftKey,
    draftDoc,
    attachments,
    attachmentTransfers,
    pendingCustomizePrefill,
    activeProjectId
  ])

  // The first agent-side notebook call promotes a notebook entry into the composer status bar.
  useEffect(() => {
    const removeNotebookAvailableListener = window.api.notebook.onAvailable((notebook) => {
      setNotebookReferences((references) => ({
        ...references,
        [notebook.sessionId]: notebook
      }))
      upsertPreviewItem(createNotebookPreviewItem(notebook))
    })

    return () => {
      removeNotebookAvailableListener()
    }
  }, [upsertPreviewItem])

  // Subscribe to reviewer lifecycle updates so the card and Reviewing indicator stay live.
  useEffect(() => {
    const removeUpdatedListener = window.api.reviewer.onUpdated(handleReviewUpdate)

    return () => {
      removeUpdatedListener()
    }
  }, [handleReviewUpdate])

  // Subscribe to the loop-guard channel: suppress the next auto-review when the [Auditor]
  // correction prompt is about to fire, so the correction turn's stop does not re-trigger a review.
  // A clear=true event cancels that suppression if the correction turn failed to send.
  useEffect(() => {
    const removeSuppressListener = window.api.reviewer.onSuppressNextAutoReview(
      ({ projectId, appSessionId, clear }) => {
        if (projectId !== scopedProjectId) return
        if (clear) {
          clearSuppressNextAutoReview(appSessionId)
        } else {
          suppressNextAutoReview(appSessionId)
        }
      }
    )

    return () => {
      removeSuppressListener()
    }
  }, [scopedProjectId])

  // Subscribe to fix loop lifecycle events from the main process. When a fix loop starts for a
  // session, set fixLoopActive=true to disable the send button. When it ends or is aborted, clear
  // the flag. The lock is per-session: other sessions remain interactive.
  useEffect(() => {
    const removeStartListener = window.api.reviewer.onFixLoopStart(
      ({ projectId, appSessionId }) => {
        if (projectId === scopedProjectId) setFixLoopActive(appSessionId, true)
      }
    )
    const removeEndListener = window.api.reviewer.onFixLoopEnd(({ projectId, appSessionId }) => {
      if (projectId === scopedProjectId) setFixLoopActive(appSessionId, false)
    })

    return () => {
      removeStartListener()
      removeEndListener()
    }
  }, [scopedProjectId, setFixLoopActive])

  // The availability event only fires while the agent is live, so a session opened after relaunch
  // would lose its notebook entry until the next call. Probe persisted run.json on selection to
  // restore the composer entry immediately for any session that has used the notebook before.
  const activeSessionCwd = activeSession?.cwd
  // Notebooks are stored per project id (notebooks/<projectId>/<sessionId>), so the probe must pass
  // the session's project or it would look under the default project name and never find run.json.
  const activeSessionProjectId = activeSession?.projectId
  useEffect(() => {
    if (!activeSessionId) return

    let cancelled = false

    void window.api.notebook
      .getReference({
        sessionId: activeSessionId,
        workspaceCwd: activeSessionCwd ?? '',
        projectName: activeSessionProjectId
      })
      .then((reference) => {
        if (cancelled || !reference) return

        // Never clobber a reference the live availability event may have set in the meantime.
        setNotebookReferences((references) =>
          references[activeSessionId] ? references : { ...references, [activeSessionId]: reference }
        )
      })
      .catch((error) => {
        console.warn(t('ws.notebookHydrationFailed'), error)
      })

    return () => {
      cancelled = true
    }
  }, [activeSessionId, activeSessionCwd, activeSessionProjectId, t])

  // Sync the active session's enabled compute hosts to the main-process registry when switching
  // sessions. The registry is the runtime source for list_compute RPC ops; the session JSON is the
  // durable source. Toggle updates also sync directly in handleComputeHostToggle.
  useEffect(() => {
    if (!activeSessionId) return
    // Read from store snapshot to avoid stale closure on activeEnabledComputeHosts.
    const session = useSessionStore.getState().sessions.find((s) => s.id === activeSessionId)
    void window.api.compute
      .enabledHostsSet(activeSessionId, session?.enabledComputeHosts ?? [])
      .catch((err: unknown) => {
        console.warn(t('ws.syncComputeHostsFailed'), err)
      })
    // Only re-run when the active session changes (session switch). Toggle handler syncs directly.
  }, [activeSessionId, t])

  // Deletes staged files when the user abandons the current composer draft.
  const deleteAttachmentFiles = (items: UploadedAttachment[]): void => {
    if (items.length === 0) return

    void Promise.all(
      items.map((attachment) => window.api.uploads.deleteUpload({ path: attachment.path }))
    ).catch((error) => {
      setAttachmentError(getErrorMessage(error))
    })
  }

  const updateDraftTransfers = (
    draftKey: string,
    update: (transfers: ComposerUploadTransfer[]) => ComposerUploadTransfer[]
  ): void => {
    if (previousDraftKeyRef.current === draftKey) {
      setAttachmentTransfers(update)
      return
    }

    const draft = composerDraftsRef.current[draftKey]
    if (draft) draft.attachmentTransfers = update(draft.attachmentTransfers)
  }

  const commitDraftAttachment = (
    draftKey: string,
    transferId: string,
    attachment: UploadedAttachment
  ): void => {
    const deletionCleanup = sessionDeletionCleanupRef.current[draftKey]
    if (deletionCleanup) {
      deletionCleanup.attachmentTransfers = deletionCleanup.attachmentTransfers.filter(
        (transfer) => transfer.transferId !== transferId
      )
      deletionCleanup.attachments.push(attachment)
    }

    if (previousDraftKeyRef.current === draftKey) {
      setAttachmentTransfers((transfers) =>
        transfers.filter((transfer) => transfer.transferId !== transferId)
      )
      setAttachments((currentAttachments) => [...currentAttachments, attachment])
      return
    }

    const draft = composerDraftsRef.current[draftKey]
    if (!draft) return
    draft.attachmentTransfers = draft.attachmentTransfers.filter(
      (transfer) => transfer.transferId !== transferId
    )
    draft.attachments.push(attachment)
  }

  // Keeps New as a local draft reset after persistence hydration has selected restored sessions.
  const openNewConversation = (): void => {
    if (!isSessionPersistenceReady) return

    // The draft effect saves the outgoing doc/attachments and restores the new-conversation state.
    setAttachmentError(null)
    setNewConversationPermissionProfile(defaultPermissionProfile)
    setNewConversationAutoReviewEnabled(false)
    setNewConversationEnabledComputeHosts([])
    useNavigationStore.getState().recordUserNavigation()
    setNewConversationSpecialistId(undefined)
    clearSelection()
  }

  // Synchronizes the hidden chat session id with the selected session list item.
  const openSession = (sessionId: string): void => {
    // The draft effect saves the outgoing doc/attachments and restores the target session's state.
    setAttachmentError(null)
    useNavigationStore.getState().openSession(scopedProjectId, sessionId, 'user')
  }

  // Converts selected or pasted files into app-managed uploads before they appear in the composer.
  const stageAttachmentFiles = (files: File[]): void => {
    if (!canEditDraft || files.length === 0) return
    if (files.some((file) => file.type.startsWith('image/')) && !acceptsImageInput) {
      setAttachmentError(t('ws.modelNotConfiguredForImage'))
      return
    }

    // Enforce the size and count limits up front so rejected files are never read or uploaded.
    const { accepted, error } = planComposerAttachmentIntake(
      files,
      attachments.length + attachmentTransfers.length
    )

    setAttachmentError(error)

    if (accepted.length === 0) return

    const draftKey = previousDraftKeyRef.current
    clearComposerHistory(draftKey)
    markComposerDraftChanged(draftKey)
    const pending = accepted.map(
      (file, index): { file: File; transfer: ComposerUploadTransfer } => {
        const name = getUploadFilename(file, index)
        return {
          file,
          transfer: {
            transferId: crypto.randomUUID(),
            name,
            mimeType: file.type || undefined,
            receivedBytes: 0,
            totalBytes: file.size,
            status: 'queued'
          }
        }
      }
    )
    setAttachmentTransfers((transfers) => [
      ...transfers,
      ...pending.map(({ transfer }) => transfer)
    ])
    const deletionCleanup = sessionDeletionCleanupRef.current[draftKey]
    if (deletionCleanup) {
      deletionCleanup.attachmentTransfers.push(...pending.map(({ transfer }) => transfer))
    }

    void (async () => {
      // Serialize files so a multi-select never holds one chunk per attachment in memory at once.
      for (const { file, transfer } of pending) {
        if (cancelledAttachmentTransfersRef.current.delete(transfer.transferId)) continue
        const controller = new AbortController()
        attachmentTransferControllersRef.current[transfer.transferId] = controller
        updateDraftTransfers(draftKey, (transfers) =>
          transfers.map((candidate) =>
            candidate.transferId === transfer.transferId
              ? { ...candidate, status: 'uploading' }
              : candidate
          )
        )

        try {
          const attachment = await stageComposerFile(file, window.api.uploads, {
            transferId: transfer.transferId,
            name: transfer.name,
            signal: controller.signal,
            onProgress: (progress) => {
              updateDraftTransfers(draftKey, (transfers) =>
                transfers.map((candidate) =>
                  candidate.transferId === transfer.transferId
                    ? { ...candidate, ...progress, status: 'uploading' }
                    : candidate
                )
              )
            }
          })
          if (controller.signal.aborted) {
            await Promise.all([
              window.api.uploads.deleteUpload({ path: attachment.path }).catch(() => undefined),
              window.api.uploads
                .abortTransfer({ transferId: transfer.transferId })
                .catch(() => undefined)
            ])
            continue
          }
          commitDraftAttachment(draftKey, transfer.transferId, attachment)
          await window.api.uploads
            .claimLocalFile?.({ transferId: transfer.transferId })
            .catch((error) => console.warn(t('ws.failedToClaimStagedUpload'), error))
        } catch (uploadError) {
          if (controller.signal.aborted) {
            updateDraftTransfers(draftKey, (transfers) =>
              transfers.filter((candidate) => candidate.transferId !== transfer.transferId)
            )
          } else {
            const message = getErrorMessage(uploadError)
            updateDraftTransfers(draftKey, (transfers) =>
              transfers.map((candidate) =>
                candidate.transferId === transfer.transferId
                  ? { ...candidate, status: 'error', error: message }
                  : candidate
              )
            )
            if (previousDraftKeyRef.current === draftKey) setAttachmentError(message)
          }
        } finally {
          delete attachmentTransferControllersRef.current[transfer.transferId]
          cancelledAttachmentTransfersRef.current.delete(transfer.transferId)
        }
      }
    })()
  }

  const cancelAttachmentTransfer = (transfer: ComposerUploadTransfer): void => {
    const draftKey = previousDraftKeyRef.current
    markComposerDraftChanged(draftKey)
    cancelledAttachmentTransfersRef.current.add(transfer.transferId)
    attachmentTransferControllersRef.current[transfer.transferId]?.abort()
    updateDraftTransfers(draftKey, (transfers) =>
      transfers.map((candidate) =>
        candidate.transferId === transfer.transferId
          ? { ...candidate, status: 'cancelling' }
          : candidate
      )
    )
    void window.api.uploads
      .abortTransfer({ transferId: transfer.transferId })
      .catch(() => undefined)
      .finally(() => {
        updateDraftTransfers(draftKey, (transfers) =>
          transfers.filter((candidate) => candidate.transferId !== transfer.transferId)
        )
      })
  }

  // Removes one staged attachment from both local UI state and managed upload storage.
  const removeComposerAttachment = (attachment: UploadedAttachment): void => {
    markComposerDraftChanged()
    setAttachments((currentAttachments) =>
      currentAttachments.filter((item) => item.id !== attachment.id)
    )
    const deletionCleanup = sessionDeletionCleanupRef.current[previousDraftKeyRef.current]
    if (deletionCleanup) {
      deletionCleanup.attachments = deletionCleanup.attachments.filter(
        (item) => item.id !== attachment.id
      )
    }
    void window.api.uploads.deleteUpload({ path: attachment.path }).catch((error) => {
      setAttachmentError(getErrorMessage(error))
    })
  }

  // Resends an inline-edited prompt: the conversation is truncated at the edited message, the agent
  // context resets, and the kept turns replay as a preamble on the resent prompt. The gate mirrors
  // canEditMessage so a resend never overlaps an in-flight turn.
  // `resendEditedMessage` changes identity on every render of the runtime hook, which made this callback —
  // and therefore the transcript container's memo — reject a comparison ~11 times per turn. The container
  // re-walks every row on each of those renders, so the transcript's per-turn cost grew with its length.
  // The bridge keeps the identity stable while still invoking the freshest implementation: the ref is
  // reassigned on every render of this page, which happens at least as often as the old identity churn did.
  const resendEditedMessageRef = useRef(resendEditedMessage)
  // Written during render on purpose (same pattern as `liveActionHandlersRef` in the transcript
  // container): the bridge must call the implementation of the render the user is looking at, and a
  // layout effect would leave one commit's worth of staleness for no benefit. The ref is only ever read
  // from the click handler inside `sendEditedMessage`.
  // eslint-disable-next-line react-hooks/refs -- intentional latest-value write, read only from a click handler
  resendEditedMessageRef.current = resendEditedMessage

  const sendEditedMessage = useCallback(
    (messageId: string, doc: ComposerDoc): void => {
      if (!canEditMessageRef.current || docIsEmpty(doc) || !activeSessionId) return

      void resendEditedMessageRef.current(activeSessionId, messageId, {
        text: docToText(doc),
        parts: doc.nodes,
        forcedSkillIds: docToSkillIds(doc),
        referencedArtifacts: docToArtifactRefs(doc)
      })
    },
    [activeSessionId]
  )

  // Restart recovery intentionally does not revive the expired generate_plan interaction. Each card
  // action starts a fresh user turn bound to the exact pending Plan. Main commits explicit decisions
  // only after activating that turn; feedback receives protected Plan context without authority.
  const respondToRestoredPlan = useCallback(
    async (
      response: { decision: 'approved' | 'rejected' } | { feedback: string }
    ): Promise<void> => {
      const session = activeSessionId
        ? useSessionStore.getState().sessions.find((candidate) => candidate.id === activeSessionId)
        : undefined
      const plan = selectActiveBranchPlan(session)
      if (!session || session.activeRun || plan?.approval !== 'pending') {
        throw new Error(t('ws.planNoLongerAvailable'))
      }
      const pendingAction =
        'feedback' in response
          ? ('review' as const)
          : response.decision === 'approved'
            ? ('approve' as const)
            : ('reject' as const)
      const text =
        'feedback' in response
          ? response.feedback
          : response.decision === 'approved'
            ? t('ws.approvePlanAndContinue')
            : t('ws.dismissPlan')

      const result = await sendMessage({
        sessionId: session.id,
        text,
        planContinuation: {
          artifactVersionId: plan.artifactVersionId,
          revision: plan.revision,
          pendingAction
        },
        attachments: [],
        cwd: session.cwd,
        projectId: session.projectId,
        projectName: session.projectId,
        permissionProfile: session.permissionProfile ?? DEFAULT_PERMISSION_PROFILE
      })
      if (!result) throw new Error(t('ws.unableToRespondToPlan'))
    },
    [activeSessionId, sendMessage, t]
  )

  // Sends the current draft only after hydration so restored selection cannot overwrite intent.
  // ConversationPanel owns preventDefault and passes the skills picked as inline chips.
  // For existing sessions with a pending specialist switch, the reconfigure barrier runs first:
  // dispose + resume the Claude ACP session with the new specialist identity. On failure, the
  // draft is preserved, no user turn is created, and a recovery banner is shown (fail-closed —
  // never silently fall back to Main Agent).
  const sendCurrentMessage = (
    forcedSkillIds: string[],
    options: { branchInNewSession?: boolean; turnIntent?: 'plan-first' } = {}
  ): void => {
    const branchInNewSession = options.branchInNewSession === true
    if (!canSendMessage) return
    // A blank New conversation has no source transcript to snapshot; ordinary Send already creates the
    // fresh Session for that case. The action is not offered there either (see hasBranchableTranscript), so
    // this guard should never be the thing a user presses into.
    // Secondary synchronous guard: blocks a second Enter press that arrives before the state update
    // from the first barrier start triggers a re-render and disables canSendMessage.
    if (activeSession && barrierInFlightRef.current.has(activeSession.id)) return
    if (
      !acceptsImageInput &&
      attachments.some((attachment) => attachment.mimeType?.startsWith('image/'))
    ) {
      setAttachmentError(t('ws.modelNotConfiguredForImage'))
      return
    }
    // Block send if the draft specialist is unavailable (disabled/deleted/corrupt).
    if (!activeSession && newConversationSpecialistUnavailable) {
      return
    }
    // Block send for existing sessions when the bound specialist is unavailable (fail-closed).
    // Hole A fix: use Object.hasOwn to distinguish "no pending entry" from "pending entry whose
    // value is None (undefined)" — a falsy check would skip the guard for any pending switch.
    // Hole B fix: treat an unloaded catalog as blocking (kick off the load so the next attempt
    // succeeds). Gating on specialistCatalogLoaded=true would skip the guard before catalog
    // resolves; the submenu only loads on open, so isLoaded is plausibly false on a fresh workspace.
    if (activeSession?.specialistId !== undefined) {
      if (!specialistCatalogLoaded) {
        void loadSpecialists()
        return
      }
      if (
        !Object.hasOwn(pendingSessionSpecialist, activeSession.id) &&
        !specialistItems.some(
          (item) => item.kind === 'custom' && item.enabled && item.id === activeSession.specialistId
        )
      ) {
        return
      }
    }

    const sendRequestKey = activeSession?.id ?? newConversationDraftKey
    if (sendRequestsInFlightRef.current.has(sendRequestKey)) return
    sendRequestsInFlightRef.current.add(sendRequestKey)
    const sendDraftVersion = composerDraftVersionsRef.current[sendRequestKey] ?? 0

    const doc = draftDoc
    const attachmentsForSend = attachments
    const annotationsForSend = pendingAnnotations
    // Capture new-conversation intent before send: auto-review defaults off, so only an explicit
    // "on" needs to be stamped onto the created session (absent = off downstream).
    const wasNewConversation = !activeSession
    const draftAutoReviewEnabled = newConversationAutoReviewEnabled
    const draftEnabledComputeHosts = newConversationEnabledComputeHosts
    // Capture pending specialist for existing sessions (last change wins). `undefined` is a valid
    // pending choice meaning Main Agent, so ownership—not truthiness—distinguishes it from no choice.
    const hasStoredPendingSpecialist =
      activeSession !== undefined && Object.hasOwn(pendingSessionSpecialist, activeSession.id)
    const pendingSpecialistId = activeSession
      ? pendingSessionSpecialist[activeSession.id]
      : undefined
    // Capture the final specialist selection (last change wins before first send).
    const draftSpecialistId = branchInNewSession
      ? hasStoredPendingSpecialist
        ? (pendingSpecialistId ?? null)
        : activeSession?.specialistId
      : wasNewConversation
        ? newConversationSpecialistId
        : undefined
    const hasPendingSwitch = !branchInNewSession && hasStoredPendingSpecialist

    // Dispatches the final send after draft/attachment state has been cleared.
    // Shared by the normal send path and the Retry recovery action so the logic stays in sync.
    const dispatchSend = (sessionId: string | undefined): void => {
      const send = async (): ReturnType<typeof sendMessage> => {
        return sendMessage({
          sessionId,
          ...(branchInNewSession && activeSession
            ? { branchSourceSessionId: activeSession.id }
            : {}),
          text: docToText(doc),
          attachments: attachmentsForSend,
          annotations: annotationsForSend,
          // Existing files the user referenced via `@`; the runtime attaches each as a content block.
          referencedArtifacts: docToArtifactRefs(doc),
          // Persist the draft's structural segments so the sent bubble renders styled mention pills.
          parts: doc.nodes,
          cwd: activeSession?.cwd,
          projectId: activeSession?.projectId ?? scopedProjectId,
          projectName: activeSession?.projectId ?? scopedProjectId,
          permissionProfile: activePermissionProfile,
          forcedSkillIds,
          // # session references; the agent gets read-only access to their transcripts this turn.
          sessionRefs: docToSessionRefs(doc),
          ...(options.turnIntent ? { turnIntent: options.turnIntent } : {}),
          // New-conversation only: the UUID is forwarded to createSession; main process reads latest Profile.
          specialistId: draftSpecialistId
        })
      }
      void send()
        .catch((error: unknown) => {
          setAttachmentError(getErrorMessage(error))
          return undefined
        })
        .then((result) => {
          if (!result) {
            // A newer edit on the same draft key wins over this failed request. Otherwise restore the
            // captured draft either to the active composer or to its inactive conversation slot.
            if ((composerDraftVersionsRef.current[sendRequestKey] ?? 0) === sendDraftVersion) {
              if (previousDraftKeyRef.current === sendRequestKey) {
                setDraftDoc(doc)
                setAttachments(attachmentsForSend)
              } else {
                composerDraftsRef.current[sendRequestKey] = {
                  doc,
                  attachments: attachmentsForSend,
                  attachmentTransfers:
                    composerDraftsRef.current[sendRequestKey]?.attachmentTransfers ?? []
                }
              }
            } else {
              // The user replaced this draft while preparation was pending. Keep that newer intent and
              // discard staged files that now belong only to the superseded failed request.
              deleteAttachmentFiles(attachmentsForSend)
            }
            return
          }

          // Carry the composer's auto-review choice onto the freshly created session. bindPendingSession
          // preserves the field, so stamping the (pending) session id here survives the durable-id swap.
          if (wasNewConversation && draftAutoReviewEnabled) {
            setAutoReviewEnabled(result.sessionId, true)
          }
          if (wasNewConversation) {
            setDelegationEnabled(result.sessionId, newConversationDelegationEnabled)
          }
          // Carry the draft compute host selection onto the newly created session.
          if (wasNewConversation && draftEnabledComputeHosts.length > 0) {
            setEnabledComputeHosts(result.sessionId, draftEnabledComputeHosts)
            void window.api.compute
              .enabledHostsSet(result.sessionId, draftEnabledComputeHosts)
              .catch((err: unknown) => {
                console.warn(t('ws.syncDraftComputeHostsFailed'), err)
              })
          }
          setNewConversationAutoReviewEnabled(false)
          setNewConversationDelegationEnabled(true)
          setNewConversationEnabledComputeHosts([])
          setNewConversationSpecialistId(undefined)
        })
        .finally(() => sendRequestsInFlightRef.current.delete(sendRequestKey))
    }

    // Runs the reconfigure barrier then dispatches the send on success. Extracted so that both the
    // initial send path and the Retry recovery action can invoke the same ordered sequence.
    const runBarrierAndSend = async (
      sessionId: string,
      specialistId: string | undefined
    ): Promise<void> => {
      // Mark the barrier as in-flight synchronously (ref) and reactively (state). The ref allows
      // the sendCurrentMessage guard to block a second call before the state re-render fires;
      // the state drives canSendMessage so the Send button also disables on the next render.
      barrierInFlightRef.current.add(sessionId)
      setBarrierInFlightSessions((prev) => new Set(prev).add(sessionId))
      try {
        // Apply the pending binding to main process (validates the UUID is still available, then
        // hot-switches the live agent session). contextReset signals the agent session was replaced
        // (Claude bakes identity into the session at creation) so history must be replayed below.
        const switchResult = await window.api?.specialist?.setSessionSpecialist?.({
          sessionId,
          specialistId
        })
        if (switchResult?.contextReset) {
          markSpecialistSwitchResetRequired(sessionId)
        }
      } catch (err: unknown) {
        // Reconfigure failed — preserve draft (pendingSessionSpecialist is intentionally left set
        // so Retry has the specialist to re-attempt), do not send, show the recovery banner.
        const pendingProfile = specialistItems.find(
          (item) => item.kind === 'custom' && item.id === specialistId
        )
        const name =
          specialistId === undefined
            ? t('ws.mainAgent')
            : pendingProfile?.kind === 'custom'
              ? pendingProfile.name
              : t('ws.theSelectedSpecialist')
        setReconfigureError({
          sessionId,
          specialistName: name,
          message: err instanceof Error ? err.message : String(err)
        })
        barrierInFlightRef.current.delete(sessionId)
        setBarrierInFlightSessions((prev) => {
          const next = new Set(prev)
          next.delete(sessionId)
          return next
        })
        sendRequestsInFlightRef.current.delete(sendRequestKey)
        return
      }

      // Reconfigure succeeded: update the session's persisted specialist binding,
      // clear the pending state, and proceed to send.
      // Updating the session store's specialistId here ensures the next sendMessage
      // call (which reads currentSession.specialistId for resumeSession) uses the
      // new UUID — triggering the ACP dispose+resume that re-injects the new identity.
      setSessionSpecialistId(sessionId, specialistId)
      setPendingSessionSpecialist((prev) => {
        const next = { ...prev }
        delete next[sessionId]
        return next
      })
      setDraftDoc(emptyDoc)
      clearComposerHistory(sessionId)
      delete composerDraftsRef.current[sessionId]
      setAttachments([])
      setPendingAnnotations([])
      setAttachmentError(null)
      setReconfigureError(null)

      barrierInFlightRef.current.delete(sessionId)
      setBarrierInFlightSessions((prev) => {
        const next = new Set(prev)
        next.delete(sessionId)
        return next
      })
      dispatchSend(sessionId)
    }

    // If there is a pending specialist switch for an existing session, run the reconfigure barrier
    // BEFORE appending the user turn. The barrier is strictly ordered: reconfigure must succeed
    // before any message is sent. On failure, the draft is restored, no user turn is created, and
    // the recovery banner is shown.
    if (hasPendingSwitch) {
      void runBarrierAndSend(activeSession.id, pendingSpecialistId)
      return
    }

    // No pending switch: proceed with the normal send path.
    setDraftDoc(emptyDoc)
    clearComposerHistory(currentDraftKey)
    // Drop the stored draft for this key so a sent message never lingers as a restorable draft.
    delete composerDraftsRef.current[currentDraftKey]
    setAttachments([])
    setAttachmentError(null)

    dispatchSend(branchInNewSession ? undefined : activeSession?.id)
  }

  // Branching snapshots the transcript through its last turn. A session that exists but holds no turn has
  // nothing to snapshot, and offering the action there produced a button that did nothing at all — the blank
  // New conversation in the report. Send is one key away; the layout says the rest.
  const hasBranchableTranscript = (activeSession?.messages.length ?? 0) > 0

  const branchCurrentMessage = (forcedSkillIds: string[]): void => {
    sendCurrentMessage(forcedSkillIds, { branchInNewSession: true })
  }

  // Branches from a completed Agent message: the new session copies the transcript through that
  // message and stays idle (no prompt is sent) — the user's next instruction starts the run.
  const branchFromAgentMessage = (messageId: string): void => {
    if (!activeSession || !canSendMessage) return
    void sendMessage({
      branchSourceSessionId: activeSession.id,
      branchSourceMessageId: messageId,
      text: ''
    })
  }

  const planCurrentMessage = (forcedSkillIds: string[]): void => {
    sendCurrentMessage(forcedSkillIds, { turnIntent: 'plan-first' })
  }

  // Opens the rename dialog with the current title prefilled.
  const openRenameDialog = (session: ChatSession): void => {
    if (!isSessionPersistenceReady) return

    setSessionToRename(session)
    setRenameDraft(session.title)
    setDescriptionDraft(session.description ?? '')
  }

  // Main reloads the durable session and owns both normalization and the native Save As operation.
  const exportConversation = (session: ChatSession, options: ExportConversationOptions): void => {
    setExportError(null)
    void (async () => {
      // The trace report is assembled from what the app recorded: the session's activities become the
      // steps, the reviewer's checks become the model findings, and the pins become the human evidence.
      // Reviews come from the store and pins from main, so the document never claims anything the app
      // cannot back.
      const trace = options.trace
        ? await (async (): Promise<ConversationExportTrace> => {
            const reviews = selectProjectSessionReviews(
              useReviewStore.getState().reviewsBySession,
              session.projectId,
              session.id
            )
            const reviewIds = reviews.map((review) => review.id)
            const pins =
              reviewIds.length > 0
                ? await window.api.reviewer.evidence({ action: 'list', reviewIds })
                : { attachments: [] }

            return buildTraceExportFromSession({
              session,
              reviews,
              pins: 'attachments' in pins ? pins.attachments : [],
              generatedAt: new Date().toISOString()
            })
          })()
        : undefined

      return window.api.sessions.exportConversation({
        projectId: session.projectId,
        sessionId: session.id,
        format: options.format,
        ...(options.rounds ? { rounds: options.rounds } : {}),
        ...(trace ? { trace } : {})
      })
    })().catch((error: unknown) => setExportError(getErrorMessage(error)))
  }

  const openSessionWithoutExportError = (sessionId: string): void => {
    setExportError(null)
    openSession(sessionId)
  }

  // Resets rename state from either cancel action or Radix open state changes.
  const closeRenameDialog = (): void => {
    setSessionToRename(undefined)
    setRenameDraft('')
    setDescriptionDraft('')
  }

  // Commits a non-empty title change and closes the rename dialog.
  const confirmRenameSession = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()

    if (!isSessionPersistenceReady || !sessionToRename || renameDraft.trim().length === 0) return

    renameSession(sessionToRename.id, renameDraft)
    setSessionDescription(sessionToRename.id, descriptionDraft)
    closeRenameDialog()
  }

  // Explicit deletion is target-validated and may remain available after a partial Session scan, but
  // main requires Project deletion-journal recovery before either deletion IPC can safely run.
  const openDeleteDialog = (session: ChatSession): void => {
    if (!isSessionPersistenceHydrated || !canDeleteConversations) return

    setSessionToDelete(session)
  }

  const archiveSession = (session: ChatSession): void => {
    if (!canArchiveSession(session)) return

    setArchivingSessionIds((current) => new Set(current).add(session.id))
    setExportError(null)
    void updateSessionArchive({
      projectId: session.projectId,
      sessionId: session.id,
      archived: true,
      expectedArchivedAt: null
    })
      .then((archived) => {
        enqueueSessionArchive(archived)
        if (selectedSessionId === session.id) clearSelection()
      })
      .catch((error: unknown) => setExportError(getErrorMessage(error)))
      .finally(() => {
        setArchivingSessionIds((current) => {
          const next = new Set(current)
          next.delete(session.id)
          return next
        })
      })
  }

  // Deletes the selected session and repairs the chat surface if it was showing that session.
  const confirmDeleteSession = (): void => {
    if (!isSessionPersistenceHydrated || !canDeleteConversations || !sessionToDelete) return

    // Cancel deferred notification/deep-link navigation before the asynchronous authoritative
    // deletion begins. The user's destructive action owns the view even if the target is unrelated.
    useNavigationStore.getState().recordUserNavigation()
    const deletedSessionId = sessionToDelete.id
    const isActiveSession = deletedSessionId === selectedSessionId
    if (sessionDeletionCleanupRef.current[deletedSessionId]) {
      setSessionToDelete(undefined)
      return
    }
    const storedDraft = composerDraftsRef.current[deletedSessionId]
    sessionDeletionCleanupRef.current[deletedSessionId] = {
      attachments: [...(isActiveSession ? attachments : (storedDraft?.attachments ?? []))],
      attachmentTransfers: [
        ...(isActiveSession ? attachmentTransfers : (storedDraft?.attachmentTransfers ?? []))
      ]
    }
    setSessionDeletionInProgressIds((current) => new Set(current).add(deletedSessionId))

    setSessionToDelete(undefined)
    const deletedSessionTitle = sessionToDelete.title
    // Staged bytes and local draft state are owned by the session until runtime and durable deletion
    // both succeed. The store's successful deletion updates selection and lets the draft effect load
    // the fallback session without clearing that replacement draft here.
    void deleteRuntimeSession(deletedSessionId).then((result) => {
      const deletionCleanup = sessionDeletionCleanupRef.current[deletedSessionId]
      delete sessionDeletionCleanupRef.current[deletedSessionId]
      setSessionDeletionInProgressIds((current) => {
        const next = new Set(current)
        next.delete(deletedSessionId)
        return next
      })
      if (!result.deleted) return

      // The receipt is reported where the session used to be. Deleting a session used to leave its run
      // data on disk with nothing on screen mentioning it; this is the sentence that says what happened
      // to those bytes (and, when they are still there, that they are).
      setSessionDeletionNotice({ title: deletedSessionTitle, notebookData: result.notebookData })

      if (!deletionCleanup) return

      delete composerDraftsRef.current[deletedSessionId]
      clearComposerHistory(deletedSessionId)
      for (const transfer of deletionCleanup.attachmentTransfers) {
        // Queued files have no controller yet. Mark every transfer before aborting the active one so
        // the serialized loop skips later entries after the in-flight request settles.
        cancelledAttachmentTransfersRef.current.add(transfer.transferId)
        attachmentTransferControllersRef.current[transfer.transferId]?.abort()
        void window.api.uploads.abortTransfer({ transferId: transfer.transferId })
      }
      deleteAttachmentFiles(deletionCleanup.attachments)
    })
  }

  // Closes the delete dialog without changing runtime or store state.
  const closeDeleteDialog = (): void => {
    setSessionToDelete(undefined)
  }

  // One source for both sidebar instances (the desktop panel and the mobile drawer): a deletion that
  // just happened reports what it released, wherever the list is rendered.
  const sidebarSessionDeletionNotice = sessionDeletionNotice
    ? {
        message: sessionDeletionMessage(sessionDeletionNotice, lang, t),
        onDismiss: () => setSessionDeletionNotice(undefined)
      }
    : undefined

  // Cancels the run for the currently visible session when one is selected. During an active fix
  // loop, also sends an abort signal to the main process to stop the loop and unlock the composer.
  const cancelActiveRun = (): void => {
    if (!activeSession) return

    const sessionId = activeSession.id

    // If a fix loop is running, abort it. The abort handler in the main process will stop the loop;
    // the renderer reacts to the FIX_LOOP_END event broadcast and clears fixLoopActive.
    if (activeSession.fixLoopActive) {
      void window.api.reviewer
        .abortFixLoop({ projectId: activeSession.projectId, appSessionId: sessionId })
        .catch((error) => {
          console.warn('Failed to abort fix loop:', error)
        })
    }

    // A user cancel must not be overridden by the Plan auto-continuation (see the effect above): this
    // session is skipped at its next turn-end, then armed again by the following user turn.
    planAutoContinueCancelledRef.current.add(sessionId)
    void cancelRun(sessionId)
  }

  // Re-attaches the visible interrupted session only after durable Session writes are available;
  // awaited by the banner so it can keep duplicate clicks disabled while reconnecting.
  const resumeActiveSession = async (): Promise<void> => {
    if (!isSessionPersistenceReady || !activeSession) return
    await resumeInterruptedSession(activeSession.id)
  }

  // Continue re-attaches the session and hands the recorded turn back; doing it here rather than in the
  // panel keeps the runtime (which owns the attachment) in one place.
  const continueActiveSession = async (): Promise<void> => {
    if (!isSessionPersistenceReady || !activeSession) return
    await continueInterruptedSession(activeSession.id)
  }

  // Forwards side-chat content into the active session. ACP has no mid-turn input, so when the
  // main turn is running it is interrupted first and the advisory is then sent as a follow-up
  // prompt — the protocol-compatible approximation of live side-chat injection.
  const handleForwardSideChat = (advisory: string): void => {
    if (!activeSession) return
    const session = activeSession
    const isRunning = session.status === 'running' || session.status === 'waiting-permission'
    const advisoryPrompt = `${t('ws.sideChatAdvisoryPrefix')}\n${advisory}`
    const dispatch = (): void => {
      void sendMessage({
        sessionId: session.id,
        text: advisoryPrompt,
        attachments: [],
        cwd: session.cwd,
        projectId: session.projectId,
        projectName: session.projectId,
        permissionProfile: session.permissionProfile ?? DEFAULT_PERMISSION_PROFILE
      })
    }
    if (isRunning) {
      // Interrupt the running turn, then send after the runtime has released prompt ownership.
      cancelActiveRun()
      setTimeout(dispatch, 600)
      return
    }
    dispatch()
  }

  // Forwards visible permission decisions to the runtime bridge.
  const respondToVisiblePermission = (requestId: string, optionId?: string): Promise<void> =>
    respondToPermission(requestId, optionId)

  // Runtime mode is changed before the durable session preference, so a failed capability check
  // leaves the current selection untouched. New conversations apply their choice during creation.
  const changePermissionProfile = (profile: PermissionProfileId): void => {
    if (!canChangePermissionProfile) return

    if (!activeSession) {
      setNewConversationPermissionProfile(profile)
      return
    }

    void setPermissionProfile(activeSession.id, profile)
  }

  // Persists the auto-review toggle for the active session; for a not-yet-created conversation it
  // updates the draft state, which sendCurrentMessage stamps onto the new session.
  const changeAutoReviewEnabled = (enabled: boolean): void => {
    if (!activeSession) {
      setNewConversationAutoReviewEnabled(enabled)
      return
    }

    setAutoReviewEnabled(activeSession.id, enabled)
  }

  // Persists the delegation toggle for the active session; off refuses delegate_tasks fail-closed.
  // For a not-yet-created conversation, updates the draft state, stamped onto the session on send.
  const changeDelegationEnabled = (enabled: boolean): void => {
    if (!activeSession) {
      setNewConversationDelegationEnabled(enabled)
      return
    }

    setDelegationEnabled(activeSession.id, enabled)
  }

  // Enables or disables a compute host for the active session (single-select semantics).
  // Enabling one host replaces any existing selection; disabling clears the set.
  // For a not-yet-created conversation, updates the draft state; sendCurrentMessage stamps it onto
  // the new session. For an existing session, updates the session store and main-process registry.
  const handleComputeHostToggle = (providerId: string, enabled: boolean): void => {
    // Single-select: enable one host ↔ clear all others; disabling clears the selection entirely.
    const newEnabledHosts = enabled ? [providerId] : []
    if (!activeSession) {
      setNewConversationEnabledComputeHosts(newEnabledHosts)
      return
    }
    const sessionId = activeSession.id
    setEnabledComputeHosts(sessionId, newEnabledHosts)
    // Keep the main-process registry in sync immediately so list_compute() reflects the change
    // without waiting for the next session-switch effect.
    void window.api.compute.enabledHostsSet(sessionId, newEnabledHosts).catch((err: unknown) => {
      console.warn(t('ws.syncComputeHostsFailed'), err)
    })
  }

  // Manually triggers a review of the last completed turn, bypassing autoReviewEnabled and the
  // suppressAutoReviewOnceFor loop guard. Disabled logic is enforced by isRequestReviewDisabled.
  const requestManualReview = (): void => {
    if (!activeSession) return

    const request = assembleReviewRunRequest(activeSession.id)

    if (!request) return

    // Explicit user action: bypass main's auto-only per-turn idempotency so a manual review always runs.
    void window.api.reviewer.run({ ...request, origin: 'manual' })
  }

  // Revokes one app-owned grant for the visible Agent session; new conversations have no grants.
  const revokeActivePermissionGrant = (categoryKey: string): void => {
    if (!activeSession) return

    void revokePermissionGrant(activeSession.id, categoryKey)
  }

  // Clears every app-owned grant for the visible Agent session. Revokes are awaited in sequence so the
  // final snapshot reflects the emptied set rather than a partial one racing back from the broker.
  const clearActivePermissionGrants = (): void => {
    if (!activeSession) return

    const sessionId = activeSession.id
    const categoryKeys = activePermissionGrants.map((grant) => grant.categoryKey)

    void (async () => {
      for (const categoryKey of categoryKeys) {
        await revokePermissionGrant(sessionId, categoryKey)
      }
    })()
  }

  // Opens the right preview on demand instead of stealing focus when the agent first uses notebook.
  const openNotebookPreview = (notebook: NotebookSessionReference): void => {
    upsertAndActivatePreviewItem(createNotebookPreviewItem(notebook))
  }

  // Opens the project file library as a stable preview workbench tool tab.
  const openFilesPreview = (): void => {
    if (!isSessionPersistenceReady) return

    upsertAndActivatePreviewItem(createProjectFilesPreviewItem())
  }

  // Handles specialist selection for the new-conversation draft. Availability is derived from the
  // catalog above so a later disable/delete is reflected before the next send.
  const handleNewConversationSpecialistChange = (specialistId: string | undefined): void => {
    setNewConversationSpecialistId(specialistId)
  }

  // Handles specialist selection for an existing conversation.
  // For idle sessions: immediately write the binding via IPC (no reconfigure yet — lazy).
  // For running sessions: record as pending; the chip appears; binding takes effect next send.
  const handleExistingSessionSpecialistChange = (specialistId: string | undefined): void => {
    if (!activeSession) return
    const sessionId = activeSession.id
    if (barrierInFlightRef.current.has(sessionId)) return
    const isRunning =
      activeSession.status === 'running' || activeSession.status === 'waiting-permission'

    if (isRunning) {
      // Pending switch: will be applied at next send via reconfigure barrier.
      setPendingSessionSpecialist((prev) => ({ ...prev, [sessionId]: specialistId }))
    } else {
      // Idle: apply immediately (write to main process binding store + persist UUID).
      const previousSpecialistId = activeSession.specialistId
      // Optimistically update the session store so the specialist chip reflects the new selection
      // right away and the persistence bridge writes the new UUID. Reverted on IPC failure so a
      // rejected switch (e.g. specialist disabled between render and click) leaves the UI consistent.
      setSessionSpecialistId(sessionId, specialistId)
      setPendingSessionSpecialist((prev) => {
        const next = { ...prev }
        delete next[sessionId]
        return next
      })
      void window.api?.specialist
        ?.setSessionSpecialist?.({ sessionId, specialistId })
        ?.then((result) => {
          // The agent session was replaced on the main side; replay history on the next send so the
          // new specialist keeps conversation continuity.
          if (result?.contextReset) markSpecialistSwitchResetRequired(sessionId)
        })
        ?.catch((err: unknown) => {
          setSessionSpecialistId(sessionId, previousSpecialistId)
          console.warn('setSessionSpecialist failed', err)
        })
    }
    // Clear any prior reconfigure error when the user picks a new specialist.
    if (reconfigureError?.sessionId === sessionId) {
      setReconfigureError(null)
    }
  }

  // Subscribe to specialist catalog changes so unavailability state stays fresh.
  useEffect(() => {
    // Guard: specialist.list is Electron-only and unavailable in the web gateway.
    if (typeof window.api?.specialist?.list !== 'function') return
    void loadSpecialists()
    const remove = window.api.specialist.onCatalogChanged(() => {
      void loadSpecialists()
    })
    return remove
  }, [loadSpecialists])

  // Keep the latest specialist catalog in a ref so the stable broadcast subscription below reads
  // fresh data without re-subscribing on every catalog change.
  useEffect(() => {
    specialistItemsRef.current = specialistItems
  }, [specialistItems])

  // Compatibility-only pending-selection subscription. Production approved SDK switches no longer
  // emit this channel: their durable lifecycle row is read-only and their continuation is owned by
  // the completion gate, never by a renderer send barrier.
  useEffect(() => {
    if (!window.api?.specialist?.onPendingSwitch) return
    const remove = window.api.specialist.onPendingSwitch((pending) => {
      // null target => revert to Main Agent. main already persisted the clear BEFORE broadcasting
      // (host.agents.switch(null) writes the Main binding, then notifies), so the renderer only
      // mirrors it here — no resolveSessionSpecialist round-trip is needed, unlike the named-target
      // fallthrough below. The pending entry is set to undefined so the next-send barrier, which keys
      // on pendingSessionSpecialist ownership, clears the binding. If a target resolves unavailable
      // between approval and broadcast the pending entry is simply unset and the failure surfaces
      // fail-closed at the next send; the message never runs under the wrong identity.
      if (pending.targetName === null) {
        setPendingSessionSpecialist((prev) => ({ ...prev, [pending.sessionId]: undefined }))
        return
      }
      // Resolve the public name to a UUID against the live catalog (last-write-wins: each broadcast
      // overwrites the pending entry).
      const match = specialistItemsRef.current.find(
        (item) => item.kind === 'custom' && item.name === pending.targetName
      )
      if (match && match.kind === 'custom') {
        setPendingSessionSpecialist((prev) => ({ ...prev, [pending.sessionId]: match.id }))
        return
      }
      // Catalog not yet loaded or the target was renamed/deleted between approval and broadcast:
      // resolve the durable binding that host.agents.switch already persisted on main. The result is
      // mirrored as the pending target so the barrier still reconfigures at the next send.
      const resolver = window.api?.specialist?.resolveSessionSpecialist
      if (!resolver) return
      void resolver
        .call(window.api.specialist, { sessionId: pending.sessionId })
        .then((resolution) => {
          if (resolution.kind === 'bound') {
            setPendingSessionSpecialist((prev) => ({
              ...prev,
              [pending.sessionId]: resolution.profile.id
            }))
          }
        })
        .catch(() => {
          // Resolution failed: the durable binding still applies on the next session create/resume;
          // leave the pending state unset so the user can retry explicitly.
        })
    })
    return remove
  }, [])

  // An approved SDK handoff reconfigures the runtime on main, without using the legacy pending
  // switch broadcast. Once reconfiguration has succeeded, read the authoritative binding back so
  // the session store (and therefore the specialist menu) reflects the live identity. A completed
  // lifecycle replay uses the same path after the renderer reconnects.
  const syncCompletedHandoffSpecialist = useCallback(
    (event: CompletionHandoffLifecycleEvent): void => {
      if (event.phase !== 'continuation-start' && event.phase !== 'continued') return
      const resolver = window.api?.specialist?.resolveSessionSpecialist
      if (!resolver) return
      void resolver
        .call(window.api.specialist, { sessionId: event.sessionId })
        .then((resolution) => {
          if (resolution.kind === 'bound') {
            setSessionSpecialistId(event.sessionId, resolution.profile.id)
          } else if (resolution.kind === 'main') {
            setSessionSpecialistId(event.sessionId, undefined)
          }
        })
        .catch(() => {
          // The lifecycle projection is observational; a transient readback failure must not affect
          // the already-authorized runtime handoff or turn into a misleading composer error.
        })
    },
    [setSessionSpecialistId]
  )

  const applyHandoffLifecycleEvent = useCallback(
    (event: CompletionHandoffLifecycleEvent): void => {
      syncCompletedHandoffSpecialist(event)
    },
    [syncCompletedHandoffSpecialist]
  )

  // The renderer is a read-only lifecycle projection. Replay catches failures persisted before a
  // reload; subscription follows later transitions. Neither route grants execution authority.
  useEffect(() => {
    const specialistApi = window.api?.specialist
    if (!specialistApi?.onHandoffLifecycleEvent) return
    return specialistApi.onHandoffLifecycleEvent(applyHandoffLifecycleEvent)
  }, [applyHandoffLifecycleEvent])

  useEffect(() => {
    const specialistApi = window.api?.specialist
    if (!activeSessionId || !specialistApi?.getHandoffEvents) return
    void specialistApi
      .getHandoffEvents(activeSessionId)
      .then((events) => {
        const latest = events.sort(compareHandoffEventOrder).at(-1)
        if (latest) applyHandoffLifecycleEvent(latest)
      })
      .catch(() => undefined)
  }, [activeSessionId, applyHandoffLifecycleEvent])

  const toggleSidebarPanel = (): void => {
    setSidebarPanelState((state) => (state === 'collapsed' ? 'open' : 'collapsed'))
  }

  return (
    <main
      data-slot="workspace-shell"
      className="h-[100dvh] overflow-hidden bg-bg-10 text-[13px] leading-normal text-text-000 md:h-screen"
    >
      <div
        className="relative flex h-full"
        style={{ '--side-chat-panel': isSideChatOpen ? '20rem' : '0rem' } as React.CSSProperties}
      >
        {isMobileSidebarOpen ? (
          <button
            type="button"
            className="fixed inset-0 z-[65] bg-black/45 md:hidden"
            aria-label={t('ws.closeNavigation')}
            onClick={() => setIsMobileSidebarOpen(false)}
          />
        ) : null}
        {isMobile ? (
          <WorkspaceSidebar
            projectName={activeProject?.name ?? 'Project'}
            projects={projects}
            activeProjectId={scopedProjectId}
            onSwitchProject={(projectId) => {
              setIsMobileSidebarOpen(false)
              openProject(projectId, 'user')
            }}
            sessions={sessions}
            activeSessionId={selectedSessionId}
            canCreateConversation={isSessionPersistenceReady}
            canMutateConversations={isSessionPersistenceReady}
            canDeleteConversations={canDeleteConversations}
            onGoHome={() => {
              setIsMobileSidebarOpen(false)
              goHome('user')
            }}
            onNewConversation={() => {
              setIsMobileSidebarOpen(false)
              openNewConversation()
            }}
            isFilesOpen={activePreviewItemId === PROJECT_FILES_PREVIEW_ID}
            onOpenFiles={() => {
              setIsMobileSidebarOpen(false)
              openFilesPreview()
            }}
            isBookmarksOpen={isBookmarksOpen}
            onOpenBookmarks={() => {
              setIsMobileSidebarOpen(false)
              setIsBookmarksOpen((open) => !open)
            }}
            isLibraryOpen={isLibraryOpen}
            onOpenLibrary={() => {
              setIsMobileSidebarOpen(false)
              setIsLibraryOpen((open) => !open)
            }}
            onOpenSession={(sessionId) => {
              setIsMobileSidebarOpen(false)
              openSessionWithoutExportError(sessionId)
            }}
            onRenameSession={(session) => {
              setIsMobileSidebarOpen(false)
              openRenameDialog(session)
            }}
            canDownloadArtifacts={typeof window.api?.saveSessionArtifacts === 'function'}
            onDownloadArtifacts={(session) => {
              setIsMobileSidebarOpen(false)
              setSessionToDownloadArtifacts(liveSession(session))
            }}
            onViewNotebook={(session) => {
              setIsMobileSidebarOpen(false)
              setSessionToViewNotebook(session)
            }}
            onOpenExportDialog={(session) => {
              setIsMobileSidebarOpen(false)
              setSessionToExport(liveSession(session))
            }}
            onOpenPackageExport={(session) => {
              setIsMobileSidebarOpen(false)
              setSessionToExportPackage(liveSession(session))
            }}
            onTogglePin={(session) => {
              setIsMobileSidebarOpen(false)
              if (isSessionPersistenceReady) togglePinned(session.id)
            }}
            canArchiveSession={canArchiveSession}
            onArchiveSession={(session) => {
              setIsMobileSidebarOpen(false)
              archiveSession(session)
            }}
            onDeleteSession={(session) => {
              setIsMobileSidebarOpen(false)
              openDeleteDialog(session)
            }}
            sessionDeletionNotice={sidebarSessionDeletionNotice}
            onOpenSettings={() => {
              setIsMobileSidebarOpen(false)
              openSettings()
            }}
            mobileMode
            isMobileOpen={isMobileSidebarOpen}
            onMobileClose={() => setIsMobileSidebarOpen(false)}
          />
        ) : null}
        {/* No negative bleed: the shell itself has no padding any more, so a -my/-mr offset pushed the
            panel group 10 px above the window and clipped the top of the sidebar/toolbar. */}
        <ResizablePanelGroup
          orientation="horizontal"
          className={isMobile ? 'min-w-0 flex-1' : 'min-w-0 flex-1'}
        >
          {!isMobile ? (
            <>
              <ResizablePanel
                id="left-panel"
                panelRef={sidebarPanelRef}
                defaultSize={SIDEBAR_PANEL_DEFAULT_SIZE_CSS}
                minSize={
                  isSidebarPanelAnimationMinSizeRelaxed
                    ? SIDEBAR_PANEL_ANIMATING_MIN_SIZE
                    : SIDEBAR_PANEL_MIN_OPEN_SIZE_CSS
                }
                collapsible
                collapsedSize="0%"
                onResize={(panelSize, _panelId, previousPanelSize) =>
                  syncSidebarPanelResize(panelSize, previousPanelSize)
                }
              >
                <WorkspaceSidebar
                  projectName={activeProject?.name ?? 'Project'}
                  projects={projects}
                  activeProjectId={scopedProjectId}
                  onSwitchProject={(projectId) => openProject(projectId, 'user')}
                  onExportRoCrate={
                    typeof window.api?.roCrate?.exportProject === 'function'
                      ? () => setRoCrateExportOpen(true)
                      : undefined
                  }
                  sessions={sessions}
                  activeSessionId={selectedSessionId}
                  canCreateConversation={isSessionPersistenceReady}
                  canMutateConversations={isSessionPersistenceReady}
                  canDeleteConversations={canDeleteConversations}
                  onGoHome={() => goHome('user')}
                  onNewConversation={openNewConversation}
                  isFilesOpen={activePreviewItemId === PROJECT_FILES_PREVIEW_ID}
                  onOpenFiles={openFilesPreview}
                  isBookmarksOpen={isBookmarksOpen}
                  onOpenBookmarks={() => setIsBookmarksOpen((open) => !open)}
                  isLibraryOpen={isLibraryOpen}
                  onOpenLibrary={() => setIsLibraryOpen((open) => !open)}
                  onOpenSession={openSessionWithoutExportError}
                  onRenameSession={openRenameDialog}
                  canDownloadArtifacts={typeof window.api?.saveSessionArtifacts === 'function'}
                  onDownloadArtifacts={setSessionToDownloadArtifacts}
                  onViewNotebook={setSessionToViewNotebook}
                  onOpenExportDialog={
                    typeof window.api.sessions?.exportConversation === 'function'
                      ? (session) => setSessionToExport(session)
                      : undefined
                  }
                  onOpenPackageExport={
                    typeof window.api.sessions?.exportPackage === 'function'
                      ? (session) => setSessionToExportPackage(session)
                      : undefined
                  }
                  onTogglePin={(session) => {
                    if (isSessionPersistenceReady) togglePinned(session.id)
                  }}
                  canArchiveSession={canArchiveSession}
                  onArchiveSession={archiveSession}
                  onDeleteSession={openDeleteDialog}
                  sessionDeletionNotice={sidebarSessionDeletionNotice}
                  onOpenSettings={openSettings}
                />
              </ResizablePanel>

              <ResizableHandle
                elementRef={sidebarSeparatorRef}
                aria-label={t('ws.resizeLeftPanel')}
                disabled={sidebarPanelState === 'collapsed'}
                aria-hidden={sidebarPanelState === 'collapsed'}
                className={`before:left-auto before:right-full before:mr-[3px] before:translate-x-0 transition-opacity duration-200 ease-out ${
                  sidebarPanelState === 'collapsed' ? 'opacity-0' : 'opacity-100'
                }`}
              />
            </>
          ) : null}

          {importPosture && activeSession?.id === importPosture.sessionId ? (
            <SessionImportPostureBanner record={importPosture.record} />
          ) : null}
          <ConversationPanel
            activeSession={activeSession}
            draftDoc={draftDoc}
            canSendMessage={canSendMessage}
            canBranchInNewSession={canSendMessage && activeSession?.status === 'idle'}
            onBranchFromAgentMessage={branchFromAgentMessage}
            canEditDraft={canEditDraft}
            canResumeSession={isSessionPersistenceReady}
            actionError={visibleActionError}
            isPreviewPanelCollapsed={previewPanelState === 'collapsed'}
            attachments={attachments}
            attachmentTransfers={attachmentTransfers}
            isUploadingAttachments={isUploadingAttachments}
            notebookReference={activeNotebookReference}
            pendingPermissions={visiblePermissionRequests}
            pendingElicitations={visibleElicitations}
            onRespondToElicitation={respondToElicitation}
            pendingEgressApprovals={visiblePendingEgressApprovals}
            expiredEgressApprovals={visibleExpiredEgressApprovals}
            onRespondToEgressApproval={respondToEgressApproval}
            pendingAnnotations={pendingAnnotations}
            onRemoveAnnotation={removeAnnotation}
            onAnnotateSelection={addAnnotation}
            onAnnotateImage={addImageAnnotation}
            onOpenSessionEvidence={() => setIsBookmarksOpen(true)}
            onOpenFolderGrants={() => setFolderGrantsOpen(true)}
            permissionProfile={activePermissionProfile}
            permissionProfileState={activePermissionProfileState}
            permissionGrants={activePermissionGrants}
            contextUsage={activeContextUsage}
            canCompactContext={canCompactContext}
            compactContextDisabledReason={compactContextDisabledReason}
            onCompactContext={compactActiveContext}
            canChangeAgentControls={canChangeAgentControls}
            canChangePermissionProfile={canChangePermissionProfile}
            autoReviewEnabled={activeAutoReviewEnabled}
            delegationEnabled={activeDelegationEnabled}
            onDraftDocChange={changeComposerDraftDoc}
            onComposerUndo={handleComposerUndo}
            onComposerRedo={handleComposerRedo}
            isHistoryBrowsing={historyBrowsingKey === currentDraftKey}
            historyStatus={historyStatus}
            onNavigateHistory={navigateComposerHistory}
            onSendMessage={sendCurrentMessage}
            onPlanFirst={planCurrentMessage}
            onRespondToRestoredPlan={respondToRestoredPlan}
            onBranchInNewSession={hasBranchableTranscript ? branchCurrentMessage : undefined}
            onStageAttachmentFiles={stageAttachmentFiles}
            onRemoveAttachment={removeComposerAttachment}
            onCancelAttachmentTransfer={cancelAttachmentTransfer}
            onCancelRun={cancelActiveRun}
            onResumeSession={resumeActiveSession}
            onContinueSession={continueActiveSession}
            onOpenNotebook={openNotebookPreview}
            onTogglePreviewPanel={togglePreviewPanel}
            onOpenSidebar={() => setIsMobileSidebarOpen(true)}
            onRespondToPermission={respondToVisiblePermission}
            onPermissionProfileChange={changePermissionProfile}
            onRevokePermissionGrant={revokeActivePermissionGrant}
            onClearPermissionGrants={clearActivePermissionGrants}
            onAutoReviewToggle={changeAutoReviewEnabled}
            onDelegationToggle={changeDelegationEnabled}
            enabledComputeHosts={activeEnabledComputeHosts}
            onComputeHostToggle={handleComputeHostToggle}
            onRequestReview={requestManualReview}
            isRequestReviewDisabled={isRequestReviewDisabled}
            canEditMessage={canEditMessage}
            onSendEditedMessage={sendEditedMessage}
            onOpenJobList={(sessionId) => setJobListModal({ open: true, sessionId })}
            specialistId={
              // For existing sessions: badge shows the currently-effective specialist (session
              // binding). A pending switch is signalled by the chip, not by overriding the badge.
              activeSession ? activeSession.specialistId : newConversationSpecialistId
            }
            specialistUnavailable={
              activeSession
                ? specialistCatalogLoaded &&
                  activeSession.specialistId !== undefined &&
                  // A pending switch overrides: the new selection is checked for availability.
                  !Object.hasOwn(pendingSessionSpecialist, activeSession.id) &&
                  !specialistItems.some(
                    (item) =>
                      item.kind === 'custom' &&
                      item.enabled &&
                      item.id === activeSession.specialistId
                  )
                : newConversationSpecialistUnavailable
            }
            specialistHasPendingSwitch={
              activeSession !== undefined &&
              Object.hasOwn(pendingSessionSpecialist, activeSession.id) &&
              (activeSession.status === 'running' || activeSession.status === 'waiting-permission')
            }
            reconfigureError={
              reconfigureError?.sessionId === activeSession?.id ? reconfigureError : null
            }
            onReconfigureRetry={() => {
              // Re-run the full barrier: clears the banner first, then re-attempts the switch
              // and, on success, dispatches the send — identical to the original send path.
              if (!reconfigureError || !activeSession) return
              if (!Object.hasOwn(pendingSessionSpecialist, reconfigureError.sessionId)) {
                setReconfigureError(null)
                return
              }
              setReconfigureError(null)
              sendCurrentMessage(docToSkillIds(draftDoc))
            }}
            onReconfigureChooseOther={() => {
              // Clear the failed pending selection so the picker reflects the currently-effective
              // specialist. The user can then pick a new one from the menu and send again.
              // No mechanism exists to programmatically open the picker, so we note it here.
              if (activeSession && reconfigureError) {
                setPendingSessionSpecialist((prev) => {
                  const next = { ...prev }
                  delete next[activeSession.id]
                  return next
                })
                setReconfigureError(null)
              }
            }}
            onReconfigureUseNone={() => {
              if (activeSession && reconfigureError) {
                const sessionId = activeSession.id
                const specialistApi = window.api?.specialist
                if (
                  !specialistApi?.setSessionSpecialist ||
                  barrierInFlightRef.current.has(sessionId)
                ) {
                  return
                }
                barrierInFlightRef.current.add(sessionId)
                setBarrierInFlightSessions((prev) => new Set(prev).add(sessionId))
                void specialistApi
                  .setSessionSpecialist({ sessionId, specialistId: undefined })
                  ?.then((result) => {
                    if (result?.contextReset) markSpecialistSwitchResetRequired(sessionId)
                    setSessionSpecialistId(sessionId, undefined)
                    setPendingSessionSpecialist((prev) => {
                      const next = { ...prev }
                      delete next[sessionId]
                      return next
                    })
                    setReconfigureError(null)
                  })
                  ?.catch((err: unknown) => console.warn('setSessionSpecialist (none) failed', err))
                  ?.finally(() => {
                    barrierInFlightRef.current.delete(sessionId)
                    setBarrierInFlightSessions((prev) => {
                      const next = new Set(prev)
                      next.delete(sessionId)
                      return next
                    })
                  })
              }
            }}
            onSpecialistChange={
              activeSession
                ? handleExistingSessionSpecialistChange
                : handleNewConversationSpecialistChange
            }
          />

          {!isMobile ? (
            <>
              <ResizableHandle
                elementRef={previewSeparatorRef}
                aria-label={t('ws.resizeRightPanel')}
                disabled={previewPanelState === 'collapsed'}
                aria-hidden={previewPanelState === 'collapsed'}
                className={`bg-border shadow-[1px_0_3px_rgba(30,28,24,0.08)] before:left-auto before:right-full before:mr-0.5 before:w-1 before:translate-x-0 transition-opacity duration-200 ease-out ${
                  previewPanelState === 'collapsed' ? 'opacity-0' : 'opacity-100'
                }`}
              />

              <PreviewPanel
                panelRef={previewPanelRef}
                defaultSize={initialPreviewPanelDefaultSize}
                minSize={
                  isPreviewPanelAnimationMinSizeRelaxed
                    ? PREVIEW_PANEL_ANIMATING_MIN_SIZE
                    : PREVIEW_PANEL_MIN_OPEN_SIZE_CSS
                }
                onResize={syncPreviewPanelResize}
              />
            </>
          ) : null}
        </ResizablePanelGroup>
        {!isMobile ? (
          <WorkspaceTopControls
            previewToggleRef={previewToggleRef}
            showPreviewToggle={previewItems.length > 0}
            previewCollapsed={previewPanelState === 'collapsed'}
            onTogglePreview={togglePreviewPanel}
            sideChatOpen={isSideChatOpen}
            onToggleSideChat={() => setIsSideChatOpen((open) => !open)}
          />
        ) : null}
        {!isMobile ? (
          <SidebarPanelToggleButton
            buttonRef={sidebarToggleRef}
            isCollapsed={sidebarPanelState === 'collapsed'}
            left={`calc(${SIDEBAR_PANEL_DEFAULT_SIZE_CSS} - ${SIDEBAR_TOGGLE_RIGHT_INSET}px)`}
            onToggle={toggleSidebarPanel}
          />
        ) : null}
        {activeProjectId ? (
          <>
            <SessionBookmarksDialog
              open={isBookmarksOpen}
              onClose={() => setIsBookmarksOpen(false)}
              sessionId={selectedSessionId}
              onOpenVersionPreview={(locator) => void openBookmarkedVersion(locator)}
            />
            <ReferencesLibraryDialog
              open={isLibraryOpen}
              onClose={() => setIsLibraryOpen(false)}
              projectId={activeProjectId}
            />
          </>
        ) : null}
        {isSideChatOpen ? (
          <SideChatPanel
            isOpen
            onClose={() => setIsSideChatOpen(false)}
            onForward={handleForwardSideChat}
            isSessionRunning={
              activeSession !== undefined &&
              (activeSession.status === 'running' || activeSession.status === 'waiting-permission')
            }
            sessionTitle={activeSession?.title}
          />
        ) : null}
      </div>

      {isMobile ? (
        <MobilePreviewSheet
          open={previewPanelState === 'open'}
          onClose={() => syncPreviewPanelState('collapsed')}
        />
      ) : null}

      <RenameSessionDialog
        session={sessionToRename}
        renameDraft={renameDraft}
        descriptionDraft={descriptionDraft}
        onRenameDraftChange={setRenameDraft}
        onDescriptionDraftChange={setDescriptionDraft}
        onCancel={closeRenameDialog}
        onConfirmRename={confirmRenameSession}
      />

      <DeleteSessionDialog
        session={sessionToDelete}
        canDelete={canDeleteConversations}
        onCancel={closeDeleteDialog}
        onConfirmDelete={confirmDeleteSession}
      />

      <FolderGrantsPanel
        open={folderGrantsOpen}
        onClose={() => setFolderGrantsOpen(false)}
        onGranted={() => setFolderGrantsOpen(false)}
      />

      <DownloadSessionArtifactsDialog
        session={sessionToDownloadArtifacts}
        onClose={() => setSessionToDownloadArtifacts(undefined)}
      />

      <SessionPackageExportDialog
        projectId={activeProjectId ?? ''}
        session={sessionToExportPackage}
        onClose={() => setSessionToExportPackage(undefined)}
      />

      <RoCrateExportDialog
        projectId={scopedProjectId}
        projectName={activeProject?.name ?? ''}
        open={roCrateExportOpen}
        onClose={() => setRoCrateExportOpen(false)}
      />

      <ExportConversationDialog
        session={sessionToExport}
        onClose={() => setSessionToExport(undefined)}
        onExport={(options) => {
          if (!sessionToExport) return
          setSessionToExport(undefined)
          exportConversation(sessionToExport, options)
        }}
      />

      <FilePreviewDialog
        item={fileDialogItem?.projectId === activeProjectId ? fileDialogItem : undefined}
        onClose={closeFileDialog}
      />

      <SessionNotebookDialog
        session={sessionToViewNotebook}
        onClose={() => setSessionToViewNotebook(undefined)}
      />

      <JobDetailModal
        key={jobListModal.sessionId}
        open={jobListModal.open}
        sessionId={jobListModal.sessionId}
        onClose={() => setJobListModal((modal) => ({ ...modal, open: false }))}
      />
    </main>
  )
}

export { WorkspacePage }
