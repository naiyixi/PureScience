import { memo } from 'react'

import { useLanguage } from '@/i18n'
import { getUiLocale } from '@/lib/ui-locale'
import { AgentMarkdown } from '@/components/streamdown/AgentMarkdown'
import {
  countRender,
  countRowMount,
  countRenderReason,
  countSelectorValue,
  recordRenderAtCommit,
  recordRenderCauses,
  recordRenderForRole,
  recordRenderReason
} from '@/lib/perf/render-counter'
import { useTranscriptCapabilities } from './transcript-capabilities-context'
import {
  readWorkspaceMessageCanEdit,
  useWorkspaceMessageEditState
} from './workspace-message-edit-state-context'
import { MessageScrollerItem } from '@/components/ui/message-scroller'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn, formatByteSize } from '@/lib/utils'
import { useSettingsStore } from '@/stores/settings-store'
import { useSessionStore, countUserTurnsAfter } from '@/stores/session-store'
import { resolveMessageContent, selectLiveMessageContent } from './message-content-subscription'
import type { ChatMessage, ChatSession } from '@/stores/session-store'
import { Collapsible } from 'radix-ui'
import {
  Bot,
  Bookmark,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleGauge,
  Copy,
  FileText,
  GitBranch,
  Image as ImageIcon,
  Pencil
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type FocusEvent } from 'react'
import {
  BUILTIN_AGENT_RUNTIME_ID,
  isAgentFrameworkId
} from '../../../../shared/settings'
import type { ArtifactPreviewResult } from '../../../../shared/artifacts'
import type { ProvenanceMessagePart } from '../../../../shared/artifact-provenance'
import type { AcpTurnTokenUsage } from '../../../../shared/acp'
import type { AnnotationImageRef, AnnotationRegion } from '../../../../shared/annotations'
import type { PersistedRuntimeSegment } from '../../../../shared/conversation-graph'
import type { MessagePart } from '../../../../shared/session-persistence'
import { getUploadedAttachmentName } from '../../../../shared/uploads'

import { ArtifactPreview } from './artifact-preview'
import { ComposerEditor } from './composer/ComposerEditor'
import { ImageRegionAnnotator } from './ImageRegionAnnotator'
import { EditMessageConfirmDialog } from './EditMessageConfirmDialog'
import { ExtensionPreservingFileName } from './ExtensionPreservingFileName'
import { providerKindKey } from '../settings/provider-form-value'
import { AgentFrameworkIcon, ProviderKindIcon } from '../settings/provider-icons'
import {
  docFromMessageParts,
  docFromText,
  docIsEmpty,
  emptyDoc,
  type ComposerDoc
} from './composer/composer-doc'
import {
  ARTIFACT_PREVIEW_BYTES,
  getArtifactName,
  shouldReadArtifactPreview
} from './artifact-preview-utils'
import { FILE_MISSING_TAG_KEY, isUnavailableFileError } from './previews/preview-errors'
import { useNearViewport } from './previews/useNearViewport'
import { useUnavailablePreviewProbe } from './previews/useUnavailablePreviewProbe'
import { resolveSessionProviderId } from './error-report'
import { copyText } from '@/lib/copy-text'

type MessageArtifact = NonNullable<ChatSession['artifacts']>[number]
type MessageUploadAttachment = NonNullable<ChatMessage['uploads']>[number]
type MessageImage = NonNullable<ChatMessage['images']>[number]
type ArtifactMentionPart = Extract<MessagePart, { type: 'artifact' }>
type MessageRuntimeIdentity = Partial<
  Pick<PersistedRuntimeSegment, 'frameworkId' | 'backendId' | 'model' | 'agentName'>
>
type WorkspaceMessageItemProps = {
  message: ChatMessage
  // The Session this message belongs to, used to read the message's *text* from the store: the
  // transcript's containers keep their props across a streamed chunk (see transcript-render-identity),
  // so the streamed text arrives here through a subscription rather than through `message.content`.
  // Absent on isolated/immutable surfaces (e.g. Provenance), which fall back to the props' content.
  sessionId?: string
  onPreviewArtifact: (artifact: MessageArtifact) => void
  onPreviewUploadAttachment: (attachment: MessageUploadAttachment) => void
  onOpenSkillMention: (skillId: string, name: string) => void
  onPreviewMentionArtifact: (part: ArtifactMentionPart) => void
  onOpenSessionMention: (sessionId: string) => void
  onAnnotateImage?: (image: AnnotationImageRef, region: AnnotationRegion) => void
  artifacts?: MessageArtifact[]
  // Inline editing is only enabled once the session's run settles; confirming forks the
  // conversation at this message and resends the adjusted doc as a fresh turn.
  // Immutable transcript surfaces can reuse the normal message renderer without live actions.
  showUserActions?: boolean
  // Embedded transcript surfaces can supply their own horizontal gutter without changing live chat.
  contentPaddingClassName?: string
  onSendEditedMessage?: (messageId: string, doc: ComposerDoc) => void
  onBranchInNewSession?: (messageId: string) => void
  // Prompt send time for an Agent response; paired with its completion time for elapsed duration.
  turnStartedAt?: number
  // Per-turn runtime codes come from the Conversation Graph; names and icons resolve from Settings.
  runtimeIdentity?: MessageRuntimeIdentity
  // A tool-calling turn can contain several assistant fragments; only its final fragment owns the
  // whole-turn completion/elapsed/usage footer. Other transcript surfaces default to showing it.
  showAssistantFooter?: boolean
  // Number of user turns after this message; drives the destructive-resend warning threshold.
  revisionNavigation?: {
    index: number
    total: number
    onPrevious?: () => void
    onNext?: () => void
  }
  // Immutable Provenance uses the normal message surface but keeps mention pills non-interactive.
  // These path-free parts override message.parts only for display; editing still uses live parts.
  staticParts?: ProvenanceMessagePart[]
}

