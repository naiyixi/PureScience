import { Dialog } from 'radix-ui'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import { AlertTriangle, ArrowUpDown, LoaderCircle, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useLanguage } from '@/i18n'
import { Button } from '@/components/ui/button'
import {
  dialogCloseButtonClassName,
  dialogDescriptionClassName,
  dialogFooterClassName,
  dialogHeaderClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  createArtifactVersionLocator,
  type ArtifactVersionDescriptor
} from '../../../../shared/artifact-provenance'

import { diffArtifactText } from './artifact-line-diff'
import { LineDiffView } from './LineDiffView'
import {
  ArtifactContentTooLargeError,
  formatVersionTimestamp,
  readArtifactFullText
} from './artifact-version-content'

type ArtifactCompareDialogProps = {
  open: boolean
  name: string
  projectId: string
  sessionId: string
  artifactId: string
  // Finalized Versions in ascending order; the dialog needs at least two.
  versions: ArtifactVersionDescriptor[]
  initialBaseVersionId?: string
  initialTargetVersionId?: string
  onClose: () => void
}

/** 一侧的图片版本：字节数、哈希，以及可直接渲染的 data URL。 */
type CompareImageSide = { url: string; bytes: number; checksum: string }

// Images are compared as images, never as text. A PNG read through the text path is mojibake, and a
// line diff of it names changes nobody can see — for an image the question is "same picture or not,
// and where", so both Versions are shown side by side with their byte-level verdict.
type CompareState =
  | { status: 'loading' }
  | { status: 'error'; tooLarge: boolean }
  | { status: 'ready'; diff: ReturnType<typeof diffArtifactText> }
  | { status: 'image'; base: CompareImageSide; target: CompareImageSide; identical: boolean }

const COMPARE_IMAGE_MAX_BYTES = 12 * 1024 * 1024

const isImageVersion = (version?: ArtifactVersionDescriptor): boolean =>
  typeof version?.mimeType === 'string' && version.mimeType.startsWith('image/')

const selectOptionLabel = (version: ArtifactVersionDescriptor): string =>
  `v${version.versionNumber} · ${formatVersionTimestamp(version.createdAt)}`

