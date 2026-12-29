import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  Bot,
  Brain,
  CalendarClock,
  Flag,
  FlaskConical,
  CircleDot,
  Cloud,
  Globe,
  LockKeyhole,
  Maximize2,
  Menu,
  Minimize2,
  MonitorSmartphone,
  ChartNoAxesCombined,
  BookOpen,
  BookOpenText,
  KeyRound,
  ScrollText,
  Search,
  Settings2,
  ShieldHalf,
  Tags,
  TerminalSquare,
  Users,
  X,
  Zap
} from 'lucide-react'
import { Dialog } from 'radix-ui'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'

import { useLanguage, type TranslationKey } from '@/i18n'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'

import {
  resolveCodexSubscriptionType,
  type ProviderView,
  type UpsertProviderRequest
} from '../../../../shared/settings'
import type { SpecialistListItem } from '../../../../shared/specialist'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { cn } from '@/lib/utils'
import { useComputeStore } from '@/stores/compute-store'
import { useProjectStore } from '@/stores/project-store'
import { selectFrameworkApiEndpoints, useSettingsStore } from '@/stores/settings-store'
import { isSettingsWriteErrorKey } from '@/stores/settings-write-error-keys'
import { matchesSettingsQuery } from './settings-panel-search'
import type { SettingsPanelId } from './settings-navigation'
import { useSpecialistStore } from '@/stores/specialist-store'
import { AgentPanel } from './AgentPanel'
import { ProvidersPanel } from './ProvidersPanel'
import { GeneralPanel } from './GeneralPanel'
import { ExecutionProtectionPanel } from './ExecutionProtectionPanel'
import { NetworkPanel } from './NetworkPanel'
import { StoragePanel } from './StoragePanel'
import { RuntimesPanel } from './RuntimesPanel'
import { RemoteControlPanel } from './RemoteControlPanel'
import { SkillsPanel, type SkillsView } from './SkillsPanel'
import { ToolsPanel } from './ToolsPanel'
import { ConnectorsPanel, type ConnectorsView } from './ConnectorsPanel'
import { KnowledgePanel } from './KnowledgePanel'
import { SpecialistsPanel, type SpecialistsView } from './SpecialistsPanel'
import { ConnectorDetailView } from './ConnectorDetailView'
import { ConnectorAddForm } from './ConnectorAddForm'
import { ConnectorExportView } from './ConnectorExportView'
import { ConnectorImportView } from './ConnectorImportView'
import { ConnectorsNavIcon } from './connector-icons'
import { ComputePanel, type ComputeView } from './ComputePanel'
import { ComputeAddForm } from './ComputeAddForm'
import { ComputeHostDetail } from './ComputeHostDetail'
import { PermissionsPanel } from './PermissionsPanel'
import { MemoryPanel } from './MemoryPanel'
import { TagsPanel } from './TagsPanel'
import { GoalPanel } from './GoalPanel'
import { RoutinePanel } from './RoutinePanel'
import { EndpointPanel } from './EndpointPanel'
import { CredentialsPanel } from './CredentialsPanel'
import { ArchivedPanel, type ArchivedView } from './ArchivedPanel'
import { TokenUsagePanelContainer } from './TokenUsagePanelContainer'
import { resolveVendorModelsUrl } from '../../../../shared/provider-registry'
import { ProviderForm } from './ProviderForm'
import {
  createEmptyProviderFormValue,
  defaultCustomApiEndpoint,
  defaultProviderKindKey,
  getProviderFormErrors,
  hasProviderFormErrors,
  providerFormApiEndpoints,
  providerKindPatch,
  type ProviderFormValue
} from './provider-form-value'
import { describeValidation } from './validation-message'
import { runProviderSaveGate } from './provider-save-flow'

type SettingsPageProps = {
  open: boolean
  onClose: () => void
  onOpenSession?: (sessionId: string) => void
}

type SettingsPageHandle = {
  closeActivePane: () => boolean
}

// The model panel sub-view, driven by the settings navigation history so add/edit is a breadcrumb page.
type ModelView = { kind: 'list' } | { kind: 'create' } | { kind: 'edit'; providerId: string }

// Builds a form value from an existing provider (never carrying the plaintext key).
const toFormValue = (provider: ProviderView): ProviderFormValue =>
  createEmptyProviderFormValue({
    type:
      provider.type === 'codex-shared' || provider.type === 'codex-isolated'
        ? resolveCodexSubscriptionType(provider)
        : provider.type,
    name: provider.name,
    baseUrl: provider.baseUrl ?? '',
    model: provider.model ?? '',
    contextWindow: provider.contextWindow?.toString() ?? '',
    maxInputTokens: provider.maxInputTokens?.toString() ?? '',
    maxOutputTokens: provider.maxOutputTokens?.toString() ?? '',
    apiEndpoint: provider.apiEndpoints?.[0] ?? 'anthropic',
    supportsImageInput: provider.supportsImageInput,
    allowInsecureEndpoint: provider.allowInsecureEndpoint === true,
    reasoningEffortPreset: provider.reasoningEffortPreset ?? 'standard-5',
    reasoningEffortTransport: provider.reasoningEffortTransport ?? 'reasoning-effort',
    vendorId: provider.vendorId,
    region: provider.region
  })

const toUpsertRequest = (
  value: ProviderFormValue,
  id: string | undefined
): UpsertProviderRequest => ({
  id,
  type: value.type,
  name: value.name,
  baseUrl: value.baseUrl,
  model: value.model,
  contextWindow:
    value.type === 'custom'
      ? value.contextWindow.trim()
        ? Number(value.contextWindow)
        : null
      : undefined,
  maxInputTokens:
    value.type === 'custom'
      ? value.maxInputTokens.trim()
        ? Number(value.maxInputTokens)
        : null
      : undefined,
  maxOutputTokens:
    value.type === 'custom'
      ? value.maxOutputTokens.trim()
        ? Number(value.maxOutputTokens)
        : null
      : undefined,
  apiEndpoints: providerFormApiEndpoints(value),
  supportsImageInput: value.supportsImageInput,
  // Sent explicitly (never inferred) so the stored permission follows the switch, including turning it off.
  allowInsecureEndpoint: value.allowInsecureEndpoint,
  reasoningEffortPreset: value.type === 'custom' ? value.reasoningEffortPreset : undefined,
  reasoningEffortTransport: value.type === 'custom' ? value.reasoningEffortTransport : undefined,
  vendorId: value.vendorId,
  region: value.region,
  key: value.key || undefined
})

type SettingsPanel = {
  id: SettingsPanelId
  label: string
  Icon: React.ComponentType<{ className?: string }>
  // Extra search tokens: what the panel does, in the words a user would actually try, including the
  // English and Chinese terms for the same thing. The palette command catalog uses the same vocabulary
  // on purpose, so one query means one destination whichever surface answers it.
  keywords?: readonly string[]
}

type SettingsGroup = {
  label?: string
  panels: ReadonlyArray<SettingsPanel>
  bottom?: boolean
}

