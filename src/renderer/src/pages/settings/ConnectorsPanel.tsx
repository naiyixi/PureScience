import { Fragment } from 'react'

import { useLanguage, type TranslationKey } from '@/i18n'
import {
  AlertTriangle,
  ChevronDown,
  Download,
  FileCode2,
  FileUp,
  Globe,
  LogOut,
  Pencil,
  Plus,
  Search,
  Terminal,
  Trash2
} from 'lucide-react'
import { AlertDialog } from 'radix-ui'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { SpecialistListItem } from '../../../../shared/specialist'
import type { SetConnectorsEnabledItemResult } from '../../../../shared/settings'
import type {
  ConnectorTemplateDefinition,
  ConnectorDomain,
  ConnectorView,
  CustomServerView
} from '../../../../shared/settings'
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
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { useSettingsStore } from '@/stores/settings-store'
import { useCatalogTagsStore } from '@/stores/catalog-tags-store'
import { CatalogFavoriteButton } from '@/components/catalog/CatalogFavoriteButton'
import { CatalogTagEditor } from '@/components/catalog/CatalogTagEditor'
import { CatalogFilterChips } from '@/components/catalog/CatalogFilterChips'
import { useSpecialistStore } from '@/stores/specialist-store'
import { ConnectorGlyph } from './connector-icons'
import { SettingsIconAction, SettingsSection, SettingsToggle } from './SettingsLayout'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import { localizeMainMessage } from '@/lib/main-message-catalog'
import { SettingsPanelShell } from './SettingsPanelShell'

// The connectors panel sub-view, driven by the settings navigation history. The detail and add pages
// are separate components owned by SettingsPage; this panel only renders the list + contact-email section.
export type ConnectorsView =
  | { kind: 'list' }
  | { kind: 'detail'; id: string }
  | {
      kind: 'add'
      transport: 'local' | 'remote'
      template?: ConnectorTemplateDefinition
    }
  | { kind: 'edit'; id: string }
  | { kind: 'import' }
  | { kind: 'export'; id: string }

type GroupFilter = 'all' | 'featured' | 'directory' | 'custom'

// Section labels typed as translation keys: a domain added to the shared union without copy is a compile
// error here rather than a raw key rendered on screen.
const DOMAIN_LABELS: Record<ConnectorDomain, TranslationKey> = {
  genomics: 'settings.connectors.domain.genomics',
  structures: 'settings.connectors.domain.structures',
  omics: 'settings.connectors.domain.omics',
  clinical: 'settings.connectors.domain.clinical',
  literature: 'settings.connectors.domain.literature',
  tools: 'settings.connectors.domain.tools'
}

const FILTER_LABELS: Record<GroupFilter, TranslationKey> = {
  all: 'settings.all',
  featured: 'settings.featured',
  directory: 'settings.directory',
  custom: 'settings.custom'
}

const specialistNamesUsingConnector = (
  items: SpecialistListItem[],
  server: Pick<CustomServerView, 'id' | 'name' | 'slug'>
): string[] => {
  const aliases = new Set([server.slug, server.name, server.id])
  return items
    .flatMap((item) => {
      if (item.kind === 'reviewer') return []
      const ids =
        item.capabilityMode === 'full'
          ? item.fullAccess.excludedConnectorIds
          : item.selectedCapabilities.connectorIds
      const usesConnector =
        item.capabilityMode === 'full'
          ? !ids.some((id) => aliases.has(id))
          : ids.some((id) => aliases.has(id))
      return usesConnector ? [item.displayName?.trim() || item.name] : []
    })
    .sort((a, b) => a.localeCompare(b))
}

type ConnectorsPanelProps = {
  onNavigate: (view: ConnectorsView) => void
}

