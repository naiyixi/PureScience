import { useLanguage, type TranslationKey } from '@/i18n'
import { Folder, Info, Plus, Server, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { ComputeHost } from '../../../../shared/compute'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useComputeStore } from '@/stores/compute-store'
import { FileBrowserModal } from './FileBrowserModal'
import { ExternalComputeSection } from './ExternalComputeSection'
import { EngineMatrixSection } from './EngineMatrixSection'
import { InverseFoldingSection } from './InverseFoldingSection'
import { MolecularDynamicsSection } from './MolecularDynamicsSection'
import { SettingsPanelShell } from './SettingsPanelShell'

// The compute panel sub-view, driven by the settings navigation history. The add form and host detail
// are separate components owned by SettingsPage; this panel renders the list + header banner only.
export type ComputeView =
  { kind: 'list' } | { kind: 'add' } | { kind: 'detail'; providerId: string }

type ComputePanelProps = {
  onNavigate: (view: ComputeView) => void
}

// Renders a "probed X ago" relative label from an ISO timestamp. Placeholder chrome for Phase 1 — the
// probe itself lands in a later issue, so an un-probed host shows nothing here.
const probedLabel = (host: ComputeHost, t: (key: TranslationKey) => string): string | null => {
  const probedAt = host.probeResult?.probedAt
  if (!probedAt) return null
  const then = Date.parse(probedAt)
  if (Number.isNaN(then)) return null
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (seconds < 60) return t('settings.probedJustNow')
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return t('settings.probedMinAgo').replace('{n}', String(minutes))
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('settings.probedHoursAgo').replace('{n}', String(hours))
  return t('settings.probedDaysAgo').replace('{n}', String(Math.round(hours / 24)))
}

// One host row. Status badge / icon tint are driven by the (later-issue) probe snapshot; with no probe
// yet the row renders in a neutral state.
const HostCard = ({
  host,
  onOpen,
  onDelete,
  onBrowse
}: {
  host: ComputeHost
  onOpen: () => void
  onDelete: () => void
  onBrowse: () => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  const probed = host.probeResult
  const status: 'connected' | 'failed' | 'none' = probed
    ? probed.ok
      ? 'connected'
      : 'failed'
    : 'none'
  const probed_ago = probedLabel(host, t)

  return (
    <div
      data-slot="compute-host-card"
      className="flex items-center gap-3 rounded-xl border border-border px-3 py-3 transition-colors hover:border-ring/60"
    >
      <div
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg',
          status === 'connected'
            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400'
            : status === 'failed'
              ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400'
              : 'bg-muted text-muted-foreground'
        )}
        aria-hidden="true"
      >
        <Server className="size-4" />
      </div>

      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-sm font-medium text-foreground">{host.displayName}</span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {host.providerId}
          </span>
        </span>
        {probed_ago ? (
          <span className="mt-0.5 block font-mono text-xs text-muted-foreground">{probed_ago}</span>
        ) : (
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {t('settings.notProbed')}
          </span>
        )}
      </button>

      <TooltipProvider delayDuration={200}>
        {/* File browser: enabled when host has been probed and is reachable. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={status !== 'connected'}
                onClick={onBrowse}
                aria-label={
                  status === 'connected'
                    ? `Browse files on ${host.displayName}`
                    : t('settings.hostMustBeProbed')
                }
                className={cn(
                  'shrink-0',
                  status === 'connected'
                    ? 'text-muted-foreground hover:text-foreground'
                    : 'text-muted-foreground/50'
                )}
              >
                <Folder className="size-4" aria-hidden="true" />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {status === 'connected' ? t('settings.browseFiles') : t('settings.probeHostFirst')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onDelete}
              aria-label={t('aria.removeItem').replace('{name}', host.displayName)}
              className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('settings.removeHost')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      {status === 'connected' ? (
        <Badge className="shrink-0 bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400">
          {t('settings.connected')}
        </Badge>
      ) : status === 'failed' ? (
        <Badge className="shrink-0 bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-400">
          {t('settings.probeFailed')}
        </Badge>
      ) : (
        <Badge variant="outline" className="shrink-0">
          {t('settings.notProbed')}
        </Badge>
      )}
    </div>
  )
}

export function ComputePanel({ onNavigate }: ComputePanelProps): React.JSX.Element {
  const { t } = useLanguage()
  const hosts = useComputeStore((state) => state.hosts)
  const isLoaded = useComputeStore((state) => state.isLoaded)
  const loadError = useComputeStore((state) => state.loadError)
  const loadHosts = useComputeStore((state) => state.loadHosts)
  const deleteHost = useComputeStore((state) => state.deleteHost)

  // A short-lived confirmation message shown after a delete (the prototype's "confirmation toast").
  const [toast, setToast] = useState<string | undefined>(undefined)

  // File browser modal state
  const [browserProviderId, setBrowserProviderId] = useState<string | undefined>(undefined)

  useEffect(() => {
    void loadHosts()
  }, [loadHosts])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(undefined), 4000)
    return () => window.clearTimeout(timer)
  }, [toast])

  const handleDelete = async (host: ComputeHost): Promise<void> => {
    await deleteHost(host.providerId)
    setToast(`Removed ${host.displayName}.`)
  }

  return (
    <SettingsPanelShell>
      <div className="mb-5 flex items-start gap-2 rounded-xl bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t('settings.computeConnectHint')}</span>
      </div>

      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-base font-medium text-foreground">{t('settings.sshHosts')}</h3>
          <p className="mt-0.5 max-w-2xl text-sm leading-5 text-muted-foreground">
            {t('settings.sshHostsDesc')}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          onClick={() => onNavigate({ kind: 'add' })}
        >
          <Plus className="size-4" aria-hidden="true" />
          {t('settings.addSshHost')}
        </Button>
      </div>

      {toast ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-foreground"
        >
          {toast}
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-2.5">
        {loadError ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {t('settings.computeLoadHostsFailed', { error: loadError })}
          </p>
        ) : !isLoaded ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t('settings.loadingHosts')}
          </p>
        ) : hosts.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {t('settings.noSshHostsYet')}
          </p>
        ) : (
          hosts.map((host) => (
            <HostCard
              key={host.providerId}
              host={host}
              onOpen={() => onNavigate({ kind: 'detail', providerId: host.providerId })}
              onDelete={() => void handleDelete(host)}
              onBrowse={() => setBrowserProviderId(host.providerId)}
            />
          ))
        )}
      </div>

      <FileBrowserModal
        open={browserProviderId !== undefined}
        onClose={() => setBrowserProviderId(undefined)}
        initialProviderId={browserProviderId}
      />

      <EngineMatrixSection />

      <InverseFoldingSection />

      <MolecularDynamicsSection />

      <ExternalComputeSection />
    </SettingsPanelShell>
  )
}
