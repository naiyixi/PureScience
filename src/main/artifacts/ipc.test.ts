import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createArtifactVersionLocator } from '../../shared/artifact-provenance'
import {
  REPRODUCIBILITY_MAX_COMPARED_FILES,
  type ArtifactReproducibilityReport,
  type RendererReproductionCheckRequest
} from '../../shared/reproducibility'
import {
  ARTIFACT_OWNERSHIP_PERSISTENCE_RACE,
  type ArtifactFile,
  type ArtifactWriteSource
} from '../../shared/artifacts'
import { createLinearConversationGraph } from '../../shared/conversation-graph'
import type { PersistedChatSession } from '../../shared/session-persistence'
import { createPngBytes, createPngInlineSource } from './artifact-test-fixtures'
import {
  ArtifactFinalizationProofError,
  ArtifactOwnershipPersistenceRaceError,
  ArtifactProvenanceRepository
} from './provenance-repository'
import { ArtifactRepository } from './repository'
import {
  createArtifactHandlers,
  createDefaultArtifactRepository,
  registerArtifactIpcHandlers,
  type ArtifactHandlers
} from './ipc'
import { ArtifactRunRegistry } from './run-registry'
import {
  beginMigration,
  clearMigrationPending,
  waitForDataRootWriters
} from '../storage/migration-state'
import { createProjectDbClient, ensureProjectSchema } from '../projects/prisma-client'

/**
 * How long a coordination wait may take.
 *
 * Every `vi.waitFor` in this file is a *coordination* wait: it waits for the side effect of work that
 * is already in flight (a spy being called, a process dying, a worker reporting that it started, a
 * rendered node reaching its final text), never for something that may never happen. The only thing
 * the window has to cover is how long a loaded machine takes to schedule that continuation -- so the
 * default 1s is a quiet-machine budget, not a correctness budget. Measured on this repository: under
 * load a coordinated wait took up to 704ms (34 samples, p90 = 361ms), and a site elsewhere in the
 * suite failed at ~1.1s under load average ~70 while passing on a quiet machine.
 *
 * 30s matches the window this repository already uses for load-sensitive waits, and it stays well below
 * vitest's 60s per-test timeout, so an assertion that is genuinely stuck still fails as a failure
 * instead of hanging.
 */
const COORDINATION_WINDOW_MS = 30_000

// Capture every ipcMain.handle registration so registerArtifactIpcHandlers can be verified directly.
// The mock is set up here (before importing the IPC module) so registering handlers in tests is
// observable without depending on a real Electron process.
const { ipcHandlers, registrationFailure } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (event: unknown, payload: unknown) => unknown>(),
  registrationFailure: {
    channel: undefined as string | undefined,
    error: undefined as Error | undefined
  }
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown) => {
      if (registrationFailure.channel === channel) throw registrationFailure.error
      ipcHandlers.set(channel, handler)
    }
  },
  shell: { openPath: vi.fn().mockResolvedValue('') },
  dialog: { showMessageBoxSync: vi.fn() }
}))

// Lock the data root to a known path so createDefaultArtifactRepository is testable in isolation.
// Existing tests don't touch the data-root resolver — they construct ArtifactRepository directly
// with a tempdir — so this stub doesn't affect their setup.
const ARTIFACT_DATA_ROOT = '/tmp/purescience-artifact-data-root'
vi.mock('../storage-root', () => ({
  resolveDataRoot: () => ARTIFACT_DATA_ROOT,
  resolveStorageRoot: () => '/tmp/purescience-artifact-config-root'
}))

let storageRoot: string | undefined

const createStorageRoot = async (): Promise<string> => {
  storageRoot = await mkdtemp(join(tmpdir(), 'purescience-artifact-ipc-'))
  return storageRoot
}

const createInlineSource = (
  content: string,
  encoding: 'utf8' | 'base64' = 'utf8'
): ArtifactWriteSource => ({
  kind: 'inline' as const,
  content,
  encoding
})

afterEach(async () => {
  clearMigrationPending()
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true })
    storageRoot = undefined
  }
})

// Reset the captured-IPC map between tests so registerArtifactIpcHandlers does not see
// registrations from a prior test case. Individual tests re-register as needed.
beforeEach(() => {
  ipcHandlers.clear()
  registrationFailure.channel = undefined
  registrationFailure.error = undefined
})

