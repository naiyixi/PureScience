import { useLanguage } from '@/i18n'
import {
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  GitCompare,
  History,
  Maximize2,
  MoreHorizontal,
  Pencil,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type { PreviewFileFormat, PreviewFileItem } from '@/stores/preview-workbench-store'
import { usePreviewWorkbenchStore } from '@/stores/preview-workbench-store'
import { useSessionStore } from '@/stores/session-store'
import type { ArtifactFile } from '../../../../shared/artifacts'
import type {
  ArtifactLineageProvenance,
  ArtifactVersionDescriptor,
  ArtifactVersionFile
} from '../../../../shared/artifact-provenance'
import { createArtifactVersionLocator } from '../../../../shared/artifact-provenance'
import { resolveBookmarkVersionIdentity } from './bookmark-version-identity'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

import { ArtifactCompareDialog } from './ArtifactCompareDialog'
import { ArtifactEditDialog } from './ArtifactEditDialog'
import { ExtensionPreservingFileName } from './ExtensionPreservingFileName'
import { LocalFileHeaderActions } from './LocalFileHeaderActions'
import { ManagedFileDownloadButton } from './ManagedFileDownloadButton'
import { ArtifactFileOpenActions } from './ArtifactFileOpenActions'
import {
  createPreviewFileItemForArtifactVersion,
  resolveArtifactVersionDescriptor
} from './preview-file-item'
import { formatVersionTimestamp } from './artifact-version-content'
import { PreviewFileContent } from './previews/PreviewFileContent'
import type { PreviewContentAction } from './previews/preview-content-actions'
import { ArtifactProvenancePanel } from './ArtifactProvenancePanel'

// User-editable preview formats: plain-text renderers whose content round-trips through the edit
// dialog. Binary/structured formats (images, PDFs, notebooks) never offer an Edit action.
const EDITABLE_PREVIEW_FORMATS = new Set<PreviewFileFormat>(['markdown', 'text', 'code', 'json'])

// Formats whose Versions a reader can hold side by side. Images belong here — the compare dialog
// already shows same-or-not bytes plus the two pictures — but TIFF does not: Chromium cannot decode
// it, so a "compare" would put two broken panes behind a button that claimed it could compare.
const IMAGE_COMPARE_FORMATS = new Set<PreviewFileFormat>(['image'])

type PreviewFileSurfaceProps = {
  item: PreviewFileItem
  contentKey?: string
  renderContent?: boolean
  tooltipClassName?: string
  onClose: () => void
  onOpenFullScreen?: () => void
  onOpenProvenance?: () => void
  onReload?: () => void
  provenanceEntry?: 'menu' | 'leading' | 'trailing'
  /** What this file can DO, as first-class buttons in the header — the same list the right-click menu
   *  renders, so an action is never reachable from only one of the two. */
  contentActions?: PreviewContentAction[]
}

const PreviewProvenanceButton = ({
  item,
  onOpenProvenance,
  tooltipClassName
}: {
  item: PreviewFileItem
  onOpenProvenance: () => void
  tooltipClassName?: string
}): React.JSX.Element => {
  const { t } = useLanguage()

  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="text-text-100 hover:text-text-000"
            aria-label={t('preview.openProvenanceFor').replace('{name}', item.title)}
            onClick={onOpenProvenance}
          >
            <GitBranch aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent className={tooltipClassName}>{t('preview.provenance')}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

// Puts the reader's own passage into the session's bookmarks. The anchor carries the exact Artifact
// Version on screen, so jumping back opens the version the passage was read from rather than whatever
// currently has that file name; a record without one is still a valid anchor, which is why the id is
// optional rather than invented.
const PreviewBookmarkAction = ({
  item,
  tooltipClassName
}: {
  item: PreviewFileItem
  tooltipClassName?: string
}): React.JSX.Element => {
  const { t } = useLanguage()
  const [notice, setNotice] = useState<string | undefined>(undefined)

  const handleSave = (): void => {
    // Read the selection at the moment of the press: a passage the reader highlighted in the preview.
    const text = (window.getSelection()?.toString() ?? '').trim()
    if (text === '') {
      setNotice(t('previewSurface.bookmarkNeedsSelection'))
      return
    }
    const projectId = item.projectId
    void (async () => {
      // A passage from a managed file is anchored to its version, and that version is confirmed against
      // the artifact store first; a file with no resolvable version is still worth keeping, it just
      // carries no pointer — and when the preview offers one that does not resolve, nothing is written
      // from it.
      const identity =
        item.source === 'artifact' && projectId
          ? await resolveBookmarkVersionIdentity({
              projectId,
              sessionId: item.sessionId,
              artifactId: item.artifactId,
              versionId: item.selectedVersionId,
              name: item.name
            })
          : undefined
      if (item.source === 'artifact' && projectId && item.artifactId && !identity) {
        setNotice(t('bookmark.versionUnresolved'))
        return
      }
      await window.api.bookmark.set({
        sessionId: item.sessionId,
        anchor: {
          kind: 'preview-text',
          text,
          ...(identity ? { artifactVersionId: identity.versionId, locator: identity.locator } : {})
        }
      })
      setNotice(t('previewSurface.bookmarkSaved'))
    })().catch((cause: unknown) =>
      setNotice(cause instanceof Error ? cause.message : String(cause))
    )
  }

  return (
    <>
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-text-100 hover:text-text-000"
              data-slot="preview-bookmark-action"
              aria-label={t('previewSurface.bookmarkSelection')}
              onClick={handleSave}
            >
              <Bookmark aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent className={tooltipClassName}>
            {t('previewSurface.bookmarkSelection')}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {notice ? (
        <span role="status" className="shrink-0 text-[10px] text-text-100">
          {notice}
        </span>
      ) : null}
    </>
  )
}

// The optional callback makes the maximize action available only in the compact workbench panel;
// the dialog reuses this header without exposing a nested full-screen action.
const PreviewFileHeader = ({
  item,
  onClose,
  onOpenFullScreen,
  onOpenProvenance,
  onReload,
  contentActions,
  provenanceEntry = 'menu',
  tooltipClassName
}: Pick<
  PreviewFileSurfaceProps,
  | 'item'
  | 'onClose'
  | 'onOpenFullScreen'
  | 'onOpenProvenance'
  | 'onReload'
  | 'contentActions'
  | 'provenanceEntry'
  | 'tooltipClassName'
>): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <header
      data-testid="preview-card-header"
      className={`flex shrink-0 items-center gap-1 border-b border-border-300/50 px-2 ${
        // The local header carries the file path on a second line, so it grows past one row.
        item.source === 'local' ? 'min-h-8 py-0.5' : 'h-8'
      }`}
    >
      {onOpenProvenance && provenanceEntry === 'leading' ? (
        <PreviewProvenanceButton
          item={item}
          onOpenProvenance={onOpenProvenance}
          tooltipClassName={tooltipClassName}
        />
      ) : null}
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="min-w-0 flex-1 text-[12px] font-medium text-text-000">
              <ExtensionPreservingFileName name={item.name} className="flex-1" />
              {item.source === 'local' ? (
                <span
                  data-testid="local-file-path"
                  className="flex min-w-0 items-center gap-1 text-[10px] font-normal leading-tight text-text-100"
                >
                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-px">
                    {t('previewSurface.thisComputer')}
                  </span>
                  <span className="truncate">{item.path}</span>
                </span>
              ) : null}
            </span>
          </TooltipTrigger>
          <TooltipContent className={tooltipClassName}>
            {item.source === 'local' ? item.path : item.title}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {contentActions && contentActions.length > 0 ? (
        <div
          data-testid="preview-toolbar"
          role="toolbar"
          aria-label={t('previewSurface.toolbar')}
          className="flex shrink-0 items-center gap-0.5"
        >
          {contentActions.map((action) => {
            const Icon = action.Icon
            const label = t(action.labelKey)
            return (
              <TooltipProvider key={action.id} delayDuration={300}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      data-testid={`preview-toolbar-${action.id}`}
                      aria-label={label}
                      title={label}
                      className="text-text-300 hover:text-text-000"
                      onClick={action.run}
                    >
                      <Icon className="size-3.5" aria-hidden="true" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent className={tooltipClassName}>{label}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )
          })}
        </div>
      ) : null}
      {/* A local file has no managed provenance or origin Session, so it takes the reload/copy/open
        actions in place of the whole managed action row. */}
      {item.source === 'local' ? (
        <LocalFileHeaderActions
          path={item.path}
          name={item.name}
          onReload={onReload}
          tooltipClassName={tooltipClassName}
        />
      ) : (
        <>
          {onOpenProvenance && provenanceEntry === 'trailing' ? (
            <PreviewProvenanceButton
              item={item}
              onOpenProvenance={onOpenProvenance}
              tooltipClassName={tooltipClassName}
            />
          ) : null}
          <PreviewBookmarkAction item={item} tooltipClassName={tooltipClassName} />
          <ManagedFileDownloadButton
            source={item.source ?? 'artifact'}
            path={item.path}
            suggestedName={item.name}
            className="bg-transparent shadow-none"
          />
          <ArtifactFileOpenActions path={item.path} tooltipClassName={tooltipClassName} />
          {item.originSession?.state === 'deleted' ? (
            <span
              data-testid="deleted-origin-session"
              className="shrink-0 rounded bg-warning-100 px-1.5 py-0.5 text-[10px] text-warning-900"
            >
              {t('previewSurface.sourceDeleted')}
            </span>
          ) : null}
          {onOpenProvenance && provenanceEntry === 'menu' ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="text-text-100 hover:text-text-000"
                  aria-label={t('aria.fileActionsFor').replace('{name}', item.title)}
                >
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="z-[70] min-w-36">
                <DropdownMenuItem onSelect={onOpenProvenance}>
                  <GitBranch className="mr-2 size-4" aria-hidden="true" />
                  {t('preview.provenance')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </>
      )}
      {onOpenFullScreen ? (
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-text-100 hover:text-text-000"
                aria-label={t('aria.openFullScreenPreview').replace('{name}', item.title)}
                onClick={onOpenFullScreen}
              >
                <Maximize2 aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent className={tooltipClassName}>
              {t('previewSurface.fullScreen')}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : null}
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-text-100 hover:text-text-000"
              aria-label={t('aria.closePreviewOf').replace('{name}', item.title)}
              onClick={onClose}
            >
              <X aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent className={tooltipClassName}>{t('previewSurface.close')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </header>
  )
}

type ArtifactVersionNavigationProps = {
  lineage: ArtifactLineageProvenance
  selectedVersionId: string | undefined
  onSelect: (versionId: string) => void
  // Edit/Compare affordances exist only for managed artifacts; the surface gates them here so the
  // version bar stays a pure navigator for PDFs/notebooks. Text gets edit+restore+compare; images get
  // compare only — there is no text to edit and nothing to republish.
  comparable: boolean
  editableText: boolean
  canCompare: boolean
  // P13: 「以这一版为准」. Same gate as editing — a finalized text version is the only thing that can be
  // republished — and absent for images, because there is no text to publish.
  canRestore: boolean
  onEdit: () => void
  onCompare: () => void
  onRestore: () => void
}

const ArtifactVersionNavigation = ({
  lineage,
  selectedVersionId,
  onSelect,
  comparable,
  editableText,
  canCompare,
  canRestore,
  onEdit,
  onCompare,
  onRestore
}: ArtifactVersionNavigationProps): React.JSX.Element | null => {
  const { t } = useLanguage()
  const selectedIndex = lineage.versions.findIndex(
    (version) => version.versionId === selectedVersionId
  )
  if (selectedIndex < 0) return null

  const selectedVersion = lineage.versions[selectedIndex]
  // Only finalized Versions are listed: pending staging rows are transient and cannot be edited.
  const selectableVersions = lineage.versions
    .filter((version) => version.state === 'finalized')
    .reverse()

  return (
    <div
      data-testid="artifact-preview-version-navigation"
      className="flex h-9 shrink-0 items-center gap-1 border-b border-border-300/60 px-2"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('previewFile.previousVersion')}
        data-testid="artifact-version-previous"
        disabled={selectedIndex <= 0}
        onClick={() => {
          const versionId = lineage.versions[selectedIndex - 1]?.versionId
          if (versionId) onSelect(versionId)
        }}
      >
        <ChevronLeft aria-hidden="true" />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('previewFile.chooseVersion')}
            data-testid="artifact-version-select"
            className="gap-0.5 px-1.5 text-xs font-medium text-text-100"
          >
            v{selectedVersion.versionNumber}
            <ChevronDown className="size-3 opacity-60" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="z-[70] min-w-48">
          {selectableVersions.map((version) => (
            <DropdownMenuItem
              key={version.versionId}
              disabled={version.versionId === selectedVersionId}
              onSelect={() => onSelect(version.versionId)}
              data-version-number={version.versionNumber}
            >
              <span className="min-w-0 flex-1 truncate">v{version.versionNumber}</span>
              <span className="shrink-0 pl-3 text-[11px] text-text-300">
                {formatVersionTimestamp(version.createdAt)}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('previewFile.nextVersion')}
        data-testid="artifact-version-next"
        disabled={selectedIndex >= lineage.versions.length - 1}
        onClick={() => {
          const versionId = lineage.versions[selectedIndex + 1]?.versionId
          if (versionId) onSelect(versionId)
        }}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
      {comparable ? (
        <div className="ml-auto flex items-center gap-0.5">
          <TooltipProvider delayDuration={300}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-text-100 hover:text-text-000"
                    aria-label={t('artifactCompare.openAction')}
                    data-testid="artifact-version-compare"
                    disabled={!canCompare}
                    onClick={onCompare}
                  >
                    <GitCompare aria-hidden="true" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>{t('artifactCompare.openAction')}</TooltipContent>
            </Tooltip>
            {editableText ? (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="text-text-100 hover:text-text-000"
                        aria-label={t('artifactRestore.action')}
                        data-testid="artifact-version-restore"
                        disabled={!canRestore}
                        onClick={onRestore}
                      >
                        <History aria-hidden="true" />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{t('artifactRestore.action')}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        className="text-text-100 hover:text-text-000"
                        aria-label={t('artifactEdit.editAction')}
                        disabled={selectedVersion.state !== 'finalized'}
                        onClick={onEdit}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{t('artifactEdit.editAction')}</TooltipContent>
                </Tooltip>
              </>
            ) : null}
          </TooltipProvider>
        </div>
      ) : null}
    </div>
  )
}

// The content slot is shared by both presentations so every supported file type follows the same
// renderer path. Callers can temporarily suppress it while another surface owns the preview.
const PreviewFileSurface = ({
  item,
  contentKey,
  renderContent = true,
  tooltipClassName,
  onClose,
  onOpenFullScreen,
  contentActions,
  provenanceEntry = 'menu'
}: PreviewFileSurfaceProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [provenanceTarget, setProvenanceTarget] = useState<string>()
  // Bumping this token remounts the content tree so a local file is re-read from disk.
  const [reloadToken, setReloadToken] = useState(0)
  // Immutable Version selected as the edit source; opening the dialog freezes it so a lineage
  // refresh during editing never retargets the write.
  const [editTarget, setEditTarget] = useState<ArtifactVersionDescriptor>()
  // Why a restore was declined, in the reader's words. Kept beside the bar rather than as a toast: the
  // reason ("this version is an image") is something to read, not something to catch before it fades.
  const [restoreRefusal, setRestoreRefusal] = useState<string>()
  const [compareOpen, setCompareOpen] = useState(false)
  const [compareTargetVersionId, setCompareTargetVersionId] = useState<string | undefined>()
  const [versionOverride, setVersionOverride] = useState<{
    key: string
    item: PreviewFileItem
  }>()
  const [lineageResult, setLineageResult] = useState<{
    key: string
    value?: ArtifactLineageProvenance
  }>()
  const projectId = usePreviewWorkbenchStore((state) => state.activeProjectId)
  const storedItem = usePreviewWorkbenchStore((state) =>
    state.items.find((candidate) => candidate.id === item.id)
  )
  const itemIdentityKey = `${item.id}:${item.artifactId ?? ''}`
  const previewItem =
    storedItem?.type === 'file' && storedItem.artifactId === item.artifactId
      ? storedItem
      : versionOverride?.key === itemIdentityKey
        ? versionOverride.item
        : item
  const surfaceKey = item.id
  const showProvenance = provenanceTarget === surfaceKey
  const lineageKey = `${projectId ?? ''}:${previewItem.sessionId}:${previewItem.artifactId ?? ''}`
  // Finalization increments the owning Session's filesRevision even when this already-open preview
  // remains on an older Version. Include it in the request identity so the version navigator learns
  // about newly finalized Versions without forcing the user's current selection to change.
  const sessionFilesRevision = useSessionStore(
    (state) =>
      state.sessions.find((session) => session.id === previewItem.sessionId)?.filesRevision ?? 0
  )
  // A GENERATED-card click updates selectedVersionId on the stable preview tab. Refetch even when the
  // Artifact identity is unchanged; the cached lineage may predate that immutable Version.
  const lineageRequestKey = `${lineageKey}:${sessionFilesRevision}:${previewItem.selectedVersionId ?? ''}`
  const lineage = lineageResult?.key === lineageKey ? lineageResult.value : undefined
  const exactSelectedVersion = lineage?.versions.find(
    (version) => version.versionId === previewItem.selectedVersionId
  )
  const newestLoadedVersion = lineage?.versions.at(-1)
  const selectionIsNewerThanLoadedLineage =
    typeof previewItem.versionNumber === 'number' &&
    typeof newestLoadedVersion?.versionNumber === 'number' &&
    previewItem.versionNumber > newestLoadedVersion.versionNumber
  const selectedVersion =
    exactSelectedVersion ??
    (lineage && !selectionIsNewerThanLoadedLineage
      ? resolveArtifactVersionDescriptor(lineage, previewItem.selectedVersionId)
      : undefined)
  const selectedVersionId = selectedVersion?.versionId ?? previewItem.selectedVersionId
  const resolvedPreviewItem =
    selectedVersion && projectId
      ? createPreviewFileItemForArtifactVersion({
          item: previewItem,
          version: selectedVersion,
          projectId
        })
      : previewItem

  useEffect(() => {
    let active = true
    if (!projectId || !previewItem.artifactId || previewItem.source === 'upload') return

    void window.api.artifacts
      .getLineage({
        projectId,
        appSessionId: previewItem.sessionId,
        artifactId: previewItem.artifactId
      })
      .then((value) => {
        if (active) setLineageResult({ key: lineageKey, value })
      })
      .catch(() => undefined)

    return () => {
      active = false
    }
  }, [
    lineageKey,
    lineageRequestKey,
    previewItem.artifactId,
    previewItem.sessionId,
    previewItem.source,
    projectId
  ])

  const applyVersionItem = (nextItem: PreviewFileItem): void => {
    setVersionOverride({ key: itemIdentityKey, item: nextItem })
    if (storedItem?.type === 'file' && storedItem.artifactId === item.artifactId) {
      usePreviewWorkbenchStore.getState().upsertItem(nextItem)
    }
  }

  const selectPreviewVersion = (versionId: string): void => {
    if (!lineage || !projectId) return
    const version = lineage.versions.find((candidate) => candidate.versionId === versionId)
    if (!version) return

    applyVersionItem(
      createPreviewFileItemForArtifactVersion({ item: previewItem, version, projectId })
    )
  }

  // Text-editable managed artifacts carry the edit/compare actions; uploads, local files, and
  // binary formats stay read-only previews.
  const editableText =
    previewItem.source === 'artifact' &&
    Boolean(previewItem.artifactId) &&
    EDITABLE_PREVIEW_FORMATS.has(previewItem.format)
  // Images are not editable, but two generated Versions of one picture are exactly what a reader
  // wants to hold side by side — the compare dialog already renders them as pictures with a
  // same-or-not byte verdict. Everything else (PDFs, notebooks, TIFF) still gets a pure navigator.
  const comparableImage =
    previewItem.source === 'artifact' &&
    Boolean(previewItem.artifactId) &&
    IMAGE_COMPARE_FORMATS.has(previewItem.format)
  const comparable = editableText || comparableImage
  const finalizedVersions = (
    lineage?.versions.filter((version) => version.state === 'finalized') ?? []
  )
    .slice()
    .sort((left, right) => left.versionNumber - right.versionNumber)
  // Compare answers "what did this Version change?" — the selected Version needs a finalized
  // predecessor to diff against, so the first finalized Version never enables Compare.
  const finalizedSelectedIndex =
    selectedVersion?.state === 'finalized'
      ? finalizedVersions.findIndex((version) => version.versionId === selectedVersion.versionId)
      : -1
  const canCompare = comparable && finalizedVersions.length >= 2 && finalizedSelectedIndex > 0

  const handleOpenEdit = (): void => {
    if (!selectedVersion || selectedVersion.state !== 'finalized') return
    setEditTarget(selectedVersion)
  }

  const handleOpenCompare = (): void => {
    setCompareTargetVersionId(selectedVersion?.versionId)
    setCompareOpen(true)
  }

  // A user edit returns the freshly finalized Version file; jump the preview to it so the written
  // content is immediately visible, then let the lineage refetch refresh the navigator.
  const handleRestoreVersion = async (): Promise<void> => {
    if (!projectId || !previewItem.artifactId || !selectedVersionId || !previewItem.sessionId)
      return
    const target = lineage?.versions.find((version) => version.versionId === selectedVersionId)
    if (!target) return
    setRestoreRefusal(undefined)
    const result = await window.api.artifacts.restoreVersion({
      projectId,
      appSessionId: previewItem.sessionId,
      artifactStorageSessionId: previewItem.sessionId,
      versionId: target.versionId
    })
    if (result.status === 'restored') {
      handleUserEditSaved(result.version)
      return
    }
    // The four reasons keep their own wording: "this is an image" is a different answer from
    // "the stored copy is gone", and a reader deciding what to do next needs the difference.
    setRestoreRefusal(t(`artifactRestore.refused.${result.reason}`))
  }

  const handleUserEditSaved = (version: ArtifactFile): void => {
    if (!projectId || !previewItem.artifactId) return
    const versionFile = version as ArtifactVersionFile
    const descriptor: ArtifactVersionDescriptor = {
      id: versionFile.id ?? versionFile.versionId,
      versionId: versionFile.versionId,
      artifactId: versionFile.artifactId,
      versionNumber: versionFile.versionNumber,
      checksum: versionFile.checksum ?? '',
      createdAt: versionFile.createdAt ?? new Date().toISOString(),
      state: 'finalized',
      projectName: versionFile.projectName,
      sessionId: versionFile.sessionId,
      runId: versionFile.runId,
      name: versionFile.name,
      size: versionFile.size,
      mtimeMs: versionFile.mtimeMs,
      producerRunId: versionFile.producerRunId,
      environment: versionFile.environment
    }
    applyVersionItem(
      createPreviewFileItemForArtifactVersion({ item: previewItem, version: descriptor, projectId })
    )
    setEditTarget(undefined)
  }

  return (
    <div className="flex size-full min-h-0 flex-col overflow-hidden">
      <PreviewFileHeader
        item={resolvedPreviewItem}
        onClose={onClose}
        onOpenFullScreen={onOpenFullScreen}
        onReload={() => setReloadToken((token) => token + 1)}
        contentActions={contentActions}
        provenanceEntry={provenanceEntry}
        onOpenProvenance={
          previewItem.source !== 'upload' && previewItem.artifactId && projectId
            ? () => setProvenanceTarget(surfaceKey)
            : undefined
        }
        tooltipClassName={tooltipClassName}
      />
      {!showProvenance && lineage ? (
        <ArtifactVersionNavigation
          lineage={lineage}
          selectedVersionId={selectedVersionId}
          onSelect={selectPreviewVersion}
          comparable={comparable}
          editableText={editableText}
          canCompare={canCompare}
          canRestore={
            editableText &&
            lineage.versions.find((version) => version.versionId === selectedVersionId)?.state ===
              'finalized'
          }
          onEdit={handleOpenEdit}
          onCompare={handleOpenCompare}
          onRestore={handleRestoreVersion}
        />
      ) : null}
      {!showProvenance && restoreRefusal ? (
        <p
          data-testid="artifact-restore-note"
          className="border-b border-border-300 bg-bg-100 px-3 py-1.5 text-xs text-text-300"
        >
          {restoreRefusal}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto bg-bg-000">
        {showProvenance && projectId ? (
          <ArtifactProvenancePanel
            item={resolvedPreviewItem}
            projectId={projectId}
            onClose={() => setProvenanceTarget(undefined)}
            onVersionChange={applyVersionItem}
          />
        ) : renderContent ? (
          <PreviewFileContent
            key={`${contentKey ?? ''}:${previewItem.selectedVersionId ?? ''}:${reloadToken}`}
            item={resolvedPreviewItem}
          />
        ) : null}
      </div>
      {editTarget && projectId && previewItem.artifactId ? (
        <ArtifactEditDialog
          open
          name={editTarget.name}
          versionNumber={editTarget.versionNumber}
          projectId={projectId}
          sessionId={previewItem.sessionId}
          storageSessionId={previewItem.sessionId}
          sourceVersionId={editTarget.versionId}
          path={createArtifactVersionLocator({
            projectId,
            appSessionId: previewItem.sessionId,
            artifactId: previewItem.artifactId,
            versionId: editTarget.versionId
          })}
          contentType={previewItem.mimeType}
          monospace={previewItem.format === 'code' || previewItem.format === 'json'}
          onClose={() => setEditTarget(undefined)}
          onSaved={handleUserEditSaved}
        />
      ) : null}
      {compareOpen && projectId && previewItem.artifactId ? (
        <ArtifactCompareDialog
          open
          name={previewItem.name}
          projectId={projectId}
          sessionId={previewItem.sessionId}
          artifactId={previewItem.artifactId}
          versions={finalizedVersions}
          initialTargetVersionId={compareTargetVersionId}
          onClose={() => setCompareOpen(false)}
        />
      ) : null}
    </div>
  )
}

export { PreviewFileSurface }
