import { useState } from 'react'
import { useLanguage } from '@/i18n'

import { ExternalTextLink } from '@/components/ExternalTextLink'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type {
  ClaudeInstallProgressEvent,
  ClaudeInstallSource,
  FrameworkInstallSourceId,
  FrameworkInstallSourceInfo
} from '../../../../shared/settings'
import { describeInstallProgress } from './claude-install-progress'
import { AgentInstallSourceMenu } from './AgentInstallSourceMenu'
import { RuntimeUninstallControl } from './RuntimeUninstallControl'

type AgentFrameworkCardProps = {
  // Brand mark in the vendor's standard color (lobehub icon component, e.g. <Claude.Color />).
  icon: React.ReactNode
  // Display name ("Claude Agent", "OpenCode", "Codex").
  name: string
  // One-line summary of what the agent is, shown under the name.
  description: React.ReactNode
  // Preflight-passed runtimes are selectable and sit in the Installed group.
  ready: boolean
  // Selectable is a separate question from ready: a bundled runtime (the built-in agent) is never
  // "not installed", its card just starts switched off, and it still has to be clickable to be turned on.
  selectable?: boolean
  // The selected runtime failed the full environment check, even if detection found no path.
  needsRepair: boolean
  // Detected version, rendered as a muted `vX.Y.Z` right after the name.
  version?: string
  // A runtime that ships as two pieces (the Codex ACP adapter plus the native Codex CLI it launches)
  // reports both: showing one number would hide which half is stale. Absent for single-binary runtimes.
  nativeVersion?: string
  // Label for the native half, shown as `… CLI vX.Y.Z` (localized; the adapter is the unlabelled one).
  nativeVersionLabel?: string
  // Resolved runtime/adapter path; its presence also gates the Uninstall control.
  path?: string
  // Repository/docs link shown under the path (e.g. the ACP adapter repo for ACP-based runtimes).
  sourceLabel: string
  sourceUrl: string
  // Explainer copy under a not-ready card (install/repair guidance).
  notReadyHint: React.ReactNode
  active: boolean
  onSelect: () => void
  // Selecting a broken runtime asks the panel to explain and offer repair; it never activates here.
  onRepairRequired?: () => void
  selectDisabled: boolean
  // Uninstall control wiring, shared across frameworks via RuntimeUninstallControl.
  uninstallCommand: string
  managed: boolean
  isUninstalling: boolean
  // A detect run is in flight (the section-level Re-detect triggers all frameworks at once).
  isDetecting: boolean
  // Whether an ACP prompt is currently running; forwarded to RuntimeUninstallControl.
  promptInFlight?: boolean
  onUninstall: () => void
  // Onboarding reuses the framework cards for selection/install, but runtime removal remains a
  // Settings-only action.
  showUninstall?: boolean
  // Overrides the "Not installed" badge. A runtime that ships with the app is never installed by the
  // user, so calling it "not installed" when it is merely switched off reads as a missing download.
  notReadyLabel?: string
  // Install menu + progress wiring (only meaningful on not-ready cards).
  installSources: FrameworkInstallSourceInfo[]
  // This runtime's own install slice from the store (progress/logs/error plus whether THIS card's
  // install runs, which flips the button to "Installing…").
  install: {
    isInstalling: boolean
    installLogs: string[]
    installProgress: ClaudeInstallProgressEvent | null
    installError?: string
  }
  // Global install-in-flight flag (any framework). RuntimeUninstallControl's contract locks every
  // card's Uninstall while ANY install runs; it also locks this card's Install menu.
  installRunning: boolean
  npmAvailable: boolean
  blockedInstallSources: Partial<Record<ClaudeInstallSource, string>>
  onInstall: (source: FrameworkInstallSourceId) => void
  // Extra inline control rendered under the description (the PureBio-agent runtime download line).
  extraContent?: React.ReactNode
}

