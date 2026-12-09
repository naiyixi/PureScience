import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CheckpointStore } from './checkpoints'
import { createWorkspaceTools, type FsLike } from './tools'
import type { ToolSpec } from './tool-registry'

// What undo owes the caller:
//  * the previous bytes come back, and the answer says which file and which turn;
//  * a file that changed after we wrote it is never overwritten — the undo is refused;
//  * a multi-step undo is all-or-nothing, because half a restore is unreadable state;
//  * "this file did not exist" is honoured by deleting it, and refused loudly when the file system
//    handed to the run cannot delete.

const makeFs = (options: { withRm?: boolean } = {}): FsLike => {
  const base: FsLike = {
    readFile: (path) => readFile(path, 'utf8'),
    writeFile: async (path, contents) => {
      await writeFile(path, contents, 'utf8')
    },
    readdir: async (path) => {
      const entries = await readdir(path, { withFileTypes: true })
      return Promise.all(
        entries.map(async (entry) => {
          const info = entry.isDirectory()
            ? undefined
            : await stat(join(path, entry.name)).catch(() => undefined)
          return { name: entry.name, isDirectory: entry.isDirectory(), size: info?.size ?? 0 }
        })
      )
    },
    stat: async (path) => {
      const info = await stat(path)
      return { isDirectory: info.isDirectory(), size: info.size }
    },
    mkdir: async (path) => {
      await mkdir(path, { recursive: true })
    },
    realpath
  }
  if (options.withRm) base.rm = (path) => rm(path, { force: true })
  return base
}

let root = ''
let store: CheckpointStore

const run = (
  name: string,
  arguments_: Record<string, unknown>,
  fs: FsLike = makeFs({ withRm: true })
): Promise<{ text: string; meta?: Record<string, unknown> }> => {
  const specs: ToolSpec[] = createWorkspaceTools({ root, fs, checkpoints: store })
  const spec = specs.find((candidate) => candidate.name === name)
  if (!spec) throw new Error(`tool ${name} is not registered`)
  return spec.run(arguments_, {
    token: { cancelled: false } as never,
    turn: 3
  }) as unknown as Promise<{ text: string; meta?: Record<string, unknown> }>
}

describe('undo', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-tools-undo-'))
    store = new CheckpointStore()
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('restores the previous bytes and says which change it undid, without inventing a turn number', async () => {
    const file = join(root, 'notes.md')
    await writeFile(file, 'first\n', 'utf8')

    await run('write', { path: 'notes.md', content: 'second\n' })
    expect(await readFile(file, 'utf8')).toBe('second\n')

    const undone = await run('undo', {})
    expect(undone.text).toContain('notes.md — restored 6 bytes (the bytes that change replaced)')
    expect(undone.meta).toMatchObject({ undone: 1, paths: ['notes.md'] })
    expect(await readFile(file, 'utf8')).toBe('first\n')
  })

  it('refuses when the file changed after this run wrote it', async () => {
    const file = join(root, 'notes.md')
    await writeFile(file, 'first\n', 'utf8')
    await run('write', { path: 'notes.md', content: 'second\n' })

    // Someone else (the user, a formatter) edits the file after us.
    await writeFile(file, 'edited-by-someone-else\n', 'utf8')

    await expect(run('undo', {})).rejects.toThrow(/changed after this run wrote it/i)
    expect(await readFile(file, 'utf8')).toBe('edited-by-someone-else\n')
    // The entry stays: the undo did not happen, so it must not be forgotten either.
    expect(store.size).toBe(1)
  })

  it('is all-or-nothing across several files', async () => {
    const first = join(root, 'a.md')
    const second = join(root, 'b.md')
    await writeFile(first, 'a0\n', 'utf8')
    await writeFile(second, 'b0\n', 'utf8')

    await run('write', { path: 'a.md', content: 'a1\n' })
    await run('write', { path: 'b.md', content: 'b1\n' })
    await writeFile(second, 'b1-but-edited\n', 'utf8')

    await expect(run('undo', { steps: 2 })).rejects.toThrow(/cannot undo b\.md/i)
    // a.md was restorable on its own — and is deliberately left alone, because the request was for two.
    expect(await readFile(first, 'utf8')).toBe('a1\n')
    expect(await readFile(second, 'utf8')).toBe('b1-but-edited\n')
    expect(store.size).toBe(2)
  })

  it('deletes a file it created, and refuses when the file system cannot delete', async () => {
    await run('write', { path: 'fresh.md', content: 'hello\n' }, makeFs({ withRm: true }))
    const undone = await run('undo', {}, makeFs({ withRm: true }))
    expect(undone.text).toContain('fresh.md — removed (it did not exist before the change being undone)')
    // The number this used to print was the model-step index inside the writing run, which restarts at 1 for
    // every user turn — read in a later turn it claimed the file arrived before "turn 1". A transcript line
    // must not name a turn it cannot know.
    expect(undone.text).not.toMatch(/turn \d/i)
    await expect(readFile(join(root, 'fresh.md'), 'utf8')).rejects.toThrow()

    // Same remove, but the run's file system has no `rm`: refuse rather than write an empty file.
    await run('write', { path: 'fresh2.md', content: 'hello\n' }, makeFs())
    await expect(run('undo', {}, makeFs())).rejects.toThrow(/did not exist before this run/i)
    expect(await readFile(join(root, 'fresh2.md'), 'utf8')).toBe('hello\n')
  })

  it('says so when there is nothing to undo', async () => {
    const result = await run('undo', {})
    expect(result.text).toBe('nothing to undo')
  })
})

describe('CheckpointStore', () => {
  it('drops the oldest entries once the limit is reached', () => {
    const limited = new CheckpointStore(2)
    for (const name of ['a.md', 'b.md', 'c.md']) {
      limited.record({ tool: 'write', path: name, before: null, after: name })
    }
    expect(limited.size).toBe(2)
    expect(limited.list().map((entry) => entry.path)).toEqual(['c.md', 'b.md'])
    expect(limited.peek(5).map((entry) => entry.path)).toEqual(['c.md', 'b.md'])
  })

  it('peeks without consuming, and consume drops from the newest end', () => {
    const local = new CheckpointStore()
    local.record({ tool: 'write', path: 'a.md', before: '', after: 'a' })
    local.record({ tool: 'write', path: 'b.md', before: '', after: 'b' })

    expect(local.peek(2).map((entry) => entry.path)).toEqual(['b.md', 'a.md'])
    expect(local.size).toBe(2)

    local.consume(1)
    expect(local.size).toBe(1)
    expect(local.peek(1).map((entry) => entry.path)).toEqual(['a.md'])
  })
})
