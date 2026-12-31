import { useCallback, useEffect, useRef, useState } from 'react'
import { useLanguage } from '@/i18n'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { ExternalTextLink } from '@/components/ExternalTextLink'
import { Button } from '@/components/ui/button'
import { selectAnyInstalling, useSettingsStore } from '@/stores/settings-store'
import type {
  AgentFrameworkId,
  AgentRuntimeId,
  ClaudeInstallResult,
  ClaudeInstallSource,
  FrameworkInstallSourceInfo,
  FrameworkInstallSourceId
} from '../../../../shared/settings'
import {
  isAgentFrameworkId,
  getClaudeInstallSources,
  getCodebuddyInstallSources,
  getDeepSeekHarnessInstallSources,
  getHermesInstallSources,
  isClaudeInstallSource,
  getCodexInstallSources,
  getOpencodeInstallSources
} from '../../../../shared/settings'
import { AgentFrameworkCard } from './AgentFrameworkCard'
import { PureBioRuntimeControl } from './PureBioRuntimeControl'
import { ModelFrameworkCompatibilityAlert } from './ModelFrameworkCompatibilityAlert'
import { AgentFrameworkIcon } from './provider-icons'
import { RepairFrameworkDialog } from './RepairFrameworkDialog'
import { SettingsSection } from './SettingsLayout'
import { SwitchFrameworkDialog } from './SwitchFrameworkDialog'
import { UninstallRuntimeDialog } from './UninstallRuntimeDialog'
import { localizeMainMessage } from '@/lib/main-message-catalog'
import { usePureBioRuntime } from './use-purebio-runtime'
import { SettingsPanelShell } from './SettingsPanelShell'

// The agent frameworks the settings page manages, keyed by their short name (used for the
// uninstall dialog target and the framework card descriptors).
type FrameworkKey =
  'builtin' | 'claude' | 'opencode' | 'codex' | 'codebuddy' | 'hermes' | 'deepseek-harness'

type AgentPanelProps = {
  variant?: 'settings' | 'onboarding'
  title: string
  description: React.ReactNode
}

type OnboardingSwitchRequest = {
  target: AgentFrameworkId
  intentVersion: number
}

