import type {
  AcpPermissionGrant,
  AcpPermissionRequest,
  AcpContextUsage
} from '../../../../shared/acp'
import type { ElicitationAnswer, ElicitationRequestView } from '../../../../shared/elicitation'
import type {
  AnnotationImageRef,
  AnnotationRegion,
  ConversationAnnotation
} from '../../../../shared/annotations'
import type { NotebookSessionReference } from '../../../../shared/notebook'
import type {
  PermissionProfileId,
  SessionPermissionProfileState
} from '../../../../shared/permission-profiles'
import {
  MAX_UPLOAD_FILE_BYTES,
  formatUploadSizeLimit,
  type UploadedAttachment
} from '../../../../shared/uploads'
import { isReportableRunFailure } from '../../../../shared/run-error-classification'
import { useLanguage } from '@/i18n'
import { SessionInfoCard } from './SessionInfoCard'
import {
  AlertTriangle,
  ArrowUp,
  BookOpen,
  ChevronDown,
  FileText,
  Flag,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  ListChecks,
  Menu,
  FolderOpen,
  PanelRight,
  Plus,
  ScanEye,
  Square,
  X
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { resolveEffectiveSpecialistSkills } from '../../../../shared/specialist'

import { FileDropOverlay } from '@/components/FileDropOverlay'
import { RemoteJobBadge } from '@/components/RemoteJobBadge'
import { Button } from '@/components/ui/button'
import { ResizablePanel } from '@/components/ui/resizable'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useFileDropZone } from '@/hooks/useFileDropZone'
import { cn } from '@/lib/utils'
import type { ChatSession } from '@/stores/session-store'
import { useSessionJobStore } from '@/stores/session-job-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useSpecialistStore } from '@/stores/specialist-store'

import { ComposerEditor } from './composer/ComposerEditor'
import type { ComposerUploadTransfer } from './composer-upload-transfer'
import { docToSkillIds, type ComposerDoc } from './composer/composer-doc'
import { ComposerAgentControlsMenu } from './ComposerAgentControlsMenu'
import { NotificationBell } from '@/components/NotificationBell'
import { ComposerContextUsage } from './ComposerContextUsage'
import { ContextWindowDialog } from './ContextWindowDialog'
import { GenerateImageDialog } from './GenerateImageDialog'
import { ComposerModelPicker } from './ComposerModelPicker'
import { PermissionApprovalControls } from './PermissionApprovalControls'
import { EgressApprovalCard } from './EgressApprovalCard'
import type { EgressApprovalDecision, EgressApprovalRequest } from '../../../../shared/egress'
import { ElicitationCards } from './ElicitationCards'
import { AnnotationCards } from './AnnotationCards'
import { SelectionAnnotator } from './SelectionAnnotator'
import { normalizeRunFailureError } from './error-report'
import { ReportErrorDialog } from './ReportErrorDialog'
import { findInterruptedUserTurn } from '@/lib/acp/useWorkspaceAgentRuntime'
import { SessionInterruptedBanner } from './SessionInterruptedBanner'
import { ExtensionPreservingFileName } from './ExtensionPreservingFileName'
import { TrimmedHistoryNotice } from './TrimmedHistoryNotice'
import { ContextCompactedNotice } from './ContextCompactedNotice'
import { DeliverySelfCheckNotice } from './DeliverySelfCheckNotice'
import { useDeliverySelfCheckStore } from '../../stores/delivery-self-check-store'
import { WorkspaceMessageScroller } from './WorkspaceMessageScroller'
import { PlanProgressChip, WorkspacePlanCard } from './session-plan/SessionPlanSurfaces'
import { selectActiveBranchPlan } from './session-plan/active-branch-plan'
import { isPlanProgressVisible } from './session-plan/plan-progress'
import { respondToSessionPlan } from './session-plan/respond-to-session-plan'
import {
  createSessionPlanPreviewItem,
  createSessionReviewerPreviewItem,
  usePreviewWorkbenchStore
} from '@/stores/preview-workbench-store'
import { WorkspaceMessageEditStateProvider } from './workspace-message-edit-state'
import { workspaceHandoffLifecycleClient } from './handoff-lifecycle-source'

const composerInteractiveTransitionClassName = 'transition-colors duration-200 ease-out'

const composerIconButtonClassName = cn(
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-300 hover:bg-bg-200 hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-50',
  composerInteractiveTransitionClassName
)

const composerSendButtonClassName = cn(
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground hover:bg-primary/80 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-primary',
  composerInteractiveTransitionClassName
)

const composerSplitSendPrimaryButtonClassName = cn(
  "relative h-8 w-8 rounded-l-md rounded-r-none border-0 bg-transparent bg-clip-border text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-100 disabled:hover:bg-transparent [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-y-1.5 [@media(pointer:coarse)]:before:-left-3 [@media(pointer:coarse)]:before:right-0 [@media(pointer:coarse)]:before:content-['']",
  composerInteractiveTransitionClassName
)

const composerSplitSendMenuButtonClassName = cn(
  "relative h-8 w-8 rounded-l-none rounded-r-md border-0 bg-transparent bg-clip-border text-primary-foreground after:pointer-events-none after:absolute after:inset-y-1 after:left-0 after:w-px after:bg-primary-foreground/20 after:content-[''] hover:bg-primary-foreground/10 hover:text-primary-foreground active:translate-y-px aria-expanded:bg-primary-foreground/10 aria-expanded:text-primary-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-100 disabled:hover:bg-transparent [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-y-1.5 [@media(pointer:coarse)]:before:left-0 [@media(pointer:coarse)]:before:-right-3 [@media(pointer:coarse)]:before:content-['']",
  composerInteractiveTransitionClassName
)

const composerCancelButtonClassName = cn(
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-bg-200 text-text-000 hover:bg-bg-300',
  composerInteractiveTransitionClassName
)
const composerContentClassName = 'mx-auto w-full max-w-4xl'
const attachmentChipClassName =
  'flex h-9 min-w-0 max-w-[220px] items-center gap-2 rounded-lg border border-border-200 bg-bg-200 px-2 text-text-000'
const attachmentRemoveButtonClassName = cn(
  'flex size-6 shrink-0 items-center justify-center rounded-md text-text-300 hover:bg-bg-300 hover:text-text-000 disabled:cursor-not-allowed disabled:opacity-50',
  composerInteractiveTransitionClassName
)

// Formats the compact size label shown under each composer attachment chip.
const formatAttachmentSize = (size: number): string => {
  if (size < 1024) return `${size} B`

  const kilobytes = size / 1024

  if (kilobytes < 1024) return `${Math.round(kilobytes)} KB`

  const megabytes = kilobytes / 1024
  if (megabytes < 1024) return `${Math.round(megabytes)} MB`

  return `${(megabytes / 1024).toFixed(1)} GB`
}

