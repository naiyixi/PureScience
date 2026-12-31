import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { TurnScope } from '../../shared/reviewer'
import { bumpSessionRevision, resetSessionRevision } from '../session-persistence/session-revision'
import { createReviewScopeCache } from './scope-cache'

let dir: string | undefined

const scopeOf = (turnMessageId: string): TurnScope => ({
  turnMessageId,
  blocks: [],
  artifactVersionIds: []
})

beforeEach(() => {
  resetSessionRevision()
})

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = undefined
  }
})

describe('review scope cache', () => {
  it('serves a scope again while the revision and the artifact fingerprint are unchanged', async () => {
    dir = await mkdtemp(join(tmpdir(), 'scope-cache-hit-'))
    const artifact = join(dir, 'report.csv')
    await writeFile(artifact, 'a,b\n1,2\n')
    const current = await stat(artifact)
    const cache = createReviewScopeCache()
    const scope = scopeOf('a1')

    cache.set('k', {
      scope,
      evidenceFiles: [{ path: artifact, size: current.size, mtimeMs: current.mtimeMs }],
      revision: 0
    })

    expect(await cache.get('k')).toBe(scope)
  })

  it('misses after a durable session write bumps the revision', async () => {
    dir = await mkdtemp(join(tmpdir(), 'scope-cache-revision-'))
    const artifact = join(dir, 'report.csv')
    await writeFile(artifact, 'a,b\n1,2\n')
    const current = await stat(artifact)
    const cache = createReviewScopeCache()
    cache.set('k', {
      scope: scopeOf('a1'),
      evidenceFiles: [{ path: artifact, size: current.size, mtimeMs: current.mtimeMs }],
      revision: 0
    })
    expect(await cache.get('k')).toBeDefined()

    bumpSessionRevision()

    expect(await cache.get('k')).toBeUndefined()
  })

  it('misses when the artifact bytes change size or mtime', async () => {
    dir = await mkdtemp(join(tmpdir(), 'scope-cache-artifact-'))
    const artifact = join(dir, 'report.csv')
    await writeFile(artifact, 'a,b\n1,2\n')
    const current = await stat(artifact)
    const cache = createReviewScopeCache()
    cache.set('k', {
      scope: scopeOf('a1'),
      evidenceFiles: [{ path: artifact, size: current.size, mtimeMs: current.mtimeMs }],
      revision: 0
    })
    expect(await cache.get('k')).toBeDefined()

    await writeFile(artifact, 'a,b\n1,2\n3,4\n')

    expect(await cache.get('k')).toBeUndefined()
  })

  it('misses when an evidence file is gone', async () => {
    dir = await mkdtemp(join(tmpdir(), 'scope-cache-gone-'))
    const artifact = join(dir, 'report.csv')
    await writeFile(artifact, 'a,b\n1,2\n')
    const current = await stat(artifact)
    const cache = createReviewScopeCache()
    cache.set('k', {
      scope: scopeOf('a1'),
      evidenceFiles: [{ path: artifact, size: current.size, mtimeMs: current.mtimeMs }],
      revision: 0
    })
    await rm(artifact)

    expect(await cache.get('k')).toBeUndefined()
  })

  it('evicts the least recently used entry past its bound', async () => {
    const cache = createReviewScopeCache(2)
    const entry = (turn: string): { scope: TurnScope; evidenceFiles: []; revision: number } => ({
      scope: scopeOf(turn),
      evidenceFiles: [],
      revision: 0
    })
    cache.set('a', entry('a'))
    cache.set('b', entry('b'))
    // Touch 'a' so 'b' is the oldest.
    expect(await cache.get('a')).toBeDefined()
    cache.set('c', entry('c'))

    expect(cache.size()).toBe(2)
    expect(await cache.get('b')).toBeUndefined()
    expect(await cache.get('a')).toBeDefined()
    expect(await cache.get('c')).toBeDefined()
  })
})
