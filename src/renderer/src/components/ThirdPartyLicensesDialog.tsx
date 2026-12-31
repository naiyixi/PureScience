import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '@/i18n'
import { DialogShell } from '@/components/ui/dialog-shell'

type ThirdPartyLicenseEntry = {
  name: string
  version: string
  license: string
}

type ThirdPartyLicensesDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Settings → General → About → Third-Party Licenses: lists the license summaries collected from the
// installed dependency tree so users can review what ships inside the app.
//
// Layout: on the shared `DialogShell` (header/footer pinned, body scrolls). It used to be a Radix
// ScrollArea inside a `max-h` flex column without `overflow-hidden`; measured 2026-12-31 in the packaged
// window, the ScrollArea viewport was 4,216 px tall for a 640 px dialog, 77 elements painted past the
// rounded bottom and the Close button's centre hit tested as list text instead of the button. The body is
// now the shell's plain `overflow-y-auto` scroller, and each `<pre>` shows its licence text in full:
// every one of the 21 entries used to be clipped by `max-h-40` (21/21 had scrollHeight > clientHeight).
const ThirdPartyLicensesDialog = ({
  open,
  onOpenChange
}: ThirdPartyLicensesDialogProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [entries, setEntries] = useState<ThirdPartyLicenseEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One request per opening. The effect used to depend on `entries.length` and `loading`, so an EMPTY
  // result could never satisfy its own guard: setEntries([]) + setLoading(false) re-triggered the
  // effect and asked again — a loop that hammered the main process (real log: 371 collection runs in
  // 0.228 s from a single open dialog, `main*.log` 2026-09-18, each one logging a failed read). The
  // ref keeps the request count independent of the answer, and is cleared on failure so reopening the
  // dialog retries instead of showing the error forever.
  const requestedRef = useRef(false)

  useEffect(() => {
    if (!open || requestedRef.current) return
    requestedRef.current = true
    void (async () => {
      setLoading(true)
      try {
        const result = await window.api.settings.getThirdPartyLicenses()
        setEntries(result)
        setError(null)
      } catch {
        requestedRef.current = false
        setError(t('settings.thirdPartyLicensesFailed'))
      } finally {
        setLoading(false)
      }
    })()
  }, [open, t])

  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={t('settings.thirdPartyLicenses')}
      description={t('settings.thirdPartyLicensesDesc')}
      closeLabel={t('common.close')}
      panelClassName="w-[min(600px,calc(100vw-2rem))]"
      bodyClassName="py-3"
    >
      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t('settings.thirdPartyLicensesLoading')}
        </p>
      ) : error ? (
        <p className="py-8 text-center text-sm text-destructive">{error}</p>
      ) : entries.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t('settings.thirdPartyLicensesEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-4">
          {entries.map((entry) => (
            <li key={entry.name} className="flex flex-col gap-1">
              <span className="text-sm font-semibold text-foreground">
                {entry.name}{' '}
                <span className="font-normal text-muted-foreground">v{entry.version}</span>
              </span>
              <pre className="rounded-md bg-muted p-2 text-xs leading-4 break-words whitespace-pre-wrap text-muted-foreground">
                {entry.license}
              </pre>
            </li>
          ))}
        </ul>
      )}
    </DialogShell>
  )
}

export { ThirdPartyLicensesDialog }
