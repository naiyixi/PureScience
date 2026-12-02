import { AlertDialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { dialogOverlayClassName, dialogPanelClassName } from '@/components/ui/dialog-chrome'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import { cn } from '@/lib/utils'
import type { NotebookMemoryPrompt } from '@/lib/notebook-memory-copy'

// The confirmation a pressured notebook run has to pass. It is an AlertDialog rather than a toast on
// purpose: main already refused the run, so the two honest answers are "run anyway" (re-sends the same
// run with `memoryPressureAcknowledged`) and "cancel" (nothing was provisioned, nothing to undo).
// Cancelling is the escape hatch; it is not dismissible into a silent retry, because that would make a
// refused run look like a click that did nothing.

export const NotebookMemoryPressureDialog = ({
  prompt,
  onConfirm,
  onCancel
}: {
  prompt: NotebookMemoryPrompt | undefined
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element | null => {
  const focusRestore = useDialogFocusRestore(Boolean(prompt))
  if (!prompt) return null

  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={cn(dialogOverlayClassName, 'z-[60]')} />
        <AlertDialog.Content
          data-testid="notebook-memory-pressure-dialog"
          onOpenAutoFocus={focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          className={dialogPanelClassName('z-[60] w-[min(440px,calc(100vw-2rem))]')}
        >
          <AlertDialog.Title className="text-sm font-semibold">{prompt.title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-xs text-muted-foreground">
            {prompt.body}
          </AlertDialog.Description>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button
                type="button"
                variant="ghost"
                data-testid="notebook-memory-pressure-cancel"
                onClick={onCancel}
              >
                {prompt.cancel}
              </Button>
            </AlertDialog.Cancel>
            <Button
              type="button"
              data-testid="notebook-memory-pressure-run-anyway"
              onClick={onConfirm}
            >
              {prompt.confirm}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