// Unified line diff between two finalized Versions of one artifact. Defaults to the selected
// Version against its immediate predecessor; both sides are freely re-selectable.
const ArtifactCompareDialog = ({
  open,
  name,
  projectId,
  sessionId,
  artifactId,
  versions,
  initialBaseVersionId,
  initialTargetVersionId,
  onClose
}: ArtifactCompareDialogProps): React.JSX.Element => {
  const { t } = useLanguage()

  const [baseVersionId, setBaseVersionId] = useState<string | undefined>()
  const [targetVersionId, setTargetVersionId] = useState<string | undefined>()
  const [state, setState] = useState<CompareState>({ status: 'loading' })

  // Each open re-seeds the pair from the caller's defaults (previous Version vs the one the user
  // was viewing) so a fresh open never inherits a stale selection.
  useEffect(() => {
    if (!open) return
    const current = versions
    let target =
      current.find((version) => version.versionId === initialTargetVersionId) ?? current.at(-1)
    let targetIndex = target ? current.indexOf(target) : -1
    // Callers normally pass a target with a finalized predecessor; a first-version target falls
    // back to the last pair rather than comparing a Version with itself.
    if (targetIndex === 0 && current.length > 1) {
      target = current.at(-1)
      targetIndex = current.length - 1
    }
    const base =
      current.find((version) => version.versionId === initialBaseVersionId) ??
      (targetIndex > 0
        ? current[targetIndex - 1]
        : current.length > 1
          ? current[current.length - 2]
          : undefined)
    if (!base || !target) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- open reseeds the pair
    setBaseVersionId(base.versionId)

    setTargetVersionId(target.versionId)
  }, [initialBaseVersionId, initialTargetVersionId, open, versions])

  useEffect(() => {
    if (!open || !baseVersionId || !targetVersionId) return
    let canceled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load()
    setState({ status: 'loading' })

    const locator = (versionId: string): string =>
      createArtifactVersionLocator({
        projectId,
        appSessionId: sessionId,
        artifactId,
        versionId
      })

    const baseVersion = versions.find((version) => version.versionId === baseVersionId)
    const targetVersion = versions.find((version) => version.versionId === targetVersionId)

    // Two images: read bytes as base64 and show them side by side. Reading them as text would hand
    // the diff a mojibake string whose every line differs, which says "everything changed" about a
    // picture that may not have changed at all.
    if (isImageVersion(baseVersion) && isImageVersion(targetVersion)) {
      const bigger = Math.max(baseVersion?.size ?? 0, targetVersion?.size ?? 0)
      if (bigger > COMPARE_IMAGE_MAX_BYTES) {
        setState({ status: 'error', tooLarge: true })
        return
      }
      const readImage = async (version: ArtifactVersionDescriptor): Promise<CompareImageSide> => {
        const preview = await window.api.artifacts.readPreview({
          path: locator(version.versionId),
          maxBytes: COMPARE_IMAGE_MAX_BYTES,
          encoding: 'base64'
        })
        return {
          url: `data:${version.mimeType ?? 'image/png'};base64,${preview.content}`,
          bytes: version.size,
          checksum: version.checksum
        }
      }
      void Promise.all([readImage(baseVersion!), readImage(targetVersion!)])
        .then(([base, target]) => {
          if (canceled) return
          setState({ status: 'image', base, target, identical: base.checksum === target.checksum })
        })
        .catch((error: unknown) => {
          if (canceled) return
          setState({
            status: 'error',
            tooLarge: error instanceof ArtifactContentTooLargeError
          })
        })
      return () => {
        canceled = true
      }
    }

    void Promise.all([
      readArtifactFullText({ projectId, sessionId, path: locator(baseVersionId) }),
      readArtifactFullText({ projectId, sessionId, path: locator(targetVersionId) })
    ])
      .then(([baseText, targetText]) => {
        if (canceled) return
        setState({ status: 'ready', diff: diffArtifactText(baseText, targetText) })
      })
      .catch((error: unknown) => {
        if (canceled) return
        setState({
          status: 'error',
          tooLarge: error instanceof ArtifactContentTooLargeError
        })
      })

    return () => {
      canceled = true
    }
  }, [artifactId, baseVersionId, open, projectId, sessionId, targetVersionId, versions])

  const swap = (): void => {
    setBaseVersionId(targetVersionId)
    setTargetVersionId(baseVersionId)
  }

  const renderedDiff =
    state.status === 'ready' ? state.diff : { rows: [], additions: 0, deletions: 0, coarse: false }

  // Opened from page state rather than a Dialog.Trigger, so the restore has to be explicit: without it
  // closing this dialog drops a keyboard user onto <body>.
  const focusRestore = useDialogFocusRestore(open)

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={dialogOverlayClassName} />
        <Dialog.Content
          onOpenAutoFocus={focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          className={dialogPanelClassName(
            'flex max-h-[min(720px,calc(100vh-2rem))] w-[min(880px,calc(100vw-2rem))] flex-col'
          )}
        >
          <div className={dialogHeaderClassName}>
            <div className="min-w-0">
              <Dialog.Title className={dialogTitleClassName}>
                {t('artifactCompare.title')}
              </Dialog.Title>
              <Dialog.Description className={dialogDescriptionClassName}>{name}</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className={dialogCloseButtonClassName}
                aria-label={t('common.close')}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 flex items-center gap-2">
            <Select
              value={baseVersionId ?? ''}
              onValueChange={(value) => setBaseVersionId(value || undefined)}
            >
              <SelectTrigger aria-label={t('artifactCompare.baseLabel')} className="h-8 w-48">
                <SelectValue placeholder={t('artifactCompare.baseLabel')} />
              </SelectTrigger>
              <SelectContent>
                {versions.map((version) => (
                  <SelectItem
                    key={version.versionId}
                    value={version.versionId}
                    disabled={version.versionId === targetVersionId}
                  >
                    {selectOptionLabel(version)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('artifactCompare.swap')}
              onClick={swap}
            >
              <ArrowUpDown className="size-4" aria-hidden="true" />
            </Button>
            <Select
              value={targetVersionId ?? ''}
              onValueChange={(value) => setTargetVersionId(value || undefined)}
            >
              <SelectTrigger aria-label={t('artifactCompare.targetLabel')} className="h-8 w-48">
                <SelectValue placeholder={t('artifactCompare.targetLabel')} />
              </SelectTrigger>
              <SelectContent>
                {versions.map((version) => (
                  <SelectItem
                    key={version.versionId}
                    value={version.versionId}
                    disabled={version.versionId === baseVersionId}
                  >
                    {selectOptionLabel(version)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="ml-auto flex items-center gap-3 text-xs">
              {state.status === 'image' ? (
                <span
                  data-testid="compare-image-verdict"
                  className={
                    state.identical
                      ? 'font-medium text-emerald-700 dark:text-emerald-300'
                      : 'font-medium text-amber-700 dark:text-amber-300'
                  }
                >
                  {state.identical
                    ? t('artifactCompare.imageIdentical')
                    : t('artifactCompare.imageDifferent')}
                </span>
              ) : null}
              {state.status === 'ready' ? (
                <>
                  <span
                    data-testid="compare-additions"
                    className="font-medium text-emerald-700 dark:text-emerald-300"
                  >
                    {t('artifactCompare.addedLineCount').replace(
                      '{n}',
                      String(state.diff.additions)
                    )}
                  </span>
                  <span className="text-text-300">·</span>
                  <span
                    data-testid="compare-deletions"
                    className="font-medium text-red-700 dark:text-red-300"
                  >
                    {t('artifactCompare.removedLineCount').replace(
                      '{n}',
                      String(state.diff.deletions)
                    )}
                  </span>
                </>
              ) : null}
            </div>
          </div>

          {state.status === 'loading' ? (
            <div className="flex min-h-72 flex-1 items-center justify-center gap-2 text-sm text-text-100">
              <LoaderCircle
                className="size-4 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              {t('common.loading')}
            </div>
          ) : null}

          {state.status === 'error' ? (
            <div className="flex min-h-72 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <AlertTriangle className="size-6 text-warning-900" aria-hidden="true" />
              <p className="max-w-md text-sm leading-relaxed text-text-100">
                {state.tooLarge ? t('artifactCompare.tooLarge') : t('artifactCompare.loadFailed')}
              </p>
            </div>
          ) : null}

          {state.status === 'image' ? (
            <div
              data-testid="compare-image-pair"
              className="mt-3 grid min-h-0 flex-1 grid-cols-2 gap-3 overflow-auto"
            >
              {(
                [
                  { id: 'base', side: state.base, label: t('artifactCompare.baseLabel') },
                  { id: 'target', side: state.target, label: t('artifactCompare.targetLabel') }
                ] as const
              ).map((pane) => (
                <figure key={pane.id} className="flex min-w-0 flex-col gap-2">
                  <figcaption className="flex items-baseline justify-between gap-2 text-xs text-text-100">
                    <span className="truncate">{pane.label}</span>
                    <span className="font-mono text-[10px] text-text-300">
                      {pane.side.bytes} B · {pane.side.checksum.slice(0, 12)}
                    </span>
                  </figcaption>
                  <img
                    src={pane.side.url}
                    alt={pane.label}
                    data-testid={`compare-image-${pane.id}`}
                    className="max-h-[420px] w-full rounded-lg border border-border-200 bg-bg-100 object-contain"
                  />
                </figure>
              ))}
            </div>
          ) : null}

          {state.status === 'ready' ? (
            state.diff.coarse ? (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-warning-100/60 bg-warning-100/30 px-3 py-2 text-xs text-warning-900">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                {t('artifactCompare.tooLarge')}
              </div>
            ) : null
          ) : null}

          {state.status === 'ready' &&
          renderedDiff.rows.length > 0 &&
          state.diff.additions === 0 &&
          state.diff.deletions === 0 ? (
            <div
              data-testid="compare-no-changes"
              className="flex min-h-72 flex-1 flex-col items-center justify-center gap-2 text-sm text-text-100"
            >
              <span className="size-2 rounded-full bg-success-000" aria-hidden="true" />
              {t('artifactCompare.noChanges')}
            </div>
          ) : null}

          {state.status === 'ready' && (state.diff.additions > 0 || state.diff.deletions > 0) ? (
            <LineDiffView
              rows={renderedDiff.rows}
              // The comparison shows every line of both versions on purpose: the reader is looking for
              // what moved, and folding would hide the movement they came for.
              folded={false}
              testId="compare-diff"
              className="mt-3 min-h-0 flex-1 overflow-auto rounded-lg border border-border-200 bg-bg-100 py-1 text-[11px] leading-[1.7]"
            />
          ) : null}

          <div className={dialogFooterClassName}>
            <Button type="button" variant="secondary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export { ArtifactCompareDialog }
