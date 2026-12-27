import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ArtifactVersionFile } from '../../shared/artifact-provenance'
import { serializeStoredReproductionGrade } from '../../shared/reproduction-grade'
import {
  createLinearConversationGraph,
  resolveInheritablePromptContext
} from '../../shared/conversation-graph'
import type { NotebookEnvironmentManifest } from '../../shared/notebook'
import type { PersistedChatSession } from '../../shared/session-persistence'
import { recordSessionReadings } from '../connectors/reading-journal'
import { recordStructureObservation } from '../structure/structure-observation-journal'
import { createProjectDbClient, ensureProjectSchema } from '../projects/prisma-client'
import { NotebookRunRepository } from '../notebook/repository'
import { createPngBytes, createPngInlineSource } from './artifact-test-fixtures'
import {
  ArtifactOwnershipPersistenceRaceError,
  ArtifactProvenanceRepository
} from './provenance-repository'
import { ArtifactRepository } from './repository'
import { sharedLoopHeldWindows } from '../diagnostics/loop-held-windows'

// Capture the provenance diagnostics so the slow-resolve line can be asserted. Nothing else here depends on
// the real logger: it only writes once `initLogger` has run, which this file never does.
const { artifactResolveWarnings } = vi.hoisted(() => ({
  artifactResolveWarnings: [] as { message: string; payload: Record<string, unknown> }[]
}))
vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: () => undefined,
    info: () => undefined,
    warn: (message: string, payload: Record<string, unknown>) => {
      artifactResolveWarnings.push({ message, payload })
    },
    error: () => undefined
  })
}))

let storageRoot: string | undefined
let disconnect: (() => Promise<void>) | undefined

afterEach(async () => {
  await disconnect?.()
  disconnect = undefined

  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true })
    storageRoot = undefined
  }
})

