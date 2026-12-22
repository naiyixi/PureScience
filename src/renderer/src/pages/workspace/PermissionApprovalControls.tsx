import { Check, ChevronDown, ChevronRight, Info } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLanguage, type TranslationKey } from '@/i18n'

import type { AcpPermissionRequest } from '../../../../shared/acp'
import type { NotebookSessionRequest } from '../../../../shared/notebook'
import { isEnvEnabled } from '../../../../shared/notebook-runtime'
import {
  permissionSettlementOptions,
  permissionSettlementSiblings
} from '../../../../shared/permission-settlement'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { dialogTitleClassName } from '@/components/ui/dialog-chrome'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  recordPresentedPermissionRequest,
  usePermissionAskSummary
} from '@/lib/permission-ask-ledger'
import { resolveNotebookLanguage, resolveNotebookRunToolName } from './notebook-tool-names'
import {
  describePermissionRequest,
  isArtifactWriteRequest,
  isMcpPermissionRequest,
  isSpecialistDeleteRequest,
  isSpecialistSwitchRequest,
  type PermissionPresentation,
  type NotebookRuntime
} from './permission-request-presentation'
import {
  PermissionScopeConfirmationDialog,
  type BroadPermissionScope,
  type PermissionScopeConfirmation
} from './PermissionScopeConfirmationDialog'
import { SpecialistDeleteDetail } from './SpecialistDeleteDetail'
import { SpecialistSwitchDetail } from './SpecialistSwitchDetail'
import { WorkspaceToolCodeBlock } from './WorkspaceToolCodeBlock'
import { notebookRiskLines, notebookRiskTitle } from '@/lib/notebook-risk-copy'

type PermissionApprovalControlsProps = {
  requests: AcpPermissionRequest[]
  onRespond: (requestId: string, optionId?: string) => void | Promise<void>
  // Session locator for the notebook env badge; optional so the controls render standalone
  // (isolation tests, sessions without notebook context).
  notebookLookup?: NotebookSessionRequest
}

type PermissionOption = AcpPermissionRequest['options'][number]
type PermissionScope = 'once' | 'session' | 'project' | 'global'
type PendingScopeConfirmation = PermissionScopeConfirmation & {
  requestId: string
  optionId: string
}

type ScopeOption = { scope: PermissionScope; label: TranslationKey; subtitle: TranslationKey }

const SCOPE_OPTIONS: ScopeOption[] = [
  { scope: 'once', label: 'ws.once', subtitle: 'ws.thisCallOnly' },
  { scope: 'session', label: 'ws.thisSession', subtitle: 'ws.acrossRestartsForSession' },
  { scope: 'project', label: 'ws.thisProject', subtitle: 'ws.acrossSessionsInProject' },
  { scope: 'global', label: 'ws.global', subtitle: 'ws.acrossAllProjects' }
]
const PERMISSION_SCOPES = SCOPE_OPTIONS.map(({ scope }) => scope)

// The ACP option kind that backs each scope. A scope is only offered when the request
// actually carries that exact kind — we never substitute one for the other, since that
// would grant a wider (or narrower) permission than the label promises.
const SCOPE_KIND: Partial<Record<PermissionScope, string>> = {
  once: 'allow_once',
  session: 'allow_always'
}

const getOptionScope = (option: PermissionOption): PermissionScope | undefined => {
  if (option.scope && PERMISSION_SCOPES.includes(option.scope)) return option.scope
  if (option.scope !== undefined) return undefined

  const kind = option.kind.toLowerCase()
  if (kind === SCOPE_KIND.once) return 'once'
  if (kind === SCOPE_KIND.session) return 'session'
  return undefined
}

// The subset of scopes the request can actually satisfy, derived from its exact option kinds.
const getAvailableScopes = (options: PermissionOption[]): Set<PermissionScope> => {
  const scopes = new Set<PermissionScope>()
  for (const option of options) {
    const scope = getOptionScope(option)
    if (scope) scopes.add(scope)
  }
  return scopes
}

// Returns the optionId for Allow at the chosen scope — matched by exact kind only, no fallback.
const getAllowOptionId = (
  options: PermissionOption[],
  scope: PermissionScope
): string | undefined => options.find((option) => getOptionScope(option) === scope)?.optionId

// Returns the optionId to use for Deny, or undefined to cancel. Prefer the one-time reject so a
// single Deny never silently applies a permanent `reject_always` just because the provider listed
// it first; fall back to any reject kind only when reject_once is absent.
const getDenyOptionId = (options: PermissionOption[]): string | undefined =>
  options.find((o) => o.kind.toLowerCase() === 'reject_once')?.optionId ??
  options.find((o) => o.kind.toLowerCase().startsWith('reject_'))?.optionId

