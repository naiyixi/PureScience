import { useLanguage, type TranslationKey } from '@/i18n'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  CircleX,
  Copy,
  Download,
  Info,
  Loader2,
  MessagesSquare,
  Pencil,
  Plus,
  Search,
  Store,
  Trash2,
  Upload
} from 'lucide-react'
import { AlertDialog } from 'radix-ui'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  dialogDescriptionClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { specialistDiagnosticCopy } from '@/lib/specialist-diagnostics'
import { resolveCustomizeProjectId } from '@/lib/last-opened-project'
import { SettingsToggle } from './SettingsLayout'
import { useNavigationStore } from '@/stores/navigation-store'
import { useProjectStore } from '@/stores/project-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useSpecialistStore } from '@/stores/specialist-store'
import { useCatalogTagsStore } from '@/stores/catalog-tags-store'
import { CatalogFavoriteButton } from '@/components/catalog/CatalogFavoriteButton'
import { CatalogTagEditor } from '@/components/catalog/CatalogTagEditor'
import { CatalogFilterChips } from '@/components/catalog/CatalogFilterChips'
import { SpecialistMarketplace, type SpecialistMarketplaceView } from './SpecialistMarketplace'
import type { CreateSpecialistInput } from '../../../../shared/specialist'
import type { SkillSource } from '../../../../shared/settings'
import { specialistPackageReportFromPreview } from '../../../../shared/specialist-package'
import type {
  SpecialistDeletePreview,
  SpecialistDeleteResult
} from '../../../../shared/specialist-package'
import { SpecialistEditor } from './SpecialistEditor'
import { SpecialistAvatar } from './specialist-avatar'
import { copyText } from '@/lib/copy-text'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'

// Sub-view for the Specialists panel (parallels SkillsView).
export type SpecialistsView =
  | { kind: 'list' }
  | { kind: 'create'; draft?: CreateSpecialistInput }
  | { kind: 'edit'; id: string }
  | { kind: 'export'; id: string }
  | { kind: 'import' }
  | { kind: 'builtin'; id: string }
  | SpecialistMarketplaceView

type CategoryFilter = 'all' | 'custom' | 'marketplace' | 'builtin'

const FILTER_LABELS: Record<CategoryFilter, TranslationKey> = {
  all: 'settings.all',
  custom: 'settings.customFilter',
  marketplace: 'settings.marketplaceFilter',
  builtin: 'settings.builtinFilter'
}

const SKILL_SOURCE_LABELS: Record<SkillSource, TranslationKey> = {
  featured: 'settings.featuredFilter',
  imported: 'settings.importedFilter',
  personal: 'settings.personalFilter'
}

const formatBytes = (value: number): string =>
  value >= 1024 * 1024
    ? `${Number((value / (1024 * 1024)).toFixed(1))} MB`
    : `${Number((value / 1024).toFixed(1))} KB`

// User-facing presentation of package diagnostics (see lib/specialist-diagnostics.ts).
// Severity is distinguished by icon shape, color and grouping, not by color alone.
const SEVERITY_GROUPS = [
  { severity: 'error', label: 'settings.blockingErrors' },
  { severity: 'warning', label: 'settings.warnings' },
  { severity: 'info', label: 'settings.information' }
] as const satisfies ReadonlyArray<{
  severity: 'error' | 'warning' | 'info'
  label: TranslationKey
}>

const SEVERITY_ICON = {
  error: CircleX,
  warning: AlertTriangle,
  info: Info
} as const

const SEVERITY_CLASSES = {
  error: 'border-red-200 bg-red-50 text-red-800',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  info: 'border-blue-200 bg-blue-50 text-blue-800'
} as const

type SpecialistsPanelProps = {
  view: SpecialistsView
  onNavigate: (view: SpecialistsView) => void
}

