// Undo, kept where it can be trusted: in the run that made the change.
//
// gemini-cli checkpoints by making a shadow git commit before every turn. That is the right answer when you
// own a repository and can pay for a commit per turn; this runtime cannot assume a repo at all (a folder
// grant is not a work tree), and a checkpoint the user cannot find is not a checkpoint. So the record is the
// bytes themselves: what the file was, what we wrote, and which turn wrote it.
//
// Two rules that make this an undo rather than a rewind-roulette:
//  * An undo is only offered when the file still holds what we wrote. If something else changed it since,
//    restoring the old bytes would destroy work that is not ours — the undo is refused and says why.
//  * A multi-step undo is all-or-nothing. Half of a two-file undo is a state no one asked for.

export type CheckpointEntry = {
  sequence: number
  tool: string
  path: string
  // `null` means the file did not exist before the change; restoring it needs a delete.
  before: string | null
  after: string
  turn: number
}

const DEFAULT_LIMIT = 200

export class CheckpointStore {
  private entries: CheckpointEntry[] = []
  private sequence = 0

  constructor(private readonly limit: number = DEFAULT_LIMIT) {}

  record(entry: Omit<CheckpointEntry, 'sequence'>): CheckpointEntry {
    this.sequence += 1
    const recorded: CheckpointEntry = { ...entry, sequence: this.sequence }
    this.entries.push(recorded)
    // Oldest first out. The store is a safety net for the current run, not a version history, and a net
    // with no bottom is memory the process never gets back.
    while (this.entries.length > this.limit) this.entries.shift()
    return recorded
  }

  get size(): number {
    return this.entries.length
  }

  /** The changes an undo of `count` steps would touch, newest first, without consuming them. */
  peek(count: number): CheckpointEntry[] {
    const wanted = Math.max(0, Math.min(count, this.entries.length))
    return this.entries.slice(this.entries.length - wanted).reverse()
  }

  /** Drop the newest `count` entries — called only after the restoration has actually been written. */
  consume(count: number): void {
    for (let index = 0; index < count; index += 1) this.entries.pop()
  }

  list(): readonly CheckpointEntry[] {
    return [...this.entries].reverse()
  }
}