type ConversationPanelProps = {
  activeSession: ChatSession | undefined
  draftDoc: ComposerDoc
  canSendMessage: boolean
  canEditDraft: boolean
  canResumeSession: boolean
  actionError: string | null
  isPreviewPanelCollapsed?: boolean
  attachments: UploadedAttachment[]
  attachmentTransfers: ComposerUploadTransfer[]
  isUploadingAttachments: boolean
  notebookReference: NotebookSessionReference | undefined
  pendingPermissions: AcpPermissionRequest[]
  pendingElicitations: ElicitationRequestView[]
  pendingEgressApprovals: EgressApprovalRequest[]
  expiredEgressApprovals: string[]
  onRespondToEgressApproval: (requestId: string, decision: EgressApprovalDecision) => void
  permissionProfile: PermissionProfileId
  permissionProfileState: SessionPermissionProfileState | undefined
  permissionGrants: AcpPermissionGrant[]
  // Latest context-window usage for the active session (undefined when the framework never reported it).
  contextUsage: AcpContextUsage | undefined
  canCompactContext?: boolean
  compactContextDisabledReason?: string
  onCompactContext?: () => void
  canChangeAgentControls: boolean
  canChangePermissionProfile: boolean
  // Auto-review toggle: whether the current session has auto-review enabled (default false).
  autoReviewEnabled: boolean
  onDraftDocChange: (doc: ComposerDoc) => void
  onComposerUndo?: () => void
  onComposerRedo?: () => void
  isHistoryBrowsing?: boolean
  historyStatus?: string
  onNavigateHistory?: (direction: 'previous' | 'next') => boolean
  onSendMessage: (forcedSkillIds: string[]) => void
  // Sends this draft as a one-turn request to plan before execution.
  onPlanFirst?: (forcedSkillIds: string[]) => void
  // A restored pending Plan has no live tool-call waiter. Every card action starts a fresh,
  // identity-bound Plan interaction instead of trying to resume the expired one.
  onRespondToRestoredPlan: (
    response: { decision: 'approved' | 'rejected' } | { feedback: string }
  ) => Promise<void>
  // Starts a new session from this session's visible branch, then sends the current draft there.
  // Optional while callers migrate to the split send affordance.
  onBranchInNewSession?: (forcedSkillIds: string[]) => void
  onStageAttachmentFiles: (files: File[]) => void
  onRemoveAttachment: (attachment: UploadedAttachment) => void
  onCancelAttachmentTransfer: (transfer: ComposerUploadTransfer) => void
  onCancelRun: () => void
  onResumeSession: () => Promise<void>
  // Re-attaches the session and hands the interrupted turn back to the agent. The runtime that owns the
  // attachment lives above this panel, so the panel asks for it rather than calling the bridge itself:
  // calling the bridge directly skipped the re-attach, and main then refused the turn.
  onContinueSession: () => Promise<void>
  onOpenNotebook: (notebook: NotebookSessionReference) => void
  onTogglePreviewPanel?: () => void
  onOpenSidebar?: () => void
  onRespondToPermission: (requestId: string, optionId?: string) => Promise<void>
  onRespondToElicitation: (
    elicitationId: string,
    action: 'accept' | 'decline',
    answers?: ElicitationAnswer
  ) => void
  pendingAnnotations: ConversationAnnotation[]
  onRemoveAnnotation: (annotationId: string) => void
  onAnnotateSelection: (source: string, text: string) => void
  // Region annotations picked on agent-generated images stage an image annotation card.
  onAnnotateImage?: (image: AnnotationImageRef, region: AnnotationRegion) => void
  onOpenFolderGrants?: () => void
  // Opens the session's evidence surface (its private bookmark trail) from the information card.
  onOpenSessionEvidence?: () => void
  onPermissionProfileChange: (profile: PermissionProfileId) => void
  onRevokePermissionGrant: (categoryKey: string) => void
  onClearPermissionGrants: () => void
  onAutoReviewToggle: (enabled: boolean) => void
  // Delegation switch (per-session): off refuses delegate_tasks fail-closed. Optional: defaults on.
  delegationEnabled?: boolean
  onDelegationToggle?: (enabled: boolean) => void
  // Enabled compute hosts for this session (providerIds); toggling is single-select.
  enabledComputeHosts: string[]
  onComputeHostToggle: (providerId: string, enabled: boolean) => void
  // Manual review: invoked by the "Request review" + menu item.
  onRequestReview: () => void
  // True when "Request review" should be disabled: no completed turn, already reviewed, or currently reviewing.
  isRequestReviewDisabled: boolean
  // Inline editing of a sent prompt is only allowed once the run settles; confirming truncates the
  // conversation at that message and resends the adjusted doc.
  canEditMessage: boolean
  onSendEditedMessage: (messageId: string, doc: ComposerDoc) => void
  canBranchInNewSession?: boolean
  onBranchFromAgentMessage?: (messageId: string) => void
  // Open job list modal for a specific session.
  onOpenJobList?: (sessionId: string) => void
  // Specialist picker. For new conversations: undefined = None. For existing sessions: always shown.
  specialistId?: string
  specialistUnavailable?: boolean
  // True when the user has selected a different specialist while the current turn is still running.
  specialistHasPendingSwitch?: boolean
  onSpecialistChange?: (specialistId: string | undefined) => void
  // Reconfigure failure recovery callbacks.
  reconfigureError?: {
    sessionId: string
    specialistName: string
    message: string
  } | null
  onReconfigureRetry?: () => void
  onReconfigureChooseOther?: () => void
  onReconfigureUseNone?: () => void
}