const SpecialistsPanel = ({ view, onNavigate }: SpecialistsPanelProps): React.JSX.Element => {
  const { t } = useLanguage()
  const items = useSpecialistStore((s) => s.items)
  const isLoaded = useSpecialistStore((s) => s.isLoaded)
  const load = useSpecialistStore((s) => s.load)
  const setEnabled = useSpecialistStore((s) => s.setEnabled)
  const createSpecialist = useSpecialistStore((s) => s.create)
  const updateSpecialist = useSpecialistStore((s) => s.update)
  const previewSpecialistDelete = useSpecialistStore((s) => s.previewDelete)
  const deleteSpecialist = useSpecialistStore((s) => s.delete)
  const duplicateSpecialist = useSpecialistStore((s) => s.duplicate)
  const packagePreview = useSpecialistStore((s) => s.packagePreview)
  const selectPackage = useSpecialistStore((s) => s.selectPackage)
  const installPackage = useSpecialistStore((s) => s.installPackage)
  const cancelPackage = useSpecialistStore((s) => s.cancelPackage)
  // E3: the plugin creator reads a public repository and keeps what it read under a token.
  const pluginSourceCandidate = useSpecialistStore((s) => s.pluginSourceCandidate)
  const previewPluginSource = useSpecialistStore((s) => s.previewPluginSource)
  const clearPluginSource = useSpecialistStore((s) => s.clearPluginSource)
  const deployPluginSource = useSpecialistStore((s) => s.deployPluginSource)
  const runPluginSourceOnce = useSpecialistStore((s) => s.runPluginSourceOnce)
  const pluginOperation = useSpecialistStore((s) => s.pluginOperation)
  // E3-2 follow-up: what is deployed, and removing one of them.
  const pluginCatalog = useSpecialistStore((s) => s.pluginCatalog)
  const loadPluginCatalog = useSpecialistStore((s) => s.loadPluginCatalog)
  const removeDeployedPlugin = useSpecialistStore((s) => s.removeDeployedPlugin)
  const pluginRemoval = useSpecialistStore((s) => s.pluginRemoval)
  const clearPluginRemoval = useSpecialistStore((s) => s.clearPluginRemoval)
  // The catalogue is a desktop-only channel (like the deployment it reads): a Web gateway has no such
  // method, so the block is not rendered there at all rather than shown with a claim it cannot verify.
  const pluginCatalogAvailable = typeof window.api?.specialist?.pluginCatalog === 'function'
  const exportPreview = useSpecialistStore((s) => s.exportPreview)
  const previewExport = useSpecialistStore((s) => s.previewExport)
  const exportSpecialist = useSpecialistStore((s) => s.exportSpecialist)
  const clearExport = useSpecialistStore((s) => s.clearExport)
  // Live project catalog drives the `Chat with agent` entry's enabled state and routing. The stored
  // last-opened reference is re-validated against this list before navigating.
  const projects = useProjectStore((s) => s.projects)
  const [filter, setFilter] = useState<CategoryFilter>('all')
  const [query, setQuery] = useState('')
  const [showFavorites, setShowFavorites] = useState(false)
  const [activeTags, setActiveTags] = useState<string[]>([])
  const catalogEntries = useCatalogTagsStore((state) => state.entries)
  const [deletingItem, setDeletingItem] = useState<{
    id: string
    revision: number
    name: string
    preview: SpecialistDeletePreview
  } | null>(null)
  const [deleteSkillIds, setDeleteSkillIds] = useState<Set<string>>(new Set())
  const [deleteError, setDeleteError] = useState<string | undefined>()
  const [templateSaving, setTemplateSaving] = useState(false)
  const [templateSaved, setTemplateSaved] = useState(false)
  const [templateSaveError, setTemplateSaveError] = useState<string | undefined>()
  const [packageBusy, setPackageBusy] = useState(false)
  const [pluginSourceRef, setPluginSourceRef] = useState('')
  const [pluginSourceBusy, setPluginSourceBusy] = useState(false)
  const [pluginOperationConfirmed, setPluginOperationConfirmed] = useState(false)
  const [pluginOperationBusy, setPluginOperationBusy] = useState(false)
  const [pluginRemovalConfirmed, setPluginRemovalConfirmed] = useState(false)
  const [pluginCatalogBusy, setPluginCatalogBusy] = useState(false)
  const [packageErrorCode, setPackageErrorCode] = useState<string | undefined>()
  const [overwriteConfirmationOpen, setOverwriteConfirmationOpen] = useState(false)
  const focusRestoreOverwrite = useDialogFocusRestore(overwriteConfirmationOpen)
  const focusRestoreDelete = useDialogFocusRestore(deletingItem !== null)
  const [reportStatus, setReportStatus] = useState<string | undefined>()
  const [includedExportSkillIds, setIncludedExportSkillIds] = useState<string[]>([])
  const [exportBusy, setExportBusy] = useState(false)
  const [exportSaved, setExportSaved] = useState(false)
  const [exportError, setExportError] = useState<string | undefined>()
  // Specialist currently exporting from the list row (direct export bypasses the chooser).
  const [exportingId, setExportingId] = useState<string | null>(null)

  // Memoised so visibleCustomItems' memo can reference a stable value.
  const customItems = useMemo(() => items.filter((i) => i.kind === 'custom'), [items])
  const builtinItems = useMemo(() => items.filter((i) => i.kind === 'builtin'), [items])

  useEffect(() => {
    void load()

    // Subscribe to catalog-changed push events so the list stays in sync.
    if (typeof window.api?.specialist?.onCatalogChanged !== 'function') return
    const unsub = window.api.specialist.onCatalogChanged(() => void load())
    return unsub
  }, [load])

  // The catalogue is read when the import view opens, so the list reflects the disk rather than the last
  // time this panel happened to be open. The removal notice is cleared with it: a "removed X" line left
  // over from a previous visit would read as if it had just happened.
  useEffect(() => {
    if (view.kind !== 'import') return
    clearPluginRemoval()
    void loadPluginCatalog()
  }, [clearPluginRemoval, loadPluginCatalog, view])

  useEffect(() => {
    if (view.kind !== 'export') return
    let active = true
    void previewExport(view.id)
      .then((preview) => {
        if (!active) return
        setIncludedExportSkillIds(
          preview.skills.filter((skill) => skill.selected).map((skill) => skill.id)
        )
      })
      .catch(() => {
        if (active) setExportError(t('settings.couldNotPreviewSpecialistExport'))
      })
    return () => {
      active = false
    }
  }, [previewExport, view]) // eslint-disable-line react-hooks/exhaustive-deps -- t is a stable module-level singleton; effect intentionally re-runs only on [previewExport, view]

  // Direct export from the list action menu: silently preview with the approved default selection
  // (builtin + owned Skills), then open the native save dialog. The chooser page is skipped unless
  // the export is blocked — then it opens automatically so the diagnostics and Skills stay visible.
  const runDirectExport = async (id: string): Promise<void> => {
    if (exportingId) return
    setExportingId(id)
    setExportSaved(false)
    setExportError(undefined)
    try {
      const preview = await previewExport(id)
      const includedSkillIds = preview.skills
        .filter((skill) => skill.selected)
        .map((skill) => skill.id)
      if (!preview.canExport) {
        onNavigate({ kind: 'export', id })
        return
      }
      const result = await exportSpecialist(preview, includedSkillIds)
      if (result.saved) {
        setExportSaved(true)
        onNavigate({ kind: 'export', id })
      } else {
        // Native save dialog cancelled — stay on the list with no feedback.
        clearExport()
      }
    } catch {
      setExportError(t('settings.couldNotSaveSpecialistExport'))
      onNavigate({ kind: 'export', id })
    } finally {
      setExportingId(null)
    }
  }

  // Keep runnable builtins distinct from the Reviewer placeholder even though Settings groups both
  // under Built-in. Only runnable builtins enter the Session picker.
  const reviewerItems = items.filter((i) => i.kind === 'reviewer')
  // Shared catalog tags/favorites predicate used by both specialist lists.
  const matchesCatalogFilter = useCallback(
    (resourceId: string): boolean => {
      const entry = catalogEntries[resourceId]
      if (showFavorites && !entry?.favorite) return false
      if (activeTags.length > 0) {
        const tags = entry?.tags ?? []
        if (!activeTags.every((tag) => tags.includes(tag))) return false
      }
      return true
    },
    [activeTags, catalogEntries, showFavorites]
  )

  const visibleBuiltinItems = useMemo(() => {
    if (filter === 'custom' || filter === 'marketplace') return []
    const term = query.trim().toLowerCase()
    return builtinItems.filter((item) => {
      if (!matchesCatalogFilter(`specialist:${item.id}`)) return false
      if (!term) return true
      return (
        (item.displayName ?? item.name).toLowerCase().includes(term) ||
        item.name.toLowerCase().includes(term) ||
        item.description.toLowerCase().includes(term)
      )
    })
  }, [builtinItems, filter, query, matchesCatalogFilter])
  const visibleCustomItems = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (filter === 'builtin') return []
    const source =
      filter === 'marketplace'
        ? customItems.filter((i) => i.kind === 'custom' && i.origin === 'marketplace')
        : customItems
    return source.filter((item) => {
      if (!matchesCatalogFilter(`specialist:${item.id}`)) return false
      if (!term) return true
      return (
        (item.displayName ?? item.name).toLowerCase().includes(term) ||
        item.name.toLowerCase().includes(term) ||
        item.description.toLowerCase().includes(term)
      )
    })
  }, [customItems, filter, query, matchesCatalogFilter])
  const visibleReviewerItems = useMemo(() => {
    if (filter === 'custom') return []
    const term = query.trim().toLowerCase()
    if (!term || t('settings.reviewerUsedByAutoReview').includes(term)) return reviewerItems
    return []
  }, [filter, query, reviewerItems, t])

  // Built-in Skills are app-managed and never participate in Specialist deletion. Keep this
  // renderer-side filter as a defensive boundary even though the main-side preview omits them.
  const visibleDeleteSkills = deletingItem?.preview.skills.filter(
    (skill) => skill.source !== 'featured'
  )

  // Resolves the valid last-opened project (or the newest-existing fallback) against the live catalog.
  // Undefined means zero projects and the entry is disabled with explanatory help text.
  const chatProjectId = useMemo(
    () => resolveCustomizeProjectId(projects.filter((project) => project.archivedAt === undefined)),
    [projects]
  )

  // Navigation/prefill intent only: closes Settings and opens the resolved project's New Conversation
  // draft carrying a `/customize` prefill. Does not send, create a session, bind a Specialist, or imply
  // mutation approval. Final activation against the real Featured Skill is owned by issue 08.
  const startChatWithAgent = (): void => {
    if (!chatProjectId) return
    useSettingsStore.getState().closeSettings()
    useNavigationStore.getState().startCustomizeConversation(chatProjectId)
  }

  const downloadTemplate = (): void => {
    void (async () => {
      setTemplateSaving(true)
      setTemplateSaveError(undefined)
      try {
        if (typeof window.api?.specialist?.exportContributionTemplate !== 'function') {
          setTemplateSaveError(t('settings.contributionTemplatesDesktopOnly'))
          return
        }
        const result = await window.api.specialist.exportContributionTemplate()
        if (result?.saved) setTemplateSaved(true)
      } catch {
        setTemplateSaveError(t('settings.couldNotSaveContributionTemplate'))
      } finally {
        setTemplateSaving(false)
      }
    })()
  }

  if (view.kind === 'import' && templateSaved) {
    return (
      <div data-slot="settings-panel" className="p-5">
        <div className="mb-5 flex items-start justify-between gap-4 border-b border-border pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">
              {t('settings.importZip')}
            </p>
            <h2 className="mt-1 text-xl font-semibold">{t('settings.importSpecialist')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{t('specialist.chooseZipHint')}</p>
          </div>
          <Button type="button" variant="outline" onClick={() => onNavigate({ kind: 'list' })}>
            {t('common.back')}
          </Button>
        </div>
        <div className="rounded-xl border border-border px-6 py-10 text-center" role="status">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-success-000/10 text-success-000">
            ✓
          </div>
          <h3 className="mt-4 text-lg font-semibold">{t('settings.templateSaved')}</h3>
          <p className="mt-2 text-sm text-muted-foreground">{t('settings.templateZipReady')}</p>
          <Button type="button" className="mt-5" onClick={() => setTemplateSaved(false)}>
            {t('settings.done')}
          </Button>
        </div>
      </div>
    )
  }

  if (view.kind === 'create') {
    return (
      <SpecialistEditor
        existingNames={customItems.map((item) => item.name)}
        initialInput={view.draft}
        onCancel={() => onNavigate({ kind: 'list' })}
        onSave={async (input: CreateSpecialistInput) => {
          await createSpecialist(input)
          onNavigate({ kind: 'list' })
        }}
      />
    )
  }

  if (view.kind === 'export') {
    if (exportSaved && exportPreview) {
      return (
        <div data-slot="settings-panel" className="p-5">
          <div className="rounded-xl border border-border px-6 py-10 text-center" role="status">
            <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-success-000/10 text-success-000">
              ✓
            </div>
            <h2 className="mt-4 text-lg font-semibold">{t('settings.exportComplete')}</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              {t('settings.exportSavedNoLocation').replace('{name}', exportPreview.fileName)}
            </p>
            <Button
              type="button"
              className="mt-5"
              onClick={() => {
                clearExport()
                onNavigate({ kind: 'list' })
              }}
            >
              {t('settings.done')}
            </Button>
          </div>
        </div>
      )
    }
    return (
      <div data-slot="settings-panel" className="p-5">
        <div className="mb-5 flex items-start justify-between gap-4 border-b border-border pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">
              {t('settings.exportZip')}
            </p>
            <h2 className="mt-1 text-xl font-semibold">
              {exportPreview ? t('settings.chooseSkillsToInclude') : t('settings.preparingExport')}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t('settings.builtinSkillsSelectedDefault')}
              discovered automatically on import; Connector IDs are carried as selected references.
            </p>
          </div>
          <span
            role="status"
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${
              exportPreview?.canExport
                ? 'bg-success-000/10 text-success-000'
                : exportPreview
                  ? 'bg-danger-000/10 text-danger-000'
                  : 'bg-muted text-muted-foreground'
            }`}
          >
            {exportPreview?.canExport
              ? `✓ ${t('common.ready')}`
              : exportPreview
                ? `× ${t('common.blocked')}`
                : t('common.checking')}
          </span>
        </div>
        {exportError ? (
          <div
            className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm"
            role="alert"
          >
            {exportError}
          </div>
        ) : null}
        {exportPreview ? (
          <div className="flex flex-col gap-4">
            {exportPreview.diagnostics.map((diagnostic) => (
              <div
                key={diagnostic.code}
                role={diagnostic.severity === 'error' ? 'alert' : 'status'}
                className="rounded-lg border border-border p-3 text-sm"
              >
                <strong>{diagnostic.code}</strong>
                <p className="text-muted-foreground">{diagnostic.message}</p>
              </div>
            ))}
            <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {exportPreview.skills.map((skill) => {
                const checked = includedExportSkillIds.includes(skill.id)
                return (
                  <label key={skill.id} className="flex items-center gap-3 p-3 text-sm">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!skill.selectable}
                      onChange={(event) =>
                        setIncludedExportSkillIds((current) =>
                          event.target.checked
                            ? [...new Set([...current, skill.id])]
                            : current.filter((id) => id !== skill.id)
                        )
                      }
                    />
                    <span className="min-w-0 flex-1">
                      <strong className="block">{skill.id}</strong>
                      <span className="text-xs text-muted-foreground">
                        {skill.kind === 'builtin'
                          ? 'Builtin Skill · bundled by default; the original ID is preserved.'
                          : skill.kind === 'owned'
                            ? `Owned Skill · v${skill.version} · bundled by default.`
                            : `Installed Skill · v${skill.version} · include it to bundle a copy.`}
                      </span>
                    </span>
                    <span className="text-xs capitalize text-muted-foreground">{skill.kind}</span>
                  </label>
                )
              })}
            </div>
            <div className="rounded-lg border border-border p-3 text-sm" role="status">
              <strong className="block">{t('settings.whatPackageCarries')}</strong>
              <p className="text-muted-foreground">
                {t('settings.onlyCheckedSkillsBundled')}
                full access can only be chosen later in the configuration page.
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                Connectors:{' '}
                {exportPreview.connectorIds.length
                  ? exportPreview.connectorIds.join(', ')
                  : t('settings.noneSelected')}
              </p>
            </div>
            <div className="flex justify-between gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  clearExport()
                  onNavigate({ kind: 'list' })
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                disabled={!exportPreview.canExport || exportBusy}
                onClick={() => {
                  setExportBusy(true)
                  setExportError(undefined)
                  void exportSpecialist(exportPreview, includedExportSkillIds)
                    .then((result) => {
                      if (result.saved) setExportSaved(true)
                    })
                    .catch(() => setExportError(t('settings.couldNotSaveSpecialistExport')))
                    .finally(() => setExportBusy(false))
                }}
              >
                {exportBusy ? t('settings.saving') : t('settings.exportZip')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    )
  }

  if (view.kind === 'edit') {
    // Reuse the existing editor for both ordinary edits and the setup that follows an import.
    const specialist = customItems.find((item) => item.kind === 'custom' && item.id === view.id)
    if (specialist && specialist.kind === 'custom') {
      return (
        <SpecialistEditor
          key={specialist.id}
          editSpecialist={specialist}
          existingNames={customItems.filter((item) => item.id !== view.id).map((item) => item.name)}
          onCancel={() => onNavigate({ kind: 'list' })}
          onSave={async () => onNavigate({ kind: 'list' })}
          onSaveEdit={async (input) => {
            await updateSpecialist(input)
            onNavigate({ kind: 'list' })
          }}
          onReload={async () => {
            // Load the fresh list and read the result from the store directly —
            // not from the render closure, which captured the pre-load items.
            await load()
            const refreshed = useSpecialistStore
              .getState()
              .items.find((item) => item.kind === 'custom' && item.id === view.id)
            if (refreshed && refreshed.kind === 'custom') return refreshed
            return undefined
          }}
        />
      )
    }
    // Profile no longer exists (deleted/stale) — fall through to the list.
  }

  if (view.kind === 'import') {
    const summary = packagePreview?.summary
    const blocking = packagePreview?.diagnostics.some((item) => item.severity === 'error') ?? false
    const diagnosticsBySeverity = packagePreview
      ? {
          error: packagePreview.diagnostics.filter((item) => item.severity === 'error'),
          warning: packagePreview.diagnostics.filter((item) => item.severity === 'warning'),
          info: packagePreview.diagnostics.filter((item) => item.severity === 'info')
        }
      : { error: [], warning: [], info: [] }
    return (
      <div data-slot="settings-panel" className="p-5">
        <div className="mb-5 flex items-start justify-between gap-4 border-b border-border pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">
              {packagePreview ? t('settings.importZipPreview') : t('settings.importZip')}
            </p>
            <h2 className="mt-1 text-xl font-semibold">
              {packagePreview
                ? packagePreview.installable
                  ? t('settings.readyToContinue')
                  : t('settings.cannotContinue')
                : t('settings.importSpecialistPackage')}
              {packagePreview ? (
                <span
                  role="status"
                  className={`ml-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${
                    packagePreview.installable
                      ? 'bg-success-000/10 text-success-000'
                      : 'bg-danger-000/10 text-danger-000'
                  }`}
                >
                  {packagePreview.installable
                    ? `✓ ${t('common.installable')}`
                    : `× ${t('common.notInstallable')}`}
                </span>
              ) : null}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {packagePreview
                ? t('settings.reviewPackageSummary')
                : t('settings.chooseOneZipSpecialist')}
            </p>
          </div>
          <Button type="button" variant="outline" onClick={() => onNavigate({ kind: 'list' })}>
            {t('common.back')}
          </Button>
        </div>

        {!packagePreview ? (
          <div className="rounded-xl border border-border p-6 text-center">
            <Upload className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
            <h3 className="mt-3 text-sm font-semibold">{t('settings.selectSpecialistZip')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t('settings.packageParsedBeforeSave')}
            </p>
            <p className="mt-4 text-xs text-muted-foreground">{t('settings.zipLimits')}</p>
            <p className="mx-auto mt-2 max-w-xl text-xs text-muted-foreground">
              {t('settings.zipContainsHint')}
            </p>
            <div className="mt-5 flex justify-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={templateSaving}
                onClick={downloadTemplate}
              >
                <Download data-icon="inline-start" aria-hidden="true" />
                {templateSaving ? t('settings.savingTemplate') : t('settings.downloadTemplate')}
              </Button>
              <Button
                type="button"
                disabled={packageBusy}
                onClick={() => {
                  setPackageBusy(true)
                  void selectPackage().finally(() => setPackageBusy(false))
                }}
              >
                {t('specialist.chooseZip')}
              </Button>
            </div>
            {/* E3: a third-party public repository, read and checked before anything could be deployed.
                The reference is the caller's, the verdict is the app's: a refusal names its reason. */}
            <div className="mt-4 space-y-2">
              <p className="text-sm text-text-300">{t('specialist.pluginSourceTitle')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  aria-label={t('specialist.pluginSourceTitle')}
                  className="min-w-[16rem] flex-1 rounded border border-border-300 bg-bg-100 px-2 py-1 text-sm text-text-000"
                  placeholder={t('specialist.pluginSourcePlaceholder')}
                  value={pluginSourceRef}
                  onChange={(event) => setPluginSourceRef(event.target.value)}
                />
                <Button
                  type="button"
                  disabled={pluginSourceBusy || pluginSourceRef.trim() === ''}
                  onClick={() => {
                    setPluginSourceBusy(true)
                    void previewPluginSource(pluginSourceRef).finally(() =>
                      setPluginSourceBusy(false)
                    )
                  }}
                >
                  {t('specialist.pluginSourcePreview')}
                </Button>
                {pluginSourceCandidate ? (
                  <Button type="button" variant="ghost" onClick={() => void clearPluginSource()}>
                    {t('specialist.pluginSourceCancel')}
                  </Button>
                ) : null}
              </div>
              {pluginSourceCandidate ? (
                <p className="text-sm text-text-300" data-testid="specialist-plugin-source-result">
                  {pluginSourceCandidate.state === 'available'
                    ? t('specialist.pluginSourceResult', {
                        runtime: pluginSourceCandidate.manifest.runtime.kind,
                        tools: pluginSourceCandidate.manifest.tools.length,
                        bytes: pluginSourceCandidate.fetched.bytes,
                        sha256: pluginSourceCandidate.fetched.sha256.slice(0, 12)
                      })
                    : t('specialist.pluginSourceRefused', {
                        reason: pluginSourceCandidate.reason,
                        detail:
                          pluginSourceCandidate.detail ??
                          (pluginSourceCandidate.issues ?? []).join('; ')
                      })}
                </p>
              ) : null}
              {pluginSourceCandidate?.state === 'available' ? (
                <div className="space-y-2 pt-2">
                  <label className="flex items-start gap-2 text-sm text-text-300">
                    <input
                      type="checkbox"
                      data-testid="specialist-plugin-operation-confirm"
                      checked={pluginOperationConfirmed}
                      onChange={(event) => setPluginOperationConfirmed(event.target.checked)}
                    />
                    {t('specialist.pluginOperationConfirm')}
                  </label>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      data-testid="specialist-plugin-deploy"
                      disabled={!pluginOperationConfirmed || pluginOperationBusy}
                      onClick={() => {
                        setPluginOperationBusy(true)
                        void deployPluginSource(pluginSourceCandidate.candidateToken, true).finally(
                          () => setPluginOperationBusy(false)
                        )
                      }}
                    >
                      {t('specialist.pluginDeploy')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      data-testid="specialist-plugin-run-once"
                      disabled={!pluginOperationConfirmed || pluginOperationBusy}
                      onClick={() => {
                        setPluginOperationBusy(true)
                        void runPluginSourceOnce(
                          pluginSourceCandidate.candidateToken,
                          true
                        ).finally(() => setPluginOperationBusy(false))
                      }}
                    >
                      {t('specialist.pluginRunOnce')}
                    </Button>
                  </div>
                  {pluginOperation ? (
                    <div
                      className="space-y-2 text-sm text-text-300"
                      data-testid="specialist-plugin-operation-result"
                    >
                      {pluginOperation.state === 'deployed' ? (
                        <p>
                          {t('specialist.pluginDeployed', {
                            plugin: pluginOperation.pluginId,
                            count: pluginOperation.entries.length,
                            directory: pluginOperation.directory
                          })}
                        </p>
                      ) : null}
                      {pluginOperation.state === 'ran' ? (
                        <>
                          <p>
                            {pluginOperation.timedOut
                              ? t('specialist.pluginRanTimedOut', {
                                  command: pluginOperation.command,
                                  duration: pluginOperation.durationMs
                                })
                              : t('specialist.pluginRan', {
                                  command: pluginOperation.command,
                                  exitCode:
                                    pluginOperation.exitCode === null
                                      ? '—'
                                      : String(pluginOperation.exitCode),
                                  duration: pluginOperation.durationMs
                                })}
                          </p>
                          <p>{t('specialist.pluginRunOutput')}</p>
                          <pre className="max-h-40 overflow-auto rounded bg-surface-100 p-2 text-xs">
                            {pluginOperation.stdout}
                          </pre>
                        </>
                      ) : null}
                      {pluginOperation.state === 'refused' ? (
                        <p>
                          {t('specialist.pluginSourceRefused', {
                            reason: pluginOperation.reason,
                            detail: pluginOperation.detail
                          })}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
            {/* E3-2 follow-up: what is actually deployed, and removing one of them. Two things this block
                refuses to do: a row whose record cannot be read is SHOWN saying so (a silent skip would
                read as "nothing there"), and the Remove button is rendered only for rows the removal gate
                can succeed on — a control that can only ever be refused is not an entry.

                The whole block is desktop-only, like the deployment it reads: on a Web gateway the channel
                does not exist, and an empty list there would be a claim this surface is in no position to
                make ("Nothing is deployed yet." about a directory it cannot read). */}
            {pluginCatalogAvailable ? (
              <div className="mt-4 space-y-2" data-testid="specialist-plugin-catalog">
                <p className="text-sm text-text-300">{t('specialist.pluginCatalogTitle')}</p>
                {pluginCatalog === undefined ? null : pluginCatalog.length === 0 ? (
                  <p
                    className="text-sm text-text-300"
                    data-testid="specialist-plugin-catalog-empty"
                  >
                    {t('specialist.pluginCatalogEmpty')}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {pluginCatalog.map((row) => (
                      <li
                        key={row.pluginId}
                        className="rounded border border-border-300 p-2 text-sm text-text-300"
                      >
                        {row.state === 'deployed' ? (
                          <div className="space-y-1">
                            <p data-testid="specialist-plugin-catalog-row">
                              {t('specialist.pluginCatalogRow', {
                                plugin: row.pluginId,
                                count: row.entries.length,
                                bytes: row.onDiskBytes
                              })}
                            </p>
                            <p className="text-xs">
                              {row.deployedAt === undefined
                                ? t('specialist.pluginCatalogNoDate')
                                : t('specialist.pluginCatalogDeployedAt', { at: row.deployedAt })}
                            </p>
                            <ul className="space-y-0.5 text-xs">
                              {row.entries.map((entry) => (
                                <li key={entry.entry}>
                                  {t('specialist.pluginCatalogEntry', {
                                    entry: entry.entry,
                                    bytes: entry.bytes,
                                    sha256: entry.sha256.slice(0, 12)
                                  })}
                                </li>
                              ))}
                            </ul>
                            <Button
                              type="button"
                              variant="ghost"
                              data-testid="specialist-plugin-remove"
                              disabled={!pluginRemovalConfirmed || pluginCatalogBusy}
                              onClick={() => {
                                setPluginCatalogBusy(true)
                                // The flag is the state the control was gated on, not a literal: if this
                                // button were ever enabled some other way, the request would still carry
                                // whatever the reader actually confirmed.
                                void removeDeployedPlugin(
                                  row.pluginId,
                                  pluginRemovalConfirmed
                                ).finally(() => {
                                  setPluginCatalogBusy(false)
                                  // One confirmation, one removal: acting again means confirming
                                  // again, so a second click cannot inherit the first one's answer.
                                  setPluginRemovalConfirmed(false)
                                })
                              }}
                            >
                              {t('specialist.pluginCatalogRemove', { plugin: row.pluginId })}
                            </Button>
                          </div>
                        ) : row.state === 'record-missing' ? (
                          <p data-testid="specialist-plugin-catalog-row">
                            {t('specialist.pluginCatalogRecordMissing', { plugin: row.pluginId })}
                          </p>
                        ) : (
                          <p data-testid="specialist-plugin-catalog-row">
                            {t('specialist.pluginCatalogRecordUnreadable', {
                              plugin: row.pluginId,
                              detail: row.detail
                            })}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {pluginCatalog?.some((row) => row.state === 'deployed') ? (
                  <label className="flex items-start gap-2 text-sm text-text-300">
                    <input
                      type="checkbox"
                      data-testid="specialist-plugin-removal-confirm"
                      checked={pluginRemovalConfirmed}
                      onChange={(event) => setPluginRemovalConfirmed(event.target.checked)}
                    />
                    {t('specialist.pluginCatalogRemoveConfirm')}
                  </label>
                ) : null}
                {pluginRemoval ? (
                  <p
                    className="text-sm text-text-300"
                    data-testid="specialist-plugin-removal-result"
                  >
                    {pluginRemoval.state === 'removed'
                      ? t('specialist.pluginCatalogRemoved', {
                          plugin: pluginRemoval.pluginId,
                          bytes: pluginRemoval.freedBytes
                        })
                      : pluginRemoval.state === 'absent'
                        ? t('specialist.pluginCatalogNotRemoved', {
                            plugin: pluginRemoval.pluginId
                          })
                        : t('specialist.pluginCatalogRefused', {
                            reason: pluginRemoval.reason,
                            detail: pluginRemoval.detail
                          })}
                  </p>
                ) : null}
              </div>
            ) : null}
            {templateSaveError ? (
              <p
                role="alert"
                className="mt-4 rounded-lg border border-danger-000/30 bg-danger-000/10 p-3 text-sm text-danger-000"
              >
                {templateSaveError}
              </p>
            ) : null}
          </div>
        ) : (
          <section
            // A step inside the panel's own flow, not an overlay: claiming modality here would promise
            // Escape, a focus trap and focus restore that this markup does not own.
            role="region"
            aria-label={t('settings.specialistZipPreview')}
            className="space-y-4"
          >
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-border p-4 text-sm">
              <div>
                <span className="block text-xs text-muted-foreground">
                  {t('settings.specialist')}
                </span>
                {summary?.name ?? t('settings.unknown')}
              </div>
              <div>
                <span className="block text-xs text-muted-foreground">
                  {t('settings.immutableId')}
                </span>
                {summary?.id ?? t('settings.unknown')}
              </div>
              <div>
                <span className="block text-xs text-muted-foreground">
                  {t('settings.packageVersion')}
                </span>
                {summary?.version ?? t('settings.unknown')}
              </div>
            </div>

            <section className="rounded-xl border border-border p-4">
              <h3 className="text-sm font-semibold">{t('settings.skills')}</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {summary?.bundledSkillIds.length
                  ? `Bundled: ${summary.bundledSkillIds.join(', ')}`
                  : t('settings.noBundledSkills')}
              </p>
              {summary?.skills?.length ? (
                <div className="mt-3 space-y-2">
                  {summary.skills.map((skill) => (
                    <details key={skill.id} className="rounded-lg border border-border px-3 py-2">
                      <summary className="cursor-pointer text-xs font-medium">
                        {skill.id} · {skill.version} ·{' '}
                        {skill.disposition
                          .split('-')
                          .map((part, index) =>
                            index === 0 ? `${part[0]?.toUpperCase()}${part.slice(1)}` : part
                          )
                          .join(' ')}
                      </summary>
                      {skill.reason ? (
                        <p className="mt-2 text-xs text-muted-foreground">{skill.reason}</p>
                      ) : null}
                      <ul className="mt-2 list-inside list-disc text-xs text-muted-foreground">
                        {skill.files.map((file) => (
                          <li key={file}>{file}</li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>
              ) : null}
            </section>

            {packagePreview.archive ? (
              <section className="rounded-xl border border-border p-4">
                <h3 className="text-sm font-semibold">{t('settings.archiveLimits')}</h3>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{t('specialist.compressed')}</dt>
                    <dd>
                      {formatBytes(packagePreview.archive.compressedBytes)} /{' '}
                      {formatBytes(packagePreview.archive.limits.compressedBytes)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t('specialist.uncompressed')}</dt>
                    <dd>
                      {formatBytes(packagePreview.archive.uncompressedBytes ?? 0)} /{' '}
                      {formatBytes(packagePreview.archive.limits.uncompressedBytes)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t('common.files')}</dt>
                    <dd>
                      {packagePreview.archive.fileCount ?? 0} /{' '}
                      {packagePreview.archive.limits.fileCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t('settings.specialistPerFile')}</dt>
                    <dd>
                      {t('common.upTo', {
                        value: formatBytes(packagePreview.archive.limits.fileBytes)
                      })}
                    </dd>
                  </div>
                </dl>
              </section>
            ) : null}

            <section className="rounded-xl border border-border p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t('specialist.diagnostics')}</h3>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const json = JSON.stringify(
                        specialistPackageReportFromPreview(packagePreview),
                        null,
                        2
                      )
                      void copyText(json).then(
                        () => setReportStatus(t('settings.reportCopied')),
                        () => setReportStatus(t('settings.couldNotCopyReport'))
                      )
                    }}
                  >
                    <Copy data-icon="inline-start" aria-hidden="true" />
                    {t('settings.specialistCopyReport')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void window.api.specialist
                        .savePackageReport({ candidateToken: packagePreview.candidateToken })
                        .then((result) =>
                          setReportStatus(result.saved ? t('settings.reportSaved') : undefined)
                        )
                        .catch(() => setReportStatus(t('settings.couldNotSaveReport')))
                    }}
                  >
                    <Download data-icon="inline-start" aria-hidden="true" />
                    {t('specialist.downloadJson')}
                  </Button>
                </div>
              </div>
              {packagePreview.diagnostics.length ? (
                <div className="mt-3 max-h-64 space-y-4 overflow-y-auto pr-2" tabIndex={0}>
                  {SEVERITY_GROUPS.map((group) => {
                    const items = diagnosticsBySeverity[group.severity]
                    if (!items.length) return null
                    return (
                      <div key={group.severity}>
                        <h4 className="text-xs font-semibold">
                          {t(group.label)} ({items.length})
                        </h4>
                        <ul className="mt-1 space-y-2">
                          {items.map((diagnostic, index) => {
                            const copy = specialistDiagnosticCopy(diagnostic)
                            const SeverityIcon = SEVERITY_ICON[group.severity]
                            return (
                              <li
                                key={`${diagnostic.code}-${index}`}
                                role={group.severity === 'error' ? 'alert' : 'status'}
                                className={`flex gap-2 rounded-md border p-2 text-xs ${SEVERITY_CLASSES[group.severity]}`}
                              >
                                <SeverityIcon
                                  className="mt-0.5 size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                                <div className="min-w-0">
                                  <strong className="block">{copy.title}</strong>
                                  <span className="block opacity-80">{copy.body}</span>
                                  {diagnostic.path || diagnostic.relatedId ? (
                                    <span className="mt-0.5 block font-mono text-[10px] opacity-60">
                                      {diagnostic.path}
                                      {diagnostic.path && diagnostic.relatedId ? ' · ' : ''}
                                      {diagnostic.relatedId ? `ID: ${diagnostic.relatedId}` : ''}
                                    </span>
                                  ) : null}
                                </div>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div
                  role="status"
                  className="mt-3 flex gap-2 rounded-md border border-green-200 bg-green-50 p-2 text-xs text-green-800"
                >
                  <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <div>
                    <strong className="block">{t('settings.specialistValidationPassed')}</strong>
                    <span className="opacity-80">
                      {t('settings.specialistInstallAfterConfirmation')}
                    </span>
                  </div>
                </div>
              )}
              {reportStatus ? (
                <p role="status" className="mt-2 text-xs text-muted-foreground">
                  {reportStatus}
                </p>
              ) : null}
            </section>

            {packagePreview.overwrite?.modifiedSinceImport ? (
              <p
                role="alert"
                className="rounded-lg border border-warning-100/50 bg-warning-100/10 p-3 text-xs"
              >
                {t('settings.specialistImportReplacesEdits')}
              </p>
            ) : null}
            {packageErrorCode ? (
              <p role="alert" className="text-xs text-destructive">
                Import failed: {packageErrorCode}
              </p>
            ) : null}
            <div className="flex justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => void cancelPackage().then(() => onNavigate({ kind: 'list' }))}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                disabled={packageBusy || blocking || !packagePreview.installable}
                onClick={() => {
                  if (packagePreview.overwrite) {
                    setOverwriteConfirmationOpen(true)
                    return
                  }
                  setPackageBusy(true)
                  void installPackage(false)
                    .then(async (result) => {
                      if (result.status === 'installed') {
                        // Bundled Skills were just installed on disk; refresh the Skill catalog so the
                        // editor recognizes them as available instead of showing "Missing · unavailable".
                        try {
                          await useSettingsStore.getState().loadSkills()
                        } catch {
                          // Best-effort refresh; navigation proceeds so the install result is shown.
                        }
                        onNavigate({ kind: 'edit', id: result.specialist.id })
                      } else {
                        setPackageErrorCode(result.code)
                      }
                    })
                    .finally(() => setPackageBusy(false))
                }}
              >
                {packagePreview.overwrite ? t('settings.reviewOverwrite') : t('settings.next')}
              </Button>
            </div>
            {packagePreview.overwrite ? (
              <AlertDialog.Root
                open={overwriteConfirmationOpen}
                onOpenChange={setOverwriteConfirmationOpen}
              >
                <AlertDialog.Portal>
                  <AlertDialog.Overlay className={dialogOverlayClassName} />
                  <AlertDialog.Content
                    className={dialogPanelClassName('w-[min(520px,calc(100vw-2rem))]')}
                    onOpenAutoFocus={focusRestoreOverwrite.onOpenAutoFocus}
                    onCloseAutoFocus={focusRestoreOverwrite.onCloseAutoFocus}
                  >
                    <AlertDialog.Title className={dialogTitleClassName}>
                      {t('settings.specialistLocalChangesReplaced')}
                    </AlertDialog.Title>
                    <AlertDialog.Description className={dialogDescriptionClassName}>
                      Current local edits are not recoverable after a successful overwrite. A failed
                      atomic install preserves the current version.
                    </AlertDialog.Description>
                    <dl className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-border p-3 text-xs">
                      <div>
                        <dt className="text-muted-foreground">
                          {t('settings.specialistCurrentVersion')}
                        </dt>
                        <dd>{packagePreview.overwrite.currentVersion}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          {t('settings.specialistIncomingVersion')}
                        </dt>
                        <dd>
                          {packagePreview.overwrite.incomingVersion}
                          {packagePreview.diagnostics.some(
                            (item) => item.code === 'specialist.overwrite-downgrade'
                          )
                            ? ' · downgrade'
                            : ''}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          {t('settings.specialistLocalStatus')}
                        </dt>
                        <dd>
                          {packagePreview.overwrite.hasImportBaseline
                            ? packagePreview.overwrite.modifiedSinceImport
                              ? t('settings.modifiedAfterImport')
                              : t('settings.unchangedSinceImport')
                            : t('settings.noImportBaseline')}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">{t('specialist.target')}</dt>
                        <dd>{t('settings.customSpecialistOnly')}</dd>
                      </div>
                    </dl>
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-4"
                      onClick={() => {
                        setExportSaved(false)
                        setExportError(undefined)
                        clearExport()
                        onNavigate({ kind: 'export', id: packagePreview.overwrite!.id })
                      }}
                    >
                      {t('settings.specialistExportFirst')}
                    </Button>
                    <div className="mt-6 flex justify-end gap-2">
                      <AlertDialog.Cancel asChild>
                        <Button type="button" variant="outline">
                          {t('common.cancel')}
                        </Button>
                      </AlertDialog.Cancel>
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={packageBusy}
                        onClick={() => {
                          setPackageBusy(true)
                          void installPackage(true)
                            .then(async (result) => {
                              if (result.status === 'installed') {
                                // Bundled Skills were just installed on disk; refresh the Skill catalog
                                // so the editor recognizes them as available after the overwrite.
                                try {
                                  await useSettingsStore.getState().loadSkills()
                                } catch {
                                  // Best-effort refresh; navigation proceeds so the install result is shown.
                                }
                                setOverwriteConfirmationOpen(false)
                                onNavigate({ kind: 'edit', id: result.specialist.id })
                              } else setPackageErrorCode(result.code)
                            })
                            .finally(() => setPackageBusy(false))
                        }}
                      >
                        {t('settings.specialistOverwriteContinue')}
                      </Button>
                    </div>
                  </AlertDialog.Content>
                </AlertDialog.Portal>
              </AlertDialog.Root>
            ) : null}
          </section>
        )}
      </div>
    )
  }

  if (
    view.kind === 'marketplace' ||
    view.kind === 'marketplace-sources' ||
    view.kind === 'marketplace-release'
  ) {
    return <SpecialistMarketplace view={view} onNavigate={onNavigate} />
  }

  if (view.kind === 'builtin') {
    const specialist = builtinItems.find((item) => item.id === view.id)
    if (specialist) {
      const skillIds =
        specialist.capabilityMode === 'selected'
          ? specialist.selectedCapabilities.skillIds
          : specialist.fullAccess.excludedSkillIds
      return (
        <div data-slot="settings-panel" className="p-5">
          <Button type="button" variant="ghost" onClick={() => onNavigate({ kind: 'list' })}>
            {t('settings.specialistBackToSpecialists')}
          </Button>
          <div className="mt-5 flex items-start gap-3">
            <SpecialistAvatar iconKey={specialist.iconKey} colorKey={specialist.colorKey} />
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-foreground">
                {specialist.displayName ?? specialist.name}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t('specialist.builtin')} · {t('settings.version')} {specialist.version}
              </p>
            </div>
          </div>
          <p className="mt-4 text-sm text-foreground">{specialist.description}</p>
          <div className="mt-5 rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-sm font-medium text-foreground">{t('specialist.readOnly')}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t('specialist.shipsWithApp')}</p>
          </div>
          <div className="mt-5">
            <h3 className="text-sm font-semibold text-foreground">{t('settings.capabilities')}</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                specialist.capabilityMode === 'full'
                  ? 'specialist.fullAccess'
                  : 'specialist.selectedCapabilities'
              )}
            </p>
            {skillIds.length > 0 ? (
              <ul className="mt-2 list-inside list-disc text-xs text-foreground">
                {skillIds.map((skillId) => (
                  <li key={skillId}>{skillId}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      )
    }
  }

  return (
    <div data-slot="settings-panel" className="p-5">
      {/* Toolbar */}
      <div className="mb-4 flex items-center gap-2">
        <div
          className="flex items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5"
          role="tablist"
          aria-label={t('settings.filterSpecialistsByCategory')}
        >
          {(['all', 'custom', 'marketplace', 'builtin'] as const).map((key) => {
            const count =
              key === 'all'
                ? items.length
                : key === 'custom'
                  ? customItems.length
                  : key === 'marketplace'
                    ? customItems.filter((i) => i.kind === 'custom' && i.origin === 'marketplace')
                        .length
                    : builtinItems.length + reviewerItems.length
            const active = filter === key
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(key)}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors motion-reduce:transition-none ${
                  active
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t(FILTER_LABELS[key])}
                <span className="tabular-nums text-muted-foreground">({count})</span>
              </button>
            )
          })}
        </div>
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label={t('settings.searchSpecialists')}
            placeholder={t('settings.searchSpecialists')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-8"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          onClick={() => onNavigate({ kind: 'marketplace' })}
        >
          <Store className="size-4" aria-hidden="true" />
          {t('settings.marketplace')}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="shrink-0">
              <Plus data-icon="inline-start" aria-hidden="true" />
              {t('settings.addSpecialist')}
              <ChevronDown data-icon="inline-end" className="opacity-70" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="gap-2.5" onSelect={() => onNavigate({ kind: 'create' })}>
              <Pencil className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.specialistWriteFromScratch')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.specialistConfigureYourself')}
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="gap-2.5"
              disabled={!chatProjectId}
              aria-disabled={!chatProjectId}
              onSelect={(event) => {
                // A disabled item cannot fire onSelect in Radix, but keep the guard explicit so the
                // intent stays a no-op if the catalog empties between render and click.
                if (!chatProjectId) {
                  event.preventDefault()
                  return
                }
                startChatWithAgent()
              }}
            >
              <MessagesSquare className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.chatWithAgent')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('specialist.startNormalChat')}
                </span>
              </span>
            </DropdownMenuItem>
            {!chatProjectId ? (
              <>
                <DropdownMenuSeparator />
                <p className="px-2.5 pb-1 pt-0.5 text-xs text-muted-foreground">
                  {t('specialist.needProjectToChat')}
                </p>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2.5" onSelect={() => onNavigate({ kind: 'import' })}>
              <Upload className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.importZip')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('specialist.previewThenFinish')}
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="mb-4">
        <CatalogFilterChips
          resourceIds={items.map((item) => `specialist:${item.id}`)}
          showFavorites={showFavorites}
          activeTags={activeTags}
          onToggleFavorites={() => setShowFavorites((value) => !value)}
          onToggleTag={(tag) =>
            setActiveTags((prev) =>
              prev.includes(tag) ? prev.filter((candidate) => candidate !== tag) : [...prev, tag]
            )
          }
          onClear={() => {
            setShowFavorites(false)
            setActiveTags([])
          }}
        />
      </div>

      {!isLoaded ? (
        <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : (
        <div className="flex flex-col gap-6">
          {/* Custom specialists group */}
          {filter !== 'builtin' ? (
            <div>
              <div className="mb-1 flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-foreground">
                  {t('specialist.custom')}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.customCreatedByYou')}
                </span>
              </div>

              {visibleCustomItems.length > 0 ? (
                <ul className="mt-2 flex flex-col divide-y divide-border">
                  {visibleCustomItems.map((item) => {
                    if (item.kind !== 'custom') return null
                    return (
                      <li
                        key={item.id}
                        data-slot="settings-list-row"
                        className="flex min-h-14 items-center gap-2 py-2.5"
                      >
                        {/* Click the row body to open the editor (prefilled) */}
                        <CatalogFavoriteButton
                          resourceId={`specialist:${item.id}`}
                          label={t('settings.favoriteSpecialist').replace(
                            '{name}',
                            item.displayName ?? item.name
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => onNavigate({ kind: 'edit', id: item.id })}
                            aria-label={
                              item.setupPending
                                ? `Continue setup for ${item.displayName ?? item.name}`
                                : `Edit ${item.displayName ?? item.name}`
                            }
                            className="flex w-full cursor-pointer items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {/* Avatar */}
                            <SpecialistAvatar iconKey={item.iconKey} colorKey={item.colorKey} />

                            {/* Body: name + description */}
                            <div className="min-w-0 flex-1">
                              <span className="block truncate text-sm text-foreground">
                                {item.displayName ?? item.name}
                              </span>
                              {item.description ? (
                                <span className="block truncate text-xs text-muted-foreground">
                                  {item.description}
                                </span>
                              ) : null}
                              <span className="block text-[11px] text-muted-foreground">
                                {item.setupPending
                                  ? t('settings.setupIncompleteContinueSetup')
                                  : item.capabilityMode === 'full'
                                    ? t('settings.fullAccess')
                                    : t('settings.selectedCapabilities')}
                                {!item.setupPending && item.origin === 'marketplace'
                                  ? ` · ${t('settings.marketplaceInstalled')} · v${item.packageVersion ?? '1.0.0'}`
                                  : ''}
                                {!item.setupPending && item.origin === 'imported'
                                  ? ` · Imported · Original version ${item.packageVersion ?? '0.1.0'} · ${
                                      item.modifiedSinceImport
                                        ? t('settings.modifiedAfterImport')
                                        : t('settings.unchangedSinceImport')
                                    }`
                                  : ''}
                              </span>
                            </div>
                          </button>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-9">
                            <CatalogTagEditor
                              resourceId={`specialist:${item.id}`}
                              addLabel={t('settings.addTag')}
                              tagsLabel={t('settings.tags')}
                              placeholder={t('settings.addTag')}
                            />
                          </div>
                        </div>

                        {/* Enabled toggle */}
                        <SettingsToggle
                          enabled={item.enabled}
                          disabled={item.setupPending}
                          aria-label={
                            item.setupPending
                              ? `Complete setup before enabling ${item.displayName ?? item.name}`
                              : `Toggle ${item.displayName ?? item.name}`
                          }
                          onToggle={() => void setEnabled(item.id, !item.enabled)}
                        />
                        <DropdownMenu>
                          <TooltipProvider delayDuration={200}>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    disabled={exportingId === item.id}
                                    aria-label={t('aria.actionsFor').replace(
                                      '{name}',
                                      item.displayName ?? item.name
                                    )}
                                  >
                                    {exportingId === item.id ? (
                                      <span
                                        role="status"
                                        aria-label={t('settings.preparingExportLabel')}
                                      >
                                        <Loader2
                                          className="size-4 animate-spin"
                                          aria-hidden="true"
                                        />
                                      </span>
                                    ) : (
                                      <ChevronDown aria-hidden="true" />
                                    )}
                                  </Button>
                                </DropdownMenuTrigger>
                              </TooltipTrigger>
                              <TooltipContent>
                                Actions for {item.displayName ?? item.name}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              className="gap-2 text-xs"
                              onSelect={() =>
                                void duplicateSpecialist(item.id).then((draft) =>
                                  onNavigate({ kind: 'create', draft })
                                )
                              }
                            >
                              <Copy className="size-3.5" aria-hidden="true" />{' '}
                              {t('settings.duplicate')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="gap-2 text-xs"
                              onSelect={() => void runDirectExport(item.id)}
                            >
                              <Download className="size-3.5" aria-hidden="true" />{' '}
                              {t('settings.exportZip')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="gap-2 text-xs text-destructive"
                              onSelect={() => {
                                setDeleteError(undefined)
                                setDeleteSkillIds(new Set())
                                void previewSpecialistDelete(item.id)
                                  .then((preview) =>
                                    setDeletingItem({
                                      id: item.id,
                                      revision: preview.expectedRevision,
                                      name: item.displayName ?? item.name,
                                      preview
                                    })
                                  )
                                  .catch(() =>
                                    setDeleteError(t('settings.couldNotLoadSkillRelationships'))
                                  )
                              }}
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />{' '}
                              {t('common.delete')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="mt-2 py-2 text-xs text-muted-foreground">
                  {t('settings.noSpecialistsYet')}
                </p>
              )}
            </div>
          ) : null}

          {/* Built-in group: runnable repository profiles plus the separate Reviewer placeholder. */}
          {visibleBuiltinItems.length > 0 || visibleReviewerItems.length > 0 ? (
            <div>
              <div className="mb-1 flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-foreground">
                  {t('specialist.builtin')}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.builtinShippedWithApp')}
                </span>
              </div>
              <ul className="mt-2 flex flex-col divide-y divide-border">
                {visibleBuiltinItems.map((item) => (
                  <li
                    key={item.id}
                    data-slot="settings-list-row"
                    className="flex min-h-14 items-center gap-2 py-2.5"
                  >
                    <CatalogFavoriteButton
                      resourceId={`specialist:${item.id}`}
                      label={t('settings.favoriteSpecialist').replace(
                        '{name}',
                        item.displayName ?? item.name
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onNavigate({ kind: 'builtin', id: item.id })}
                        aria-label={t('aria.viewItem').replace(
                          '{name}',
                          item.displayName ?? item.name
                        )}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <SpecialistAvatar iconKey={item.iconKey} colorKey={item.colorKey} />
                        <div className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">
                            {item.displayName ?? item.name}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.description}
                          </span>
                          <span className="block text-[11px] text-muted-foreground">
                            {t('specialist.builtin')} · {t('settings.version')} {item.version}
                          </span>
                        </div>
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-9">
                        <CatalogTagEditor
                          resourceId={`specialist:${item.id}`}
                          addLabel={t('settings.addTag')}
                          tagsLabel={t('settings.tags')}
                          placeholder={t('settings.addTag')}
                        />
                      </div>
                    </div>
                  </li>
                ))}
                {visibleReviewerItems.map(() => (
                  <li
                    key="reviewer"
                    data-slot="settings-list-row"
                    className="flex min-h-14 items-center gap-2 py-2.5"
                  >
                    <span
                      className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-[13px] text-primary"
                      aria-hidden="true"
                    >
                      ✓
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground">
                        {t('settings.reviewer')}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {t('settings.usedByAutoReview')}
                      </span>
                    </div>
                    {/* No toggle, no actions for Reviewer */}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      {/* Delete confirmation dialog */}
      <AlertDialog.Root
        open={deletingItem !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingItem(null)
            setDeleteError(undefined)
          }
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={dialogOverlayClassName} />
          <AlertDialog.Content
            className={dialogPanelClassName('w-[min(440px,calc(100vw-2rem))]')}
            onOpenAutoFocus={focusRestoreDelete.onOpenAutoFocus}
            onCloseAutoFocus={focusRestoreDelete.onCloseAutoFocus}
          >
            <AlertDialog.Title className={dialogTitleClassName}>
              Delete “{deletingItem?.name}”?
            </AlertDialog.Title>
            <AlertDialog.Description className={dialogDescriptionClassName}>
              This permanently deletes the Specialist. Conversations using it will no longer be able
              to use it.
            </AlertDialog.Description>
            <div className="mt-4">
              <p className="text-sm font-medium text-foreground">
                Skills you can also delete{' '}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                Only Skills used exclusively by this Specialist can be deleted. Other linked Skills
                will be kept automatically.
              </p>
            </div>
            <div className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-border px-3">
              {visibleDeleteSkills?.length ? (
                visibleDeleteSkills.map((skill) => {
                  const reasonText =
                    skill.reasons
                      .map((reason) =>
                        reason.code === 'standalone'
                          ? t('settings.alreadyExistsIndependently')
                          : reason.code === 'shared-owner'
                            ? t('settings.alsoOwnedByAnotherSpecialist')
                            : reason.code === 'referenced'
                              ? t('settings.usedByAnotherSpecialist')
                              : t('settings.managedByAppAndKept')
                      )
                      .join(' ') || t('settings.usedOnlyByThisSpecialist')
                  return (
                    <label
                      key={skill.id}
                      className="flex items-start gap-3 border-b border-border py-3 last:border-b-0"
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4"
                        disabled={!skill.deletable}
                        checked={deleteSkillIds.has(skill.id)}
                        onChange={(event) =>
                          setDeleteSkillIds((current) => {
                            const next = new Set(current)
                            if (event.target.checked) next.add(skill.id)
                            else next.delete(skill.id)
                            return next
                          })
                        }
                      />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                          <span>{skill.displayName}</span>
                          <Badge variant="outline" className="text-[11px] font-normal">
                            {t(SKILL_SOURCE_LABELS[skill.source])}
                          </Badge>
                        </span>
                        <span className="block text-xs text-muted-foreground">{reasonText}</span>
                      </span>
                    </label>
                  )
                })
              ) : (
                <p className="py-3 text-xs text-muted-foreground">
                  {t('settings.noAdditionalSkillsDeleted')}
                </p>
              )}
            </div>
            {deleteError ? (
              <p
                role="alert"
                className="mt-3 rounded-lg border border-danger-000/30 bg-danger-000/10 px-3 py-2 text-xs text-danger-000"
              >
                {deleteError}
              </p>
            ) : null}
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" variant="outline">
                  {t('common.cancel')}
                </Button>
              </AlertDialog.Cancel>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  if (!deletingItem) return
                  const item = deletingItem
                  void (async () => {
                    try {
                      const result: SpecialistDeleteResult = await deleteSpecialist(
                        item.id,
                        item.revision,
                        [...deleteSkillIds].sort()
                      )
                      if (result.status === 'deleted') {
                        await useSettingsStore.getState().loadSkills()
                        setDeletingItem(null)
                        setDeleteSkillIds(new Set())
                        setDeleteError(undefined)
                      } else {
                        const messages: Record<typeof result.code, string> = {
                          'stale-preview': t('settings.skillRelationshipsChanged'),
                          'revision-conflict': t('settings.specialistChangedRefresh'),
                          'protected-skill': t('specialist.deleteProtectedSkill'),
                          'protected-target': t('specialist.deleteProtectedTarget'),
                          'recovery-failed': t('settings.storageRecoveryFailed'),
                          'rollback-failed': t('settings.deletionRollbackFailed'),
                          'commit-failed': t('specialist.deleteCommitFailed')
                        }
                        setDeleteError(messages[result.code])
                      }
                    } catch (err) {
                      // Reload the list so a retry picks up the current revision.
                      void load()
                      setDeleteError(
                        err instanceof Error
                          ? err.message
                          : 'This specialist changed — review and try again.'
                      )
                    }
                  })()
                }}
              >
                {t('specialist.deleteAction')}
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  )
}

export { SpecialistsPanel }