describe('artifact IPC handlers', () => {
  const createFinalizedArtifact = (overrides: Partial<ArtifactFile> = {}): ArtifactFile => ({
    id: 'session-1:message-1:result.txt',
    projectName: 'default-project',
    sessionId: 'session-1',
    messageId: 'message-1',
    name: 'result.txt',
    path: '/tmp/result.txt',
    fileUrl: 'file:///tmp/result.txt',
    size: 2,
    mtimeMs: 1710000000000,
    ...overrides
  })

  it('finalizes pending files and lists message files through the repository', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const runRegistry = new ArtifactRunRegistry()
    const handlers = createArtifactHandlers(repository, runRegistry)

    await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('ok')
    })

    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1'
    })

    const finalized = await handlers.finalizeRunArtifacts({
      claimId,
      messageId: 'message-1'
    })
    const listed = await repository.listMessageFiles({
      projectName: 'default-project',
      sessionId: 'session-1',
      messageId: 'message-1'
    })

    expect(finalized.map((file) => file.name)).toEqual(['result.txt'])
    expect(listed).toEqual(finalized)
  })

  it('waits out a durability race instead of failing the turn that produced the artifact', async () => {
    // Real run 2026-10-19 04:52:38: artifact written and readable, two immediate finalize attempts threw
    // ArtifactOwnershipPersistenceRaceError, run reported failed. The retry is bounded and only for
    // that race: the fourth attempt here succeeds.
    const finalizedArtifact = createFinalizedArtifact()
    const repository = {
      finalizeRunArtifacts: vi.fn().mockResolvedValue([finalizedArtifact]),
      listMessageFiles: vi.fn().mockResolvedValue([finalizedArtifact])
    } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const finalizeRun = vi
      .fn()
      .mockRejectedValueOnce(
        new ArtifactOwnershipPersistenceRaceError(
          'message-not-durable',
          'Artifact finalization message is not durable yet.'
        )
      )
      .mockRejectedValueOnce(
        new ArtifactOwnershipPersistenceRaceError(
          'message-not-durable',
          'Artifact finalization message is not durable yet.'
        )
      )
      .mockResolvedValue([finalizedArtifact])
    const handlers = createArtifactHandlers(repository, runRegistry, {
      provenance: { finalizeRun } as never
    })
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'frame-root',
      agentFrameId: 'frame-root',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'segment-1',
      promptMessageId: 'message-prompt',
      artifactVersionIds: ['version-1']
    })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).resolves.toEqual([finalizedArtifact])
    expect(finalizeRun).toHaveBeenCalledTimes(3)
  })

  it('records how many retries a finalize needed when the race outlasts them', async () => {
    // The shape that dominates the real log (36 of 36 failure rows on 2026-10-22/23): the internal retry
    // loop spends all three delays and still throws, then the caller's own next attempt publishes. The
    // failure row has to carry what that loop cost, and the second attempt has to say it is the one that
    // published — otherwise a reading sees the failure and has to guess whether 600 ms bought anything.
    const finalizedArtifact = createFinalizedArtifact()
    const diagnosticLogger = { error: vi.fn(), info: vi.fn() }
    const repository = {
      finalizeRunArtifacts: vi.fn().mockResolvedValue([finalizedArtifact]),
      listMessageFiles: vi.fn().mockResolvedValue([finalizedArtifact])
    } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const notDurableYet = (): ArtifactOwnershipPersistenceRaceError =>
      new ArtifactOwnershipPersistenceRaceError(
        'message-not-durable',
        'Artifact finalization message is not durable yet.'
      )
    const finalizeRun = vi
      .fn()
      .mockRejectedValueOnce(notDurableYet())
      .mockRejectedValueOnce(notDurableYet())
      .mockRejectedValueOnce(notDurableYet())
      .mockRejectedValueOnce(notDurableYet())
      .mockResolvedValue([finalizedArtifact])
    const handlers = createArtifactHandlers(repository, runRegistry, {
      provenance: { finalizeRun } as never,
      logger: diagnosticLogger
    })
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'frame-root',
      agentFrameId: 'frame-root',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'segment-1',
      promptMessageId: 'message-prompt',
      artifactVersionIds: ['version-1']
    })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).rejects.toBeInstanceOf(ArtifactOwnershipPersistenceRaceError)
    expect(diagnosticLogger.error).toHaveBeenCalledWith(
      'artifact finalization attempt failed',
      expect.objectContaining({
        failureKind: 'ownership-persistence-race',
        stage: 'durable-finalization',
        attempt: 1,
        provenanceRetries: 3,
        provenanceWaitedMs: 600,
        durableFinalizationCompleted: false,
        compatibilityPublicationCompleted: false
      })
    )
    expect(diagnosticLogger.info).not.toHaveBeenCalled()

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).resolves.toEqual([finalizedArtifact])
    expect(diagnosticLogger.info).toHaveBeenCalledWith(
      'artifact finalization completed',
      expect.objectContaining({ attempt: 2, recovered: true, provenanceRetries: 0 })
    )
  })

  it('does not retry a terminal proof failure', async () => {
    const runRegistry = new ArtifactRunRegistry()
    const diagnosticLogger = { error: vi.fn(), info: vi.fn() }
    const finalizeRun = vi
      .fn()
      .mockRejectedValue(
        new ArtifactFinalizationProofError('root-frame-mismatch', 'root Frame does not match')
      )
    const handlers = createArtifactHandlers(
      {
        finalizeRunArtifacts: vi.fn(),
        listMessageFiles: vi.fn().mockResolvedValue([])
      } as unknown as ArtifactRepository,
      runRegistry,
      { provenance: { finalizeRun } as never, logger: diagnosticLogger }
    )
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'frame-root',
      agentFrameId: 'frame-root',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'segment-1',
      promptMessageId: 'message-prompt',
      artifactVersionIds: ['version-1']
    })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).rejects.toBeInstanceOf(ArtifactFinalizationProofError)
    expect(finalizeRun).toHaveBeenCalledTimes(1)
    // A terminal rejection is not retried, so the cause code is the only thing a reader can act on.
    expect(diagnosticLogger.error).toHaveBeenCalledWith(
      'artifact finalization attempt failed',
      expect.objectContaining({ failureKind: 'invalid-proof', proofCause: 'root-frame-mismatch' })
    )
  })

  it('serializes concurrent finalize requests for the same claim', async () => {
    const finalizedArtifact = createFinalizedArtifact()
    let releaseFinalize: (() => void) | undefined
    const repository = {
      finalizeRunArtifacts: vi.fn(
        () =>
          new Promise<ArtifactFile[]>((resolve) => {
            releaseFinalize = () => resolve([finalizedArtifact])
          })
      ),
      listMessageFiles: vi.fn().mockResolvedValue([finalizedArtifact])
    } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const handlers = createArtifactHandlers(repository, runRegistry)
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1'
    })

    const firstFinalize = handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    const secondFinalize = handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })

    await Promise.resolve()

    expect(repository.finalizeRunArtifacts).toHaveBeenCalledTimes(1)

    releaseFinalize?.()

    await expect(Promise.all([firstFinalize, secondFinalize])).resolves.toEqual([
      [finalizedArtifact],
      [finalizedArtifact]
    ])
    expect(repository.listMessageFiles).toHaveBeenCalledTimes(1)
  })

  it('finalizes compatibility files and provenance inside the shared Session mutation', async () => {
    const finalizedArtifact = createFinalizedArtifact()
    const callOrder: string[] = []
    const repository = {
      finalizeRunArtifacts: vi.fn(async () => {
        callOrder.push('compatibility')
        return [finalizedArtifact]
      })
    } as unknown as ArtifactRepository
    const provenance = {
      finalizeRun: vi.fn(async () => {
        callOrder.push('sqlite')
        return [finalizedArtifact]
      })
    }
    const mutationScopes: Array<{ projectId: string; sessionId: string }> = []
    const withSessionMutation = async <Result>(
      projectId: string,
      sessionId: string,
      mutation: () => Promise<Result>
    ): Promise<Result> => {
      mutationScopes.push({ projectId, sessionId })
      return mutation()
    }
    const registry = new ArtifactRunRegistry()
    const claimId = registry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      messageBranchAncestry: ['branch-parent', 'branch-1'],
      messageAncestry: ['prompt-1', 'message-1'],
      runtimeSegmentId: 'runtime-1',
      promptMessageId: 'prompt-1',
      artifactVersionIds: ['version-1']
    })
    const handlers = createArtifactHandlers(repository, registry, {
      provenance: provenance as never,
      withSessionMutation
    })

    await handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })

    expect(mutationScopes).toEqual([{ projectId: 'default-project', sessionId: 'session-1' }])
    expect(callOrder).toEqual(['sqlite', 'compatibility'])
    expect(provenance.finalizeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'message-1',
        promptMessageId: 'prompt-1',
        artifactVersionIds: ['version-1']
      })
    )
    expect(provenance.finalizeRun).not.toHaveBeenCalledWith(
      expect.objectContaining({ messageAncestry: expect.anything() })
    )
  })

  it('does not move compatibility files when the complete provenance proof is rejected', async () => {
    const repository = {
      finalizeRunArtifacts: vi.fn()
    } as unknown as ArtifactRepository
    const diagnosticLogger = { error: vi.fn(), info: vi.fn() }
    const provenance = {
      finalizeRun: vi
        .fn()
        .mockRejectedValue(
          new ArtifactFinalizationProofError(
            'execution-snapshot-invalid',
            'corrupt Artifact Version proof for /Users/private/result.txt: secret artifact contents'
          )
        )
    }
    const registry = new ArtifactRunRegistry()
    const claimId = registry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-1',
      promptMessageId: 'prompt-1',
      artifactVersionIds: ['version-1']
    })
    const handlers = createArtifactHandlers(repository, registry, {
      provenance: provenance as never,
      logger: diagnosticLogger
    })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-forged' })
    ).rejects.toThrow(/corrupt Artifact Version proof/i)
    expect(repository.finalizeRunArtifacts).not.toHaveBeenCalled()
    expect(provenance.finalizeRun).toHaveBeenCalledOnce()
    expect(registry.resolve(claimId).finalizedMessageId).toBeUndefined()
    expect(diagnosticLogger.error).toHaveBeenCalledOnce()
    expect(diagnosticLogger.error).toHaveBeenCalledWith(
      'artifact finalization attempt failed',
      expect.objectContaining({
        stage: 'durable-finalization',
        failureKind: 'invalid-proof',
        // Which rule refused it, as a code: the message below stays out of the log (asserted just after),
        // and before this field a terminal rejection named nothing at all.
        proofCause: 'execution-snapshot-invalid',
        durableFinalizationCompleted: false,
        compatibilityPublicationCompleted: false,
        claimId,
        artifactRunId: 'run-1',
        artifactVersionIds: ['version-1'],
        messageId: 'message-forged',
        messageBranchId: 'branch-1'
      })
    )
    const diagnostic = JSON.stringify(diagnosticLogger.error.mock.calls[0])
    expect(diagnostic).not.toContain('secret artifact contents')
    expect(diagnostic).not.toContain('/Users/private')
  })

  it('does not bypass provenance when a claim is missing part of its durable context', async () => {
    const repository = {
      finalizeRunArtifacts: vi.fn()
    } as unknown as ArtifactRepository
    const provenance = { finalizeRun: vi.fn() }
    const registry = new ArtifactRunRegistry()
    const claimId = registry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      artifactVersionIds: ['version-1'],
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-1'
    })
    const handlers = createArtifactHandlers(repository, registry, {
      provenance: provenance as never
    })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).rejects.toThrow(/complete provenance context/i)
    expect(provenance.finalizeRun).not.toHaveBeenCalled()
    expect(repository.finalizeRunArtifacts).not.toHaveBeenCalled()
  })

  it('keeps pending bytes in place when normal IPC encounters a corrupt provenance proof', async () => {
    const root = await createStorageRoot()
    const client = createProjectDbClient(root)
    await ensureProjectSchema(client)
    try {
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
      const session: PersistedChatSession = {
        id: 'session-1',
        projectId: 'project-1',
        title: 'IPC proof',
        cwd: '/workspace',
        status: 'idle',
        messages: [prompt, message],
        conversationGraph,
        createdAt: 1,
        updatedAt: 2
      }
      const context = {
        rootFrameId: conversationGraph.rootFrameId,
        agentFrameId: conversationGraph.activeFrameId,
        messageBranchId: conversationGraph.branches[0].id,
        runtimeSegmentId: conversationGraph.runtimeSegments[0].id,
        promptMessageId: prompt.id
      }
      const compatibility = new ArtifactRepository(root)
      const provenance = new ArtifactProvenanceRepository({
        storageRoot: root,
        getClient: () => Promise.resolve(client),
        compatibilityRepository: compatibility,
        loadSession: async () => session
      })
      await compatibility.writePendingFile({
        projectName: 'project-1',
        sessionId: 'artifact-session-1',
        runId: 'run-1',
        filename: 'result.png',
        source: createPngInlineSource('result bytes')
      })
      const version = await provenance.createVersion({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactStorageSessionId: 'artifact-session-1',
        artifactRunId: 'run-1',
        writeOperationId: 'write-1',
        writeRequestChecksum: 'a'.repeat(64),
        ...context,
        filename: 'result.png'
      })
      await client.artifactVersion.update({
        where: { id: version.versionId },
        data: {
          executionSnapshotJson: '{"schemaVersion":2}',
          executionSnapshotChecksum: '0'.repeat(64)
        }
      })
      await compatibility.prepareRunFinalization({
        projectName: 'project-1',
        sourceSessionId: 'artifact-session-1',
        sessionId: 'session-1',
        runId: 'run-1',
        artifactVersionIds: [version.versionId],
        provenanceContext: context
      })
      const registry = new ArtifactRunRegistry()
      const claimId = registry.register({
        projectName: 'project-1',
        artifactSessionId: 'artifact-session-1',
        sessionId: 'session-1',
        runId: 'run-1',
        artifactVersionIds: [version.versionId],
        ...context
      })
      const handlers = createArtifactHandlers(compatibility, registry, { provenance })

      await expect(
        handlers.finalizeRunArtifacts({ claimId, messageId: message.id })
      ).rejects.toThrow(/execution snapshot is corrupt/i)
      await expect(
        compatibility.listPendingRunFiles({
          projectName: 'project-1',
          sessionId: 'artifact-session-1',
          runId: 'run-1'
        })
      ).resolves.toEqual([expect.objectContaining({ name: 'result.png' })])
      await expect(
        compatibility.listMessageFiles({
          projectName: 'project-1',
          sessionId: 'session-1',
          messageId: message.id
        })
      ).resolves.toEqual([])
      await expect(
        client.artifactVersion.findUniqueOrThrow({ where: { id: version.versionId } })
      ).resolves.toMatchObject({ state: 'pending', messageId: null })
    } finally {
      await client.$disconnect()
    }
  })

  it('retries compatibility publication after provenance finalized but the first move failed', async () => {
    const finalizedArtifact = createFinalizedArtifact()
    const diagnosticLogger = { error: vi.fn(), info: vi.fn() }
    const repository = {
      finalizeRunArtifacts: vi
        .fn()
        .mockRejectedValueOnce(
          new Error(
            'compatibility storage unavailable at /Users/private/result.txt: secret artifact contents'
          )
        )
        .mockResolvedValue([finalizedArtifact])
    } as unknown as ArtifactRepository
    const provenance = {
      finalizeRun: vi.fn().mockResolvedValue([finalizedArtifact])
    }
    const registry = new ArtifactRunRegistry()
    const claimId = registry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-1',
      promptMessageId: 'prompt-1',
      artifactVersionIds: ['version-1']
    })
    const handlers = createArtifactHandlers(repository, registry, {
      provenance: provenance as never,
      logger: diagnosticLogger
    })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).rejects.toThrow(/compatibility storage unavailable/)
    expect(repository.finalizeRunArtifacts).toHaveBeenCalledOnce()
    expect(provenance.finalizeRun).toHaveBeenCalledOnce()
    expect(registry.resolve(claimId).finalizedMessageId).toBeUndefined()
    expect(diagnosticLogger.error).toHaveBeenCalledWith(
      'artifact finalization attempt failed',
      expect.objectContaining({
        stage: 'compatibility-publication',
        failureKind: 'operational-failure',
        durableFinalizationCompleted: true,
        compatibilityPublicationCompleted: false,
        attempt: 1,
        provenanceRetries: 0,
        claimId,
        artifactRunId: 'run-1',
        artifactVersionIds: ['version-1'],
        messageId: 'message-1',
        messageBranchId: 'branch-1'
      })
    )
    const diagnostic = JSON.stringify(diagnosticLogger.error.mock.calls[0])
    expect(diagnostic).not.toContain('secret artifact contents')
    expect(diagnostic).not.toContain('/Users/private')

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).resolves.toEqual([finalizedArtifact])
    expect(repository.finalizeRunArtifacts).toHaveBeenCalledTimes(2)
    expect(provenance.finalizeRun).toHaveBeenCalledTimes(2)
    expect(registry.resolve(claimId).finalizedMessageId).toBe('message-1')
    expect(diagnosticLogger.error).toHaveBeenCalledOnce()
    // The recovered shape has to be readable from the record alone: the second attempt is the one that
    // published, and it says so (`attempt: 2` + `recovered`). Without this line the field log showed the
    // failure and nothing else, so "retried and published" and "never published" were the same reading
    // (measured 2026-10-23T15:57Z: 36 claims, 36 failures, zero completions recorded).
    expect(diagnosticLogger.info).toHaveBeenCalledOnce()
    expect(diagnosticLogger.info).toHaveBeenCalledWith(
      'artifact finalization completed',
      expect.objectContaining({
        claimId,
        artifactRunId: 'run-1',
        messageId: 'message-1',
        attempt: 2,
        recovered: true,
        artifactCount: 1
      })
    )
  })

  it('keeps migration drain pending until an artifact finalization already in progress finishes', async () => {
    let releaseFinalize: (() => void) | undefined
    const repository = {
      finalizeRunArtifacts: vi.fn(
        () =>
          new Promise<ArtifactFile[]>((resolve) => {
            releaseFinalize = () => resolve([createFinalizedArtifact()])
          })
      )
    } as unknown as ArtifactRepository
    const registry = new ArtifactRunRegistry()
    const claimId = registry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1'
    })
    const handlers = createArtifactHandlers(repository, registry)

    const finalizePromise = handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    beginMigration()
    let drained = false
    const drainPromise = waitForDataRootWriters().then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)

    releaseFinalize?.()
    await finalizePromise
    await drainPromise
    expect(drained).toBe(true)
  })

  it('keeps migration drain pending until code reconstruction generation finishes', async () => {
    let releaseGeneration: (() => void) | undefined
    const codeReconstruction = {
      get: vi.fn(),
      generate: vi.fn(
        () =>
          new Promise<{ state: 'ready'; language: 'python'; sourceTruncated: false }>((resolve) => {
            releaseGeneration = () =>
              resolve({ state: 'ready', language: 'python', sourceTruncated: false })
          })
      )
    }
    const handlers = createArtifactHandlers({} as ArtifactRepository, new ArtifactRunRegistry(), {
      codeReconstruction
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }

    const generationPromise = handlers.generateCodeReconstruction(request)
    beginMigration()
    let drained = false
    const drainPromise = waitForDataRootWriters().then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)

    releaseGeneration?.()
    await expect(generationPromise).resolves.toEqual({
      state: 'ready',
      language: 'python',
      sourceTruncated: false
    })
    await drainPromise
    expect(drained).toBe(true)
    expect(codeReconstruction.generate).toHaveBeenCalledWith(request)
  })

  it('answers the window Version read with the readings, not the bulk core read', async () => {
    // The provenance panel asks once per Version, and the readings have to arrive in that answer: the
    // journal is only reachable through the projection, and `getVersionCore` (read in bulk, one call per
    // card) refuses it on purpose. A handler that quietly went back to the core read would leave the
    // panel's readings section permanently saying `not-loaded` while every unit test stayed green.
    const version = { readings: { state: 'unavailable', reason: 'not-recorded' } }
    const provenance = {
      getVersionProvenance: vi.fn(async () => version),
      getVersionCore: vi.fn()
    }
    const handlers = createArtifactHandlers({} as ArtifactRepository, new ArtifactRunRegistry(), {
      provenance: provenance as never
    })
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }

    await expect(handlers.getVersionProvenance(request)).resolves.toEqual(version)
    expect(provenance.getVersionProvenance).toHaveBeenCalledWith(request, {
      execution: false,
      messages: false,
      review: false,
      readings: true
    })
    expect(provenance.getVersionCore).not.toHaveBeenCalled()
  })

  it('opens only files inside the managed artifact root', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const openPath = vi.fn().mockResolvedValue('')
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry(), { openPath })
    const artifact = await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('ok')
    })

    await handlers.openFile({ path: artifact.path })

    expect(openPath).toHaveBeenCalledWith(await realpath(artifact.path))
    await expect(handlers.openFile({ path: join(tmpdir(), 'outside.txt') })).rejects.toThrow(
      /outside artifact storage/
    )
  })

  it('reveals the resolved file in the file manager, refusing an unmanaged path', async () => {
    // Regression (IC9, caught by the packaged macos runner): the window's reveal control held a preview
    // handle — a Version locator, not a path — and handed it to the raw local-fs channel, which refuses
    // anything non-absolute ("Local path must be absolute.") on every machine. The OS must be handed the
    // resolved filesystem path, and an unmanaged path must be refused before the file manager is called.
    const repository = new ArtifactRepository(await createStorageRoot())
    const reveal = vi.fn()
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry(), { reveal })
    const artifact = await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('ok')
    })

    await handlers.revealFile({ path: artifact.path })

    expect(reveal).toHaveBeenCalledWith(await realpath(artifact.path))

    await expect(handlers.revealFile({ path: join(tmpdir(), 'outside.txt') })).rejects.toThrow(
      /outside artifact storage/
    )
    expect(reveal).toHaveBeenCalledTimes(1)
  })

  it('reads only bounded preview text from managed artifact files', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())
    const artifact = await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('alpha\nbeta\ngamma')
    })

    await expect(handlers.readPreview({ path: artifact.path, maxBytes: 10 })).resolves.toEqual({
      content: 'alpha\nbeta',
      encoding: 'utf8',
      size: 16,
      truncated: true
    })
  })

  it('reads bounded base64 previews for small managed image artifacts', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())
    const artifact = await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'pixel.png',
      source: createPngInlineSource('png-bytes'),
      mimeType: 'image/png'
    })

    await expect(
      handlers.readPreview({ path: artifact.path, maxBytes: 1024, encoding: 'base64' })
    ).resolves.toEqual({
      content: createPngBytes('png-bytes').toString('base64'),
      encoding: 'base64',
      size: createPngBytes('png-bytes').length,
      truncated: false
    })
  })

  it('rejects invalid preview encodings from renderer IPC input', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())
    const artifact = await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('alpha')
    })

    await expect(
      handlers.readPreview({ path: artifact.path, encoding: 'hex' as 'utf8' })
    ).rejects.toThrow(/Invalid artifact preview encoding/)
  })

  it('rejects preview reads outside the managed artifact root', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())

    await expect(handlers.readPreview({ path: join(tmpdir(), 'outside.txt') })).rejects.toThrow(
      /outside artifact storage/
    )
  })

  it('rejects unknown artifact finalize claims', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())

    await expect(
      handlers.finalizeRunArtifacts({
        claimId: 'missing-claim',
        messageId: 'message-1'
      })
    ).rejects.toThrow(/Artifact run claim not found/)
  })

  it('allows finalize replay only for the original message owner', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const runRegistry = new ArtifactRunRegistry()
    const handlers = createArtifactHandlers(repository, runRegistry)

    await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('ok')
    })
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1'
    })

    await handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })

    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-2' })
    ).rejects.toThrow(/already finalized/)
    await expect(
      handlers.finalizeRunArtifacts({ claimId, messageId: 'message-1' })
    ).resolves.toEqual([
      expect.objectContaining({
        name: 'result.txt',
        messageId: 'message-1'
      })
    ])
  })

  it('does not expose message file listing as a renderer IPC handler', async () => {
    const repository = new ArtifactRepository(await createStorageRoot())
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())

    expect('listMessageFiles' in handlers).toBe(false)
  })

  it('resolves copied-message Version descriptors through Provenance only', async () => {
    const descriptors = [
      {
        id: 'version-1',
        artifactId: 'artifact-1',
        versionId: 'version-1',
        versionNumber: 1,
        checksum: 'a'.repeat(64),
        createdAt: '2026-08-04T00:00:00.000Z',
        projectName: 'project-1',
        sessionId: 'source-session-1',
        runId: 'run-1',
        name: 'sin.png',
        mimeType: 'image/png',
        size: 12,
        mtimeMs: 1,
        state: 'finalized' as const
      }
    ]
    const resolveVersionDescriptors = vi.fn().mockResolvedValue(descriptors)
    const handlers = createArtifactHandlers({} as ArtifactRepository, new ArtifactRunRegistry(), {
      provenance: { resolveVersionDescriptors }
    } as never)

    await expect(
      handlers.resolveVersionDescriptors({
        projectId: 'project-1',
        appSessionId: 'branched-session',
        versionIds: ['version-1', 'version-1']
      })
    ).resolves.toEqual(descriptors)
    expect(resolveVersionDescriptors).toHaveBeenCalledWith({
      projectId: 'project-1',
      appSessionId: 'branched-session',
      versionIds: ['version-1', 'version-1']
    })
  })

  it('excludes both prompt-active runs and unfinalized claims from the orphan scan', async () => {
    const listProjectArtifacts = vi.fn().mockResolvedValue([])
    const repository = { listProjectArtifacts } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()

    // A run whose files were emitted and are awaiting the renderer's finalize call — it has left the
    // runtime's prompt-active set but must still be treated as in-flight, not orphaned.
    runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-awaiting-finalize'
    })

    const handlers = createArtifactHandlers(repository, runRegistry, {
      getActiveArtifactRunIds: () => ['run-in-prompt']
    })

    await handlers.listProjectFiles({ projectName: 'default-project' })

    const passedSet = listProjectArtifacts.mock.calls[0][1] as Set<string>
    expect([...passedSet].sort()).toEqual(['run-awaiting-finalize', 'run-in-prompt'])
  })

  it('drops a run from the exclusion set once its claim is finalized', async () => {
    const listProjectArtifacts = vi.fn().mockResolvedValue([])
    const repository = { listProjectArtifacts } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-done'
    })
    runRegistry.markFinalized(claimId, 'message-1')

    const handlers = createArtifactHandlers(repository, runRegistry)
    await handlers.listProjectFiles({ projectName: 'default-project' })

    const passedSet = listProjectArtifacts.mock.calls[0][1] as Set<string>
    expect(passedSet.has('run-done')).toBe(false)
  })
})

