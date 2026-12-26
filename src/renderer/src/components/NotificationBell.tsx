/* Hallmark · component: message-center · genre: modern-minimal · theme: project-tokens
 * states: default · hover · focus · active · disabled · loading · error · success
 * contrast: pass (40–41) · pre-emit critique: P5 H5 E5 S5 R5 V4
 */
import { Bell, CheckCheck, CircleAlert, CircleCheck, ShieldCheck, Trash2, X } from 'lucide-react'

import { useLanguage } from '@/i18n'
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'

import {
  BACKGROUND_RESULT_NEEDS_ATTENTION_SUMMARY,
  BACKGROUND_RESULT_NEEDS_ATTENTION_TITLE,
  type NotificationInboxItem
} from '../../../shared/notifications'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation-store'
import { useNotificationInboxStore } from '@/stores/notification-inbox-store'

type NotificationBellProps = Readonly<{
  className?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  onOpen?: () => void
}>

const iconFor = (item: NotificationInboxItem): React.JSX.Element => {
  if (item.kind === 'authorization.required') {
    return <ShieldCheck className="size-4" strokeWidth={2} aria-hidden="true" />
  }
  if (item.kind === 'task.completed') {
    return <CircleCheck className="size-4" strokeWidth={2} aria-hidden="true" />
  }
  return <CircleAlert className="size-4" strokeWidth={2} aria-hidden="true" />
}

// What a delivery's action state is CALLED belongs in the dictionaries for the same reason its title does:
// these words sit beside translated copy in the message centre, and a Chinese interface was showing
// 'Needs approval' / 'Resolved' in English. The wording table is closed over the states the inbox emits;
// anything else (undefined) means the row carries no action word at all.
type Translate = ReturnType<typeof useLanguage>['t']

const actionLabel = (item: NotificationInboxItem, t: Translate): string | undefined => {
  if (item.source === 'agent-question') {
    if (item.actionState === 'pending') return t('notificationAction.needsResponse')
    if (item.actionState === 'resolved') return t('notificationAction.answered')
    if (item.actionState === 'rejected') return t('notificationAction.skipped')
  }
  if (item.actionState === 'pending') return t('notificationAction.needsApproval')
  if (item.actionState === 'expired') return t('notificationAction.expired')
  if (item.actionState === 'cancelled') return t('notificationAction.cancelled')
  if (item.actionState === 'rejected') return t('notificationAction.rejected')
  if (item.actionState === 'resolved') return t('notificationAction.resolved')
  return undefined
}

// Main records the canonical English card titles; the renderer maps them to the interface language at
// render time (see shared/notifications.ts). One table, so the row text and the delete control's
// accessible name cannot drift apart.
const titleKeys: Readonly<Record<string, Parameters<Translate>[0]>> = {
  'Previous task update': 'notifications.previousTaskUpdate',
  'Task completed': 'notifications.taskCompleted',
  'Task failed': 'notifications.taskFailed',
  'Authorization required': 'notifications.authorizationRequired',
  [BACKGROUND_RESULT_NEEDS_ATTENTION_TITLE]: 'notifications.deliveryNeedsAttention'
}

const displayTitle = (item: NotificationInboxItem, t: Translate): string => {
  const key = titleKeys[item.title]
  return key === undefined ? item.title : t(key)
}

const VIEWPORT_MARGIN = 8
const PANEL_GAP = 8
const PANEL_MAX_WIDTH = 368
const MOBILE_MESSAGE_CENTER_QUERY = '(max-width: 47.999rem)'

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(Math.max(value, minimum), maximum)

// 审批回放 (v0.12 特性): 本基座的审批走独立通道 (settings/compute enqueue), 无需回放。
// 保留 pending 状态的展示; 点击已读等行为在下方处理。
const replayPendingApproval = async (): Promise<boolean> => false

