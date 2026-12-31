import type { ComponentProps, ReactNode } from 'react'
import { Dialog } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import {
  dialogDescriptionClassName,
  dialogFooterClassName,
  dialogHeaderClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { cn } from '@/lib/utils'

// The one shell every long-content dialog is built on.
//
// Measured 2026-12-31 on the Third-Party Licenses dialog (packaged window, 1280x800 and 1024x768): its
// Radix ScrollArea inside a `max-h` flex column had an **unconstrained** viewport (4,216 px tall for a 640 px
// dialog), 77 elements painted past the rounded dialog bottom and `elementFromPoint` over the Close button
// landed on the license list instead of the button. Two causes: the panel had no `overflow-hidden` and the
// scroller was a ScrollArea whose Root carries no height of its own. This shell pins the contract:
//   - the panel is a flex column with `overflow-hidden` and a `max-h` from the viewport (never grows past it);
//   - header and footer are `shrink-0` and never scroll;
//   - the body is a plain `min-h-0 flex-1 overflow-y-auto` scroller, so it shrinks to the space left
//     between them (the same pattern the settings surface and SkillImportApprovalDialog already use).
//
// Dialogs that need their own width/height or extra footer buttons pass `panelClassName` / `footer`.
type DialogShellProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  children: ReactNode
  /** Footer actions; when omitted the shell renders a single Close button. Pass `null` to render no footer. */
  footer?: ReactNode
  /** Appended to the panel's own classes (width, max-height). */
  panelClassName?: string
  /** Appended to the scrolling body's classes. */
  bodyClassName?: string
  headerClassName?: string
  closeLabel?: string
  onEscapeKeyDown?: ComponentProps<typeof Dialog.Content>['onEscapeKeyDown']
  onInteractOutside?: ComponentProps<typeof Dialog.Content>['onInteractOutside']
  onOpenAutoFocus?: ComponentProps<typeof Dialog.Content>['onOpenAutoFocus']
  onCloseAutoFocus?: ComponentProps<typeof Dialog.Content>['onCloseAutoFocus']
}

const DEFAULT_PANEL_CLASS_NAME = 'max-h-[min(85vh,640px)] w-[min(560px,calc(100vw-2rem))]'

const DialogShell = ({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  panelClassName,
  bodyClassName,
  headerClassName,
  closeLabel,
  onEscapeKeyDown,
  onInteractOutside,
  onOpenAutoFocus,
  onCloseAutoFocus
}: DialogShellProps): React.JSX.Element => {
  const focusRestore = useDialogFocusRestore(open)
  const footerContent =
    footer === undefined ? (
      <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
        {closeLabel}
      </Button>
    ) : (
      footer
    )

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={dialogOverlayClassName} />
        <Dialog.Content
          onOpenAutoFocus={onOpenAutoFocus ?? focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus ?? focusRestore.onCloseAutoFocus}
          onEscapeKeyDown={onEscapeKeyDown}
          onInteractOutside={onInteractOutside}
          className={dialogPanelClassName(
            'flex flex-col overflow-hidden',
            DEFAULT_PANEL_CLASS_NAME,
            panelClassName
          )}
        >
          <div className={cn(dialogHeaderClassName, 'shrink-0', headerClassName)}>
            <Dialog.Title className={dialogTitleClassName}>{title}</Dialog.Title>
            <Dialog.Description className={dialogDescriptionClassName}>
              {description}
            </Dialog.Description>
          </div>

          <div className={cn('min-h-0 flex-1 overflow-y-auto', bodyClassName)}>{children}</div>

          {footerContent === null || footerContent === undefined ? null : (
            <div className={cn(dialogFooterClassName, 'shrink-0')}>{footerContent}</div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export { DialogShell }