const ARTIFACT_GALLERY_VISIBLE_COUNT = 5
const tokenCountFormatter = new Intl.NumberFormat('en-US')
// Constructing an Intl.DateTimeFormat is expensive (it compiles locale data), and these two run for every
// message on every streaming chunk. A CPU profile of a 45-turn streaming transcript attributed 16% of all
// sampled time to the component that calls them, essentially all of it inside these constructors. One
// formatter per locale is reused instead; the locale is the cache key because the UI language can change
// while the app runs.
const formatterByLocale = (options: Intl.DateTimeFormatOptions): (() => Intl.DateTimeFormat) => {
  const cache = new Map<string, Intl.DateTimeFormat>()
  return () => {
    const locale = getUiLocale()
    const cached = cache.get(locale)
    if (cached) return cached
    const formatter = new Intl.DateTimeFormat(locale, options)
    cache.set(locale, formatter)
    return formatter
  }
}

const messageTimestampFormatter = formatterByLocale({
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
})
const messageTimestampTitleFormatter = formatterByLocale({ dateStyle: 'full', timeStyle: 'long' })

const formatMessageTimestamp = (date: Date): string => messageTimestampFormatter().format(date)
const formatMessageTimestampTitle = (date: Date): string =>
  messageTimestampTitleFormatter().format(date)

