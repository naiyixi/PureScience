import { useLanguage } from '@/i18n'

import type { UsePureBioRuntime } from './use-purebio-runtime'

// Download-status line for the PureBio-agent card. The runtime is a downloadable bundle, not something the
// app carries: until it is installed the card shows a download button; once installed it shows the pinned
// version and a way to remove the downloaded copy again; a tampered or missing install shows the verifier's
// named reason and offers a fresh download. Nothing is shown while the first state read has not answered
// (or the bridge has no such method).
//
// Only the buttons swallow clicks: the line sits inside the card's own click target, and a click on the
// status text must still pick the card (a whole-block stopPropagation turned the card's middle into dead
// space — the centre click landed there and selection silently did nothing).
export const PureBioRuntimeControl = ({
  view,
  installing,
  removing,
  error,
  install,
  remove
}: Pick<
  UsePureBioRuntime,
  'view' | 'installing' | 'removing' | 'error' | 'install' | 'remove'
>): React.JSX.Element | null => {
  const { t } = useLanguage()
  if (view === null) return null

  const installed = view.status === 'installed'
  const needsDownload = !installed
  const busy = installing || removing

  return (
    <div className="mt-1.5 space-y-1">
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
      <div className="flex items-center gap-2">
        {needsDownload ? (
          <button
            type="button"
            data-testid="purebio-runtime-download"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation()
              void install()
            }}
            className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            {installing
              ? t('settings.agentBuiltinDownloading')
              : view.status === 'invalid'
                ? t('settings.agentBuiltinRedownload')
                : t('settings.agentBuiltinDownload')}
          </button>
        ) : null}
        {installed ? (
          <button
            type="button"
            data-testid="purebio-runtime-update"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation()
              void install()
            }}
            className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            {installing ? t('settings.agentBuiltinDownloading') : t('settings.agentBuiltinUpdate')}
          </button>
        ) : null}
        {view.status !== 'not-installed' ? (
          <button
            type="button"
            data-testid="purebio-runtime-remove"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation()
              void remove()
            }}
            className="rounded-md px-1.5 py-1 text-xs text-muted-foreground underline-offset-2 transition-colors duration-150 hover:text-foreground hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            {removing ? t('settings.agentBuiltinRemoving') : t('settings.agentBuiltinRemove')}
          </button>
        ) : null}
      </div>
      {error ? (
        <p data-testid="purebio-runtime-error" className="text-xs text-red-600 dark:text-red-400">
          {error.kind === 'remove'
            ? t('settings.agentBuiltinRemoveFailed', {
                detail: `${error.reason}: ${error.detail}`
              })
            : t('settings.agentBuiltinDownloadFailed', {
                detail: `${error.reason}: ${error.detail}`
              })}
        </p>
      ) : null}
    </div>
  )
}
