import { lstat, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/home/user', isPackaged: true }
}))

import type { PersistedChatSession } from '../../shared/session-persistence'
import { SessionRepository } from './repository'

// The list tier's own scan: the on-disk index answers for every session it still describes, and a
// document is parsed only for the entries it does not. These cases are the acceptance's five claims —
// cold start reads the index without parsing, a size/mtime change invalidates exactly that entry, an
// external create or delete is still seen, and a missing index falls back to a full rebuild — plus the
// one that decides whether the list is right at all: the count and the last agent message survive,
// because they cannot be recomputed from an index that carries no messages.

const buildSession = (
  overrides: { id?: string; title?: string; messageCount?: number } = {}
): PersistedChatSession => {
  const id = overrides.id ?? 'sess-1'
  const messageCount = overrides.messageCount ?? 0
  // The last message is an agent turn: the list's preview is the last agent message, so a fixture that
  // ends on a user turn would not exercise it.
  const messages = Array.from({ length: messageCount }, (_value, index) => ({
    id: `${id}-m${index}`,
    role: index === messageCount - 1 ? 'agent' : index % 2 === 0 ? 'user' : 'agent',
    content: index === messageCount - 1 ? `answer from ${id}` : `turn ${index}`
  }))
  return {
    id,
    projectId: 'proj-1',
    title: overrides.title ?? 'My research',
    cwd: '/tmp/work',
    status: 'idle',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
    agentFrameworkId: 'claude-code',
    permissionProfile: 'ask',
    messages,
    runs: [],
    events: [],
    revision: 1,
    version: 2
  } as unknown as PersistedChatSession
}

// Counts document reads only. The index read goes through the same dependency, so counting every call
// would count the thing under test's own bookkeeping.
const createCountingReads = (): {
  reads: string[]
  readSessionFile: (path: string) => Promise<string>
} => {
  const reads: string[] = []
  return {
    reads,
    readSessionFile: async (path: string) => {
      if (!path.endsWith('.summary.json')) reads.push(path)
      return readFile(path, 'utf8')
    }
  }
}

const documentPaths = (root: string, projectId = 'proj-1'): string =>
  join(root, 'sessions', projectId)