describe('artifact provenance repository', () => {
  it('stores reconstruction cache beside the exact owned immutable Version', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-reconstruction-cache-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const contentStorageKey = 'artifacts/project-1/session-1/.provenance/versions/version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, 'artifact bytes')
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'plot.png',
        filename: 'plot.png'
      }
    })
    await client.artifactVersion.create({
      data: {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'plot.png',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-1',
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        state: 'finalized',
        contentStorageKey,
        evidenceStorageKey:
          'artifacts/project-1/session-1/.provenance/versions/version-1/evidence.json',
        sizeBytes: BigInt(14),
        checksum: 'a'.repeat(64),
        evidenceJson: '{}',
        evidenceChecksum: 'b'.repeat(64)
      }
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }

    await expect(repository.readCodeReconstructionCache(request)).resolves.toBeUndefined()
    await repository.writeCodeReconstructionCache(request, '{"schemaVersion":1}\n')
    await expect(repository.readCodeReconstructionCache(request)).resolves.toBe(
      '{"schemaVersion":1}\n'
    )
    await expect(
      readFile(join(dirname(contentPath), 'code-reconstruction.json'), 'utf8')
    ).resolves.toBe('{"schemaVersion":1}\n')
    await expect(
      repository.readCodeReconstructionCache({ ...request, appSessionId: 'other-session' })
    ).rejects.toThrow('Artifact Version not found')
  })

  it('stores a reproduction grade beside the Version: absent before any check, read back by provenance, named when unreadable', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-reproduction-grade-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const contentStorageKey = 'artifacts/project-1/session-1/.provenance/versions/version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    const evidenceStorageKey =
      'artifacts/project-1/session-1/.provenance/versions/version-1/evidence.json'
    const evidencePath = join(storageRoot, ...evidenceStorageKey.split('/'))
    const evidenceJson = '{}'
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, 'artifact bytes')
    await mkdir(dirname(evidencePath), { recursive: true })
    await writeFile(evidencePath, evidenceJson, 'utf8')
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'plot.png',
        filename: 'plot.png'
      }
    })
    await client.artifactVersion.create({
      data: {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'plot.png',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-1',
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        state: 'finalized',
        contentStorageKey,
        evidenceStorageKey,
        sizeBytes: BigInt(14),
        checksum: 'a'.repeat(64),
        evidenceJson,
        evidenceChecksum: createHash('sha256').update(evidenceJson).digest('hex')
      }
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }
    const gradePath = join(dirname(contentPath), 'reproduction-grade.json')

    // 没定过级：字段缺席（缺席不是通过），也不该弄丢这条记录的其它段。
    const before = await repository.getVersionProvenance(request)
    expect(before.reproduction).toBeUndefined()
    expect(before.descriptor.id).toBe('version-1')

    const serialized = serializeStoredReproductionGrade({
      schemaVersion: 2,
      checkedAt: '2026-12-15T01:23:45.000Z',
      verdict: 'bytes-match',
      grade: 'R1',
      gaps: ['never-re-executed'],
      history: [
        {
          checkedAt: '2026-12-14T09:00:00.000Z',
          verdict: 'bytes-match',
          grade: 'R0',
          gaps: ['record-not-readable']
        }
      ]
    })
    await expect(repository.readReproductionGradeCache(request)).resolves.toBeUndefined()
    await repository.writeReproductionGradeCache(request, serialized)
    await expect(readFile(gradePath, 'utf8')).resolves.toBe(serialized)
    await expect(repository.readReproductionGradeCache(request)).resolves.toBe(serialized)
    const after = await repository.getVersionProvenance(request)
    expect(after.reproduction).toEqual({
      state: 'available',
      schemaVersion: 2,
      checkedAt: '2026-12-15T01:23:45.000Z',
      verdict: 'bytes-match',
      grade: 'R1',
      gaps: ['never-re-executed'],
      history: [
        {
          checkedAt: '2026-12-14T09:00:00.000Z',
          verdict: 'bytes-match',
          grade: 'R0',
          gaps: ['record-not-readable']
        }
      ]
    })

    // 单节读取不该去付这份文件的读：它把该段关着，返回里不带分级。
    expect((await repository.getVersionCore(request)).reproduction).toBeUndefined()

    // 文件在但读不出来：具名 unreadable，而不是当作没定过级。
    await writeFile(gradePath, '{"schemaVersion":1,"grade":"R9"}\n', 'utf8')
    expect((await repository.getVersionProvenance(request)).reproduction).toEqual({
      state: 'unavailable',
      reason: 'unreadable'
    })

    // 写读都按同一条归属规则：别的会话读不到、也写不进这个版本。
    await expect(
      repository.writeReproductionGradeCache({ ...request, appSessionId: 'other-session' }, '{}')
    ).rejects.toThrow('Artifact Version not found')
  })

  it('projects only the columns a content resolve consumes', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-resolve-projection-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const contentStorageKey = 'artifacts/project-1/session-1/.provenance/versions/version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    const contentBytes = Buffer.from('artifact bytes')
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, contentBytes)
    const checksum = createHash('sha256').update(contentBytes).digest('hex')
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'plot.png',
        filename: 'plot.png'
      }
    })
    // The evidence payloads are what a whole-row read drags along (real library: 24.9 KB average for
    // `evidenceJson`, 63.6 KB for `executionSnapshotJson`). They are written here so the row is shaped
    // like a production one — the assertion below is about what the query asks for, not about this test.
    const evidenceJson = JSON.stringify({ filler: 'e'.repeat(2_000) })
    const executionSnapshotJson = JSON.stringify({ filler: 's'.repeat(4_000) })
    await client.artifactVersion.create({
      data: {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'plot.png',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-1',
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        state: 'finalized',
        contentStorageKey,
        evidenceStorageKey:
          'artifacts/project-1/session-1/.provenance/versions/version-1/evidence.json',
        contentType: 'image/png',
        sizeBytes: BigInt(contentBytes.byteLength),
        checksum,
        evidenceJson,
        evidenceChecksum: createHash('sha256').update(evidenceJson).digest('hex'),
        executionSnapshotJson
      }
    })
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    // Seeded after the rows exist so the only captured call is the resolve's own query.
    const findFirst = vi.spyOn(client.artifactVersion, 'findFirst')

    const resolved = await repository.resolveVersionContent({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    })

    expect(resolved).toMatchObject({ path: contentPath, filename: 'plot.png', checksum })
    expect(findFirst).toHaveBeenCalledTimes(1)
    const query = findFirst.mock.calls[0][0]
    // A whole-row read here costs every preview and every reviewer read the evidence/snapshot JSON the
    // caller drops on the next line; `include: { artifact: true }` added the parent row for the same
    // nothing. Pinned as an exact projection so widening it has to be deliberate.
    expect(query?.select).toEqual({
      contentStorageKey: true,
      filename: true,
      contentType: true,
      checksum: true
    })
    expect(query).not.toHaveProperty('include')
  })

  it('removes a stale orphaned staging directory that has no SQLite lifecycle row', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-orphan-staging-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const orphanVersionId = 'orphan-version-1'
    const stagingDirectory = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      '.provenance',
      '.staging',
      'versions',
      orphanVersionId
    )
    await mkdir(stagingDirectory, { recursive: true })
    await writeFile(join(stagingDirectory, 'content'), 'orphaned bytes')
    const staleTime = new Date(Date.now() - 2 * 60 * 60 * 1_000)
    await utimes(stagingDirectory, staleTime, staleTime)

    await expect(
      repository.reconcileSession('project-1', 'session-1', undefined, {
        removeOrphanStaging: true
      })
    ).resolves.toEqual({
      recoveredVersionIds: [],
      quarantinedVersionIds: [],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
    await expect(stat(stagingDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('leaves a fresh rowless staging directory for an in-flight writer', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-live-staging-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const stagingDirectory = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      '.provenance',
      '.staging',
      'versions',
      'in-flight-version'
    )
    await mkdir(stagingDirectory, { recursive: true })
    await writeFile(join(stagingDirectory, 'content'), 'still copying')

    await repository.reconcileSession('project-1', 'session-1', undefined, {
      removeOrphanStaging: true
    })

    await expect(stat(stagingDirectory)).resolves.toBeDefined()
  })

  it('never removes rowless staging during read-triggered reconciliation', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-read-reconcile-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const stagingDirectory = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      '.provenance',
      '.staging',
      'versions',
      'old-but-active-version'
    )
    await mkdir(stagingDirectory, { recursive: true })
    await writeFile(join(stagingDirectory, 'content'), 'long-running copy')
    const staleTime = new Date(Date.now() - 2 * 60 * 60 * 1_000)
    await utimes(stagingDirectory, staleTime, staleTime)

    await repository.reconcileSession('project-1', 'session-1')

    await expect(stat(stagingDirectory)).resolves.toBeDefined()
  })

  it('keeps immutable bytes while same-session same-name saves advance one lineage', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-versions-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })

    const common = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      agentName: 'Codex',
      filename: 'Sin.png',
      contentType: 'image/png',
      titleSnapshot: 'Sine analysis'
    } as const

    await compatibilityRepository.writePendingFile({
      projectName: common.projectId,
      sessionId: common.artifactStorageSessionId,
      runId: common.artifactRunId,
      filename: common.filename,
      mimeType: common.contentType,
      source: createPngInlineSource('version one')
    })
    const first = await repository.createVersion({
      ...common,
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64)
    })

    const replacementFilename = 'SIN.PNG'
    await compatibilityRepository.writePendingFile({
      projectName: common.projectId,
      sessionId: common.artifactStorageSessionId,
      runId: common.artifactRunId,
      filename: replacementFilename,
      mimeType: common.contentType,
      source: createPngInlineSource('version two')
    })
    const second = await repository.createVersion({
      ...common,
      filename: replacementFilename,
      writeOperationId: 'write-2',
      writeRequestChecksum: 'b'.repeat(64)
    })
    const third = await repository.createVersion({
      ...common,
      filename: replacementFilename,
      writeOperationId: 'write-3',
      writeRequestChecksum: 'c'.repeat(64)
    })

    const otherSession = {
      ...common,
      appSessionId: 'session-2',
      artifactStorageSessionId: 'artifact-session-2',
      artifactRunId: 'artifact-run-2'
    }
    await compatibilityRepository.writePendingFile({
      projectName: otherSession.projectId,
      sessionId: otherSession.artifactStorageSessionId,
      runId: otherSession.artifactRunId,
      filename: otherSession.filename,
      mimeType: otherSession.contentType,
      source: createPngInlineSource('version two')
    })
    const separateLineage = await repository.createVersion({
      ...otherSession,
      writeOperationId: 'write-other-session',
      writeRequestChecksum: 'd'.repeat(64)
    })

    expect(first.artifactId).toBe(second.artifactId)
    expect(first.versionId).not.toBe(second.versionId)
    expect(first.versionNumber).toBe(1)
    expect(second.versionNumber).toBe(2)
    expect(third.versionNumber).toBe(3)
    expect(third.checksum).toBe(second.checksum)
    expect(separateLineage.artifactId).not.toBe(first.artifactId)
    expect(separateLineage.versionNumber).toBe(1)
    expect(await readFile(first.path)).toEqual(createPngBytes('version one'))
    expect(await readFile(second.path)).toEqual(createPngBytes('version two'))
    expect(first.name).toBe(common.filename)
    expect(second.name).toBe(replacementFilename)
    await expect(
      repository.resolveVersionContent({
        projectId: common.projectId,
        appSessionId: common.appSessionId,
        artifactId: first.artifactId,
        versionId: first.versionId
      })
    ).resolves.toMatchObject({ path: first.path, filename: common.filename })
    await expect(
      repository.resolveVersionContent({
        projectId: common.projectId,
        appSessionId: 'session-2',
        artifactId: first.artifactId,
        versionId: first.versionId
      })
    ).rejects.toThrow(`Artifact Version not found: ${first.versionId}`)
    const firstRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: first.versionId }
    })
    expect(JSON.parse(firstRow.evidenceJson)).toMatchObject({ agent_name: 'Codex' })

    const versions = await client.artifactVersion.findMany({
      where: { artifactId: first.artifactId },
      orderBy: { versionNumber: 'asc' }
    })
    expect(versions.map((version) => version.versionNumber)).toEqual([1, 2, 3])
    expect(versions.map((version) => version.filename)).toEqual([
      common.filename,
      replacementFilename,
      replacementFilename
    ])
  })

  it('selects the exact pending filename when multiple files share one normalized name', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-exact-filename-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const oldCandidate = await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'old-candidate.png',
      mimeType: 'image/png',
      source: createPngInlineSource('old bytes')
    })
    const exactCandidate = await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'exact-candidate.png',
      mimeType: 'image/png',
      source: createPngInlineSource('exact bytes')
    })
    vi.spyOn(compatibilityRepository, 'listPendingRunFiles').mockResolvedValue([
      { ...oldCandidate, name: 'Sin.png' },
      { ...exactCandidate, name: 'SIN.PNG' }
    ])
    vi.spyOn(compatibilityRepository, 'ensurePendingVersionRouting').mockResolvedValue()

    const version = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      agentName: 'Codex',
      filename: 'SIN.PNG',
      contentType: 'image/png',
      titleSnapshot: 'Sine analysis',
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64)
    })

    expect(await readFile(version.path)).toEqual(createPngBytes('exact bytes'))
  })

  it('rejects ambiguous normalized pending filenames when none exactly matches', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-ambiguous-filename-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const firstCandidate = await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'first-candidate.png',
      mimeType: 'image/png',
      source: createPngInlineSource('first bytes')
    })
    const secondCandidate = await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'second-candidate.png',
      mimeType: 'image/png',
      source: createPngInlineSource('second bytes')
    })
    vi.spyOn(compatibilityRepository, 'listPendingRunFiles').mockResolvedValue([
      { ...firstCandidate, name: 'Sin.png' },
      { ...secondCandidate, name: 'sin.PNG' }
    ])

    await expect(
      repository.createVersion({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactStorageSessionId: 'artifact-session-1',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-frame-1',
        agentFrameId: 'agent-frame-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'runtime-segment-1',
        promptMessageId: 'prompt-1',
        agentName: 'Codex',
        filename: 'SIN.PNG',
        contentType: 'image/png',
        titleSnapshot: 'Sine analysis',
        writeOperationId: 'write-1',
        writeRequestChecksum: 'a'.repeat(64)
      })
    ).rejects.toThrow('Pending artifact filename is ambiguous: SIN.PNG')
    await expect(client.artifactVersion.count()).resolves.toBe(0)
  })

  it('publishes app-generated compatibility bytes and an immutable Version together', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-app-generated-artifact-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })

    const version = await repository.writeAppGeneratedVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      agentName: 'OpenCode',
      filename: 'caffeine.mol',
      content: 'generated molecule bytes',
      contentType: 'chemical/x-mdl-molfile'
    })

    await expect(readFile(version.path, 'utf8')).resolves.toBe('generated molecule bytes')
    await expect(
      repository.listRunVersions({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactRunId: 'artifact-run-1'
      })
    ).resolves.toEqual([expect.objectContaining({ versionId: version.versionId })])
    const row = await client.artifactVersion.findUniqueOrThrow({
      where: { id: version.versionId }
    })
    expect(JSON.parse(row.evidenceJson)).toMatchObject({
      producer: { state: 'unavailable', reason: 'producer-not-supplied' },
      execution_status: { state: 'unavailable', reason: 'producer-not-supplied' }
    })
  })

  it('puts an image Version’s bytes back when a restore writes a new Version', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-binary-restore-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository: new ArtifactRepository(storageRoot)
    })

    const png = createPngBytes('restored-image')
    const generated = await repository.writeAppGeneratedVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      agentName: 'OpenCode',
      filename: 'figure.png',
      content: png.toString('base64'),
      contentType: 'image/png',
      encoding: 'base64'
    })

    // The Version on disk is the image itself — not the base64 text that names it.
    await expect(readFile(generated.path)).resolves.toEqual(png)

    // Run finalization itself is covered by its own cases; this test is about what a restore reads and
    // writes, so the Version is published the way a finished turn would have left it. (A restore of a
    // still-pending Version is refused by design — there is nothing settled to go back to.)
    await client.artifactVersion.updateMany({
      where: { id: generated.versionId },
      data: { state: 'finalized' }
    })
    const restored = await repository.writeUserEditedVersionFromStoredContent({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      sourceVersionId: generated.versionId
    })
    if (restored.state !== 'written') {
      throw new Error(`expected a written Version, got ${restored.state}`)
    }

    // Rollback for an image means these bytes come back unchanged; before this it was refused as `not-text`.
    await expect(readFile(restored.version.path)).resolves.toEqual(png)
    const row = await client.artifactVersion.findUniqueOrThrow({
      where: { id: restored.version.versionId }
    })
    expect(row.contentType).toBe('image/png')
    expect(row.sizeBytes).toBe(BigInt(png.byteLength))
    expect(row.checksum).toBe(createHash('sha256').update(png).digest('hex'))
  })

  it('restores an image Version larger than 8 MB from its stored file, without reading it through the caller', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-large-restore-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository: new ArtifactRepository(storageRoot)
    })

    // 9 MB of payload: over the old 8 MB restore ceiling, which refused this as `too-large`.
    const png = createPngBytes(Buffer.alloc(9 * 1024 * 1024, 0x41))
    const generated = await repository.writeAppGeneratedVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      agentName: 'OpenCode',
      filename: 'large-figure.png',
      content: png.toString('base64'),
      contentType: 'image/png',
      encoding: 'base64'
    })
    await client.artifactVersion.updateMany({
      where: { id: generated.versionId },
      data: { state: 'finalized' }
    })

    const restored = await repository.writeUserEditedVersionFromStoredContent({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      sourceVersionId: generated.versionId
    })
    if (restored.state !== 'written') {
      throw new Error(`expected a written Version, got ${restored.state}`)
    }
    const restoredBytes = await readFile(restored.version.path)
    // Size + Buffer.compare instead of `expect(bytes).toEqual(png)`: Vitest builds a per-byte matcher
    // tree for a 9 MB Buffer, which pushed the fork worker past its 2 GB V8 heap and crashed the whole
    // Scheduled Regression run (`FATAL ERROR: Reached heap limit`, run 51937160755, 2026-12-26; with the
    // old assertion this single test OOMs on its own at --max-old-space-size=2048, with this one it
    // finishes in ~0.3 s at a 31 MB heap). Comparison is linear and allocates nothing per element.
    expect(
      restoredBytes.byteLength === png.byteLength && Buffer.compare(restoredBytes, png) === 0
    ).toBe(true)
    const row = await client.artifactVersion.findUniqueOrThrow({
      where: { id: restored.version.versionId }
    })
    expect(row.sizeBytes).toBe(BigInt(png.byteLength))
    expect(row.checksum).toBe(createHash('sha256').update(png).digest('hex'))
    // 9 MB through base64 → disk → SQLite → restore → sha256 on both sides. On an idle machine this is
    // a couple of seconds; on the Nightly runner under the full 1666-file parallel suite it crossed the
    // global 60 s timeout once (measured 67.7 s, "Test timed out in 60000ms", nothing asserted wrong).
    // The budget names the payload work instead of raising the suite-wide timeout for every test.
  }, 180_000)

  it('resolves finalized native Versions in first-occurrence request order without paths', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-version-descriptors-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository: new ArtifactRepository(storageRoot),
      loadSession: async (projectId, appSessionId) =>
        projectId === 'project-1' && appSessionId === 'branched-session'
          ? {
              id: appSessionId,
              projectId,
              title: 'Branched session',
              cwd: '/workspace',
              status: 'idle',
              messages: [],
              createdAt: 1,
              updatedAt: 1
            }
          : undefined
    })
    const createVersion = async (filename: string, content: string): Promise<ArtifactVersionFile> =>
      repository.writeAppGeneratedVersion({
        projectId: 'project-1',
        appSessionId: 'source-session-1',
        artifactStorageSessionId: 'artifact-session-1',
        artifactRunId: `run-${filename}`,
        rootFrameId: 'root-frame-1',
        agentFrameId: 'agent-frame-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'runtime-segment-1',
        promptMessageId: 'prompt-1',
        filename,
        content,
        contentType: 'text/plain'
      })

    const first = await createVersion('first.txt', 'first bytes')
    const second = await createVersion('second.txt', 'second bytes')
    await client.artifactVersion.updateMany({
      where: { id: { in: [first.versionId, second.versionId] } },
      data: { state: 'finalized' }
    })

    const resolved = await repository.resolveVersionDescriptors({
      projectId: 'project-1',
      appSessionId: 'branched-session',
      versionIds: [second.versionId, 'missing-version', first.versionId, second.versionId]
    })

    expect(resolved).toEqual([
      expect.objectContaining({
        id: second.versionId,
        versionId: second.versionId,
        artifactId: second.artifactId,
        versionNumber: 1,
        projectName: 'project-1',
        sessionId: 'source-session-1',
        name: 'second.txt',
        mimeType: 'text/plain',
        size: Buffer.byteLength('second bytes')
      }),
      expect.objectContaining({
        id: first.versionId,
        versionId: first.versionId,
        artifactId: first.artifactId,
        name: 'first.txt'
      })
    ])
    expect(
      resolved.every((descriptor) => !('path' in descriptor) && !('fileUrl' in descriptor))
    ).toBe(true)
    await expect(
      repository.resolveVersionDescriptors({
        projectId: 'project-2',
        appSessionId: 'branched-session',
        versionIds: [first.versionId]
      })
    ).rejects.toThrow('Session does not belong to the requested Project.')
  })

  it('bounds Version descriptor requests before querying SQLite', async () => {
    const repository = new ArtifactProvenanceRepository({
      storageRoot: '/unused',
      getClient: () => {
        throw new Error('SQLite should not be queried for an oversized request.')
      }
    })

    await expect(
      repository.resolveVersionDescriptors({
        projectId: 'project-1',
        appSessionId: 'session-1',
        versionIds: Array.from({ length: 101 }, (_, index) => `version-${index}`)
      })
    ).rejects.toThrow(/At most 100 Artifact Version ids/)
  })

  it('returns the original Version for an exact write-operation retry without rereading changed pending bytes', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-idempotency-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'sin.png',
      contentType: 'image/png'
    } as const

    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('original bytes')
    })
    const first = await repository.createVersion(request)
    await expect(
      repository.replayVersion({
        projectId: request.projectId,
        appSessionId: request.appSessionId,
        artifactStorageSessionId: request.artifactStorageSessionId,
        artifactRunId: request.artifactRunId,
        writeOperationId: request.writeOperationId,
        filename: request.filename,
        contentType: request.contentType
      })
    ).resolves.toMatchObject({ versionId: first.versionId })
    await expect(
      repository.replayVersion({
        projectId: request.projectId,
        appSessionId: request.appSessionId,
        artifactStorageSessionId: request.artifactStorageSessionId,
        artifactRunId: request.artifactRunId,
        writeOperationId: request.writeOperationId,
        filename: request.filename,
        contentType: 'application/pdf'
      })
    ).rejects.toThrow(/write operation.*different request/i)

    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('changed after delivery')
    })
    const retry = await repository.createVersion(request)

    expect(retry.versionId).toBe(first.versionId)
    expect(retry.versionNumber).toBe(1)
    expect(await readFile(retry.path)).toEqual(createPngBytes('original bytes'))
    expect(await client.artifactVersion.count()).toBe(1)
    await expect(
      repository.createVersion({ ...request, writeRequestChecksum: 'b'.repeat(64) })
    ).rejects.toThrow(/write operation.*different request/i)
    expect(await client.artifactVersion.count()).toBe(1)
  })

  it('keeps a Version in staging when a durable file barrier fails', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-durable-file-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      durability: {
        syncFile: async (path) => {
          if (path.endsWith('evidence.json')) throw new Error('simulated durable file failure')
        },
        syncDirectory: async () => undefined
      }
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-durable-file',
      writeRequestChecksum: 'a'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'sin.png',
      contentType: 'image/png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      mimeType: request.contentType,
      source: createPngInlineSource('durable file failure')
    })

    await expect(repository.createVersion(request)).rejects.toThrow(
      'simulated durable file failure'
    )

    const row = await client.artifactVersion.findUniqueOrThrow({
      where: { writeOperationId: request.writeOperationId }
    })
    expect(row.state).toBe('staging')
    await expect(
      repository.listRunVersions({
        projectId: request.projectId,
        appSessionId: request.appSessionId,
        artifactRunId: request.artifactRunId
      })
    ).resolves.toEqual([])
  })

  it('recovers a renamed staging Version after the parent directory barrier fails', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-durable-directory-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-durable-directory',
      writeRequestChecksum: 'b'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'sin.png',
      contentType: 'image/png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      mimeType: request.contentType,
      source: createPngInlineSource('durable directory failure')
    })
    const interrupted = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      durability: {
        syncFile: async () => undefined,
        syncDirectory: async (path) => {
          if (!path.includes(`${sep}.staging${sep}`)) {
            throw new Error('simulated durable directory failure')
          }
        }
      }
    })

    await expect(interrupted.createVersion(request)).rejects.toThrow(
      'simulated durable directory failure'
    )
    await expect(
      client.artifactVersion.findUniqueOrThrow({
        where: { writeOperationId: request.writeOperationId }
      })
    ).resolves.toMatchObject({ state: 'staging' })

    const recovered = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    await expect(recovered.createVersion(request)).resolves.toMatchObject({ versionNumber: 1 })
    await expect(
      client.artifactVersion.findUniqueOrThrow({
        where: { writeOperationId: request.writeOperationId }
      })
    ).resolves.toMatchObject({ state: 'pending' })
  })

  it('publishes compatibility routing before advancing SQLite from staging to pending', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-routing-order-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-routing-order',
      writeRequestChecksum: '8'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'routing-order.png',
      contentType: 'image/png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      mimeType: request.contentType,
      source: createPngInlineSource('routing order bytes')
    })
    const publish = vi
      .spyOn(compatibilityRepository, 'ensurePendingVersionRouting')
      .mockRejectedValueOnce(new Error('simulated sidecar publication failure'))

    await expect(repository.createVersion(request)).rejects.toThrow(
      'simulated sidecar publication failure'
    )
    await expect(
      client.artifactVersion.findUniqueOrThrow({
        where: { writeOperationId: request.writeOperationId }
      })
    ).resolves.toMatchObject({ state: 'staging' })

    publish.mockRestore()
    await expect(repository.createVersion(request)).resolves.toMatchObject({ versionNumber: 1 })
    await expect(
      client.artifactVersion.findUniqueOrThrow({
        where: { writeOperationId: request.writeOperationId }
      })
    ).resolves.toMatchObject({ state: 'pending' })
  })

  it('rejects new Versions while the origin Session is being deleted', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-deleting-origin-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    await client.fileOriginSession.create({
      data: {
        projectId: 'project-1',
        sessionId: 'session-1',
        state: 'deleting',
        deletionOperationId: 'delete-1'
      }
    })
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'sin.png',
      source: createPngInlineSource('late bytes')
    })

    await expect(
      repository.createVersion({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactStorageSessionId: 'artifact-session-1',
        artifactRunId: 'artifact-run-1',
        writeOperationId: 'write-late',
        writeRequestChecksum: 'a'.repeat(64),
        rootFrameId: 'root-frame-1',
        agentFrameId: 'agent-frame-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'runtime-segment-1',
        promptMessageId: 'prompt-1',
        filename: 'sin.png'
      })
    ).rejects.toThrow(/being deleted/u)
    await expect(client.artifactVersion.count()).resolves.toBe(0)
    await expect(client.artifactLineage.count()).resolves.toBe(0)
  })

  it('recovers an existing staging operation from its immutable copied bytes', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-staging-recovery-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const content = 'copied before crash'
    const contentChecksum = createHash('sha256').update(content).digest('hex')
    const evidenceJson = '{"schema_version":1}'
    const evidenceChecksum = createHash('sha256').update(evidenceJson).digest('hex')
    const versionId = 'version-recovery-1'
    const contentStorageKey =
      'artifacts/project-1/session-1/.provenance/artifact-1/versions/version-recovery-1/content'
    const evidenceStorageKey =
      'artifacts/project-1/session-1/.provenance/artifact-1/versions/version-recovery-1/evidence.json'
    const stagingDirectory = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      '.provenance',
      '.staging',
      'versions',
      versionId
    )
    await mkdir(stagingDirectory, { recursive: true })
    await writeFile(join(stagingDirectory, 'content'), content, 'utf8')
    const pendingDirectory = join(
      storageRoot,
      'artifacts',
      'project-1',
      'artifact-session-1',
      '.pending',
      'artifact-run-1'
    )
    await mkdir(pendingDirectory, { recursive: true })
    await writeFile(join(pendingDirectory, 'sin.png'), content, 'utf8')
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'sin.png',
        filename: 'sin.png'
      }
    })
    const createdAt = new Date('2026-07-27T12:00:00.000Z')
    await client.artifactVersion.create({
      data: {
        id: versionId,
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'sin.png',
        artifactRunId: 'artifact-run-1',
        writeOperationId: 'write-1',
        writeRequestChecksum: 'a'.repeat(64),
        rootFrameId: 'root-frame-1',
        agentFrameId: 'agent-frame-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'runtime-segment-1',
        promptMessageId: 'prompt-1',
        state: 'staging',
        contentStorageKey,
        evidenceStorageKey,
        sizeBytes: BigInt(Buffer.byteLength(content)),
        checksum: contentChecksum,
        evidenceJson,
        evidenceChecksum,
        createdAt
      }
    })
    const corruptVersionId = 'version-recovery-corrupt'
    const corruptStagingDirectory = join(
      storageRoot,
      'artifacts',
      'project-1',
      'session-1',
      '.provenance',
      '.staging',
      'versions',
      corruptVersionId
    )
    await mkdir(corruptStagingDirectory, { recursive: true })
    await writeFile(join(corruptStagingDirectory, 'content'), 'corrupt', 'utf8')
    await client.artifactLineage.create({
      data: {
        id: 'artifact-corrupt',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'corrupt.png',
        filename: 'corrupt.png'
      }
    })
    await client.artifactVersion.create({
      data: {
        id: corruptVersionId,
        artifactId: 'artifact-corrupt',
        versionNumber: 1,
        filename: 'corrupt.png',
        artifactRunId: 'artifact-run-corrupt',
        writeOperationId: 'write-corrupt',
        writeRequestChecksum: 'b'.repeat(64),
        rootFrameId: 'root-frame-1',
        agentFrameId: 'agent-frame-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'runtime-segment-1',
        promptMessageId: 'prompt-1',
        state: 'staging',
        contentStorageKey:
          'artifacts/project-1/session-1/.provenance/artifact-corrupt/versions/version-recovery-corrupt/content',
        evidenceStorageKey:
          'artifacts/project-1/session-1/.provenance/artifact-corrupt/versions/version-recovery-corrupt/evidence.json',
        sizeBytes: BigInt(Buffer.byteLength('expected')),
        checksum: createHash('sha256').update('expected').digest('hex'),
        evidenceJson,
        evidenceChecksum
      }
    })

    await expect(repository.reconcileSession('project-1', 'session-1')).resolves.toEqual({
      recoveredVersionIds: [versionId],
      quarantinedVersionIds: [corruptVersionId],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
    await expect(
      readFile(join(storageRoot, ...contentStorageKey.split('/')), 'utf8')
    ).resolves.toBe(content)
    await expect(
      readFile(join(storageRoot, ...evidenceStorageKey.split('/')), 'utf8')
    ).resolves.toBe(evidenceJson)
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: versionId } })
    ).resolves.toMatchObject({ state: 'pending', createdAt })
    await expect(
      readFile(join(pendingDirectory, '.metadata', 'sin.png.json'), 'utf8').then(JSON.parse)
    ).resolves.toMatchObject({
      artifactId: 'artifact-1',
      versionId,
      versionNumber: 1,
      artifactRunId: 'artifact-run-1',
      checksum: contentChecksum
    })
    await expect(
      client.artifactVersion.findUnique({ where: { id: corruptVersionId } })
    ).resolves.toBeNull()
    await expect(readFile(join(corruptStagingDirectory, 'content'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('validates the declared producer and freezes the branch execution prefix', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-producer-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const notebookRepository = new NotebookRunRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      notebookRepository
    })
    const graph = {
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1'
    }
    const environmentManifest: NotebookEnvironmentManifest = {
      schemaVersion: 1,
      captureKind: 'completed-run',
      capturedAt: '2026-07-27T12:00:00.000Z',
      installedInventory: {
        capturedAt: '2026-07-27T11:59:00.000Z',
        source: 'cache-reused',
        validation: 'full-scan'
      },
      kernelKind: 'python',
      environmentName: 'analysis-python',
      runtimeSource: 'external',
      runtimeVersion: '3.13.2',
      platform: 'darwin',
      architecture: 'arm64',
      inventorySources: ['kernel-native', 'interpreter-native'],
      packages: [
        {
          name: 'numpy',
          version: '2.2.0',
          versionStatus: 'known',
          ecosystem: 'python',
          evidenceSources: ['python-importlib-metadata', 'python-kernel-modules'],
          loadedState: 'loaded'
        }
      ],
      // Persisted manifests from before structured installer evidence contain only these five
      // fields. Artifact saving must project safe defaults instead of calling .map on attempts.
      operationLog: [
        {
          operationId: 'legacy-install-1',
          timestamp: '2026-07-27T11:58:00.000Z',
          operation: 'install',
          packages: ['matplotlib'],
          result: 'success'
        } as unknown as NonNullable<NotebookEnvironmentManifest['operationLog']>[number],
        {
          operationId: 'versioned-install-2',
          timestamp: '2026-07-27T11:59:00.000Z',
          operation: 'install',
          packages: ['numpy'],
          result: 'success',
          attempts: [],
          fallbackUsed: false,
          inventoryRefresh: 'published',
          inventoryRefreshAttempts: [],
          packageChanges: [
            {
              name: 'numpy',
              ecosystem: 'python',
              relationship: 'requested',
              change: 'updated',
              beforeVersion: '2.1.0',
              afterVersion: '2.2.0'
            }
          ]
        }
      ],
      operationLogTruncation: {
        omittedCount: 4,
        earliestRetainedAt: '2026-07-27T11:58:00.000Z'
      },
      complete: true,
      captureStatus: 'complete'
    }
    const environmentManifestChecksum = createHash('sha256')
      .update(`${JSON.stringify(environmentManifest, null, 2)}\n`)
      .digest('hex')
    const baseRun = {
      cellId: 'cell-1',
      source: 'agent' as const,
      kernelKind: 'python' as const,
      status: 'completed' as const,
      startedAt: 1,
      endedAt: 2,
      text: { stdout: '', stderr: '', traceback: '', plain: [] },
      outputs: [],
      artifacts: [],
      workingFiles: [],
      environment: 'analysis-python',
      environmentCapture: {
        state: 'available' as const,
        manifestChecksum: environmentManifestChecksum
      },
      environmentManifest,
      environmentManifestChecksum,
      ...graph
    }
    const inputStorageKey =
      'uploads/project-1/source-session/upload-1/versions/upload-version-1/content'
    const inputContent = 'group\nA\n'
    const inputChecksum = createHash('sha256').update(inputContent).digest('hex')
    const inputPath = join(storageRoot, ...inputStorageKey.split('/'))
    await mkdir(dirname(inputPath), { recursive: true })
    await writeFile(inputPath, inputContent)
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'source-session' }
    })
    await client.uploadFile.create({
      data: {
        id: 'upload-1',
        projectId: 'project-1',
        sessionId: 'source-session',
        filename: 'groups.csv',
        originalFilename: 'groups.csv',
        versions: {
          create: {
            id: 'upload-version-1',
            versionNumber: 1,
            state: 'ready',
            contentStorageKey: inputStorageKey,
            filename: 'groups.csv',
            originalFilename: 'groups.csv',
            contentType: 'text/csv',
            sizeBytes: BigInt(Buffer.byteLength(inputContent)),
            checksum: inputChecksum,
            createdAt: new Date('2026-07-27T11:00:00.000Z')
          }
        }
      }
    })
    const inputFile = {
      inputFileVersionId: 'upload-version-1',
      sourceKind: 'upload-version' as const,
      sourceFileId: 'upload-1',
      sourceVersionNumber: 1,
      sourceCreatedAt: '2026-07-27T11:00:00.000Z',
      sourceProjectId: 'project-1',
      sourceSessionId: 'source-session',
      filename: 'groups.csv',
      contentType: 'text/csv',
      sizeBytes: Buffer.byteLength(inputContent),
      checksum: inputChecksum,
      storageKey: inputStorageKey
    }
    const notebookDocument = await notebookRepository.loadOrCreate({
      projectName: 'project-1',
      sessionId: 'session-1',
      workspaceCwd: '/workspace'
    })
    const producerSourcePath = join(notebookDocument.notebookSessionRoot, 'data', 'sin.png')
    await mkdir(dirname(producerSourcePath), { recursive: true })
    await writeFile(producerSourcePath, createPngBytes('plot bytes'))
    const producerSourceStat = await stat(producerSourcePath)
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-1',
        script: 'x = 1',
        messageBranchId: 'branch-parent',
        promptMessageId: 'prompt-parent',
        inputFiles: [{ ...inputFile, association: 'turn-attached' }]
      }
    })
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-sibling',
        cellId: 'cell-sibling',
        script: 'must_not_leak()',
        messageBranchId: 'branch-sibling',
        promptMessageId: 'prompt-sibling',
        inputFiles: []
      }
    })
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-parent-after-fork',
        cellId: 'cell-parent-after-fork',
        script: 'must_not_leak_from_parent_suffix()',
        messageBranchId: 'branch-parent',
        promptMessageId: 'prompt-parent-after-fork',
        inputFiles: []
      }
    })
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-2',
        cellId: 'cell-2',
        script: 'save_plot()',
        outputs: [
          { type: 'stream' as const, name: 'stdout' as const, text: 'x'.repeat(16_100) },
          { type: 'error' as const, name: 'ValueError', traceback: 'line one\nline two' },
          {
            type: 'display' as const,
            data: { 'text/plain': 'Sine plot', 'image/png': 'QUJD' }
          },
          {
            type: 'json' as const,
            data: [
              { x: 1, y: 2 },
              { x: 3, y: 4 }
            ]
          }
        ],
        workingFiles: [
          {
            path: producerSourcePath,
            relativePath: 'data/sin.png',
            kind: 'other',
            size: producerSourceStat.size,
            mtimeMs: producerSourceStat.mtimeMs,
            createdByRunId: 'notebook-run-2'
          }
        ],
        inputFiles: [{ ...inputFile, association: 'resolver-accessed' }]
      }
    })
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'sin.png',
      source: createPngInlineSource('plot bytes')
    })

    const version = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-1',
      writeRequestChecksum: 'c'.repeat(64),
      ...graph,
      messageBranchAncestry: ['branch-parent', 'branch-1'],
      messageAncestry: ['prompt-parent', 'prompt-1'],
      notebookSessionId: 'session-1',
      producerRunId: 'notebook-run-2',
      sourceFileObservation: {
        path: await realpath(producerSourcePath),
        sizeBytes: producerSourceStat.size,
        mtimeMs: producerSourceStat.mtimeMs
      },
      filename: 'sin.png',
      contentType: 'image/png'
    })
    const row = await client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    const evidence = JSON.parse(row.evidenceJson) as Record<string, unknown>
    const execution = JSON.parse(row.executionSnapshotJson ?? '{}') as {
      producerRunId: string
      producerRunIndex: number
      runs: Array<{ runId: string; script: string }>
      inputFiles: Array<{ inputFileVersionId: string; association: string }>
    }

    expect(row.producerRunId).toBe('notebook-run-2')
    expect(row.producerRunIndex).toBe(3)
    expect(evidence).toMatchObject({
      reproduction_code: 'save_plot()',
      producer: {
        state: 'available',
        notebook_session_id: 'session-1',
        producer_run_id: 'notebook-run-2',
        run_index: 3,
        kernel_kind: 'python'
      },
      execution_status: { state: 'available' },
      environment_status: { state: 'available' },
      environment: {
        capture_kind: 'completed-run',
        environment_name: 'analysis-python',
        kernel_kind: 'python',
        runtime_source: 'external',
        runtime_version: '3.13.2',
        packages: [
          expect.objectContaining({
            name: 'numpy',
            version: '2.2.0',
            loaded_state: 'loaded'
          })
        ],
        op_log: [
          expect.objectContaining({
            operation_id: 'legacy-install-1',
            attempts: [],
            fallback_used: false,
            inventory_refresh: 'published',
            inventory_refresh_attempts: []
          }),
          expect.objectContaining({
            operation_id: 'versioned-install-2',
            package_changes: [
              expect.objectContaining({
                name: 'numpy',
                relationship: 'requested',
                change: 'updated',
                before_version: '2.1.0',
                after_version: '2.2.0'
              })
            ]
          })
        ],
        op_log_truncation: {
          omitted_count: 4,
          earliest_retained_at: '2026-07-27T11:58:00.000Z'
        },
        source_manifest_checksum: environmentManifestChecksum,
        complete: true,
        capture_status: 'complete'
      },
      inputs: [
        {
          ordinal: 0,
          input_file_version_id: 'upload-version-1',
          source_kind: 'upload-version',
          strongest_association: 'resolver-accessed'
        }
      ]
    })
    expect(execution.runs.map((run) => run.runId)).toEqual(['notebook-run-1', 'notebook-run-2'])
    expect(execution).toMatchObject({ producerRunId: 'notebook-run-2', producerRunIndex: 3 })
    expect(execution.inputFiles).toEqual([
      expect.objectContaining({
        inputFileVersionId: 'upload-version-1',
        association: 'resolver-accessed'
      })
    ])
    const executionProjection = await repository.getVersionExecution({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: version.artifactId,
      versionId: version.versionId
    })
    expect(executionProjection.execution?.inputFiles).toEqual([
      expect.objectContaining({
        inputFileVersionId: 'upload-version-1',
        association: 'resolver-accessed',
        availability: { state: 'available' }
      })
    ])
    expect(executionProjection.execution?.inputFiles[0]).not.toHaveProperty('storageKey')
    expect(executionProjection.execution?.runs.at(-1)?.outputs).toEqual([
      expect.objectContaining({ type: 'text', truncated: true }),
      {
        type: 'error',
        name: 'ValueError',
        message: 'ValueError',
        traceback: ['line one', 'line two']
      },
      { type: 'text', text: 'Sine plot' },
      { type: 'omitted-media', mimeType: 'image/png', byteLength: 3 },
      {
        type: 'table',
        columns: ['x', 'y'],
        rowCount: 2,
        previewRows: [
          [1, 2],
          [3, 4]
        ]
      }
    ])
    const evidenceMirrorPath = join(storageRoot, ...row.evidenceStorageKey.split('/'))
    const executionMirrorPath = join(
      storageRoot,
      ...String(row.executionSnapshotStorageKey).split('/')
    )
    await Promise.all([rm(evidenceMirrorPath), rm(executionMirrorPath)])
    await expect(
      repository.getVersionExecution({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toMatchObject({ execution: { producerRunId: 'notebook-run-2' } })
    await expect(stat(evidenceMirrorPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(executionMirrorPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(inputPath)
    await expect(
      repository.getVersionExecution({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toMatchObject({
      execution: {
        inputFiles: [{ availability: { state: 'unavailable', reason: 'input-content-missing' } }]
      }
    })
    await writeFile(inputPath, 'changed bytes')
    await expect(
      repository.getVersionExecution({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toMatchObject({
      execution: {
        inputFiles: [{ availability: { state: 'unavailable', reason: 'input-content-corrupt' } }]
      }
    })
    await expect(
      client.artifactVersionInput.findMany({ where: { artifactVersionId: version.versionId } })
    ).resolves.toEqual([
      expect.objectContaining({
        inputFileVersionId: 'upload-version-1',
        sourceUploadVersionId: 'upload-version-1',
        strongestAssociation: 'resolver-accessed'
      })
    ])
    const lineage = await repository.getLineage({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: version.artifactId
    })
    expect(lineage).toMatchObject({
      artifactId: version.artifactId,
      filename: 'sin.png',
      originSession: { sessionId: 'session-1', state: 'active' },
      versions: [{ versionId: version.versionId, versionNumber: 1 }]
    })
    if (!lineage) throw new Error('Expected Artifact lineage.')
    expect(lineage.versions[0]).not.toHaveProperty('path')
    expect(lineage.versions[0]).not.toHaveProperty('fileUrl')
    await expect(
      repository.getLineage({
        projectId: 'project-1',
        appSessionId: 'different-session',
        artifactId: version.artifactId
      })
    ).resolves.toBeUndefined()
    await expect(
      repository.getLineage({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: 'session-1:message-1:sin.png'
      })
    ).resolves.toBeUndefined()
    await expect(
      repository.getVersionProvenance({
        projectId: 'project-1',
        appSessionId: 'different-session',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).rejects.toThrow(`Artifact Version not found: ${version.versionId}`)

    // An omitted producerRunId never infers a Notebook execution, even when only one run belongs to
    // the active turn. Provenance must distinguish an explicit producer association from a guess.
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-inferred',
      filename: 'inferred.png',
      source: createPngInlineSource('inferred plot bytes')
    })
    const inferred = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-inferred',
      writeOperationId: 'write-inferred',
      writeRequestChecksum: 'd'.repeat(64),
      ...graph,
      messageBranchAncestry: ['branch-parent', 'branch-1'],
      messageAncestry: ['prompt-parent', 'prompt-1'],
      notebookSessionId: 'session-1',
      filename: 'inferred.png',
      contentType: 'image/png'
    })
    const inferredRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: inferred.versionId }
    })
    expect(inferredRow).toMatchObject({ producerRunId: null, producerRunIndex: null })
    expect(JSON.parse(inferredRow.evidenceJson)).toMatchObject({
      producer: { state: 'unavailable', reason: 'producer-not-supplied' },
      execution_status: { state: 'unavailable', reason: 'producer-not-supplied' }
    })

    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-3',
        cellId: 'cell-3',
        script: 'save_another_plot()',
        inputFiles: []
      }
    })
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-ambiguous',
      filename: 'ambiguous.png',
      source: createPngInlineSource('ambiguous plot bytes')
    })
    const ambiguous = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-ambiguous',
      writeOperationId: 'write-ambiguous',
      writeRequestChecksum: 'e'.repeat(64),
      ...graph,
      messageBranchAncestry: ['branch-parent', 'branch-1'],
      messageAncestry: ['prompt-parent', 'prompt-1'],
      notebookSessionId: 'session-1',
      sourceFileObservation: {
        path: join(notebookDocument.notebookSessionRoot, 'data', 'ambiguous.png'),
        sizeBytes: Buffer.byteLength('ambiguous plot bytes'),
        mtimeMs: 1.5
      },
      filename: 'ambiguous.png',
      contentType: 'image/png'
    })
    const ambiguousRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: ambiguous.versionId }
    })
    expect(ambiguousRow).toMatchObject({ producerRunId: null, producerRunIndex: null })
    expect(JSON.parse(ambiguousRow.evidenceJson)).toMatchObject({
      producer: { state: 'unavailable', reason: 'producer-source-unverifiable' },
      execution_status: { state: 'unavailable', reason: 'producer-source-unverifiable' }
    })

    await client.review.createMany({
      data: [
        {
          id: 'review-direct-flagged',
          projectId: 'project-1',
          sessionId: 'session-1',
          turnMessageId: 'prompt-1',
          scope: JSON.stringify({
            turnMessageId: 'prompt-1',
            blocks: [],
            artifactVersionIds: [version.versionId]
          }),
          lifecycle: 'complete',
          outcome: 'flagged',
          reviewerLog: '[]',
          createdAt: new Date('2026-07-27T10:00:00Z'),
          updatedAt: new Date('2026-07-27T10:00:00Z')
        },
        {
          id: 'review-direct-pass',
          projectId: 'project-1',
          sessionId: 'session-1',
          turnMessageId: 'prompt-1',
          scope: JSON.stringify({
            turnMessageId: 'prompt-1',
            blocks: [],
            artifactVersionIds: [version.versionId]
          }),
          lifecycle: 'complete',
          outcome: 'pass',
          reviewerLog: '[]',
          createdAt: new Date('2026-07-27T10:01:00Z'),
          updatedAt: new Date('2026-07-27T10:01:00Z')
        }
      ]
    })
    await client.finding.create({
      data: {
        id: 'finding-direct-pass',
        reviewId: 'review-direct-pass',
        status: 'pass',
        claim: 'Artifact values match the execution output.',
        evidence: 'Recomputed from the immutable Artifact Version.',
        artifactVersionId: version.versionId,
        artifactBindingState: 'scope_validated'
      }
    })
    await expect(
      repository.getVersionProvenance({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toMatchObject({
      descriptor: { versionId: version.versionId },
      evidence: { reproduction_code: 'save_plot()' },
      execution: { producerRunId: 'notebook-run-2' },
      review: {
        state: 'available',
        value: {
          binding: 'version',
          currentDirectAssessment: { id: 'review-direct-pass', outcome: 'pass' },
          latestChainReview: { id: 'review-direct-pass', outcome: 'pass' },
          selectedVersionChecks: [{ artifactBindingState: 'scope_validated' }]
        }
      }
    })

    const invalidExecutionJson = JSON.stringify({
      ...(JSON.parse(row.executionSnapshotJson ?? '{}') as Record<string, unknown>),
      producerRunIndex: 2
    })
    const invalidExecutionChecksum = createHash('sha256').update(invalidExecutionJson).digest('hex')
    const invalidEvidenceJson = JSON.stringify({
      ...(JSON.parse(row.evidenceJson) as Record<string, unknown>),
      execution_snapshot_checksum: invalidExecutionChecksum
    })
    await client.artifactVersion.update({
      where: { id: version.versionId },
      data: {
        executionSnapshotJson: invalidExecutionJson,
        executionSnapshotChecksum: invalidExecutionChecksum,
        evidenceJson: invalidEvidenceJson,
        evidenceChecksum: createHash('sha256').update(invalidEvidenceJson).digest('hex')
      }
    })
    await writeFile(
      join(storageRoot, ...String(row.executionSnapshotStorageKey).split('/')),
      invalidExecutionJson
    )
    await writeFile(join(storageRoot, ...row.evidenceStorageKey.split('/')), invalidEvidenceJson)
    await expect(
      repository.getVersionExecution({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).rejects.toThrow(/execution snapshot metadata mismatch/i)

    const originalExecution = JSON.parse(row.executionSnapshotJson ?? '{}') as Record<
      string,
      unknown
    >
    const originalInputs = originalExecution.inputFiles as Array<Record<string, unknown>>
    const invalidInputExecutionJson = JSON.stringify({
      ...originalExecution,
      inputFiles: [{ ...originalInputs[0], inputFileVersionId: 'forged-upload-version' }]
    })
    const invalidInputExecutionChecksum = createHash('sha256')
      .update(invalidInputExecutionJson)
      .digest('hex')
    const invalidInputEvidenceJson = JSON.stringify({
      ...(JSON.parse(row.evidenceJson) as Record<string, unknown>),
      execution_snapshot_checksum: invalidInputExecutionChecksum
    })
    await client.artifactVersion.update({
      where: { id: version.versionId },
      data: {
        executionSnapshotJson: invalidInputExecutionJson,
        executionSnapshotChecksum: invalidInputExecutionChecksum,
        evidenceJson: invalidInputEvidenceJson,
        evidenceChecksum: createHash('sha256').update(invalidInputEvidenceJson).digest('hex')
      }
    })
    await writeFile(
      join(storageRoot, ...String(row.executionSnapshotStorageKey).split('/')),
      invalidInputExecutionJson
    )
    await writeFile(
      join(storageRoot, ...row.evidenceStorageKey.split('/')),
      invalidInputEvidenceJson
    )
    await expect(
      repository.getVersionExecution({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).rejects.toThrow(/execution snapshot input metadata mismatch/i)
    // A producer run from an earlier turn of the same branch: the turn identities differ, the frame and branch
    // identities do not. It has to be admitted, and the crossing has to be visible in the sealed recipe
    // instead of being inferred from a prompt id that does not match.
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-earlier-turn',
        script: 'y = 2',
        runtimeSegmentId: 'runtime-segment-earlier',
        promptMessageId: 'prompt-earlier'
      }
    })
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'earlier-turn.png',
      source: createPngInlineSource('earlier turn bytes')
    })
    const earlierTurn = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-earlier-turn-producer',
      writeRequestChecksum: 'e'.repeat(64),
      ...graph,
      notebookSessionId: 'session-1',
      producerRunId: 'notebook-run-earlier-turn',
      sourceKind: 'inline',
      filename: 'earlier-turn.png',
      contentType: 'image/png'
    })
    const earlierRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: earlierTurn.versionId }
    })
    expect(earlierRow).toMatchObject({ producerRunId: 'notebook-run-earlier-turn' })
    expect(JSON.parse(earlierRow.evidenceJson)).toMatchObject({
      producer: {
        state: 'available',
        producer_run_id: 'notebook-run-earlier-turn',
        association_method: 'agent-declared-earlier-turn-validated'
      }
    })
    // The crossing is sealed into the recipe a verifier reads, with the identities that differed named.
    const earlierExecution = await repository.getVersionExecution({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: earlierTurn.artifactId,
      versionId: earlierTurn.versionId
    })
    const sealed = JSON.stringify(earlierExecution)
    expect(sealed).toContain('"producerRunEarlierTurn":true')
    expect(sealed).toContain('promptMessageId')
    expect(sealed).toContain('runtimeSegmentId')
  })

  it('does not infer an omitted producer from source mtime alone', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-auto-producer-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const notebookRepository = new NotebookRunRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      notebookRepository
    })
    const graph = {
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1'
    }
    const document = await notebookRepository.loadOrCreate({
      projectName: 'project-1',
      sessionId: 'session-1',
      workspaceCwd: '/workspace'
    })
    const sourcePath = join(document.notebookSessionRoot, 'data', 'sin.png')
    const content = createPngBytes('plot bytes')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, content)
    const sourceStat = await stat(sourcePath)
    const resolvedSourcePath = await realpath(sourcePath)
    const baseRun = {
      cellId: 'cell-1',
      source: 'agent' as const,
      kernelKind: 'python' as const,
      status: 'completed' as const,
      text: { stdout: '', stderr: '', traceback: '', plain: [] },
      outputs: [],
      artifacts: [],
      workingFiles: [],
      inputFiles: [],
      ...graph
    }
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-before',
        script: 'unrelated()',
        startedAt: sourceStat.mtimeMs - 300,
        endedAt: sourceStat.mtimeMs - 200
      }
    })
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...baseRun,
        runId: 'notebook-run-producer',
        cellId: 'cell-producer',
        script: 'save_plot("sin.png")',
        startedAt: sourceStat.mtimeMs - 100,
        endedAt: sourceStat.mtimeMs + 100
      }
    })
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'sin.png',
      source: { kind: 'inline', content: content.toString('base64'), encoding: 'base64' }
    })

    const version = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-auto-producer',
      writeRequestChecksum: 'f'.repeat(64),
      ...graph,
      notebookSessionId: 'session-1',
      sourceFileObservation: {
        path: resolvedSourcePath,
        sizeBytes: sourceStat.size,
        mtimeMs: sourceStat.mtimeMs
      },
      filename: 'sin.png',
      contentType: 'image/png'
    })
    const row = await client.artifactVersion.findUniqueOrThrow({
      where: { id: version.versionId }
    })

    expect(row).toMatchObject({ producerRunId: null, producerRunIndex: null })
    expect(JSON.parse(row.evidenceJson)).toMatchObject({
      producer: {
        state: 'unavailable',
        reason: 'producer-source-unverifiable'
      },
      execution_status: { state: 'unavailable', reason: 'producer-source-unverifiable' }
    })
    await expect(
      repository.replayVersion({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactStorageSessionId: 'artifact-session-1',
        artifactRunId: 'artifact-run-1',
        writeOperationId: 'write-auto-producer',
        filename: 'sin.png',
        contentType: 'image/png'
      })
    ).resolves.toMatchObject({ versionId: version.versionId })
  })

  it('bounds execution evidence while retaining the producer run', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-bounded-execution-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const notebookRepository = new NotebookRunRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      notebookRepository
    })
    const graph = {
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1'
    }
    const document = await notebookRepository.loadOrCreate({
      projectName: 'project-1',
      sessionId: 'session-1',
      workspaceCwd: '/workspace'
    })
    const sourcePath = join(document.notebookSessionRoot, 'data', 'bounded.png')
    const content = createPngBytes('bounded execution')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, content)
    const sourceStat = await stat(sourcePath)
    const producerRunId = 'notebook-run-129'

    for (let index = 0; index < 130; index += 1) {
      const runId = `notebook-run-${index}`
      await notebookRepository.appendRun({
        projectName: 'project-1',
        sessionId: 'session-1',
        run: {
          runId,
          cellId: `cell-${index}`,
          source: 'agent',
          kernelKind: 'python',
          status: 'completed',
          startedAt: sourceStat.mtimeMs - 1_000 + index,
          endedAt: sourceStat.mtimeMs - 999 + index,
          script: index === 129 ? 'save_plot("bounded.png")' : `step(${index})`,
          text: { stdout: '', stderr: '', traceback: '', plain: [] },
          outputs: Array.from({ length: 3 }, (_, outputIndex) => ({
            type: 'stream' as const,
            name: 'stdout' as const,
            text: `run ${index} output ${outputIndex}`
          })),
          artifacts: [],
          workingFiles:
            index === 129
              ? [
                  {
                    path: sourcePath,
                    relativePath: 'data/bounded.png',
                    kind: 'other' as const,
                    size: sourceStat.size,
                    mtimeMs: sourceStat.mtimeMs,
                    createdByRunId: producerRunId
                  }
                ]
              : [],
          inputFiles: [],
          ...graph
        }
      })
    }
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'bounded.png',
      source: { kind: 'inline', content: content.toString('base64'), encoding: 'base64' }
    })

    const version = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-bounded-execution',
      writeRequestChecksum: 'e'.repeat(64),
      ...graph,
      messageBranchAncestry: ['branch-1'],
      messageAncestry: ['prompt-1'],
      notebookSessionId: 'session-1',
      producerRunId,
      sourceFileObservation: {
        path: await realpath(sourcePath),
        sizeBytes: sourceStat.size,
        mtimeMs: sourceStat.mtimeMs
      },
      filename: 'bounded.png',
      contentType: 'image/png'
    })
    const row = await client.artifactVersion.findUniqueOrThrow({
      where: { id: version.versionId }
    })
    const executionJson = row.executionSnapshotJson ?? ''
    const execution = JSON.parse(executionJson) as {
      producerRunId: string
      runs: Array<{ runId: string; outputs: unknown[] }>
      truncation: {
        reason: string
        omittedLeadingRunCount: number
        omittedOutputCount: number
        omittedInputCount: number
      }
    }

    expect(Buffer.byteLength(executionJson, 'utf8')).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(execution.producerRunId).toBe(producerRunId)
    expect(execution.runs).toHaveLength(100)
    expect(execution.runs.at(-1)?.runId).toBe(producerRunId)
    expect(execution.runs.reduce((count, run) => count + run.outputs.length, 0)).toBe(256)
    expect(execution.truncation).toEqual({
      reason: 'payload-limit',
      omittedLeadingRunCount: 0,
      omittedOutputCount: 44,
      omittedInputCount: 0
    })
  })

  it('uses exact observed ownership and scope-validates an inline producer declaration', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-producer-mismatch-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const notebookRepository = new NotebookRunRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      notebookRepository
    })
    const graph = {
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1'
    }
    const document = await notebookRepository.loadOrCreate({
      projectName: 'project-1',
      sessionId: 'session-1',
      workspaceCwd: '/workspace'
    })
    const sourcePath = join(document.notebookSessionRoot, 'data', 'plot.png')
    await mkdir(dirname(sourcePath), { recursive: true })
    await writeFile(sourcePath, createPngBytes('plot bytes'))
    const sourceStat = await stat(sourcePath)
    const commonRun = {
      source: 'agent' as const,
      kernelKind: 'python' as const,
      status: 'completed' as const,
      startedAt: sourceStat.mtimeMs - 100,
      endedAt: sourceStat.mtimeMs + 100,
      text: { stdout: '', stderr: '', traceback: '', plain: [] },
      outputs: [],
      artifacts: [],
      inputFiles: [],
      ...graph
    }
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...commonRun,
        runId: 'notebook-run-owner',
        cellId: 'cell-owner',
        script: 'save_plot()',
        workingFiles: [
          {
            path: sourcePath,
            relativePath: 'data/plot.png',
            kind: 'other',
            size: sourceStat.size,
            mtimeMs: sourceStat.mtimeMs,
            createdByRunId: 'notebook-run-owner'
          }
        ]
      }
    })
    await notebookRepository.appendRun({
      projectName: 'project-1',
      sessionId: 'session-1',
      run: {
        ...commonRun,
        runId: 'notebook-run-wrong',
        cellId: 'cell-wrong',
        script: 'unrelated()',
        workingFiles: []
      }
    })
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'plot.png',
      source: createPngInlineSource('plot bytes')
    })

    const sourceFileObservation = {
      path: await realpath(sourcePath),
      sizeBytes: sourceStat.size,
      mtimeMs: sourceStat.mtimeMs
    }
    const inferred = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-producer-inferred',
      writeRequestChecksum: 'b'.repeat(64),
      ...graph,
      notebookSessionId: 'session-1',
      sourceFileObservation,
      filename: 'plot.png',
      contentType: 'image/png'
    })
    const inferredRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: inferred.versionId }
    })
    expect(inferredRow).toMatchObject({
      producerRunId: 'notebook-run-owner',
      producerRunIndex: 0
    })
    expect(JSON.parse(inferredRow.evidenceJson)).toMatchObject({
      producer: {
        state: 'available',
        producer_run_id: 'notebook-run-owner',
        association_method: 'server-inferred-file-observation'
      }
    })

    await expect(
      repository.createVersion({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactStorageSessionId: 'artifact-session-1',
        artifactRunId: 'artifact-run-1',
        writeOperationId: 'write-producer-mismatch',
        writeRequestChecksum: 'a'.repeat(64),
        ...graph,
        notebookSessionId: 'session-1',
        producerRunId: 'notebook-run-wrong',
        sourceFileObservation,
        filename: 'plot.png',
        contentType: 'image/png'
      })
    ).rejects.toThrow(/producer.*source.*another Notebook run/i)
    await expect(client.artifactVersion.count()).resolves.toBe(1)

    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'spoof.png',
      source: createPngInlineSource('different artifact bytes')
    })
    const spoofedObservation = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-spoofed-source-observation',
      writeRequestChecksum: 'e'.repeat(64),
      ...graph,
      notebookSessionId: 'session-1',
      producerRunId: 'notebook-run-owner',
      sourceFileObservation,
      filename: 'spoof.png',
      contentType: 'image/png'
    })
    const spoofedRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: spoofedObservation.versionId }
    })
    expect(spoofedRow).toMatchObject({ producerRunId: null, producerRunIndex: null })
    expect(JSON.parse(spoofedRow.evidenceJson)).toMatchObject({
      producer: { state: 'unavailable', reason: 'producer-source-unverifiable' }
    })

    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'inline.png',
      source: createPngInlineSource('model supplied bytes')
    })
    const inline = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-inline-producer-declaration',
      writeRequestChecksum: 'd'.repeat(64),
      ...graph,
      notebookSessionId: 'session-1',
      producerRunId: 'notebook-run-owner',
      sourceKind: 'inline',
      filename: 'inline.png',
      contentType: 'image/png'
    })
    const inlineRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: inline.versionId }
    })
    expect(inlineRow).toMatchObject({
      producerRunId: 'notebook-run-owner',
      producerRunIndex: 0
    })
    expect(JSON.parse(inlineRow.evidenceJson)).toMatchObject({
      producer: {
        state: 'available',
        producer_run_id: 'notebook-run-owner',
        association_method: 'agent-declared-and-session-validated'
      },
      execution_status: { state: 'available' }
    })

    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'unobserved-local.png',
      source: createPngInlineSource('unobserved local bytes')
    })
    const unobservedLocal = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-unobserved-local-producer',
      writeRequestChecksum: 'c'.repeat(64),
      ...graph,
      notebookSessionId: 'session-1',
      producerRunId: 'notebook-run-owner',
      sourceKind: 'localPath',
      filename: 'unobserved-local.png',
      contentType: 'image/png'
    })
    const unobservedLocalRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: unobservedLocal.versionId }
    })
    expect(unobservedLocalRow).toMatchObject({ producerRunId: null, producerRunIndex: null })
    expect(JSON.parse(unobservedLocalRow.evidenceJson)).toMatchObject({
      producer: { state: 'unavailable', reason: 'producer-source-unverifiable' },
      execution_status: { state: 'unavailable', reason: 'producer-source-unverifiable' }
    })
  })

  it('retries a Runtime Segment the writer has not delivered, and still refuses one owned by another Frame', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-finalize-segment-race-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const assistant = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, assistant],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const session: PersistedChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Ownership',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, assistant],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      loadSession: async () => session
    })
    const branch = conversationGraph.branches[0]
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: branch.id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id
    }
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'sin.png',
      source: createPngInlineSource('plot bytes')
    })
    const version = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64),
      ...context,
      filename: 'sin.png'
    })
    const finalize = (): Promise<unknown> =>
      repository.finalizeRun({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactRunId: 'artifact-run-1',
        artifactVersionIds: [version.versionId],
        ...context,
        messageId: assistant.id
      })

    // The runtime mints the turn's Segment and the renderer's projection reaches disk asynchronously.
    // A durable graph that predates the adoption carries the Messages without Segment attribution and
    // no Segment row at all — that is the race the caller re-persists its way out of — and it must not
    // be reported as a proof no retry could ever repair.
    const [durableSegment] = conversationGraph.runtimeSegments.splice(
      0,
      conversationGraph.runtimeSegments.length
    )
    for (const message of conversationGraph.messages) {
      delete (message as { runtimeSegmentId?: string }).runtimeSegmentId
    }
    await expect(finalize()).rejects.toBeInstanceOf(ArtifactOwnershipPersistenceRaceError)
    await expect(finalize()).rejects.toMatchObject({
      name: 'ArtifactOwnershipPersistenceRaceError',
      message: expect.stringContaining('Runtime Segment is not durable yet')
    })

    // A Segment that is durable but belongs to a different Agent Frame is a structural mismatch:
    // retrying it never becomes right, so it stays terminal. A second Frame makes that graph valid.
    conversationGraph.frames.push({
      id: 'reviewer-frame',
      parentFrameId: conversationGraph.rootFrameId,
      originMessageId: prompt.id,
      originBindingState: 'validated',
      kind: 'reviewer',
      status: 'completed',
      activeBranchId: 'reviewer-branch',
      createdAt: 3
    })
    conversationGraph.branches.push({
      id: 'reviewer-branch',
      agentFrameId: 'reviewer-frame',
      createdAt: 3,
      updatedAt: 3
    })
    conversationGraph.runtimeSegments.push({
      ...durableSegment!,
      agentFrameId: 'reviewer-frame'
    })
    await expect(finalize()).rejects.toMatchObject({
      name: 'ArtifactFinalizationProofError',
      message: expect.stringContaining('belongs to another Agent Frame')
    })
  })

  it('rejects a renderer-supplied message that the durable Conversation Graph does not own', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-finalize-ownership-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const assistant = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, assistant],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const session: PersistedChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Ownership',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, assistant],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      loadSession: async () => session
    })
    const branch = conversationGraph.branches[0]
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: branch.id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id
    }
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-1',
      filename: 'sin.png',
      source: createPngInlineSource('plot bytes')
    })
    const version = await repository.createVersion({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64),
      ...context,
      filename: 'sin.png'
    })

    await expect(
      repository.finalizeRun({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactRunId: 'artifact-run-1',
        artifactVersionIds: [version.versionId],
        ...context,
        messageId: 'message-forged',
        messageBranchAncestry: [branch.id],
        messageAncestry: [prompt.id, 'message-forged']
      })
    ).rejects.toBeInstanceOf(ArtifactOwnershipPersistenceRaceError)

    const durablePrompt = conversationGraph.messages.find((message) => message.id === prompt.id)!
    durablePrompt.status = 'streaming'
    await expect(
      repository.finalizeRun({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactRunId: 'artifact-run-1',
        artifactVersionIds: [version.versionId],
        ...context,
        messageId: assistant.id
      })
    ).rejects.toMatchObject({ name: 'ArtifactFinalizationProofError' })

    durablePrompt.status = 'complete'
    const durableAssistant = conversationGraph.messages.find(
      (message) => message.id === assistant.id
    )!
    durableAssistant.role = 'user'
    await expect(
      repository.validateFinalizationOwnership({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactRunId: 'artifact-run-1',
        artifactVersionIds: [version.versionId],
        ...context,
        messageId: assistant.id
      })
    ).rejects.toMatchObject({ name: 'ArtifactFinalizationProofError' })

    durableAssistant.role = 'agent'
    durableAssistant.status = 'streaming'
    await expect(
      repository.validateFinalizationOwnership({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactRunId: 'artifact-run-1',
        artifactVersionIds: [version.versionId],
        ...context,
        messageId: assistant.id
      })
    ).resolves.toBeUndefined()

    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({ state: 'pending', messageId: null })
  })

  it('finalizes every same-turn Version to one immutable message owner and replays idempotently', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-finalize-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const assistant = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, assistant],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const session: PersistedChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Finalize',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, assistant],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      loadSession: async () => session
    })
    const common = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0].id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id,
      filename: 'sin.png'
    } as const

    for (const [index, content] of ['first', 'second', 'interrupted'].entries()) {
      await compatibilityRepository.writePendingFile({
        projectName: common.projectId,
        sessionId: common.artifactStorageSessionId,
        runId: common.artifactRunId,
        filename: common.filename,
        source: createPngInlineSource(content)
      })
      await repository.createVersion({
        ...common,
        writeOperationId: `write-${index + 1}`,
        writeRequestChecksum: String(index + 1).repeat(64)
      })
    }
    const interrupted = await client.artifactVersion.findFirstOrThrow({
      where: { artifactRunId: common.artifactRunId, versionNumber: 3 }
    })
    await client.artifactVersion.update({
      where: { id: interrupted.id },
      data: { state: 'staging' }
    })
    const finalizableVersions = await client.artifactVersion.findMany({
      where: { artifactRunId: common.artifactRunId, state: 'pending' },
      orderBy: { versionNumber: 'asc' }
    })

    const finalizeRequest = {
      projectId: common.projectId,
      appSessionId: common.appSessionId,
      artifactRunId: common.artifactRunId,
      artifactVersionIds: finalizableVersions.map((version) => version.id),
      rootFrameId: common.rootFrameId,
      agentFrameId: common.agentFrameId,
      messageBranchId: common.messageBranchId,
      runtimeSegmentId: common.runtimeSegmentId,
      promptMessageId: common.promptMessageId,
      messageId: 'message-1'
    }
    await expect(
      repository.finalizeRun({ ...finalizeRequest, artifactVersionIds: [] })
    ).rejects.toThrow(/Artifact Version ids/i)
    await expect(
      repository.finalizeRun({
        ...finalizeRequest,
        artifactVersionIds: [finalizeRequest.artifactVersionIds[0]]
      })
    ).rejects.toThrow(/omitted from the finalization claim/i)
    await expect(
      repository.finalizeRun({
        ...finalizeRequest,
        artifactVersionIds: [...finalizeRequest.artifactVersionIds, 'version-not-in-run']
      })
    ).rejects.toThrow(/no longer eligible/i)
    const ancestryProbe = await client.artifactVersion.findFirstOrThrow({
      where: { artifactRunId: common.artifactRunId, versionNumber: 1 }
    })
    const forgedExecution = JSON.stringify({
      schemaVersion: 2,
      rootFrameId: common.rootFrameId,
      agentFrameId: common.agentFrameId,
      messageBranchId: common.messageBranchId,
      terminalPromptMessageId: common.promptMessageId,
      producerRunId: 'notebook-run-sibling',
      producerRunIndex: 0,
      createdAt: '2026-07-27T12:00:00.000Z',
      inputFiles: [],
      runs: [
        {
          runId: 'notebook-run-sibling',
          runIndex: 0,
          agentFrameId: common.agentFrameId,
          messageBranchId: 'sibling-branch',
          runtimeSegmentId: common.runtimeSegmentId,
          promptMessageId: 'sibling-prompt',
          kernelKind: 'python',
          script: 'forged_sibling_evidence()',
          status: 'completed',
          startedAt: '2026-07-27T11:59:00.000Z',
          outputs: [],
          inputFileVersionKeys: []
        }
      ]
    })
    const forgedExecutionChecksum = createHash('sha256').update(forgedExecution).digest('hex')
    const forgedEvidence = JSON.stringify({
      producer: {
        state: 'available',
        producer_run_id: 'notebook-run-sibling',
        run_index: 0
      },
      execution_snapshot_checksum: forgedExecutionChecksum
    })
    await client.artifactVersion.update({
      where: { id: ancestryProbe.id },
      data: {
        producerRunId: 'notebook-run-sibling',
        producerRunIndex: 0,
        executionSnapshotJson: forgedExecution,
        executionSnapshotChecksum: forgedExecutionChecksum,
        executionSnapshotSchemaVersion: 2,
        evidenceJson: forgedEvidence,
        evidenceChecksum: createHash('sha256').update(forgedEvidence).digest('hex')
      }
    })
    await expect(repository.finalizeRun(finalizeRequest)).rejects.toThrow(
      /durable Branch ancestry/i
    )
    await client.artifactVersion.update({
      where: { id: ancestryProbe.id },
      data: {
        producerRunId: ancestryProbe.producerRunId,
        producerRunIndex: ancestryProbe.producerRunIndex,
        executionSnapshotJson: ancestryProbe.executionSnapshotJson,
        executionSnapshotChecksum: ancestryProbe.executionSnapshotChecksum,
        executionSnapshotSchemaVersion: ancestryProbe.executionSnapshotSchemaVersion,
        evidenceJson: ancestryProbe.evidenceJson,
        evidenceChecksum: ancestryProbe.evidenceChecksum
      }
    })
    const finalized = await repository.finalizeRun(finalizeRequest)
    const replayed = await repository.finalizeRun(finalizeRequest)

    expect(finalized.map((version) => version.versionNumber)).toEqual([1, 2])
    expect(replayed.map((version) => version.versionId)).toEqual(
      finalized.map((version) => version.versionId)
    )
    expect(
      await client.artifactVersion.count({
        where: { state: 'finalized', messageId: 'message-1' }
      })
    ).toBe(2)
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: interrupted.id } })
    ).resolves.toMatchObject({ state: 'staging', messageId: null })

    await expect(
      repository.finalizeRun({ ...finalizeRequest, messageId: 'message-2' })
    ).rejects.toBeInstanceOf(ArtifactOwnershipPersistenceRaceError)
    await expect(
      repository.finalizeRun({
        ...finalizeRequest,
        messageBranchAncestry: ['branch-other'],
        messageAncestry: ['prompt-1', 'message-1']
      })
    ).resolves.toHaveLength(2)
  })

  it('replays the compatibility-marker crash window only with durable Branch ownership', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-marker-recovery-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const message = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, message],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0].id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id
    }
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-crash',
      writeOperationId: 'write-crash',
      writeRequestChecksum: 'd'.repeat(64),
      ...context,
      filename: 'crash.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('crash-window')
    })
    const version = await repository.createVersion(request)
    // Simulate process exit after compatibility finalize wrote its marker/moved bytes but before the
    // Provenance transaction advanced pending -> finalized.
    await compatibilityRepository.finalizeRunArtifacts({
      projectName: request.projectId,
      sourceSessionId: request.artifactStorageSessionId,
      sessionId: request.appSessionId,
      runId: request.artifactRunId,
      messageId: 'message-1',
      provenanceContext: context
    })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({ state: 'pending', messageId: null })
    await expect(
      compatibilityRepository.findRunFinalizationMarker(request.projectId, request.artifactRunId)
    ).resolves.toMatchObject({
      sourceSessionId: request.artifactStorageSessionId,
      sessionId: request.appSessionId,
      messageId: 'message-1',
      provenanceContext: context
    })

    const session: PersistedChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Recovery',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, message],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }

    const wrongBranchSession: PersistedChatSession = {
      ...session,
      conversationGraph: {
        ...session.conversationGraph!,
        branches: session.conversationGraph!.branches.map((branch) => ({
          ...branch,
          headMessageId: prompt.id
        }))
      }
    }
    await expect(
      repository.reconcileSession('project-1', 'session-1', wrongBranchSession)
    ).resolves.toMatchObject({ recoveredVersionIds: [] })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({ state: 'pending', messageId: null })

    await expect(
      repository.reconcileSession('project-1', 'session-1', session)
    ).resolves.toMatchObject({ recoveredVersionIds: expect.arrayContaining([version.versionId]) })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({ state: 'finalized', messageId: 'message-1' })
  })

  it('recovers a prepared run only to its unique durable turn message', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-intent-recovery-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const message = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      // Renderer lifecycle persistence may lag the provider stop that prepared the durable handoff.
      status: 'streaming' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, message],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0].id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id
    }
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-before-renderer-finalize',
      writeOperationId: 'write-before-renderer-finalize',
      writeRequestChecksum: 'e'.repeat(64),
      ...context,
      filename: 'prepared.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('prepared-window')
    })
    const version = await repository.createVersion(request)
    const session: PersistedChatSession = {
      id: request.appSessionId,
      projectId: request.projectId,
      title: 'Prepared recovery',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, message],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }

    // A streaming node plus pending Version alone does not prove that the runtime ended the turn and
    // chose to publish it; a crash before the prepared witness must remain pending.
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, session)
    ).resolves.toMatchObject({ recoveredVersionIds: [], recoveredMessageArtifacts: [] })

    // Simulate exit after the runtime durably prepared the handoff but before the renderer finalized it.
    // The witness proves turn termination; the renderer-owned message status is allowed to lag.
    await compatibilityRepository.prepareRunFinalization({
      projectName: request.projectId,
      sourceSessionId: request.artifactStorageSessionId,
      sessionId: request.appSessionId,
      runId: request.artifactRunId,
      provenanceContext: context
    })
    const sessionWithoutTerminalMessage: PersistedChatSession = {
      ...session,
      messages: [prompt],
      conversationGraph: {
        ...session.conversationGraph!,
        branches: session.conversationGraph!.branches.map((branch) => ({
          ...branch,
          headMessageId: prompt.id
        })),
        messages: session.conversationGraph!.messages.slice(0, 1)
      }
    }
    await expect(
      repository.reconcileSession(
        request.projectId,
        request.appSessionId,
        sessionWithoutTerminalMessage
      )
    ).resolves.toMatchObject({ recoveredVersionIds: [], recoveredMessageArtifacts: [] })

    const wrongBranchSession: PersistedChatSession = {
      ...session,
      conversationGraph: {
        ...session.conversationGraph!,
        branches: [
          {
            ...session.conversationGraph!.branches[0],
            headMessageId: prompt.id
          },
          {
            id: 'branch-other',
            agentFrameId: context.agentFrameId,
            headMessageId: message.id,
            createdAt: 1,
            updatedAt: 2
          }
        ],
        messages: session.conversationGraph!.messages.map((node) =>
          node.id === message.id ? { ...node, introducedOnBranchId: 'branch-other' } : node
        )
      }
    }
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, wrongBranchSession)
    ).resolves.toMatchObject({ recoveredVersionIds: [], recoveredMessageArtifacts: [] })

    const ambiguousMessage = {
      ...message,
      id: 'message-ambiguous',
      content: 'later agent output',
      createdAt: 3,
      updatedAt: 3
    }
    const ambiguousSession: PersistedChatSession = {
      ...session,
      messages: [prompt, message, ambiguousMessage],
      conversationGraph: {
        ...session.conversationGraph!,
        branches: session.conversationGraph!.branches.map((branch) => ({
          ...branch,
          headMessageId: ambiguousMessage.id,
          updatedAt: 3
        })),
        messages: [
          ...session.conversationGraph!.messages,
          {
            ...ambiguousMessage,
            agentFrameId: context.agentFrameId,
            introducedOnBranchId: context.messageBranchId,
            parentMessageId: message.id,
            runtimeSegmentId: context.runtimeSegmentId
          }
        ]
      }
    }
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, ambiguousSession)
    ).resolves.toMatchObject({
      recoveredVersionIds: [],
      recoveredMessageArtifacts: [],
      // The refusal is named: an ambiguous turn must be readable as a decision, not as silence.
      finalizationSkipCounts: { 'ambiguous-turn-message': 1 }
    })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({ state: 'pending', messageId: null })

    const recovered = await repository.reconcileSession(
      request.projectId,
      request.appSessionId,
      session
    )
    expect(recovered).toMatchObject({
      recoveredVersionIds: expect.arrayContaining([version.versionId]),
      recoveredMessageArtifacts: [
        {
          messageId: message.id,
          artifacts: [
            expect.objectContaining({
              id: version.versionId,
              versionId: version.versionId,
              artifactId: version.artifactId
            })
          ]
        }
      ]
    })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({ state: 'finalized', messageId: message.id })
    await expect(
      compatibilityRepository.findRunFinalizationMarker(request.projectId, request.artifactRunId)
    ).resolves.toMatchObject({ messageId: message.id, provenanceContext: context })

    // A failed Session JSON save retries the attachment even though SQLite is already finalized.
    const attachmentRetry = await repository.reconcileSession(
      request.projectId,
      request.appSessionId,
      session
    )
    expect(attachmentRetry).toMatchObject({
      recoveredVersionIds: [],
      recoveredMessageArtifacts: [
        {
          messageId: message.id,
          artifacts: [expect.objectContaining({ id: version.versionId })]
        }
      ]
    })

    const messageLinkedSession: PersistedChatSession = {
      ...session,
      messages: session.messages.map((item) =>
        item.id === message.id ? { ...item, artifactIds: [version.versionId] } : item
      ),
      conversationGraph: {
        ...session.conversationGraph!,
        messages: session.conversationGraph!.messages.map((item) =>
          item.id === message.id ? { ...item, artifactIds: [version.versionId] } : item
        )
      }
    }
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, messageLinkedSession)
    ).resolves.toMatchObject({
      recoveredVersionIds: [],
      recoveredMessageArtifacts: [
        { messageId: message.id, artifacts: [expect.objectContaining({ id: version.versionId })] }
      ]
    })

    const linkedSession: PersistedChatSession = {
      ...messageLinkedSession,
      artifacts: [
        {
          id: version.versionId,
          artifactId: version.artifactId,
          versionId: version.versionId,
          versionNumber: version.versionNumber,
          kind: 'managed-file',
          path: version.path,
          fileUrl: version.fileUrl,
          name: version.name,
          mimeType: version.mimeType,
          size: version.size,
          mtimeMs: version.mtimeMs,
          sha256: version.checksum
        }
      ]
    }
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, linkedSession)
    ).resolves.toMatchObject({ recoveredVersionIds: [], recoveredMessageArtifacts: [] })
  })

  it('fills in the reason for a Version named before the reason was recorded', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-reason-backfill-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'out.txt',
        filename: 'out.txt'
      }
    })
    // Two Versions named `unpublished` back when there was nowhere to record why: one run left a
    // publication intent behind, the other never wrote one.
    for (const [index, [id, runId]] of (
      [
        ['version-with-intent', 'artifact-run-with-intent'],
        ['version-no-intent', 'artifact-run-no-intent']
      ] as const
    ).entries()) {
      await client.artifactVersion.create({
        data: {
          id,
          artifactId: 'artifact-1',
          versionNumber: index + 1,
          filename: 'out.txt',
          artifactRunId: runId,
          rootFrameId: 'root-1',
          agentFrameId: 'agent-1',
          messageBranchId: 'branch-1',
          runtimeSegmentId: 'runtime-1',
          promptMessageId: 'prompt-1',
          state: 'unpublished',
          contentStorageKey: `artifacts/${id}/content`,
          evidenceStorageKey: `artifacts/${id}/evidence.json`,
          sizeBytes: 3n,
          checksum: 'a'.repeat(64),
          evidenceJson: '{}',
          evidenceChecksum: 'b'.repeat(64)
        }
      })
    }
    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 1
    })
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0]!.id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0]!.id,
      promptMessageId: prompt.id
    }
    await compatibilityRepository.writePendingFile({
      projectName: 'project-1',
      sessionId: 'artifact-session-1',
      runId: 'artifact-run-with-intent',
      filename: 'out.txt',
      source: createPngInlineSource('intent, but no unique turn message')
    })
    await compatibilityRepository.prepareRunFinalization({
      projectName: 'project-1',
      sourceSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'artifact-run-with-intent',
      provenanceContext: context
    })
    const session = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Backfill',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt],
      conversationGraph,
      createdAt: 1,
      updatedAt: 1
    } as unknown as PersistedChatSession

    // A live process does not touch it, and the startup pass fills it from the evidence, not a guess.
    await repository.reconcileSession('project-1', 'session-1', session)
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: 'version-with-intent' } })
    ).resolves.toMatchObject({ stateReason: null })

    await repository.reconcileSession('project-1', 'session-1', session, {
      markUnpublishedRuns: true
    })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: 'version-with-intent' } })
    ).resolves.toMatchObject({ stateReason: 'ambiguous-turn-message' })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: 'version-no-intent' } })
    ).resolves.toMatchObject({ stateReason: 'no-publication-intent' })
  })

  it('names a run whose durable turn message is ambiguous, once a startup pass owns the decision', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-ambiguous-naming-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const message = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const ambiguousMessage = {
      ...message,
      id: 'message-ambiguous',
      content: 'later agent output',
      createdAt: 3,
      updatedAt: 3
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, message],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0].id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id
    }
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-ambiguous',
      writeOperationId: 'write-ambiguous',
      writeRequestChecksum: 'a'.repeat(64),
      ...context,
      filename: 'ambiguous.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('ambiguous turn bytes')
    })
    const version = await repository.createVersion(request)
    // The runtime durably prepared the handoff, but without a terminal message: the intent cannot name one.
    await compatibilityRepository.prepareRunFinalization({
      projectName: request.projectId,
      sourceSessionId: request.artifactStorageSessionId,
      sessionId: request.appSessionId,
      runId: request.artifactRunId,
      provenanceContext: context
    })
    const session: PersistedChatSession = {
      id: request.appSessionId,
      projectId: request.projectId,
      title: 'Ambiguous turn',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, message, ambiguousMessage],
      conversationGraph: {
        ...conversationGraph,
        branches: conversationGraph.branches.map((branch) => ({
          ...branch,
          headMessageId: ambiguousMessage.id,
          updatedAt: 3
        })),
        messages: [
          ...conversationGraph.messages,
          {
            ...ambiguousMessage,
            agentFrameId: context.agentFrameId,
            introducedOnBranchId: context.messageBranchId,
            parentMessageId: message.id,
            runtimeSegmentId: context.runtimeSegmentId
          }
        ]
      },
      createdAt: 1,
      updatedAt: 3
    }

    // A live process only reports the refusal: guessing which of the two agent messages owns the run is
    // exactly what the proof refuses to do.
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, session)
    ).resolves.toMatchObject({
      finalizationSkipCounts: { 'ambiguous-turn-message': 1 },
      unpublishedVersionIds: []
    })

    // Startup owns the naming, because nothing later can change that verdict. The row and its bytes stay.
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, session, {
        markUnpublishedRuns: true
      })
    ).resolves.toMatchObject({ unpublishedVersionIds: [version.versionId] })
    const named = await client.artifactVersion.findUniqueOrThrow({
      where: { id: version.versionId }
    })
    expect(named).toMatchObject({ state: 'unpublished', messageId: null })
    expect(await readFile(join(storageRoot, named.contentStorageKey))).toHaveLength(
      Number(named.sizeBytes)
    )
  })

  it('names a run whose publication intent was never written, and only at startup', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-unpublished-run-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'draw',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const message = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'done',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, message],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const context = {
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0].id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id
    }
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-never-prepared',
      writeOperationId: 'write-never-prepared',
      writeRequestChecksum: 'f'.repeat(64),
      ...context,
      filename: 'produced.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('produced but never published')
    })
    const version = await repository.createVersion(request)
    const session: PersistedChatSession = {
      id: request.appSessionId,
      projectId: request.projectId,
      title: 'Unpublished run',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, message],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }

    // Inside a live process a closing turn can still write its intent, so nothing is named.
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, session)
    ).resolves.toMatchObject({ unpublishedVersionIds: [], recoveredVersionIds: [] })
    await expect(
      client.artifactVersion.findUniqueOrThrow({
        where: { id: version.versionId },
        select: { state: true }
      })
    ).resolves.toMatchObject({ state: 'pending' })

    // At the startup boundary the run can never publish: name the outcome, keep the row and its bytes.
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, session, {
        markUnpublishedRuns: true
      })
    ).resolves.toMatchObject({
      unpublishedVersionIds: [version.versionId],
      unpublishedRunIds: [request.artifactRunId]
    })
    const named = await client.artifactVersion.findUniqueOrThrow({
      where: { id: version.versionId }
    })
    expect(named).toMatchObject({ state: 'unpublished', messageId: null })
    expect(await readFile(join(storageRoot, named.contentStorageKey))).toHaveLength(
      Number(named.sizeBytes)
    )

    // Idempotent: a second startup pass finds nothing left to name.
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId, session, {
        markUnpublishedRuns: true
      })
    ).resolves.toMatchObject({ unpublishedVersionIds: [] })
  })

  it('withholds saved Review conclusions when an active source Session cannot be loaded', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-active-review-unavailable-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      loadSession: async () => {
        throw new Error('Session JSON is temporarily unreadable.')
      }
    })
    const common = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'sin.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: common.projectId,
      sessionId: common.artifactStorageSessionId,
      runId: common.artifactRunId,
      filename: common.filename,
      source: createPngInlineSource('reviewed bytes')
    })
    const version = await repository.createVersion({
      ...common,
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64)
    })
    await client.review.create({
      data: {
        id: 'review-1',
        projectId: common.projectId,
        sessionId: common.appSessionId,
        turnMessageId: common.promptMessageId,
        scope: JSON.stringify({
          turnMessageId: common.promptMessageId,
          blocks: [],
          artifactVersionIds: [version.versionId]
        }),
        lifecycle: 'complete',
        outcome: 'pass',
        reviewerLog: '[]'
      }
    })

    await expect(
      repository.getVersionReview({
        projectId: common.projectId,
        appSessionId: common.appSessionId,
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toEqual({
      review: { state: 'unavailable', reason: 'source-session-unavailable' }
    })

    await client.fileOriginSession.update({
      where: {
        projectId_sessionId: {
          projectId: common.projectId,
          sessionId: common.appSessionId
        }
      },
      data: { state: 'deleted', deletedAt: new Date() }
    })
    await expect(
      repository.getVersionReview({
        projectId: common.projectId,
        appSessionId: common.appSessionId,
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toMatchObject({
      review: {
        state: 'available',
        value: { currentDirectAssessment: { id: 'review-1', outcome: 'pass' } }
      }
    })
  })

  it('serializes concurrent Unicode case-folded writes into one monotonic lineage', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-concurrent-'))
    const client = createProjectDbClient(storageRoot)
    const secondClient = createProjectDbClient(storageRoot)
    disconnect = async () => {
      await Promise.all([client.$disconnect(), secondClient.$disconnect()])
    }
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const competingRepository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(secondClient),
      compatibilityRepository
    })
    const common = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1'
    } as const
    for (const filename of ['Straße.png', 'STRASSE.PNG']) {
      await compatibilityRepository.writePendingFile({
        projectName: common.projectId,
        sessionId: common.artifactStorageSessionId,
        runId: common.artifactRunId,
        filename,
        // A case-insensitive filesystem exposes one compatibility path for this folded identity.
        // Keep the bytes identical so this test isolates lineage serialization from routing conflict.
        source: createPngInlineSource('shared-case-folded-content')
      })
    }

    const versions = await Promise.all(
      ['Straße.png', 'STRASSE.PNG'].map((filename, index) =>
        (index === 0 ? repository : competingRepository).createVersion({
          ...common,
          filename,
          writeOperationId: `write-${index + 1}`,
          writeRequestChecksum: String(index + 1).repeat(64)
        })
      )
    )

    expect(new Set(versions.map((version) => version.artifactId)).size).toBe(1)
    expect(
      versions.map((version) => version.versionNumber).sort((left, right) => left - right)
    ).toEqual([1, 2])
  })

  it('keeps evidence readable when immutable content bytes are missing', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-missing-content-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'sin.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('plot bytes')
    })
    const version = await repository.createVersion(request)
    const versionRow = await client.artifactVersion.findUniqueOrThrow({
      where: { id: version.versionId }
    })
    await rm(version.path)
    await rm(join(storageRoot, ...versionRow.evidenceStorageKey.split('/')))

    await expect(
      repository.getVersionProvenance({
        projectId: request.projectId,
        appSessionId: request.appSessionId,
        artifactId: version.artifactId,
        versionId: version.versionId
      })
    ).resolves.toMatchObject({
      descriptor: { versionId: version.versionId },
      contentStatus: { state: 'unavailable', reason: 'missing' },
      evidence: { checksum: version.checksum }
    })
    await expect(
      readFile(join(storageRoot, ...versionRow.evidenceStorageKey.split('/')), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reconstructs a missing finalized SQLite Version only from exact Message-snapshot ownership', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-row-recovery-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const prompt = {
      id: 'prompt-1',
      role: 'user' as const,
      content: 'recover',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const assistant = {
      id: 'message-1',
      role: 'agent' as const,
      content: 'saved recover.png',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [prompt, assistant],
      frameworkId: 'codex',
      createdAt: 1,
      updatedAt: 2
    })
    const session: PersistedChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Recovery',
      cwd: '/workspace',
      status: 'idle',
      messages: [prompt, assistant],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      loadSession: async () => session
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-recover-1',
      writeRequestChecksum: 'c'.repeat(64),
      rootFrameId: conversationGraph.rootFrameId,
      agentFrameId: conversationGraph.activeFrameId,
      messageBranchId: conversationGraph.branches[0].id,
      runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
      promptMessageId: prompt.id,
      filename: 'recover.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('recoverable bytes')
    })
    const version = await repository.createVersion(request)
    await repository.finalizeRun({
      projectId: request.projectId,
      appSessionId: request.appSessionId,
      artifactRunId: request.artifactRunId,
      artifactVersionIds: [version.versionId],
      rootFrameId: request.rootFrameId,
      agentFrameId: request.agentFrameId,
      messageBranchId: request.messageBranchId,
      runtimeSegmentId: request.runtimeSegmentId,
      promptMessageId: request.promptMessageId,
      messageId: 'message-1'
    })
    await compatibilityRepository.finalizeRunArtifacts({
      projectName: request.projectId,
      sessionId: request.appSessionId,
      sourceSessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      messageId: 'message-1'
    })
    const snapshotId = 'snapshot-recovery-1'
    const snapshotStorageKey =
      'artifacts/project-1/session-1/.provenance/message-snapshots/snapshot-recovery-1.json'
    const snapshot = {
      schemaVersion: 3,
      snapshotId,
      rootFrameId: request.rootFrameId,
      agentFrameId: request.agentFrameId,
      messageBranchId: request.messageBranchId,
      terminalMessageId: 'message-1',
      createdAt: '2026-07-27T00:00:00.000Z',
      messages: [
        {
          id: 'message-1',
          role: 'agent',
          content: 'saved recover.png',
          createdAt: 1,
          artifacts: [{ versionId: version.versionId, name: request.filename }]
        }
      ],
      activities: [],
      activityGroups: []
    }
    const serializedSnapshot = JSON.stringify(snapshot)
    await mkdir(dirname(join(storageRoot, ...snapshotStorageKey.split('/'))), { recursive: true })
    await writeFile(join(storageRoot, ...snapshotStorageKey.split('/')), serializedSnapshot, 'utf8')
    await client.artifactMessageSnapshot.create({
      data: {
        id: snapshotId,
        projectId: request.projectId,
        sessionId: request.appSessionId,
        rootFrameId: request.rootFrameId,
        agentFrameId: request.agentFrameId,
        messageBranchId: request.messageBranchId,
        terminalMessageId: 'message-1',
        state: 'ready',
        storageKey: snapshotStorageKey,
        checksum: createHash('sha256').update(serializedSnapshot).digest('hex'),
        messageCount: 1
      }
    })
    await client.artifactVersion.update({
      where: { id: version.versionId },
      data: { messageSnapshotId: snapshotId }
    })
    await client.artifactVersion.delete({ where: { id: version.versionId } })

    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId)
    ).resolves.toEqual({
      recoveredVersionIds: [version.versionId],
      quarantinedVersionIds: [],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({
      state: 'finalized',
      messageId: 'message-1',
      messageSnapshotId: snapshotId,
      writeOperationId: null,
      writeRequestChecksum: null
    })
  })

  it('reconstructs an unindexed pending Version only from its exact compatibility routing sidecar', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-pending-recovery-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-pending-recover-1',
      writeRequestChecksum: 'e'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'pending-recover.png',
      contentType: 'image/png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      mimeType: request.contentType,
      source: createPngInlineSource('pending recoverable bytes')
    })
    const version = await repository.createVersion(request)
    const metadataPath = join(
      storageRoot,
      'artifacts',
      request.projectId,
      request.artifactStorageSessionId,
      '.pending',
      request.artifactRunId,
      '.metadata',
      `${encodeURIComponent(request.filename)}.json`
    )
    await expect(readFile(metadataPath, 'utf8').then(JSON.parse)).resolves.toMatchObject({
      artifactId: version.artifactId,
      versionId: version.versionId,
      versionNumber: 1,
      artifactRunId: request.artifactRunId,
      checksum: version.checksum,
      mimeType: request.contentType
    })
    await client.artifactVersion.delete({ where: { id: version.versionId } })

    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId)
    ).resolves.toEqual({
      recoveredVersionIds: [version.versionId],
      quarantinedVersionIds: [],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
    await expect(
      client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
    ).resolves.toMatchObject({
      state: 'pending',
      artifactRunId: request.artifactRunId,
      messageId: null,
      messageSnapshotId: null
    })
  })

  it('defers orphan recovery instead of quarantining when an unrelated sidecar is unreadable', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-incomplete-route-scan-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-incomplete-route-scan-1',
      writeRequestChecksum: '9'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'recover-later.png',
      contentType: 'image/png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      mimeType: request.contentType,
      source: createPngInlineSource('recover after scan repair')
    })
    const version = await repository.createVersion(request)
    await client.artifactVersion.delete({ where: { id: version.versionId } })

    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: 'artifact-session-corrupt',
      runId: 'artifact-run-corrupt',
      filename: 'unrelated.txt',
      mimeType: 'text/plain',
      source: { kind: 'inline', content: 'unrelated', encoding: 'utf8' }
    })
    const corruptMetadataPath = join(
      storageRoot,
      'artifacts',
      request.projectId,
      'artifact-session-corrupt',
      '.pending',
      'artifact-run-corrupt',
      '.metadata',
      `${encodeURIComponent('unrelated.txt')}.json`
    )
    await writeFile(corruptMetadataPath, '{ not-json', 'utf8')

    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId)
    ).resolves.toEqual({
      recoveredVersionIds: [],
      quarantinedVersionIds: [],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
    await expect(readFile(version.path)).resolves.toBeTruthy()
    await expect(
      client.artifactVersion.findUnique({ where: { id: version.versionId } })
    ).resolves.toBeNull()

    await rm(corruptMetadataPath)
    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId)
    ).resolves.toEqual({
      recoveredVersionIds: [version.versionId],
      quarantinedVersionIds: [],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
  })

  it('quarantines an unindexed Version when no immutable lifecycle proof exists', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-row-quarantine-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      writeOperationId: 'write-quarantine-1',
      writeRequestChecksum: 'd'.repeat(64),
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-segment-1',
      promptMessageId: 'prompt-1',
      filename: 'unlinked.png'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: request.projectId,
      sessionId: request.artifactStorageSessionId,
      runId: request.artifactRunId,
      filename: request.filename,
      source: createPngInlineSource('unlinked bytes')
    })
    const version = await repository.createVersion(request)
    const metadataPath = join(
      storageRoot,
      'artifacts',
      request.projectId,
      request.artifactStorageSessionId,
      '.pending',
      request.artifactRunId,
      '.metadata',
      `${encodeURIComponent(request.filename)}.json`
    )
    await writeFile(metadataPath, `${JSON.stringify({ mimeType: 'image/png' }, null, 2)}\n`, 'utf8')
    const forgedSnapshotId = 'snapshot-forged-1'
    const forgedSnapshotStorageKey =
      'artifacts/project-1/session-1/.provenance/message-snapshots/snapshot-forged-1.json'
    const forgedSnapshot = {
      schemaVersion: 3,
      snapshotId: forgedSnapshotId,
      rootFrameId: request.rootFrameId,
      agentFrameId: request.agentFrameId,
      messageBranchId: request.messageBranchId,
      terminalMessageId: 'message-forged-1',
      createdAt: '2026-07-27T12:00:00.000Z',
      messages: [
        {
          id: 'message-forged-1',
          role: 'agent',
          content: 'forged ownership',
          createdAt: 1,
          artifacts: [{ versionId: version.versionId, name: request.filename }]
        }
      ],
      activities: [],
      activityGroups: []
    }
    const forgedSnapshotPath = join(storageRoot, ...forgedSnapshotStorageKey.split('/'))
    await mkdir(dirname(forgedSnapshotPath), { recursive: true })
    await writeFile(forgedSnapshotPath, JSON.stringify(forgedSnapshot), 'utf8')
    await client.artifactMessageSnapshot.create({
      data: {
        id: forgedSnapshotId,
        projectId: request.projectId,
        sessionId: request.appSessionId,
        rootFrameId: request.rootFrameId,
        agentFrameId: request.agentFrameId,
        messageBranchId: request.messageBranchId,
        terminalMessageId: 'message-forged-1',
        state: 'ready',
        storageKey: forgedSnapshotStorageKey,
        checksum: 'f'.repeat(64),
        messageCount: 1
      }
    })
    await client.artifactVersion.delete({ where: { id: version.versionId } })

    await expect(
      repository.reconcileSession(request.projectId, request.appSessionId)
    ).resolves.toEqual({
      recoveredVersionIds: [],
      quarantinedVersionIds: [version.versionId],
      recoveredMessageArtifacts: [],
      unpublishedVersionIds: [],
      unpublishedRunIds: [],
      finalizationSkipCounts: {}
    })
    await expect(readFile(version.path)).rejects.toMatchObject({ code: 'ENOENT' })
    const quarantineRoot = join(
      storageRoot,
      'artifacts',
      request.projectId,
      request.appSessionId,
      '.provenance',
      '.quarantine',
      'recovered-unlinked',
      version.artifactId
    )
    expect(await readdir(quarantineRoot)).toEqual([
      expect.stringContaining(`${version.versionId}-`)
    ])
  })

  it('physically removes only the selected Project provenance graph and bytes', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-project-provenance-delete-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository
    })

    const createProjectVersion = async (
      projectId: string,
      operation: string
    ): Promise<ArtifactVersionFile> => {
      await compatibilityRepository.writePendingFile({
        projectName: projectId,
        sessionId: `${projectId}-artifact-session`,
        runId: `${projectId}-artifact-run`,
        filename: 'sin.png',
        source: createPngInlineSource(`${projectId} bytes`)
      })
      return repository.createVersion({
        projectId,
        appSessionId: 'shared-session',
        artifactStorageSessionId: `${projectId}-artifact-session`,
        artifactRunId: `${projectId}-artifact-run`,
        writeOperationId: operation,
        writeRequestChecksum: operation.repeat(64).slice(0, 64),
        rootFrameId: 'root-frame-1',
        agentFrameId: 'agent-frame-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'runtime-segment-1',
        promptMessageId: 'prompt-1',
        filename: 'sin.png'
      })
    }
    const deletedVersion = await createProjectVersion('project-1', 'a')
    const survivingVersion = await createProjectVersion('project-2', 'b')

    await repository.deleteProjectProvenance('project-1')

    await expect(client.artifactLineage.count({ where: { projectId: 'project-1' } })).resolves.toBe(
      0
    )
    await expect(
      client.fileOriginSession.count({ where: { projectId: 'project-1' } })
    ).resolves.toBe(0)
    await expect(readFile(deletedVersion.path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(survivingVersion.path)).resolves.toEqual(
      createPngBytes('project-2 bytes')
    )
    await expect(client.artifactLineage.count({ where: { projectId: 'project-2' } })).resolves.toBe(
      1
    )
  })

  it('retains Upload authority when Project byte deletion must be retried', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-project-upload-delete-retry-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository: new ArtifactRepository(storageRoot)
    })
    const contentStorageKey =
      'uploads/project-1/session-1/upload-1/versions/upload-version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.uploadFile.create({
      data: {
        id: 'upload-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        filename: 'input.csv',
        originalFilename: 'input.csv',
        versions: {
          create: {
            id: 'upload-version-1',
            versionNumber: 1,
            state: 'ready',
            contentStorageKey,
            filename: 'input.csv',
            originalFilename: 'input.csv',
            contentType: 'text/csv',
            sizeBytes: BigInt(1),
            checksum: 'a'.repeat(64)
          }
        }
      }
    })
    await mkdir(contentPath, { recursive: true })

    await expect(repository.deleteProjectProvenance('project-1')).rejects.toThrow()
    await expect(client.uploadFile.count({ where: { projectId: 'project-1' } })).resolves.toBe(1)
    await expect(
      client.fileOriginSession.count({ where: { projectId: 'project-1' } })
    ).resolves.toBe(1)

    await rm(contentPath, { recursive: true, force: true })
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, 'x')
    await repository.deleteProjectProvenance('project-1')
    await expect(client.uploadFile.count({ where: { projectId: 'project-1' } })).resolves.toBe(0)
  })

  it('walks from a Version back to the readings recorded in its session', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-readings-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const contentStorageKey = 'artifacts/project-1/session-1/.provenance/versions/version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    const evidenceStorageKey =
      'artifacts/project-1/session-1/.provenance/versions/version-1/evidence.json'
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, 'artifact bytes')
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'plot.png',
        filename: 'plot.png'
      }
    })
    // ONE evaluation of the clock for both the row's bytes and its checksum: two `Date.now()` calls
    // straddling a millisecond boundary would mint a checksum that disagrees with the row by one
    // character, and the repository would (correctly) report the fixture as corrupt evidence.
    const evidenceCreatedAt = new Date(Date.now() - 3_600_000).toISOString()
    await client.artifactVersion.create({
      data: {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'plot.png',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-1',
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        state: 'finalized',
        contentStorageKey,
        evidenceStorageKey,
        sizeBytes: BigInt(14),
        checksum: 'a'.repeat(64),
        // The window is read off the evidence's own created_at, so the fixture carries a real one:
        // an empty evidence object would leave the window unknowable and the read would fail open.
        evidenceJson: JSON.stringify({ created_at: evidenceCreatedAt }),
        evidenceChecksum: createHash('sha256')
          .update(JSON.stringify({ created_at: evidenceCreatedAt }))
          .digest('hex')
      }
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }

    // Nothing recorded for this session yet: the section names the gap instead of showing an empty list.
    const before = await repository.getVersionProvenance(request)
    expect(before.readings).toEqual({ state: 'unavailable', reason: 'not-recorded' })

    const reading = {
      service: 'pubmed',
      tool: 'search_articles',
      request: { method: 'GET' as const, url: 'https://example.test/esearch?term=aspirin' },
      response: { status: 200, bytes: 1118, sha256: `sha256:${'c'.repeat(64)}` }
    }
    // Stamped BEFORE the Version was written: `items` are only the readings inside the window.
    await recordSessionReadings(
      storageRoot as string,
      'session-1',
      [reading],
      () => new Date(Date.now() - 4_200_000),
      'notebook-run-1'
    )

    const after = await repository.getVersionProvenance(request)
    // The attribution is carried on the value: session and time window, not per-run causality.
    expect(after.readings).toEqual({
      state: 'available',
      attribution: 'session-window',
      // The run the reading was taken in travels with it, so a surface can say which run it was.
      items: [{ ...reading, runId: 'notebook-run-1' }],
      dropped: 0,
      afterWindow: 0
    })

    // A reading taken AFTER this Version was written belongs to later work: it is not listed, and the
    // number of such readings is carried so their absence is stated rather than inferred.
    // A clear gap from the Version's own `created_at` (the fixture row is created "now"), so the
    // comparison is unambiguous rather than a same-millisecond coin toss.
    await recordSessionReadings(
      storageRoot as string,
      'session-1',
      [{ ...reading, tool: 'later_tool' }],
      () => new Date(Date.now() + 60_000)
    )
    const withLater = await repository.getVersionProvenance(request)
    expect(withLater.readings).toMatchObject({ items: [reading], afterWindow: 1 })

    // No readable creation time on the evidence ⇒ the window cannot be enforced at all, so the record
    // reports the weaker, honest claim (`session`) instead of a window it never applied.
    // The stored evidence lives in two places — the row and its mirror file beside the content — and
    // the repository verifies them against each other, so a change has to move both. Moving only the
    // row is (correctly) reported as corruption, which would be a different failure than the one here.
    const emptyEvidence = '{}'
    await client.artifactVersion.update({
      where: { id: 'version-1' },
      data: {
        evidenceJson: emptyEvidence,
        evidenceChecksum: createHash('sha256').update(emptyEvidence).digest('hex')
      }
    })
    const evidencePath = join(storageRoot as string, ...evidenceStorageKey.split('/'))
    await mkdir(dirname(evidencePath), { recursive: true })
    await writeFile(evidencePath, emptyEvidence, 'utf8')
    const noWindow = await repository.getVersionProvenance(request)
    expect(noWindow.readings).toMatchObject({ attribution: 'session', afterWindow: 0 })

    // The listing path says it did not load rather than claiming nothing was recorded.
    const core = await repository.getVersionCore(request)
    expect(core.readings).toEqual({ state: 'unavailable', reason: 'not-loaded' })
  })

  it('pays for the readings journal only on the reads that can carry it', async () => {
    // v1.93.1's contract: the journal is one file read, and only the reads whose answer can carry the
    // readings pay it. A section-slice read (`getVersionMessages` and friends) returns one section and
    // drops the rest, and the reproducibility check grades the descriptor/evidence/execution only — so
    // every one of them must pass `readings: false` rather than silently reading the journal for nothing.
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-sections-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const spy = vi.spyOn(repository, 'getVersionProvenance').mockResolvedValue({} as never)
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }

    await repository.getVersionExecution(request)
    await repository.getVersionMessages(request)
    await repository.getVersionReview(request)

    expect(spy).toHaveBeenCalledTimes(3)
    for (const [, sections] of spy.mock.calls) {
      expect(sections).toMatchObject({ readings: false })
    }
  })
  it('插图派生结果的过期判决读的是整本日志 —— 版本写出之后那次派生也照样推翻它', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-figure-status-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client)
    })
    const contentStorageKey = 'artifacts/project-1/session-1/.provenance/versions/version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, 'artifact bytes')
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'plot.png',
        filename: 'plot.png'
      }
    })
    const evidenceCreatedAt = new Date(Date.now() - 3_600_000).toISOString()
    await client.artifactVersion.create({
      data: {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'plot.png',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-1',
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        state: 'finalized',
        contentStorageKey,
        evidenceStorageKey:
          'artifacts/project-1/session-1/.provenance/versions/version-1/evidence.json',
        sizeBytes: BigInt(14),
        checksum: 'a'.repeat(64),
        evidenceJson: JSON.stringify({ created_at: evidenceCreatedAt }),
        evidenceChecksum: createHash('sha256')
          .update(JSON.stringify({ created_at: evidenceCreatedAt }))
          .digest('hex')
      }
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }
    const beforeWindow = new Date(Date.now() - 7_200_000).toISOString()
    const afterWindow = new Date(Date.now() - 600_000).toISOString()
    const derivation = (
      fingerprint: string,
      page: number
    ): {
      kind: 'figure-derivation'
      recordedAt: string
      figureDerivation: {
        page: number
        index: number
        bbox: { x: number; y: number; width: number; height: number }
        figureClass: 'chart'
        inputFingerprint: string
        derivation: { kind: 'numbers'; source: 'pdf-text-in-bbox'; values: never[] }
      }
    } => ({
      kind: 'figure-derivation' as const,
      recordedAt: '',
      figureDerivation: {
        page,
        index: 0,
        bbox: { x: 1, y: 2, width: 30, height: 40 },
        figureClass: 'chart' as const,
        inputFingerprint: `sha256:${fingerprint.repeat(64)}`,
        derivation: { kind: 'numbers' as const, source: 'pdf-text-in-bbox' as const, values: [] }
      }
    })
    await recordStructureObservation(storageRoot as string, 'session-1', {
      ...derivation('a', 3),
      recordedAt: beforeWindow
    })
    // 一张没有后来者的图：判决是 current，而不是「没有判决」。
    await recordStructureObservation(storageRoot as string, 'session-1', {
      ...derivation('b', 9),
      recordedAt: beforeWindow
    })
    // 同一张图（页 3、图序 0）在版本写出之后用**另一份输入**又派生了一次。
    await recordStructureObservation(storageRoot as string, 'session-1', {
      ...derivation('c', 3),
      recordedAt: afterWindow
    })

    const provenance = await repository.getVersionProvenance(request)
    expect(provenance.structureObservations.state).toBe('available')
    if (provenance.structureObservations.state !== 'available') return
    // 窗口规则没有变：晚的那条不在 items 里，只计数。
    expect(provenance.structureObservations.items).toHaveLength(2)
    expect(provenance.structureObservations.afterWindow).toBe(1)
    const [superseded, current] = provenance.structureObservations.items
    expect(superseded?.figureDerivation?.page).toBe(3)
    expect(superseded?.figureDerivationStatus).toEqual({
      state: 'superseded',
      reason: 'input-changed',
      supersededAt: afterWindow,
      supersededBy: `sha256:${'c'.repeat(64)}`
    })
    expect(current?.figureDerivation?.page).toBe(9)
    expect(current?.figureDerivationStatus).toEqual({ state: 'current' })
  })

  // The resolve line already splits client/query/read; the held split is what says whether the app was
  // running while those millis accrued. The wall clock moves only in the injected client hand-off, so the
  // arithmetic is exact — and with the registry window covering the whole resolve, every measured
  // millisecond has to be reported as held rather than as this resolver's own work.
  it('says how much of a slow version resolve the loop was held for', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-resolve-split-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)
    const contentStorageKey = 'artifacts/project-1/session-1/.provenance/versions/version-1/content'
    const contentPath = join(storageRoot, ...contentStorageKey.split('/'))
    const bytes = Buffer.from('artifact bytes')
    await mkdir(dirname(contentPath), { recursive: true })
    await writeFile(contentPath, bytes)
    await client.fileOriginSession.create({
      data: { projectId: 'project-1', sessionId: 'session-1' }
    })
    await client.artifactLineage.create({
      data: {
        id: 'artifact-1',
        projectId: 'project-1',
        sessionId: 'session-1',
        normalizedFilename: 'plot.png',
        filename: 'plot.png'
      }
    })
    await client.artifactVersion.create({
      data: {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionNumber: 1,
        filename: 'plot.png',
        artifactRunId: 'artifact-run-1',
        rootFrameId: 'root-1',
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        state: 'finalized',
        contentStorageKey,
        evidenceStorageKey:
          'artifacts/project-1/session-1/.provenance/versions/version-1/evidence.json',
        sizeBytes: BigInt(bytes.byteLength),
        checksum: createHash('sha256').update(bytes).digest('hex'),
        evidenceJson: '{}',
        evidenceChecksum: 'b'.repeat(64)
      }
    })

    const base = new Date('2026-10-19T00:00:00.000Z').getTime()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(base)
      const heldStart = performance.now() - 5_000
      sharedLoopHeldWindows.record(heldStart, heldStart + 65_000)
      const repository = new ArtifactProvenanceRepository({
        storageRoot,
        // The hand-off is where this test puts the cost: one segment, so the split is arithmetic.
        getClient: async () => {
          vi.setSystemTime(base + 100)
          return client
        }
      })

      artifactResolveWarnings.length = 0
      await expect(
        repository.resolveVersionContent({
          projectId: 'project-1',
          appSessionId: 'session-1',
          artifactId: 'artifact-1',
          versionId: 'version-1'
        })
      ).resolves.toMatchObject({ path: contentPath, filename: 'plot.png' })

      const [entry] = artifactResolveWarnings.filter(
        (warning) => warning.message === 'artifact version resolve was slow'
      )
      expect(entry?.payload).toMatchObject({
        clientMs: 100,
        queryMs: 0,
        readMs: 0,
        heldMs: 100,
        ownMs: 0
      })
    } finally {
      vi.useRealTimers()
    }
  })
})