describe('artifact IPC handler registration', () => {
  it('creates the default repository rooted at the data root', () => {
    // Line 139: createDefaultArtifactRepository must use resolveDataRoot (artifacts follow the
    // relocatable data root), not the config root. Smoke-check the constructor wiring by reading the
    // private `storageRoot` field the constructor assigns. Do NOT default to ARTIFACT_DATA_ROOT when
    // the field is missing — that would hide a regression where someone passes the config root or
    // stops forwarding resolveDataRoot() entirely.
    const repository = createDefaultArtifactRepository()

    expect(repository).toBeInstanceOf(ArtifactRepository)
    const storedRoot = (repository as unknown as { storageRoot: string }).storageRoot
    expect(storedRoot).toBe(ARTIFACT_DATA_ROOT)
  })

  it('registers every renderer-visible artifact channel exactly once', () => {
    registerArtifactIpcHandlers()

    // Every command and Provenance query must be registered. Anything missing here is invisible to
    // the renderer — a regression we want to catch.
    expect([...ipcHandlers.keys()].sort()).toEqual([
      'artifacts:check-reproduction',
      'artifacts:finalize-run',
      'artifacts:generate-code-reconstruction',
      'artifacts:generate-image',
      'artifacts:get-code-reconstruction',
      'artifacts:get-lineage',
      'artifacts:get-version-execution',
      'artifacts:get-version-messages',
      'artifacts:get-version-provenance',
      'artifacts:get-version-review',
      'artifacts:list-project-files',
      'artifacts:open-file',
      'artifacts:probe-availability',
      'artifacts:read-preview',
      'artifacts:reconcile-pending',
      'artifacts:replay-version',
      'artifacts:resolve-version-descriptors',
      'artifacts:restore-version',
      'artifacts:reveal-file',
      'artifacts:write-user-edited-version'
    ])
  })

  it('shares the injected artifact finalization lock with application commands', async () => {
    let releaseFinalize!: () => void
    const finalizePending = new Promise<ArtifactFile[]>((resolve) => {
      releaseFinalize = () => resolve([])
    })
    const repository = {
      finalizeRunArtifacts: vi.fn().mockReturnValue(finalizePending),
      listMessageFiles: vi.fn().mockResolvedValue([])
    } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1'
    })
    const injected = createArtifactHandlers(repository, runRegistry)
    registerArtifactIpcHandlers(repository, runRegistry, undefined, undefined, undefined, injected)
    const request = { claimId, messageId: 'message-1' }

    const applicationFinalize = injected.finalizeRunArtifacts(request)
    await vi.waitFor(() => expect(repository.finalizeRunArtifacts).toHaveBeenCalledOnce(), {
      timeout: COORDINATION_WINDOW_MS
    })
    const electronFinalize = ipcHandlers.get('artifacts:finalize-run')?.({}, request)
    await Promise.resolve()

    expect(repository.finalizeRunArtifacts).toHaveBeenCalledOnce()
    releaseFinalize()
    await expect(applicationFinalize).resolves.toEqual([])
    await expect(electronFinalize).resolves.toEqual({ ok: true, artifacts: [] })
    expect(repository.finalizeRunArtifacts).toHaveBeenCalledOnce()
    expect(repository.listMessageFiles).toHaveBeenCalledOnce()
  })

  it('preserves an injected handler identity when registration fails', async () => {
    const failure = new Error('registration failed')
    const injected: ArtifactHandlers = {
      replayVersion: vi.fn(),
      checkReproduction: vi.fn(),
      finalizeRunArtifacts: vi.fn(),
      listProjectFiles: vi.fn().mockResolvedValue([]),
      reconcilePendingArtifacts: vi.fn(),
      openFile: vi.fn(),
      revealFile: vi.fn(),
      readPreview: vi.fn(),
      probeAvailability: vi.fn(),
      writeUserEditedVersion: vi.fn(),
      restoreVersion: vi.fn().mockResolvedValue({ status: 'refused', reason: 'not-text' }),
      generateImage: vi.fn(),
      getLineage: vi.fn(),
      getVersionProvenance: vi.fn(),
      getVersionExecution: vi.fn(),
      getVersionMessages: vi.fn(),
      getVersionReview: vi.fn(),
      getCodeReconstruction: vi.fn(),
      generateCodeReconstruction: vi.fn(),
      resolveVersionDescriptors: vi.fn(),
      verifyReading: vi.fn()
    }
    registrationFailure.channel = 'artifacts:finalize-run'
    registrationFailure.error = failure

    expect(() =>
      registerArtifactIpcHandlers(undefined, undefined, undefined, undefined, undefined, injected)
    ).toThrow(failure)

    registrationFailure.channel = undefined
    registrationFailure.error = undefined
    registerArtifactIpcHandlers(undefined, undefined, undefined, undefined, undefined, injected)
    await ipcHandlers.get('artifacts:list-project-files')?.({}, { projectName: 'default-project' })
    expect(injected.listProjectFiles).toHaveBeenCalledOnce()
  })

  it('delegates each registered channel to the matching handler implementation', async () => {
    // Register with lightweight repositories whose methods are spies — this exercises the entire
    // ipcMain.handle -> createArtifactHandlers -> method chain for every channel.
    const finalizeRunArtifacts = vi.fn().mockResolvedValue([])
    const listProjectArtifacts = vi.fn().mockResolvedValue([])
    const reconcilePendingArtifactPaths = vi.fn().mockResolvedValue([])
    const resolveManagedFilePath = vi.fn().mockResolvedValue('/managed/inside.txt')
    const readManagedFilePreview = vi.fn().mockResolvedValue({
      content: 'preview',
      encoding: 'utf8',
      size: 7,
      truncated: false
    })
    const repository = {
      finalizeRunArtifacts,
      listProjectArtifacts,
      reconcilePendingArtifactPaths,
      resolveManagedFilePath,
      readManagedFilePreview
    } as unknown as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1'
    })
    registerArtifactIpcHandlers(repository, runRegistry)

    const finalizeResult = await ipcHandlers.get('artifacts:finalize-run')?.(
      {},
      {
        claimId,
        messageId: 'message-1'
      }
    )
    expect(finalizeResult).toEqual({ ok: true, artifacts: [] })
    expect(finalizeRunArtifacts).toHaveBeenCalledWith({
      projectName: 'default-project',
      sourceSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      messageId: 'message-1'
    })

    await ipcHandlers.get('artifacts:list-project-files')?.(
      {},
      {
        projectName: 'default-project'
      }
    )
    expect(listProjectArtifacts).toHaveBeenCalledWith('default-project', expect.any(Set))

    await ipcHandlers.get('artifacts:reconcile-pending')?.(
      {},
      {
        projectName: 'default-project',
        sessionId: 'session-1',
        messageId: 'message-1',
        pendingPaths: ['/p/.pending/run-1/a.txt']
      }
    )
    expect(reconcilePendingArtifactPaths).toHaveBeenCalledWith({
      projectName: 'default-project',
      sessionId: 'session-1',
      messageId: 'message-1',
      pendingPaths: ['/p/.pending/run-1/a.txt']
    })

    await ipcHandlers.get('artifacts:open-file')?.({}, { path: '/managed/inside.txt' })
    expect(resolveManagedFilePath).toHaveBeenCalledWith({ path: '/managed/inside.txt' })

    await ipcHandlers.get('artifacts:read-preview')?.(
      {},
      {
        path: '/managed/inside.txt',
        maxBytes: 16
      }
    )
    expect(readManagedFilePreview).toHaveBeenCalledWith({
      path: '/managed/inside.txt',
      maxBytes: 16
    })
  })

  it('delegates code reconstruction cache and generation through separate channels', async () => {
    const request = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-1'
    }
    const get = vi.fn().mockResolvedValue({
      state: 'ready',
      language: 'python',
      sourceTruncated: false
    })
    const generate = vi.fn().mockResolvedValue({
      state: 'cached',
      value: {
        code: 'print(1)',
        language: 'python',
        generatedAt: '2026-08-06T00:00:00.000Z',
        frameworkId: 'codex',
        model: 'model-a',
        sourceTruncated: false
      }
    })
    const repository = {} as ArtifactRepository
    const runRegistry = new ArtifactRunRegistry()
    const handlers = createArtifactHandlers(repository, runRegistry, {
      codeReconstruction: { get, generate }
    })
    registerArtifactIpcHandlers(repository, runRegistry, undefined, undefined, undefined, handlers)

    await expect(
      ipcHandlers.get('artifacts:get-code-reconstruction')?.({}, request)
    ).resolves.toMatchObject({ state: 'ready' })
    await expect(
      ipcHandlers.get('artifacts:generate-code-reconstruction')?.({}, request)
    ).resolves.toMatchObject({ state: 'cached' })
    expect(get).toHaveBeenCalledWith(request)
    expect(generate).toHaveBeenCalledWith(request)
  })

  it('returns only the ownership persistence race as a stable IPC failure result', async () => {
    const repository = { finalizeRunArtifacts: vi.fn() } as unknown as ArtifactRepository
    const provenance = {
      finalizeRun: vi
        .fn()
        .mockRejectedValue(
          new ArtifactOwnershipPersistenceRaceError(
            'message-not-durable',
            'The durable graph projection has not caught up with the selected owner.'
          )
        )
    }
    const runRegistry = new ArtifactRunRegistry()
    const claimId = runRegistry.register({
      projectName: 'default-project',
      artifactSessionId: 'artifact-session-1',
      sessionId: 'session-1',
      runId: 'run-1',
      rootFrameId: 'root-frame-1',
      agentFrameId: 'agent-frame-1',
      messageBranchId: 'branch-1',
      runtimeSegmentId: 'runtime-1',
      promptMessageId: 'prompt-1',
      artifactVersionIds: ['version-1']
    })
    registerArtifactIpcHandlers(repository, runRegistry, undefined, provenance as never)

    await expect(
      ipcHandlers.get('artifacts:finalize-run')?.({}, { claimId, messageId: 'message-1' })
    ).resolves.toEqual({
      ok: false,
      code: ARTIFACT_OWNERSHIP_PERSISTENCE_RACE,
      message: 'The durable graph projection has not caught up with the selected owner.'
    })
    expect(repository.finalizeRunArtifacts).not.toHaveBeenCalled()
    expect(runRegistry.resolve(claimId).finalizedMessageId).toBeUndefined()
  })

  it('resolves native Version preview locators through Provenance instead of filesystem paths', async () => {
    const root = await createStorageRoot()
    const contentPath = join(root, 'immutable-content')
    await writeFile(contentPath, 'version bytes')
    const readManagedFilePreview = vi.fn()
    const resolveVersionContent = vi.fn().mockResolvedValue({
      path: contentPath,
      filename: 'result.txt',
      contentType: 'text/plain'
    })
    const handlers = createArtifactHandlers(
      { readManagedFilePreview } as unknown as ArtifactRepository,
      new ArtifactRunRegistry(),
      { provenance: { resolveVersionContent } } as never
    )
    const identity = {
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-2'
    }

    await expect(
      handlers.readPreview({
        path: createArtifactVersionLocator(identity),
        maxBytes: 64
      })
    ).resolves.toMatchObject({ content: 'version bytes', size: 13, truncated: false })
    expect(resolveVersionContent).toHaveBeenCalledWith(identity)
    expect(readManagedFilePreview).not.toHaveBeenCalled()
  })

  it('threads a live getActiveArtifactRunIds closure into list-project-files', async () => {
    // Without getActiveArtifactRunIds the in-flight set defaults to empty. The registry-based
    // unfinalized-claim exclusion is exercised in the main suite; here we pin the runtime-side
    // thread (default vs. supplied) so a regression that loses the dependency is caught.
    const listProjectArtifacts = vi.fn().mockResolvedValue([])
    const repository = { listProjectArtifacts } as unknown as ArtifactRepository
    const activeIds = vi.fn().mockReturnValue(['run-active'])

    registerArtifactIpcHandlers(repository, new ArtifactRunRegistry(), activeIds)
    await ipcHandlers.get('artifacts:list-project-files')?.(
      {},
      {
        projectName: 'default-project'
      }
    )

    expect(activeIds).toHaveBeenCalled()
    const passedSet = listProjectArtifacts.mock.calls[0][1] as Set<string>
    expect([...passedSet]).toEqual(['run-active'])
  })
})