// Unified agent-framework card for the settings Model panel. The whole card is the radio option
// that switches the active framework (only ready runtimes are selectable); the action column on
// the right carries exactly one action — Uninstall when ready, Repair when a detected runtime
// fails preflight, Install when nothing was detected — and stops clicks bubbling into a selection.
const AgentFrameworkCard = ({
  icon,
  name,
  description,
  ready,
  selectable,
  needsRepair,
  version,
  nativeVersion,
  nativeVersionLabel,
  path,
  sourceLabel,
  sourceUrl,
  notReadyHint,
  active,
  onSelect,
  onRepairRequired,
  selectDisabled,
  uninstallCommand,
  managed,
  isUninstalling,
  isDetecting,
  promptInFlight,
  onUninstall,
  showUninstall = true,
  notReadyLabel,
  installSources,
  install,
  installRunning,
  npmAvailable,
  blockedInstallSources,
  onInstall,
  extraContent
}: AgentFrameworkCardProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [showLog, setShowLog] = useState(false)

  // A runtime with a resolved path (even a broken one) shows its path/link and the Uninstall control.
  const found = Boolean(path)
  const repair = needsRepair || found
  const canRequestRepair = !ready && repair && Boolean(onRepairRequired)
  const canSelect = selectable ?? ready
  const activateCard = selectDisabled
    ? undefined
    : canSelect
      ? onSelect
      : canRequestRepair
        ? onRepairRequired
        : undefined

  const installing = install.isInstalling
  const installLogs = install.installLogs
  const installError = install.installError
  // Any framework's install (or any uninstall) locks this card's Install menu.
  const installLocked = installRunning || isUninstalling

  // Show the bar while this card's install runs; fall back to an indeterminate label before the
  // first progress tick arrives.
  const progress = install.installProgress
    ? describeInstallProgress(install.installProgress, t)
    : installing
      ? { label: t('common.starting') }
      : null
  const percent = progress?.fraction != null ? Math.round(progress.fraction * 100) : undefined

  // A failed install force-shows the log for triage; otherwise it stays behind the toggle.
  const logVisible = showLog || Boolean(installError)

  return (
    <Card
      role={canSelect ? 'radio' : canRequestRepair ? 'button' : undefined}
      aria-checked={canSelect ? active : undefined}
      aria-label={
        canSelect ? `Use ${name}` : canRequestRepair ? `Repair required for ${name}` : undefined
      }
      aria-disabled={(canSelect || canRequestRepair) && selectDisabled ? true : undefined}
      tabIndex={canSelect || canRequestRepair ? 0 : undefined}
      onClick={activateCard}
      onKeyDown={
        activateCard
          ? // Card selection and repair requests both support Space/Enter; Space would otherwise
            // scroll the page because the card itself is not a native button.
            (event) => {
              // Nested links and action buttons own their keyboard events; only the card's own focus
              // may activate selection or the explanatory repair dialog.
              if (event.target !== event.currentTarget) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                activateCard()
              }
            }
          : undefined
      }
      className={cn(
        'gap-0 rounded-lg py-0',
        (canSelect || canRequestRepair) && 'cursor-pointer transition-colors',
        // Unselected-but-selectable cards fill with a faint wash on hover to advertise the
        // whole-card click target; the active card keeps its primary tint instead.
        ((canSelect && !active) || canRequestRepair) && 'hover:bg-muted/60',
        (canSelect || canRequestRepair) && selectDisabled && 'pointer-events-none opacity-60',
        // Active gets the strongest treatment (primary ring + faint tint); a not-installed card
        // recedes with a dashed "placeholder" outline so the two groups read differently at a glance.
        ready && active && 'bg-primary/[0.04] ring-1 ring-primary',
        !ready && 'border-dashed bg-muted/40'
      )}
    >
      <CardContent className="p-3">
        <div className="flex items-start gap-3">
          {ready ? (
            <span
              aria-hidden="true"
              className={cn(
                'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                active ? 'border-primary' : 'border-muted-foreground/50'
              )}
            >
              {active ? <span className="size-2 rounded-full bg-primary" /> : null}
            </span>
          ) : null}
          <span
            aria-hidden="true"
            className={cn(
              'flex size-6 shrink-0 items-center justify-center',
              !ready && 'opacity-50'
            )}
          >
            {icon}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{name}</span>
              {version ? (
                <span className="shrink-0 text-xs text-muted-foreground">v{version}</span>
              ) : null}
              {nativeVersion ? (
                <span
                  data-testid="agent-native-version"
                  className="shrink-0 text-xs text-muted-foreground"
                >
                  {nativeVersionLabel} v{nativeVersion}
                </span>
              ) : null}
              {ready ? (
                active ? (
                  <Badge>{t('settings.active')}</Badge>
                ) : (
                  <Badge variant="secondary">{t('settings.installed')}</Badge>
                )
              ) : repair ? (
                // A detected-but-broken runtime (preflight failed) is not "not installed".
                <Badge
                  variant="outline"
                  className="border-amber-500/40 text-amber-600 dark:text-amber-400"
                >
                  {t('settings.needsRepair')}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-muted-foreground">
                  {notReadyLabel ?? t('settings.notInstalled')}
                </Badge>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
            {extraContent}
            {found ? (
              <div className="mt-1.5 space-y-1">
                <code
                  className="block w-fit max-w-full truncate rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/80"
                  title={path}
                >
                  {path}
                </code>
                {/* The repo link is informational — keep it from toggling the framework selection. */}
                <div onClick={(event) => event.stopPropagation()}>
                  <ExternalTextLink href={sourceUrl} className="text-xs">
                    {sourceLabel}
                  </ExternalTextLink>
                </div>
              </div>
            ) : null}
          </div>
          {/* Actions live outside the selection gesture: clicks here must not switch frameworks.
              Exactly one action per card: Uninstall when ready, Repair when detected-but-broken,
              Install when nothing was detected. */}
          {!ready || showUninstall ? (
            <div
              className="flex shrink-0 items-center gap-2"
              onClick={(event) => event.stopPropagation()}
            >
              {ready ? (
                <RuntimeUninstallControl
                  label={name}
                  uninstallCommand={uninstallCommand}
                  managed={managed}
                  active={active}
                  isUninstalling={isUninstalling}
                  isDetecting={isDetecting}
                  // Global by contract: an install of ANY framework locks every card's Uninstall.
                  isInstalling={installRunning}
                  promptInFlight={promptInFlight}
                  onUninstall={onUninstall}
                />
              ) : installSources.length === 0 ? null : ( // with zero sources would be a button that cannot do anything. // to offer; the not-ready hint already says how to install it by hand, and an install menu // A detection-only framework (no managed or scripted install this version) has no sources
                <AgentInstallSourceMenu
                  name={name}
                  label={repair ? t('repair.repairAria') : t('settings.install')}
                  sources={installSources}
                  installing={installing}
                  disabled={installLocked}
                  npmAvailable={npmAvailable}
                  blockedInstallSources={blockedInstallSources}
                  onInstall={onInstall}
                />
              )}
            </div>
          ) : null}
        </div>

        {!ready ? (
          <div className="mt-2 space-y-3">
            <p className="text-xs text-muted-foreground">{notReadyHint}</p>

            {progress ? (
              // Determinate bar when the installer reports bytes, indeterminate slide otherwise —
              // same markup and `install-progress-indeterminate` animation as the legacy install card.
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{progress.label}</span>
                  {percent != null ? <span>{percent}%</span> : null}
                </div>
                <div
                  role="progressbar"
                  aria-label={t('settings.installProgress')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  data-indeterminate={percent == null ? 'true' : undefined}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className={
                      percent != null
                        ? 'h-full rounded-full bg-primary transition-[width] duration-300'
                        : 'install-progress-indeterminate h-full w-1/3 rounded-full bg-primary'
                    }
                    style={percent != null ? { width: `${percent}%` } : undefined}
                  />
                </div>
              </div>
            ) : null}

            {installError ? (
              <p className="text-xs text-destructive" role="alert">
                {installError}
              </p>
            ) : null}

            {installLogs.length > 0 ? (
              <div>
                {!installError ? (
                  <button
                    type="button"
                    onClick={() => setShowLog((visible) => !visible)}
                    className="text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    {logVisible ? t('settings.hideLog') : t('settings.showLog')}
                  </button>
                ) : null}
                {logVisible ? (
                  <pre
                    className="mt-2 max-h-48 overflow-auto rounded-lg bg-foreground/5 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-foreground/80"
                    aria-label={t('settings.installLog')}
                  >
                    {installLogs.join('')}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

export { AgentFrameworkCard }
