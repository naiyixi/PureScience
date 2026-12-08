import { describe, expect, it } from 'vitest'
import { createBuiltinCheckpointStores } from './builtin-checkpoints'

// What this helper owes the runtime:
//  * the same session gets the same store, so an undo in turn N sees a write from turn N-1;
//  * a changed workspace root starts a new store — a checkpoint path is relative to the root it was
//    written under, and replaying it elsewhere would touch a directory the model never edited;
//  * the map is bounded, so a long-lived app does not keep every session's undo history forever.

describe('createBuiltinCheckpointStores', () => {
  it('hands the same session the same store', () => {
    const stores = createBuiltinCheckpointStores()
    const first = stores.forSession('session-a', '/work/a')
    first.record({ tool: 'write', path: 'note.txt', before: null, after: 'x', turn: 1 })

    const again = stores.forSession('session-a', '/work/a')
    expect(again).toBe(first)
    expect(again.peek(1).map((entry) => entry.path)).toEqual(['note.txt'])
    expect(stores.forSession('session-b', '/work/b')).not.toBe(first)
  })

  it('starts a new store when the session’s workspace root changes', () => {
    const stores = createBuiltinCheckpointStores()
    const before = stores.forSession('session-a', '/work/a')
    before.record({ tool: 'write', path: 'note.txt', before: null, after: 'x', turn: 1 })

    const moved = stores.forSession('session-a', '/work/b')
    expect(moved).not.toBe(before)
    expect(moved.size).toBe(0)
  })

  it('keeps at most the configured number of sessions, dropping the least recently used', () => {
    const stores = createBuiltinCheckpointStores(2)
    const a = stores.forSession('a', '/r')
    const b = stores.forSession('b', '/r')
    b.record({ tool: 'write', path: 'b.txt', before: null, after: 'x', turn: 1 })
    // Touch `a` so `b` becomes the least recently used.
    expect(stores.forSession('a', '/r')).toBe(a)

    stores.forSession('c', '/r')
    expect(stores.size()).toBe(2)
    expect(stores.forSession('a', '/r')).toBe(a)
    // `b` was evicted; asking again creates an empty store. Undo history is what eviction costs, not data.
    const revived = stores.forSession('b', '/r')
    expect(revived).not.toBe(b)
    expect(revived.size).toBe(0)
  })
})