// The Agent settings panel: agent-framework management end to end — detection, install, uninstall,
// and the active-framework switch. Callers supply the heading copy while runtime behavior stays
// store-driven; uninstall and switch confirmations live here because only these cards trigger them.
const AgentPanel = ({
  variant = 'settings',
  title,
  description
}: AgentPanelProps): React.JSX.Element => {
  const { t } = useLanguage()
  const isOnboarding = variant === 'onboarding'
  const claude = useSettingsStore((state) => state.claude)
  const preflight = useSettingsStore((state) => state.preflight)
  const isDetectingClaude = useSettingsStore((state) => state.isDetectingClaude)
  const agentFrameworkId = useSettingsStore((state) => state.agentFrameworkId)
  const agentFrameworks = useSettingsStore((state) => state.agentFrameworks)
  const setAgentFramework = useSettingsStore((state) => state.setAgentFramework)
  const opencode = useSettingsStore((state) => state.opencode)
  const isDetectingOpencode = useSettingsStore((state) => state.isDetectingOpencode)
  const detectOpencode = useSettingsStore((state) => state.detectOpencode)
  const installOpencode = useSettingsStore((state) => state.installOpencode)
  const codebuddy = useSettingsStore((state) => state.codebuddy)
  const hermes = useSettingsStore((state) => state.hermes)
  const deepseekHarness = useSettingsStore((state) => state.deepseekHarness)
  const isDetectingCodebuddy = useSettingsStore((state) => state.isDetectingCodebuddy)
  const detectCodebuddy = useSettingsStore((state) => state.detectCodebuddy)
  const codex = useSettingsStore((state) => state.codex)
  const isDetectingCodex = useSettingsStore((state) => state.isDetectingCodex)
  const detectCodex = useSettingsStore((state) => state.detectCodex)
  const installCodex = useSettingsStore((state) => state.installCodex)
  const installCodebuddy = useSettingsStore((state) => state.installCodebuddy)
  const installHermes = useSettingsStore((state) => state.installHermes)
  const installDeepSeekHarness = useSettingsStore((state) => state.installDeepSeekHarness)
  // Per-runtime install slices: each card renders only its own progress/logs/error (issue #278).
  const claudeInstall = useSettingsStore((state) => state.installStates['claude-code'])
  const opencodeInstall = useSettingsStore((state) => state.installStates.opencode)
  const codebuddyInstall = useSettingsStore((state) => state.installStates.codebuddy)
  const hermesInstall = useSettingsStore((state) => state.installStates.hermes)
  const deepseekHarnessInstall = useSettingsStore(
    (state) => state.installStates['deepseek-harness']
  )
  const detectDeepSeekHarness = useSettingsStore((state) => state.detectDeepSeekHarness)
  const isDetectingDeepSeekHarness = useSettingsStore((state) => state.isDetectingDeepSeekHarness)
  const detectHermes = useSettingsStore((state) => state.detectHermes)
  const isDetectingHermes = useSettingsStore((state) => state.isDetectingHermes)
  const codexInstall = useSettingsStore((state) => state.installStates.codex)
  // The app's own runtime is a preference, not an installed CLI: its card carries the toggle.
  const builtinAgent = useSettingsStore((state) => state.builtinAgent)
  // Downloadable runtime state for the PureBio-agent card: null until the first read answers.
  const pureBioRuntime = usePureBioRuntime()
  // Unknown while the first read has not answered (or in windows without the bridge) counts as usable so
  // nothing changes for surfaces that never show the download state.
  const pureBioRuntimeUsable =
    pureBioRuntime.view === null || pureBioRuntime.view.status === 'installed'
  const setBuiltinAgent = useSettingsStore((state) => state.setBuiltinAgent)
  // Any install running locks the framework selector and every card's uninstall button.
  const anyInstalling = useSettingsStore(selectAnyInstalling)
  const npmAvailable = useSettingsStore((state) => state.npmAvailable)
  const claudeManaged = useSettingsStore((state) => state.claudeManaged)
  const opencodeManaged = useSettingsStore((state) => state.opencodeManaged)
  const codebuddyManaged = useSettingsStore((state) => state.codebuddyManaged)
  const codexManaged = useSettingsStore((state) => state.codexManaged)
  const repairRuntime = useSettingsStore((state) => state.repairRuntime)
  const repairInstall = useSettingsStore((state) => state.installStates[state.agentFrameworkId])
  const runtimeRepairPending = repairInstall?.isInstalling === true
  const uninstallClaude = useSettingsStore((state) => state.uninstallClaude)
  const uninstallOpencode = useSettingsStore((state) => state.uninstallOpencode)
  const uninstallCodex = useSettingsStore((state) => state.uninstallCodex)
  const detectClaude = useSettingsStore((state) => state.detectClaude)
  const installClaude = useSettingsStore((state) => state.installClaude)
  const checkEnvironment = useSettingsStore((state) => state.checkEnvironment)
  const environmentCheck = useSettingsStore((state) => state.environmentCheck)
  const environmentCheckError = useSettingsStore((state) => state.environmentCheckError)
  const selectedEnvironmentCheck =
    environmentCheck?.agentFrameworkId === agentFrameworkId ? environmentCheck : undefined

  // Track whether an ACP prompt is currently running so the uninstall (a destructive teardown) can be
  // blocked while a task uses the runtime. Settings fails closed until the first snapshot arrives;
  // onboarding hides uninstall entirely, so it does not need this unrelated ACP subscription.
  const [promptInFlight, setPromptInFlight] = useState(!isOnboarding)
  useEffect(() => {
    if (isOnboarding) return

    let mounted = true
    // A live onState broadcast is always fresher than the initial getState() read. Subscribing first
    // is NOT enough — getState() is async, so a live event can arrive before the snapshot resolves and
    // then be clobbered by the stale snapshot when it lands. Latch the first live event and drop any
    // getState() result that arrives after it, so live state always wins the race.
    let liveEventSeen = false
    const removeListener = window.api.acp.onState((s) => {
      if (!mounted) return
      liveEventSeen = true
      setPromptInFlight(s.promptInFlight)
    })
    void window.api.acp.getState().then((s) => {
      if (mounted && !liveEventSeen) setPromptInFlight(s.promptInFlight)
    })
    return () => {
      mounted = false
      removeListener()
    }
  }, [isOnboarding])

  // The app-managed runtime pending an uninstall confirmation (null = dialog closed), plus the
  // in-flight flag so the dialog and status cards can show progress and stay locked during removal.
  const [pendingUninstall, setPendingUninstall] = useState<FrameworkKey | null>(null)
  const [pendingRepair, setPendingRepair] = useState<FrameworkKey | null>(null)
  const [isUninstalling, setIsUninstalling] = useState(false)
  // The framework the user picked (via a card) but hasn't confirmed switching to yet.
  const [pendingSwitch, setPendingSwitch] = useState<AgentFrameworkId | null>(null)
  const [isSwitching, setIsSwitching] = useState(false)
  const [frameworkDetectionError, setFrameworkDetectionError] = useState<string | undefined>()
  const [installActionError, setInstallActionError] = useState<string | undefined>()
  const onboardingAutoSelectAttempted = useRef(false)
  const onboardingSwitchInFlight = useRef(false)
  const onboardingUserIntentVersion = useRef(0)
  const onboardingPendingSwitch = useRef<OnboardingSwitchRequest | null>(null)
  const settingsSwitchInFlight = useRef(false)

  // Removes the app-managed runtime for the framework awaiting confirmation, then closes the dialog.
  // The store applies the refreshed snapshot (which may auto-switch the active framework) and main
  // reconnects the agent, so the cards and readiness gate update without a manual re-detect.
  const handleConfirmUninstall = async (): Promise<void> => {
    if (!pendingUninstall) return
    // Revalidate at confirm time: a prompt may have started after the dialog opened (the card control
    // disables live, but an already-open dialog wouldn't). Uninstalling the runtime out from under a
    // running task is exactly what the guard prevents, so close the dialog instead of proceeding.
    if (promptInFlight) {
      setPendingUninstall(null)
      return
    }

    setIsUninstalling(true)

    try {
      if (pendingUninstall === 'claude') await uninstallClaude()
      else if (pendingUninstall === 'opencode') await uninstallOpencode()
      else if (pendingUninstall === 'hermes') {
        // Detection-only framework: the app never installed it, so there is no managed runtime to remove.
        // Its card is marked unmanaged and shows the uninstall command instead of this dialog.
        setPendingUninstall(null)
        return
      } else await uninstallCodex()

      setPendingUninstall(null)
    } finally {
      setIsUninstalling(false)
    }
  }

  // Every onboarding switch runs through one queue. A later explicit choice replaces the pending
  // target and runs after the current IPC, so an older response cannot overwrite the user's intent.
  const drainOnboardingSwitches = useCallback(async (): Promise<void> => {
    if (onboardingSwitchInFlight.current) return

    onboardingSwitchInFlight.current = true
    setIsSwitching(true)
    try {
      while (onboardingPendingSwitch.current) {
        const request = onboardingPendingSwitch.current
        onboardingPendingSwitch.current = null

        if (request.intentVersion !== onboardingUserIntentVersion.current) continue

        if (useSettingsStore.getState().agentFrameworkId !== request.target) {
          try {
            await setAgentFramework(request.target)
          } catch {
            // The store already records safe feedback. Do not inspect the still-selected old
            // framework; continue only if a newer user intent was queued during the failed IPC.
            continue
          }
        }

        // If the user changed their mind during the IPC, immediately apply the newer queued target.
        if (request.intentVersion !== onboardingUserIntentVersion.current) continue
        await checkEnvironment({ force: true })
      }
    } finally {
      onboardingSwitchInFlight.current = false
      setIsSwitching(false)
    }
  }, [checkEnvironment, setAgentFramework])

  const queueOnboardingSwitch = useCallback(
    (target: AgentFrameworkId, intentVersion = onboardingUserIntentVersion.current): void => {
      // Invalidate readiness immediately: until this switch is saved and checked, the previous
      // framework's successful result must not leave onboarding's Continue gate enabled.
      useSettingsStore.setState({ environmentCheck: undefined, environmentCheckError: undefined })
      onboardingPendingSwitch.current = { target, intentVersion }
      void drainOnboardingSwitches()
    },
    [drainOnboardingSwitches]
  )

  // Settings keeps its confirmation dialog. Onboarding records every card click as a newer intent,
  // including a click back to the framework that was active before an automatic switch.
  const requestSwitch = (target: AgentFrameworkId): void => {
    if (isOnboarding) {
      onboardingUserIntentVersion.current += 1
      queueOnboardingSwitch(target, onboardingUserIntentVersion.current)
      return
    }

    if (target !== agentFrameworkId) {
      setFrameworkDetectionError(undefined)
      setInstallActionError(undefined)
      setPendingSwitch(target)
    }
  }

  const confirmSwitch = async (): Promise<void> => {
    const target = pendingSwitch
    setPendingSwitch(null)
    if (!target || settingsSwitchInFlight.current) return

    settingsSwitchInFlight.current = true
    setIsSwitching(true)
    try {
      await setAgentFramework(target)
      // Framework detection updates the cards; the full pass owns the Home repair alert.
      await checkEnvironment({ force: true })
    } catch {
      // The Settings-level alert owns the failure copy. Stopping here prevents a stale environment
      // check and consumes the event-handler rejection after the store has recorded diagnostics.
      return
    } finally {
      settingsSwitchInFlight.current = false
      setIsSwitching(false)
    }
  }

  const activeFramework = agentFrameworks.find((framework) => framework.id === agentFrameworkId)
  const pendingSwitchName = agentFrameworks.find(
    (framework) => framework.id === pendingSwitch
  )?.displayName

  // First-run users should land on a runtime they can actually use. Registry order is the stable
  // tie-breaker, and this onboarding-only preference never changes Settings selection behavior.
  useEffect(() => {
    if (
      !isOnboarding ||
      onboardingAutoSelectAttempted.current ||
      onboardingUserIntentVersion.current > 0
    ) {
      return
    }

    const readyByFramework: Record<AgentFrameworkId, boolean> = {
      'claude-code': preflight.claudeReady,
      opencode: preflight.opencodeReady,
      codex: preflight.codexReady,
      codebuddy: preflight.codebuddyReady,
      hermes: preflight.hermesReady,
      'deepseek-harness': preflight.deepseekHarnessReady
    }
    if (readyByFramework[agentFrameworkId]) return

    const installedFramework = agentFrameworks.find((framework) => readyByFramework[framework.id])
    if (!installedFramework) return

    onboardingAutoSelectAttempted.current = true
    queueOnboardingSwitch(installedFramework.id)
  }, [
    agentFrameworkId,
    agentFrameworks,
    isOnboarding,
    preflight.claudeReady,
    preflight.codebuddyReady,
    preflight.codexReady,
    preflight.hermesReady,
    preflight.deepseekHarnessReady,
    preflight.opencodeReady,
    queueOnboardingSwitch
  ])

  // The section-level Re-detect re-scans all three frameworks at once; the per-card detect buttons
  // were removed in favor of this single action.
  const isDetectingAnyFramework =
    isDetectingClaude ||
    isDetectingOpencode ||
    isDetectingCodebuddy ||
    isDetectingCodex ||
    isDetectingHermes ||
    isDetectingDeepSeekHarness
  const handleDetectAllFrameworks = async (): Promise<void> => {
    setFrameworkDetectionError(undefined)
    setInstallActionError(undefined)
    // A non-selected runtime may be broken independently of the framework the user is configuring.
    // Wait for every detector, then refresh the selected environment even when one detector rejected.
    const results = await Promise.allSettled([
      detectClaude(),
      detectOpencode(),
      detectCodebuddy(),
      detectCodex(),
      // Hermes is detected from PATH only in this version; including it here is what lets its card ever
      // leave the not-ready state.
      detectHermes(),
      // Sixth framework: without this the DeepSeek Harness card could never leave "not ready" when the
      // server was installed outside the app.
      detectDeepSeekHarness()
    ])
    await checkEnvironment({ force: true })

    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    if (failure) {
      setFrameworkDetectionError(
        failure.reason instanceof Error
          ? failure.reason.message
          : t('settings.agentRuntimesNotDetected')
      )
    }
  }

  // One descriptor per agent framework, in canonical display order. Cards are grouped by install
  // state (Installed / Available) below, preserving this order within each group. The source link
  // points at each agent's own repository — for Codex that is the ACP adapter repo, since the app
  // talks to Codex through the agentclientprotocol/codex-acp bridge.
  type FrameworkCardModel = {
    key: FrameworkKey
    frameworkId: AgentRuntimeId
    name: string
    icon: React.ReactNode
    description: string
    ready: boolean
    selectable?: boolean
    version?: string
    // Two-piece runtimes (Codex) report both halves; single-binary runtimes leave these unset.
    nativeVersion?: string
    nativeVersionLabel?: string
    path?: string
    sourceLabel: string
    sourceUrl: string
    notReadyHint: React.ReactNode
    uninstallCommand: string
    managed: boolean
    installSources: FrameworkInstallSourceInfo[]
    // This runtime's own install slice from the store (per-runtime install state, issue #278) —
    // each card renders only its own progress/logs/error.
    install: typeof claudeInstall
    onInstall: (source: FrameworkInstallSourceId) => Promise<ClaudeInstallResult | undefined>
    // Control rendered inside the card body (PureBio-agent's runtime download line).
    extraContent?: React.ReactNode
  }

  // Nothing to install, so every field stays inert; the card renders no install menu for an empty list.
  // Typed by the card prop it feeds — consumers must not reach into the runtime slice for its types.
  const builtinInstall = {
    isInstalling: false,
    installLogs: [],
    installProgress: null,
    installError: undefined
  }

  const frameworkCards: FrameworkCardModel[] = [
    {
      // PureBio-agent is a downloadable runtime: the card carries its download/status line (`extraContent`)
      // and is only selectable once the bundle is installed and verifies. It is listed first so the runtime
      // the product centres on is not the one the user cannot see.
      key: 'builtin',
      frameworkId: 'builtin',
      name: t('settings.agentBuiltinRuntimeName'),
      icon: <AgentFrameworkIcon frameworkId="builtin" size={24} />,
      description: t('settings.agentBuiltinRuntimeDesc'),
      // Ready only when the switch is on and the runtime is installed: off is a real state the grouping can
      // show, and not-installed is a different one (the download line below the description).
      ready: builtinAgent.enabled && pureBioRuntimeUsable,
      selectable: pureBioRuntimeUsable,
      sourceLabel: t('settings.agentBuiltinBundled'),
      sourceUrl: 'https://purescience.work',
      notReadyHint: pureBioRuntimeUsable
        ? t('settings.agentBuiltinRuntimeOffHint')
        : t('settings.agentBuiltinNeedsDownloadHint'),
      uninstallCommand: '',
      managed: false,
      installSources: [],
      install: builtinInstall,
      onInstall: () => Promise.resolve(undefined),
      extraContent: (
        <PureBioRuntimeControl
          view={pureBioRuntime.view}
          installing={pureBioRuntime.installing}
          removing={pureBioRuntime.removing}
          error={pureBioRuntime.error}
          install={pureBioRuntime.install}
          remove={pureBioRuntime.remove}
        />
      )
    },
    {
      key: 'claude',
      frameworkId: 'claude-code',
      name: t('settings.agentClaudeName'),
      icon: <AgentFrameworkIcon frameworkId="claude-code" size={24} />,
      description: t('settings.agentClaudeDesc'),
      ready: preflight.claudeReady,
      version: claude.version,
      path: claude.resolvedPath,
      sourceLabel: 'anthropics/claude-code',
      sourceUrl: 'https://github.com/anthropics/claude-code',
      notReadyHint: t('settings.agentClaudeNotReady'),
      uninstallCommand: 'npm uninstall -g @anthropic-ai/claude-code',
      managed: claudeManaged,
      installSources: getClaudeInstallSources(window.api?.platform),
      install: claudeInstall,
      onInstall: (source) =>
        isClaudeInstallSource(source)
          ? installClaude(
              source,
              isOnboarding && source === 'managed'
                ? selectedEnvironmentCheck?.recommendedRegistry
                : undefined
            )
          : Promise.resolve(undefined)
    },
    {
      key: 'opencode',
      frameworkId: 'opencode',
      name: t('settings.agentOpencodeName'),
      icon: <AgentFrameworkIcon frameworkId="opencode" size={24} />,
      description: t('settings.agentOpencodeDesc'),
      ready: preflight.opencodeReady,
      version: opencode.version,
      path: opencode.resolvedPath,
      sourceLabel: 'anomalyco/opencode',
      sourceUrl: 'https://github.com/anomalyco/opencode',
      notReadyHint: (
        <>
          {t('settings.agentOpencodeNotReady')}
          <ExternalTextLink href="https://opencode.ai/docs">opencode.ai/docs</ExternalTextLink>)
          {t('settings.andRedetect')}
        </>
      ),
      uninstallCommand: 'npm uninstall -g opencode-ai',
      managed: opencodeManaged,
      installSources: getOpencodeInstallSources(window.api?.platform),
      install: opencodeInstall,
      onInstall: (source) =>
        isClaudeInstallSource(source) ? installOpencode(source) : Promise.resolve(undefined)
    },
    {
      key: 'codex',
      frameworkId: 'codex',
      name: t('settings.agentCodexName'),
      icon: <AgentFrameworkIcon frameworkId="codex" size={24} />,
      description: t('settings.agentCodexDesc'),
      ready: preflight.codexReady,
      // Both halves of the Codex runtime, side by side: the adapter the app launches and the native
      // CLI it drives (P3-9 / 3.2 — the probe already reported the pair, only the adapter was shown).
      version: codex.version,
      nativeVersion: codex.nativeVersion,
      nativeVersionLabel: t('settings.agentCodexNativeCli'),
      path: codex.resolvedPath,
      sourceLabel: 'agentclientprotocol/codex-acp',
      sourceUrl: 'https://github.com/agentclientprotocol/codex-acp',
      notReadyHint: codex.resolvedPath
        ? t('settings.adapterDetectionFailed')
        : t('settings.agentCodexNotReady'),
      uninstallCommand: 'npm uninstall -g @agentclientprotocol/codex-acp',
      managed: codexManaged,
      installSources: getCodexInstallSources(),
      install: codexInstall,
      // Codex has no official-script source; the guard keeps the shared install-source type happy.
      onInstall: (source) => {
        if (isClaudeInstallSource(source) && source !== 'official-script')
          return installCodex(source)
        return Promise.resolve(undefined)
      }
    },
    {
      key: 'codebuddy',
      frameworkId: 'codebuddy',
      name: t('settings.agentCodeBuddyName'),
      icon: <AgentFrameworkIcon frameworkId="codebuddy" size={24} />,
      description: t('settings.agentCodeBuddyDesc'),
      ready: preflight.codebuddyReady,
      version: codebuddy.version,
      path: codebuddy.resolvedPath,
      sourceLabel: 'TencentAI/codebuddy-code',
      sourceUrl: 'https://github.com/TencentAI/codebuddy-code',
      notReadyHint: t('settings.agentCodeBuddyNotReady'),
      uninstallCommand: 'npm uninstall -g @tencent-ai/codebuddy-code',
      managed: codebuddyManaged,
      installSources: getCodebuddyInstallSources(),
      install: codebuddyInstall,
      // CodeBuddy has exactly one source, so any press installs. The previous guard returned undefined for
      // every source that was not the literal 'npm' and the card's button then did nothing — which is what
      // "CodeBuddy can only be installed by hand" looked like from the outside.
      onInstall: () => installCodebuddy()
    },
    {
      key: 'hermes',
      frameworkId: 'hermes',
      name: t('settings.agentHermesName'),
      icon: <AgentFrameworkIcon frameworkId="hermes" size={24} />,
      description: t('settings.agentHermesDesc'),
      ready: preflight.hermesReady,
      version: hermes.version,
      path: hermes.resolvedPath,
      sourceLabel: 'pipx / PyPI',
      sourceUrl: 'https://pypi.org/project/hermes-agent/',
      notReadyHint: t('settings.agentHermesNotReady'),
      uninstallCommand: 'pipx uninstall hermes-agent',
      // Installed by pipx, not by the app: there is no app-managed copy to uninstall.
      managed: false,
      installSources: getHermesInstallSources(),
      install: hermesInstall,
      onInstall: (source) => {
        if (source !== 'pipx') return Promise.resolve(undefined)
        return installHermes()
      }
    },
    {
      key: 'deepseek-harness',
      frameworkId: 'deepseek-harness',
      name: t('settings.agentDeepSeekHarnessName'),
      icon: <AgentFrameworkIcon frameworkId="deepseek-harness" size={24} />,
      description: t('settings.agentDeepSeekHarnessDesc'),
      ready: preflight.deepseekHarnessReady,
      version: deepseekHarness.version,
      path: deepseekHarness.resolvedPath,
      sourceLabel: 'npm / ACP',
      sourceUrl: 'https://www.npmjs.com/package/deepseek-harness-acp',
      notReadyHint: t('settings.agentDeepSeekHarnessNotReady'),
      uninstallCommand: 'npm uninstall -g deepseek-harness-acp',
      // Installed by npm, not copied into app storage, so there is no managed copy to remove.
      managed: false,
      installSources: getDeepSeekHarnessInstallSources(),
      install: deepseekHarnessInstall,
      onInstall: (source) => {
        if (source !== 'npm') return Promise.resolve(undefined)
        return installDeepSeekHarness()
      }
    }
  ]

  const installedFrameworks = frameworkCards.filter((card) => card.ready)
  const availableFrameworks = frameworkCards.filter((card) => !card.ready)

  // Environment blockers disable only the sources they invalidate. Official scripts remain a
  // usable fallback when managed registry access or the local managed installer is unavailable.
  const blockedInstallSources: Partial<Record<ClaudeInstallSource, string>> = {}
  const installBlockers =
    selectedEnvironmentCheck?.checks.filter(
      (check) =>
        check.status === 'failed' && (check.id === 'system' || check.id === 'install-network')
    ) ?? []
  const agentCheckFailures =
    selectedEnvironmentCheck?.checks.filter(
      (check) => check.id === 'agent' && check.status === 'failed'
    ) ?? []
  const failedCheckIds = new Set(
    selectedEnvironmentCheck?.checks
      .filter((check) => check.status === 'failed')
      .map((check) => check.id) ?? []
  )
  if (failedCheckIds.has('system')) {
    blockedInstallSources.managed = t('settings.systemRequirementsNotMet')
  }
  if (failedCheckIds.has('install-network')) {
    blockedInstallSources.managed ??= t('settings.installationNetworkUnavailable')
    blockedInstallSources.npm = t('settings.installationNetworkUnavailable')
  }

  // First-run installation selects the newly-ready runtime only when no usable runtime existed at
  // the start. Otherwise installation/repair preserves the active framework and only refreshes the
  // environment gate; Settings always follows that non-stealing behavior.
  const installFramework = async (
    card: FrameworkCardModel,
    source: FrameworkInstallSourceId
  ): Promise<void> => {
    setInstallActionError(undefined)
    setFrameworkDetectionError(undefined)
    const shouldActivateAfterInstall = isOnboarding && installedFrameworks.length === 0
    const intentVersion = isOnboarding
      ? (onboardingUserIntentVersion.current += 1)
      : onboardingUserIntentVersion.current
    let result: ClaudeInstallResult | undefined
    try {
      result = await card.onInstall(source)
    } catch (error) {
      // The store already preserves runtime logs/error for real IPC failures. This panel-level
      // message also covers unexpected caller failures without leaking an unhandled event promise.
      setInstallActionError(
        error instanceof Error
          ? localizeMainMessage(t, error.message)
          : t('settings.installerCouldNotStart')
      )
      return
    }
    if (!result?.ok) return

    // Settings repairs the currently-selected runtime in place. Re-run every environment check so
    // Home and the repair badges reflect the authoritative post-install state immediately.
    if (!isOnboarding) {
      await checkEnvironment({ force: true })
      return
    }

    if (!shouldActivateAfterInstall) {
      await checkEnvironment({ force: true })
      return
    }

    // A newer card click wins even if it lands between install completion and this first-runtime
    // activation. The queued switch owns the environment recheck after activation.
    if (intentVersion !== onboardingUserIntentVersion.current) return
    // Only an installed CLI becomes the active backend; the built-in runtime is activated by its switch.
    if (isAgentFrameworkId(card.frameworkId)) {
      queueOnboardingSwitch(card.frameworkId, intentVersion)
    }
  }

  const cardNeedsRepair = (card: FrameworkCardModel): boolean =>
    Boolean(card.path) ||
    (!isOnboarding &&
      selectedEnvironmentCheck?.agentFrameworkId === card.frameworkId &&
      selectedEnvironmentCheck.checks.some(
        (check) => check.id === 'agent' && check.status === 'failed'
      ))

  const pendingRepairCard = frameworkCards.find((card) => card.key === pendingRepair)

  // Maps one framework descriptor to its card, wiring in the panel-level concerns: radio selection
  // (via the switch confirmation), the uninstall dialog, and the per-runtime install slice that
  // drives the card's own progress UI (anyInstalling still locks selection and uninstall globally).
  const renderFrameworkCard = (card: FrameworkCardModel): React.JSX.Element => {
    // ACP cards resolve to a framework id; the built-in runtime has none, so selection on it turns the
    // preference on rather than switching which CLI the app launches.
    const acpFrameworkId = isAgentFrameworkId(card.frameworkId) ? card.frameworkId : undefined
    return (
      <AgentFrameworkCard
        key={card.key}
        icon={card.icon}
        name={card.name}
        description={card.description}
        ready={card.ready}
        selectable={card.selectable}
        needsRepair={acpFrameworkId ? cardNeedsRepair(card) : false}
        version={card.version}
        nativeVersion={card.nativeVersion}
        nativeVersionLabel={card.nativeVersionLabel}
        path={card.path}
        sourceLabel={card.sourceLabel}
        sourceUrl={card.sourceUrl}
        notReadyHint={card.notReadyHint}
        // 只有一个是「正在用的」：内置运行时开着的时候，任何 CLI 卡都不算 активный —— 否则界面上
        // 两盏灯同时亮，用户只能猜哪一条真的在跑（这正是「必须先选 Claude Code 再开 PureBio」的观感来源）。
        active={
          acpFrameworkId
            ? !builtinAgent.enabled && agentFrameworkId === acpFrameworkId
            : builtinAgent.enabled
        }
        onSelect={() => {
          if (acpFrameworkId) {
            // 选 CLI 就是「不用内置了」：先把内置关掉再切后端，否则新会话仍然跑在 PureBio-agent 上，
            // 而界面已经换成 Claude Code —— 那是最坏的一种不一致。
            const switching = async (): Promise<void> => {
              if (builtinAgent.enabled) {
                await setBuiltinAgent({ enabled: false, percent: builtinAgent.percent })
              }
              requestSwitch(acpFrameworkId)
            }
            void switching()
            return
          }
          void setBuiltinAgent({ enabled: !builtinAgent.enabled, percent: builtinAgent.percent })
        }}
        onRepairRequired={
          acpFrameworkId && cardNeedsRepair(card) ? () => setPendingRepair(card.key) : undefined
        }
        selectDisabled={
          anyInstalling ||
          isUninstalling ||
          (!isOnboarding && isSwitching) ||
          (isOnboarding && isDetectingAnyFramework)
        }
        uninstallCommand={card.uninstallCommand}
        managed={card.managed}
        isUninstalling={isUninstalling && pendingUninstall === card.key}
        isDetecting={isDetectingAnyFramework}
        promptInFlight={promptInFlight}
        onUninstall={() => setPendingUninstall(card.key)}
        showUninstall={!isOnboarding && Boolean(acpFrameworkId)}
        notReadyLabel={
          acpFrameworkId
            ? undefined
            : pureBioRuntimeUsable
              ? t('settings.agentBuiltinRuntimeOff')
              : undefined
        }
        installSources={card.installSources}
        install={card.install}
        installRunning={anyInstalling || (!isOnboarding && isSwitching)}
        npmAvailable={npmAvailable}
        blockedInstallSources={
          acpFrameworkId && acpFrameworkId === agentFrameworkId ? blockedInstallSources : {}
        }
        onInstall={(source) => void installFramework(card, source)}
        extraContent={card.extraContent}
      />
    )
  }

  return (
    <SettingsPanelShell className="divide-y divide-border">
      {/* The runtime cards double as the framework selector: pick a card to make it the active
          backend (confirmed, since it starts a fresh session). Cards are grouped by install state
          so management (Installed) and acquisition (Available) don't compete for attention — but
          the active runtime can't be uninstalled (switch to the other one first). */}
      <SettingsSection
        title={title}
        aria-label={title}
        description={description}
        actionClassName="ml-auto"
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleDetectAllFrameworks()}
            disabled={isDetectingAnyFramework || anyInstalling || isUninstalling || isSwitching}
          >
            <RefreshCw
              className={isDetectingAnyFramework ? 'animate-spin' : ''}
              aria-hidden="true"
            />
            {isDetectingAnyFramework ? t('settings.detecting') : t('settings.redetect')}
          </Button>
        }
      >
        <div className="space-y-5">
          {frameworkDetectionError || installActionError || environmentCheckError ? (
            <p className="text-sm text-destructive" role="alert">
              {installActionError || environmentCheckError || frameworkDetectionError}
            </p>
          ) : null}
          {!isOnboarding && agentCheckFailures.length > 0 ? (
            <div
              aria-label={t('settings.agentRuntimeRepairIssues')}
              className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3"
            >
              <div className="flex items-start gap-2">
                <TriangleAlert
                  className="mt-0.5 size-4 shrink-0 text-amber-600"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">
                    {t('settings.agentCannotBeAccessed').replace(
                      '{name}',
                      activeFramework?.displayName ?? t('settings.theSelectedAgent')
                    )}
                  </p>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {t('settings.repairAgentFirst')}
                  </p>
                </div>
              </div>
              {/* Component summaries keep the diagnosis useful without repeating automatic-install
                  guidance from the environment-check detail in this explicit Recovery surface. */}
              <div className="space-y-1 border-l border-amber-500/30 pl-6">
                {agentCheckFailures.map((failure, index) => (
                  <div key={`${failure.label}-${index}`}>
                    <p className="text-xs font-medium text-foreground">{failure.label}</p>
                    <p className="text-xs leading-5 text-muted-foreground">{failure.summary}</p>
                  </div>
                ))}
              </div>
              {/* The banner above names what is wrong. The remedy used to be two clicks away, behind a
                  dialog that only described an install — it never said the broken copy has to go first. */}
              <div className="flex items-center justify-between gap-2 border-t border-amber-500/30 pt-2">
                <p className="text-xs leading-5 text-muted-foreground">
                  {t('settings.repairRuntimeHint')}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={runtimeRepairPending}
                  onClick={() => {
                    void repairRuntime(agentFrameworkId)
                  }}
                >
                  {runtimeRepairPending
                    ? t('settings.repairRuntimeRunning')
                    : t('settings.repairRuntimeNow')}
                </Button>
              </div>
            </div>
          ) : null}
          {installBlockers.length > 0 ? (
            <div
              aria-label={t('settings.agentInstallationBlockers')}
              className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3"
            >
              {installBlockers.map((blocker) => (
                <div key={blocker.id} className="flex items-start gap-2">
                  <TriangleAlert
                    className="mt-0.5 size-4 shrink-0 text-amber-600"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">{blocker.label}</p>
                    <p className="text-xs leading-5 text-muted-foreground">{blocker.summary}</p>
                    {blocker.detail ? (
                      <p className="text-xs leading-5 text-muted-foreground">{blocker.detail}</p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {isOnboarding ? null : <ModelFrameworkCompatibilityAlert />}
          {installedFrameworks.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t('settings.agentFrameworksInstalled').replace(
                  '{n}',
                  String(installedFrameworks.length)
                )}
              </p>
              <div className="space-y-3">{installedFrameworks.map(renderFrameworkCard)}</div>
            </div>
          ) : (
            // The heading simply vanished when nothing was ready, leaving the reader to guess whether
            // nothing was installed or the list had failed to load.
            <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center">
              <p className="text-sm text-foreground">
                {t('settings.agentFrameworksNoneInstalled')}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('settings.agentFrameworksNoneInstalledHint')}
              </p>
            </div>
          )}
          {availableFrameworks.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {t('settings.agentFrameworksAvailable').replace(
                  '{n}',
                  String(availableFrameworks.length)
                )}
              </p>
              <div className="space-y-3">{availableFrameworks.map(renderFrameworkCard)}</div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center">
              <p className="text-sm text-foreground">
                {t('settings.agentFrameworksNoneAvailable')}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('settings.agentFrameworksNoneAvailableHint')}
              </p>
            </div>
          )}
          {activeFramework && !activeFramework.supportsSkills ? (
            <p className="text-xs text-muted-foreground">
              Skills aren&apos;t available with {activeFramework.displayName}; use Claude Code for
              skill-based workflows.
            </p>
          ) : null}
        </div>
      </SettingsSection>

      {isOnboarding ? null : (
        <>
          <UninstallRuntimeDialog
            framework={pendingUninstall === 'builtin' ? null : pendingUninstall}
            isUninstalling={isUninstalling}
            onCancel={() => setPendingUninstall(null)}
            onConfirm={() => void handleConfirmUninstall()}
          />
          <SwitchFrameworkDialog
            targetName={pendingSwitchName ?? null}
            onCancel={() => setPendingSwitch(null)}
            onConfirm={confirmSwitch}
          />
        </>
      )}
      <RepairFrameworkDialog
        name={pendingRepairCard?.name ?? null}
        sources={pendingRepairCard?.installSources ?? []}
        installing={pendingRepairCard?.install.isInstalling ?? false}
        disabled={anyInstalling || isUninstalling || (!isOnboarding && isSwitching)}
        npmAvailable={npmAvailable}
        blockedInstallSources={
          pendingRepairCard?.frameworkId === agentFrameworkId ? blockedInstallSources : {}
        }
        onCancel={() => setPendingRepair(null)}
        onRepair={(source) => {
          if (!pendingRepairCard) return
          setPendingRepair(null)
          void installFramework(pendingRepairCard, source)
        }}
      />
    </SettingsPanelShell>
  )
}

export { AgentPanel }
