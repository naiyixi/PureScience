import { AlertDialog } from 'radix-ui'
import { useRef, useState } from 'react'
import { useLanguage } from '@/i18n'

import { Button } from '@/components/ui/button'
import {
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from '@/components/ui/card'
import {
  dialogDescriptionClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { Separator } from '@/components/ui/separator'
import type { StorageInfo } from '../../../../shared/storage'
import { useSettingsStore } from '@/stores/settings-store'
import { DataRootWarning } from '@/components/DataRootWarning'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'

type LocationStepProps = {
  // Fetched once by the wizard shell up front, so this step has the default location to show.
  dataRootInfo: StorageInfo | null
  locationDraft: LocationDraft
  onLocationDraftChange: (draft: LocationDraft) => void
  relaunchError: string | undefined
  onRelaunchErrorChange: (error: string | undefined) => void
  onBack: () => void
  // Relaunch replaces the whole wizard with a bare "Setting up…" screen, so the flag lives in the
  // shell and this step only reports it.
  setIsRelaunching: (value: boolean) => void
}

type LocationDraft = {
  chosenParent: string
  chosenDataRoot: string
  chosenKind: 'move' | 'adopt' | null
}

// Final step (doubles as Finish): pick where large data lives, then either completeOnboarding
// (default kept) or confirm a restart that applies the new root. Only `dataRoot` is ever touched
// here — the config root (settings, sessions, db, claude, skills) always stays at its fixed default.
const LocationStep = ({
  dataRootInfo,
  locationDraft,
  onLocationDraftChange,
  relaunchError,
  onRelaunchErrorChange,
  onBack,
  setIsRelaunching
}: LocationStepProps): React.JSX.Element => {
  const { t } = useLanguage()
  const completeOnboarding = useSettingsStore((state) => state.completeOnboarding)
  const { chosenParent, chosenDataRoot, chosenKind } = locationDraft
  const [locationError, setLocationError] = useState<string | undefined>(undefined)
  const [confirmRestart, setConfirmRestart] = useState(false)
  // Guards against handleKeepDefault's completeOnboarding firing spuriously after Restart:
  // AlertDialog.Action fires onOpenChange(false) on click (same as Cancel), and closures inside
  // that handler can't see isRelaunching's update from the same synchronous batch, so a ref is
  // used instead of state for this check.
  const focusRestore = useDialogFocusRestore(confirmRestart)
  const isRestartingRef = useRef(false)

  const handleBrowseLocation = async (): Promise<void> => {
    const picked = await window.api.storage.pickDirectory()
    if (!picked) return

    const result = await window.api.storage.inspectDataRoot(picked)
    if (result.kind === 'invalid') {
      setLocationError(result.error)
      return
    }

    onLocationDraftChange({
      chosenParent: picked,
      chosenDataRoot: result.dataRoot,
      chosenKind: result.kind
    })
    onRelaunchErrorChange(undefined)
    setLocationError(undefined)
  }

  const handleResetLocation = (): void => {
    onLocationDraftChange({ chosenParent: '', chosenDataRoot: '', chosenKind: null })
    onRelaunchErrorChange(undefined)
    setLocationError(undefined)
  }

  const handleFinishLocation = async (): Promise<void> => {
    if (chosenParent) {
      // A custom location was chosen: gate completeOnboarding behind the user's confirmation.
      // Calling completeOnboarding immediately would flip the App-level startup gate to 'app'
      // and unmount this wizard (and this confirm dialog) before it could ever be shown.
      setConfirmRestart(true)
    } else {
      // Default kept: nothing more to do, the App gate takes it from here — no relaunch.
      await completeOnboarding()
    }
  }

  const handleKeepDefault = async (): Promise<void> => {
    // AlertDialog.Action also fires onOpenChange(false) on click (it closes the dialog like Cancel
    // does), which would otherwise call this a second time right after handleRestart. A ref (not
    // isRelaunching state) is required here: both handlers run synchronously in the same click
    // event, so a state-based check would still read the pre-update closure value.
    if (isRestartingRef.current) return

    setConfirmRestart(false)
    await completeOnboarding()
  }

  const handleRestart = async (): Promise<void> => {
    isRestartingRef.current = true
    setConfirmRestart(false)
    onRelaunchErrorChange(undefined)
    setIsRelaunching(true)

    // Deliberately NOT calling the renderer completeOnboarding() here: it flips
    // onboardingCompletedAt immediately, which would make App.tsx's startup gate swap this
    // wizard for Home (showing the OLD data root) before setDataRootAndRelaunch even runs, and
    // would turn the failure branch below into dead code. Instead the main-process handler marks
    // onboarding complete itself, in the same step as setDataRoot, right before it relaunches -
    // so the gate only flips once the new location is actually persisted.
    const result = await window.api.storage.setDataRootAndRelaunch(chosenParent, true)
    if (!result.ok) {
      // The app is not relaunching; the gate was never flipped, so we're still on the wizard -
      // surface the error here and let the user retry or fall back to Keep default.
      isRestartingRef.current = false
      setIsRelaunching(false)
      onRelaunchErrorChange(result.error ?? t('onboarding.relaunchFailed'))
    }
  }

  return (
    <>
      <CardHeader className="gap-1.5 rounded-t-2xl px-8 py-7">
        <CardTitle className="text-lg font-semibold tracking-tight">
          {t('onboarding.whereStoreData')}
        </CardTitle>
        <CardDescription className="text-sm leading-relaxed">
          {t('onboarding.largeFilesHere')}
          {t('onboarding.largeFilesHereTail')}
        </CardDescription>
      </CardHeader>
      <Separator className="bg-border-200" />

      <CardContent className="flex-1 px-8 py-7">
        <section aria-label={t('ui.choosedatalocation')} className="space-y-5">
          {relaunchError ? (
            <p
              className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              {t('onboarding.locationSwitchFailed').replace('{reason}', relaunchError)}
            </p>
          ) : null}

          <div className="rounded-xl border border-border-200 p-4">
            <span className="text-xs font-medium text-text-100">{t('onboarding.location')}</span>
            <div className="mt-1 flex items-center gap-2">
              <p
                aria-label={t('ui.datalocationpath')}
                className="flex-1 truncate rounded-lg border border-border-200 bg-bg-000 px-2.5 py-1.5 font-mono text-xs"
              >
                {chosenDataRoot || dataRootInfo?.dataRoot || ''}
              </p>
              <button
                type="button"
                onClick={() => void handleBrowseLocation()}
                className="inline-flex shrink-0 items-center rounded-lg border border-border-200 px-3 py-1.5 text-sm font-medium text-text-000 transition-colors hover:bg-bg-10"
              >
                Browse…
              </button>
            </div>

            {chosenDataRoot ? (
              <p className="mt-2 text-xs text-text-100">
                {t('onboarding.dataWillBeStoredIn')}
                <span className="font-mono">{chosenDataRoot}</span>. PureScience will restart to set
                this up.{' '}
                <button
                  type="button"
                  onClick={handleResetLocation}
                  className="underline underline-offset-2 hover:text-text-000"
                >
                  {t('onboarding.useDefaultLocation')}
                </button>
              </p>
            ) : null}

            {chosenKind === 'adopt' ? (
              <p className="mt-2 text-xs text-text-100">
                This folder already contains PureScience data — it will be used as-is (nothing is
                moved).
              </p>
            ) : null}

            {locationError ? (
              <p className="mt-2 text-xs text-destructive" role="alert">
                {locationError}
              </p>
            ) : null}
          </div>

          <DataRootWarning />
        </section>
      </CardContent>
      <CardFooter className="mt-auto justify-end gap-2 rounded-b-2xl border-border-200 bg-bg-10 px-8 py-4">
        <Button type="button" variant="outline" onClick={onBack}>
          {t('common.back')}
        </Button>
        <Button type="button" onClick={() => void handleFinishLocation()} className="px-4">
          {t('common.finish')}
        </Button>
      </CardFooter>

      <AlertDialog.Root
        open={confirmRestart}
        onOpenChange={(open) => {
          if (!open) void handleKeepDefault()
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={dialogOverlayClassName} />
          <AlertDialog.Content
            className={dialogPanelClassName('w-[min(420px,calc(100vw-2rem))]')}
            onOpenAutoFocus={focusRestore.onOpenAutoFocus}
            onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          >
            <AlertDialog.Title className={dialogTitleClassName}>
              {t('onboarding.restartToSetUp')}
            </AlertDialog.Title>
            <AlertDialog.Description className={dialogDescriptionClassName}>
              PureScience will restart to set up your data at{' '}
              <span className="font-mono">{chosenDataRoot}</span>.
            </AlertDialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <button
                  type="button"
                  className="rounded-lg border border-input px-4 py-2 text-sm font-medium transition-colors hover:bg-accent"
                >
                  {t('onboarding.keepDefault')}
                </button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <button
                  type="button"
                  onClick={() => void handleRestart()}
                  className="rounded-lg border border-primary bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  {t('onboarding.restart')}
                </button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  )
}

export { LocationStep }
export type { LocationDraft }
