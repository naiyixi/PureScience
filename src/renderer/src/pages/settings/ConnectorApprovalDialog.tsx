import { ShieldAlert } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useState } from 'react'
import { useLanguage } from '@/i18n'

import { Button } from '@/components/ui/button'
import {
  PermissionScopeConfirmationDialog,
  type BroadPermissionScope
} from '@/pages/workspace/PermissionScopeConfirmationDialog'
import { useSettingsStore } from '@/stores/settings-store'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'

// A modal approval card for an un-trusted connector call. A connector tool sends data to an external
// service, so a call that isn't pre-allowed or skip-approved is held until the user decides here.
// Requests are answered one at a time (oldest first); the card can't be dismissed without a decision.
export function ConnectorApprovalDialog(): React.JSX.Element | null {
  const { t } = useLanguage()
  const request = useSettingsStore((state) => state.pendingApprovals[0])
  const connectors = useSettingsStore((state) => state.connectors)
  const customServers = useSettingsStore((state) => state.customServers)
  const respondApproval = useSettingsStore((state) => state.respondApproval)
  const [pendingBroadScope, setPendingBroadScope] = useState<BroadPermissionScope>()
  // Mounts already open, like the other approval dialogs: the restore runs on unmount. Called before the
  // early return below, because hooks have to run in the same order on every render.
  const focusRestore = useDialogFocusRestore(true)

  if (!request) return null
  const availableScopes = request.availableScopes ?? ['once']
  // D6: an app action (a structure-view export) is worded from its own block. Printing the surface id in
  // the connector row would put a false label on the very card the user decides on.
  const appAction = request.appAction

  const displayName =
    connectors.find((c) => c.id === request.connector)?.displayName ??
    customServers.find((s) => s.name === request.connector)?.name ??
    request.connector

  const allow = (scope: 'once' | 'session' | 'project' | 'global'): void => {
    if (scope === 'project' || scope === 'global') {
      setPendingBroadScope(scope)
      return
    }
    void respondApproval(request.id, scope)
  }
  const confirmBroadScope = (): void => {
    if (!pendingBroadScope) return
    const scope = pendingBroadScope
    setPendingBroadScope(undefined)
    void respondApproval(request.id, scope)
  }
  const deny = (): void => void respondApproval(request.id, 'deny')

  return (
    <>
      {/* One modal at a time: the broad-scope confirmation replaces this card instead of opening on top
          of it (no dialog-inside-dialog). Cancelling brings the card back; confirming answers the request. */}
      {pendingBroadScope ? null : (
        <Dialog.Root open>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/50" />
            <Dialog.Content
              onOpenAutoFocus={focusRestore.onOpenAutoFocus}
              onCloseAutoFocus={focusRestore.onCloseAutoFocus}
              onInteractOutside={(event) => event.preventDefault()}
              onEscapeKeyDown={(event) => event.preventDefault()}
              className="fixed left-1/2 top-1/2 z-[60] w-[min(440px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overscroll-contain rounded-xl border border-border bg-card p-6 shadow-sm text-foreground shadow-dialog"
            >
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-500" aria-hidden="true" />
                <div className="min-w-0">
                  <Dialog.Title className="text-sm font-semibold text-foreground">
                    {appAction ? t('settings.appActionTitle') : t('settings.allowExternalRequest')}
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-xs text-muted-foreground [text-wrap:pretty]">
                    {appAction ? (
                      t('settings.appActionDescription')
                    ) : (
                      <>
                        {t('settings.connectorSendsExternal')}
                        {t('settings.approveOnlyIfTrustConnector')}
                      </>
                    )}
                  </Dialog.Description>
                </div>
              </div>

              <div className="mt-3 space-y-1.5 rounded-lg border border-border bg-muted/40 p-3 text-xs">
                {appAction ? (
                  <>
                    <div className="flex gap-2" data-slot="approval-app-action-writes">
                      <span className="w-16 shrink-0 text-muted-foreground">
                        {t('settings.appActionWrites')}
                      </span>
                      <span className="min-w-0 break-all font-mono text-foreground">
                        {appAction.writes.map((write) => write.fileName).join(', ')}
                      </span>
                    </div>
                    {appAction.carriesMarkedRegion ? (
                      <div className="flex gap-2" data-slot="approval-app-action-carries">
                        <span className="w-16 shrink-0 text-muted-foreground">
                          {t('settings.appActionCarries')}
                        </span>
                        <span className="min-w-0 text-amber-600 [text-wrap:pretty]">
                          {t('settings.appActionCarriesMarked')}
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : null}
                {appAction ? null : (
                  <>
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-muted-foreground">
                        {t('settings.connectorLabel')}
                      </span>
                      <span className="min-w-0 truncate font-medium text-foreground">
                        {displayName}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-muted-foreground">
                        {t('settings.approvalTool')}
                      </span>
                      <span className="min-w-0 truncate font-mono text-foreground">
                        {request.method}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <span className="w-16 shrink-0 text-muted-foreground">
                        {t('settings.approvalArgs')}
                      </span>
                      <span className="min-w-0 break-all font-mono text-muted-foreground">
                        {request.argsPreview}
                      </span>
                    </div>
                  </>
                )}
                {!appAction && request.persistsOnService ? (
                  // Only for a tool that creates state on the service. The scope wording says how long the
                  // APPROVAL lasts, which reads as how long the call's effect lasts — this row closes that.
                  <div className="flex gap-2">
                    <span className="w-16 shrink-0 text-muted-foreground">
                      {t('settings.approvalPersistence')}
                    </span>
                    <span className="min-w-0 text-amber-600 [text-wrap:pretty]">
                      {t('settings.approvalPersistenceValue')}
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <Button type="button" variant="destructive" onClick={deny}>
                  {t('common.deny')}
                </Button>
                {availableScopes.includes('session') ? (
                  <Button type="button" variant="outline" onClick={() => allow('session')}>
                    {t('connectorApproval.thisSession')}
                  </Button>
                ) : null}
                {availableScopes.includes('project') ? (
                  <Button type="button" variant="outline" onClick={() => allow('project')}>
                    {t('connectorApproval.thisProject')}
                  </Button>
                ) : null}
                {availableScopes.includes('global') ? (
                  <Button type="button" variant="outline" onClick={() => allow('global')}>
                    {t('ws.global')}
                  </Button>
                ) : null}
                <Button type="button" onClick={() => allow('once')}>
                  {t('settings.allowOnce')}
                </Button>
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
                subject: `${displayName} ${request.method}`,
                codeExecution: false
              }
            : undefined
        }
        onCancel={() => setPendingBroadScope(undefined)}
        onConfirm={confirmBroadScope}
      />
    </>
  )
}
