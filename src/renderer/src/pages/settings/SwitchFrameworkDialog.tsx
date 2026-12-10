import { AlertDialog } from 'radix-ui'
import { useLanguage } from '@/i18n'

import { Button } from '@/components/ui/button'
import {
  dialogDescriptionClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { useRetainedDialogValue } from '@/components/ui/use-retained-dialog-value'
import { cn } from '@/lib/utils'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'

type SwitchFrameworkDialogProps = {
  // Display name of the framework being switched to; null keeps the dialog closed.
  targetName: string | null
  onCancel: () => void
  onConfirm: () => void
}

// Confirms switching the active agent backend. A conversation can't be resumed on a different backend,
// so switching starts a fresh agent session; open conversations keep their messages and have their
// transcript replayed to the new backend, but live tool state is not carried over.
const SwitchFrameworkDialog = ({
  targetName,
  onCancel,
  onConfirm
}: SwitchFrameworkDialogProps): React.JSX.Element => {
  const { t } = useLanguage()
  const dialogTargetName = useRetainedDialogValue(targetName)
  const focusRestore = useDialogFocusRestore(Boolean(targetName))

  return (
    <AlertDialog.Root
      open={Boolean(targetName)}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={cn(dialogOverlayClassName, 'z-[60]')} />
        <AlertDialog.Content
          onOpenAutoFocus={focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          className={dialogPanelClassName('z-[60] w-[min(440px,calc(100vw-2rem))]')}
        >
          <AlertDialog.Title className={dialogTitleClassName}>
            {t('settings.switchFrameworkTitle', { name: dialogTargetName ?? '' })}
          </AlertDialog.Title>
          {/* 一整句，不在 JSX 里拼英文残句：上一版把句子拆成「英文前缀 + 一条 i18n 键」，
              中文界面里就露出半句英文（这是用户看到的那个混合句子）。 */}
          <AlertDialog.Description className={dialogDescriptionClassName}>
            {t('settings.switchFrameworkBody', { name: dialogTargetName ?? '' })}
          </AlertDialog.Description>
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button type="button" variant="outline">
                {t('common.cancel')}
              </Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button type="button" onClick={onConfirm}>
                {t('common.switch')}
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

export { SwitchFrameworkDialog }
