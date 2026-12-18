import { useLanguage } from '@/i18n'

import type { UsePureBioRuntime } from './use-purebio-runtime'

// Download-status line for the PureBio-agent card. The runtime is a downloadable bundle, not something the
// app carries: until it is installed the card shows a download button; once installed it shows the pinned
// version; a tampered or missing install shows the verifier's named reason and offers a fresh download.
// Nothing is shown while the first state read has not answered (or the bridge has no such method).
export const PureBioRuntimeControl = ({
  view,
  installing,
  error,
  install
}: Pick<
  UsePureBioRuntime,
  'view' | 'installing' | 'error' | 'install'
>): React.JSX.Element | null => {
  const { t } = useLanguage()
  if (view === null) return null

  const installed = view.status === 'installed'
  const needsDownload = !installed

  return (
    <div className="mt-1.5 space-y-1" onClick={(event) => event.stopPropagation()}>
      {installed ? (
        <p data-testid="purebio-runtime-status" className="text-xs text-muted-foreground">
          {t('settings.agentBuiltinRuntimeInstalled', { version: view.version ?? '' })}
        </p>
      ) : null}
      {view.status === 'invalid' ? (
        <p
          data-testid="purebio-runtime-invalid"
          className="text-xs text-amber-600 dark:text-amber-400"
        >
          {t('settings.agentBuiltinRuntimeInvalid', { reason: view.reason ?? 'invalid' })}
        </p>
      ) : null}
      {needsDownload ? (
        <button
          type="button"
          data-testid="purebio-runtime-download"
          disabled={installing}
          onClick={() => void install()}
          className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          {installing
            ? t('settings.agentBuiltinDownloading')
            : view.status === 'invalid'
              ? t('settings.agentBuiltinRedownload')
              : t('settings.agentBuiltinDownload')}
        </button>
      ) : null}
      {error ? (
        <p data-testid="purebio-runtime-error" className="text-xs text-red-600 dark:text-red-400">
          {t('settings.agentBuiltinDownloadFailed', { detail: `${error.reason}: ${error.detail}` })}
        </p>
      ) : null}
    </div>
  )
}