const buildSettingsGroups = (t: (key: TranslationKey) => string): ReadonlyArray<SettingsGroup> => [
  {
    label: t('settings.capabilities'),
    panels: [
      {
        id: 'skills',
        label: t('settings.skills'),
        Icon: ScrollText,
        keywords: ['skill', 'plugin', 'extension', '技能', '插件']
      },
      {
        id: 'tools',
        label: t('settings.tools'),
        Icon: FlaskConical,
        keywords: ['tool', 'mcp', 'chemistry', 'rdkit', '工具', '化学']
      },
      {
        id: 'connectors',
        label: t('settings.connectors'),
        Icon: ConnectorsNavIcon,
        keywords: ['connector', 'mcp', 'integration', '连接器', '集成']
      },
      {
        id: 'credentials',
        label: t('settings.credentials'),
        Icon: KeyRound,
        keywords: ['credential', 'api key', 'token', 'secret', '密钥', '凭据', '令牌']
      },
      {
        id: 'specialists',
        label: t('settings.specialists'),
        Icon: Users,
        keywords: ['specialist', 'expert', 'role', '专家', '角色']
      },
      {
        id: 'memory',
        label: t('settings.memory'),
        Icon: BookOpenText,
        keywords: ['memory', 'context', '记忆', '上下文']
      },
      {
        id: 'tags',
        label: t('settings.tags'),
        Icon: Tags,
        keywords: ['tag', 'label', 'category', '标签', '分类']
      },
      {
        id: 'compute',
        label: t('settings.compute'),
        Icon: Zap,
        keywords: ['compute', 'host', 'gpu', 'cluster', '计算', '主机', '算力']
      },
      {
        id: 'goals',
        label: t('settings.goalsTitle'),
        Icon: Flag,
        keywords: ['goal', 'goals', 'objective', 'reading', '目标', '读数', '验收']
      },
      {
        id: 'routine',
        label: t('settings.routine'),
        Icon: CalendarClock,
        keywords: ['routine', 'schedule', 'cron', 'job', '定时', '例行', '计划任务']
      },
      {
        id: 'endpoint',
        label: t('settings.endpoints'),
        Icon: CircleDot,
        keywords: ['endpoint', 'api endpoint', 'base url', '端点', '接口']
      },
      {
        id: 'network',
        label: t('settings.network'),
        Icon: Globe,
        keywords: [
          'network',
          'proxy',
          'mirror',
          'registry',
          'npm',
          'download',
          'egress',
          'allowlist',
          'domain',
          '镜像',
          '代理',
          '网络',
          '下载源',
          '白名单',
          '域名'
        ]
      },
      {
        id: 'protection',
        label: t('settings.executionProtection'),
        Icon: ShieldHalf,
        keywords: [
          'protection',
          'sandbox',
          'isolation',
          'execution',
          'remote',
          'unprotected',
          '保护',
          '沙箱',
          '隔离',
          '执行',
          '无保护'
        ]
      }
    ]
  },
  {
    label: t('settings.workspace'),
    panels: [
      {
        id: 'model',
        label: t('settings.model'),
        Icon: Brain,
        keywords: ['model', 'provider', 'api key', 'llm', '模型', '供应商', '密钥']
      },
      {
        id: 'agent',
        label: t('settings.agent'),
        Icon: Bot,
        keywords: ['agent', 'prompt', 'instructions', '智能体', '提示词', '指令']
      },
      {
        id: 'permissions',
        label: t('settings.permissions'),
        Icon: LockKeyhole,
        keywords: ['permission', 'approval', 'allow', '权限', '授权', '审批']
      },
      {
        id: 'runtimes',
        label: t('settings.runtimes'),
        Icon: TerminalSquare,
        keywords: [
          'runtime',
          'python',
          'r',
          'environment',
          'mirror',
          'dependencies',
          '运行环境',
          '环境',
          '镜像',
          '依赖'
        ]
      },
      {
        id: 'storage',
        label: t('settings.storage'),
        Icon: Cloud,
        keywords: ['storage', 'data root', 'disk', 'backup', '存储', '数据目录', '备份']
      },
      {
        id: 'usage',
        label: t('settings.tokenUsage'),
        Icon: ChartNoAxesCombined,
        keywords: ['usage', 'token', 'cost', '用量', '花费', '统计']
      },
      {
        id: 'general',
        label: t('settings.general'),
        Icon: Settings2,
        keywords: [
          'general',
          'language',
          'theme',
          'appearance',
          'startup',
          '通用',
          '语言',
          '主题',
          '外观',
          '开机'
        ]
      }
    ]
  },
  {
    label: t('settings.remoteAccess'),
    panels: [
      {
        id: 'remote-control',
        label: t('settings.remoteControl'),
        Icon: MonitorSmartphone,
        keywords: ['remote', 'mobile', 'phone', '远程', '手机', '控制']
      }
    ]
  },
  {
    panels: [
      {
        id: 'knowledge',
        label: t('settings.knowledge.title'),
        Icon: BookOpen,
        keywords: ['knowledge', 'sources', 'search', '知识库', '来源', '检索']
      }
    ]
  },
  {
    panels: [
      {
        id: 'archived',
        label: t('settings.archived'),
        Icon: Archive,
        keywords: ['archive', 'archived', '归档', '已归档']
      }
    ],
    bottom: true
  }
]

// Flattened panel list for lookups (header title, etc.).
const flattenPanels = (groups: ReadonlyArray<SettingsGroup>): ReadonlyArray<SettingsPanel> =>
  groups.flatMap((group) => group.panels)

// One entry in the settings back/forward history: the active panel plus each panel's current sub-view
// (skills: list / detail / create / edit / import; model: list / create / edit; connectors: list /
// detail / add / edit). `connectors` is optional so panel switches that don't touch it stay terse.
// Network panel sub-view: the package-mirror list vs. the configure form (a breadcrumb drill-in).
type NetworkView = { kind: 'list' | 'configure' }

type NavLocation = {
  panel: SettingsPanelId
  skills: SkillsView
  model: ModelView
  connectors?: ConnectorsView
  network?: NetworkView
  compute?: ComputeView
  specialists?: SpecialistsView
  archived?: ArchivedView
}

const INITIAL_LOCATION: NavLocation = {
  panel: 'model',
  skills: { kind: 'list' },
  model: { kind: 'list' },
  connectors: { kind: 'list' },
  network: { kind: 'list' },
  compute: { kind: 'list' },
  specialists: { kind: 'list' },
  archived: { kind: 'list' }
}