// The optionIds the Allow split-button can reach across both scopes (allow_once + allow_always).
// The scope toggle chooses between them, so both count as reachable for the extra-options diff.
const allowOptionIds = (options: PermissionOption[]): string[] =>
  PERMISSION_SCOPES.map((scope) => getAllowOptionId(options, scope)).filter(
    (id): id is string => id !== undefined
  )

// Options the primary Allow/Deny controls can't reach, rendered as their own labeled buttons so a
// protocol-offered choice is never silently dropped (which would leave Allow disabled and Deny
// sending cancel). Reachable = both Allow scopes + the single reject the Deny control sends. So an
// extra is a non-canonical kind, a SECOND same-scope allow option (e.g. two allow_always with
// different provider scopes), or an unrepresented reject option (e.g. reject_always when Deny sent
// reject_once) — all kept selectable.
const getExtraOptions = (
  options: PermissionOption[],
  reachableAllowIds: string[],
  denyOptionId: string | undefined
): PermissionOption[] => {
  const reachable = new Set<string>(reachableAllowIds)
  if (denyOptionId) reachable.add(denyOptionId)
  return options.filter((option) => !reachable.has(option.optionId))
}

// Canonical, protocol-derived action word for a known option kind; undefined for unknown kinds.
// The kind is trusted protocol semantics; the provider-supplied name is NOT, so an untrusted
// allow_always named "Reject" must still read as an Allow action.
const CANONICAL_ACTION_LABEL: Record<string, TranslationKey> = {
  allow_once: 'ws.allowOnce',
  allow_always: 'ws.allowAlways',
  reject_once: 'ws.rejectOnce',
  reject_always: 'ws.rejectAlways'
}

// Label for an extra-option button. For a known kind, use the canonical action word and append the
// provider name only to disambiguate (never as the action itself). For an unknown kind, the
// provider name is all we have, so show it verbatim.
const getExtraOptionLabel = (
  option: PermissionOption,
  t: (key: TranslationKey) => string
): string => {
  const canonicalKey = CANONICAL_ACTION_LABEL[option.kind.toLowerCase()]
  const canonical = canonicalKey ? t(canonicalKey) : undefined
  if (!canonical) return option.name
  const provider = option.name.trim()
  return provider && provider.toLowerCase() !== canonical.toLowerCase()
    ? `${canonical} · ${provider}`
    : canonical
}

const getScopeConfirmationSubject = (
  presentation: PermissionPresentation,
  request: AcpPermissionRequest,
  t: (key: TranslationKey) => string
): { subject: string; codeExecution: boolean } => {
  if (presentation.notebookRuntime) {
    return { subject: presentation.notebookRuntime, codeExecution: true }
  }

  switch (presentation.categoryLabel) {
    case 'Command execution':
      return {
        subject: request.commandPrefix?.length ? t('ws.thisCommandGroup') : t('ws.thisCommand'),
        codeExecution: true
      }
    case 'File access':
      return { subject: t('ws.thisFileRead'), codeExecution: false }
    case 'File change':
      return { subject: t('ws.thisFileChange'), codeExecution: false }
    case 'Network access':
      return { subject: t('ws.thisNetworkRequest'), codeExecution: false }
    case 'Artifact save':
      return { subject: t('ws.thisArtifactSave'), codeExecution: false }
    case 'External service':
      return {
        subject: request.mcpIdentity
          ? (presentation.actionDetail ?? t('ws.thisExternalService'))
          : t('ws.thisExternalService'),
        codeExecution: false
      }
    case 'Notebook control':
      return { subject: t('ws.thisNotebookAction'), codeExecution: false }
    default:
      return { subject: t('ws.thisTool'), codeExecution: false }
  }
}

type PermissionCode = { code: string; language?: string }

// Whether a tool is one of the notebook server's kernel-run tools whose input we can preview as
// code. Requiring the notebook server segment (not just the suffix) keeps a lookalike tool from
// another MCP server — e.g. a `notebook_execute` that takes a production target — on the generic
// JSON path so all its arguments stay reviewable. Shared with the transcript renderer.
// Resolves a request's notebook tool name from EITHER identity field. The broker can send a
// namespaced title (mcp.purescience_notebook.notebook_execute) alongside a bare leaf
// providerToolName (notebook_execute); only the namespaced field carries the server segment the
// identity check needs, so we return whichever field matches (or undefined for non-notebook tools).
const resolveNotebookToolName = (request: AcpPermissionRequest): string | undefined =>
  isMcpPermissionRequest(request) ? resolveNotebookRunToolName(request.mcpIdentity) : undefined

