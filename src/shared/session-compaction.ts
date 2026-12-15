// A conversation that outgrows its context budget is compacted: earlier tool output and turns are
// elided and the model continues from a summary. The reader is told so in the transcript, and the
// record survives a restart — a session that silently narrowed its context reads as data loss.
//
// The record is deliberately small: how many times the context was compacted and when the most
// recent one finished. It is not a tool activity row (there is no tool call behind it), and it is
// not a message (compaction changes no turn), so it lives beside `retention` on the session document.
export type SessionCompactionRecord = {
  /** How many completed compactions this session has had. */
  count: number
  /** When the most recent compaction finished. */
  lastAt: number
}

/**
 * Reads a compaction record back off a document. A hand-edited file must not be able to claim a
 * compaction that never happened, so only a positive integer count and a positive finite moment
 * survive.
 */
export const sanitizeSessionCompaction = (value: unknown): SessionCompactionRecord | undefined => {
  if (typeof value !== 'object' || value === null) return undefined
  const candidate = value as { count?: unknown; lastAt?: unknown }
  const count = candidate.count
  const lastAt = candidate.lastAt
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return undefined
  if (typeof lastAt !== 'number' || !Number.isFinite(lastAt) || lastAt <= 0) return undefined
  return { count: Math.floor(count), lastAt }
}

export const recordSessionCompaction = (
  previous: SessionCompactionRecord | undefined,
  at: number
): SessionCompactionRecord => ({
  count: (previous?.count ?? 0) + 1,
  lastAt: at
})
