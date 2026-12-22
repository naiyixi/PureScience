import { useLanguage, type TranslationKey } from '@/i18n'
import {
  CircleCheck,
  KeyRound,
  LogIn,
  LogOut,
  Pencil,
  PlugZap,
  RefreshCw,
  Loader2,
  Route,
  TriangleAlert,
  Trash2,
  X
} from 'lucide-react'

import type {
  ChatApiEndpoint,
  ClaudeSubscriptionProviderId,
  ProviderValidationFailure,
  ProviderView
} from '../../../../shared/settings'
import {
  codexSubscriptionProviderIdentity,
  isClaudeSubscriptionProvider,
  isCodexSubscriptionProvider,
  providerEndpoints,
  providerValidationFailed,
  resolveCodexSubscriptionType,
  selectClaudeSubscriptionProvider
} from '../../../../shared/settings'
import { getOfficialVendor } from '../../../../shared/provider-registry'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ProviderKindIcon } from './provider-icons'
import { providerKindKey } from './provider-form-value'
import { SettingsIconAction } from './SettingsLayout'

type ProviderListProps = {
  providers: ProviderView[]
  // Provider that sources the currently selected model. Not shown as an "active provider"; used only
  // to keep the in-use provider from being deleted (which would leave no selectable model).
  activeProviderId: string | undefined
  claudeSubscriptionProviderId?: ClaudeSubscriptionProviderId
  busyProviderId?: string
  onEdit: (provider: ProviderView) => void
  onDelete: (provider: ProviderView) => void
  onTest: (provider: ProviderView) => void
  // True while the explicit isolated sign-in flow is open in the browser (cancellable).
  isCodexLoginPending?: boolean
  onCancelCodexLogin?: () => void
  onLoginIsolatedCodex?: () => void
  onLogoutIsolatedCodex?: () => void
  onReimportCodexAuthentication?: (provider: ProviderView) => void
  // xAI Grok OAuth subscription sign-in: device-code flow (browser opens; poll completes).
  isXaiLoginPending?: boolean
  onLoginXai?: (provider: ProviderView) => void
  onLogoutXai?: (provider: ProviderView) => void
  // Claude subscription's browser OAuth sign-in (shared mode): opens the browser and lands
  // credentials in ~/.claude. Mirrors the codex-isolated flow shape.
  isClaudeSharedLoginPending?: boolean
  onLoginSharedClaude?: () => void
  onCancelSharedClaudeLogin?: () => void
  onLogoutSharedClaude?: () => void
  // Claude subscription's isolated mode. The primary sign-in (onLoginIsolatedClaude) is a browser
  // OAuth: the app runs `claude setup-token` under the isolated config dir, which opens the browser
  // and returns the token — mirroring the codex-isolated flow, so it carries a pending flag and a
  // cancel affordance. onLoginIsolatedClaudePaste is the fallback that opens the manual paste modal
  // for users who prefer to mint and paste the token themselves.
  isClaudeIsolatedLoginPending?: boolean
  onLoginIsolatedClaude?: () => void
  onCancelIsolatedClaudeLogin?: () => void
  onLoginIsolatedClaudePaste?: () => void
  onLogoutIsolatedClaude?: () => void
}

// Concise, actionable reason for a failed connection test, shown on the unverified warning.
const describeValidationFailure = (
  failure: ProviderValidationFailure,
  t: (key: TranslationKey) => string
): string => {
  switch (failure.category) {
    case 'auth':
      return failure.message
        ? t('settings.testFailed').replace('{message}', failure.message)
        : t('settings.testFailedAuth')
    case 'network':
      return t('settings.testFailedNetwork')
    case 'bad-url':
      return t('settings.testFailedBadUrl')
    case 'model-not-found':
      return t('settings.testFailedModelNotFound')
    case 'timeout':
      return t('settings.testFailedTimeout')
    case 'incompatible':
      // The pairing, not the credential, is the problem — carry the specific route-mismatch reason.
      return failure.message ?? t('settings.notCompatibleWithAgent')
    case 'server-error':
      // Gateway or source service temporarily unavailable — surface the specific error when present.
      return failure.message
        ? t('settings.testFailedHttpStatus')
            .replace('{message}', failure.message)
            .replace('{status}', String(failure.status ?? ''))
            .replace(' (HTTP )', '')
        : t('settings.testFailedServerError')
    default:
      return failure.message
        ? t('settings.testFailed').replace('{message}', failure.message)
        : t('settings.connectionTestFailed')
  }
}

