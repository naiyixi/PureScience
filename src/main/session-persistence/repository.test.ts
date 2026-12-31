import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Session encode/decode falls back to resolveDataRoot(), which reads electron's app.getPath.
vi.mock('electron', () => ({
  app: { getPath: () => '/home/user', isPackaged: true }
}))

import { MAX_RETAINED_SESSION_MESSAGES } from '../../shared/session-retention'
import type { PersistedChatSession } from '../../shared/session-persistence'
import {
  INTERRUPTED_SESSION_ERROR,
  SESSION_FILE_VERSION,
  normalizeSessionFile
} from '../../shared/session-persistence'
import {
  DEV_SESSION_DIR_NAME,
  SessionRepository,
  getSessionPersistenceDir,
  type SessionWritePhases
} from './repository'
import { getSessionRevision } from './session-revision'
import { inFlightFsOperationCount } from '../diagnostics/fs-queue-probe'

let storageRoot: string | undefined

const createStorageRoot = async (): Promise<string> => {
  storageRoot = await mkdtemp(join(tmpdir(), 'purescience-sessions-'))
  return storageRoot
}

const createSession = (overrides: Partial<PersistedChatSession> = {}): PersistedChatSession => ({
  id: 'session-1',
  projectId: 'project-a',
  title: 'Saved conversation',
  cwd: '/workspace/project',
  status: 'idle',
  messages: [
    {
      id: 'message-1',
      role: 'user',
      content: 'Summarize this file',
      status: 'complete',
      eventIds: [],
      createdAt: 1710000000000,
      updatedAt: 1710000000000
    }
  ],
  createdAt: 1710000000000,
  updatedAt: 1710000000100,
  ...overrides
})

afterEach(async () => {
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true })
    storageRoot = undefined
  }
})

