import { memo } from 'react'

import { useLanguage } from '@/i18n'
import type { ToolActivity } from '@/stores/session-store'

import { WorkspaceActivityIcon } from './WorkspaceActivityIcon'
import { formatActivityTitle, isActivityActive } from './workspace-conversation-items'
import { getActivitySurfaceClassName } from './workspace-tool-activity-style'

type WorkspaceToolActivityRowProps = {
  activity: ToolActivity
}

// Literal keys so the translation type still checks; a computed `ws.toolFailure.${code}` would not.
const FAILURE_KEYS = {
  'turn-failed': 'ws.toolFailure.turn-failed',
  'turn-interrupted': 'ws.toolFailure.turn-interrupted',
  'session-reset': 'ws.toolFailure.session-reset'
} as const

// Renders a compact non-search tool activity with live status semantics while it is running.
// Memoised so a status update on one row does not re-render every other row in the timeline.
const WorkspaceToolActivityRow = memo(function WorkspaceToolActivityRow({
  activity
}: WorkspaceToolActivityRowProps): React.JSX.Element {
  const { t } = useLanguage()
  const isActive = isActivityActive(activity)
  // A red row with no explanation is the thing this exists to prevent: say why the tool never answered.
  const failure = activity.status === 'failed' ? activity.failureReason : undefined

  return (
    <div
      className={getActivitySurfaceClassName(activity)}
      data-testid="tool-chip"
      role={isActive ? 'status' : undefined}
      aria-live={isActive ? 'polite' : undefined}
    >
      <span className="mt-0.5 inline-flex shrink-0 items-center md:mt-0">
        <WorkspaceActivityIcon activity={activity} />
      </span>
      <span className="min-w-0 flex-1 truncate text-left">{formatActivityTitle(activity)}</span>
      {failure ? (
        <span
          className="min-w-0 max-w-[45%] shrink-0 truncate text-xs text-muted-foreground"
          data-testid="tool-chip-failure"
        >
          {t(FAILURE_KEYS[failure.code])}
          {failure.detail ? ` · ${failure.detail}` : ''}
        </span>
      ) : null}
    </div>
  )
})

export { WorkspaceToolActivityRow }
