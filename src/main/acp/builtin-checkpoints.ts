// Checkpoints outlive a turn.
//
// The built-in runtime is assembled per turn: `createPureBioAgent` runs, does one turn, and is dropped. A
// `CheckpointStore` created inside it therefore describes only the writes of that single turn, and `undo`
// in any later turn answers "nothing to undo" — the tool looks broken while the record it needs was
// discarded one turn earlier.
//
// So the store is kept here, keyed by session. Two rules:
//  * A session's workspace root is part of the key: a checkpoint holds a path relative to the root it was
//    written under, and replaying it against another root would restore bytes into a directory the model
//    never touched. A changed root starts a new store.
//  * The map is bounded: the least recently used sessions are dropped, because a session that has not
//    asked for a turn in a while is the right thing to forget. Dropping a store costs undo history, not
//    user data.

import { CheckpointStore } from '../agent-runtime/checkpoints'

export type BuiltinCheckpointStores = {
  /** The store for this session, or a fresh one when the session is new or its root changed. */
  forSession: (sessionId: string, root: string) => CheckpointStore
  /** How many sessions currently hold a store — for the test that proves the bound. */
  size: () => number
}

export const DEFAULT_BUILTIN_CHECKPOINT_SESSIONS = 32

export const createBuiltinCheckpointStores = (
  limit: number = DEFAULT_BUILTIN_CHECKPOINT_SESSIONS
): BuiltinCheckpointStores => {
  const stores = new Map<string, { root: string; store: CheckpointStore }>()
  const bound = Math.max(1, Math.round(limit))

  return {
    forSession: (sessionId, root) => {
      const existing = stores.get(sessionId)
      if (existing && existing.root === root) {
        // Re-insert: Map iteration order is insertion order, and eviction takes the front.
        stores.delete(sessionId)
        stores.set(sessionId, existing)
        return existing.store
      }
      const store = new CheckpointStore()
      stores.delete(sessionId)
      stores.set(sessionId, { root, store })
      while (stores.size > bound) {
        const oldest = stores.keys().next().value
        if (oldest === undefined) break
        stores.delete(oldest)
      }
      return store
    },
    size: () => stores.size
  }
}