// Derives displayable code and language from the tool's raw input.
const extractPermissionCode = (request: AcpPermissionRequest): PermissionCode | undefined => {
  const raw = request.rawInput
  const rawInput =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

  const isExecute = request.toolKind === 'execute' || request.providerToolName === 'Bash'

  // Notebook / kernel execute: check code > command > script. Preserve the value verbatim —
  // this is the exact code about to run, so leading indentation / trailing newlines must not
  // be stripped from what the user reviews. Checked before the execute branch because notebook
  // runs also report kind:execute, and their namespaced identity may live only in `title`.
  const notebookToolName = resolveNotebookToolName(request)
  if (notebookToolName) {
    const input =
      rawInput.arguments &&
      typeof rawInput.arguments === 'object' &&
      !Array.isArray(rawInput.arguments)
        ? (rawInput.arguments as Record<string, unknown>)
        : rawInput
    for (const key of ['code', 'command', 'script'] as const) {
      const v = input[key]
      if (typeof v === 'string' && v.trim()) {
        return { code: v, language: resolveNotebookLanguage(notebookToolName, input, v) }
      }
    }
    // No code field present; return nothing rather than showing raw kernel metadata as JSON.
    return undefined
  }

  // Shell execute: prefer the structured command field (verbatim), then use the title only for
  // the known Bash provider. Other execute titles can be generic labels, not concrete commands.
  // MCP execute inputs are arbitrary tool arguments and must not be reinterpreted as local shell.
  if (isExecute && !isMcpPermissionRequest(request)) {
    const cmd = rawInput.command
    if (typeof cmd === 'string' && cmd.trim()) return { code: cmd, language: 'bash' }
    if (request.providerToolName === 'Bash' && request.title?.trim()) {
      return { code: request.title, language: 'bash' }
    }
  }

  // All other tools: pretty-print input as JSON.
  try {
    const serialized = JSON.stringify(rawInput, null, 2)
    if (serialized && serialized !== '{}') return { code: serialized, language: 'json' }
  } catch {
    /* non-serializable */
  }

  return undefined
}

// A friendly action title for the code card header, matching the transcript's activity phrasing.
const getPermissionActionTitle = (
  request: AcpPermissionRequest,
  fallback: string,
  t: (key: TranslationKey) => string
): string => {
  if (resolveNotebookToolName(request)) return t('ws.runNotebookCell')
  if (isArtifactWriteRequest(request)) return t('ws.artifactFileInput')
  if (isMcpPermissionRequest(request)) return t('ws.externalServiceInput')
  if (request.toolKind === 'execute' || request.providerToolName === 'Bash')
    return t('ws.runCommand')
  return fallback
}

// Activity-style collapsible card that shows the code about to run, defaulting to expanded.
const PermissionCodeSection = ({
  title,
  code,
  language
}: PermissionCode & { title: string }): React.JSX.Element => {
  const [expanded, setExpanded] = useState(true)

  return (
    <div className="w-full overflow-hidden rounded-lg bg-muted/60 px-2 py-1.5">
      <button
        type="button"
        data-testid="permission-code-toggle"
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-[13px] transition-colors hover:bg-muted"
        onClick={() => setExpanded((e) => !e)}
      >
        <span
          className={cn(
            'inline-flex w-4 shrink-0 items-center justify-center text-muted-foreground transition-transform duration-200',
            expanded && 'rotate-90'
          )}
        >
          <ChevronRight className="size-3.5" strokeWidth={2.2} aria-hidden="true" />
        </span>
        <span className="min-w-0 truncate text-left font-medium text-foreground">{title}</span>
        {language ? (
          <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-muted-foreground">
            {language}
          </span>
        ) : null}
      </button>
      {expanded && (
        <div className="mx-1 mb-1.5 md:ml-[30px]">
          <WorkspaceToolCodeBlock code={code} language={language} copyable />
        </div>
      )}
    </div>
  )
}

// Per-session env-name lookups, cached so every prompt in the same chat reuses a single read.
// Keyed by sessionId + kernel kind so a python badge and an R badge never share a stale answer.
const notebookEnvCache = new Map<string, Promise<string | undefined>>()