describe('artifact handler edge cases', () => {
  it('throws when the injected openPath returns a non-empty error string', async () => {
    // Lines 88-95: openFile shells out via the (dependency-injected) openPath; a non-empty return
    // value is an OS error message that must be propagated as a thrown Error so the renderer sees it.
    const repository = new ArtifactRepository(await createStorageRoot())
    const openPath = vi.fn().mockResolvedValue('no application is registered for this file type')
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry(), { openPath })
    const artifact = await repository.writePendingFile({
      projectName: 'default-project',
      sessionId: 'artifact-session-1',
      runId: 'run-1',
      filename: 'result.txt',
      source: createInlineSource('ok')
    })

    await expect(handlers.openFile({ path: artifact.path })).rejects.toThrow(
      /no application is registered for this file type/
    )
    expect(openPath).toHaveBeenCalledTimes(1)
  })

  it('delegates reconcilePendingArtifacts through withDataRootWrite and the repository', async () => {
    // Lines 86-87: reconcilePendingArtifacts wraps the repository call in withDataRootWrite so a
    // pending migration can block it. With no migration pending the gate is transparent and the
    // request reaches the repository verbatim.
    const reconcilePendingArtifactPaths = vi.fn().mockResolvedValue([])
    const repository = { reconcilePendingArtifactPaths } as unknown as ArtifactRepository
    const handlers = createArtifactHandlers(repository, new ArtifactRunRegistry())

    const request = {
      projectName: 'default-project',
      sessionId: 'session-1',
      messageId: 'message-1',
      pendingPaths: ['/p/.pending/run-1/a.txt', '/p/.pending/run-1/b.txt']
    }
    await handlers.reconcilePendingArtifacts(request)

    expect(reconcilePendingArtifactPaths).toHaveBeenCalledWith(request)
  })
})