// Endpoint route + full description for the chat API a provider speaks. Rendered as a route-icon badge
// showing the raw /v1 path (not a vendor name) so the user reads it as "which API shape", distinct from
// the provider's own name/brand: Claude Code needs the Anthropic /v1/messages route, while OpenCode also
// accepts the OpenAI /v1/chat/completions route.
const ENDPOINT_PATHS: Record<ChatApiEndpoint, string> = {
  anthropic: '/v1/messages',
  openai: '/v1/chat/completions',
  responses: '/v1/responses'
}

// Human label for a provider type badge: the vendor name for official providers, else a type name.
const describeType = (provider: ProviderView, t: (key: TranslationKey) => string): string => {
  if (provider.type === 'custom') return t('settings.custom')
  if (provider.type === 'claude-isolated' || provider.type === 'claude-shared')
    return t('settings.claudeSubscription')
  if (isCodexSubscriptionProvider(provider.type)) return codexSubscriptionProviderIdentity().name

  return provider.vendorId
    ? (getOfficialVendor(provider.vendorId)?.label ?? t('settings.official'))
    : t('settings.official')
}

// Lists configured providers with their type, masked key, and model. Each row leads with the
// select/selected control, followed by compact icon actions (test / edit / delete) with hover
// tooltips. Shared by the settings page (the onboarding wizard uses the form directly).
const ProviderList = ({
  providers,
  activeProviderId,
  claudeSubscriptionProviderId,
  busyProviderId,
  onEdit,
  onDelete,
  onTest,
  isCodexLoginPending = false,
  onCancelCodexLogin,
  onLoginIsolatedCodex,
  onLogoutIsolatedCodex,
  onReimportCodexAuthentication,
  isXaiLoginPending = false,
  onLoginXai,
  onLogoutXai,
  isClaudeSharedLoginPending = false,
  onLoginSharedClaude,
  onCancelSharedClaudeLogin,
  onLogoutSharedClaude,
  isClaudeIsolatedLoginPending = false,
  onLoginIsolatedClaude,
  onCancelIsolatedClaudeLogin,
  onLoginIsolatedClaudePaste,
  onLogoutIsolatedClaude
}: ProviderListProps): React.JSX.Element => {
  const { t } = useLanguage()
  if (providers.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
        {t('settings.noProvidersYet')}
      </div>
    )
  }

  const codexProviders = providers.filter((provider) => isCodexSubscriptionProvider(provider.type))
  const selectedCodexProvider =
    codexProviders.find((provider) => provider.id === activeProviderId) ?? codexProviders[0]

  // Collapse both Claude subscription modes into one card while remembering the last configured mode
  // even when another provider currently supplies the selected model.
  const selectedClaudeProvider = selectClaudeSubscriptionProvider(
    providers,
    activeProviderId,
    claudeSubscriptionProviderId
  )

  const displayedProviders = [
    ...providers.filter(
      (provider) =>
        !isCodexSubscriptionProvider(provider.type) && !isClaudeSubscriptionProvider(provider.type)
    ),
    ...(selectedCodexProvider
      ? [{ ...selectedCodexProvider, name: codexSubscriptionProviderIdentity().name }]
      : []),
    ...(selectedClaudeProvider
      ? [{ ...selectedClaudeProvider, name: t('settings.claudeSubscription') }]
      : [])
  ]

  return (
    <TooltipProvider delayDuration={200}>
      <ul className="space-y-2">
        {displayedProviders.map((provider) => {
          const isActiveSource = provider.id === activeProviderId
          const isBusy = provider.id === busyProviderId
          // A failed test flags the provider as unverified: it shows a warning here and is excluded
          // from the model pickers until a later test passes.
          const failure = providerValidationFailed(provider)
            ? provider.lastValidationFailure
            : undefined
          // A passing test shows a green check. Suppressed while a test is in flight.
          const isVerified = !failure && !isBusy && provider.lastValidatedAt !== undefined
          const isCodexSubscription = isCodexSubscriptionProvider(provider.type)
          const codexSubscriptionType = isCodexSubscription
            ? resolveCodexSubscriptionType(provider)
            : undefined
          // The provider sourcing the selected model (and the last remaining one) can't be deleted:
          // removing it would leave no model to run, so its delete action stays disabled.
          const canDelete = !isActiveSource && displayedProviders.length > 1
          // The chat endpoint(s) this provider speaks; defaults to Anthropic when unset (older/custom).
          const providerRoutes = providerEndpoints(provider)
          const endpoint = {
            path: providerRoutes.map((route) => ENDPOINT_PATHS[route]).join(' · '),
            full:
              providerRoutes.map((route) => ENDPOINT_PATHS[route]).join(' and ') +
              (providerRoutes.length > 1 ? ' endpoints' : ' endpoint')
          }

          return (
            <li
              key={provider.id}
              data-slot="settings-list-row"
              className="rounded-2xl border border-border bg-card p-5 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {provider.name}
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      <ProviderKindIcon
                        kindKey={providerKindKey(provider.type, provider.vendorId)}
                        className="size-3"
                      />
                      {describeType(provider, t)}
                    </span>
                    {!isCodexSubscription ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                            aria-label={t('aria.speaksEndpoint').replace('{name}', endpoint.full)}
                          >
                            <Route className="size-3" strokeWidth={2} aria-hidden="true" />
                            {endpoint.path}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          {t('aria.speaksEndpoint').replace('{name}', endpoint.full)}
                        </TooltipContent>
                      </Tooltip>
                    ) : null}
                    {isBusy ? (
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {t('settings.testing')}
                      </span>
                    ) : failure ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className="inline-flex shrink-0 text-amber-500"
                            aria-label={describeValidationFailure(failure, t)}
                          >
                            <TriangleAlert
                              className="size-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>{describeValidationFailure(failure, t)}</TooltipContent>
                      </Tooltip>
                    ) : isVerified ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            className="inline-flex shrink-0 text-emerald-500"
                            aria-label={t('settings.connectionVerified')}
                          >
                            <CircleCheck className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>{t('settings.connectionVerified')}</TooltipContent>
                      </Tooltip>
                    ) : null}
                  </div>
                  <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                    {codexSubscriptionType === 'codex-shared' ? (
                      <div>{t('settings.authImportedIntoApp')}</div>
                    ) : codexSubscriptionType === 'codex-isolated' ? (
                      <div>{t('settings.codexLoginStoredSeparately')}</div>
                    ) : provider.type === 'claude-isolated' && isClaudeIsolatedLoginPending ? (
                      // Browser sign-in in flight. `claude setup-token` opens the browser itself and
                      // waits on a localhost callback; when the browser fails to open it stays silent
                      // (no fallback URL), so tell the user the escape hatch up front: cancel and paste
                      // a setup token instead. Without this line a stuck login looks like a hang.
                      <div>
                        {t('settings.browserOauthDidntOpen')}
                        {t('settings.setupTokenSuffix')}
                      </div>
                    ) : provider.type === 'claude-isolated' ? (
                      // The Claude subscription card carries an OAuth token, so we surface the masked
                      // hint the same way custom/official providers do (no Keychain leak). The
                      // signed in / signed out framing belongs to the card icon, not this line. The
                      // "Expires" line is the issue #347 requirement to make the one-year
                      // setup-token lifetime visible on the card.
                      provider.maskedKey ? (
                        <>
                          <div className="font-mono">
                            {t('settings.tokenPrefix')} {provider.maskedKey}
                          </div>
                          {provider.expiresAt !== undefined ? (
                            <div>
                              {t('settings.expiresPrefix')}{' '}
                              <time dateTime={new Date(provider.expiresAt).toISOString()}>
                                {new Date(provider.expiresAt).toLocaleDateString()}
                              </time>
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <div>{t('settings.notSignedIn')}</div>
                      )
                    ) : (
                      // custom + official both authenticate with a key; official's models come from its
                      // catalog (shown as a count) rather than a single stored model.
                      <>
                        {provider.type === 'custom' && provider.model ? (
                          <div className="truncate">
                            {t('ws.usageModelPrefix')}
                            {provider.model}
                          </div>
                        ) : null}
                        {provider.type === 'official' && provider.models.length > 0 ? (
                          <div className="truncate">
                            {t('providerList.modelCount').replace(
                              '{n}',
                              String(provider.models.length)
                            )}
                          </div>
                        ) : null}
                        {provider.maskedKey ? (
                          <div className="font-mono">Key: {provider.maskedKey}</div>
                        ) : null}
                        {provider.needsKey ? (
                          <div className="text-destructive">{t('ui.keyneedsreentry')}</div>
                        ) : null}
                      </>
                    )}
                    {failure ? (
                      <div className="text-amber-600 dark:text-amber-500">
                        {describeValidationFailure(failure, t)}
                        {/* Same sentence a failed turn shows, from the same key: a provider that cannot
                            be reached has one recovery, wherever the user meets it. */}
                        <div className="text-text-200 mt-0.5">
                          {t('recovery.providerUnreachable')}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {isCodexSubscription && isCodexLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.cancelSignIn')}
                      icon={X}
                      onClick={() => onCancelCodexLogin?.()}
                      className="border border-border text-foreground"
                    />
                  ) : (provider.type === 'claude-isolated' && isClaudeIsolatedLoginPending) ||
                    (provider.type === 'claude-shared' && isClaudeSharedLoginPending) ? (
                    // Browser sign-in in flight: the Cancel affordance lives in the sign-in group
                    // below, so suppress the Test button here to avoid a confusing mid-login test.
                    <></>
                  ) : (
                    <SettingsIconAction
                      label={
                        isCodexSubscription
                          ? t('settings.checkCodexLogin')
                          : t('settings.testConnection')
                      }
                      icon={PlugZap}
                      onClick={() => onTest(provider)}
                      disabled={isBusy}
                      className="border border-border text-foreground"
                    />
                  )}
                  {codexSubscriptionType === 'codex-shared' && !isCodexLoginPending ? (
                    <SettingsIconAction
                      label={t('providerList.reimportCodexLogin')}
                      icon={RefreshCw}
                      onClick={() => onReimportCodexAuthentication?.(provider)}
                      disabled={isBusy}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {codexSubscriptionType === 'codex-isolated' &&
                  !isVerified &&
                  !isCodexLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.signIn')}
                      icon={LogIn}
                      onClick={() => onLoginIsolatedCodex?.()}
                      disabled={isBusy}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {codexSubscriptionType === 'codex-isolated' && isVerified ? (
                    <SettingsIconAction
                      label={t('settings.signOut')}
                      icon={LogOut}
                      onClick={() => onLogoutIsolatedCodex?.()}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'xai-subscription' && !isVerified && !isXaiLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.signInWithXai')}
                      icon={LogIn}
                      onClick={() => onLoginXai?.(provider)}
                      disabled={isBusy}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'xai-subscription' && isXaiLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.waitingForAuthorization')}
                      icon={Loader2}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'xai-subscription' && isVerified && !isXaiLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.signOut')}
                      icon={LogOut}
                      onClick={() => onLogoutXai?.(provider)}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'claude-isolated' &&
                  !isVerified &&
                  !isClaudeIsolatedLoginPending ? (
                    <>
                      <SettingsIconAction
                        label={t('settings.signInWithBrowser')}
                        icon={LogIn}
                        onClick={() => onLoginIsolatedClaude?.()}
                        disabled={isBusy}
                        className="border border-border text-foreground"
                      />
                      <SettingsIconAction
                        label={t('settings.useSetupToken')}
                        icon={KeyRound}
                        onClick={() => onLoginIsolatedClaudePaste?.()}
                        disabled={isBusy}
                        className="border border-border text-foreground"
                      />
                    </>
                  ) : null}
                  {provider.type === 'claude-isolated' && isClaudeIsolatedLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.cancelSignIn')}
                      icon={X}
                      onClick={() => onCancelIsolatedClaudeLogin?.()}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'claude-isolated' && isVerified ? (
                    <SettingsIconAction
                      label={t('settings.signOut')}
                      icon={LogOut}
                      onClick={() => onLogoutIsolatedClaude?.()}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'claude-shared' &&
                  !isVerified &&
                  isClaudeSharedLoginPending ? (
                    // Browser sign-in in flight: swap to Cancel so the user can back out of a login
                    // that won't complete, mirroring codex-isolated (and the OpenAI subscription).
                    <SettingsIconAction
                      label={t('settings.cancelSignIn')}
                      icon={X}
                      onClick={() => onCancelSharedClaudeLogin?.()}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'claude-shared' &&
                  !isVerified &&
                  !isClaudeSharedLoginPending ? (
                    <SettingsIconAction
                      label={t('settings.signInWithBrowser')}
                      icon={LogIn}
                      onClick={() => onLoginSharedClaude?.()}
                      disabled={isBusy}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  {provider.type === 'claude-shared' && isVerified ? (
                    <SettingsIconAction
                      label={t('providerList.disconnectFromPureScience')}
                      icon={LogOut}
                      onClick={() => onLogoutSharedClaude?.()}
                      className="border border-border text-foreground"
                    />
                  ) : null}
                  <SettingsIconAction
                    label="Edit"
                    icon={Pencil}
                    onClick={() => onEdit(provider)}
                    className="border border-border text-foreground"
                  />
                  <SettingsIconAction
                    label="Delete"
                    icon={Trash2}
                    onClick={() => onDelete(provider)}
                    disabled={!canDelete}
                    className="border border-border"
                    danger
                  />
                </div>
              </div>
            </li>
          )
        })}
      </ul>
    </TooltipProvider>
  )
}

export { ProviderList }