// Middle chat surface owns the visible conversation and local message composer UI.
const ConversationPanel = ({
  activeSession,
  draftDoc,
  canSendMessage,
  canEditDraft,
  canResumeSession,
  actionError,
  isPreviewPanelCollapsed = false,
  attachments,
  attachmentTransfers,
  isUploadingAttachments,
  notebookReference,
  pendingPermissions,
  pendingElicitations,
  onRespondToElicitation,
  pendingEgressApprovals,
  expiredEgressApprovals,
  onRespondToEgressApproval,
  pendingAnnotations,
  onRemoveAnnotation,
  onAnnotateSelection,
  onAnnotateImage,
  onOpenFolderGrants,
  onOpenSessionEvidence,
  permissionProfile,
  permissionProfileState,
  permissionGrants,
  contextUsage,
  canCompactContext = false,
  compactContextDisabledReason,
  onCompactContext,
  canChangeAgentControls,
  canChangePermissionProfile,
  autoReviewEnabled,
  delegationEnabled = true,
  onDelegationToggle = () => undefined,
  onDraftDocChange,
  onComposerUndo,
  onComposerRedo,
  isHistoryBrowsing = false,
  historyStatus = '',
  onNavigateHistory,
  onSendMessage,
  onPlanFirst,
  onRespondToRestoredPlan,
  onBranchInNewSession,
  onStageAttachmentFiles,
  onRemoveAttachment,
  onCancelAttachmentTransfer,
  onCancelRun,
  onResumeSession,
  onContinueSession,
  onOpenNotebook,
  onTogglePreviewPanel = () => undefined,
  onOpenSidebar,
  onRespondToPermission,
  onPermissionProfileChange,
  onRevokePermissionGrant,
  onClearPermissionGrants,
  onAutoReviewToggle,
  enabledComputeHosts,
  onComputeHostToggle,
  onRequestReview,
  isRequestReviewDisabled,
  canEditMessage,
  onSendEditedMessage,
  canBranchInNewSession = false,
  onBranchFromAgentMessage,
  onOpenJobList,
  specialistId,
  specialistUnavailable = false,
  specialistHasPendingSwitch = false,
  onSpecialistChange,
  reconfigureError,
  onReconfigureRetry,
  onReconfigureChooseOther,
  onReconfigureUseNone
}: ConversationPanelProps): React.JSX.Element => {
  const { t } = useLanguage()
  // The session information card is a header affordance: view state, owned here.
  const [isInfoCardOpen, setIsInfoCardOpen] = useState(false)
  const specialistItems = useSpecialistStore((state) => state.items)
  const catalogSkills = useSettingsStore((state) => state.skills)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const globalSearchShortcut = window.api?.platform === 'darwin' ? '⌘K' : 'Ctrl+K'
  // Local so the interrupted banner can show a spinner and block a double-resume until the request settles.
  const [isResuming, setIsResuming] = useState(false)
  const [isContinuing, setIsContinuing] = useState(false)
  const [continueError, setContinueError] = useState<string | undefined>(undefined)
  // Opens the reviewable, consent-gated error report dialog for a failed run.
  const [isReportOpen, setIsReportOpen] = useState(false)
  const [isContextWindowOpen, setIsContextWindowOpen] = useState(false)
  const [isGenerateImageOpen, setIsGenerateImageOpen] = useState(false)
  // Remount key for the Generate image dialog: each opening starts with a clean error/success line.
  const [generateImageEpoch, setGenerateImageEpoch] = useState(0)
  const [reportDialogEpoch, setReportDialogEpoch] = useState(0)

  const openReportDialog = (): void => {
    setReportDialogEpoch((epoch) => epoch + 1)
    setIsReportOpen(true)
  }

  // Unconditional hook: check if the active session has any jobs (running or finished).
  //
  // This is a store *selector*, not a read of the store's query helper: `allJobsForSession` is a
  // stable function, so subscribing to it directly never fired on a job update and this panel — the
  // only parent of the badge — never re-rendered when a job was created after the session had been
  // hydrated. The badge (the window's only way into the job list and its stop control) then stayed
  // invisible until some unrelated re-render happened to recompute the gate. Returning the boolean
  // keeps the subscription stable while the filter itself stays in the store's single implementation.
  const hasAnyJobs = useSessionJobStore(
    (state) => activeSession !== undefined && state.allJobsForSession(activeSession.id).length > 0
  )
  const deliveryFindings = useDeliverySelfCheckStore((state) =>
    activeSession ? state.findingsBySession[activeSession.id] : undefined
  )
  const activeBranchPlan = selectActiveBranchPlan(activeSession)
  const activePendingPlan = activeBranchPlan?.approval === 'pending' ? activeBranchPlan : undefined
  const activePendingPlanKey = activePendingPlan
    ? `${activePendingPlan.artifactVersionId}:${activePendingPlan.revision}`
    : undefined
  const [resolvedPlanKey, setResolvedPlanKey] = useState<string>()
  const pendingPlan =
    activePendingPlanKey &&
    resolvedPlanKey !== activePendingPlanKey &&
    activeSession?.status === 'waiting-plan-approval'
      ? activePendingPlan
      : undefined
  const resolvedRunError = normalizeRunFailureError(activeSession?.error)
  // Only unknown/opaque ACP-layer failures offer the "Report error → GitHub issue" affordance. The
  // reportability is resolved at failure time and persisted on the session: a model-provider error is
  // tagged non-reportable at the ACP layer, and an app-crafted reminder is recognized by its own text.
  // Fall back to classifying the raw error for sessions persisted before the flag existed (undefined).
  const isRunErrorReportable =
    activeSession?.errorReportable ?? isReportableRunFailure(activeSession?.error)

  // A failure the user has something to do about says so. The tag travels from the ACP layer (which knows
  // the provider rejected the turn) rather than being guessed from the text here.
  const runRecoveryHint =
    activeSession?.errorRecovery === 'provider-unreachable'
      ? t('recovery.providerUnreachable')
      : undefined

  const activeSpecialist = specialistId
    ? specialistItems.find((item) => item.kind === 'custom' && item.id === specialistId)
    : undefined
  const effectiveSpecialistSkills = resolveEffectiveSpecialistSkills(
    activeSpecialist?.kind === 'custom' ? activeSpecialist : undefined,
    catalogSkills.map((skill) => ({
      id: skill.id,
      frameworkName: skill.source === 'featured' ? skill.id : skill.name,
      displayName: skill.name
    }))
  )
  const allowedSkillIds =
    effectiveSpecialistSkills.kind === 'specialist'
      ? effectiveSpecialistSkills.skillIds
      : specialistId
        ? []
        : undefined

  // Re-attaches the interrupted session; on success the banner unmounts, so guard the state update.
  const handleResume = async (): Promise<void> => {
    if (!canResumeSession || isResuming) return

    setIsResuming(true)
    try {
      await onResumeSession()
    } finally {
      setIsResuming(false)
    }
  }

  // The turn this banner is about, so Continue can name the very message that was interrupted.
  const interruptedTurn = useMemo(
    () =>
      activeSession?.interrupted ? findInterruptedUserTurn(activeSession.messages) : undefined,
    [activeSession]
  )

  // Hands the interrupted turn back to the agent. Unlike Resume this does not send a new message: the
  // same prompt continues, and main leaves a continuation that is already in flight alone.
  const handleContinue = async (): Promise<void> => {
    if (!activeSession || !interruptedTurn || isContinuing || isResuming) return

    setIsContinuing(true)
    setContinueError(undefined)
    try {
      await onContinueSession()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setContinueError(t('ws.continueTurnFailed').replace('{detail}', detail))
    } finally {
      setIsContinuing(false)
    }
  }

  // Drag-and-drop shares the same staging callback as the picker and paste paths.
  const { isDragging, dropZoneProps } = useFileDropZone({
    enabled: canEditDraft && !isUploadingAttachments,
    onFiles: onStageAttachmentFiles
  })

  // Submits the current doc, passing the ids of any skills picked as inline chips.
  const handleSubmit = (): void => {
    if (!canEditDraft) return
    onSendMessage(docToSkillIds(draftDoc))
  }

  const handleBranchInNewSession = (): void => {
    if (!canSendMessage || !onBranchInNewSession) return
    onBranchInNewSession(docToSkillIds(draftDoc))
  }

  const respondToPendingPlan = async (
    response: { decision: 'approved' | 'rejected' } | { feedback: string }
  ): Promise<void> => {
    if (!activeSession || !pendingPlan) return
    if (!activeSession.activeRun) {
      await onRespondToRestoredPlan(response)
      return
    }
    await respondToSessionPlan(
      {
        projectId: activeSession.projectId,
        sessionId: activeSession.id,
        projection: pendingPlan
      },
      response
    )
  }

  const openPendingPlan = (): void => {
    if (!activeSession || !pendingPlan) return
    usePreviewWorkbenchStore
      .getState()
      .upsertAndActivateItem(
        createSessionPlanPreviewItem(activeSession.id, activeSession.projectId)
      )
  }

  const hasTextDraft = draftDoc.nodes.some(
    (node) => node.type === 'text' && node.text.trim().length > 0
  )
  const canPlanFirst = canSendMessage && hasTextDraft && onPlanFirst !== undefined

  const handlePlanFirst = (): void => {
    if (!canPlanFirst || !onPlanFirst) return
    onPlanFirst(docToSkillIds(draftDoc))
  }

  // Converts the hidden file input selection into the shared staging callback.
  const handleAttachmentInputChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? [])

    // Reset the input so choosing the same file again still triggers a change event.
    event.target.value = ''

    if (files.length > 0) {
      onStageAttachmentFiles(files)
    }
  }

  // Treats pasted clipboard files exactly like selected files, then keeps text paste behavior intact.
  const handleMessageDraftPaste = (event: React.ClipboardEvent<HTMLDivElement>): void => {
    if (!canEditDraft || isUploadingAttachments) return

    const files = Array.from(event.clipboardData.files)

    if (files.length === 0) {
      // Long plain-text pastes (10k+ chars or 300+ lines) become a managed attachment card
      // instead of flooding the draft; the original text is preserved verbatim in the file.
      const text = event.clipboardData.getData('text/plain')
      if (text.length > 10000 || text.split('\n').length > 300) {
        event.preventDefault()
        onStageAttachmentFiles([
          new File([text], `pasted-text-${Date.now()}.txt`, { type: 'text/plain' })
        ])
      }
      return
    }

    event.preventDefault()
    onStageAttachmentFiles(files)
  }

  return (
    <>
      {/* Floating "add as annotation" affordance for text selections in the workspace. */}
      <SelectionAnnotator onAnnotate={onAnnotateSelection} disabled={!canEditDraft} />
      <ResizablePanel id="main-content" defaultSize="60%" minSize="30%">
        <section
          data-slot="conversation-panel"
          className="flex h-full min-w-0 flex-col overflow-hidden bg-card max-md:p-0"
          data-annotation-source="转录"
          data-session-id={activeSession?.id ?? ''}
          data-agent-running={activeSession?.status === 'running' ? 'true' : 'false'}
        >
          <header
            data-testid="conversation-header"
            // md:pr leaves room for the workspace top-controls cluster (4.5rem) plus the open side-chat
            // panel (--side-chat-panel, 20rem): when the preview panel is collapsed or the side chat is
            // open, that cluster sits over this header, and without the reserve the folder-grants button
            // ended up underneath the side-chat toggle.
            className="relative flex shrink-0 items-center gap-3 px-5 pb-4 pt-3 max-md:px-2 max-md:pb-2 max-md:pt-[max(env(safe-area-inset-top),0.5rem)] md:pr-[calc(5.5rem_+_var(--side-chat-panel,0rem))]"
          >
            <button
              type="button"
              className="grid size-9 shrink-0 place-items-center rounded-lg text-text-300 hover:bg-surface-control-hover hover:text-text-000 md:hidden"
              aria-label={t('ws.openNavigation')}
              onClick={onOpenSidebar}
            >
              <Menu className="size-5" strokeWidth={2} aria-hidden="true" />
            </button>
            <h1 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-text-000">
              <button
                type="button"
                data-testid="conversation-title-button"
                className="max-w-full truncate text-left hover:underline"
                aria-expanded={isInfoCardOpen}
                title={t('sessionInfo.title')}
                onClick={() => setIsInfoCardOpen((open) => !open)}
              >
                {activeSession?.title ?? t('ws.newConversation')}
              </button>
            </h1>
            {isInfoCardOpen && activeSession ? (
              <SessionInfoCard
                key={activeSession.id}
                session={activeSession}
                onOpenEvidence={onOpenSessionEvidence}
                onOpenReview={() => {
                  // A session-level entry: no review id, so the surface opens on the checklist and explains
                  // itself when this session has no review yet, instead of being unreachable until one exists.
                  usePreviewWorkbenchStore.getState().upsertAndActivateItem(
                    createSessionReviewerPreviewItem({
                      sessionId: activeSession.id,
                      findingId: undefined,
                      locator: undefined
                    })
                  )
                }}
                onClose={() => setIsInfoCardOpen(false)}
              />
            ) : null}
            {onOpenFolderGrants ? (
              <button
                type="button"
                aria-label={t('ws.folderGrantsTitle')}
                title={t('ws.folderGrantsTitle')}
                onClick={onOpenFolderGrants}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg text-text-300 hover:bg-surface-control-hover hover:text-text-000"
              >
                <FolderOpen className="size-4" strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
            <NotificationBell className="md:hidden" />
            <button
              type="button"
              className={`flex size-7 shrink-0 items-center justify-center rounded-lg hover:bg-surface-control-hover md:hidden ${
                isPreviewPanelCollapsed ? 'text-action-panel-toggle' : 'text-primary'
              }`}
              aria-label={
                isPreviewPanelCollapsed ? t('ws.expandPreviewPanel') : t('ws.collapsePreviewPanel')
              }
              aria-expanded={!isPreviewPanelCollapsed}
              aria-controls="right-panel"
              onClick={onTogglePreviewPanel}
            >
              <PanelRight className="size-4" strokeWidth={2} fill="none" aria-hidden="true" />
            </button>
          </header>

          {/* A bounded history is stated before the transcript, never silently implied (P3-9 / 3.7). */}
          <TrimmedHistoryNotice retention={activeSession?.retention} />
          <ContextCompactedNotice compaction={activeSession?.compaction} />
          <DeliverySelfCheckNotice findings={deliveryFindings} />

          <WorkspaceMessageEditStateProvider canEditMessage={canEditMessage}>
            <WorkspaceMessageScroller
              activeSession={activeSession}
              onSendEditedMessage={onSendEditedMessage}
              canBranchInNewSession={canBranchInNewSession}
              onBranchInNewSession={onBranchFromAgentMessage}
              onAnnotateImage={onAnnotateImage}
              handoffLifecycleSource={workspaceHandoffLifecycleClient}
              onRetryHandoff={(request) => workspaceHandoffLifecycleClient.retry(request)}
            />
          </WorkspaceMessageEditStateProvider>

          <div className="relative shrink-0">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-card to-card/0"
            />

            <div className="px-2 pb-[max(env(safe-area-inset-bottom),0.5rem)] md:px-4 md:pb-2">
              {/* Runtime and session errors stay near the composer so recovery is visible. */}
              <div className={composerContentClassName}>
                {/* Staged annotation cards (user-selected workspace context for the next message). */}
                <AnnotationCards annotations={pendingAnnotations} onRemove={onRemoveAnnotation} />
                <div className="px-1 md:px-3">
                  {/* Interrupted sessions get a neutral banner with a Resume action instead of the
                    red error box, so the user can re-attach the runtime and keep chatting. */}
                  {activeSession?.interrupted ? (
                    <SessionInterruptedBanner
                      message={activeSession.error ?? t('ws.sessionInterrupted')}
                      isDisabled={!canResumeSession}
                      isResuming={isResuming}
                      isContinuing={isContinuing}
                      canContinue={Boolean(interruptedTurn)}
                      continueError={continueError}
                      onResume={() => void handleResume()}
                      onContinue={() => void handleContinue()}
                    />
                  ) : activeSession?.compacting ? (
                    // Auto-recovery after a request-size overflow: a neutral note, not the red error box,
                    // while the agent context is reset and the conversation is replayed as text.
                    <div className="mb-2 flex items-center gap-2 rounded-lg border border-border-200 bg-bg-200 px-3 py-2 text-[12px] leading-5 text-text-300">
                      <Loader2
                        className="size-3.5 animate-spin"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      {t('settings.compactingConversation')}
                    </div>
                  ) : actionError || activeSession?.status === 'error' ? (
                    <div className="mb-2 flex flex-col gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] leading-5 text-red-700 dark:border-red-800/50 dark:bg-red-950/20 dark:text-red-300">
                      {/* Transient action errors and a run failure can coexist; show each on its own row
                        so the run's report affordance is never suppressed by a transient error. */}
                      {actionError ? (
                        <span className="min-w-0 break-words">{actionError}</span>
                      ) : null}
                      {runRecoveryHint ? (
                        <span className="min-w-0 break-words">{runRecoveryHint}</span>
                      ) : null}
                      {activeSession?.status === 'error' ? (
                        <div className="flex items-start gap-2">
                          <span className="min-w-0 flex-1 break-words">{resolvedRunError}</span>
                          {/* The button sits on the failure row beside the run's own error, so the shown
                            text and the reported text are always the same error. Shown only for an
                            unknown failure — a recognized one (app guidance or a known provider error)
                            keeps its message but is not a bug worth a GitHub issue. */}
                          {isRunErrorReportable ? (
                            <button
                              type="button"
                              onClick={openReportDialog}
                              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-red-200 bg-red-100/60 px-2 font-medium text-red-700 hover:bg-red-100 dark:border-red-800/50 dark:bg-red-900/30 dark:text-red-300 dark:hover:bg-red-900/40"
                              aria-label={t('ws.reportThisError')}
                            >
                              <Flag className="size-3" strokeWidth={2.2} aria-hidden="true" />
                              {t('ws.reportError')}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Permission controls are already filtered to the visible session by the page. */}
                  <PermissionApprovalControls
                    requests={pendingPermissions}
                    onRespond={onRespondToPermission}
                    notebookLookup={
                      activeSession
                        ? {
                            sessionId: activeSession.id,
                            workspaceCwd: activeSession.cwd ?? '',
                            projectName: activeSession.projectId
                          }
                        : undefined
                    }
                  />

                  {/* Structured clarification cards (ACP elicitation) for the visible session. */}
                  <ElicitationCards
                    requests={pendingElicitations}
                    onRespond={onRespondToElicitation}
                  />

                  {/* Blocked egress destinations surface as in-conversation approval cards. */}
                  {pendingEgressApprovals.map((request) => (
                    <EgressApprovalCard
                      key={request.requestId}
                      request={request}
                      expired={expiredEgressApprovals.includes(request.requestId)}
                      onRespond={onRespondToEgressApproval}
                    />
                  ))}

                  {/* Switching between a compact job bar and Notebook chrome remounts this layer so a
                    Notebook that becomes available after jobs still receives its entrance animation. */}
                  {notebookReference ||
                  hasAnyJobs ||
                  (activeBranchPlan ? isPlanProgressVisible(activeBranchPlan) : false) ? (
                    <div
                      key={notebookReference ? `notebook-${notebookReference.sessionId}` : 'jobs'}
                      className={cn(
                        'flex px-2',
                        notebookReference
                          ? 'relative -mb-8 min-h-[68px] items-start rounded-xl bg-bg-200 pt-1 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200 motion-safe:ease-out'
                          : 'mb-2 min-h-9 items-center rounded-xl border border-border bg-card shadow-card'
                      )}
                    >
                      {activeSession &&
                      activeBranchPlan &&
                      isPlanProgressVisible(activeBranchPlan) ? (
                        <PlanProgressChip
                          projection={activeBranchPlan}
                          onOpen={() => {
                            usePreviewWorkbenchStore
                              .getState()
                              .upsertAndActivateItem(
                                createSessionPlanPreviewItem(
                                  activeSession.id,
                                  activeSession.projectId,
                                  activeBranchPlan.artifactVersionId
                                )
                              )
                          }}
                        />
                      ) : null}
                      {notebookReference ? (
                        <button
                          type="button"
                          className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] font-normal text-text-100 transition-colors duration-200 ease-out hover:bg-bg-300 hover:text-text-000"
                          aria-label={t('ws.openNotebook')}
                          aria-controls="right-panel"
                          onClick={() => onOpenNotebook(notebookReference)}
                        >
                          <BookOpen className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          {t('ws.notebookLabel')}
                        </button>
                      ) : null}
                      <div className="flex-1" />
                      {hasAnyJobs && activeSession ? (
                        <RemoteJobBadge
                          sessionId={activeSession.id}
                          onOpenJobList={
                            onOpenJobList ? () => onOpenJobList(activeSession.id) : undefined
                          }
                        />
                      ) : null}
                    </div>
                  ) : null}

                  <div className="relative">
                    <div aria-hidden="true" className="relative -mb-8 rounded-xl bg-bg-200 pb-8" />

                    {/* Reconfigure failure banner: shown directly above the composer when a pre-send
                      specialist reconfigure failed. Draft is preserved; three recovery actions. */}
                    {reconfigureError ? (
                      <div
                        className="relative z-10 mb-2 flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/[0.08] px-3 py-2.5"
                        role="alert"
                        data-testid="reconfigure-error-banner"
                      >
                        <AlertTriangle
                          className="mt-0.5 size-3.5 shrink-0 text-red-400"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-medium leading-5 text-red-300">
                            {t('conversation.switchSpecialistFailed', {
                              name: reconfigureError.specialistName
                            })}
                          </div>
                          <div className="text-xs leading-4 text-red-400/80">
                            The agent session could not be reconfigured. Your draft has been
                            preserved.
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={onReconfigureRetry}
                              className="flex h-6 items-center rounded px-2 text-xs font-medium text-red-300 hover:bg-red-500/15 border border-red-500/30"
                            >
                              {t('common.retry')}
                            </button>
                            <button
                              type="button"
                              onClick={onReconfigureChooseOther}
                              className="flex h-6 items-center rounded px-2 text-xs text-red-400/80 hover:bg-red-500/10 border border-red-500/20"
                            >
                              {t('conversation.chooseSpecialist')}
                            </button>
                            <button
                              type="button"
                              onClick={onReconfigureUseNone}
                              className="flex h-6 items-center rounded px-2 text-xs text-red-400/80 hover:bg-red-500/10 border border-red-500/20"
                            >
                              Use None (Main Agent)
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {pendingPlan ? (
                      <WorkspacePlanCard
                        className="relative z-10"
                        projection={pendingPlan}
                        onOpen={openPendingPlan}
                        onRespond={(decision) => respondToPendingPlan({ decision })}
                        onSubmitResponse={(text) => respondToPendingPlan({ feedback: text })}
                        onResolved={() => setResolvedPlanKey(activePendingPlanKey)}
                      />
                    ) : null}

                    {/* Composer keeps draft input local until submit delegates to the session store.
                      Enter-to-send is owned by ComposerEditor; the form only guards native submit. */}
                    <form
                      className={cn(
                        'relative z-10 flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-card',
                        pendingPlan && 'hidden'
                      )}
                      onSubmit={(event) => event.preventDefault()}
                      {...dropZoneProps}
                    >
                      {/* File-drag overlay is scoped to the composer input card only. */}
                      {isDragging ? (
                        <FileDropOverlay label={t('ws.dropFilesToAttach')} className="rounded-xl" />
                      ) : null}
                      <div className="flex flex-col gap-2">
                        {attachments.length > 0 || attachmentTransfers.length > 0 ? (
                          <div className="flex max-h-[92px] flex-wrap gap-2 overflow-y-auto border-b border-border-200 pb-2">
                            {/* Composer attachments remain removable until the prompt is submitted. */}
                            {attachments.map((attachment) => {
                              const AttachmentIcon = attachment.mimeType?.startsWith('image/')
                                ? ImageIcon
                                : FileText
                              const attachmentName = attachment.originalName || attachment.name

                              return (
                                <div key={attachment.id} className={attachmentChipClassName}>
                                  <AttachmentIcon
                                    className="size-4 shrink-0 text-text-300"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <ExtensionPreservingFileName
                                      name={attachmentName}
                                      className="text-[12px] leading-4"
                                    />
                                    <div className="truncate text-xs leading-3 text-text-300">
                                      {formatAttachmentSize(attachment.size)}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    className={attachmentRemoveButtonClassName}
                                    disabled={!canEditDraft}
                                    aria-label={t('aria.removeAttachment').replace(
                                      '{name}',
                                      attachmentName
                                    )}
                                    onClick={() => onRemoveAttachment(attachment)}
                                  >
                                    <X className="size-3.5" strokeWidth={2.2} aria-hidden="true" />
                                  </button>
                                </div>
                              )
                            })}
                            {attachmentTransfers.map((transfer) => {
                              const AttachmentIcon = transfer.mimeType?.startsWith('image/')
                                ? ImageIcon
                                : FileText
                              const percent =
                                transfer.totalBytes === 0
                                  ? 100
                                  : Math.min(
                                      100,
                                      Math.round(
                                        (transfer.receivedBytes / transfer.totalBytes) * 100
                                      )
                                    )
                              const statusLabel =
                                transfer.status === 'queued'
                                  ? t('common.queued')
                                  : transfer.status === 'cancelling'
                                    ? t('common.cancelling')
                                    : transfer.status === 'error'
                                      ? transfer.error || t('ws.uploadFailed')
                                      : `${percent}% of ${formatAttachmentSize(transfer.totalBytes)}`

                              return (
                                <div
                                  key={transfer.transferId}
                                  className={`${attachmentChipClassName} h-11`}
                                >
                                  <AttachmentIcon
                                    className="size-4 shrink-0 text-text-300"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <ExtensionPreservingFileName
                                      name={transfer.name}
                                      className="text-[12px] leading-4"
                                    />
                                    <div
                                      className={`truncate text-xs leading-3 ${
                                        transfer.status === 'error'
                                          ? 'text-red-600'
                                          : 'text-text-300'
                                      }`}
                                      title={statusLabel}
                                    >
                                      {statusLabel}
                                    </div>
                                    {transfer.status === 'uploading' ? (
                                      <div
                                        className="mt-1 h-0.5 overflow-hidden rounded-full bg-bg-300"
                                        role="progressbar"
                                        aria-label={t('aria.uploadingItem').replace(
                                          '{name}',
                                          transfer.name
                                        )}
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={percent}
                                      >
                                        <div
                                          className="h-full rounded-full bg-primary transition-[width]"
                                          style={{ width: `${percent}%` }}
                                        />
                                      </div>
                                    ) : null}
                                  </div>
                                  <button
                                    type="button"
                                    className={attachmentRemoveButtonClassName}
                                    disabled={!canEditDraft || transfer.status === 'cancelling'}
                                    aria-label={
                                      transfer.status === 'error'
                                        ? t('a11y.removeFailedAttachment', { name: transfer.name })
                                        : t('a11y.cancelAttachment', { name: transfer.name })
                                    }
                                    onClick={() => onCancelAttachmentTransfer(transfer)}
                                  >
                                    <X className="size-3.5" strokeWidth={2.2} aria-hidden="true" />
                                  </button>
                                </div>
                              )
                            })}
                          </div>
                        ) : null}

                        <div className="relative min-w-0 flex-1">
                          {/* Draft editing waits for persistence hydration to avoid targeting the wrong session. */}
                          <ComposerEditor
                            doc={draftDoc}
                            onDocChange={onDraftDocChange}
                            onSubmit={handleSubmit}
                            onPaste={handleMessageDraftPaste}
                            disabled={!canEditDraft}
                            placeholder={`${t('workspace.askAnything')} — ${t('ws.composerSlashSkills')} · ${t('ws.composerAtFiles')} · ${t('ws.composerHashSessions')} · ${t('ws.composerSearchHint').replace('{k}', globalSearchShortcut)} · ${t('ws.composerHistoryHint')}`}
                            ariaLabel={t('ws.askAnything')}
                            allowedSkillIds={allowedSkillIds}
                            sessionId={activeSession?.id}
                            onUndo={onComposerUndo}
                            onRedo={onComposerRedo}
                            isHistoryBrowsing={isHistoryBrowsing}
                            historyStatus={historyStatus}
                            historyDescription={t('ws.composerHistoryDescription')}
                            onNavigateHistory={onNavigateHistory}
                          />
                        </div>

                        {/* flex-wrap + min-w-0: dragging the preview pane left narrows this column; the
                            toolbar used to stay on one line and push Send past the card's right border.
                            The low-priority context-details link also drops out under 34rem. */}
                        <div className="@container/composer flex min-w-0 flex-wrap items-center gap-1">
                          {/* The + button opens a dropdown for Attach files and Request review actions. */}
                          <DropdownMenu>
                            <TooltipProvider delayDuration={200}>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <DropdownMenuTrigger asChild>
                                    <button
                                      type="button"
                                      disabled={
                                        isUploadingAttachments ||
                                        (!canEditDraft && !activeBranchPlan)
                                      }
                                      className={composerIconButtonClassName}
                                      aria-label={
                                        activeBranchPlan
                                          ? 'Add attachment, view plan, or request review'
                                          : t('ws.addAttachmentOrRequestReview')
                                      }
                                      data-testid="composer-plus-trigger"
                                    >
                                      <Plus className="size-4" strokeWidth={2} aria-hidden="true" />
                                    </button>
                                  </DropdownMenuTrigger>
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                  {activeBranchPlan
                                    ? 'Add attachment, view plan, or request review'
                                    : t('ws.addAttachmentOrRequestReview')}
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                            <DropdownMenuContent side="top" align="start" className="w-64">
                              <DropdownMenuItem
                                data-testid="menu-attach-files"
                                disabled={!canEditDraft || isUploadingAttachments}
                                onSelect={() => fileInputRef.current?.click()}
                              >
                                <FileText
                                  className="mr-2 size-4 text-text-300"
                                  aria-hidden="true"
                                />
                                {t('ws.attachFiles')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                data-testid="menu-generate-image"
                                disabled={!activeSession?.id || !activeSession?.projectId}
                                onSelect={() => {
                                  setGenerateImageEpoch((epoch) => epoch + 1)
                                  setIsGenerateImageOpen(true)
                                }}
                              >
                                <ImageIcon
                                  className="mr-2 size-4 text-text-300"
                                  aria-hidden="true"
                                />
                                {t('ws.generateImage')}
                              </DropdownMenuItem>
                              <div
                                className="px-2 py-1.5 text-xs leading-4 text-text-300"
                                data-testid="attachment-limits"
                              >
                                {t('settings.anyFileType').replace(
                                  '{size}',
                                  formatUploadSizeLimit(MAX_UPLOAD_FILE_BYTES)
                                )}{' '}
                                {t('settings.largeFilesLinkedNotEmbedded')}
                              </div>
                              <DropdownMenuSeparator />
                              {activeSession && activeBranchPlan ? (
                                <>
                                  <DropdownMenuItem
                                    data-testid="menu-view-plan"
                                    onSelect={() => {
                                      usePreviewWorkbenchStore
                                        .getState()
                                        .upsertAndActivateItem(
                                          createSessionPlanPreviewItem(
                                            activeSession.id,
                                            activeSession.projectId,
                                            activeBranchPlan.artifactVersionId
                                          )
                                        )
                                    }}
                                  >
                                    <BookOpen
                                      className="mr-2 size-4 text-text-300"
                                      aria-hidden="true"
                                    />
                                    <span className="flex-1">{t('workspace.viewPlan')}</span>
                                    <span className="text-xs text-text-300">
                                      {activeBranchPlan.counts.completed}/
                                      {activeBranchPlan.counts.steps}
                                    </span>
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                </>
                              ) : null}
                              <DropdownMenuItem
                                data-testid="menu-request-review"
                                disabled={!canEditDraft || isRequestReviewDisabled}
                                onSelect={() => {
                                  if (canEditDraft && !isRequestReviewDisabled) onRequestReview()
                                }}
                              >
                                <ScanEye className="mr-2 size-4 text-text-300" aria-hidden="true" />
                                {t('ws.requestReview')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                          {/* The native picker is hidden because the composer button carries the UI. */}
                          <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            className="hidden"
                            tabIndex={-1}
                            onChange={handleAttachmentInputChange}
                          />

                          <ComposerAgentControlsMenu
                            profile={permissionProfile}
                            profileState={permissionProfileState}
                            grants={permissionGrants}
                            autoReviewEnabled={autoReviewEnabled}
                            readOnly={!canChangeAgentControls}
                            permissionProfileReadOnly={!canChangePermissionProfile}
                            grantActionsReadOnly={false}
                            autoReviewDisabled={!canEditDraft}
                            enabledComputeHosts={enabledComputeHosts}
                            onComputeHostToggle={onComputeHostToggle}
                            onProfileChange={onPermissionProfileChange}
                            onAutoReviewChange={onAutoReviewToggle}
                            delegationEnabled={delegationEnabled}
                            onDelegationChange={onDelegationToggle}
                            onRevokeGrant={onRevokePermissionGrant}
                            onClearGrants={onClearPermissionGrants}
                            showSpecialist={
                              // Show for new conversations when a change handler is provided,
                              // or for any existing session (so the user can always switch).
                              (!activeSession && onSpecialistChange !== undefined) ||
                              activeSession !== undefined
                            }
                            specialistId={specialistId}
                            specialistUnavailable={specialistUnavailable}
                            onSpecialistChange={onSpecialistChange}
                          />

                          {/* Compatibility indicator for an explicit user selection while a turn is
                            running. Approved SDK switches are represented by the durable lifecycle
                            row and never wait for another user message. */}
                          {specialistHasPendingSwitch ? (
                            <span
                              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-blue-500/25 bg-blue-500/10 px-2 py-0.5 text-xs italic text-blue-400"
                              data-testid="specialist-pending-switch-chip"
                              aria-label={t('ws.specialistSwitchPending')}
                            >
                              {t('conversation.switchingThisTurn')}
                            </span>
                          ) : null}

                          <div className="flex-1" />

                          {/* Context-window usage for the active session (renders nothing when the
                            framework doesn't report usage). Sits with the model it pertains to. */}
                          <ComposerContextUsage
                            contextUsage={contextUsage}
                            canCompact={canCompactContext}
                            compacting={activeSession?.compacting === true}
                            compactDisabledReason={compactContextDisabledReason}
                            onCompact={onCompactContext}
                          />
                          <button
                            type="button"
                            className="text-xs text-muted-foreground underline-offset-4 hover:underline @max-[34rem]/composer:hidden"
                            onClick={() => setIsContextWindowOpen(true)}
                            aria-label={t('ws.contextWindow')}
                          >
                            {t('ws.contextDetails')}
                          </button>

                          {/* Model/provider switcher; hides itself unless more than one is configured.
                            Grouped on the right with Send, mirroring the reference composer layout. */}
                          <ComposerModelPicker />

                          {activeSession?.status === 'running' ||
                          activeSession?.status === 'waiting-permission' ||
                          activeSession?.compacting ||
                          activeSession?.fixLoopActive ? (
                            // Running sessions expose cancel instead of send to prevent overlapping turns.
                            // During a fix loop the main agent may be idle (the reviewer-review sub-phase runs
                            // in a separate ACP session), so fixLoopActive keeps the cancel affordance
                            // reachable across the whole loop, not just the agent-fix running turn.
                            <div
                              data-testid="composer-running-control-slot"
                              className={cn(
                                'flex shrink-0 justify-end',
                                onPlanFirst || onBranchInNewSession
                                  ? 'w-16 [@media(pointer:coarse)]:mx-3'
                                  : 'w-8'
                              )}
                            >
                              <button
                                type="button"
                                onClick={onCancelRun}
                                className={composerCancelButtonClassName}
                                aria-label={t('ws.cancelRun')}
                              >
                                <Square className="size-3.5" strokeWidth={2.2} aria-hidden="true" />
                              </button>
                            </div>
                          ) : onPlanFirst || onBranchInNewSession ? (
                            <TooltipProvider delayDuration={200}>
                              <div
                                role="group"
                                aria-label={t('workspace.sendOptions')}
                                className={cn(
                                  'flex rounded-md bg-primary text-primary-foreground [@media(pointer:coarse)]:mx-3',
                                  !canSendMessage && 'opacity-50'
                                )}
                              >
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      onClick={handleSubmit}
                                      disabled={!canSendMessage}
                                      className={composerSplitSendPrimaryButtonClassName}
                                      data-perf="composer-send"
                                      aria-label={t('ws.sendMessage')}
                                    >
                                      <ArrowUp
                                        className="size-4"
                                        strokeWidth={2.2}
                                        aria-hidden="true"
                                      />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent side="top">{t('ws.sendMessage')}</TooltipContent>
                                </Tooltip>
                                <DropdownMenu>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <DropdownMenuTrigger asChild>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon"
                                          disabled={
                                            !canPlanFirst &&
                                            (!canSendMessage || !onBranchInNewSession)
                                          }
                                          className={composerSplitSendMenuButtonClassName}
                                          aria-label={t('workspace.moreSendOptions')}
                                          aria-haspopup="menu"
                                          data-testid="branch-send-menu-trigger"
                                        >
                                          <ChevronDown
                                            className="size-3.5"
                                            strokeWidth={2.2}
                                            aria-hidden="true"
                                          />
                                        </Button>
                                      </DropdownMenuTrigger>
                                    </TooltipTrigger>
                                    <TooltipContent side="top">
                                      {t('common.moreSendOptions')}
                                    </TooltipContent>
                                  </Tooltip>
                                  <DropdownMenuContent side="top" align="end" className="w-56">
                                    <DropdownMenuItem
                                      data-testid="menu-plan-first"
                                      disabled={!canPlanFirst}
                                      onSelect={handlePlanFirst}
                                      className="whitespace-nowrap [@media(pointer:coarse)]:min-h-11"
                                    >
                                      <ListChecks
                                        className="mr-2 size-4 text-text-300"
                                        aria-hidden="true"
                                      />
                                      {t('conversation.planFirst')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      data-testid="menu-branch-in-new-session"
                                      disabled={!canSendMessage || !onBranchInNewSession}
                                      onSelect={handleBranchInNewSession}
                                      className="whitespace-nowrap [@media(pointer:coarse)]:min-h-11"
                                    >
                                      <GitBranch
                                        className="mr-2 size-4 text-text-300"
                                        aria-hidden="true"
                                      />
                                      {t('conversation.branchNewSession')}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </TooltipProvider>
                          ) : (
                            <button
                              type="button"
                              onClick={handleSubmit}
                              disabled={!canSendMessage}
                              className={composerSendButtonClassName}
                              aria-label={t('ws.sendMessage')}
                            >
                              <ArrowUp className="size-4" strokeWidth={2.2} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    </form>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Remount on each open so editable report state resets, then stay mounted for Radix's exit. */}
          <ReportErrorDialog
            key={reportDialogEpoch}
            open={isReportOpen}
            error={resolvedRunError}
            subject={{
              agentFrameworkId: activeSession?.agentFrameworkId,
              agentBackendId: activeSession?.agentBackendId,
              model: activeSession?.agentModel
            }}
            onClose={() => setIsReportOpen(false)}
          />
          <ContextWindowDialog
            open={isContextWindowOpen}
            session={activeSession}
            contextUsage={contextUsage}
            onOpenChange={setIsContextWindowOpen}
          />
          <GenerateImageDialog
            key={generateImageEpoch}
            open={isGenerateImageOpen}
            projectId={activeSession?.projectId}
            sessionId={activeSession?.id}
            onOpenChange={setIsGenerateImageOpen}
          />
        </section>
      </ResizablePanel>
    </>
  )
}

export { ConversationPanel }
