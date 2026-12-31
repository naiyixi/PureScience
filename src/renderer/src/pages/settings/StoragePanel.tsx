import { useLanguage, type TranslationKey } from '@/i18n'
import { AlertDialog } from 'radix-ui'
import {
  CheckCircle2,
  ChevronRight,
  FolderInput,
  FolderOpen,
  Layers,
  RefreshCw,
  TriangleAlert
} from 'lucide-react'
import { useRef, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  dialogDescriptionClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { DataRootWarning } from '@/components/DataRootWarning'
import { useSettingsStore } from '@/stores/settings-store'
import type {
  DataRootInspection,
  DataRootKind,
  DuplicateSweepOutcome,
  StorageInfo,
  UsageCategoryKey
} from '../../../../shared/storage'
import { SettingsSection } from './SettingsLayout'
import { isAgentRepairCheck } from './settings-navigation'
import { StorageMigrationModal } from './StorageMigrationModal'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import { SettingsPanelShell } from './SettingsPanelShell'

// Formats a byte count as a human-readable size (1000-based, one decimal place).
const formatBytes = (bytes: number): string => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unitIndex = 0

  while (value >= 1000 && unitIndex < units.length - 1) {
    value /= 1000
    unitIndex += 1
  }

  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`
}

const CATEGORY_LABELS: Record<UsageCategoryKey, TranslationKey> = {
  artifacts: 'settings.artifacts',
  uploads: 'settings.uploads',
  runtime: 'settings.runtime',
  notebooks: 'settings.notebooks',
  workspaces: 'settings.sessionWorkspaces'
}

// Fixed swatch palette keyed by category so the stacked bar and legend always agree on color,
// even though the bar only renders non-zero segments while the legend lists every category.
const CATEGORY_COLORS: Record<UsageCategoryKey, string> = {
  artifacts: 'bg-sky-500',
  runtime: 'bg-violet-500',
  uploads: 'bg-amber-500',
  notebooks: 'bg-emerald-500',
  workspaces: 'bg-rose-500'
}

// Shared path-pill style, matching GeneralPanel's log-file display so every settings path reads the same.
const PATH_PILL =
  'overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/60 px-3 py-2.5 font-mono text-xs text-foreground'

// Storage settings: shows where app data lives, a "New location" picker, and a disk-usage
// breakdown. A picked/typed path is classified via inspectDataRoot: an empty folder offers
// "Change location" (opens StorageMigrationModal, which detects running sessions, confirms the
// interrupt+restart when needed, and drives the actual move); a folder that already contains our
// data offers "Use this folder" instead, which only switches the dataRoot pointer and relaunches -
// no files are moved. An invalid target shows an inline error and disables both actions.
type StoragePanelProps = {
  onContinueToAgent?: () => void
}

const StoragePanel = ({ onContinueToAgent }: StoragePanelProps): React.JSX.Element => {
  const { t } = useLanguage()
  const environmentCheck = useSettingsStore((state) => state.environmentCheck)
  const environmentCheckError = useSettingsStore((state) => state.environmentCheckError)
  const checkEnvironment = useSettingsStore((state) => state.checkEnvironment)
  const [info, setInfo] = useState<StorageInfo | null>(null)
  const initialStorageFailure = environmentCheck?.checks.some(
    (check) => check.id === 'storage' && check.status === 'failed'
  )
  const [hasRecheckedStorage, setHasRecheckedStorage] = useState(false)
  const [isCheckingStorage, setIsCheckingStorage] = useState(false)
  const [revealError, setRevealError] = useState<string | undefined>()
  const [newPath, setNewPath] = useState('')
  // The classification of `newPath` (a PARENT the user typed/picked), keyed by the exact path it
  // was computed for so a stale response for an already-superseded path never drives the action
  // buttons. `dataRoot` is the derived `<newPath>/PureScience` the app will actually use. The shared
  // inspection type (not a restated shape) so a field the classifier starts carrying — like
  // `unfinishedMove` — cannot be dropped here.
  const [inspection, setInspection] = useState<(DataRootInspection & { path: string }) | null>(null)
  const [migrationTarget, setMigrationTarget] = useState<string | null>(null)
  const [adoptConfirmOpen, setAdoptConfirmOpen] = useState(false)
  const [isAdopting, setIsAdopting] = useState(false)
  const [adoptError, setAdoptError] = useState<string | undefined>(undefined)
  // Error surfaced by "Use default location" when the default parent unexpectedly fails to classify
  // (near-impossible — it's the home directory — but never left as a silent no-op).
  const [defaultError, setDefaultError] = useState<string | undefined>(undefined)
  // The move editor is collapsed behind a "Change location" button; opening it goes through a
  // warning-confirm step (warnOpen) so the user acknowledges before editing (isEditing).
  const [isEditing, setIsEditing] = useState(false)
  const [warnOpen, setWarnOpen] = useState(false)
  const [expandedCategory, setExpandedCategory] = useState<UsageCategoryKey | null>(null)
  // Guards against a stale inspectDataRoot response (from a superseded path) overwriting a newer one.
  const inspectRequestRef = useRef(0)
  const focusRestoreWarn = useDialogFocusRestore(warnOpen)
  const focusRestoreAdopt = useDialogFocusRestore(adoptConfirmOpen)
  // P0-10: the on-demand duplicate reclaim. `sweepOutcome` is the action's own report — kept as the
  // shared union rather than a boolean so "nothing to reclaim" and "could not run" cannot collapse
  // into the same silence.
  const [sweepConfirmOpen, setSweepConfirmOpen] = useState(false)
  const [isSweeping, setIsSweeping] = useState(false)
  const [sweepOutcome, setSweepOutcome] = useState<DuplicateSweepOutcome | null>(null)
  const focusRestoreSweep = useDialogFocusRestore(sweepConfirmOpen)
  // A read failure used to leave `info` null forever, which this panel renders as "Loading" — so a single
  // failed read disabled the whole data-location section, including the only entry to the move flow, with no
  // reason and no way out. Three states, and a retry that can actually get back to the content.
  const [infoState, setInfoState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [infoReloadToken, setInfoReloadToken] = useState(0)

  useEffect(() => {
    let alive = true
    void window.api.storage.getInfo().then(
      (value) => {
        if (!alive) return
        setInfo(value)
        setInfoState('ready')
      },
      () => {
        if (alive) setInfoState('error')
      }
    )
    return () => {
      alive = false
    }
  }, [infoReloadToken])

  const retryStorageInfo = (): void => {
    setInfoState('loading')
    setInfoReloadToken((token) => token + 1)
  }

  // P0-10: asks main to reclaim the bytes that are currently stored twice, then re-reads the usage above.
  // The re-read is the point: the reclaimed bytes are exactly the bytes the next walk moves out of the
  // total, so keeping the pre-sweep reading on screen would show a number the app already knows is stale.
  // A rejected call is reported the same way a refused one is — as data the panel can render.
  const handleSweepDuplicates = async (): Promise<void> => {
    setSweepConfirmOpen(false)
    setIsSweeping(true)
    setSweepOutcome(null)
    let outcome: DuplicateSweepOutcome
    try {
      outcome = await window.api.storage.sweepDuplicateContent()
    } catch (error) {
      outcome = {
        ok: false,
        error: error instanceof Error ? error.message : t('settings.storageSweepFailed')
      }
    }
    setIsSweeping(false)
    setSweepOutcome(outcome)
    // Only a reclaim that moved bytes makes the reading above stale; a no-op walk leaves it true, and
    // re-reading anyway would trigger a full re-walk of a multi-gigabyte root for identical numbers.
    if (outcome.ok && outcome.bytes > 0) setInfoReloadToken((token) => token + 1)
  }

  const storageCheck = environmentCheck?.checks.find((check) => check.id === 'storage')
  const storagePassed = storageCheck?.status === 'passed'
  const storageRepairActive = Boolean(initialStorageFailure || hasRecheckedStorage)
  const agentRepairRequired =
    storagePassed &&
    Boolean(
      environmentCheck?.checks.some(
        (check) => check.status === 'failed' && isAgentRepairCheck(check.id)
      )
    )

  const handleRevealAppStorage = async (): Promise<void> => {
    setRevealError(undefined)
    try {
      const result = await window.api.storage.revealAppStorage()
      if (!result.revealed) setRevealError(result.error ?? t('settings.couldNotRevealAppStorage'))
    } catch (error) {
      setRevealError(
        error instanceof Error ? error.message : t('settings.couldNotRevealAppStorage')
      )
    }
  }

  const handleCheckStorage = async (): Promise<void> => {
    setIsCheckingStorage(true)
    setRevealError(undefined)
    try {
      // A user-requested retry must observe changes made after any background launch check began.
      await checkEnvironment({ force: true })
    } finally {
      setHasRecheckedStorage(true)
      setIsCheckingStorage(false)
    }
  }

  // Classifies a candidate path (move / adopt / invalid) so the action button and helper text can
  // route correctly; an empty path clears the classification instead of calling the IPC.
  const inspectPath = async (path: string): Promise<void> => {
    const requestId = ++inspectRequestRef.current
    if (!path) {
      setInspection(null)
      return
    }
    const result = await window.api.storage.inspectDataRoot(path)
    if (inspectRequestRef.current !== requestId) return
    setInspection({ path, ...result })
  }

  const handleBrowse = async (): Promise<void> => {
    const picked = await window.api.storage.pickDirectory()
    if (!picked) return
    setNewPath(picked)
    setAdoptError(undefined)
    await inspectPath(picked)
  }

  const handleNewPathChange = (value: string): void => {
    setNewPath(value)
    setAdoptError(undefined)
    void inspectPath(value)
  }

  const handleCancelNewPath = (): void => {
    setNewPath('')
    setInspection(null)
    setAdoptError(undefined)
    setIsEditing(false)
  }

  const handleAdopt = async (): Promise<void> => {
    setAdoptConfirmOpen(false)
    setIsAdopting(true)
    setAdoptError(undefined)

    const result = await window.api.storage.setDataRootAndRelaunch(trimmedNewPath, false)
    if (!result.ok) {
      setIsAdopting(false)
      setAdoptError(result.error ?? t('settings.couldNotSwitchToFolder'))
    }
    // On success the app relaunches; nothing left to update here.
  }

  // "Use default location": relocate back to the default `<home>/PureScience` (the reverse of any
  // other move). The default is reproduced by feeding its parent through the same inspect/migrate
  // flow a browsed folder uses, so the common case (default folder empty or gone → 'move') just
  // opens the migration modal, which moves the data back and restarts. Rare fallbacks: the default
  // folder still holds data ('adopt' → repoint as-is), or it is somehow unusable ('invalid' → error).
  const handleUseDefault = async (): Promise<void> => {
    if (!info) return
    setDefaultError(undefined)
    const result = await window.api.storage.inspectDataRoot(info.defaultParent)
    if (result.kind === 'move') {
      setMigrationTarget(info.defaultParent)
      return
    }
    if (result.kind === 'adopt') {
      setNewPath(info.defaultParent)
      setInspection({ path: info.defaultParent, ...result })
      setIsEditing(true)
      setAdoptConfirmOpen(true)
      return
    }
    setDefaultError(result.error ?? t('settings.defaultLocationNotUsable'))
  }

  // Used exactly as it stands — never trimmed. The picker can hand back a folder whose own name
  // ends in a space (…/PureScience ), and trimming here made the classification (computed for the
  // raw path) never equal the field: `kind` stayed null, so the action sat disabled with no
  // message at all. A space is now reported by classification, with a reason and a way out.
  const trimmedNewPath = newPath
  // Only trust the classification when it was computed for the exact path currently shown.
  const kind: DataRootKind | null =
    inspection && inspection.path === trimmedNewPath ? inspection.kind : null
  // A folder beside an unfinished move is not usable as a root — but it is not a dead end either: the
  // marker names a copy that can still be finished or discarded, and that resolution is exactly what
  // this button opens. Disabling it here would leave the sentence as the only answer, with no way to act.
  const canResolveUnfinishedMove =
    kind === 'invalid' &&
    inspection?.path === trimmedNewPath &&
    inspection.unfinishedMove !== undefined
  const canChangeLocation = kind === 'move' || canResolveUnfinishedMove

  const toggleCategory = (key: UsageCategoryKey): void => {
    setExpandedCategory((current) => (current === key ? null : key))
  }

  const categories = info?.usage.categories ?? []
  const totalBytes = info?.usage.totalBytes ?? 0
  // A cold usage read answers with a placeholder while the first walk of the root runs (measured 13.7 s on a
  // real 7 GB root), so the panel says it is measuring instead of showing a zero-byte total it does not believe.
  const usagePending = info?.usage.pending === true
  const usageLabel = usagePending ? t('common.loading') : formatBytes(totalBytes)
  // What migration actually moves: everything except runtime/ (rebuilt on demand at the new root).
  const migratableBytes = categories
    .filter((category) => category.key !== 'runtime')
    .reduce((sum, category) => sum + category.bytes, 0)

  return (
    <SettingsPanelShell className="divide-y divide-border">
      {storageRepairActive && storageCheck ? (
        <SettingsSection
          title={t('settings.applicationStorage')}
          description={t('settings.appStorageWriteAccessHint')}
          aria-label={t('settings.applicationStorage')}
        >
          {/* Keep the failure visibly actionable, then remove the warning treatment as soon as a
              user-requested recheck confirms storage is writable again. */}
          <div
            className={cn(
              'space-y-3 rounded-lg border p-3',
              storagePassed ? 'border-border bg-muted/40' : 'border-amber-500/30 bg-amber-500/5'
            )}
          >
            <div className="flex items-start gap-2">
              {storagePassed ? (
                <CheckCircle2
                  className="mt-0.5 size-4 shrink-0 text-emerald-600"
                  aria-hidden="true"
                />
              ) : (
                <TriangleAlert
                  className="mt-0.5 size-4 shrink-0 text-amber-600"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">{storageCheck.summary}</p>
                {storageCheck.detail ? (
                  <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">
                    {storageCheck.detail}
                  </pre>
                ) : null}
              </div>
            </div>
            {revealError ? (
              <p className="text-xs text-destructive" role="alert">
                {revealError}
              </p>
            ) : null}
            {environmentCheckError ? (
              <p className="text-xs text-destructive" role="alert">
                {environmentCheckError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" onClick={() => void handleRevealAppStorage()}>
                <FolderOpen className="size-4" aria-hidden="true" />
                {window.api.platform === 'darwin'
                  ? t('settings.revealInFinder')
                  : t('settings.revealInFolder')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={isCheckingStorage}
                onClick={() => void handleCheckStorage()}
              >
                <RefreshCw
                  className={cn('size-4', isCheckingStorage && 'animate-spin')}
                  aria-hidden="true"
                />
                {isCheckingStorage ? t('common.checking') : t('onboarding.checkAgain')}
              </Button>
              {agentRepairRequired ? (
                <Button type="button" onClick={onContinueToAgent}>
                  {t('settings.continueRepairAgent')}
                </Button>
              ) : null}
            </div>
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={t('settings.dataLocation')}
        description={t('settings.whereStorageLives')}
        aria-label={t('settings.dataLocation')}
        separated={storageRepairActive}
        action={
          info !== null && infoState === 'ready' && !isEditing ? (
            <Button type="button" variant="outline" onClick={() => setWarnOpen(true)}>
              {t('settings.changeLocation')}
            </Button>
          ) : undefined
        }
      >
        {infoState === 'error' ? (
          <div data-slot="storage-info-error">
            <p className="text-xs text-destructive" role="alert">
              {t('settings.storageInfoFailed')}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              data-slot="storage-retry-info"
              onClick={retryStorageInfo}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : info === null ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : (
          <>
            <span className="text-xs font-medium text-muted-foreground">
              {t('settings.location')}
            </span>
            <pre className={cn('mt-1', PATH_PILL)} aria-label={t('storage.dataRootPath')}>
              {info.dataRoot}
            </pre>
            <p className="mt-1.5 text-xs text-muted-foreground" aria-busy={usagePending}>
              {info.isDefault
                ? `${usageLabel} on disk · default location`
                : `${usageLabel} on disk`}
            </p>

            {isEditing ? (
              <div className="mt-3 rounded-lg border border-border bg-muted/40 p-3">
                <label
                  htmlFor="data-dir-path-input"
                  className="mb-1 block text-xs font-medium text-muted-foreground"
                >
                  {t('storage.newLocationLabel')}
                </label>
                <div className="flex gap-2">
                  <Input
                    id="data-dir-path-input"
                    type="text"
                    placeholder="/path/to/new/location"
                    value={newPath}
                    onChange={(event) => handleNewPathChange(event.target.value)}
                    className="flex-1 bg-background font-mono"
                  />
                  <Button type="button" variant="outline" onClick={() => void handleBrowse()}>
                    <FolderOpen className="size-4" aria-hidden="true" />
                    {t('settings.browseFolder')}
                  </Button>
                </div>

                {/* Return-to-default lives inside the editor (only after Change location), next to
                    Browse: picking the default folder is just another destination. It runs the same
                    relocation — normally a reversible copy back into the default; if that folder
                    already holds data it adopts it as-is instead. Hidden when already on default. */}
                {!info.isDefault ? (
                  <button
                    type="button"
                    onClick={() => void handleUseDefault()}
                    className="mt-2 text-xs text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground"
                  >
                    {t('settings.moveBackToDefaultLocation')}{' '}
                    <span className="font-mono no-underline">({info.defaultDataRoot})</span>
                  </button>
                ) : null}

                {defaultError ? (
                  <p className="mt-2 text-xs text-destructive" role="alert">
                    {defaultError}
                  </p>
                ) : null}

                {(kind === 'move' || kind === 'adopt') && inspection ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t('storage.dataStoredIn')}{' '}
                    <span className="font-mono">{inspection.dataRoot}</span>
                  </p>
                ) : null}

                {kind === 'adopt' ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t('storage.adoptPre')}{' '}
                    <strong className="font-semibold text-foreground">
                      {t('settings.adoptAsIsNotMerged')}
                    </strong>
                    —{' '}
                    <strong className="font-semibold text-foreground">
                      {t('settings.currentDataFolderKept')}
                    </strong>
                    {t('storage.adoptPost')}
                  </p>
                ) : (
                  <>
                    <p className="mt-2 text-xs text-muted-foreground" aria-busy={usagePending}>
                      <strong className="font-semibold text-foreground">
                        {t('storage.moveBold').replace(
                          '{size}',
                          usagePending ? t('common.loading') : formatBytes(migratableBytes)
                        )}
                      </strong>{' '}
                      {t('storage.moveAfter')}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{t('storage.rebuildNote')}</p>
                  </>
                )}

                {kind === 'invalid' && inspection?.error ? (
                  inspection.unfinishedMove ? (
                    <p
                      className="mt-2 text-xs text-muted-foreground"
                      data-testid="unfinished-move-note"
                    >
                      {t('settings.unfinishedMoveTitle')} —{' '}
                      {inspection.unfinishedMove.status === 'verified'
                        ? t('settings.unfinishedMoveVerified')
                        : t('settings.unfinishedMoveCopying')}
                    </p>
                  ) : inspection.blocked === 'spaced-path' ? (
                    // A spaced path is refused (Python/R shebangs cannot hold one) — but not as a
                    // dead end: explain it in the reader's language and, when the whitespace sits in
                    // a folder the user can step above, offer that folder in one click; when it is
                    // the disk's own name, name the disk to rename instead.
                    <div className="mt-2 space-y-1.5" data-testid="spaced-path-block">
                      <p className="text-xs text-destructive" role="alert">
                        {t('storage.spacedPathBlocked')}
                      </p>
                      {inspection.suggestion ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-testid="storage-use-suggested-folder"
                          onClick={() => handleNewPathChange(inspection.suggestion?.parent ?? '')}
                        >
                          <FolderInput className="size-4" aria-hidden="true" />
                          {t('storage.spacedPathUseSuggestion', {
                            path: inspection.suggestion.parent
                          })}
                        </Button>
                      ) : inspection.spacedVolume ? (
                        <p className="text-xs text-muted-foreground">
                          {t('storage.spacedPathRenameVolume', {
                            volume: inspection.spacedVolume
                          })}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-destructive" role="alert">
                      {inspection.error}
                    </p>
                  )
                ) : null}

                {adoptError ? (
                  <p className="mt-2 text-xs text-destructive" role="alert">
                    {adoptError}
                  </p>
                ) : null}

                <div className="mt-3 flex gap-2">
                  {kind === 'adopt' ? (
                    <Button
                      type="button"
                      disabled={isAdopting}
                      onClick={() => setAdoptConfirmOpen(true)}
                    >
                      <FolderInput className="size-4" aria-hidden="true" />
                      {isAdopting ? t('settings.switching') : t('settings.useThisFolder')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      data-testid="storage-change-location"
                      disabled={!canChangeLocation}
                      onClick={() => setMigrationTarget(trimmedNewPath)}
                    >
                      <FolderInput className="size-4" aria-hidden="true" />
                      {kind === 'invalid' ? t('common.continue') : t('settings.changeLocation')}
                    </Button>
                  )}
                  <Button type="button" variant="outline" onClick={handleCancelNewPath}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </SettingsSection>

      {info !== null ? (
        <SettingsSection
          title={t('settings.diskUsage')}
          aria-label={t('settings.diskUsage')}
          separated
        >
          {usagePending ? (
            <p className="text-xs text-muted-foreground" aria-busy="true">
              {t('common.loading')}
            </p>
          ) : totalBytes > 0 ? (
            <div className="flex h-2 gap-0.5 overflow-hidden rounded bg-muted">
              {categories
                .filter((category) => category.bytes > 0)
                .map((category) => (
                  <div
                    key={category.key}
                    className={cn('rounded', CATEGORY_COLORS[category.key])}
                    style={{ width: `${(category.bytes / totalBytes) * 100}%` }}
                    title={`${t(CATEGORY_LABELS[category.key])}: ${formatBytes(category.bytes)}`}
                  />
                ))}
            </div>
          ) : (
            // The bar used to collapse into a single "no data yet" line with no explanation of what
            // will ever put data there.
            <div className="rounded border border-dashed border-border px-3 py-2">
              <p className="text-xs text-muted-foreground">{t('settings.noDataYet')}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{t('settings.noDataYetHint')}</p>
            </div>
          )}

          <div className="mt-2 space-y-1.5">
            {categories.map((category) => {
              const hasChildren = (category.children?.length ?? 0) > 0
              const isExpanded = expandedCategory === category.key

              return (
                <div key={category.key}>
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn('size-2 rounded-sm', CATEGORY_COLORS[category.key])}
                        aria-hidden="true"
                      />
                      {hasChildren ? (
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => toggleCategory(category.key)}
                          className="flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
                        >
                          {t(CATEGORY_LABELS[category.key])}
                          <ChevronRight
                            className={cn('size-3 transition-transform', isExpanded && 'rotate-90')}
                            aria-hidden="true"
                          />
                        </button>
                      ) : (
                        <span className="text-muted-foreground">
                          {t(CATEGORY_LABELS[category.key])}
                        </span>
                      )}
                    </div>
                    <span className="tabular-nums text-muted-foreground">
                      {formatBytes(category.bytes)}
                    </span>
                  </div>

                  {hasChildren && isExpanded ? (
                    <div className="mt-1 mb-1.5 space-y-1 pl-[14px]">
                      {category.children?.map((child) => (
                        <div
                          key={child.name}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate text-muted-foreground" title={child.name}>
                            {child.name}
                          </span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">
                            {formatBytes(child.bytes)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}

            {/* What sharing saved, from the same walk as the total above. Only shown when there is
                something to report: a permanent "0 B saved" would train the eye to skip the row. */}
            {(info?.usage.sharedBytes ?? 0) > 0 ? (
              <div
                className="flex items-center justify-between text-xs text-muted-foreground"
                data-testid="storage-shared-bytes"
                title={t('settings.storageSharedTitle')}
              >
                <span>{t('settings.storageSharedLabel')}</span>
                <span className="tabular-nums">{formatBytes(info?.usage.sharedBytes ?? 0)}</span>
              </div>
            ) : null}

            <div className="flex items-center justify-between border-t border-border pt-1.5 text-xs">
              <span className="font-medium text-foreground">{t('settings.total')}</span>
              <span className="font-medium tabular-nums text-foreground" aria-busy={usagePending}>
                {usageLabel}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('settings.availableOnDisk')}</span>
              {/* Two states, not one: a failed lookup keeps null, and printing `0 B` for it would claim a
                  full disk. The row says it could not be read instead of inventing a number. */}
              <span className="tabular-nums" data-testid="storage-available-bytes">
                {info.availableBytes === null
                  ? t('settings.availableOnDiskUnreadable')
                  : formatBytes(info.availableBytes)}
              </span>
            </div>
          </div>

          {/* Per-project attribution, from the same walk as the numbers above. Project names are dynamic
              VALUES, so the row text comes from the payload — there is deliberately no dictionary lookup here. */}
          {(info?.usage.projects?.length ?? 0) > 0 ? (
            <div className="mt-3 border-t border-border pt-3" data-testid="storage-project-rows">
              <p className="text-xs font-medium text-foreground">
                {t('settings.storageByProject')}
              </p>
              <div className="mt-1.5 space-y-1">
                {info?.usage.projects?.map((project) => (
                  <div
                    key={project.id}
                    className="flex items-center justify-between text-xs text-muted-foreground"
                  >
                    <span className="truncate" title={project.name ?? project.id}>
                      {project.name ?? project.id}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatBytes(project.bytes)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* The action behind the "shared" row above: it links names whose bytes are identical, so the
              next walk counts those bytes once. It always says what it did — a silent success would look
              exactly like a button that never ran. */}
          <div className="mt-3 border-t border-border pt-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-slot="storage-sweep-duplicates"
              disabled={isSweeping}
              onClick={() => setSweepConfirmOpen(true)}
            >
              <Layers className={cn('size-4', isSweeping && 'animate-pulse')} aria-hidden="true" />
              {isSweeping ? t('settings.storageSweepRunning') : t('settings.storageSweepAction')}
            </Button>
            <p className="mt-1.5 text-xs text-muted-foreground">{t('settings.storageSweepHint')}</p>
            {sweepOutcome ? (
              !sweepOutcome.ok ? (
                <p
                  className="mt-1.5 text-xs text-destructive"
                  role="alert"
                  data-slot="storage-sweep-error"
                >
                  {t('settings.storageSweepFailed')}
                </p>
              ) : sweepOutcome.linked > 0 ? (
                <p
                  className="mt-1.5 text-xs text-muted-foreground"
                  data-slot="storage-sweep-reclaimed"
                >
                  {t('settings.storageSweepReclaimed')
                    .replace('{size}', formatBytes(sweepOutcome.bytes))
                    .replace('{count}', String(sweepOutcome.linked))}
                </p>
              ) : (
                <p
                  className="mt-1.5 text-xs text-muted-foreground"
                  data-slot="storage-sweep-nothing"
                >
                  {t('settings.storageSweepNothing')}
                </p>
              )
            ) : null}
            {/* P0-10: the same click also reclaims shared package-cache names whose bytes another link still
                holds. Reported separately from the duplicate sweep above because it is a different fact
                (redundant cache NAMES, not duplicate content), and it says what it refused to touch. */}
            {sweepOutcome?.ok && (sweepOutcome.cacheFreedBytes ?? 0) > 0 ? (
              <p
                className="mt-1.5 text-xs text-muted-foreground"
                data-slot="storage-sweep-package-cache"
              >
                {t('settings.storageSweepPackageCache')
                  .replace('{size}', formatBytes(sweepOutcome.cacheFreedBytes ?? 0))
                  .replace('{count}', String(sweepOutcome.cacheFreedFiles ?? 0))
                  .replace('{leftAlone}', formatBytes(sweepOutcome.cacheLeftAloneBytes ?? 0))}
              </p>
            ) : null}
          </div>
        </SettingsSection>
      ) : null}

      <AlertDialog.Root open={warnOpen} onOpenChange={setWarnOpen}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={dialogOverlayClassName} />
          <AlertDialog.Content
            className={dialogPanelClassName('w-[min(440px,calc(100vw-2rem))]')}
            onOpenAutoFocus={focusRestoreWarn.onOpenAutoFocus}
            onCloseAutoFocus={focusRestoreWarn.onCloseAutoFocus}
          >
            <AlertDialog.Title className={dialogTitleClassName}>
              {t('storage.changeDataLocationTitle')}
            </AlertDialog.Title>
            <AlertDialog.Description className={dialogDescriptionClassName}>
              {t('storage.changeDataLocationDesc')}
            </AlertDialog.Description>
            <div className="mt-3">
              <DataRootWarning />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" variant="outline">
                  {t('common.cancel')}
                </Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button
                  type="button"
                  onClick={() => {
                    setWarnOpen(false)
                    setIsEditing(true)
                  }}
                >
                  {t('common.continue')}
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      <AlertDialog.Root open={adoptConfirmOpen} onOpenChange={setAdoptConfirmOpen}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={dialogOverlayClassName} />
          <AlertDialog.Content
            className={dialogPanelClassName('w-[min(420px,calc(100vw-2rem))]')}
            onOpenAutoFocus={focusRestoreAdopt.onOpenAutoFocus}
            onCloseAutoFocus={focusRestoreAdopt.onCloseAutoFocus}
          >
            <AlertDialog.Title className={dialogTitleClassName}>
              {t('storage.useThisFolderQuestion')}
            </AlertDialog.Title>
            <pre className={cn('mt-3', PATH_PILL)}>{inspection?.dataRoot ?? trimmedNewPath}</pre>
            <AlertDialog.Description className={cn(dialogDescriptionClassName, 'mt-3')}>
              {t('storage.restartAsIsStart')}{' '}
              <strong className="font-semibold text-text-000">
                {t('settings.contentsNotMerged')}
              </strong>
              {t('storage.missingShownUnavailable')}{' '}
              <strong className="font-semibold text-text-000">
                {t('settings.dataFolderUntouched')}
              </strong>
            </AlertDialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" variant="outline">
                  {t('common.cancel')}
                </Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button type="button" onClick={() => void handleAdopt()}>
                  {t('settings.useThisFolder')}
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      <AlertDialog.Root open={sweepConfirmOpen} onOpenChange={setSweepConfirmOpen}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={dialogOverlayClassName} />
          <AlertDialog.Content
            className={dialogPanelClassName('w-[min(440px,calc(100vw-2rem))]')}
            onOpenAutoFocus={focusRestoreSweep.onOpenAutoFocus}
            onCloseAutoFocus={focusRestoreSweep.onCloseAutoFocus}
          >
            <AlertDialog.Title className={dialogTitleClassName}>
              {t('settings.storageSweepConfirmTitle')}
            </AlertDialog.Title>
            <AlertDialog.Description className={cn(dialogDescriptionClassName, 'mt-3')}>
              {t('settings.storageSweepConfirmBody')}
            </AlertDialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" variant="outline">
                  {t('common.cancel')}
                </Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button
                  type="button"
                  data-slot="storage-sweep-confirm"
                  onClick={() => void handleSweepDuplicates()}
                >
                  {t('settings.storageSweepConfirmAction')}
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      {migrationTarget !== null ? (
        <StorageMigrationModal
          targetPath={migrationTarget}
          onClose={() => setMigrationTarget(null)}
        />
      ) : null}
    </SettingsPanelShell>
  )
}

export { StoragePanel }