// Resolves the environment a session's notebook kernel of the requested kind runs in, best-known
// first: the matching live kernel, then the latest matching run, and finally the enabled runtime
// from Settings → Runtimes (what a kernel of that kind started now would bind).
// Sessions with no notebook history and no bridge (tests) resolve to undefined — no badge.
const lookupNotebookEnvironment = async (
  request: NotebookSessionRequest,
  kernelKind: 'python' | 'r'
): Promise<string | undefined> => {
  const notebookApi = window.api?.notebook
  if (notebookApi) {
    try {
      const state = await notebookApi.state(request)
      const live = state.environments.find(
        (environment) => environment.kind === kernelKind && environment.environment
      )?.environment
      if (live) return live
      for (let i = state.runs.length - 1; i >= 0; i -= 1) {
        const run = state.runs[i]
        const env = run.kernelKind === kernelKind ? run.environment : undefined
        if (env) return env
      }
    } catch {
      /* no notebook for this session yet — fall through to the Settings default */
    }
  }

  const runtimeApi = window.api?.runtime
  if (!runtimeApi) return undefined
  try {
    const [lists, enablement] = await Promise.all([
      runtimeApi.listEnvironments(),
      runtimeApi.getEnablement(kernelKind)
    ])
    const enabled = lists[kernelKind].filter((env) => isEnvEnabled(env, enablement))
    // Mirror the session's default binding: the app-managed env wins over user-registered ones.
    const fallback = enabled.find((env) => env.provenance === 'app-managed') ?? enabled[0]
    return fallback?.label
  } catch {
    return undefined
  }
}