// App-level model settings surface. Reuses the onboarding cards/form; manages providers (CRUD +
// activate + test). Opened from the Home/Workspace gear entry.
const SettingsPage = forwardRef<SettingsPageHandle, SettingsPageProps>(function SettingsPage(
  { open, onClose, onOpenSession },
  ref
): React.JSX.Element {
  const { t } = useLanguage()
  const settingsGroups = useMemo(() => buildSettingsGroups(t), [t])
  const settingsPanels = useMemo(() => flattenPanels(settingsGroups), [settingsGroups])
  const [settingsQuery, setSettingsQuery] = useState('')
  const settingsSearchRef = useRef<HTMLInputElement | null>(null)
  // Settings search owns Cmd/Ctrl+K while the dialog is open (the app-level handler already yields when
  // settings are open, so this is the only consumer then). Outside that window the chord belongs to the
  // app-level command palette: while this listener was unconditional it swallowed every ⌘K in the app and
  // focused a search box the user could not even see, which is why ⌘K never opened the palette.
  useEffect(() => {
    if (!open) return

    const focusSettingsSearch = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.key.toLowerCase() !== 'k' ||
        !(event.metaKey || event.ctrlKey)
      ) {
        return
      }
      event.preventDefault()
      settingsSearchRef.current?.focus()
      settingsSearchRef.current?.select()
    }
    window.addEventListener('keydown', focusSettingsSearch)
    return () => window.removeEventListener('keydown', focusSettingsSearch)
  }, [open])
  // Filtered panel list for the search surface: matches the panel label or its stable id,
  // with the active panel always reachable even when the query matches nothing else.
  const normalizedQuery = settingsQuery.trim().toLowerCase()
  const matchedPanels = useMemo(() => {
    if (!normalizedQuery) return settingsPanels
    return settingsPanels.filter((panel) => matchesSettingsQuery(panel, normalizedQuery))
  }, [settingsPanels, normalizedQuery])
  const showSearchResults = normalizedQuery.length > 0
  const providers = useSettingsStore((state) => state.providers)
  const agentFrameworkId = useSettingsStore((state) => state.agentFrameworkId)
  const frameworkEndpoints = useSettingsStore(selectFrameworkApiEndpoints)
  const customApiEndpoint = defaultCustomApiEndpoint(frameworkEndpoints)
  const opencode = useSettingsStore((state) => state.opencode)
  const isDetectingOpencode = useSettingsStore((state) => state.isDetectingOpencode)
  const detectOpencode = useSettingsStore((state) => state.detectOpencode)
  const codex = useSettingsStore((state) => state.codex)
  const isDetectingCodex = useSettingsStore((state) => state.isDetectingCodex)
  const detectCodex = useSettingsStore((state) => state.detectCodex)
  const encryptionAvailable = useSettingsStore((state) => state.encryptionAvailable)
  const load = useSettingsStore((state) => state.load)
  const persistProvider = useSettingsStore((state) => state.persistProvider)
  const validateProvider = useSettingsStore((state) => state.validateProvider)
  const refreshProviderModels = useSettingsStore((state) => state.refreshProviderModels)
  const pendingSkillId = useSettingsStore((state) => state.pendingSkillId)
  const consumePendingSkill = useSettingsStore((state) => state.consumePendingSkill)
  const pendingSpecialistId = useSettingsStore((state) => state.pendingSpecialistId)
  const consumePendingSpecialist = useSettingsStore((state) => state.consumePendingSpecialist)
  const pendingSettingsPanel = useSettingsStore((state) => state.pendingSettingsPanel)
  const consumePendingSettingsPanel = useSettingsStore((state) => state.consumePendingSettingsPanel)
  const settingsWriteError = useSettingsStore((state) => state.settingsWriteError)
  const clearSettingsWriteError = useSettingsStore((state) => state.clearSettingsWriteError)
  const canImportInstalledSkills =
    typeof window.api.settings.listAgentHomeSkills === 'function' &&
    typeof window.api.settings.importAgentHomeSkills === 'function'

  // Settings navigation history (browser-like back/forward). Panel switches and drill-downs push a
  // new location; the active panel and open sub-views are derived from the current entry.
  const [history, setHistory] = useState<NavLocation[]>([INITIAL_LOCATION])
  const [historyIndex, setHistoryIndex] = useState(0)
  // Whether the dialog is enlarged to near-fullscreen via the maximize control.
  const [isExpanded, setIsExpanded] = useState(false)
  const isMobile = useMediaQuery('(max-width: 767px)')
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false)
  const skills = useSettingsStore((state) => state.skills)
  const connectors = useSettingsStore((state) => state.connectors)
  const customServers = useSettingsStore((state) => state.customServers)
  const computeHosts = useComputeStore((state) => state.hosts)
  const projects = useProjectStore((state) => state.projects)
  // The usage panel no longer reads the store's sessions: it fetches the full catalog when opened (see
  // TokenUsagePanelContainer), so the store no longer needs to be subscribed to here.
  const specialistItems = useSpecialistStore((state) => state.items)
  const [formValue, setFormValue] = useState<ProviderFormValue>(() =>
    createEmptyProviderFormValue()
  )
  const [isSaving, setIsSaving] = useState(false)
  const [isRefreshingModels, setIsRefreshingModels] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | undefined>(undefined)
  const [statusOk, setStatusOk] = useState(false)
  // Shared with ProvidersPanel: the post-save validation and the list's manual test both mark the
  // provider busy so its card shows "Testing…".
  const [busyProviderId, setBusyProviderId] = useState<string | undefined>(undefined)

  // Refresh settings whenever the dialog opens so external changes are reflected.
  useEffect(() => {
    if (open) void load()
  }, [open, load])

  // When opened from a skill mention, seed the history straight to that skill's detail page. This is
  // the derive-state-during-render pattern (guarded so it runs once per request); the guard resets on
  // close so reopening the same skill re-seeds. The Skills panel loads its list on mount, so the
  // breadcrumb name resolves once that arrives.
  const [seededSkillId, setSeededSkillId] = useState<string | undefined>(undefined)
  if (open && pendingSkillId !== undefined && pendingSkillId !== seededSkillId) {
    setSeededSkillId(pendingSkillId)
    setHistory([
      {
        panel: 'skills',
        skills: { kind: 'detail', id: pendingSkillId },
        model: { kind: 'list' },
        connectors: { kind: 'list' }
      }
    ])
    setHistoryIndex(0)
  }
  if (!open && seededSkillId !== undefined) {
    setSeededSkillId(undefined)
  }

  // External entry points seed one shared panel target. The consumed target cannot override a later
  // manual navigation when the dialog is reopened normally.
  const [seededSettingsPanel, setSeededSettingsPanel] = useState<SettingsPanelId | undefined>()
  if (open && pendingSettingsPanel !== undefined && pendingSettingsPanel !== seededSettingsPanel) {
    setSeededSettingsPanel(pendingSettingsPanel)
    setHistory([{ ...INITIAL_LOCATION, panel: pendingSettingsPanel }])
    setHistoryIndex(0)
  }
  if (!open && seededSettingsPanel !== undefined) {
    setSeededSettingsPanel(undefined)
  }

  // When opened from the specialist switch approval card, seed the history straight onto that
  // specialist's editor. Same derive-during-render pattern as the skill seed above; the
  // Specialists panel resolves the profile from the catalog once it mounts.
  const [seededSpecialistId, setSeededSpecialistId] = useState<string | undefined>(undefined)
  if (open && pendingSpecialistId !== undefined && pendingSpecialistId !== seededSpecialistId) {
    setSeededSpecialistId(pendingSpecialistId)
    setHistory([
      {
        panel: 'specialists',
        specialists: { kind: 'edit', id: pendingSpecialistId },
        skills: { kind: 'list' },
        model: { kind: 'list' }
      }
    ])
    setHistoryIndex(0)
  }
  if (!open && seededSpecialistId !== undefined) {
    setSeededSpecialistId(undefined)
  }

  useEffect(() => {
    if (pendingSettingsPanel !== undefined) consumePendingSettingsPanel()
  }, [pendingSettingsPanel, consumePendingSettingsPanel])
  // Clear the store's pending flag after it has been applied, so a later normal open starts fresh.
  useEffect(() => {
    if (pendingSkillId !== undefined) consumePendingSkill()
  }, [pendingSkillId, consumePendingSkill])
  useEffect(() => {
    if (pendingSpecialistId !== undefined) consumePendingSpecialist()
  }, [pendingSpecialistId, consumePendingSpecialist])

  // Auto-detect opencode the first time its detection card is shown without a known path, so the card
  // reflects reality without a manual re-detect. Guarded on path + in-flight to run at most once.
  useEffect(() => {
    if (
      open &&
      agentFrameworkId === 'opencode' &&
      !opencode?.resolvedPath &&
      !isDetectingOpencode
    ) {
      void detectOpencode()
    }
  }, [open, agentFrameworkId, opencode?.resolvedPath, isDetectingOpencode, detectOpencode])

  // Codex detection probes the ACP adapter and its paired native runtime. Keep it lazy so opening
  // settings for another framework does not spawn an unnecessary process.
  useEffect(() => {
    if (open && agentFrameworkId === 'codex' && !codex?.resolvedPath && !isDetectingCodex) {
      void detectCodex()
    }
  }, [open, agentFrameworkId, codex?.resolvedPath, isDetectingCodex, detectCodex])

  const currentLocation = history[historyIndex]
  const activePanel = currentLocation.panel
  const skillsView = currentLocation.skills
  const modelView = currentLocation.model
  const connectorsView: ConnectorsView = currentLocation.connectors ?? { kind: 'list' }
  const networkView: NetworkView = currentLocation.network ?? { kind: 'list' }
  const computeView: ComputeView = currentLocation.compute ?? { kind: 'list' }
  const specialistsView: SpecialistsView = currentLocation.specialists ?? { kind: 'list' }
  const archivedView: ArchivedView = currentLocation.archived ?? { kind: 'list' }
  const canGoBack = historyIndex > 0
  const canGoForward = historyIndex < history.length - 1

  // Pushes a new location, dropping any forward entries.
  const navigate = (location: NavLocation): void => {
    const nextConnectors = location.connectors ?? { kind: 'list' }
    const nextNetwork = location.network ?? { kind: 'list' }
    const nextCompute = location.compute ?? { kind: 'list' }
    const nextSpecialists = location.specialists ?? { kind: 'list' }
    const nextArchived = location.archived ?? { kind: 'list' }
    if (
      location.panel === activePanel &&
      location.skills.kind === skillsView.kind &&
      ('id' in location.skills ? location.skills.id : undefined) ===
        ('id' in skillsView ? skillsView.id : undefined) &&
      location.model.kind === modelView.kind &&
      ('providerId' in location.model ? location.model.providerId : undefined) ===
        ('providerId' in modelView ? modelView.providerId : undefined) &&
      nextConnectors.kind === connectorsView.kind &&
      ('id' in nextConnectors ? nextConnectors.id : undefined) ===
        ('id' in connectorsView ? connectorsView.id : undefined) &&
      nextNetwork.kind === networkView.kind &&
      nextCompute.kind === computeView.kind &&
      ('providerId' in nextCompute ? nextCompute.providerId : undefined) ===
        ('providerId' in computeView ? computeView.providerId : undefined) &&
      nextSpecialists.kind === specialistsView.kind &&
      ('id' in nextSpecialists ? nextSpecialists.id : undefined) ===
        ('id' in specialistsView ? specialistsView.id : undefined) &&
      nextArchived.kind === archivedView.kind &&
      ('projectId' in nextArchived ? nextArchived.projectId : undefined) ===
        ('projectId' in archivedView ? archivedView.projectId : undefined)
    ) {
      return
    }
    setHistory((entries) => [...entries.slice(0, historyIndex + 1), location])
    setHistoryIndex((index) => index + 1)
  }

  // Internal panel transitions must use this dialog's history instead of reseeding an external
  // entry point, so Back returns to the recovery panel the user just completed.
  const navigatePanel = (panel: SettingsPanelId): void => navigate({ ...INITIAL_LOCATION, panel })

  // Navigates within the skills panel (list/detail/create/edit/import) as a history entry.
  const navigateSkills = (skills: SkillsView): void =>
    navigate({ panel: 'skills', skills, model: modelView, connectors: connectorsView })

  // Navigates within the connectors panel (list/detail/add/edit) as a history entry.
  const navigateConnectors = (connectors: ConnectorsView): void =>
    navigate({ panel: 'connectors', skills: skillsView, model: modelView, connectors })

  // Navigates within the specialists panel (list/create) as a history entry.
  const navigateSpecialists = (specialists: SpecialistsView): void =>
    navigate({ panel: 'specialists', skills: skillsView, model: modelView, specialists })

  // Navigates within the network panel (package-mirror list vs. configure) as a history entry, so the
  // configure form gets a proper "Network / Package mirror" breadcrumb + back/forward.
  const navigateNetwork = (network: NetworkView): void =>
    navigate({
      panel: 'network',
      skills: skillsView,
      model: modelView,
      connectors: connectorsView,
      network
    })

  // Navigates within the compute panel (list/add/detail) as a history entry.
  const navigateCompute = (compute: ComputeView): void =>
    navigate({
      panel: 'compute',
      skills: skillsView,
      model: modelView,
      connectors: connectorsView,
      compute
    })

  const navigateArchived = (archived: ArchivedView): void =>
    navigate({
      panel: 'archived',
      skills: skillsView,
      model: modelView,
      connectors: connectorsView,
      archived
    })

  // Shared header breadcrumb for a drilled-in sub-view (null when on a panel's list, so the plain
  // panel title shows). Covers both the skills and model panels.
  const breadcrumb = ((): {
    rootLabel: string
    rootTo: NavLocation
    leaf: string
  } | null => {
    if (activePanel === 'skills' && skillsView.kind !== 'list') {
      const leaf =
        skillsView.kind === 'create'
          ? t('settings.newSkill')
          : skillsView.kind === 'upload'
            ? t('settings.uploadSkills')
            : skillsView.kind === 'import'
              ? t('settings.importFromGitHub')
              : skillsView.kind === 'import-agent-home'
                ? t('settings.importInstalledSkills')
                : (() => {
                    const name = skills.find((skill) => skill.id === skillsView.id)?.name ?? ''
                    return skillsView.kind === 'edit'
                      ? t('settings.editName').replace('{name}', name)
                      : name
                  })()
      return {
        rootLabel: t('settings.skills'),
        rootTo: { panel: 'skills', skills: { kind: 'list' }, model: currentLocation.model },
        leaf
      }
    }
    if (activePanel === 'model' && modelView.kind !== 'list') {
      const name =
        modelView.kind === 'edit'
          ? (providers.find((provider) => provider.id === modelView.providerId)?.name ?? '')
          : ''
      return {
        rootLabel: t('settings.model'),
        rootTo: { panel: 'model', skills: currentLocation.skills, model: { kind: 'list' } },
        leaf: modelView.kind === 'create' ? t('settings.addProvider') : `Edit ${name}`.trim()
      }
    }
    if (activePanel === 'network' && networkView.kind !== 'list') {
      return {
        rootLabel: t('settings.network'),
        rootTo: {
          panel: 'network',
          skills: currentLocation.skills,
          model: currentLocation.model,
          network: { kind: 'list' }
        },
        leaf: t('settings.packageMirror')
      }
    }
    if (activePanel === 'connectors' && connectorsView.kind !== 'list') {
      const leaf =
        connectorsView.kind === 'add'
          ? t('settings.addConnector')
          : connectorsView.kind === 'import'
            ? t('settings.importConfiguration')
            : connectorsView.kind === 'export'
              ? `Export ${customServers.find((s) => s.id === connectorsView.id)?.name ?? 'connector'}`.trim()
              : connectorsView.kind === 'edit'
                ? `Edit ${customServers.find((s) => s.id === connectorsView.id)?.name ?? 'connector'}`.trim()
                : (connectors.find((c) => c.id === connectorsView.id)?.displayName ?? '')
      return {
        rootLabel: t('settings.connectors'),
        rootTo: {
          panel: 'connectors',
          skills: currentLocation.skills,
          model: currentLocation.model,
          connectors: { kind: 'list' }
        },
        leaf
      }
    }
    if (activePanel === 'compute' && computeView.kind !== 'list') {
      const leaf =
        computeView.kind === 'add'
          ? t('settings.addSshHost')
          : (computeHosts.find((host) => host.providerId === computeView.providerId)?.displayName ??
            computeView.providerId)
      return {
        rootLabel: t('settings.compute'),
        rootTo: {
          panel: 'compute',
          skills: currentLocation.skills,
          model: currentLocation.model,
          connectors: currentLocation.connectors,
          compute: { kind: 'list' }
        },
        leaf
      }
    }
    if (activePanel === 'specialists' && specialistsView.kind !== 'list') {
      const editingSpecialist =
        specialistsView.kind === 'edit'
          ? specialistItems.find(
              (item): item is Extract<SpecialistListItem, { kind: 'custom' }> =>
                item.kind === 'custom' && item.id === specialistsView.id
            )
          : undefined
      const leaf =
        specialistsView.kind === 'create'
          ? t('settings.newSpecialist')
          : (editingSpecialist?.name ?? t('settings.editSpecialist'))
      return {
        rootLabel: t('settings.specialists'),
        rootTo: {
          panel: 'specialists',
          skills: currentLocation.skills,
          model: currentLocation.model,
          specialists: { kind: 'list' }
        },
        leaf
      }
    }
    if (activePanel === 'archived' && archivedView.kind === 'project') {
      return {
        rootLabel: t('settings.archived'),
        rootTo: {
          panel: 'archived',
          skills: currentLocation.skills,
          model: currentLocation.model,
          archived: { kind: 'list' }
        },
        leaf:
          projects.find((project) => project.id === archivedView.projectId)?.name ??
          t('settings.archivedProject')
      }
    }
    return null
  })()
  // The page-level heading of the current settings panel. Shown inside the content area (22px,
  // measured 2026-12-29 against the native settings pane's 26px in-content title) instead of the
  // 56px header bar, which now carries the app-level "Settings" title.
  const activePanelLabel = settingsPanels.find((panel) => panel.id === activePanel)?.label

  const goBack = (): void => {
    if (!canGoBack) return
    setHistoryIndex((index) => index - 1)
  }

  const goForward = (): void => {
    if (!canGoForward) return
    setHistoryIndex((index) => index + 1)
  }

  useImperativeHandle(ref, () => ({
    closeActivePane: () => {
      if (!open) return false
      const activeDialog = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
      )
        .filter((dialog) => dialog.dataset.slot !== 'settings-surface')
        .at(-1)
      if (activeDialog) {
        activeDialog.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        )
        return true
      }
      if (isMobileNavOpen) {
        setIsMobileNavOpen(false)
        return true
      }
      if (breadcrumb) {
        if (canGoBack) setHistoryIndex((index) => index - 1)
        else {
          setHistory((entries) =>
            entries.map((entry, index) => (index === historyIndex ? breadcrumb.rootTo : entry))
          )
        }
      } else {
        setIsMobileNavOpen(false)
        onClose()
      }
      return true
    }
  }))

  // A provider form (add/edit) is open when the model panel is on a non-list sub-view.
  const isProviderFormOpen = activePanel === 'model' && modelView.kind !== 'list'
  // Resolve the edited provider from the live store so a model refresh (which updates the cache) is
  // reflected in the form; undefined until the provider is found (or when creating).
  const editingProvider =
    modelView.kind === 'edit'
      ? providers.find((provider) => provider.id === modelView.providerId)
      : undefined
  // Required-field errors for the open draft; a custom provider must be complete before it can save.
  const formErrors = getProviderFormErrors(formValue, { hasStoredKey: editingProvider?.hasKey })
  const canSave = !isSaving && !hasProviderFormErrors(formErrors)

  // Seed the form value when entering a create/edit sub-view (adjust-state-during-render, keyed on the
  // sub-view so typing isn't clobbered by background store updates; edit guards until the provider
  // loads). A create pre-selects the official vendor matching the active agent framework. Also
  // clears any stale status message on entry.
  const modelViewKey = modelView.kind === 'edit' ? `edit:${modelView.providerId}` : modelView.kind
  const [seededModelView, setSeededModelView] = useState(modelViewKey)
  if (modelViewKey !== seededModelView) {
    setSeededModelView(modelViewKey)
    if (modelView.kind === 'create') {
      setFormValue(
        createEmptyProviderFormValue(providerKindPatch(defaultProviderKindKey(agentFrameworkId)))
      )
    } else if (modelView.kind === 'edit') {
      const provider = providers.find((entry) => entry.id === modelView.providerId)
      if (provider) setFormValue(toFormValue(provider))
    }
    setStatusMessage(undefined)
  }

  const openCreate = (): void =>
    navigate({ panel: 'model', skills: currentLocation.skills, model: { kind: 'create' } })

  const openEdit = (provider: ProviderView): void =>
    navigate({
      panel: 'model',
      skills: currentLocation.skills,
      model: { kind: 'edit', providerId: provider.id }
    })

  const closeForm = (): void =>
    navigate({ panel: 'model', skills: currentLocation.skills, model: { kind: 'list' } })

  const handleSave = async (): Promise<void> => {
    setIsSaving(true)
    setStatusMessage(undefined)

    try {
      // The rule itself lives in runProviderSaveGate so it can be tested without a DOM: a provider being
      // added is not saved until its connection test passes, while an edit keeps going.
      const outcome = await runProviderSaveGate({
        isNewProvider: editingProvider === undefined,
        persist: () => persistProvider(toUpsertRequest(formValue, editingProvider?.id)),
        validate: (providerId) => validateProvider({ providerId }),
        onBusy: setBusyProviderId,
        describeFailure: (result) => describeValidation(result, t)
      })

      if (outcome.status === 'incomplete') {
        setStatusOk(false)
        setStatusMessage(outcome.message)
        return
      }

      navigate({ panel: 'model', skills: currentLocation.skills, model: { kind: 'list' } })
    } catch (error) {
      setStatusOk(false)
      setStatusMessage(error instanceof Error ? error.message : t('settings.couldNotSaveProvider'))
    } finally {
      setIsSaving(false)
    }
  }

  // Pulls the vendor's live model list for the provider being edited; on success the form's tags and
  // the model selectors reflect it. On failure the bundled catalog stays in place.
  const handleRefreshModels = async (providerId: string): Promise<void> => {
    setIsRefreshingModels(true)
    setStatusMessage(undefined)

    try {
      const result = await refreshProviderModels(providerId)

      setStatusOk(result.ok)
      setStatusMessage(
        result.ok
          ? t('settings.loadedModelsFromVendor').replace(
              '{count}',
              String(result.models?.length ?? 0)
            )
          : t('settings.couldNotFetchModels').replace(
              '{message}',
              result.message ?? t('settings.requestFailed')
            )
      )
    } finally {
      setIsRefreshingModels(false)
    }
  }

  // Opened from page state rather than a Dialog.Trigger, so the restore has to be explicit:
  // without it closing this dialog drops a keyboard user onto <body>.
  const focusRestore = useDialogFocusRestore(open)

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setIsMobileNavOpen(false)
        onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none" />
        <Dialog.Content
          onOpenAutoFocus={focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          data-slot="settings-surface"
          // Escape belongs to the layer on top. Radix listens for the key on the document, so with a confirm
          // dialog open above this surface both layers dismissed and closing the confirm tore the whole settings
          // surface down with it (measured in the packaged app). When something is open above, keep this layer
          // and hand the key to the topmost one — the technique `closeActivePane` already uses.
          onEscapeKeyDown={(event) => {
            // Radix hands this callback the native event, so `currentTarget` is the document rather than this
            // surface; `event.isTrusted` is what distinguishes a real keypress from the forwarded one below.
            const topmost = Array.from(
              document.querySelectorAll<HTMLElement>(
                '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
              )
            )
              .filter((layer) => layer.dataset.slot !== 'settings-surface')
              .at(-1)
            if (!topmost) return
            // A popper (a Select's listbox, a menu) above this surface owns Escape while it is open; Radix
            // handles those on the popper's own content, so stepping in here would close the wrong thing.
            if (
              document.querySelector(
                '[role="listbox"][data-state="open"], [role="menu"][data-state="open"]'
              )
            ) {
              return
            }
            // A layer opened above this surface, so the key belongs to it and NOT to this one. Dismissing
            // here is what tore the whole settings surface down together with the confirm: Radix learns
            // "the layer above is on top" from an effect, and on a busy renderer the gap between the
            // confirm being on screen and that effect running is long enough to catch a keypress — measured
            // 2026-12-01, 3 of 5 runs failed this way (e2e/accessibility.spec.ts:578). Keeping this layer
            // open is unconditional; the key is handed over below.
            event.preventDefault()
            // Our own forwarded event (untrusted): it reached this listener because the bookkeeping is
            // still behind, so it is dropped here and the retry below tries again.
            if (!event.isTrusted) return
            // Retry across frames instead of forwarding once: the first frames are exactly the window in
            // which the layer above has not attached its own Escape listener yet, and once it has, the
            // forwarded event reaches it normally and closes it.
            let frames = 0
            const forward = (): void => {
              if (!topmost.isConnected || topmost.dataset.state !== 'open') return
              topmost.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
              )
              frames += 1
              if (frames < 30) requestAnimationFrame(forward)
            }
            requestAnimationFrame(forward)
          }}
          // Don't let a click/focus outside the dialog dismiss it. A Radix Select inside the panel
          // (provider type, active model, install source) portals its listbox outside the dialog's
          // DOM, so an outside-click meant only to close the open dropdown would otherwise also close
          // the whole panel. The dropdown's own dismiss still closes just the dropdown; the panel is
          // closed intentionally via the ✕ button or Escape.
          onInteractOutside={(event) => event.preventDefault()}
          className={cn(
            'fixed z-50 flex overflow-hidden overscroll-contain rounded-xl border border-border bg-card text-foreground shadow-dialog outline-none data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:data-[state=closed]:animate-none motion-reduce:data-[state=open]:animate-none',
            isExpanded
              ? 'inset-0 rounded-none md:inset-4 md:rounded-xl'
              : 'inset-0 h-[100dvh] w-screen rounded-none md:bottom-auto md:left-1/2 md:right-auto md:top-1/2 md:h-[min(760px,calc(100vh-2rem))] md:w-[min(960px,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl'
          )}
        >
          {/* Radix requires a Title/Description for a11y; the visible panel title lives in the header. */}
          <Dialog.Title className="sr-only">{t('common.settings')}</Dialog.Title>
          <Dialog.Description className="sr-only">
            {t('settingsPage.runtimeHint')}
          </Dialog.Description>

          {isMobileNavOpen ? (
            <button
              type="button"
              className="fixed inset-0 z-[65] bg-black/45 md:hidden"
              aria-label={t('settings.closeSettingsNav')}
              onClick={() => setIsMobileNavOpen(false)}
            />
          ) : null}

          {/* Left navigation becomes an off-canvas drawer on narrow browser screens. */}
          <nav
            data-slot="settings-nav"
            aria-label={t('common.settings')}
            aria-hidden={isMobile && !isMobileNavOpen ? true : undefined}
            inert={isMobile && !isMobileNavOpen ? true : undefined}
            className={cn(
              'fixed inset-y-0 left-0 z-[70] flex w-[min(86vw,340px)] shrink-0 flex-col gap-3 overflow-y-auto overscroll-contain border-r border-border bg-rail-card-bg p-4 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:static md:z-auto md:w-56 md:translate-x-0',
              isMobileNavOpen ? 'translate-x-0' : '-translate-x-full'
            )}
          >
            {/* Settings search: filters the panel list by label; Cmd/Ctrl+K focuses it. */}
            <div className="relative shrink-0">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                ref={settingsSearchRef}
                type="search"
                value={settingsQuery}
                onChange={(event) => setSettingsQuery(event.target.value)}
                placeholder={t('settings.searchPanels')}
                aria-label={t('settings.searchPanels')}
                aria-keyshortcuts="Meta+K"
                className="h-8 pl-8 text-sm"
              />
              {normalizedQuery ? (
                <button
                  type="button"
                  onClick={() => setSettingsQuery('')}
                  aria-label={t('common.dismiss')}
                  className="absolute right-2 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {showSearchResults ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">
                  {t('settings.searchResults')}
                </div>
                {matchedPanels.length > 0 ? (
                  <ul className="flex flex-col gap-0.5">
                    {matchedPanels.map(({ id, label, Icon }) => {
                      const isActive = activePanel === id
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() => {
                              setIsMobileNavOpen(false)
                              setSettingsQuery('')
                              navigatePanel(id)
                            }}
                            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors duration-150 motion-reduce:transition-none ${
                              isActive
                                ? 'bg-muted font-medium text-foreground'
                                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                            }`}
                          >
                            <Icon
                              className="size-4 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate">{label}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <div className="px-2 py-2 text-xs text-muted-foreground">
                    {t('settings.noSearchResults')}
                  </div>
                )}
              </div>
            ) : (
              settingsGroups.map((group) => (
                <div
                  key={group.label ?? group.panels[0]?.id}
                  className={cn('flex flex-col gap-0.5', group.bottom && 'mt-auto')}
                >
                  {group.label ? (
                    <div className="px-2 pb-0.5 pt-0.5 text-xs font-medium text-muted-foreground">
                      {group.label}
                    </div>
                  ) : null}
                  <ul className="flex flex-col gap-0.5">
                    {group.panels.map(({ id, label, Icon }) => {
                      const isActive = activePanel === id
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() => {
                              setIsMobileNavOpen(false)
                              navigatePanel(id)
                            }}
                            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors duration-150 motion-reduce:transition-none ${
                              isActive
                                ? 'bg-muted font-medium text-foreground'
                                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                            }`}
                          >
                            <Icon
                              className="size-4 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate">{label}</span>
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ))
            )}
          </nav>

          {/* Right column: header bar + scrollable panel content. */}
          <div
            data-slot="settings-shell"
            className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
          >
            <TooltipProvider delayDuration={300}>
              <div
                data-slot="settings-header"
                className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-rail-card-bg px-4 md:px-6"
              >
                <div className="flex min-w-0 items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setIsMobileNavOpen(true)}
                        aria-label={t('settings.openSettingsNav')}
                        className="shrink-0 rounded-lg text-muted-foreground md:hidden"
                      >
                        <Menu className="size-4" aria-hidden="true" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t('settings.navigation')}</TooltipContent>
                  </Tooltip>
                  {/* Browser-like history controls for the settings navigation. */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={goBack}
                        disabled={!canGoBack}
                        aria-label={t('common.back')}
                        className="shrink-0 rounded-lg text-muted-foreground disabled:opacity-40"
                      >
                        <ArrowLeft className="size-4" aria-hidden="true" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t('settings.back')}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={goForward}
                        disabled={!canGoForward}
                        aria-label={t('settings.forward')}
                        className="shrink-0 rounded-lg text-muted-foreground disabled:opacity-40"
                      >
                        <ArrowRight className="size-4" aria-hidden="true" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t('settings.forward')}</TooltipContent>
                  </Tooltip>
                  <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
                  {breadcrumb !== null ? (
                    <div className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                      <button
                        type="button"
                        onClick={() => navigate(breadcrumb.rootTo)}
                        aria-label={t('aria.backTo').replace(
                          '{name}',
                          breadcrumb.rootLabel.toLowerCase()
                        )}
                        className="shrink-0 text-muted-foreground transition-colors motion-reduce:transition-none hover:text-foreground"
                      >
                        {breadcrumb.rootLabel}
                      </button>
                      <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                        ›
                      </span>
                      <span className="truncate text-foreground">{breadcrumb.leaf}</span>
                    </div>
                  ) : (
                    <h2 className="truncate text-sm font-semibold text-foreground">
                      {t('common.settings')}
                    </h2>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setIsExpanded((value) => !value)}
                        aria-label={isExpanded ? t('a11y.restore') : t('a11y.maximize')}
                        className="rounded-lg text-muted-foreground"
                      >
                        {isExpanded ? (
                          <Minimize2 className="size-4" aria-hidden="true" />
                        ) : (
                          <Maximize2 className="size-4" aria-hidden="true" />
                        )}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {isExpanded ? t('settings.restore') : t('settings.maximize')}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <Dialog.Close asChild>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('settings.closeSettings')}
                          className="rounded-lg text-muted-foreground"
                        >
                          <X className="size-4" aria-hidden="true" />
                        </Button>
                      </TooltipTrigger>
                    </Dialog.Close>
                    <TooltipContent>{t('settings.closeSettings')}</TooltipContent>
                  </Tooltip>
                </div>
              </div>

              {settingsWriteError ? (
                <div
                  data-slot="settings-write-error"
                  role="alert"
                  className="mx-3 mt-3 flex items-start gap-2 rounded-lg border border-danger-000/30 bg-danger-000/10 px-3 py-2 text-xs text-danger-000"
                >
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <p className="min-w-0 flex-1 break-words py-0.5">
                    {isSettingsWriteErrorKey(settingsWriteError)
                      ? t(settingsWriteError)
                      : settingsWriteError}
                  </p>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('settings.dismissSettingsError')}
                        className="-my-1 -mr-1 shrink-0 rounded-md text-danger-000 hover:bg-danger-000/10 hover:text-danger-000"
                        onClick={clearSettingsWriteError}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t('settings.dismiss')}</TooltipContent>
                  </Tooltip>
                </div>
              ) : null}
            </TooltipProvider>

            <div
              data-slot="settings-content-scroll"
              className="min-h-0 flex-1 overflow-y-auto bg-background"
            >
              <div className="mx-auto min-h-full w-full max-w-[840px]">
                {breadcrumb === null && activePanelLabel ? (
                  <div
                    data-slot="settings-page-title"
                    className="sticky top-0 z-10 bg-background px-6 pb-2 pt-6"
                  >
                    <h2 className="text-[22px] font-semibold leading-7 tracking-[-0.01em] text-foreground">
                      {activePanelLabel}
                    </h2>
                  </div>
                ) : null}
                {activePanel === 'skills' ? (
                  <SkillsPanel
                    view={skillsView}
                    onNavigate={navigateSkills}
                    canImportInstalledSkills={canImportInstalledSkills}
                  />
                ) : activePanel === 'knowledge' ? (
                  <KnowledgePanel />
                ) : activePanel === 'specialists' ? (
                  <SpecialistsPanel view={specialistsView} onNavigate={navigateSpecialists} />
                ) : activePanel === 'connectors' ? (
                  connectorsView.kind === 'detail' ? (
                    <ConnectorDetailView
                      id={connectorsView.id}
                      onManagePermissions={() => navigatePanel('permissions')}
                    />
                  ) : connectorsView.kind === 'add' ? (
                    <ConnectorAddForm
                      initialTransport={connectorsView.transport}
                      initialTemplate={connectorsView.template}
                      onDone={() => navigateConnectors({ kind: 'list' })}
                      onCancel={() => navigateConnectors({ kind: 'list' })}
                    />
                  ) : connectorsView.kind === 'import' ? (
                    <ConnectorImportView
                      onUse={(template) =>
                        navigateConnectors({
                          kind: 'add',
                          transport: template.transport === 'stdio' ? 'local' : 'remote',
                          template
                        })
                      }
                      onCancel={() => navigateConnectors({ kind: 'list' })}
                    />
                  ) : connectorsView.kind === 'export' ? (
                    <ConnectorExportView
                      key={connectorsView.id}
                      id={connectorsView.id}
                      onDone={() => navigateConnectors({ kind: 'list' })}
                    />
                  ) : connectorsView.kind === 'edit' ? (
                    <ConnectorAddForm
                      editServer={customServers.find((s) => s.id === connectorsView.id)}
                      onDone={() => navigateConnectors({ kind: 'list' })}
                      onCancel={() => navigateConnectors({ kind: 'list' })}
                    />
                  ) : (
                    <ConnectorsPanel onNavigate={navigateConnectors} />
                  )
                ) : activePanel === 'tools' ? (
                  <ToolsPanel />
                ) : activePanel === 'compute' ? (
                  computeView.kind === 'add' ? (
                    <ComputeAddForm
                      onCreated={(providerId) => navigateCompute({ kind: 'detail', providerId })}
                      onCancel={() => navigateCompute({ kind: 'list' })}
                    />
                  ) : computeView.kind === 'detail' ? (
                    <ComputeHostDetail
                      providerId={computeView.providerId}
                      onRemoved={() => navigateCompute({ kind: 'list' })}
                    />
                  ) : (
                    <ComputePanel onNavigate={navigateCompute} />
                  )
                ) : activePanel === 'memory' ? (
                  <MemoryPanel />
                ) : activePanel === 'tags' ? (
                  <TagsPanel
                    onOpenResource={(resource) => {
                      // Navigate to the owning panel's detail/edit view for the tagged resource.
                      if (resource.kind === 'skill') navigatePanel('skills')
                      else if (resource.kind === 'connector') navigatePanel('connectors')
                      else navigatePanel('specialists')
                    }}
                  />
                ) : activePanel === 'goals' ? (
                  <GoalPanel />
                ) : activePanel === 'routine' ? (
                  <RoutinePanel />
                ) : activePanel === 'endpoint' ? (
                  <EndpointPanel />
                ) : activePanel === 'credentials' ? (
                  <CredentialsPanel />
                ) : activePanel === 'storage' ? (
                  <StoragePanel
                    onContinueToAgent={() => {
                      navigatePanel('agent')
                    }}
                  />
                ) : activePanel === 'permissions' ? (
                  <PermissionsPanel
                    onOpenSession={onOpenSession}
                    onOpenConnector={(id) =>
                      navigateConnectors(
                        customServers.some((server) => server.id === id)
                          ? { kind: 'edit', id }
                          : { kind: 'detail', id }
                      )
                    }
                  />
                ) : activePanel === 'archived' ? (
                  <ArchivedPanel view={archivedView} onNavigate={navigateArchived} />
                ) : activePanel === 'runtimes' ? (
                  <RuntimesPanel
                    title={t('settings.notebookRuntimesTitle')}
                    description={t('settings.notebookRuntimesDesc')}
                    onOpenNetwork={() => navigatePanel('network')}
                  />
                ) : activePanel === 'network' ? (
                  <NetworkPanel view={networkView} onNavigate={navigateNetwork} />
                ) : activePanel === 'protection' ? (
                  <ExecutionProtectionPanel />
                ) : activePanel === 'usage' ? (
                  // The usage view reads every session's content, which the list tier does not carry, so it
                  // fetches the full catalog when it is opened rather than aggregating from summaries.
                  <TokenUsagePanelContainer projects={projects} />
                ) : activePanel === 'general' ? (
                  <GeneralPanel />
                ) : activePanel === 'remote-control' ? (
                  <RemoteControlPanel />
                ) : activePanel === 'agent' ? (
                  <AgentPanel
                    title={t('settings.agentFrameworkTitle')}
                    description={t('settings.agentFrameworkDesc')}
                  />
                ) : isProviderFormOpen ? (
                  // Add/edit provider is a secondary page reached via the shared back/forward arrows.
                  <div className="p-5">
                    {/* Secret writes fail closed when the OS keychain is unavailable. */}
                    {!encryptionAvailable ? (
                      <p className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                        Secure key storage is unavailable. API keys cannot be saved until the system
                        keychain is unlocked or authorized.
                      </p>
                    ) : null}
                    <ProviderForm
                      value={formValue}
                      onChange={(patch) => setFormValue((current) => ({ ...current, ...patch }))}
                      hasStoredKey={editingProvider?.hasKey}
                      maskedKey={editingProvider?.maskedKey}
                      needsKey={editingProvider?.needsKey}
                      errors={formErrors}
                      supportedModels={editingProvider?.models}
                      onRefreshModels={
                        editingProvider?.type === 'official' &&
                        editingProvider.hasKey &&
                        editingProvider.vendorId &&
                        resolveVendorModelsUrl(editingProvider.vendorId, editingProvider.region)
                          ? () => void handleRefreshModels(editingProvider.id)
                          : undefined
                      }
                      isRefreshingModels={isRefreshingModels}
                      disabled={isSaving}
                      encryptionAvailable={encryptionAvailable}
                      showCodexSubscriptions={
                        agentFrameworkId === 'codex' && editingProvider === undefined
                      }
                      showClaudeIsolated={
                        agentFrameworkId === 'claude-code' && editingProvider === undefined
                      }
                      defaultCustomApiEndpoint={customApiEndpoint}
                    />
                    {statusMessage ? (
                      <p
                        className={`mt-3 text-sm ${statusOk ? 'text-primary' : 'text-destructive'}`}
                        role="alert"
                      >
                        {statusMessage}
                      </p>
                    ) : null}
                    <div className="mt-6 flex justify-end gap-2">
                      <Button type="button" variant="ghost" onClick={closeForm} disabled={isSaving}>
                        {t('common.cancel')}
                      </Button>
                      <Button type="button" onClick={() => void handleSave()} disabled={!canSave}>
                        {isSaving ? t('common.saving') : t('common.save')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <ProvidersPanel
                    onCreateProvider={openCreate}
                    onEditProvider={openEdit}
                    busyProviderId={busyProviderId}
                    onBusyProviderChange={setBusyProviderId}
                  />
                )}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
})

export { SettingsPage, type SettingsPageHandle }
