import { cn } from '@/lib/utils'

// One skeleton primitive for every loading list: an animate-pulse block that takes the size it is
// given, so a place-holder row can mirror the row that will replace it instead of shifting the page.
const Skeleton = ({ className }: { className?: string }): React.JSX.Element => (
  <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-muted', className)} />
)

export { Skeleton }