describe('session persistence repository (per-session files)', () => {
  // P3-9 / 3.7: a conversation that runs for months must not make its own document unloadable, and a
  // history that lost its oldest messages must say so rather than looking complete.
  it('bounds a very long conversation and records what it dropped', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const messages = Array.from({ length: MAX_RETAINED_SESSION_MESSAGES + 3 }, (_, index) => ({
      id: `message-${index + 1}`,
      role: 'user' as const,
      content: `turn ${index + 1}`,
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1_710_000_000_000 + index,
      updatedAt: 1_710_000_000_000 + index
    }))

    await repository.saveSession(createSession({ messages }))

    const loaded = await repository.loadSession('project-a', 'session-1')
    expect(loaded?.messages).toHaveLength(MAX_RETAINED_SESSION_MESSAGES)
    // The newest turns survive: the conversation continues where the reader left off.
    expect(loaded?.messages[loaded.messages.length - 1].id).toBe(
      `message-${MAX_RETAINED_SESSION_MESSAGES + 3}`
    )
    // The recorded boundary is where the record resumes (the oldest message still present), so a
    // reader can tell that everything before it is gone.
    expect(loaded?.retention).toEqual({ droppedMessages: 3, droppedBefore: 1_710_000_000_003 })
  })

  it('leaves a conversation under the limit untouched, with no retention marker', async () => {
    const repository = new SessionRepository(await createStorageRoot())

    await repository.saveSession(createSession())

    const loaded = await repository.loadSession('project-a', 'session-1')
    expect(loaded?.messages).toHaveLength(1)
    expect(loaded?.retention).toBeUndefined()
  })
  it('saves each session to sessions/<projectId>/<id>.json and loads it back', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const session = createSession()

    await repository.saveSession(session)

    const filePath = join(storageRoot!, 'sessions', 'project-a', 'session-1.json')
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as {
      version: number
      session: PersistedChatSession
    }
    expect(raw.version).toBe(SESSION_FILE_VERSION)
    expect(raw.session.conversationGraph).toMatchObject({
      schemaVersion: 1,
      rootFrameId: 'root-frame-session-1'
    })
    // The graph is the stored representation; the projections a reader needs are derived from it.
    expect(raw.session).not.toHaveProperty('messages')

    const { sessions } = await repository.loadAll()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      id: 'session-1',
      projectId: 'project-a',
      title: 'Saved conversation',
      messages: [{ content: 'Summarize this file' }]
    })
  })

  it('retries a transient Windows file-replacement denial without losing the Session save', async () => {
    const renameFile = vi
      .fn<(source: string, destination: string) => Promise<void>>()
      .mockRejectedValueOnce(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
      .mockImplementation((source, destination) => rename(source, destination))
    const wait = vi.fn(async () => undefined)
    const repository = new SessionRepository(await createStorageRoot(), { renameFile, wait })

    await expect(repository.saveSession(createSession())).resolves.toBeUndefined()

    expect(renameFile).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenCalledTimes(1)
    await expect(
      readFile(join(storageRoot!, 'sessions', 'project-a', 'session-1.json'), 'utf8')
    ).resolves.toContain('Saved conversation')
  })

  it('fails closed and removes the temporary Session file after persistent replacement denial', async () => {
    const failure = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    const renameFile = vi.fn(async () => Promise.reject(failure))
    const wait = vi.fn(async () => undefined)
    const repository = new SessionRepository(await createStorageRoot(), { renameFile, wait })

    await expect(repository.saveSession(createSession())).rejects.toBe(failure)

    expect(renameFile).toHaveBeenCalledTimes(6)
    expect(wait).toHaveBeenCalledTimes(5)
    await expect(readdir(join(storageRoot!, 'sessions', 'project-a'))).resolves.not.toEqual(
      expect.arrayContaining([expect.stringContaining('.tmp')])
    )
  })

  it('loads one session directly so callers can refresh durable state between turns', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    await repository.saveSession(createSession({ title: 'Before correction' }))

    await expect(repository.loadSession('project-a', 'session-1')).resolves.toMatchObject({
      id: 'session-1',
      title: 'Before correction'
    })

    await repository.saveSession(
      createSession({
        title: 'After correction',
        messages: [
          ...createSession().messages,
          {
            id: 'message-2',
            role: 'agent',
            content: 'Correction complete',
            status: 'complete',
            eventIds: [],
            createdAt: 1710000000200,
            updatedAt: 1710000000200
          }
        ]
      })
    )

    const refreshed = await repository.loadSession('project-a', 'session-1')
    expect(refreshed?.title).toBe('After correction')
    expect(refreshed?.messages.at(-1)?.id).toBe('message-2')
    await expect(repository.loadSession('project-a', 'missing')).resolves.toBeUndefined()
    await expect(repository.loadSessionWithDiagnostics('project-a', 'missing')).resolves.toEqual({
      status: 'missing'
    })
  })

  it('never writes finalized upload absolute paths into Session JSON', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const session = createSession()
    session.messages[0].uploads = [
      {
        id: 'upload-1',
        versionId: 'upload-version-1',
        versionNumber: 1,
        sessionId: 'session-1',
        name: 'input.csv',
        originalName: 'input.csv',
        path: '/Users/private/uploads/input.csv',
        size: 12,
        checksum: 'a'.repeat(64)
      }
    ]

    await repository.saveSession(session)

    const filePath = join(storageRoot!, 'sessions', 'project-a', 'session-1.json')
    const serialized = await readFile(filePath, 'utf8')
    expect(serialized).not.toContain('/Users/private/uploads/input.csv')
    // The message list is a projection of the graph now, so the sanitized upload is read back through
    // the same reader the app uses instead of being expected verbatim on disk.
    const restored = normalizeSessionFile(JSON.parse(serialized))
    expect(restored?.messages[0].uploads?.[0]).toMatchObject({
      id: 'upload-1',
      versionId: 'upload-version-1',
      versionNumber: 1,
      sha256: 'a'.repeat(64)
    })
  })

  it('refuses to erase a legacy upload path before it has an immutable Version', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const session = createSession()
    session.messages[0].uploads = [
      {
        id: 'legacy-upload-1',
        sessionId: 'session-1',
        name: 'input.csv',
        originalName: 'input.csv',
        path: '/Users/private/uploads/input.csv',
        size: 12
      }
    ]

    await expect(repository.saveSession(session)).rejects.toThrow(/upgraded.*Version/i)
    await expect(
      readFile(join(storageRoot!, 'sessions', 'project-a', 'session-1.json'), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('sanitizes embedded message images before writing session JSON', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const session = createSession({
      messages: [
        {
          ...createSession().messages[0],
          role: 'agent',
          content: '',
          images: [
            { id: 'image-1', mimeType: 'image/png', data: 'AQID', byteLength: 999 },
            {
              id: 'image-svg',
              mimeType: 'image/svg+xml',
              data: 'PHN2Zz4=',
              byteLength: 5
            }
          ] as PersistedChatSession['messages'][number]['images']
        }
      ]
    })

    await repository.saveSession(session)

    const filePath = join(storageRoot!, 'sessions', 'project-a', 'session-1.json')
    const raw = await readFile(filePath, 'utf8')

    expect(raw).toContain('AQID')
    expect(raw).not.toContain('PHN2Zz4=')

    const { sessions } = await repository.loadAll()
    expect(sessions[0].messages[0].images).toEqual([
      { id: 'image-1', mimeType: 'image/png', data: 'AQID', byteLength: 3 }
    ])
  })

  it('returns an empty result when nothing is stored yet', async () => {
    const repository = new SessionRepository(await createStorageRoot())

    await expect(repository.loadAll()).resolves.toEqual({
      sessions: [],
      manifest: { version: 1 }
    })
  })

  it('sanitizes untrusted session-file content on load', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(
      join(projectDir, 'session-1.json'),
      JSON.stringify({
        version: 1,
        session: {
          id: 'session-1',
          projectId: 'project-a',
          title: 'Saved conversation',
          cwd: '/workspace/project',
          status: 'idle',
          extra: 'drop me',
          messages: [
            {
              id: 'message-1',
              role: 'user',
              content: 'Persisted prompt',
              status: 'complete',
              eventIds: ['event-1', 123],
              createdAt: 1,
              updatedAt: 1,
              extra: 'drop me'
            }
          ],
          artifacts: [
            {
              id: 'artifact-1',
              kind: 'workspace-file',
              path: '/workspace/project/report.md',
              content: 'do not persist file contents'
            }
          ],
          createdAt: 1,
          updatedAt: 2
        }
      }),
      'utf8'
    )

    const { sessions } = await repository.loadAll()

    expect(sessions[0]).not.toHaveProperty('extra')
    expect(sessions[0].messages[0]).toMatchObject({ eventIds: ['event-1'] })
    expect(sessions[0].messages[0]).not.toHaveProperty('extra')
    expect(sessions[0].artifacts?.[0]).toEqual({
      id: 'artifact-1',
      kind: 'workspace-file',
      path: '/workspace/project/report.md',
      // Decode always recomputes fileUrl from the (possibly-relocated) resolved path; pathToFileURL
      // drive-prefixes on Windows, so derive the expected the same way rather than hardcoding it.
      fileUrl: pathToFileURL('/workspace/project/report.md').href
    })
  })

  it('backs up an unreadable session file and skips it', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'broken.json'), '{broken json', 'utf8')

    const { sessions } = await repository.loadAll()
    expect(sessions).toEqual([])

    const remaining = await readdir(projectDir)
    expect(remaining).toContainEqual(expect.stringMatching(/^broken\.json\.invalid-/))
  })

  it('reports a complete scan when corrupt files were successfully isolated', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'broken.json'), '{broken json', 'utf8')

    const scan = await repository.loadAllWithDiagnostics()

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(true)
    expect(scan.warnings).toEqual([
      {
        kind: 'corrupt',
        projectId: 'project-a',
        fileName: 'broken.json',
        recovered: true
      }
    ])

    const nextScan = await repository.loadAllWithDiagnostics()
    expect(nextScan.warnings).toEqual(scan.warnings)
  })

  it('reports corrupt authority without moving files during a read-only scan', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const sessionsDir = join(storageRoot!, 'sessions')
    const projectDir = join(sessionsDir, 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'broken.json'), '{broken session', 'utf8')
    await writeFile(join(sessionsDir, 'manifest.json'), '{broken manifest', 'utf8')

    const scan = await repository.loadAllWithDiagnostics({ mode: 'read-only' })

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(false)
    expect(scan.warnings).toEqual([
      {
        kind: 'corrupt',
        projectId: 'project-a',
        fileName: 'broken.json',
        recovered: false
      },
      {
        kind: 'manifest-corrupt',
        fileName: 'manifest.json',
        recovered: false
      }
    ])
    await expect(readFile(join(projectDir, 'broken.json'), 'utf8')).resolves.toBe('{broken session')
    await expect(readFile(join(sessionsDir, 'manifest.json'), 'utf8')).resolves.toBe(
      '{broken manifest'
    )
    expect(await readdir(projectDir)).toEqual(['broken.json'])
    expect((await readdir(sessionsDir)).sort()).toEqual(['manifest.json', 'project-a'])
  })

  it('leaves structurally corrupt Session JSON in place during a read-only scan', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    const damagedPath = join(projectDir, 'damaged.json')
    const damagedJson = JSON.stringify({
      version: 2,
      session: { id: 'damaged', messages: 'not-an-array' }
    })
    await mkdir(projectDir, { recursive: true })
    await writeFile(damagedPath, damagedJson, 'utf8')

    const scan = await repository.loadAllWithDiagnostics({ mode: 'read-only' })

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(false)
    expect(scan.warnings).toEqual([
      {
        kind: 'corrupt',
        projectId: 'project-a',
        fileName: 'damaged.json',
        recovered: false
      }
    ])
    await expect(readFile(damagedPath, 'utf8')).resolves.toBe(damagedJson)
    await expect(readdir(projectDir)).resolves.toEqual(['damaged.json'])
  })

  it('quarantines a structurally corrupt Session instead of normalizing it to empty', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(
      join(projectDir, 'damaged.json'),
      JSON.stringify({ version: 2, session: { id: 'damaged', messages: 'not-an-array' } }),
      'utf8'
    )

    const scan = await repository.loadAllWithDiagnostics()

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(true)
    expect(scan.warnings).toEqual([
      {
        kind: 'corrupt',
        projectId: 'project-a',
        fileName: 'damaged.json',
        recovered: true
      }
    ])
    await expect(readdir(projectDir)).resolves.toContainEqual(
      expect.stringMatching(/^damaged\.json\.invalid-/)
    )
  })

  it('uses a valid conversation graph when the compatibility message list is malformed', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const session = createSession()
    await repository.saveSession(session)
    const filePath = join(storageRoot!, 'sessions', session.projectId, `${session.id}.json`)
    const stored = JSON.parse(await readFile(filePath, 'utf8')) as {
      session: { messages: unknown }
    }
    stored.session.messages = 'damaged compatibility projection'
    await writeFile(filePath, JSON.stringify(stored), 'utf8')

    const scan = await repository.loadAllWithDiagnostics()

    expect(scan.result.sessions).toEqual([
      expect.objectContaining({
        id: session.id,
        messages: [expect.objectContaining({ id: 'message-1', content: 'Summarize this file' })]
      })
    ])
    expect(scan.warnings).toEqual([])
  })

  it('keeps a terminal Project scan incomplete while a quarantined Session preserves authority', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'broken.json'), '{broken json', 'utf8')

    const first = await repository.loadProjectWithDiagnostics('project-a')
    const second = await repository.loadProjectWithDiagnostics('project-a')

    expect(first).toEqual({ sessions: [], isComplete: false })
    expect(second).toEqual({ sessions: [], isComplete: false })
    expect(await readdir(projectDir)).toContainEqual(
      expect.stringMatching(/^broken\.json\.invalid-/)
    )
  })

  it('keeps a quarantined Session unreadable on later terminal lookups', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'broken.json'), '{broken json', 'utf8')

    await expect(repository.loadSessionWithDiagnostics('project-a', 'broken')).resolves.toEqual({
      status: 'unreadable'
    })
    await expect(repository.loadSessionWithDiagnostics('project-a', 'broken')).resolves.toEqual({
      status: 'unreadable'
    })
  })

  it('lets a valid current Session supersede its retained older quarantine', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const session = createSession()
    await repository.saveSession(session)
    const projectDir = join(storageRoot!, 'sessions', session.projectId)
    const quarantineName = `${session.id}.json.invalid-1710000000000-1`
    await writeFile(join(projectDir, quarantineName), '{older malformed authority', 'utf8')

    await expect(repository.loadSession(session.projectId, session.id)).resolves.toMatchObject({
      id: session.id
    })
    await expect(
      repository.loadSessionWithDiagnostics(session.projectId, session.id)
    ).resolves.toEqual({ status: 'found', session: expect.objectContaining({ id: session.id }) })
    await expect(repository.loadProjectWithDiagnostics(session.projectId)).resolves.toEqual({
      sessions: [expect.objectContaining({ id: session.id })],
      isComplete: true
    })
    await expect(readdir(projectDir)).resolves.toContain(quarantineName)
  })

  it('keeps the scan incomplete without quarantining a session file that cannot be read', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    await new SessionRepository(root).saveSession(session)
    const readSessionFile = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    const repository = new SessionRepository(root, { readSessionFile })

    const scan = await repository.loadAllWithDiagnostics()

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(false)
    expect(scan.warnings).toEqual([
      {
        kind: 'unreadable',
        projectId: session.projectId,
        fileName: `${session.id}.json`,
        recovered: false
      }
    ])
    await expect(
      readFile(join(root, 'sessions', session.projectId, `${session.id}.json`), 'utf8')
    ).resolves.toContain(session.id)
    expect(readSessionFile).toHaveBeenCalledOnce()
  })

  it('keeps the scan incomplete when a listed Session disappears before it can be read', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    await new SessionRepository(root).saveSession(session)
    const readSessionFile = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('file disappeared during scan'), { code: 'ENOENT' })
      )
    const repository = new SessionRepository(root, { readSessionFile })

    const scan = await repository.loadAllWithDiagnostics()

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(false)
    expect(scan.warnings).toEqual([
      {
        kind: 'unreadable',
        projectId: session.projectId,
        fileName: `${session.id}.json`,
        recovered: false
      }
    ])
  })

  it('does not read an import record as a session, and never quarantines it', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    const repository = new SessionRepository(root)
    await repository.saveSession(session)
    // The sidecar an import writes beside its session: metadata, and the only thing that says the
    // session is read-only.
    const recordPath = join(root, 'sessions', session.projectId, `${session.id}.import.json`)
    const record = JSON.stringify({ posture: { readOnly: true } })
    await writeFile(recordPath, record, 'utf8')

    const scan = await repository.loadAllWithDiagnostics()

    // Scanned as a session it failed to normalize, so it was backed up as corrupt — which silently
    // destroyed the posture: the imported session became runnable again on the next scan.
    expect(scan.result.sessions.map((entry) => entry.id)).toEqual([session.id])
    expect(scan.warnings).toEqual([])
    expect(scan.isComplete).toBe(true)
    await expect(readFile(recordPath, 'utf8')).resolves.toBe(record)
  })

  it('keeps the scan incomplete when an enumerated Project directory disappears', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    await new SessionRepository(root).saveSession(session)
    const sessionsDir = join(root, 'sessions')
    const projectDir = join(sessionsDir, session.projectId)
    const readDirectoryEntries = vi.fn(async (path: string) => {
      const entries = await readdir(path, { withFileTypes: true })
      if (path === sessionsDir) await rm(projectDir, { recursive: true, force: true })
      return entries
    })
    const repository = new SessionRepository(root, { readDirectoryEntries })

    const scan = await repository.loadAllWithDiagnostics()

    expect(scan.result.sessions).toEqual([])
    expect(scan.isComplete).toBe(false)
    expect(readDirectoryEntries).toHaveBeenCalledWith(projectDir)
  })

  it('distinguishes an unreadable Session from an absent Session for terminal mutations', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    await new SessionRepository(root).saveSession(session)
    const repository = new SessionRepository(root, {
      readSessionFile: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    })

    await expect(
      repository.loadSessionWithDiagnostics(session.projectId, session.id)
    ).resolves.toEqual({ status: 'unreadable' })
  })

  it('keeps terminal diagnostics fail-closed when the Project path is not readable as a directory', async () => {
    const root = await createStorageRoot()
    await mkdir(join(root, 'sessions'), { recursive: true })
    await writeFile(join(root, 'sessions', 'project-a'), 'not a directory', 'utf8')
    const repository = new SessionRepository(root)

    await expect(repository.loadProjectWithDiagnostics('project-a')).resolves.toEqual({
      sessions: [],
      isComplete: false
    })
    await expect(repository.loadSessionWithDiagnostics('project-a', 'session-1')).resolves.toEqual({
      status: 'unreadable'
    })
  })

  it('treats a directly loaded absent Project as an authoritative empty Project', async () => {
    const repository = new SessionRepository(await createStorageRoot())

    await expect(repository.loadProjectWithDiagnostics('missing-project')).resolves.toEqual({
      sessions: [],
      isComplete: true
    })
  })

  it('scans one Project completely without reading an unrelated unreadable Project', async () => {
    const root = await createStorageRoot()
    const writer = new SessionRepository(root)
    const projectASession = createSession({ id: 'session-a', projectId: 'project-a' })
    const projectBSession = createSession({ id: 'session-b', projectId: 'project-b' })
    await writer.saveSession(projectASession)
    await writer.saveSession(projectBSession)
    const readSessionFile = vi.fn(async (filePath: string) => {
      if (filePath.includes(`${join('sessions', 'project-b')}`)) {
        throw Object.assign(new Error('unrelated project unavailable'), { code: 'EACCES' })
      }
      return readFile(filePath, 'utf8')
    })
    const repository = new SessionRepository(root, { readSessionFile })

    await expect(repository.loadProjectWithDiagnostics('project-a')).resolves.toEqual({
      sessions: [expect.objectContaining({ id: 'session-a', projectId: 'project-a' })],
      isComplete: true
    })
    expect(readSessionFile).not.toHaveBeenCalledWith(
      expect.stringContaining(join('sessions', 'project-b'))
    )
    await expect(repository.loadAllWithDiagnostics()).resolves.toMatchObject({
      isComplete: false
    })
  })

  it('keeps default dependencies when optional overrides are explicitly undefined', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    await new SessionRepository(root).saveSession(session)
    const repository = new SessionRepository(root, {
      remove: undefined,
      readSessionFile: undefined
    })

    await expect(repository.loadAll()).resolves.toMatchObject({
      sessions: [{ id: session.id, projectId: session.projectId }]
    })
  })

  it('normalizes interrupted runs and open activities on load', async () => {
    const repository = new SessionRepository(await createStorageRoot())

    // saveSession writes verbatim, so this simulates an app that closed mid-run.
    await repository.saveSession(
      createSession({
        status: 'waiting-permission',
        activeRun: { promptMessageId: 'message-1', startedAt: 1710000000200 },
        messages: [
          {
            id: 'message-2',
            role: 'agent',
            content: 'Partial',
            status: 'streaming',
            streamId: 'assistant-message-1',
            eventIds: ['event-1'],
            createdAt: 1,
            updatedAt: 1
          }
        ],
        activities: [
          {
            id: 'activity-open',
            kind: 'tool',
            title: 'downloading',
            status: 'in_progress',
            sortIndex: 1,
            eventIds: [],
            createdAt: 1,
            updatedAt: 1
          }
        ]
      })
    )

    const { sessions } = await repository.loadAll()

    expect(sessions[0]).toMatchObject({
      status: 'error',
      error: INTERRUPTED_SESSION_ERROR
    })
    expect(sessions[0].activeRun).toBeUndefined()
    expect(sessions[0].messages[0].status).toBe('error')
    expect(sessions[0].activities?.[0].status).toBe('failed')
  })

  it('deletes a single session file and a whole project directory', async () => {
    const repository = new SessionRepository(await createStorageRoot())

    await repository.saveSession(createSession({ id: 'session-1', projectId: 'project-a' }))
    await repository.saveSession(createSession({ id: 'session-2', projectId: 'project-a' }))
    await repository.saveSession(createSession({ id: 'session-3', projectId: 'project-b' }))

    await repository.deleteSession('project-a', 'session-1')
    expect((await repository.loadAll()).sessions.map((session) => session.id).sort()).toEqual([
      'session-2',
      'session-3'
    ])

    await expect(repository.deleteProjectSessions('project-a')).resolves.toBeUndefined()
    expect((await repository.loadAll()).sessions.map((session) => session.id)).toEqual([
      'session-3'
    ])
  })

  it('keeps valid primary JSON when removing a superseded quarantine fails', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    const quarantinePath = join(
      root,
      'sessions',
      session.projectId,
      `${session.id}.json.invalid-1710000000000-1`
    )
    const removalFailure = new Error('backup is locked')
    const remove = vi.fn(async (path: string, options: { force: boolean; recursive: boolean }) => {
      if (path === quarantinePath) throw removalFailure
      await rm(path, options)
    })
    const repository = new SessionRepository(root, { remove })
    await repository.saveSession(session)
    await writeFile(quarantinePath, '{older malformed authority', 'utf8')

    await expect(repository.deleteSession(session.projectId, session.id)).rejects.toBe(
      removalFailure
    )

    await expect(
      repository.loadSessionWithDiagnostics(session.projectId, session.id)
    ).resolves.toEqual({ status: 'found', session: expect.objectContaining({ id: session.id }) })
    await expect(readFile(quarantinePath, 'utf8')).resolves.toBe('{older malformed authority')
  })

  it('does not delete orphan quarantines or current invalid primary authority', async () => {
    const root = await createStorageRoot()
    const projectDir = join(root, 'sessions', 'project-a')
    const orphanPath = join(projectDir, 'orphan.json.invalid-1710000000000-1')
    const invalidPath = join(projectDir, 'invalid.json')
    await mkdir(projectDir, { recursive: true })
    await writeFile(orphanPath, '{orphan authority', 'utf8')
    await writeFile(invalidPath, '{current invalid authority', 'utf8')
    const repository = new SessionRepository(root)

    await expect(repository.deleteSession('project-a', 'orphan')).rejects.toThrow(/unreadable/i)
    await expect(readFile(orphanPath, 'utf8')).resolves.toBe('{orphan authority')

    await expect(repository.deleteSession('project-a', 'invalid')).rejects.toThrow(/unreadable/i)
    const invalidBackup = (await readdir(projectDir)).find((name) =>
      /^invalid\.json\.invalid-\d+-\d+$/u.test(name)
    )
    expect(invalidBackup).toBeDefined()
    await expect(readFile(join(projectDir, invalidBackup!), 'utf8')).resolves.toBe(
      '{current invalid authority'
    )
  })

  it('keeps a marked Project tombstone through loadAll until tail completion', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession({ id: 'session-1', projectId: 'project-a' }))
    await repository.saveSession(createSession({ id: 'session-2', projectId: 'project-a' }))

    await expect(repository.deleteProjectSessions('project-a')).resolves.toBeUndefined()
    await expect(repository.loadAll()).resolves.toMatchObject({ sessions: [] })
    expect((await readdir(join(root, 'deleted-sessions', 'project-a'))).sort()).toEqual([
      '.project-deletion-committed',
      'session-1.json',
      'session-1.json.summary.json',
      'session-2.json',
      'session-2.json.summary.json'
    ])
    await expect(repository.getProjectSessionDeletionState('project-a')).resolves.toBe('prepared')
    await expect(repository.listLegacyProjectSessionTombstones()).resolves.toEqual([])

    await repository.completeProjectSessionDeletion('project-a')

    await expect(repository.getProjectSessionDeletionState('project-a')).resolves.toBe('absent')
  })

  // The Plan projection's question is answered from the list-tier index when the index can prove it
  // describes the current file, and from the document otherwise. These three cases pin the seam: the
  // cheap answer, the two reasons it must refuse, and that a refusal never reads as "no Plan".
  it('answers a runtime context from the list-tier index without reading the document', async () => {
    const root = await createStorageRoot()
    const reads: string[] = []
    const repository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })
    await repository.saveSession(createSession({ runtimeContext: { version: 1, revision: 5 } }))
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    const summaryPath = `${documentPath}.summary.json`
    // The summary write is best-effort and never awaited by the save; wait for it to land.
    await vi.waitFor(async () => {
      await expect(readFile(summaryPath, 'utf8')).resolves.toBeTruthy()
    })
    reads.length = 0

    await expect(
      repository.loadRuntimeContextFromSummary('project-a', 'session-1')
    ).resolves.toEqual({
      status: 'answered',
      runtimeContext: { version: 1, revision: 5 }
    })
    // Only the index was read — the document is exactly what this seam exists to avoid parsing.
    expect(reads).toEqual([summaryPath])
  })

  it('refuses to answer when the summary no longer describes the file', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession())
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    const summaryPath = `${documentPath}.summary.json`
    await vi.waitFor(async () => {
      await expect(readFile(summaryPath, 'utf8')).resolves.toBeTruthy()
    })

    // One byte of drift is enough: the fingerprint is the only proof the projection describes these bytes.
    await writeFile(documentPath, `${await readFile(documentPath, 'utf8')} `, 'utf8')

    await expect(
      repository.loadRuntimeContextFromSummary('project-a', 'session-1')
    ).resolves.toEqual({
      status: 'unavailable'
    })
  })

  it('refuses to answer when there is no index entry at all', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession())
    const summaryPath = join(root, 'sessions', 'project-a', 'session-1.json.summary.json')
    await vi.waitFor(async () => {
      await expect(readFile(summaryPath, 'utf8')).resolves.toBeTruthy()
    })
    await rm(summaryPath)

    await expect(
      repository.loadRuntimeContextFromSummary('project-a', 'session-1')
    ).resolves.toEqual({
      status: 'unavailable'
    })
  })

  it('refuses to answer when the indexed context does not survive the sanitizer', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession({ runtimeContext: { version: 1, revision: 2 } }))
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    const summaryPath = `${documentPath}.summary.json`
    await vi.waitFor(async () => {
      await expect(readFile(summaryPath, 'utf8')).resolves.toBeTruthy()
    })

    // A context the document read would have rejected must not become "this Session has no Plan": the
    // fingerprint still matches, so only the sanitizer stands between the index and a wrong answer.
    const summary = JSON.parse(await readFile(summaryPath, 'utf8')) as {
      catalog: { runtimeContext?: unknown }
    }
    summary.catalog.runtimeContext = { version: 99, revision: 2 }
    await writeFile(summaryPath, JSON.stringify(summary), 'utf8')

    await expect(
      repository.loadRuntimeContextFromSummary('project-a', 'session-1')
    ).resolves.toEqual({
      status: 'unavailable'
    })
  })

  // The save's authority read asks for four fields, not a Session. These cases pin the seam the same way
  // the Plan lookup's cases do: the cheap answer, the fallbacks, and that a fallback never invents state.
  it('answers the save authority from the index without reading the document', async () => {
    const root = await createStorageRoot()
    const reads: string[] = []
    const repository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })
    await repository.saveSession(
      createSession({
        status: 'waiting-plan-approval',
        runtimeContext: { version: 1, revision: 7 },
        archivedAt: 1_710_000_020_000
      })
    )
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    reads.length = 0
    // A second instance has no write memo (as after a restart), so this is the index seam itself.
    const coldRepository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })

    await expect(coldRepository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'found',
      source: 'index',
      authority: {
        updatedAt: 1_710_000_000_100,
        runtimeContext: { version: 1, revision: 7 },
        archivedAt: 1_710_000_020_000,
        status: 'waiting-plan-approval'
      }
    })
    // Only the index entry was read: parsing the 1 MB document is exactly what this seam exists to avoid.
    expect(reads).toEqual([`${documentPath}.summary.json`])
  })

  it('answers the save authority from the document this process just wrote, reading nothing', async () => {
    const root = await createStorageRoot()
    const reads: string[] = []
    const repository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })
    await repository.saveSession(
      createSession({
        status: 'waiting-plan-approval',
        runtimeContext: { version: 1, revision: 7 },
        archivedAt: 1_710_000_020_000
      })
    )
    reads.length = 0

    await expect(repository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'found',
      source: 'write-memo',
      authority: {
        updatedAt: 1_710_000_000_100,
        runtimeContext: { version: 1, revision: 7 },
        archivedAt: 1_710_000_020_000,
        status: 'waiting-plan-approval'
      }
    })
    // Not even the summary was opened: the streaming autosave that follows a write costs one stat.
    expect(reads).toEqual([])
  })

  it('drops the written-authority memo as soon as another writer touches the document', async () => {
    const root = await createStorageRoot()
    const reads: string[] = []
    const repository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })
    await repository.saveSession(createSession({ runtimeContext: { version: 1, revision: 3 } }))
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    await writeFile(documentPath, `${await readFile(documentPath, 'utf8')} `, 'utf8')
    reads.length = 0

    const result = await repository.loadSaveAuthority('project-a', 'session-1')

    expect(result.status).toBe('found')
    expect(result.status === 'found' && result.source).toBe('document')
    expect(reads).toContain(documentPath)
  })

  it('forgets the written-authority memo when the session is deleted', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession({ runtimeContext: { version: 1, revision: 3 } }))
    await repository.deleteSession('project-a', 'session-1')

    await expect(repository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'missing'
    })
  })

  it('falls back to the document when the summary no longer describes the file', async () => {
    const root = await createStorageRoot()
    const reads: string[] = []
    const repository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })
    await repository.saveSession(
      createSession({ runtimeContext: { version: 1, revision: 3 }, status: 'error' })
    )
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    // One byte of drift invalidates the fingerprint — the document stays valid JSON, so the fallback has
    // to answer from it rather than reporting the session as unreadable.
    await writeFile(documentPath, `${await readFile(documentPath, 'utf8')} `, 'utf8')
    reads.length = 0

    await expect(repository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'found',
      source: 'document',
      authority: {
        updatedAt: 1_710_000_000_100,
        runtimeContext: { version: 1, revision: 3 },
        status: 'error'
      }
    })
    expect(reads).toContain(documentPath)
  })

  it('keeps missing and unreadable meaning what the document read means by them', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await expect(repository.loadSaveAuthority('project-a', 'absent')).resolves.toEqual({
      status: 'missing'
    })

    await mkdir(join(root, 'sessions', 'project-a'), { recursive: true })
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    await writeFile(documentPath, '{not json', 'utf8')

    // No index entry can exist for bytes that never parsed, so this is the document path — and it must
    // keep failing closed instead of letting a save overwrite authority it could not read.
    await expect(repository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'unreadable'
    })
  })

  it('falls back to the document when an indexed field does not survive the validators', async () => {
    const root = await createStorageRoot()
    const reads: string[] = []
    const repository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })
    await repository.saveSession(createSession({ runtimeContext: { version: 1, revision: 2 } }))
    const documentPath = join(root, 'sessions', 'project-a', 'session-1.json')
    const summaryPath = `${documentPath}.summary.json`
    // A context the document read would have rejected must not be carried into a write just because the
    // fingerprint still matches: the index is a projection, so its fields face the same validators.
    const summary = JSON.parse(await readFile(summaryPath, 'utf8')) as {
      catalog: { runtimeContext?: unknown }
    }
    summary.catalog.runtimeContext = { version: 99, revision: 2 }
    await writeFile(summaryPath, JSON.stringify(summary), 'utf8')
    reads.length = 0
    // Cold instance: no write memo, so the index/document seam is what answers.
    const coldRepository = new SessionRepository(root, {
      readSessionFile: async (path) => {
        reads.push(path)
        return readFile(path, 'utf8')
      }
    })

    await expect(coldRepository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'found',
      source: 'document',
      authority: {
        updatedAt: 1_710_000_000_100,
        runtimeContext: { version: 1, revision: 2 },
        status: 'idle'
      }
    })
    expect(reads).toContain(documentPath)
  })

  it('carries no runtime context when the durable record has none', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession())

    // Absence has to stay absence: an empty object here would let a stale renderer projection look like
    // it agreed with main about a Plan the Session never had.
    await expect(repository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'found',
      source: 'write-memo',
      authority: { updatedAt: 1_710_000_000_100, status: 'idle' }
    })
    // And the index beside the document carries the same absence for a cold instance.
    const coldRepository = new SessionRepository(root)
    await expect(coldRepository.loadSaveAuthority('project-a', 'session-1')).resolves.toEqual({
      status: 'found',
      source: 'index',
      authority: { updatedAt: 1_710_000_000_100, status: 'idle' }
    })
  })

  it('commits an empty Project Session phase with a durable marker', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)

    await repository.deleteProjectSessions('project-empty')

    await expect(repository.getProjectSessionDeletionState('project-empty')).resolves.toBe(
      'prepared'
    )
    await expect(readdir(join(root, 'deleted-sessions', 'project-empty'))).resolves.toEqual([
      '.project-deletion-committed'
    ])
  })

  it('discovers an unmarked legacy Project tombstone without deleting its authority', async () => {
    const root = await createStorageRoot()
    const legacyTombstone = join(root, 'deleted-sessions', 'project-old')
    await mkdir(legacyTombstone, { recursive: true })
    await writeFile(join(legacyTombstone, 'session.json'), '{}', 'utf8')
    const repository = new SessionRepository(root)

    await expect(repository.getProjectSessionDeletionState('project-old')).resolves.toBe(
      'legacy-committed'
    )
    await repository.loadAll()

    await expect(readdir(legacyTombstone)).resolves.toEqual(['session.json'])
    await expect(repository.listLegacyProjectSessionTombstones()).resolves.toEqual(['project-old'])
    await expect(readdir(legacyTombstone)).resolves.toEqual(['session.json'])
  })

  it('retains a tombstone with a malformed commit marker as unknown authority', async () => {
    const root = await createStorageRoot()
    const tombstone = join(root, 'deleted-sessions', 'project-unknown')
    const marker = join(tombstone, '.project-deletion-committed')
    await mkdir(marker, { recursive: true })
    const repository = new SessionRepository(root)

    await expect(repository.getProjectSessionDeletionState('project-unknown')).rejects.toThrow(
      /marker is invalid/i
    )
    await expect(repository.listLegacyProjectSessionTombstones()).rejects.toThrow(
      /marker is invalid/i
    )
    await repository.loadAll()

    await expect(readdir(tombstone)).resolves.toEqual(['.project-deletion-committed'])
  })

  it('rejects conflicting live authority beside a marked Project tombstone', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession({ projectId: 'project-conflict' }))
    const tombstone = join(root, 'deleted-sessions', 'project-conflict')
    await mkdir(tombstone, { recursive: true })
    await writeFile(join(tombstone, '.project-deletion-committed'), '', 'utf8')

    await expect(repository.getProjectSessionDeletionState('project-conflict')).rejects.toThrow(
      /conflicting live authority/i
    )
    await expect(repository.listLegacyProjectSessionTombstones()).rejects.toThrow(
      /conflicting live authority/i
    )
  })

  it('rejects conflicting live authority beside an unmarked legacy tombstone', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await repository.saveSession(createSession({ projectId: 'project-legacy-conflict' }))
    const tombstone = join(root, 'deleted-sessions', 'project-legacy-conflict')
    await mkdir(tombstone, { recursive: true })
    await writeFile(join(tombstone, 'old-session.json'), '{}', 'utf8')

    await expect(
      repository.getProjectSessionDeletionState('project-legacy-conflict')
    ).rejects.toThrow(/conflicting live authority/i)
  })

  it('round-trips the manifest', async () => {
    const repository = new SessionRepository(await createStorageRoot())

    await repository.saveManifest({ lastProjectId: 'project-a', lastSessionId: 'session-1' })

    await expect(repository.loadAll()).resolves.toMatchObject({
      manifest: { version: 1, lastProjectId: 'project-a', lastSessionId: 'session-1' }
    })
  })

  it('isolates a corrupt manifest and reports the recovered selection data', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await mkdir(join(root, 'sessions'), { recursive: true })
    await writeFile(join(root, 'sessions', 'manifest.json'), '{broken json', 'utf8')

    await expect(repository.loadAllWithDiagnostics()).resolves.toMatchObject({
      result: { sessions: [], manifest: { version: 1 } },
      isComplete: true,
      warnings: [
        {
          kind: 'manifest-corrupt',
          fileName: 'manifest.json',
          recovered: true
        }
      ]
    })
    expect(await readdir(join(root, 'sessions'))).toContainEqual(
      expect.stringMatching(/^manifest\.json\.invalid-/)
    )

    await expect(repository.loadAllWithDiagnostics()).resolves.toMatchObject({
      result: { sessions: [], manifest: { version: 1 } },
      isComplete: true,
      warnings: []
    })
  })

  it('falls back to an empty selection without blocking a complete Session scan', async () => {
    const root = await createStorageRoot()
    const session = createSession()
    await new SessionRepository(root).saveSession(session)
    const readManifestFile = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    const repository = new SessionRepository(root, { readManifestFile })

    await expect(repository.loadAllWithDiagnostics()).resolves.toMatchObject({
      result: {
        sessions: [expect.objectContaining({ id: session.id })],
        manifest: { version: 1 }
      },
      isComplete: true,
      warnings: [
        {
          kind: 'manifest-unreadable',
          fileName: 'manifest.json',
          recovered: false
        }
      ]
    })
  })

  it('ignores a legacy single-file sessions.json (migration was removed)', async () => {
    const root = await createStorageRoot()
    const repository = new SessionRepository(root)
    await mkdir(root, { recursive: true })

    await writeFile(
      join(root, 'sessions.json'),
      JSON.stringify({
        version: 1,
        selectedSessionId: 'legacy-1',
        sessions: [{ id: 'legacy-1', title: 'Legacy', cwd: '/x', status: 'idle', messages: [] }]
      }),
      'utf8'
    )

    // The legacy file is neither imported nor deleted — it is simply left untouched on disk.
    const { sessions } = await repository.loadAll()
    expect(sessions).toEqual([])
    const rootEntries = await readdir(root)
    expect(rootEntries).toContain('sessions.json')
  })

  it('treats the session file directory as the authoritative project id', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const projectDir = join(storageRoot!, 'sessions', 'project-a')
    await mkdir(projectDir, { recursive: true })
    // File content claims a different project than its directory; the directory wins on load.
    await writeFile(
      join(projectDir, 'session-1.json'),
      JSON.stringify({
        version: 1,
        session: createSession({ id: 'session-1', projectId: 'stale-project' })
      }),
      'utf8'
    )

    const { sessions } = await repository.loadAll()
    expect(sessions[0]).toMatchObject({ id: 'session-1', projectId: 'project-a' })
  })

  it('keeps session data in ~/.purescience under the user home directory by default', () => {
    // Build the expectation with join() so the separator matches the host the test runs on.
    expect(getSessionPersistenceDir('/Users/example')).toBe(join('/Users/example', '.purescience'))
  })

  it('uses the isolated dev directory name when requested', () => {
    expect(getSessionPersistenceDir('/Users/example', DEV_SESSION_DIR_NAME)).toBe(
      join('/Users/example', '.purescience-project')
    )
  })

  it('signals every write, so a reader keeping a view of all sessions knows to refresh', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const before = getSessionRevision()

    await repository.saveSession(createSession())
    const afterSave = getSessionRevision()
    expect(afterSave).toBeGreaterThan(before)

    await repository.deleteSession('project-a', 'session-1')
    // Deletion changes the corpus too, and in the same direction: a reader that missed it would keep
    // answering from a session that is gone.
    expect(getSessionRevision()).toBeGreaterThan(afterSave)
  })

  // The slow-save line can only attribute `writeMs` if the write says where its time went. These five parts
  // are measured around the real calls, so the assertion is about coverage rather than exact numbers: each
  // part is a non-negative integer, and together they never claim more than the caller's own measurement of
  // the whole write.
  it('reports where a session write spent its time', async () => {
    const repository = new SessionRepository(await createStorageRoot())
    const reported: SessionWritePhases[] = []

    const startedAt = Date.now()
    await repository.saveSession(createSession(), (phases) => reported.push(phases))
    const totalMs = Date.now() - startedAt

    expect(reported).toHaveLength(1)
    const [phases] = reported
    for (const part of [
      phases.queueMs,
      phases.materializeMs,
      phases.serializeMs,
      phases.diskWriteMs,
      phases.replaceMs
    ]) {
      expect(Number.isInteger(part)).toBe(true)
      expect(part).toBeGreaterThanOrEqual(0)
    }
    const explained =
      phases.queueMs +
      phases.materializeMs +
      phases.serializeMs +
      phases.diskWriteMs +
      phases.replaceMs
    expect(explained).toBeLessThanOrEqual(totalMs)
    // The parts are a reading, not a second write path: the document the reader gets back is unchanged.
    await expect(repository.loadSession('project-a', 'session-1')).resolves.toMatchObject({
      title: 'Saved conversation'
    })
  })

  // A write that never became durable has no breakdown worth attributing, and reporting one would let a
  // failed save look measured. The callback is therefore only reached on success.
  it('reports no breakdown for a write that never became durable', async () => {
    const failure = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    const repository = new SessionRepository(await createStorageRoot(), {
      renameFile: vi.fn(async () => Promise.reject(failure)),
      wait: vi.fn(async () => undefined)
    })
    const reported: SessionWritePhases[] = []

    await expect(
      repository.saveSession(createSession(), (phases) => reported.push(phases))
    ).rejects.toBe(failure)
    expect(reported).toHaveLength(0)
  })

  // The stall verdict can only name a busy file-system pool for operations that report themselves, and until
  // this the only reporter was the preview acquire path: every slow save therefore answered `inFlight: 0`,
  // which the verdict correctly reads as "nothing of ours was queueing" and then blames something else. These
  // two cases pin the reporting on, and pin it shut again after each step (including a failed one), because a
  // counter that leaks turns the next stall into a false `fs-queue-saturated`.
  it('reports each save step to the shared pool probe and clears it when the step ends', async () => {
    expect(inFlightFsOperationCount()).toBe(0)
    const observed: Array<{ step: string; inFlight: number }> = []
    const root = await createStorageRoot()
    const repository = new SessionRepository(root, {
      renameFile: vi.fn(async (source: string, destination: string) => {
        observed.push({ step: 'rename', inFlight: inFlightFsOperationCount() })
        await rename(source, destination)
      }),
      writeSummaryFile: vi.fn(async (path: string, content: string) => {
        observed.push({ step: 'summary', inFlight: inFlightFsOperationCount() })
        await writeFile(path, content, 'utf8')
      }),
      readSessionFile: vi.fn(async (path: string) => {
        observed.push({ step: 'read', inFlight: inFlightFsOperationCount() })
        return readFile(path, 'utf8')
      })
    })

    await repository.saveSession(createSession())
    // Each step reports exactly its own operation: one in flight, not a depth.
    expect(observed.map((entry) => entry.step)).toEqual(['rename', 'summary'])
    expect(observed.map((entry) => entry.inFlight)).toEqual([1, 1])
    expect(inFlightFsOperationCount()).toBe(0)

    // The authority read reports too, and it is the number the slow-save line's `authorityMs` explains.
    // A cold instance has no write memo, so the summary read is what answers and what reports.
    observed.length = 0
    const coldRepository = new SessionRepository(root, {
      readSessionFile: vi.fn(async (path: string) => {
        observed.push({ step: 'read', inFlight: inFlightFsOperationCount() })
        return readFile(path, 'utf8')
      })
    })
    await expect(coldRepository.loadSaveAuthority('project-a', 'session-1')).resolves.toMatchObject(
      {
        status: 'found',
        source: 'index'
      }
    )
    expect(observed).toEqual([{ step: 'read', inFlight: 1 }])
    expect(inFlightFsOperationCount()).toBe(0)
  })

  it('clears the pool probe when a save step fails', async () => {
    const failure = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    const repository = new SessionRepository(await createStorageRoot(), {
      renameFile: vi.fn(async () => Promise.reject(failure)),
      wait: vi.fn(async () => undefined)
    })

    await expect(repository.saveSession(createSession())).rejects.toBe(failure)
    expect(inFlightFsOperationCount()).toBe(0)
  })
})