// P10-余: the window's comparison declaration and the folder it picked. Until this existed, `numeric`
// had no producer in the product: the engine could compare numbers within a tolerance, and nothing in
// the app could ever ask it to.
describe('artifact reproduction check — declared comparison and a picked folder', () => {
  const request = {
    projectId: 'project-1',
    appSessionId: 'session-1',
    artifactId: 'artifact-1',
    versionId: 'version-1'
  }

  it('hands the declaration through and lists the picked folder into reproduced files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purescience-reproduced-'))
    try {
      await writeFile(join(directory, 'metrics.csv'), '0.3\n')
      await writeFile(join(directory, 'notes.txt'), 'notes\n')
      await writeFile(join(directory, '.hidden'), 'secret\n')
      const reproduction = vi.fn(
        async (input: RendererReproductionCheckRequest) =>
          input as unknown as ArtifactReproducibilityReport
      )
      const handlers = createArtifactHandlers({} as ArtifactRepository, new ArtifactRunRegistry(), {
        reproduction
      })

      await handlers.checkReproduction({
        ...request,
        reexecute: false,
        reproducedFiles: ['/elsewhere/other.csv'],
        allowedImportRoots: ['/elsewhere'],
        reproducedDirectory: directory,
        declaredComparison: { mode: 'numeric', tolerance: { relative: 1e-6, absolute: 0 } }
      })

      expect(reproduction).toHaveBeenCalledTimes(1)
      const passed = reproduction.mock.calls[0]?.[0] as {
        reproducedFiles: string[]
        allowedImportRoots: string[]
        declaredComparison: unknown
      }
      // Sorted, regular files only, no dotfiles — and the caller's own list is kept, not replaced.
      expect(passed.reproducedFiles).toEqual([
        '/elsewhere/other.csv',
        join(directory, 'metrics.csv'),
        join(directory, 'notes.txt')
      ])
      // The folder the person picked is authorized for this one check; the caller's roots stay.
      expect(passed.allowedImportRoots).toContain('/elsewhere')
      expect(passed.allowedImportRoots).toContain(directory)
      expect(passed.declaredComparison).toEqual({
        mode: 'numeric',
        tolerance: { relative: 1e-6, absolute: 0 }
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('refuses a declaration whose shape cannot be read, instead of calling it "not declared"', async () => {
    const reproduction = vi.fn()
    const handlers = createArtifactHandlers({} as ArtifactRepository, new ArtifactRunRegistry(), {
      reproduction
    })

    await expect(
      handlers.checkReproduction({
        ...request,
        reexecute: false,
        reproducedFiles: [],
        allowedImportRoots: [],
        declaredComparison: { mode: 'numeric', tolerance: { relative: -1, absolute: 0 } } as never
      })
    ).rejects.toThrow(/tolerance-negative/)
    await expect(
      handlers.checkReproduction({
        ...request,
        reexecute: false,
        reproducedFiles: [],
        allowedImportRoots: [],
        declaredComparison: { mode: 'fuzzy' } as never
      })
    ).rejects.toThrow(/mode-unknown/)
    // A refused declaration is a refusal: nothing was checked, so nothing can be reported.
    expect(reproduction).not.toHaveBeenCalled()
  })

  it('refuses a folder holding more files than one check compares', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'purescience-reproduced-many-'))
    try {
      const count = REPRODUCIBILITY_MAX_COMPARED_FILES + 1
      for (let index = 0; index < count; index += 1) {
        await writeFile(join(directory, `out-${index}.csv`), '0\n')
      }
      const reproduction = vi.fn()
      const handlers = createArtifactHandlers({} as ArtifactRepository, new ArtifactRunRegistry(), {
        reproduction
      })

      await expect(
        handlers.checkReproduction({
          ...request,
          reexecute: false,
          reproducedFiles: [],
          allowedImportRoots: [],
          reproducedDirectory: directory
        })
      ).rejects.toThrow(/at most/)
      expect(reproduction).not.toHaveBeenCalled()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