// A background delivery after a restart: the job finished while no process held the session, so the
// results were written into the session as a user message and the turn that works on them is app-owned
// (its own user message is suppressed). The anchor therefore has to come from the durable graph. These
// two tests are the pair that decides whether that anchor is accepted by the real proof — the shape
// tests in `conversation-graph.test.ts` cannot answer that on their own.
describe('a delivered result is the Prompt its app-owned turn answers', () => {
  it('accepts the delivered message and refuses a minted Prompt id for the same run', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'purescience-delivered-anchor-'))
    const client = createProjectDbClient(storageRoot)
    disconnect = () => client.$disconnect()
    await ensureProjectSchema(client)

    const delivered = {
      id: 'message-delivered',
      role: 'user' as const,
      content: 'The background job finished. Result: hpc/anchor.csv',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 1,
      updatedAt: 1
    }
    const reply = {
      id: 'message-reply',
      role: 'agent' as const,
      content: 'read it',
      status: 'complete' as const,
      eventIds: [],
      createdAt: 2,
      updatedAt: 2
    }
    const conversationGraph = createLinearConversationGraph({
      sessionId: 'session-1',
      messages: [delivered, reply],
      frameworkId: 'claude-code',
      createdAt: 1,
      updatedAt: 2
    })
    const anchor = resolveInheritablePromptContext(conversationGraph)!
    expect(anchor.promptMessageId).toBe(delivered.id)

    const session: PersistedChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Delivered result',
      cwd: '/workspace',
      status: 'idle',
      messages: [delivered, reply],
      conversationGraph,
      createdAt: 1,
      updatedAt: 2
    }
    const compatibilityRepository = new ArtifactRepository(storageRoot)
    const repository = new ArtifactProvenanceRepository({
      storageRoot,
      getClient: () => Promise.resolve(client),
      compatibilityRepository,
      loadSession: async () => session
    })
    const common = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      artifactRunId: 'artifact-run-1',
      rootFrameId: anchor.rootFrameId,
      agentFrameId: anchor.agentFrameId,
      messageBranchId: anchor.messageBranchId,
      runtimeSegmentId: anchor.runtimeSegmentId,
      promptMessageId: anchor.promptMessageId,
      filename: 'anchor.csv'
    } as const
    await compatibilityRepository.writePendingFile({
      projectName: common.projectId,
      sessionId: common.artifactStorageSessionId,
      runId: common.artifactRunId,
      filename: common.filename,
      source: createPngInlineSource('anchor')
    })
    const version = await repository.createVersion({
      ...common,
      writeOperationId: 'write-1',
      writeRequestChecksum: 'a'.repeat(64)
    })

    // The identity the previous process would have minted: nothing durable owns it, and that refusal is
    // terminal — which is why the delivery path resolves a real Prompt instead of falling back to this.
    await expect(
      repository.finalizeRun({
        projectId: common.projectId,
        appSessionId: common.appSessionId,
        artifactRunId: common.artifactRunId,
        artifactVersionIds: [version.versionId],
        rootFrameId: common.rootFrameId,
        agentFrameId: common.agentFrameId,
        messageBranchId: common.messageBranchId,
        runtimeSegmentId: common.runtimeSegmentId,
        promptMessageId: 'prompt-2f3c6d1e-0000-4000-8000-000000000000',
        messageId: reply.id
      })
    ).rejects.toThrow(/prompt does not match the declared durable ownership/i)

    // The delivered message IS owned by the same Frame, Branch and Runtime Segment as the reply.
    await expect(
      repository.finalizeRun({
        projectId: common.projectId,
        appSessionId: common.appSessionId,
        artifactRunId: common.artifactRunId,
        artifactVersionIds: [version.versionId],
        rootFrameId: anchor.rootFrameId,
        agentFrameId: anchor.agentFrameId,
        messageBranchId: anchor.messageBranchId,
        runtimeSegmentId: anchor.runtimeSegmentId,
        promptMessageId: anchor.promptMessageId,
        messageId: reply.id
      })
    ).resolves.toHaveLength(1)
  })
})