const toMessageDate = (timestamp: number | undefined): Date | undefined => {
  if (timestamp === undefined) return undefined
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const MessageTimestamp = ({ label, date }: { label: string; date: Date }): React.JSX.Element => {
  return (
    <time dateTime={date.toISOString()} title={formatMessageTimestampTitle(date)}>
      {label} {formatMessageTimestamp(date)}
    </time>
  )
}

const formatElapsedDuration = (durationMs: number): string => {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

type TurnTokenUsageEntry = readonly [
  label: string,
  value: number | undefined,
  markerClassName: string
]

const TurnTokenUsage = ({
  usage,
  runtimeIdentity
}: {
  usage?: AcpTurnTokenUsage
  runtimeIdentity?: MessageRuntimeIdentity
}): React.JSX.Element => {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const frameworks = useSettingsStore((state) =>
    open && runtimeIdentity ? state.agentFrameworks : undefined
  )
  const providers = useSettingsStore((state) =>
    open && runtimeIdentity ? state.providers : undefined
  )
  // `builtin` is a runtime, not an ACP framework, so it is not in the settings list — name it from the
  // catalog entry the runtime picker uses. Frameworks the list knows still render their own display name.
  const frameworkName =
    runtimeIdentity?.frameworkId === BUILTIN_AGENT_RUNTIME_ID
      ? t('settings.agentBuiltinRuntimeName')
      : frameworks?.find((framework) => framework.id === runtimeIdentity?.frameworkId)?.displayName
  const providerId = resolveSessionProviderId(runtimeIdentity?.backendId)
  const provider = providers?.find((candidate) => candidate.id === providerId)
  const kindKey = provider ? providerKindKey(provider.type, provider.vendorId) : undefined
  const model = runtimeIdentity?.model?.trim()
  const contentId = useId()
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const openedFromPointerRef = useRef(false)
  const USAGE_LABEL_KEYS: Record<string, string> = {
    Input: 'ws.usageInput',
    'Cache read': 'ws.usageCacheRead',
    'Cache write': 'ws.usageCacheWrite',
    Cache: 'ws.usageCache',
    Output: 'ws.usageOutput'
  }
  const usageLabel = (label: string): string =>
    (t as (key: string) => string)(USAGE_LABEL_KEYS[label] ?? label)
  const accessibleLabel = usage ? t('ws.usageAriaAvailable') : t('ws.usageAriaUnavailable')
  const hasCacheBreakdown =
    usage?.cachedReadTokens !== undefined && usage.cachedWriteTokens !== undefined
  const entries: readonly TurnTokenUsageEntry[] = hasCacheBreakdown
    ? [
        ['Input', usage.inputTokens, 'bg-chart-2'],
        ['Cache read', usage.cachedReadTokens, 'bg-chart-4'],
        ['Cache write', usage.cachedWriteTokens, 'bg-chart-3'],
        ['Output', usage.outputTokens, 'bg-chart-1']
      ]
    : [
        ['Input', usage?.inputTokens, 'bg-chart-2'],
        ['Cache', usage?.cacheTokens, 'bg-chart-4'],
        ['Output', usage?.outputTokens, 'bg-chart-1']
      ]
  const totalTokens = usage ? usage.inputTokens + usage.cacheTokens + usage.outputTokens : undefined
  const safeTotalTokens = Number.isSafeInteger(totalTokens) ? totalTokens : undefined
  const breakdownLabel =
    usage && safeTotalTokens !== undefined
      ? `${entries
          .map(([label, value]) => `${usageLabel(label)} ${tokenCountFormatter.format(value ?? 0)}`)
          .join(
            ', '
          )}; ${t('ws.usageAriaTotal').replace('{total}', tokenCountFormatter.format(safeTotalTokens))}`
      : t('ws.usageAriaBreakdownUnavailable')

  const keepOpen = (): void => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = undefined
  }

  const scheduleClose = (): void => {
    keepOpen()
    closeTimerRef.current = setTimeout(() => {
      const focused = document.activeElement
      if (triggerRef.current?.contains(focused) || contentRef.current?.contains(focused)) return
      setOpen(false)
    }, 100)
  }

  const handleBlur = (event: FocusEvent<HTMLElement>): void => {
    const next = event.relatedTarget
    if (triggerRef.current?.contains(next) || contentRef.current?.contains(next)) return
    scheduleClose()
  }

  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    },
    []
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <span data-slot="turn-token-usage" className="inline-flex whitespace-nowrap">
          <button
            ref={triggerRef}
            type="button"
            aria-label={accessibleLabel}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? contentId : undefined}
            className="inline-flex touch-manipulation items-center gap-1 border-b border-dashed border-current pb-px leading-none transition-colors duration-150 motion-reduce:transition-none hover:text-text-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onPointerEnter={() => {
              openedFromPointerRef.current = true
              keepOpen()
              setOpen(true)
            }}
            onPointerLeave={scheduleClose}
            onFocus={() => {
              openedFromPointerRef.current = false
              keepOpen()
              setOpen(true)
            }}
            onBlur={handleBlur}
            onClick={() => {
              openedFromPointerRef.current = false
              keepOpen()
              setOpen(true)
            }}
          >
            <CircleGauge
              data-slot="turn-token-usage-icon"
              className="size-3 shrink-0"
              strokeWidth={2}
              aria-hidden="true"
            />
            {t('ws.usageLabel')}
          </button>
        </span>
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        id={contentId}
        data-slot="turn-token-usage-popover"
        aria-label={accessibleLabel}
        side="top"
        align="center"
        sideOffset={8}
        className="w-48 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-2.5 text-[12px] text-popover-foreground shadow-menu"
        onPointerEnter={keepOpen}
        onPointerLeave={scheduleClose}
        onFocusCapture={keepOpen}
        onBlurCapture={handleBlur}
        onOpenAutoFocus={(event) => {
          if (openedFromPointerRef.current) event.preventDefault()
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <div className="text-[13px] font-medium">Usage</div>
            {frameworkName || provider ? (
              <div data-slot="turn-runtime-icons" className="flex items-center gap-1">
                {frameworkName ? (
                  <span
                    data-slot="turn-runtime-framework"
                    role="img"
                    aria-label={t('aria.agentFramework').replace('{name}', frameworkName)}
                    title={t('aria.agentFramework').replace('{name}', frameworkName)}
                    className="inline-flex size-5 items-center justify-center rounded-full border border-border bg-background"
                  >
                    {runtimeIdentity?.frameworkId && isAgentFrameworkId(runtimeIdentity.frameworkId) ? (
                      <AgentFrameworkIcon frameworkId={runtimeIdentity.frameworkId} size={12} />
                    ) : null}
                  </span>
                ) : null}
                {provider && kindKey ? (
                  <span
                    data-slot="turn-runtime-model"
                    role="img"
                    aria-label={
                      model
                        ? t('a11y.modelProviderWithModel', { name: provider.name, model })
                        : t('a11y.modelProvider', { name: provider.name })
                    }
                    title={
                      model
                        ? t('a11y.modelProviderWithModel', { name: provider.name, model })
                        : t('a11y.modelProvider', { name: provider.name })
                    }
                    className="inline-flex size-5 items-center justify-center rounded-full border border-border bg-background"
                  >
                    <ProviderKindIcon kindKey={kindKey} className="size-3" />
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          {usage?.turnCount ? (
            <div
              data-slot="turn-token-usage-turn-count"
              className="text-[10px] font-normal text-muted-foreground tabular-nums"
            >
              {usage.turnCount}{' '}
              {usage.turnCount === 1 ? t('ws.usageTurnOne') : t('ws.usageTurnMany')}
            </div>
          ) : null}
        </div>
        <div
          data-slot="turn-token-usage-breakdown"
          role="img"
          aria-label={breakdownLabel}
          className="mt-2 flex h-2 overflow-hidden rounded-full bg-muted"
        >
          {safeTotalTokens && safeTotalTokens > 0
            ? entries.map(([label, value, markerClassName]) =>
                typeof value === 'number' && value > 0 ? (
                  <span
                    key={label}
                    data-slot="turn-token-usage-segment"
                    className={`${markerClassName} h-full min-w-0`}
                    style={{ flexBasis: 0, flexGrow: value }}
                    aria-hidden="true"
                  />
                ) : null
              )
            : null}
        </div>
        <dl className="mt-2 space-y-1.5">
          {entries.map(([label, value, markerClassName]) => (
            <div key={label} className="flex items-center justify-between gap-4 whitespace-nowrap">
              <dt className="flex items-center gap-2">
                <span
                  data-slot="turn-token-usage-marker"
                  className={`${markerClassName} size-2 shrink-0 rounded-full`}
                  aria-hidden="true"
                />
                {usageLabel(label)}
              </dt>
              <dd className="tabular-nums text-muted-foreground">
                {typeof value === 'number' ? tokenCountFormatter.format(value) : '—'}
              </dd>
            </div>
          ))}
        </dl>
        <div
          data-slot="turn-token-usage-total"
          className="mt-2 flex items-center justify-between gap-4 border-t border-border pt-2 font-medium whitespace-nowrap"
        >
          <span>{t('common.total')}</span>
          <span className="tabular-nums">
            {safeTotalTokens !== undefined ? tokenCountFormatter.format(safeTotalTokens) : '—'}
          </span>
        </div>
        {frameworkName || model ? (
          <div
            data-slot="turn-runtime-details"
            className="mt-2 space-y-0.5 border-t border-border pt-2 text-[11px] leading-4 text-muted-foreground"
          >
            {frameworkName ? (
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  data-slot="turn-runtime-agent-detail-icon"
                  aria-hidden="true"
                  className="flex size-3 shrink-0 items-center justify-center"
                >
                  <Bot className="size-2.5" strokeWidth={2} />
                </span>
                <span className="truncate">
                  {t('ws.usageAgentPrefix')}
                  {frameworkName}
                </span>
              </div>
            ) : null}
            {model ? (
              <div className="flex min-w-0 items-center gap-1.5" title={model}>
                <span
                  data-slot="turn-runtime-model-detail-icon"
                  aria-hidden="true"
                  className="flex size-3 shrink-0 items-center justify-center"
                >
                  <Brain className="size-2.5" strokeWidth={2} />
                </span>
                <span className="truncate">
                  {t('ws.usageModelPrefix')}
                  {model}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

const artifactCardClassName =
  'h-[82px] w-[128px] shrink-0 overflow-hidden rounded-lg border border-border-200 bg-bg-000 text-left text-text-000 shadow-none transition-colors hover:bg-bg-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-200/60'
const artifactPreviewClassName = 'h-[56px] w-full overflow-hidden bg-bg-200'
const artifactGalleryClassName = 'grid max-w-full grid-cols-[repeat(auto-fill,128px)] gap-2 pb-1'

const userMessageBubbleClassName =
  'max-w-[90%] break-words rounded-2xl bg-bg-300 px-3.5 py-2 text-sm text-message-user-text md:max-w-[min(85%,56rem)] md:px-4 md:py-2.5 md:text-[15px]'
// Hover actions sit left of the user bubble, revealed on row hover or keyboard focus.
const userMessageActionsClassName =
  'flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100'
const userMessageActionButtonClassName =
  'flex size-6 touch-manipulation items-center justify-center rounded-md text-text-300 transition-colors duration-200 ease-out hover:bg-bg-200 hover:text-text-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50'

const UserMessageActionTooltip = ({
  children,
  label
}: {
  children: React.ReactElement
  label: string
}): React.JSX.Element => (
  <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
)
// Inline editing replaces the bubble with a bordered multi-line editor card aligned to the right.
const editCardClassName =
  'flex w-[85%] max-w-[56rem] flex-col gap-2 rounded-2xl border border-border-200 bg-bg-000 px-3 py-2 shadow-card'
const editCancelButtonClassName =
  'flex h-7 items-center rounded-md px-2.5 text-[12px] font-medium text-text-300 transition-colors duration-200 ease-out hover:bg-bg-200 hover:text-text-100'
const editSendButtonClassName =
  'flex h-7 items-center rounded-md bg-primary px-2.5 text-[12px] font-medium text-primary-foreground transition-colors duration-200 ease-out hover:bg-primary/80 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-primary'
// The inline editor ignores pasted files; plain-text paste is handled by the editor itself.
const ignoreEditPaste = (): void => {}
// A branch-changing resend with several downstream turns asks for confirmation first.
const EDIT_TRUNCATION_WARNING_TURNS = 2
// Staged uploads render as gray file pills inside the sent bubble.
const uploadedAttachmentButtonClassName =
  'inline-flex max-w-full items-center gap-1.5 rounded-md border border-border-200 bg-bg-200 px-2 py-0.5 text-left text-[13px] leading-5 text-text-000 transition-colors hover:bg-bg-000 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-200/60'
// Shared pill shape for inline skill/artifact mentions in the sent bubble. Capped width + truncation
// keeps a long file/skill name from overflowing the bubble.
const mentionPillClassName =
  'inline-block max-w-[220px] truncate align-middle rounded px-1.5 py-0.5 mx-0.5 text-sm font-medium'
const artifactMentionPillClassName =
  'inline-flex max-w-[220px] align-middle rounded px-1.5 py-0.5 mx-0.5 text-sm font-medium'
// Interactive additions layered onto the pill shape when a mention resolves to a clickable target.
const mentionButtonClassName =
  'cursor-pointer hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-200/60'

const assistantMessageSurfaceClassName =
  'relative w-full max-w-[56rem] text-sm leading-relaxed text-text-000 md:text-[15px]'

// ACP message images are already MIME- and size-checked at runtime and persistence boundaries.
// memoized: stable message objects (the common re-render case in long transcripts) skip the
// base64 data-URL rebuild entirely, and lazy/async decoding keeps off-screen images cheap.
// Only the edit-affecting controls subscribe to edit availability. Wrapping them here keeps the broadcast
// out of the whole row: without this boundary every user row re-renders whenever availability moves.
const EditAvailability = ({
  children
}: {
  children: (canEdit: boolean) => React.ReactNode
}): React.ReactNode => children(useWorkspaceMessageEditState())

const MessageImageList = memo(function MessageImageList({
  images,
  onAnnotateImage
}: {
  images: MessageImage[]
  onAnnotateImage?: (image: AnnotationImageRef, region: AnnotationRegion) => void
}): React.JSX.Element | null {
  const { t } = useLanguage()
  if (images.length === 0) return null

  return (
    <div className="mt-3 grid max-w-full grid-cols-1 gap-3 sm:grid-cols-2">
      {images.map((image, index) => {
        const element = (
          <img
            key={image.id}
            src={`data:${image.mimeType};base64,${image.data}`}
            alt={t('aria.agentGeneratedImage').replace('{name}', String(index + 1))}
            className="max-h-[40rem] w-auto max-w-full rounded-lg border border-border-200 bg-bg-000 object-contain"
            loading="lazy"
            decoding="async"
            draggable={false}
          />
        )
        if (!onAnnotateImage) return element
        return (
          <ImageRegionAnnotator
            key={image.id}
            image={{ mediaPath: image.id }}
            onAnnotate={onAnnotateImage}
          >
            {element}
          </ImageRegionAnnotator>
        )
      })}
    </div>
  )
})

// Owns the bounded text data for one message thumbnail only while its card is near the viewport.
const VisibleArtifactPreview = ({
  artifact,
  requestKey
}: {
  artifact: MessageArtifact
  requestKey: string
}): React.JSX.Element => {
  const [previewState, setPreviewState] = useState<{
    requestKey: string
    preview: ArtifactPreviewResult | undefined
  } | null>(null)

  useEffect(() => {
    if (!shouldReadArtifactPreview(artifact)) return

    let canceled = false
    void window.api.artifacts
      .readPreview({ path: artifact.path, maxBytes: ARTIFACT_PREVIEW_BYTES, encoding: 'utf8' })
      .then((preview) => {
        if (!canceled) setPreviewState({ requestKey, preview })
      })
      .catch((error: unknown) => {
        // Missing or cross-root files are represented by the card badge, not noisy console errors.
        if (!isUnavailableFileError(error)) console.error('Failed to read artifact preview', error)
        if (!canceled) setPreviewState({ requestKey, preview: undefined })
      })

    return () => {
      canceled = true
    }
  }, [artifact, requestKey])

  const preview = previewState?.requestKey === requestKey ? previewState.preview : undefined
  return <ArtifactPreview artifact={artifact} preview={preview} isVisible />
}

// Thumbnail button for one generated file; clicking it previews the file instead of opening it.
const ArtifactCard = ({
  artifact,
  onPreviewArtifact
}: {
  artifact: MessageArtifact
  onPreviewArtifact: (artifact: MessageArtifact) => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  const artifactName = getArtifactName(artifact)
  const sizeLabel = formatByteSize(artifact.size) ?? ''
  const [setElement, isNearViewport] = useNearViewport<HTMLButtonElement>()
  const requestKey = JSON.stringify([
    artifact.id,
    artifact.path,
    artifact.size ?? null,
    artifact.mtimeMs ?? null
  ])
  const missing = useUnavailablePreviewProbe({
    enabled: isNearViewport,
    path: artifact.path,
    source: 'artifact'
  })

  return (
    <button
      ref={setElement}
      type="button"
      className={cn('group flex min-w-0 flex-col', artifactCardClassName)}
      onClick={() => {
        onPreviewArtifact(artifact)
      }}
      aria-label={t('aria.previewGeneratedFile').replace('{name}', artifactName)}
      title={artifact.path}
    >
      <div className={cn('relative', artifactPreviewClassName)}>
        <span className={cn('block size-full', missing && 'opacity-40')}>
          {/* Unmount the reader outside the overscan window so message history stays lightweight. */}
          {isNearViewport ? (
            <VisibleArtifactPreview artifact={artifact} requestKey={requestKey} />
          ) : (
            <ArtifactPreview artifact={artifact} isVisible={false} />
          )}
        </span>
        {missing ? (
          <span className="absolute left-1 top-1 rounded bg-text-000/75 px-1 py-0.5 text-[8px] font-semibold uppercase tracking-wide text-bg-000 shadow-sm">
            {t(FILE_MISSING_TAG_KEY)}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 items-center px-1.5">
        <ExtensionPreservingFileName
          name={artifactName}
          className="flex-1 text-[12px] leading-5"
          compact
        />
        {sizeLabel ? (
          <span className="ml-1 shrink-0 text-[11px] text-text-300">{sizeLabel}</span>
        ) : null}
      </div>
    </button>
  )
}

// Renders the generated files attached to one assistant message.
const MessageArtifactList = ({
  onPreviewArtifact,
  artifacts
}: {
  onPreviewArtifact: (artifact: MessageArtifact) => void
  artifacts: MessageArtifact[]
}): React.JSX.Element | null => {
  const { t } = useLanguage()
  const [expanded, setExpanded] = useState(false)
  const visibleCount = expanded ? artifacts.length : ARTIFACT_GALLERY_VISIBLE_COUNT
  const visibleArtifacts = artifacts.slice(0, visibleCount)
  if (artifacts.length === 0) return null

  const remainingCount = artifacts.length - visibleArtifacts.length

  return (
    <div className="mt-3 border-t border-border-200 pt-3">
      <div className="mb-2 text-[11px] font-medium uppercase text-text-300">
        GENERATED · {artifacts.length}
      </div>
      <Collapsible.Root open={expanded} onOpenChange={setExpanded}>
        <div className={artifactGalleryClassName}>
          {visibleArtifacts.map((artifact) => (
            <ArtifactCard
              key={artifact.id}
              artifact={artifact}
              onPreviewArtifact={onPreviewArtifact}
            />
          ))}
          {remainingCount > 0 ? (
            <Collapsible.Trigger asChild>
              <button
                type="button"
                className={cn(
                  'flex items-center justify-center text-[13px] font-semibold',
                  artifactCardClassName
                )}
                aria-label={t('wsMessage.expandGeneratedFiles')}
              >
                +{remainingCount} more
              </button>
            </Collapsible.Trigger>
          ) : null}
          {expanded && artifacts.length > ARTIFACT_GALLERY_VISIBLE_COUNT ? (
            <Collapsible.Trigger asChild>
              <button
                type="button"
                className={cn(
                  'flex items-center justify-center text-[13px]',
                  artifactCardClassName
                )}
                aria-label={t('wsMessage.collapseGeneratedFiles')}
              >
                {t('wsMessage.showLess')}
              </button>
            </Collapsible.Trigger>
          ) : null}
        </div>
      </Collapsible.Root>
    </div>
  )
}

// Renders uploaded files inside the sent user bubble as gray file pills that open a preview.
const MessageUploadAttachmentList = ({
  attachments,
  onPreviewUploadAttachment
}: {
  attachments: MessageUploadAttachment[]
  onPreviewUploadAttachment: (attachment: MessageUploadAttachment) => void
}): React.JSX.Element | null => {
  const { t } = useLanguage()
  if (attachments.length === 0) return null

  return (
    <div className="mb-1.5 flex flex-wrap items-start gap-1.5">
      {attachments.map((attachment) => {
        // Use the original display name so pasted/renamed files match the composer chip.
        const attachmentName = getUploadedAttachmentName(attachment)
        const Icon = attachment.mimeType?.startsWith('image/') ? ImageIcon : FileText

        return (
          <button
            key={attachment.id}
            type="button"
            className={uploadedAttachmentButtonClassName}
            onClick={() => {
              onPreviewUploadAttachment(attachment)
            }}
            aria-label={t('aria.previewUploadedAttachment').replace('{name}', attachmentName)}
            title={attachment.path}
          >
            <Icon className="h-3.5 w-3.5 shrink-0 text-text-300" aria-hidden="true" />
            <ExtensionPreservingFileName name={attachmentName} compact />
          </button>
        )
      })}
    </div>
  )
}

// Renders a user message's structured mention segments as inline styled pills.
const MessagePartsContent = ({
  parts,
  isStatic = false,
  onOpenSkillMention,
  onPreviewMentionArtifact,
  onOpenSessionMention
}: {
  parts: Array<MessagePart | ProvenanceMessagePart>
  isStatic?: boolean
  onOpenSkillMention: (skillId: string, name: string) => void
  onPreviewMentionArtifact: (part: ArtifactMentionPart) => void
  onOpenSessionMention: (sessionId: string) => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
      {parts.map((part, index) => {
        if (part.type === 'skill') {
          if (isStatic || !('id' in part)) {
            return (
              <span
                key={index}
                className={cn(mentionPillClassName, 'bg-skill-chip text-skill-chip-foreground')}
              >
                /{part.name}
              </span>
            )
          }
          return (
            <button
              key={index}
              type="button"
              className={cn(
                mentionPillClassName,
                mentionButtonClassName,
                'bg-skill-chip text-skill-chip-foreground'
              )}
              onClick={() => onOpenSkillMention(part.id, part.name)}
              aria-label={t('aria.openSkill').replace('{name}', part.name)}
            >
              /{part.name}
            </button>
          )
        }
        if (part.type === 'session') {
          if (isStatic || !('id' in part)) {
            return (
              <span
                key={index}
                className={cn(mentionPillClassName, 'bg-session-chip text-session-chip-foreground')}
              >
                #{part.title}
              </span>
            )
          }
          return (
            <button
              key={index}
              type="button"
              className={cn(
                mentionPillClassName,
                mentionButtonClassName,
                'bg-session-chip text-session-chip-foreground'
              )}
              onClick={() => onOpenSessionMention(part.id)}
              aria-label={t('aria.openSession').replace('{name}', part.title)}
            >
              #{part.title}
            </button>
          )
        }
        if (part.type === 'artifact') {
          if (isStatic || !('source' in part)) {
            return (
              <span
                key={index}
                className={cn(mentionPillClassName, 'bg-mention-chip text-mention-chip-foreground')}
              >
                @{part.name}
              </span>
            )
          }
          return (
            <button
              key={index}
              type="button"
              className={cn(
                artifactMentionPillClassName,
                mentionButtonClassName,
                'bg-mention-chip text-mention-chip-foreground'
              )}
              onClick={() => onPreviewMentionArtifact(part)}
              aria-label={t('aria.previewItem').replace('{name}', part.name)}
            >
              @<ExtensionPreservingFileName name={part.name} />
            </button>
          )
        }

        return (
          <span key={index} className="whitespace-pre-wrap">
            {part.text}
          </span>
        )
      })}
    </p>
  )
}

// Renders one chat message with user bubbles and full-width assistant markdown surfaces.
// Reads its own capability from context so a turn-boundary flip of "can branch" re-renders this button
// instead of every row in the transcript (see transcript-capabilities.tsx).
const BranchInNewSessionButton = ({
  messageId,
  onBranchInNewSession
}: {
  messageId: string
  onBranchInNewSession?: (messageId: string) => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  const { canBranchInNewSession } = useTranscriptCapabilities()
  return (
    <UserMessageActionTooltip label={t('ws.branchInNewSession')}>
      <button
        type="button"
        data-slot="branch-in-new-session"
        className={userMessageActionButtonClassName}
        aria-label={t('ws.branchInNewSession')}
        disabled={!canBranchInNewSession}
        onClick={() => onBranchInNewSession?.(messageId)}
      >
        <GitBranch className="size-3.5" strokeWidth={2} aria-hidden="true" />
      </button>
    </UserMessageActionTooltip>
  )
}

const WorkspaceMessageItemImpl = ({
  message,
  sessionId,
  onPreviewArtifact,
  onPreviewUploadAttachment,
  onOpenSkillMention,
  onPreviewMentionArtifact,
  onOpenSessionMention,
  onAnnotateImage,
  showUserActions = true,
  contentPaddingClassName,
  onSendEditedMessage,
  onBranchInNewSession,
  turnStartedAt,
  runtimeIdentity,
  showAssistantFooter = true,
  revisionNavigation,
  artifacts = [],
  staticParts
}: WorkspaceMessageItemProps): React.JSX.Element => {
  // No-op unless a perf spec installed the bucket (see lib/perf/render-counter).
  countRender(message.id)
  // Runs once per mount only: a lazy state initialiser is the cheapest reliable mount probe.
  useState(() => {
    countRowMount()
    return null
  })
  const { t } = useLanguage()
  // The message's own text comes from the store rather than from props: the transcript's containers hold
  // their props across a streamed chunk on purpose (see transcript-render-identity), so the streamed text
  // has to arrive through a subscription. Every other message's value is identical across a chunk, so a
  // chunk re-renders the one message it is streaming into and nothing else.
  const liveContent = useSessionStore((state) => {
    // No-op unless a perf spec installed the bucket: separates "the store notified every row" from "this
    // row's subscribed value actually changed" — the second is what re-renders it, memo or not.
    const next = selectLiveMessageContent(state, sessionId, message.id)
    return countSelectorValue(message.id, next)
  })
  const content = resolveMessageContent(liveContent, message.content)
  // No-op unless a perf spec installed the buckets: says whether this render carried new text, a status
  // change, or neither.
  countRenderReason(recordRenderReason(message.id, content, message.status))
  // No-op unless a perf spec installed the bucket: names the input that actually moved on this render.
  recordRenderForRole(message.id, message.role, {
    contentLength: content.length,
    status: message.status,
    edit: readWorkspaceMessageCanEdit()
  })
  recordRenderCauses(message.id, {
    content,
    status: message.status,
    edit: readWorkspaceMessageCanEdit(),
    capsPresent: true,
    messageId: message.id
  })
  recordRenderAtCommit(message.id)
  const isUserMessage = message.role === 'user'
  const uploads = message.uploads ?? []
  const hasTurnUsage = Boolean(message.turnUsage || message.turnUsageUnavailable)
  const showTurnUsage = hasTurnUsage || (message.status === 'complete' && Boolean(runtimeIdentity))
  const terminalTimestamp =
    message.status === 'complete'
      ? message.completedAt
      : message.status === 'error'
        ? message.failedAt
        : undefined
  const sentDate = toMessageDate(message.createdAt)
  const terminalDate = toMessageDate(terminalTimestamp)
  const turnStartedDate = toMessageDate(turnStartedAt)
  const terminalLabel =
    message.status === 'error' ? t('ws.messageFailed') : t('ws.messageCompleted')
  const showRevisionNavigation =
    showUserActions && revisionNavigation && revisionNavigation.total > 1
  const [copied, setCopied] = useState(false)
  // Saving a bookmark is a local act: it writes to the private store and reports back, nothing
  // leaves this machine and nothing enters the conversation.
  const selectedSessionId = useSessionStore((state) => state.selectedSessionId)
  const [bookmarked, setBookmarked] = useState(false)
  const [bookmarkFailed, setBookmarkFailed] = useState(false)
  // Inline editing swaps the bubble for a multi-line editor; the doc starts from the message's
  // structured parts so mention chips survive the round-trip.
  const [isEditing, setIsEditing] = useState(false)
  const [editDoc, setEditDoc] = useState<ComposerDoc>(emptyDoc)
  // True while the destructive-resend confirmation dialog is open.
  const [isConfirmingEdit, setIsConfirmingEdit] = useState(false)
  // Captured when the confirmation opens, so the dialog quotes the count it was opened with.
  const [confirmTurns, setConfirmTurns] = useState(0)
  const copyResetTimeoutRef = useRef<number | null>(null)

  // Clear a pending copied-state reset so it never fires setState after unmount.
  useEffect(
    () => () => {
      if (copyResetTimeoutRef.current !== null) window.clearTimeout(copyResetTimeoutRef.current)
    },
    []
  )

  // Keeps a passage for the reader: message text plus the message it came from, so the bookmark can
  // jump back to this exact turn later.
  const handleBookmarkMessage = (): void => {
    if (!selectedSessionId) return
    void window.api.bookmark
      .set({
        sessionId: selectedSessionId,
        anchor: { kind: 'message-text', messageId: message.id, text: content }
      })
      .then(() => {
        setBookmarkFailed(false)
        setBookmarked(true)
      })
      .catch(() => setBookmarkFailed(true))
  }

  // Copies the prompt text and briefly swaps the icon to confirm the clipboard write succeeded.
  const handleCopyMessage = (): void => {
    void copyText(content).then(() => {
      setCopied(true)
      if (copyResetTimeoutRef.current !== null) window.clearTimeout(copyResetTimeoutRef.current)
      copyResetTimeoutRef.current = window.setTimeout(() => setCopied(false), 2000)
    })
  }

  // Opens the inline editor with the prompt rebuilt as a composer doc (mention chips restored when
  // the message carries structured parts, plain text otherwise).
  const handleStartEdit = (): void => {
    setEditDoc(
      message.parts && message.parts.length > 0
        ? docFromMessageParts(message.parts)
        : docFromText(content)
    )
    setIsEditing(true)
  }

  const handleCancelEdit = (): void => {
    setIsEditing(false)
  }

  // The destructive resend itself: the conversation is truncated at this message and the adjusted
  // prompt is resent as a fresh turn, then the editor closes.
  const confirmEditedResend = (): void => {
    onSendEditedMessage?.(message.id, editDoc)
    setIsConfirmingEdit(false)
    setIsEditing(false)
  }

  // Confirms the inline edit; with several later turns changing visibility, ask before branching. The
  // count is read from the store here rather than arriving as a prop, so an edit is judged against the
  // transcript as it stands at click time.
  const handleConfirmEdit = (): void => {
    if (!readWorkspaceMessageCanEdit() || docIsEmpty(editDoc)) return

    const laterTurns = countUserTurnsAfter(sessionId, message.id)
    if (laterTurns >= EDIT_TRUNCATION_WARNING_TURNS) {
      setConfirmTurns(laterTurns)
      setIsConfirmingEdit(true)
      return
    }

    confirmEditedResend()
  }

  return (
    <MessageScrollerItem
      key={message.id}
      messageId={message.id}
      data-row-id={message.id}
      disableContainment={message.status === 'streaming'}
      scrollAnchor={message.role === 'user'}
      className="min-w-0"
    >
      <div className={cn('px-4 pb-1 pt-5 md:px-6', contentPaddingClassName)}>
        {/* User prompts stay compact; assistant responses remain a readable transcript surface. */}
        {isUserMessage ? (
          isEditing ? (
            <div className="flex justify-end">
              {/* Inline editing swaps the bubble for a multi-line editor; confirm resends the prompt. */}
              <div className={editCardClassName}>
                <ComposerEditor
                  doc={editDoc}
                  onDocChange={setEditDoc}
                  onSubmit={handleConfirmEdit}
                  onPaste={ignoreEditPaste}
                  placeholder={t('wsMessage.editYourMessage')}
                  ariaLabel={t('wsMessage.editMessage')}
                  historyDescription={t('ws.composerHistoryDescription')}
                />
                <div className="flex items-center justify-end gap-1">
                  <button
                    type="button"
                    className={editCancelButtonClassName}
                    onClick={handleCancelEdit}
                  >
                    {t('common.cancel')}
                  </button>
                  <EditAvailability>
                    {(canEdit) => (
                      <button
                        type="button"
                        className={editSendButtonClassName}
                        disabled={!canEdit || docIsEmpty(editDoc)}
                        onClick={handleConfirmEdit}
                      >
                        {t('common.send')}
                      </button>
                    )}
                  </EditAvailability>
                </div>
              </div>
            </div>
          ) : (
            <div className="group flex flex-col items-end">
              <div
                data-slot="user-bubble-row"
                className="flex w-full max-w-full items-center justify-end gap-1"
              >
                {/* Copy/edit controls stay left of the bubble; Branch navigation lives below it. */}
                {showUserActions ? (
                  <TooltipProvider delayDuration={200}>
                    <div data-slot="user-message-actions" className={userMessageActionsClassName}>
                      <UserMessageActionTooltip
                        label={copied ? t('a11y.copied') : t('a11y.copyMessage')}
                      >
                        <button
                          type="button"
                          className={userMessageActionButtonClassName}
                          aria-label={copied ? t('a11y.copied') : t('a11y.copyMessage')}
                          onClick={handleCopyMessage}
                        >
                          {copied ? (
                            <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          ) : (
                            <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          )}
                        </button>
                      </UserMessageActionTooltip>
                      <UserMessageActionTooltip label={t('wsMessage.editMessage')}>
                        <EditAvailability>
                          {(canEdit) => (
                            <button
                              type="button"
                              className={userMessageActionButtonClassName}
                              aria-label={t('wsMessage.editMessage')}
                              disabled={!canEdit}
                              onClick={handleStartEdit}
                            >
                              <Pencil className="size-3.5" strokeWidth={2} aria-hidden="true" />
                            </button>
                          )}
                        </EditAvailability>
                      </UserMessageActionTooltip>
                    </div>
                  </TooltipProvider>
                ) : null}
                <div data-slot="user-message-bubble" className={userMessageBubbleClassName}>
                  <MessageUploadAttachmentList
                    attachments={uploads}
                    onPreviewUploadAttachment={onPreviewUploadAttachment}
                  />
                  {/* Annotation cards attached to this message render as small cited context chips. */}
                  {message.annotations && message.annotations.length > 0 ? (
                    <div className="mb-1.5 flex flex-col gap-1">
                      {message.annotations.map((annotation) => (
                        <span
                          key={annotation.id}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-bg-200 px-2 py-1 text-[11px] text-text-100"
                          title={
                            annotation.kind === 'text'
                              ? annotation.text
                              : t('ws.annotationImageRegionLabel')
                          }
                        >
                          <span className="shrink-0 rounded bg-bg-300 px-1 py-0.5 text-[10px] text-text-100">
                            {annotation.source}
                          </span>
                          <span className="line-clamp-1">
                            {annotation.kind === 'text'
                              ? annotation.text
                              : t('ws.annotationImageRegionLabel')}
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {/* Structured parts drive styled pills; plain content is the backward-compatible fallback. */}
                  {staticParts && staticParts.length > 0 ? (
                    <MessagePartsContent
                      parts={staticParts}
                      isStatic
                      onOpenSkillMention={onOpenSkillMention}
                      onPreviewMentionArtifact={onPreviewMentionArtifact}
                      onOpenSessionMention={onOpenSessionMention}
                    />
                  ) : message.parts && message.parts.length > 0 ? (
                    <MessagePartsContent
                      parts={message.parts}
                      onOpenSkillMention={onOpenSkillMention}
                      onPreviewMentionArtifact={onPreviewMentionArtifact}
                      onOpenSessionMention={onOpenSessionMention}
                    />
                  ) : content ? (
                    <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                      {content}
                    </p>
                  ) : null}
                </div>
              </div>
              {sentDate || showRevisionNavigation ? (
                <div
                  data-slot="user-message-footer"
                  className="mt-1 flex min-h-6 w-full flex-wrap items-center justify-end gap-x-2 text-[11px] leading-4 text-text-000/70 tabular-nums"
                >
                  {sentDate ? (
                    <MessageTimestamp label={t('ws.messageSent')} date={sentDate} />
                  ) : null}
                  {showRevisionNavigation ? (
                    <TooltipProvider delayDuration={200}>
                      <div
                        data-slot="user-message-revision-navigation"
                        className="flex items-center gap-0.5 text-[13px] text-text-100"
                      >
                        <UserMessageActionTooltip label={t('wsMessage.previousRevision')}>
                          <EditAvailability>
                            {(canEdit) => (
                              <button
                                type="button"
                                className={userMessageActionButtonClassName}
                                aria-label={t('wsMessage.previousRevision')}
                                disabled={!revisionNavigation.onPrevious || !canEdit}
                                onClick={revisionNavigation.onPrevious}
                              >
                                <ChevronLeft className="size-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </EditAvailability>
                        </UserMessageActionTooltip>
                        <GitBranch
                          data-slot="user-message-revision-icon"
                          className="size-3.5 text-text-300"
                          aria-hidden="true"
                        />
                        <span
                          aria-label={t('wsMessage.messageRevision')}
                          className="min-w-7 text-center"
                        >
                          {revisionNavigation.index + 1}/{revisionNavigation.total}
                        </span>
                        <UserMessageActionTooltip label={t('wsMessage.nextRevision')}>
                          <EditAvailability>
                            {(canEdit) => (
                              <button
                                type="button"
                                className={userMessageActionButtonClassName}
                                aria-label={t('wsMessage.nextRevision')}
                                disabled={!revisionNavigation.onNext || !canEdit}
                                onClick={revisionNavigation.onNext}
                              >
                                <ChevronRight className="size-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </EditAvailability>
                        </UserMessageActionTooltip>
                      </div>
                    </TooltipProvider>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        ) : (
          <div className={cn(assistantMessageSurfaceClassName, 'select-text overflow-visible')}>
            {content ? (
              // Prose is capped at a reading measure (~68 characters); data blocks inside it keep the full
              // column. 896px at 15px is ~95 characters per line, which is a wall of text in a long
              // session — the tables and code are the part that actually needs the width.
              <div
                data-slot="assistant-message-body"
                className="max-w-[68ch] [&_img]:max-w-none [&_pre]:max-w-[56rem] [&_table]:max-w-[56rem]"
              >
                <AgentMarkdown
                  content={content}
                  isAnimating={message.status === 'streaming'}
                  sessionLinks
                />
              </div>
            ) : null}
            <MessageImageList images={message.images ?? []} onAnnotateImage={onAnnotateImage} />
            <MessageArtifactList onPreviewArtifact={onPreviewArtifact} artifacts={artifacts} />
            {showAssistantFooter &&
            (terminalDate ||
              (terminalTimestamp !== undefined && showTurnUsage) ||
              (message.status === 'complete' && onBranchInNewSession)) ? (
              <div
                data-slot="assistant-message-footer"
                className="mt-3 flex items-center gap-x-3 whitespace-nowrap text-[11px] leading-4 text-text-000/70 tabular-nums"
              >
                {message.status === 'complete' && onBranchInNewSession ? (
                  <TooltipProvider delayDuration={200}>
                    <div
                      data-slot="assistant-message-actions"
                      className="flex items-center gap-0.5"
                    >
                      <UserMessageActionTooltip
                        label={copied ? t('ws.copied') : t('ws.copyMessage')}
                      >
                        <button
                          type="button"
                          className={userMessageActionButtonClassName}
                          aria-label={copied ? t('ws.copied') : t('ws.copyMessage')}
                          onClick={handleCopyMessage}
                        >
                          {copied ? (
                            <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          ) : (
                            <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          )}
                        </button>
                      </UserMessageActionTooltip>
                      <UserMessageActionTooltip
                        label={
                          bookmarkFailed
                            ? t('bookmarks.saveFailed')
                            : bookmarked
                              ? t('bookmarks.saved')
                              : t('bookmarks.save')
                        }
                      >
                        <button
                          type="button"
                          className={userMessageActionButtonClassName}
                          aria-label={t('bookmarks.save')}
                          data-slot="assistant-message-bookmark"
                          onClick={handleBookmarkMessage}
                        >
                          <Bookmark
                            className="size-3.5"
                            strokeWidth={2}
                            fill={bookmarked ? 'currentColor' : 'none'}
                            aria-hidden="true"
                          />
                        </button>
                      </UserMessageActionTooltip>
                      <BranchInNewSessionButton
                        messageId={message.id}
                        onBranchInNewSession={onBranchInNewSession}
                      />
                    </div>
                  </TooltipProvider>
                ) : null}
                {terminalDate ? (
                  <MessageTimestamp label={terminalLabel} date={terminalDate} />
                ) : null}
                {terminalDate && turnStartedDate ? (
                  <span data-slot="assistant-message-elapsed-segment" className="whitespace-nowrap">
                    <span aria-label={t('wsMessage.elapsedRunTime')}>
                      {t('ws.elapsed')}{' '}
                      {formatElapsedDuration(terminalDate.getTime() - turnStartedDate.getTime())}
                    </span>
                  </span>
                ) : null}
                {showTurnUsage ? (
                  <TurnTokenUsage usage={message.turnUsage} runtimeIdentity={runtimeIdentity} />
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>
      <EditMessageConfirmDialog
        open={isConfirmingEdit}
        subsequentTurns={confirmTurns}
        onCancel={() => setIsConfirmingEdit(false)}
        onConfirm={confirmEditedResend}
      />
    </MessageScrollerItem>
  )
}

// Memoised: a streaming turn re-renders the scroller on every chunk, so without this every message inside
// the render window re-rendered with it. The effect depends entirely on the parent passing stable props.
const WorkspaceMessageItem = memo(WorkspaceMessageItemImpl)

export { WorkspaceMessageItem }
export type { ArtifactMentionPart }
