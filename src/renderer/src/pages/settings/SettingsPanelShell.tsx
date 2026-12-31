import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

// The one card every settings panel sits in.
//
// The card chrome (24 px margins, hairline border, 14 px radius, white/dark background, soft shadow and a
// uniform 20×24 px padding) lives in `assets/main.css` under `[data-slot='settings-panel']`. Panels used to
// choose their own look by class: some carried `p-5`, some only `divide-y divide-border`, and the stylesheet
// backed `p-5` with a 8/12/12 px override — measured 2026-12-31 in the packaged window, Scheduled tasks /
// Local models / Network / Remote control / Archived put their first row 1 px inside the card edge (the
// margin, no padding) while `p-5` panels got 8 px at the top. Routing every panel through this component
// keeps one card, one padding (20/24 px) and `overflow-hidden` so nothing paints outside the rounded box.
const SettingsPanelShell = ({
  className,
  children,
  ...props
}: ComponentProps<'div'>): React.JSX.Element => (
  <div data-slot="settings-panel" className={cn('overflow-hidden', className)} {...props}>
    {children}
  </div>
)

export { SettingsPanelShell }