export function ConnectorsPanel({ onNavigate }: ConnectorsPanelProps): React.JSX.Element {
  const { t } = useLanguage()
  const connectors = useSettingsStore((state) => state.connectors)
  const customServers = useSettingsStore((state) => state.customServers)
  const ncbi = useSettingsStore((state) => state.ncbi)
  const loadConnectors = useSettingsStore((state) => state.loadConnectors)
  const setConnectorEnabled = useSettingsStore((state) => state.setConnectorEnabled)
  const setConnectorsEnabled = useSettingsStore((state) => state.setConnectorsEnabled)
  const setCustomServerEnabled = useSettingsStore((state) => state.setCustomServerEnabled)
  const removeCustomServer = useSettingsStore((state) => state.removeCustomServer)
  const authenticateCustomServer = useSettingsStore((state) => state.authenticateCustomServer)
  const cancelCustomServerAuthentication = useSettingsStore(
    (state) => state.cancelCustomServerAuthentication
  )
  const signOutCustomServer = useSettingsStore((state) => state.signOutCustomServer)
  const setNcbiCredentials = useSettingsStore((state) => state.setNcbiCredentials)

  const [bulkOutcome, setBulkOutcome] = useState<{
    readonly enabled: boolean
    readonly results: readonly SetConnectorsEnabledItemResult[]
  } | null>(null)
  const [filter, setFilter] = useState<GroupFilter>('all')
  const [query, setQuery] = useState('')
  const [showFavorites, setShowFavorites] = useState(false)
  const [activeTags, setActiveTags] = useState<string[]>([])
  const catalogEntries = useCatalogTagsStore((state) => state.entries)
  const [collapsed, setCollapsed] = useState<
    Partial<Record<'featured' | 'directory' | 'custom', boolean>>
  >({})
  const [editing, setEditing] = useState(false)
  const [emailField, setEmailField] = useState('')
  const [keyField, setKeyField] = useState('')
  const [authenticatingIds, setAuthenticatingIds] = useState<Set<string>>(() => new Set())
  const [authError, setAuthError] = useState<string | null>(null)
  const [removal, setRemoval] = useState<{
    server: CustomServerView
    specialistNames?: string[]
  } | null>(null)
  const [removing, setRemoving] = useState(false)
  const [removalError, setRemovalError] = useState<string | null>(null)
  const authenticationAttempts = useRef(new Map<string, number>())

  useEffect(() => {
    void loadConnectors()
  }, [loadConnectors])

  // Standard mcpServers transfer: export writes the shared client format with
  // credential placeholders; import reads one and creates custom connectors from it.
  const [mcpTransferNotice, setMcpTransferNotice] = useState<string | null>(null)

  const handleExportMcpServers = async (): Promise<void> => {
    try {
      const config = await window.api.settings.exportMcpServers()
      const blob = new Blob([JSON.stringify(config, null, 2)], {
        type: 'application/json'
      })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'mcpServers.json'
      anchor.click()
      URL.revokeObjectURL(url)
      setMcpTransferNotice(t('settings.exportMcpServersDone'))
    } catch {
      setMcpTransferNotice(t('settings.exportMcpServersFailed'))
    }
  }

  const handleImportMcpServers = async (): Promise<void> => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = async (): Promise<void> => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const json = JSON.parse(await file.text())
        const result = await window.api.settings.importMcpServers(json)
        await loadConnectors()
        setMcpTransferNotice(
          result.imported.length > 0
            ? `${t('settings.importMcpServersDone')} ${result.imported.length} (${t(
                'settings.importMcpServersSkipped'
              )} ${result.skipped.length})`
            : t('settings.importMcpServersEmpty')
        )
      } catch {
        setMcpTransferNotice(t('settings.importMcpServersFailed'))
      }
    }
    input.click()
  }

  const visibleConnectors = useMemo<ConnectorView[]>(() => {
    const term = query.trim().toLowerCase()
    return connectors.filter((connector) => {
      if (
        term &&
        !connector.displayName.toLowerCase().includes(term) &&
        !connector.description.toLowerCase().includes(term)
      ) {
        return false
      }
      const entry = catalogEntries[`connector:${connector.id}`]
      if (showFavorites && !entry?.favorite) return false
      if (activeTags.length > 0) {
        const tags = entry?.tags ?? []
        if (!activeTags.every((tag) => tags.includes(tag))) return false
      }
      return true
    })
  }, [connectors, query, catalogEntries, showFavorites, activeTags])

  const visibleCustomServers = useMemo<CustomServerView[]>(() => {
    const term = query.trim().toLowerCase()
    if (!term) return customServers
    return customServers.filter(
      (server) =>
        server.name.toLowerCase().includes(term) ||
        (server.description?.toLowerCase().includes(term) ?? false)
    )
  }, [customServers, query])

  const startEditing = (): void => {
    setEmailField(ncbi.contactEmail ?? '')
    setKeyField('')
    setEditing(true)
  }

  const save = async (): Promise<void> => {
    await setNcbiCredentials({
      contactEmail: emailField,
      apiKey: keyField === '' ? undefined : keyField
    })
    setEditing(false)
  }

  const clearKey = async (): Promise<void> => {
    await setNcbiCredentials({ contactEmail: emailField, apiKey: '' })
    setKeyField('')
  }

  // IC21: end a signed-in session for a user-added server. The durable tokens are cleared in main and the
  // projection is reconciled, so the row stops claiming to be connected.
  const signOut = async (id: string): Promise<void> => {
    setAuthError(null)
    try {
      await signOutCustomServer({ id })
    } catch (error) {
      setAuthError(
        error instanceof Error
          ? localizeMainMessage(t, error.message)
          : t('settings.oauthSignOutFailed')
      )
    }
  }

  const signIn = async (id: string): Promise<void> => {
    const attempt = (authenticationAttempts.current.get(id) ?? 0) + 1
    authenticationAttempts.current.set(id, attempt)
    setAuthenticatingIds((current) => new Set(current).add(id))
    setAuthError(null)
    try {
      await authenticateCustomServer({ id })
    } catch (error) {
      await loadConnectors().catch(() => undefined)
      if (attempt === authenticationAttempts.current.get(id)) {
        setAuthError(
          error instanceof Error
            ? localizeMainMessage(t, error.message)
            : t('settings.oauthSignInFailed')
        )
      }
    } finally {
      if (attempt === authenticationAttempts.current.get(id)) {
        setAuthenticatingIds((current) => {
          const next = new Set(current)
          next.delete(id)
          return next
        })
      }
    }
  }

  const cancelSignIn = async (id: string): Promise<void> => {
    authenticationAttempts.current.set(id, (authenticationAttempts.current.get(id) ?? 0) + 1)
    setAuthError(null)
    try {
      await cancelCustomServerAuthentication({ id })
    } catch (error) {
      setAuthError(
        error instanceof Error
          ? localizeMainMessage(t, error.message)
          : t('settings.couldNotCancelOAuth')
      )
    } finally {
      setAuthenticatingIds((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  const requestRemoval = async (server: CustomServerView): Promise<void> => {
    setRemovalError(null)
    try {
      await useSpecialistStore.getState().load()
      setRemoval({
        server,
        specialistNames: specialistNamesUsingConnector(useSpecialistStore.getState().items, server)
      })
    } catch {
      setRemoval({ server })
    }
  }

  const confirmRemoval = async (): Promise<void> => {
    if (!removal || removing) return
    setRemoving(true)
    setRemovalError(null)
    try {
      await removeCustomServer(removal.server.id)
      setRemoval(null)
    } catch (error) {
      setRemovalError(
        error instanceof Error
          ? localizeMainMessage(t, error.message)
          : t('settings.couldNotRemoveConnector')
      )
    } finally {
      setRemoving(false)
    }
  }

  const showFeatured = filter === 'all' || filter === 'featured'
  const showDirectory = filter === 'all' || filter === 'directory'
  const showCustom = filter === 'all' || filter === 'custom'
  // Stated from the registry through the view (main decides both halves), so the panel never claims a total
  // it counted from a filtered list: with a search active the header still says what the install holds.
  const connectorTotal = connectors.length
  const toolTotal = connectors.reduce((sum, connector) => sum + (connector.toolCount ?? 0), 0)

  const featuredConnectors = visibleConnectors.filter((c) => (c.group ?? 'featured') === 'featured')
  const directoryConnectors = visibleConnectors.filter((c) => c.group === 'directory')
  const customExpanded = !collapsed.custom

  // Renders one collapsible bundled-connector section (Featured / Directory) with its rows.
  const connectorGroup = (
    groupKey: 'featured' | 'directory',
    label: string,
    subtitle: string,
    rows: ConnectorView[]
  ): React.JSX.Element => {
    const expanded = !collapsed[groupKey]

    return (
      <div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setCollapsed((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))}
          className="flex w-full flex-col items-start gap-0.5 text-left"
        >
          <span className="flex items-center gap-1 text-sm font-semibold text-foreground">
            {label}
            <ChevronDown
              className={`size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${
                expanded ? '' : '-rotate-90'
              }`}
              aria-hidden="true"
            />
          </span>
          <span className="text-xs text-muted-foreground">{subtitle}</span>
        </button>

        {expanded ? (
          rows.length > 0 ? (
            <ul className="mt-2 flex flex-col divide-y divide-border">
              {rows.map((connector, index) => {
                // Directory rows are grouped by scientific area in place — a heading appears when the area
                // changes, so the list reads as sections without a second level of collapse to click through.
                const showDomainHeading =
                  groupKey === 'directory' &&
                  (index === 0 ||
                    (rows[index - 1].domain ?? 'tools') !== (connector.domain ?? 'tools'))
                return (
                  <Fragment key={connector.id}>
                    {showDomainHeading ? (
                      <li
                        data-slot="connector-domain-heading"
                        className="pt-3 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase"
                      >
                        {t(DOMAIN_LABELS[connector.domain ?? 'tools'])}
                      </li>
                    ) : null}
                    <li
                      data-slot="settings-list-row"
                      className="flex min-h-14 items-center gap-3 py-2.5"
                    >
                      <ConnectorGlyph size={24} />
                      <CatalogFavoriteButton
                        resourceId={`connector:${connector.id}`}
                        label={t('settings.favoriteConnector').replace(
                          '{name}',
                          connector.displayName
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => onNavigate({ kind: 'detail', id: connector.id })}
                          className="block w-full text-left"
                        >
                          <span className="block truncate text-sm text-foreground">
                            {connector.displayName}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {connector.description}
                          </span>
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {connector.domain ? (
                            // The area a connector belongs to, on the row itself: the list is 31 connectors, and
                            // without this a reader has to open each one to learn whether it is genomics,
                            // structures, chemistry, clinical, literature or a tool that is not a data source.
                            <span
                              data-slot="connector-domain"
                              className="rounded-md border border-border px-2 py-0.5 text-xs leading-4 text-muted-foreground"
                            >
                              {t(DOMAIN_LABELS[connector.domain])}
                            </span>
                          ) : null}
                          <CatalogTagEditor
                            resourceId={`connector:${connector.id}`}
                            addLabel={t('settings.addTag')}
                            tagsLabel={t('settings.tags')}
                            placeholder={t('settings.addTag')}
                          />
                        </div>
                      </div>
                      <SettingsToggle
                        enabled={connector.enabled}
                        aria-label={connector.displayName}
                        onToggle={() => void setConnectorEnabled(connector.id, !connector.enabled)}
                      />
                    </li>
                  </Fragment>
                )
              })}
            </ul>
          ) : (
            <p className="mt-2 py-2 text-xs text-muted-foreground">
              {t('settings.noConnectorsMatchSearch')}
            </p>
          )
        ) : null}
      </div>
    )
  }

  const [bulkRunning, setBulkRunning] = useState(false)
  const focusRestore = useDialogFocusRestore(removal !== null)
  // IC24: "what is on screen" spans both families — bundled connectors and user-added servers — so the bulk
  // buttons act on the sum. Custom servers go through their own setter (one at a time) because they are a
  // different id space; a server that cannot be enabled is reported by name with the reason rather than
  // silently skipped, since a single "done" would hide exactly the entry that did not take effect.
  const bulkScopeCount = visibleConnectors.length + visibleCustomServers.length
  const runBulk = async (enabled: boolean): Promise<void> => {
    const ids = visibleConnectors.map((connector) => connector.id)
    if (ids.length === 0 && visibleCustomServers.length === 0) return
    setBulkRunning(true)
    try {
      const results: SetConnectorsEnabledItemResult[] =
        ids.length > 0 ? [...(await setConnectorsEnabled(ids, enabled))] : []
      for (const server of visibleCustomServers) {
        if (enabled && server.availability) {
          results.push({
            connector: server.name,
            enabled,
            changed: false,
            // The row's own badge wording, already localized: no new sentence to keep in nine languages.
            error: t(
              server.availability === 'unavailable'
                ? 'settings.connectorUnavailable'
                : 'settings.connectorNeedsSignIn'
            )
          })
          continue
        }
        const wasEnabled = server.enabled
        try {
          await setCustomServerEnabled(server.id, enabled)
          results.push({ connector: server.name, enabled, changed: wasEnabled !== enabled })
        } catch (error) {
          results.push({
            connector: server.name,
            enabled,
            changed: false,
            error: error instanceof Error ? localizeMainMessage(t, error.message) : String(error)
          })
        }
      }
      setBulkOutcome({ enabled, results })
    } finally {
      setBulkRunning(false)
    }
  }

  return (
    <SettingsPanelShell>
      <SettingsSection
        title={t('settings.contactEmail')}
        description={<>{t('settings.contactEmailDescription')}</>}
        className="mb-5"
      >
        {editing ? (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Input
                type="email"
                aria-label={t('settings.contactEmail')}
                placeholder="you@example.com"
                value={emailField}
                onChange={(event) => setEmailField(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Input
                type="password"
                aria-label={t('settings.ncbiApiKey')}
                placeholder={ncbi.hasApiKey ? '••••••••' : t('settings.optionalApiKey')}
                value={keyField}
                onChange={(event) => setKeyField(event.target.value)}
              />
              <span className="text-xs text-muted-foreground">
                {t('settings.higherNcbiRateLimits')}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" onClick={() => void save()}>
                {t('common.save')}
              </Button>
              <Button type="button" variant="outline" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </Button>
              {ncbi.hasApiKey ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void clearKey()}
                  className="ml-auto text-muted-foreground hover:text-destructive"
                >
                  {t('settings.clearKey')}
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="mt-3 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">
              {ncbi.contactEmail ?? t('settings.notSet')}
            </span>
            <Button type="button" variant="outline" onClick={startEditing}>
              {t('common.edit')}
            </Button>
          </div>
        )}
      </SettingsSection>

      <div className="mb-4 flex items-center gap-2">
        <Select value={filter} onValueChange={(value) => setFilter(value as GroupFilter)}>
          <SelectTrigger aria-label={t('settings.filterConnectorsByGroup')} className="w-36">
            <span>{t(FILTER_LABELS[filter])}</span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('settings.all')}</SelectItem>
            <SelectItem value="featured">{t('settings.featured')}</SelectItem>
            <SelectItem value="directory">{t('settings.directory')}</SelectItem>
            <SelectItem value="custom">{t('settings.custom')}</SelectItem>
          </SelectContent>
        </Select>
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label={t('settings.searchConnectors')}
            placeholder={t('settings.searchConnectorsPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-8"
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="shrink-0">
              <Plus data-icon="inline-start" aria-hidden="true" />
              {t('settings.addConnector')}
              <ChevronDown data-icon="inline-end" className="opacity-70" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              className="gap-2.5"
              onSelect={() => onNavigate({ kind: 'add', transport: 'local' })}
            >
              <Terminal className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.localCommand')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.runMcpViaCommand')}
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="gap-2.5"
              onSelect={() => onNavigate({ kind: 'add', transport: 'remote' })}
            >
              <Globe className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.remoteServer')}</span>
                <span className="text-xs text-muted-foreground">{t('settings.connectMcp')}</span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2.5" onSelect={() => onNavigate({ kind: 'import' })}>
              <FileUp className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.importConfig')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.validateSharedConnectorFile')}
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2.5" onSelect={() => void handleImportMcpServers()}>
              <FileCode2 className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.importMcpServers')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.importMcpServersHint')}
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2.5" onSelect={() => void handleExportMcpServers()}>
              <Download className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex flex-col">
                <span>{t('settings.exportMcpServers')}</span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.exportMcpServersHint')}
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="mb-4">
        <CatalogFilterChips
          resourceIds={connectors.map((connector) => `connector:${connector.id}`)}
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

      {mcpTransferNotice ? (
        <div
          className="mb-4 flex items-start gap-2 rounded-lg border border-border bg-bg-100/60 px-3 py-2 text-xs text-foreground"
          role="status"
        >
          <span className="min-w-0 flex-1">{mcpTransferNotice}</span>
          <button
            type="button"
            aria-label={t('common.close')}
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => setMcpTransferNotice(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        {authError ? (
          <div
            className="flex items-start gap-2 rounded-lg border border-danger-000/30 bg-danger-000/10 px-3 py-2 text-xs text-danger-000"
            role="alert"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{authError}</span>
          </div>
        ) : null}
        {/* A bulk change covers exactly the connectors on screen, and reports what happened to each of
            them: a single "done" would hide the one that was not applied. */}
        <div className="mt-4 rounded-md border border-border px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t('settings.connectorsBulkScope', { count: bulkScopeCount })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkScopeCount === 0 || bulkRunning}
                onClick={() => void runBulk(true)}
              >
                {t('settings.connectorsBulkEnable', { count: bulkScopeCount })}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkScopeCount === 0 || bulkRunning}
                onClick={() => void runBulk(false)}
              >
                {t('settings.connectorsBulkDisable', { count: bulkScopeCount })}
              </Button>
            </div>
          </div>
          {bulkOutcome ? (
            <div className="mt-2 border-t border-border pt-2">
              <p className="text-xs text-muted-foreground">
                {t('settings.connectorsBulkSummary', {
                  changed: bulkOutcome.results.filter((entry) => entry.changed).length,
                  unchanged: bulkOutcome.results.filter(
                    (entry) => !entry.changed && entry.error === undefined
                  ).length,
                  failed: bulkOutcome.results.filter((entry) => entry.error !== undefined).length
                })}
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {bulkOutcome.results.map((entry) => (
                  <li key={entry.connector} className="text-xs text-muted-foreground">
                    <span className="text-foreground">{entry.connector}</span>
                    {' · '}
                    {entry.error
                      ? entry.error
                      : t(
                          entry.changed
                            ? 'settings.connectorsBulkChanged'
                            : 'settings.connectorsBulkUnchanged'
                        )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <p data-slot="connector-counts" className="text-xs text-muted-foreground">
          {t('settings.connectors.counts')
            .replace('{connectors}', String(connectorTotal))
            .replace('{tools}', String(toolTotal))}
        </p>

        {showFeatured
          ? connectorGroup(
              'featured',
              t('settings.featured'),
              t('settings.researchConnectorsFromAnthropic'),
              featuredConnectors
            )
          : null}

        {showDirectory
          ? connectorGroup(
              'directory',
              t('settings.directory'),
              t('settings.syncsWithConnectorDirectory'),
              directoryConnectors
            )
          : null}

        {showCustom ? (
          <div>
            <button
              type="button"
              aria-expanded={customExpanded}
              onClick={() => setCollapsed((prev) => ({ ...prev, custom: !prev.custom }))}
              className="flex w-full flex-col items-start gap-0.5 text-left"
            >
              <span className="flex items-center gap-1 text-sm font-semibold text-foreground">
                {t('settings.custom')}
                <ChevronDown
                  className={`size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${
                    customExpanded ? '' : '-rotate-90'
                  }`}
                  aria-hidden="true"
                />
              </span>
              <span className="text-xs text-muted-foreground">{t('settings.connectorsAdded')}</span>
            </button>

            {customExpanded ? (
              visibleCustomServers.length > 0 ? (
                <ul className="mt-2 flex flex-col divide-y divide-border">
                  {visibleCustomServers.map((server) => (
                    <li
                      key={server.id}
                      data-slot="settings-list-row"
                      className="flex min-h-14 items-center gap-3 py-2.5"
                    >
                      <ConnectorGlyph size={24} />
                      <div className="min-w-0 flex-1">
                        {/* IC19: a user-added server opens the same detail page as a bundled one — its own
                            tool list (whatever the MCP server advertises) with per-tool permissions. */}
                        <button
                          type="button"
                          onClick={() => onNavigate({ kind: 'detail', id: server.id })}
                          className="block w-full text-left"
                        >
                          <span className="block truncate text-sm text-foreground">
                            {server.name}
                          </span>
                          {server.description ? (
                            <span className="block truncate text-xs text-muted-foreground">
                              {server.description}
                            </span>
                          ) : null}
                        </button>
                      </div>
                      {/* IC22: the server's physical state, in words. Before this the row looked the same
                          whether the server could not run at all or simply needed a sign-in. */}
                      {server.availability ? (
                        <span
                          data-testid="custom-server-availability"
                          data-availability={server.availability}
                          className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                        >
                          {server.availability === 'unavailable'
                            ? t('settings.connectorUnavailable')
                            : t('settings.connectorNeedsSignIn')}
                        </span>
                      ) : null}
                      <SettingsIconAction
                        label={t('settings.exportConnectorAction').replace('{name}', server.name)}
                        icon={Download}
                        onClick={() => onNavigate({ kind: 'export', id: server.id })}
                      />
                      <SettingsIconAction
                        label={t('settings.editConnectorAction').replace('{name}', server.name)}
                        icon={Pencil}
                        onClick={() => onNavigate({ kind: 'edit', id: server.id })}
                      />
                      <SettingsIconAction
                        label={t('settings.removeConnectorAction').replace('{name}', server.name)}
                        icon={Trash2}
                        onClick={() => void requestRemoval(server)}
                        danger
                      />
                      {server.oauth?.hasTokens ? (
                        <SettingsIconAction
                          label={t('settings.signOutOf').replace('{name}', server.name)}
                          icon={LogOut}
                          onClick={() => void signOut(server.id)}
                        />
                      ) : null}
                      {server.oauth ? (
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            authenticatingIds.has(server.id) || server.oauth.hasTokens
                              ? 'outline'
                              : 'default'
                          }
                          onClick={() =>
                            void (authenticatingIds.has(server.id)
                              ? cancelSignIn(server.id)
                              : signIn(server.id))
                          }
                        >
                          {authenticatingIds.has(server.id)
                            ? t('common.cancel')
                            : server.oauth.hasTokens
                              ? t('settings.connected')
                              : t('settings.signIn')}
                        </Button>
                      ) : null}
                      <SettingsToggle
                        enabled={server.enabled}
                        aria-label={server.name}
                        disabled={
                          server.availability === 'unavailable' ||
                          Boolean(server.oauth && !server.oauth.hasTokens)
                        }
                        title={
                          server.availability === 'unavailable'
                            ? t('settings.connectorUnavailableHint')
                            : server.oauth && !server.oauth.hasTokens
                              ? t('settings.signInBeforeEnabling')
                              : undefined
                        }
                        onToggle={() => void setCustomServerEnabled(server.id, !server.enabled)}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 py-2 text-xs text-muted-foreground">
                  {t('settings.addCustomConnectorHint')}
                </p>
              )
            ) : null}
          </div>
        ) : null}
      </div>

      <AlertDialog.Root
        open={removal !== null}
        onOpenChange={(open) => {
          if (!open && !removing) {
            setRemoval(null)
            setRemovalError(null)
          }
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={dialogOverlayClassName} />
          <AlertDialog.Content
            className={dialogPanelClassName('w-[min(440px,calc(100vw-2rem))]')}
            onOpenAutoFocus={focusRestore.onOpenAutoFocus}
            onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          >
            <AlertDialog.Title className={dialogTitleClassName}>
              {t('settings.removeConnectorTitle').replace('{name}', removal?.server.name ?? '')}
            </AlertDialog.Title>
            <AlertDialog.Description className={dialogDescriptionClassName}>
              {t('settings.removeConnectorDescription')}
            </AlertDialog.Description>
            {removal?.specialistNames?.length ? (
              <div className="mt-4 rounded-lg border border-warning-100/50 bg-warning-100/10 px-3 py-2.5 text-sm text-foreground">
                <p>
                  {t('settings.connectorUsedBySpecialists')
                    .replace('{count}', String(removal.specialistNames.length))
                    .replace(
                      '{specialist}',
                      removal.specialistNames.length === 1
                        ? t('settings.specialistSingular')
                        : t('settings.specialistPlural')
                    )
                    .replace(
                      '{its}',
                      removal.specialistNames.length === 1 ? t('settings.its') : t('settings.their')
                    )}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {removal.specialistNames.join(', ')}
                </p>
              </div>
            ) : removal?.specialistNames === undefined ? (
              <p className="mt-4 text-xs text-muted-foreground">
                {t('settings.specialistReferencesUnchecked')}
              </p>
            ) : null}
            {removalError ? (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-lg border border-danger-000/30 bg-danger-000/10 px-3 py-2 text-xs text-danger-000"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{removalError}</span>
              </div>
            ) : null}
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" variant="outline" disabled={removing}>
                  {t('common.cancel')}
                </Button>
              </AlertDialog.Cancel>
              <Button
                type="button"
                variant="destructive"
                disabled={removing}
                onClick={() => void confirmRemoval()}
              >
                {removing ? t('settings.removing') : t('settings.removeConnector')}
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </SettingsPanelShell>
  )
}