const useNotebookEnvironment = (
  lookup: NotebookSessionRequest | undefined,
  kernelKind: 'python' | 'r' | undefined
): string | undefined => {
  const [environment, setEnvironment] = useState<{ key: string; name: string | undefined }>()
  const lookupKey = lookup ? `${lookup.projectName ?? ''}:${lookup.sessionId}` : undefined
  const key = lookupKey && kernelKind ? `${lookupKey}:${kernelKind}` : undefined
  useEffect(() => {
    if (!lookup || !key || !kernelKind) return
    let cancelled = false
    let cached = notebookEnvCache.get(key)
    if (!cached) {
      cached = lookupNotebookEnvironment(lookup, kernelKind)
      notebookEnvCache.set(key, cached)
    }
    void cached.then((name) => {
      if (!cancelled) setEnvironment({ key, name })
    })
    return () => {
      cancelled = true
    }
    // lookup is a fresh object per render; the primitive key is the real dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, kernelKind])
  if (!environment || environment.key !== key) return undefined
  return environment.name
}

const PermissionImpactTip = ({
  description,
  detail
}: {
  description: string
  detail?: string
}): React.JSX.Element => {
  const { t } = useLanguage()
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={t('ws.permissionImpactInfo')}
            data-testid="permission-impact-info"
            className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Info className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-none whitespace-nowrap">
          <div className="space-y-1">
            {detail ? <p>{detail}</p> : null}
            <p className={detail ? 'text-muted-foreground' : undefined}>{description}</p>
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

// Header cluster for permission prompts: a user-facing category, an available notebook environment,
// and the authorization-scope information affordance.
const PermissionHeaderBadges = ({
  lookup,
  runtime,
  categoryLabel,
  scopeDescription
}: {
  lookup: NotebookSessionRequest | undefined
  runtime?: NotebookRuntime
  categoryLabel: string
  scopeDescription: string
}): React.JSX.Element => {
  const { t } = useLanguage()
  const kernelKind = runtime === 'python' ? 'python' : runtime === 'r' ? 'r' : undefined
  const envName = useNotebookEnvironment(lookup, kernelKind)

  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      <Badge variant="secondary" data-testid="permission-category-badge">
        {categoryLabel}
      </Badge>
      {envName ? (
        <Badge variant="secondary" data-testid="permission-env-badge">
          {envName}
        </Badge>
      ) : null}
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={t('ws.permissionInfo')}
              data-testid="permission-tool-info"
              className="flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Info className="size-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-none whitespace-nowrap">
            {scopeDescription}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </span>
  )
}

// Popover listing the two available scope choices.
const ScopeDropdown = ({
  selected,
  available,
  onSelect,
  onClose
}: {
  selected: PermissionScope
  available: Set<PermissionScope>
  onSelect: (scope: PermissionScope) => void
  onClose: (restoreTriggerFocus?: boolean) => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  const ref = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const options = SCOPE_OPTIONS.filter(({ scope }) => available.has(scope))
  const selectedIndex = options.findIndex(({ scope }) => scope === selected)

  useEffect(() => {
    itemRefs.current[selectedIndex]?.focus()
  }, [selectedIndex])

  useEffect(() => {
    // Listen on `click` (not `mousedown`) so it pairs with the chevron's onClick toggle: the
    // chevron stops propagation, so its own click never reaches here and re-opens the menu.
    const onDocClick = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    // Escape dismisses the menu, matching the keyboard affordance implied by aria-haspopup.
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose(true)
      }
    }
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('click', onDocClick)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={t('ws.authorizationScope')}
      className="absolute bottom-full right-0 z-10 mb-1.5 min-w-44 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-menu outline-none"
    >
      {options.map(({ scope, label, subtitle }, index) => (
        <button
          key={scope}
          ref={(item) => {
            itemRefs.current[index] = item
          }}
          type="button"
          role="menuitemradio"
          aria-checked={selected === scope}
          className={cn(
            'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-muted',
            selected === scope && 'bg-muted'
          )}
          onClick={() => {
            onSelect(scope)
            onClose()
          }}
          onKeyDown={(event) => {
            const lastIndex = options.length - 1
            let nextIndex: number | undefined

            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSelect(scope)
              onClose()
              return
            }
            if (event.key === 'ArrowDown') nextIndex = index === lastIndex ? 0 : index + 1
            if (event.key === 'ArrowUp') nextIndex = index === 0 ? lastIndex : index - 1
            if (event.key === 'Home') nextIndex = 0
            if (event.key === 'End') nextIndex = lastIndex

            if (nextIndex !== undefined) {
              event.preventDefault()
              itemRefs.current[nextIndex]?.focus()
            }
          }}
        >
          {/* Label column: left-aligned flush to padding so both rows line up */}
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-xs font-medium text-foreground">{t(label)}</span>
            <span className="text-[11px] leading-tight text-muted-foreground">{t(subtitle)}</span>
          </div>
          {/* Check column: right side, fixed slot so selection never shifts the label */}
          <span className="flex w-3.5 shrink-0 justify-center text-primary">
            {selected === scope ? <Check className="size-3.5" strokeWidth={2.5} /> : null}
          </span>
        </button>
      ))}
    </div>
  )
}

const PermissionApprovalControls = ({
  requests,
  onRespond,
  notebookLookup
}: PermissionApprovalControlsProps): React.JSX.Element | null => {
  const { t } = useLanguage()
  const [scope, setScope] = useState<PermissionScope>('session')
  const [scopeOpen, setScopeOpen] = useState(false)
  const [scopeConfirmation, setScopeConfirmation] = useState<PendingScopeConfirmation | undefined>(
    undefined
  )
  const [submittingRequestId, setSubmittingRequestId] = useState<string | undefined>(undefined)
  const submittingRequestIdRef = useRef<string | undefined>(undefined)
  const scopeTriggerRef = useRef<HTMLButtonElement>(null)
  const allowPrimaryRef = useRef<HTMLButtonElement>(null)
  const closeScopeMenu = useCallback((restoreTriggerFocus = false) => {
    setScopeOpen(false)
    if (restoreTriggerFocus) queueMicrotask(() => scopeTriggerRef.current?.focus())
  }, [])

  // Show only the oldest pending request; the rest stay queued.
  const request = requests[0]

  // P0-9: how often this conversation has put a card in front of the reader. Recorded here, in the
  // component that renders the card, so the number is the surface's own count rather than the main
  // process's request log (which also contains everything the broker resolved by itself).
  const askSummary = usePermissionAskSummary(request?.sessionId)
  useEffect(() => {
    if (request) recordPresentedPermissionRequest(request)
  }, [request])

  // Default to Session when available: it avoids repeated prompts without silently widening to a
  // whole Project or Global grant. Once remains the fallback for requests without Session scope.
  const availableScopes = request ? getAvailableScopes(request.options) : new Set<PermissionScope>()
  const defaultScope: PermissionScope = availableScopes.has('session')
    ? 'session'
    : availableScopes.has('once')
      ? 'once'
      : availableScopes.has('project')
        ? 'project'
        : 'global'

  // Reset per-request UI state (scope + open menu) whenever the displayed request changes,
  // so nothing leaks from the previously answered prompt.
  const requestId = request?.requestId
  const [lastRequestId, setLastRequestId] = useState(requestId)
  if (lastRequestId !== requestId) {
    setLastRequestId(requestId)
    setScope(defaultScope)
    setScopeOpen(false)
    setScopeConfirmation(undefined)
    setSubmittingRequestId(undefined)
  }

  if (!request) return null

  // Guard against a stale scope no longer offered by the current request.
  const effectiveScope = availableScopes.has(scope) ? scope : defaultScope
  const permCode = extractPermissionCode(request)
  const presentation = describePermissionRequest(request)
  const allowOptionId = getAllowOptionId(request.options, effectiveScope)
  const denyOptionId = getDenyOptionId(request.options)
  // The Allow button reads "Allow" + one of these scope words, so "once"/"globally" were the last two
  // English words left on a blocking decision prompt: the session/project halves were already keyed.
  // "globally" reuses the scope word the broad-scope confirmation dialog shows, so the two surfaces
  // cannot drift into different words for the same scope.
  const scopeLabel: Record<PermissionScope, string> = {
    once: t('ws.permissionScopeOnce'),
    session: t('ws.forThisSession'),
    project: t('ws.forThisProject'),
    global: t('permissionScope.scopeGlobal')
  }
  const notebookRuntimeLabel: Partial<Record<NotebookRuntime, string>> = {
    python: 'Python',
    r: 'R',
    js: 'JavaScript REPL',
    bash: 'notebook shell'
  }
  // The tooltip under the info affordance. Interpolation stays here (some suites render with a
  // non-interpolating fallback dictionary), matching PermissionScopeConfirmationDialog's own usage.
  const scopeDescription = !allowOptionId
    ? t('ws.approvalScopeNone')
    : effectiveScope === 'once'
      ? t('ws.approvalScopeOnce')
      : effectiveScope === 'project'
        ? t('ws.approvalScopeProject')
        : effectiveScope === 'global'
          ? t('ws.approvalScopeGlobal')
          : presentation.notebookRuntime
            ? t('ws.approvalScopeSessionRuntime').replace(
                '{runtime}',
                notebookRuntimeLabel[presentation.notebookRuntime] ?? ''
              )
            : t('ws.approvalScopeSession')
  const hasScopePicker = availableScopes.size > 1
  const isSubmitting = submittingRequestId === request.requestId
  const respondOnce = (optionId?: string, broadScopeConfirmed = false): void => {
    if (submittingRequestIdRef.current === request.requestId) return

    const selectedScope = request.options.find((option) => option.optionId === optionId)?.scope
    if (
      !broadScopeConfirmed &&
      optionId &&
      (selectedScope === 'project' || selectedScope === 'global')
    ) {
      requestBroadScopeConfirmation(selectedScope, optionId)
      return
    }

    const submittedRequestId = request.requestId
    submittingRequestIdRef.current = submittedRequestId
    setSubmittingRequestId(submittedRequestId)
    setScopeOpen(false)

    const releaseSubmission = (): void => {
      if (submittingRequestIdRef.current !== submittedRequestId) return

      submittingRequestIdRef.current = undefined
      setSubmittingRequestId((current) => (current === submittedRequestId ? undefined : current))
    }

    Promise.resolve(onRespond(submittedRequestId, optionId)).then(
      releaseSubmission,
      releaseSubmission
    )
  }

  // Any option the Allow (either scope) / Deny controls can't reach — a non-canonical protocol
  // kind, or a second same-kind option — is surfaced as its own labeled button so a
  // protocol-offered choice is never silently discarded. See getExtraOptions.
  const extraOptions = getExtraOptions(
    request.options,
    allowOptionIds(request.options),
    denyOptionId
  )

  // The same decision, asked several times: requests that share a settlement identity (one MCP tool,
  // one command group) are settled together instead of prompting once per tool call. Only options every
  // member offers are offered for the batch — settling something a request never asked about is not ours
  // to do (P3-9 / 3.6).
  const settlementSiblings = permissionSettlementSiblings(request, requests)
  const batchOptions = request.options.filter((option) =>
    permissionSettlementOptions([request, ...settlementSiblings]).includes(option.optionId)
  )
  const batchAllowOptionId = getAllowOptionId(batchOptions, effectiveScope)
  const batchDenyOptionId = getDenyOptionId(batchOptions)
  const respondBatch = (optionId: string): void => {
    if (submittingRequestIdRef.current !== undefined) return
    for (const target of [request, ...settlementSiblings]) {
      Promise.resolve(onRespond(target.requestId, optionId)).catch(() => undefined)
    }
  }

  const batchRow =
    settlementSiblings.length > 0 ? (
      <div
        data-testid="permission-settlement-batch"
        className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        <span>
          {t('ws.permissionBatchSiblings').replace('{count}', String(settlementSiblings.length))}
        </span>
        {batchAllowOptionId ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => respondBatch(batchAllowOptionId)}
          >
            {t('ws.permissionBatchAllowAll')}
          </Button>
        ) : null}
        {batchDenyOptionId ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => respondBatch(batchDenyOptionId)}
          >
            {t('ws.permissionBatchDenyAll')}
          </Button>
        ) : null}
      </div>
    ) : null

  const isMcp = isMcpPermissionRequest(request)
  const isShell = !isMcp && (request.toolKind === 'execute' || request.providerToolName === 'Bash')
  // Specialist deletes render the primary action as a destructive Delete (prototype scene 8) — the
  // only request kind that re-words and recolors the Allow control.
  const isDeleteRequest = isSpecialistDeleteRequest(request)

  // Most identity details stay in the impact tip. When no path or preview exists, retain the only
  // actionable target inline so the approval is reviewable without relying on hover.
  // v2.1.0: the notebook risk review, when this request is the gate for a cell run. The words come from
  // the receipt, not from a sentence built in main, so the card reads in the reader's language.
  const notebookRisk = request.riskReview
  const riskTitle = notebookRisk ? notebookRiskTitle(t, notebookRisk) : undefined
  const riskLines = notebookRisk ? notebookRiskLines(t, notebookRisk) : []
  // A receipt-derived title wins over the raw request title: the request's own title is a main-process
  // string, so showing it beside a localized one would print English into a nine-language card.
  const headerName = riskTitle ?? request.providerToolName ?? request.title
  const titleDetail = ((): string | undefined => {
    if (riskTitle) return undefined
    if (presentation.hideToolIdentity) return undefined
    if (isMcp) {
      return presentation.actionDetail
    }
    if (!request.title || request.title === permCode?.code) return undefined
    if (!request.providerToolName) return request.title
    if (isShell) {
      return !permCode && request.title !== request.providerToolName ? request.title : undefined
    }
    return request.title !== headerName ? request.title : request.providerToolName
  })()
  const showInlineDetail =
    !isMcp && Boolean(titleDetail) && !permCode && !request.toolLocations?.length
  const closeScopeConfirmation = (): void => {
    setScopeConfirmation(undefined)
    queueMicrotask(() => allowPrimaryRef.current?.focus())
  }

  const requestBroadScopeConfirmation = (
    broadScope: BroadPermissionScope,
    optionId: string
  ): void => {
    const confirmationCopy = getScopeConfirmationSubject(presentation, request, t)
    setScopeOpen(false)
    setScopeConfirmation({
      ...confirmationCopy,
      scope: broadScope,
      requestId: request.requestId,
      optionId
    })
  }

  const confirmBroadScope = (): void => {
    const pending = scopeConfirmation
    setScopeConfirmation(undefined)
    if (!pending || pending.requestId !== request.requestId) return
    respondOnce(pending.optionId, true)
  }

  return (
    <div className="mb-2 flex w-full max-w-full flex-col gap-3 rounded-2xl border border-border bg-card p-5 text-xs leading-5 text-card-foreground shadow-dialog outline-none motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200">
      {/* Header: plain-language action plus its classification and notebook context. */}
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={cn(dialogTitleClassName, 'min-w-0 truncate')}>
            {presentation.actionTitle}
          </span>
          <PermissionImpactTip description={presentation.description} detail={titleDetail} />
        </div>
        <PermissionHeaderBadges
          lookup={notebookLookup}
          runtime={presentation.notebookRuntime}
          categoryLabel={presentation.categoryLabel}
          scopeDescription={scopeDescription}
        />
      </div>

      {/* How dense the asking has become in this conversation (P0-9). Shown from the second card on:
          on the first card the count carries no information, and the surface should stay quiet until
          there is something to say. The repeat half is the part a session-scope grant removes. */}
      {askSummary && askSummary.asked > 1 ? (
        <p
          data-testid="permission-ask-density"
          className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
        >
          <span>{t('ws.permissionAsksCount').replace('{count}', String(askSummary.asked))}</span>
          {askSummary.repeated > 0 ? (
            <span>
              {t('ws.permissionAsksRepeat').replace('{count}', String(askSummary.repeated))}
            </span>
          ) : null}
        </p>
      ) : null}

      {/* Affected file targets — the canonical location field, shown so read/edit/delete
          prompts always reveal the path being authorized. Wraps to keep full values readable. */}
      {request.toolLocations?.length ? (
        <div className="flex flex-wrap gap-x-2 gap-y-0.5 break-all text-xs text-muted-foreground">
          {request.toolLocations.map((location) => (
            <span key={location.path}>{location.path}</span>
          ))}
        </div>
      ) : null}

      {/* What the review found, rule by rule: the name in the reader's words, the id the receipt uses,
          and the line of the code block below to read. An allow has nothing to show and renders nothing. */}
      {riskLines.length ? (
        <div data-testid="notebook-risk-review" className="flex flex-col gap-0.5">
          {riskTitle ? <p className="text-xs font-medium text-foreground">{riskTitle}</p> : null}
          <ul className="flex flex-col gap-0.5">
            {riskLines.map((line) => (
              <li key={line} className="break-all text-xs text-muted-foreground">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {showInlineDetail ? (
        <p className="break-all text-xs text-muted-foreground">{titleDetail}</p>
      ) : null}

      {/* The same decision pending more than once: settle it once instead of once per tool call. */}
      {batchRow}

      {request.commandPrefix?.length ? (
        <p className="break-all text-xs text-muted-foreground">
          Remembered scopes apply to commands starting with:{' '}
          <code className="rounded-md bg-accent/50 px-1.5 py-0.5 font-mono text-sm text-primary">
            {JSON.stringify(request.commandPrefix)}
          </code>
        </p>
      ) : null}

      {/* Specialist switch/delete requests show a friendly detail block instead of the raw
          redacted payload; all other requests keep the activity-style code preview. */}
      {isSpecialistSwitchRequest(request) ? (
        <SpecialistSwitchDetail request={request} />
      ) : isSpecialistDeleteRequest(request) ? (
        <SpecialistDeleteDetail request={request} />
      ) : permCode ? (
        <PermissionCodeSection
          key={requestId}
          title={getPermissionActionTitle(
            request,
            presentation.actionDetail ?? presentation.actionTitle,
            t
          )}
          code={permCode.code}
          language={permCode.language}
        />
      ) : null}

      {/* Allow / Deny button row; wraps so long provider-supplied option labels can never
          push the primary Allow/Deny controls out of view. */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* Split Allow button: main action + scope chevron; the menu anchors to this group's right edge.
            Styled like the shared Button (default size, including flex centering so the label baseline
            matches the neighboring Button primitives) but kept as two segments so the chevron
            stays a separate tab stop with its own aria-haspopup semantics. */}
        <div className="relative flex items-stretch overflow-visible rounded-lg">
          {hasScopePicker && scopeOpen && (
            <ScopeDropdown
              selected={effectiveScope}
              available={availableScopes}
              onSelect={setScope}
              onClose={closeScopeMenu}
            />
          )}
          <div className="flex items-stretch overflow-hidden rounded-lg">
            <button
              ref={allowPrimaryRef}
              type="button"
              data-testid="allow-primary"
              className={cn(
                'inline-flex h-8 select-none items-center justify-center gap-1 whitespace-nowrap px-3 text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50',
                isDeleteRequest
                  ? 'bg-destructive text-destructive-foreground hover:bg-destructive/80'
                  : 'bg-primary text-primary-foreground hover:bg-primary/80'
              )}
              disabled={!allowOptionId || isSubmitting}
              onClick={() => {
                if (!allowOptionId) return
                respondOnce(allowOptionId)
              }}
            >
              {isDeleteRequest ? (
                <span className="font-semibold">{t('common.delete')}</span>
              ) : (
                <>
                  <span className="font-semibold">{t('ws.permissionAllow')}</span>{' '}
                  <span className="font-normal">{scopeLabel[effectiveScope]}</span>
                </>
              )}
            </button>
            {hasScopePicker ? (
              <>
                <div
                  className={cn(
                    'w-px',
                    isDeleteRequest ? 'bg-destructive-foreground/25' : 'bg-primary-foreground/25'
                  )}
                />
                <button
                  ref={scopeTriggerRef}
                  type="button"
                  data-testid="scope-chevron"
                  aria-label={t('ui.chooseauthorizationscope')}
                  aria-expanded={scopeOpen}
                  aria-haspopup="menu"
                  className={cn(
                    'inline-flex h-8 select-none items-center justify-center px-2 outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50',
                    isDeleteRequest
                      ? 'bg-destructive text-destructive-foreground hover:bg-destructive/80'
                      : 'bg-primary text-primary-foreground hover:bg-primary/80'
                  )}
                  disabled={isSubmitting}
                  onClick={(e) => {
                    // Stop propagation so this click doesn't reach the dropdown's document
                    // click-listener and immediately re-close the menu it just opened.
                    e.stopPropagation()
                    setScopeOpen((o) => !o)
                  }}
                >
                  <ChevronDown className="size-4" />
                </button>
              </>
            ) : null}
          </div>
        </div>
        {/* Fallback buttons for any protocol option the Allow/Deny controls can't reach, so an
            unrecognized or ambiguous same-kind option stays selectable rather than disappearing.
            Provider-controlled labels can be long: override the Button's shrink-0/whitespace-nowrap
            so the label wraps inside the card instead of overflowing it. */}
        {extraOptions.map((option) => (
          <Button
            key={option.optionId}
            type="button"
            variant="outline"
            data-testid="extra-option"
            className="h-auto min-h-8 min-w-0 max-w-full shrink whitespace-normal break-words py-1"
            disabled={isSubmitting}
            onClick={() => respondOnce(option.optionId)}
          >
            {getExtraOptionLabel(option, t)}
          </Button>
        ))}
        <Button
          type="button"
          variant="outline"
          data-testid="deny-button"
          className="px-4"
          disabled={isSubmitting}
          onClick={() => respondOnce(denyOptionId)}
        >
          {t('common.deny')}
        </Button>
      </div>
      <PermissionScopeConfirmationDialog
        confirmation={scopeConfirmation}
        onCancel={closeScopeConfirmation}
        onConfirm={confirmBroadScope}
      />
    </div>
  )
}

export { PermissionApprovalControls }
