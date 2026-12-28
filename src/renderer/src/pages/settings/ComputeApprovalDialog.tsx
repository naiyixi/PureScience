import { useState } from 'react'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import { ShieldAlert, ChevronDown, ChevronUp } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useLanguage, type TranslationKey } from '@/i18n'

import { Button } from '@/components/ui/button'
import {
  dialogDescriptionClassName,
  dialogFooterClassName,
  dialogOverlayClassName,
  dialogPanelClassName,
  dialogTitleClassName
} from '@/components/ui/dialog-chrome'
import { useRetainedDialogValue } from '@/components/ui/use-retained-dialog-value'
import { cn } from '@/lib/utils'
import {
  PermissionScopeConfirmationDialog,
  type BroadPermissionScope
} from '@/pages/workspace/PermissionScopeConfirmationDialog'
import type { ExecutionProtectionLevel } from '../../../../shared/execution-protection'
import { useComputeStore } from '@/stores/compute-store'

// A modal approval card for a pending compute call_command. The card cannot be dismissed without
// a decision — the call is held open in main until the user responds (or a 5-minute timeout fires).
//
// Four approval scopes; Broker persists Session/Project/Global and the compute adapter receives a
// one-call allow decision only after that write succeeds.
//   Once             — approve this call only; card shown every time
//   {t('settings.thisSessionScope')}      — approve for (provider, operation) for this persisted session
//   {t('settings.thisProjectScope')}      — approve for (provider, operation) for all future calls in this project
//   Always            — approve for (provider, operation) across projects
export function ComputeApprovalDialog(): React.JSX.Element | null {
  const { t } = useLanguage()
  const request = useComputeStore((state) => state.pendingApprovals[0])
  const respondApproval = useComputeStore((state) => state.respondApproval)
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(null)
  const [pendingBroadScope, setPendingBroadScope] = useState<BroadPermissionScope>()

  const dialogRequest = useRetainedDialogValue(request)
  // The approval card mounts already open (the request is why it exists): the restore runs on
  // unmount. Placed before the early return below — hooks run in the same order every render.
  const focusRestore = useDialogFocusRestore(Boolean(request))
  if (!dialogRequest) return null

  const deny = (): void => void respondApproval(dialogRequest.id, 'deny')
  const approveOnce = (): void => void respondApproval(dialogRequest.id, 'once')
  const approveSession = (): void => void respondApproval(dialogRequest.id, 'conversation')
  const confirmBroadScope = (): void => {
    if (!pendingBroadScope) return
    const scope = pendingBroadScope
    setPendingBroadScope(undefined)
    void respondApproval(dialogRequest.id, scope)
  }

  const isLongCommand = dialogRequest.command_preview !== dialogRequest.command_full
  const showFull = expandedRequestId === dialogRequest.id

  // A remote run cannot be isolated by this machine, and the card must say so before the decision. When
  // the resolved level is unprotected, the remembered scopes are NOT offered: under the default policy
  // such a grant would not be honored on the next call, so offering it would promise something the app
  // will not keep. Widening that is an explicit opt-in in Settings → Execution protection.
  const protection = dialogRequest.protection
  const isUnprotected = protection?.level === 'unprotected'
  const protectionLabelKey: TranslationKey | undefined = protection
    ? (
        {
          'os-sandbox': 'protection.levelOsSandbox',
          'network-allowlist': 'protection.levelNetworkAllowlist',
          unprotected: 'protection.levelUnprotected'
        } satisfies Record<ExecutionProtectionLevel, TranslationKey>
      )[protection.level]
    : undefined

  return (
    <>
      {/* One modal at a time: the broad-scope confirmation replaces this card instead of opening on top
          of it (no dialog-inside-dialog). Cancelling brings the card back; confirming answers the request. */}
      {pendingBroadScope ? null : (
        <Dialog.Root open={Boolean(request)}>
          <Dialog.Portal>
            <Dialog.Overlay className={cn(dialogOverlayClassName, 'z-[60]')} />
            <Dialog.Content
              onOpenAutoFocus={focusRestore.onOpenAutoFocus}
              onCloseAutoFocus={focusRestore.onCloseAutoFocus}
              onInteractOutside={(event) => event.preventDefault()}
              onEscapeKeyDown={(event) => event.preventDefault()}
              className={dialogPanelClassName(
                'z-[60] w-[min(480px,calc(100vw-2rem))] overscroll-contain'
              )}
            >
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-500" aria-hidden="true" />
                <div className="min-w-0">
                  <Dialog.Title className={dialogTitleClassName}>
                    {t('settings.allowRemoteCommand')}
                  </Dialog.Title>
                  <Dialog.Description
                    className={cn(dialogDescriptionClassName, 'text-xs [text-wrap:pretty]')}
                  >
                    {t('settings.remoteCommandsNotSandboxed')}
                  </Dialog.Description>
                </div>
              </div>

              <div className="mt-3 space-y-1.5 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <div className="flex gap-2">
                  <span className="w-16 shrink-0 text-muted-foreground">
                    {t('settings.approvalHost')}
                  </span>
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {dialogRequest.provider_name}
                  </span>
                </div>
                <div className="flex gap-2">
                  <span className="w-16 shrink-0 text-muted-foreground">
                    {t('settings.intent')}
                  </span>
                  <span className="min-w-0 break-words text-foreground">
                    {dialogRequest.intent}
                  </span>
                </div>
                <div className="flex gap-2">
                  <span className="w-16 shrink-0 text-muted-foreground">
                    {t('settings.command')}
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="break-all font-mono text-muted-foreground">
                      {showFull ? dialogRequest.command_full : dialogRequest.command_preview}
                    </span>
                    {isLongCommand && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRequestId((id) =>
                            id === dialogRequest.id ? null : dialogRequest.id
                          )
                        }
                        className="mt-1 flex items-center gap-0.5 text-xs text-primary hover:underline"
                        aria-expanded={showFull}
                      >
                        {showFull ? (
                          <>
                            <ChevronUp className="size-3" aria-hidden="true" /> {t('ui.showless')}
                          </>
                        ) : (
                          <>
                            <ChevronDown className="size-3" aria-hidden="true" />{' '}
                            {t('ui.showfullcommand')}
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
                {dialogRequest.inputs_summary && (
                  <div className="flex gap-2">
                    <span className="w-16 shrink-0 text-muted-foreground">
                      {t('settings.inputs')}
                    </span>
                    <span className="min-w-0 break-words text-foreground">
                      {dialogRequest.inputs_summary}
                    </span>
                  </div>
                )}
              </div>

              {protectionLabelKey && (
                <div
                  data-slot="compute-approval-protection"
                  className={cn(
                    'mt-3 space-y-1.5 rounded-lg border p-3 text-xs',
                    isUnprotected
                      ? 'border-destructive/40 bg-destructive/10'
                      : 'border-border bg-card'
                  )}
                >
                  <div className="flex gap-2">
                    <span className="w-16 shrink-0 text-muted-foreground">
                      {t('protection.runEvidenceLabel')}
                    </span>
                    <span
                      data-slot="compute-approval-protection-level"
                      className={cn(
                        'min-w-0 font-medium',
                        isUnprotected ? 'text-destructive' : 'text-foreground'
                      )}
                    >
                      {t(protectionLabelKey)}
                    </span>
                  </div>
                  {isUnprotected && (
                    <>
                      <p className="text-muted-foreground">
                        {t('protection.approvalUnprotectedBody')}
                      </p>
                      <p className="text-muted-foreground">
                        {t('protection.approvalPolicyPointer')}
                      </p>
                    </>
                  )}
                </div>
              )}

              <div className={cn(dialogFooterClassName, 'mt-4 flex-wrap')}>
                <Button type="button" variant="destructive" onClick={deny}>
                  {t('common.deny')}
                </Button>
                <Button type="button" variant="outline" onClick={approveOnce}>
                  {t('ws.once')}
                </Button>
                {/* Remembered scopes are hidden for an unprotected run (see the note above the label):
                only an explicit opt-in in settings makes such a grant effective. */}
                {!isUnprotected && (
                  <>
                    <Button type="button" variant="outline" onClick={approveSession}>
                      {t('settings.thisSessionScope')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setPendingBroadScope('project')}
                    >
                      {t('settings.thisProjectScope')}
                    </Button>
                    <Button type="button" onClick={() => setPendingBroadScope('global')}>
                      {t('settings.alwaysScope')}
                    </Button>
                  </>
                )}
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
      <PermissionScopeConfirmationDialog
        confirmation={
          pendingBroadScope
            ? {
                scope: pendingBroadScope,
                subject: `remote commands on ${dialogRequest.provider_name}`,
                codeExecution: true
              }
            : undefined
        }
        onCancel={() => setPendingBroadScope(undefined)}
        onConfirm={confirmBroadScope}
      />
    </>
  )
}