describe('SessionRepository catalog index', () => {
  let root: string | undefined

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  const setup = async (): Promise<{ dir: string; writes: SessionRepository }> => {
    root = await mkdtemp(join(tmpdir(), 'purescience-catalog-'))
    return { dir: root, writes: new SessionRepository(root) }
  }

  // A fresh repository instance over the same directory: what a cold start sees.
  const coldStart = (dir: string): { repository: SessionRepository; reads: string[] } => {
    const counting = createCountingReads()
    return {
      repository: new SessionRepository(dir, { readSessionFile: counting.readSessionFile }),
      reads: counting.reads
    }
  }

  it('answers a cold start from the index without parsing a single document', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1', messageCount: 3 }))
    await writes.saveSession(buildSession({ id: 'sess-2', title: 'Second', messageCount: 1 }))
    // Saving warms the index in the background; wait for both entries to be on disk.
    await waitForIndexEntries(documentPaths(dir), 2)

    const { repository, reads } = coldStart(dir)
    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.index).toEqual({ hits: 2, parsedDocuments: 0 })
    expect(reads).toEqual([])
    expect(scan.isComplete).toBe(true)
    const first = scan.result.sessions.find((entry) => entry.id === 'sess-1')
    // The whole point of storing the projection: a slice-only index would report 0 and undefined here.
    expect(first?.messageCount).toBe(3)
    expect(first?.lastAgentMessage).toBe('answer from sess-1')
    expect(first?.title).toBe('My research')
    // And the payload still excludes the active Branch's content.
    expect(first !== undefined && 'messages' in first).toBe(false)
    expect(first !== undefined && 'conversationGraph' in first).toBe(false)
    expect(scan.result.manifest).toEqual({ version: 1 })
  })

  // The catalog rewrite a parse performs is a best-effort warm-up the read path does not await. Waiting for the
  // state the assertion below is about — rather than racing the warm-up — is what keeps this test measuring the
  // index instead of the scheduler: it failed exactly once on a loaded CI runner, while the identical job passed
  // on the nightly lane. The bound is generous but its failure is loud: a warm-up that never lands must still
  // fail this test rather than be waited away.
  const waitForColdStartToReadNothing = async (dir: string): Promise<void> => {
    for (let attempt = 0; attempt < 250; attempt += 1) {
      const probe = coldStart(dir)
      await probe.repository.loadCatalogWithDiagnostics()
      if (probe.reads.length === 0) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error(
      'The catalog index never settled: a cold start kept re-parsing the entry the parse had rewritten'
    )
  }

  it('re-parses exactly the entry whose document changed, and no others', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await writes.saveSession(buildSession({ id: 'sess-2' }))
    await waitForIndexEntries(documentPaths(dir), 2)

    // An external editor: the document is rewritten behind the repository's back, so the index entry
    // is stale but present. Same byte count as before (only the title differs in length on purpose).
    const target = join(documentPaths(dir), 'sess-1.json')
    const original = JSON.parse(await readFile(target, 'utf8')) as { session: { title: string } }
    original.session.title = 'Edited outside the app'
    await writeFile(target, JSON.stringify(original, null, 2), 'utf8')

    const { repository, reads } = coldStart(dir)
    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.index).toEqual({ hits: 1, parsedDocuments: 1 })
    expect(reads).toEqual([target])
    expect(scan.result.sessions.find((entry) => entry.id === 'sess-1')?.title).toBe(
      'Edited outside the app'
    )
    expect(scan.result.sessions.find((entry) => entry.id === 'sess-2')?.title).toBe('My research')

    // The parse rewrote that one entry, so the next cold start is back to zero reads — but that rewrite is a
    // best-effort cache warm-up the read path does not await, so wait for it to land instead of racing it:
    // without this the assertion measures the scheduler, not the index (it failed on a loaded CI runner exactly
    // once, while the same commit passed the identical job on the nightly lane).
    await waitForColdStartToReadNothing(dir)

    const next = coldStart(dir)
    await next.repository.loadCatalogWithDiagnostics()
    expect(next.reads).toEqual([])
  })

  it('sees a session created outside the app, and stops parsing it once indexed', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await waitForIndexEntries(documentPaths(dir), 1)

    // Copied in with no index entry at all: the directory walk is what must find it.
    const source = await readFile(join(documentPaths(dir), 'sess-1.json'), 'utf8')
    const added = source.replace(/"sess-1"/gu, '"sess-external"')
    expect(added).not.toBe(source)
    await writeFile(join(documentPaths(dir), 'sess-external.json'), added, 'utf8')

    const { repository, reads } = coldStart(dir)
    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.result.sessions.map((entry) => entry.id).sort()).toEqual([
      'sess-1',
      'sess-external'
    ])
    expect(scan.index).toEqual({ hits: 1, parsedDocuments: 1 })
    expect(reads).toEqual([join(documentPaths(dir), 'sess-external.json')])

    // Same warm-up, same clock: the parse wrote an entry for the file it parsed, and the next cold start
    // can only read nothing once that entry has landed. Without this wait the assertion below is a race
    // with the writer's I/O, not a statement about the index.
    await waitForColdStartToReadNothing(dir)

    const next = coldStart(dir)
    await next.repository.loadCatalogWithDiagnostics()
    expect(next.reads).toEqual([])
  })

  it('drops a session deleted outside the app, without reading anything', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await writes.saveSession(buildSession({ id: 'sess-2' }))
    await waitForIndexEntries(documentPaths(dir), 2)

    await rm(join(documentPaths(dir), 'sess-1.json'))

    const { repository, reads } = coldStart(dir)
    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.result.sessions.map((entry) => entry.id)).toEqual(['sess-2'])
    expect(reads).toEqual([])
  })

  it('rebuilds the whole index when it is missing, then serves from it again', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await writes.saveSession(buildSession({ id: 'sess-2' }))
    await waitForIndexEntries(documentPaths(dir), 2)
    for (const name of await readdir(documentPaths(dir))) {
      if (name.endsWith('.summary.json')) await rm(join(documentPaths(dir), name))
    }

    const rebuild = coldStart(dir)
    const rebuilt = await rebuild.repository.loadCatalogWithDiagnostics()

    expect(rebuilt.index).toEqual({ hits: 0, parsedDocuments: 2 })
    expect(rebuild.reads).toHaveLength(2)
    expect(rebuilt.result.sessions).toHaveLength(2)

    // The rebuild persisted the entries, so the next scan is index-only — but "persisted" arrives on the
    // warm-up's own clock, not the scan's: the read path never awaits it (see the test below). Waiting for
    // the state this assertion is about is what keeps it measuring the index instead of the scheduler; it
    // is the same remedy the entry-rewrite case above already carries, applied to the rebuild case that
    // failed on a loaded runner with exactly one entry still missing (`{ hits: 1, parsedDocuments: 1 }`).
    await waitForColdStartToReadNothing(dir)

    const next = coldStart(dir)
    const served = await next.repository.loadCatalogWithDiagnostics()
    expect(served.index).toEqual({ hits: 2, parsedDocuments: 0 })
    expect(next.reads).toEqual([])
  })

  // The warm-up is deliberately not awaited: a cold start answers from the documents it parses instead of
  // waiting for the cache it writes beside them, so a first launch is not held up by N small writes. This
  // test pins that intent — hold every summary write open and the scan must still answer — and then shows
  // the entries it warmed are served on the next start. Without the pin, "make the other tests
  // deterministic" has an invisible wrong answer: awaiting the writes would pass every other case here
  // while making startup wait on the cache.
  it('answers a cold start without waiting for the index entries it warms', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await writes.saveSession(buildSession({ id: 'sess-2' }))
    await waitForIndexEntries(documentPaths(dir), 2)
    for (const name of await readdir(documentPaths(dir))) {
      if (name.endsWith('.summary.json')) await rm(join(documentPaths(dir), name))
    }

    let releaseWrites: (() => void) | undefined
    const held = new Promise<void>((resolve) => {
      releaseWrites = resolve
    })
    const warmed: string[] = []
    const heldWrites = new SessionRepository(dir, {
      writeSummaryFile: async (path, content) => {
        warmed.push(path)
        await held
        await writeFile(path, content, 'utf8')
      }
    })

    // If the scan ever awaited the warm-up this would never resolve, and the test would fail on its
    // timeout with `held` still open — a loud wrong answer rather than a silent extra few hundred ms.
    const scan = await heldWrites.loadCatalogWithDiagnostics()

    expect(scan.index).toEqual({ hits: 0, parsedDocuments: 2 })
    expect(scan.result.sessions).toHaveLength(2)

    releaseWrites?.()
    await waitForIndexEntries(documentPaths(dir), 2)
    // One warm-up per parsed document: the scan did not skip the cache, it just did not block on it.
    expect(warmed).toHaveLength(2)
    await waitForColdStartToReadNothing(dir)

    const next = coldStart(dir)
    const served = await next.repository.loadCatalogWithDiagnostics()
    expect(served.index).toEqual({ hits: 2, parsedDocuments: 0 })
    expect(next.reads).toEqual([])
  })

  it('fails closed on an unreadable document and leaves the file in place', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await waitForIndexEntries(documentPaths(dir), 1)

    const target = join(documentPaths(dir), 'sess-1.json')
    await writeFile(target, 'not json at all', 'utf8')

    const { repository } = coldStart(dir)
    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.isComplete).toBe(false)
    expect(scan.warnings.map((warning) => warning.kind)).toContain('corrupt')
    expect(scan.result.sessions).toEqual([])
    // A list read must not move a user's file: quarantine belongs to the reconciliation pass.
    await expect(lstat(target)).resolves.toBeDefined()
  })

  // The scan names its own breakdown once it is slow, and stays quiet below the threshold. Both halves
  // matter: a warning on every list read is noise, and one that only says "slow" costs the next round a
  // guess at which of the three stages to look at.
  it('names where a slow catalog scan spent its time', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await waitForIndexEntries(documentPaths(dir), 1)

    const warnings: Array<{ message: string; data?: Record<string, unknown> }> = []
    const slowListing = async (
      path: string
    ): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>> => {
      // Only the projects listing is slowed: the delay is what the assertion below reads back.
      if (path === join(dir, 'sessions')) await new Promise((resolve) => setTimeout(resolve, 300))
      const entries = await readdir(path, { withFileTypes: true })
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: () => entry.isDirectory(),
        isFile: () => entry.isFile()
      }))
    }
    const repository = new SessionRepository(
      dir,
      { readDirectoryEntries: slowListing },
      { warn: (message, data) => warnings.push({ message, data: data as Record<string, unknown> }) }
    )

    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.index).toEqual({ hits: 1, parsedDocuments: 0 })
    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toBe('session catalog read was slow')
    const data = warnings[0].data ?? {}
    // The injected delay has to land in the segment that caused it, not only in the total.
    expect(Number(data.directoryMs)).toBeGreaterThanOrEqual(280)
    expect(Number(data.totalMs)).toBeGreaterThanOrEqual(Number(data.directoryMs))
    expect(Number(data.manifestMs)).toBeLessThanOrEqual(Number(data.totalMs))
    expect(data.indexHits).toBe(1)
    expect(data.parsedDocuments).toBe(0)
  })

  it('overlaps per-entry index waits with a bounded pool and keeps directory order', async () => {
    const { dir, writes } = await setup()
    const ids = [
      'sess-01',
      'sess-02',
      'sess-03',
      'sess-04',
      'sess-05',
      'sess-06',
      'sess-07',
      'sess-08'
    ]
    for (const id of ids) await writes.saveSession(buildSession({ id, messageCount: 1 }))
    await waitForIndexEntries(documentPaths(dir), ids.length)

    // Every stat pays 15 ms of "queue latency". Serial awaits would need 8 × 15 ms = 120 ms before a
    // single read starts; a pooled scan overlaps them, so the call count is unchanged but the in-flight
    // count rises and the wall time drops. The upper bound is the point of bounding it at all.
    let inFlight = 0
    let maxInFlight = 0
    const repository = new SessionRepository(dir, {
      statFile: async (path) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 15))
        try {
          const info = await stat(path)
          return { size: info.size, mtimeMs: info.mtimeMs }
        } finally {
          inFlight -= 1
        }
      }
    })

    const scan = await repository.loadCatalogWithDiagnostics()

    expect(scan.index).toEqual({ hits: ids.length, parsedDocuments: 0 })
    expect(scan.isComplete).toBe(true)
    expect(scan.result.sessions.map((entry) => entry.id)).toEqual([...ids].sort())
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(4)
  })

  it('stays quiet when a catalog scan finishes inside the threshold', async () => {
    const { dir, writes } = await setup()
    await writes.saveSession(buildSession({ id: 'sess-1' }))
    await waitForIndexEntries(documentPaths(dir), 1)

    const warnings: string[] = []
    const repository = new SessionRepository(dir, {}, { warn: (message) => warnings.push(message) })

    await repository.loadCatalogWithDiagnostics()

    expect(warnings).toEqual([])
  })
})

const waitForIndexEntries = async (projectDir: string, expected: number): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const names = await readdir(projectDir).catch(() => [] as string[])
    if (names.filter((name) => name.endsWith('.summary.json')).length >= expected) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Index entries did not land: expected ${expected}`)
}