// One shared entry point for Home, desktop Workspace, and the always-visible mobile conversation
// header. The backend owns read state, so multiple rendered bells always converge after one action.
const NotificationBell = ({
  className,
  side = 'bottom',
  align = 'end',
  onOpen
}: NotificationBellProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const isMobile = useMediaQuery(MOBILE_MESSAGE_CENTER_QUERY)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<CSSProperties>({
    left: VIEWPORT_MARGIN,
    top: VIEWPORT_MARGIN
  })
  const panelId = useId()
  const items = useNotificationInboxStore((state) => state.items)
  const unreadCount = useNotificationInboxStore((state) => state.unreadCount)
  const status = useNotificationInboxStore((state) => state.status)
  const error = useNotificationInboxStore((state) => state.error)
  const refresh = useNotificationInboxStore((state) => state.refresh)
  const markRead = useNotificationInboxStore((state) => state.markRead)
  const markSessionCompletionsRead = useNotificationInboxStore(
    (state) => state.markSessionCompletionsRead
  )
  const markAllRead = useNotificationInboxStore((state) => state.markAllRead)
  const deleteItems = useNotificationInboxStore((state) => state.deleteItems)
  const clearAll = useNotificationInboxStore((state) => state.clearAll)

  // Closing the panel drops the pending confirmation with it: a half-answered "clear everything?"
  // must not be waiting when the bell is opened again.
  const closePanel = useCallback((): void => {
    setOpen(false)
    setConfirmingClear(false)
  }, [])

  const updatePanelPosition = useCallback((): void => {
    if (isMobile) return
    const trigger = triggerRef.current
    const panel = panelRef.current
    if (!trigger || !panel) return

    const triggerRect = trigger.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    const width = Math.min(PANEL_MAX_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2)
    const height = panelRect.height
    let left = triggerRect.right - width
    let top = triggerRect.bottom + PANEL_GAP

    if (side === 'top' || side === 'bottom') {
      if (align === 'start') left = triggerRect.left
      if (align === 'center') left = triggerRect.left + (triggerRect.width - width) / 2

      const topCandidate = triggerRect.top - PANEL_GAP - height
      const bottomCandidate = triggerRect.bottom + PANEL_GAP
      top = side === 'top' ? topCandidate : bottomCandidate
      if (
        top < VIEWPORT_MARGIN &&
        bottomCandidate + height <= window.innerHeight - VIEWPORT_MARGIN
      ) {
        top = bottomCandidate
      } else if (
        top + height > window.innerHeight - VIEWPORT_MARGIN &&
        topCandidate >= VIEWPORT_MARGIN
      ) {
        top = topCandidate
      }
    } else {
      if (align === 'start') top = triggerRect.top
      if (align === 'center') top = triggerRect.top + (triggerRect.height - height) / 2
      if (align === 'end') top = triggerRect.bottom - height

      const leftCandidate = triggerRect.left - PANEL_GAP - width
      const rightCandidate = triggerRect.right + PANEL_GAP
      left = side === 'left' ? leftCandidate : rightCandidate
      if (left < VIEWPORT_MARGIN && rightCandidate + width <= window.innerWidth - VIEWPORT_MARGIN) {
        left = rightCandidate
      } else if (
        left + width > window.innerWidth - VIEWPORT_MARGIN &&
        leftCandidate >= VIEWPORT_MARGIN
      ) {
        left = leftCandidate
      }
    }

    setPosition({
      left: clamp(left, VIEWPORT_MARGIN, window.innerWidth - VIEWPORT_MARGIN - width),
      top: clamp(top, VIEWPORT_MARGIN, window.innerHeight - VIEWPORT_MARGIN - height),
      width
    })
  }, [align, isMobile, side])

  useLayoutEffect(() => {
    if (!open) return
    // Both layouts take focus into the panel: on desktop only the position was updated, so focus
    // stayed on the bell and the panel's items were reachable by Tab only by accident of DOM order.
    panelRef.current?.focus()
    if (!isMobile) updatePanelPosition()
  }, [isMobile, open, updatePanelPosition])

  useEffect(() => {
    if (!open || !isMobile) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
    }
  }, [isMobile, open])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) closePanel()
    }
    const closeWithEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      closePanel()
      // Escape puts focus back on the bell instead of dropping it on the body.
      triggerRef.current?.focus()
    }
    const reposition = (): void => updatePanelPosition()
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeWithEscape)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeWithEscape)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [closePanel, open, updatePanelPosition])

  const openItem = async (item: NotificationInboxItem): Promise<void> => {
    if (item.readAt === undefined) await markRead([item.id])
    const replayedApproval = await replayPendingApproval()
    if (item.sessionId) {
      // Opening a session from the centre IS handling it: that session's completion notices are the same
      // message the reader just acted on, so they are cleared here — the one place a person has explicitly
      // named the session. Nothing is cleared in the background, and unread messages stay untouched
      // (this action only clears completions).
      await markSessionCompletionsRead([item.sessionId])
      useNavigationStore.getState().openSessionById(item.sessionId, 'notification')
      closePanel()
    } else if (item.projectId) {
      useNavigationStore.getState().openProject(item.projectId, 'notification')
      closePanel()
    } else if (replayedApproval) {
      closePanel()
    }
  }

  return (
    <div ref={rootRef} className="relative inline-flex shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-label={
          unreadCount > 0
            ? t('notifications.bellUnread', { count: unreadCount })
            : t('notifications.bellNone')
        }
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          const nextOpen = !open
          setOpen(nextOpen)
          setConfirmingClear(false)
          if (nextOpen) {
            onOpen?.()
            void refresh()
          }
        }}
        className={cn(
          "relative inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-text-300 transition-colors duration-150 ease-out before:absolute before:-inset-1.5 before:content-[''] hover:bg-bg-300 hover:text-text-000 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000 md:before:hidden",
          className
        )}
      >
        <Bell className="size-4" strokeWidth={2} aria-hidden="true" />
        {unreadCount > 0 ? (
          <span
            className="absolute right-1.5 top-1.5 size-2 rounded-full bg-destructive ring-2 ring-bg-000"
            aria-hidden="true"
          />
        ) : null}
      </button>
      {open
        ? createPortal(
            <>
              {isMobile ? (
                <button
                  type="button"
                  aria-label={t('notif.dismiss')}
                  onClick={closePanel}
                  className="fixed inset-0 z-[80] bg-black/45 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200 active:bg-black/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:animate-none"
                />
              ) : null}
              <div
                ref={panelRef}
                id={panelId}
                role="dialog"
                aria-label={t('notif.center')}
                aria-modal={isMobile || undefined}
                tabIndex={-1}
                style={isMobile ? undefined : position}
                className={cn(
                  'fixed overflow-hidden border border-border-200/70 bg-bg-000 p-0 text-text-000 outline-none',
                  isMobile
                    ? 'inset-x-0 bottom-0 z-[90] flex h-[min(82dvh,760px)] w-full max-w-full flex-col rounded-t-2xl border-b-0 pb-[env(safe-area-inset-bottom)] shadow-dialog motion-safe:animate-in motion-safe:slide-in-from-bottom motion-safe:duration-200 motion-reduce:animate-none'
                    : 'z-modal rounded-xl shadow-menu'
                )}
              >
                <div
                  className={cn(
                    'relative flex shrink-0 items-center justify-between border-b border-border-200/60',
                    isMobile ? 'min-h-16 gap-2 px-2 pt-2' : 'h-12 px-3'
                  )}
                >
                  {isMobile ? (
                    <div
                      className="absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-border-300"
                      aria-hidden="true"
                    />
                  ) : null}
                  <div className="flex min-w-0 items-center gap-1">
                    {isMobile ? (
                      <button
                        type="button"
                        aria-label={t('notif.close')}
                        onClick={() => {
                          closePanel()
                          triggerRef.current?.focus()
                        }}
                        className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-text-300 transition-colors duration-150 ease-out hover:bg-bg-300 hover:text-text-000 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000"
                      >
                        <X className="size-5" strokeWidth={2} aria-hidden="true" />
                      </button>
                    ) : null}
                    <div className="min-w-0">
                      <div className={cn('font-semibold', isMobile ? 'text-base' : 'text-sm')}>
                        {t('notifications.title')}
                      </div>
                      <div className={cn('text-text-300', isMobile ? 'text-xs' : 'text-[11px]')}>
                        {unreadCount > 0
                          ? `${unreadCount} ${t('notifications.unreadCount')}`
                          : t('notifications.allCaughtUp')}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={unreadCount === 0}
                      onClick={() => void markAllRead()}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-text-100 transition-colors duration-150 ease-out hover:bg-bg-300 hover:text-text-000 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000 disabled:cursor-default disabled:opacity-40',
                        isMobile ? 'h-11 text-sm' : 'h-8 text-xs'
                      )}
                    >
                      <CheckCheck className="size-3.5" strokeWidth={2} aria-hidden="true" />
                      {t('notifications.markAllRead')}
                    </button>
                    <button
                      type="button"
                      data-slot="notifications-clear-all"
                      disabled={items.length === 0}
                      aria-expanded={confirmingClear}
                      onClick={() => setConfirmingClear(true)}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-text-100 transition-colors duration-150 ease-out hover:bg-bg-300 hover:text-danger-000 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000 disabled:cursor-default disabled:opacity-40',
                        isMobile ? 'h-11 text-sm' : 'h-8 text-xs'
                      )}
                    >
                      <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                      {t('notifications.clearAll')}
                    </button>
                  </div>
                </div>

                {confirmingClear ? (
                  <div
                    data-slot="notifications-clear-confirm"
                    className="shrink-0 border-b border-border-200/60 bg-bg-100/70 px-3 py-2.5"
                  >
                    <p
                      data-slot="notifications-clear-warning"
                      className={cn('text-text-100', isMobile ? 'text-sm' : 'text-xs')}
                    >
                      {t('notifications.clearAllWarning')}
                    </p>
                    <div className="mt-2 flex justify-end gap-2">
                      <button
                        type="button"
                        data-slot="notifications-clear-cancel"
                        onClick={() => setConfirmingClear(false)}
                        className={cn(
                          'inline-flex shrink-0 items-center rounded-md px-2 text-text-100 transition-colors duration-150 ease-out hover:bg-bg-300 hover:text-text-000 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000',
                          isMobile ? 'h-11 text-sm' : 'h-8 text-xs'
                        )}
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        data-slot="notifications-clear-confirm-button"
                        onClick={() => {
                          setConfirmingClear(false)
                          void clearAll()
                        }}
                        className={cn(
                          'inline-flex shrink-0 items-center rounded-md bg-danger-000/10 px-2 font-medium text-danger-000 transition-colors duration-150 ease-out hover:bg-danger-000/20 active:bg-danger-000/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000',
                          isMobile ? 'h-11 text-sm' : 'h-8 text-xs'
                        )}
                      >
                        {t('notifications.clearAllConfirm')}
                      </button>
                    </div>
                  </div>
                ) : null}

                <div
                  className={cn(
                    'overflow-y-auto p-1.5',
                    isMobile ? 'min-h-0 flex-1 px-2 py-2' : 'max-h-[min(28rem,70vh)]'
                  )}
                >
                  {status === 'error' ? (
                    <div className="rounded-lg px-3 py-6 text-center text-xs text-danger-000">
                      {error}
                    </div>
                  ) : items.length === 0 ? (
                    <div className="px-3 py-10 text-center text-sm text-text-300">
                      {status === 'loading'
                        ? t('notifications.loadingMessages')
                        : t('notifications.noMessages')}
                    </div>
                  ) : (
                    items.map((item) => {
                      const label = actionLabel(item, t)
                      const title = displayTitle(item, t)
                      return (
                        <div
                          key={item.id}
                          className={cn(
                            'flex w-full items-start gap-0.5 rounded-lg',
                            item.readAt === undefined && 'bg-bg-100/70'
                          )}
                        >
                          <button
                            type="button"
                            data-slot="notification-item-open"
                            onClick={() => void openItem(item)}
                            className={cn(
                              'flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2.5 text-left transition-colors duration-150 ease-out hover:bg-bg-300 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                              isMobile ? 'py-3' : 'py-2.5'
                            )}
                          >
                            <span
                              className={cn(
                                'mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-bg-300 text-text-100',
                                item.kind === 'authorization.required' && 'text-session-waiting',
                                item.kind === 'task.completed' && 'text-success-000',
                                item.kind === 'task.failed' && 'text-danger-000'
                              )}
                            >
                              {iconFor(item)}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-start gap-2">
                                <span
                                  className={cn(
                                    'min-w-0 flex-1 truncate font-semibold text-text-000',
                                    isMobile ? 'text-sm' : 'text-xs'
                                  )}
                                >
                                  {title}
                                </span>
                                <span
                                  className={cn(
                                    'shrink-0 tabular-nums text-text-300',
                                    isMobile ? 'text-xs' : 'text-[10px]'
                                  )}
                                >
                                  {formatRelativeTime(item.createdAt)}
                                </span>
                              </span>
                              <span
                                className={cn(
                                  'mt-0.5 line-clamp-2 block text-text-100',
                                  isMobile ? 'text-sm leading-5' : 'text-[11px] leading-4'
                                )}
                              >
                                {item.summary ===
                                'A task update was waiting before the message center upgrade.'
                                  ? t('notifications.previousTaskUpdateDesc')
                                  : item.summary === BACKGROUND_RESULT_NEEDS_ATTENTION_SUMMARY
                                    ? t('notifications.deliveryNeedsAttentionDesc')
                                    : item.summary}
                              </span>
                              {label ? (
                                <span
                                  className={cn(
                                    'mt-1 inline-flex rounded bg-bg-300 px-1.5 py-0.5 text-text-100',
                                    isMobile ? 'text-xs' : 'text-[10px]'
                                  )}
                                >
                                  {label}
                                </span>
                              ) : null}
                            </span>
                            {item.readAt === undefined ? (
                              <span
                                className="mt-2 size-1.5 shrink-0 rounded-full bg-destructive"
                                aria-hidden="true"
                              />
                            ) : null}
                          </button>
                          <button
                            type="button"
                            data-slot="notification-item-delete"
                            aria-label={t('notifications.deleteItem').replace('{title}', title)}
                            onClick={() => void deleteItems([item.id])}
                            className={cn(
                              'mr-1 mt-1 inline-flex shrink-0 items-center justify-center rounded-md text-text-300 transition-colors duration-150 ease-out hover:bg-bg-300 hover:text-danger-000 active:bg-bg-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg-000',
                              isMobile ? 'size-11' : 'size-7'
                            )}
                          >
                            <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          </button>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </>,
            document.body
          )
        : null}
    </div>
  )
}

export { NotificationBell }
