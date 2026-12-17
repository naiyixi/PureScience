import { shell } from 'electron'

import { ipcMainHandle } from '../ipc-handler-registry'

import {
  ARTIFACT_OWNERSHIP_PERSISTENCE_RACE,
  MAX_ARTIFACT_AVAILABILITY_PATHS,
  type ArtifactFile,
  type ArtifactPreviewResult,
  type FinalizeRunArtifactsResult,
  type GenerateImageArtifactRequest,
  type GenerateImageArtifactResult,
  type ProbeArtifactAvailabilityRequest,
  type ProbeArtifactAvailabilityResult,
  type ResolveArtifactVersionDescriptorsRequest,
  type RestoreArtifactVersionRequest,
  type RestoreArtifactVersionResult
} from '../../shared/artifacts'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ArtifactLineageProvenance,
  ArtifactVersionDescriptor,
  ArtifactVersionExecutionProvenance,
  ArtifactVersionMessagesProvenance,
  ArtifactVersionProvenance,
  ArtifactVersionReviewProvenance,
  GetArtifactLineageRequest,
  GetArtifactVersionProvenanceRequest
} from '../../shared/artifact-provenance'
import type {
  ArtifactCodeReconstructionState,
  GenerateArtifactCodeReconstructionRequest,
  GetArtifactCodeReconstructionRequest
} from '../../shared/artifact-code-reconstruction'
import { parseArtifactVersionLocator } from '../../shared/artifact-provenance'
import type {
  ArtifactReproducibilityReport,
  RendererReproductionCheckRequest
} from '../../shared/reproducibility'
import {
  REPRODUCIBILITY_MAX_COMPARED_FILES,
  sanitizeDeclaredComparison
} from '../../shared/reproducibility'
import type { ReplayVersionRequest, ReplayVersionResult } from '../../shared/artifact-replay'
import type { ReadingVerification, VerifyReadingRequest } from '../../shared/reading-fingerprint'
import type {
  FinalizeRunArtifactsRequest,
  ListProjectArtifactsRequest,
  OpenArtifactFileRequest,
  ReadArtifactPreviewRequest,
  ReconcilePendingArtifactsRequest,
  WriteUserEditedVersionRequest
} from '../../shared/artifacts'
import { resolveDataRoot } from '../storage-root'
import { withDataRootWrite } from '../storage/migration-state'
import { readBoundedManagedFilePreview } from '../managed-file-preview'
import { createLogger, type Logger } from '../logger'
import { ArtifactRepository } from './repository'
import { ArtifactRunRegistry } from './run-registry'
import {
  ArtifactFinalizationProofError,
  ArtifactOwnershipPersistenceRaceError,
  type ArtifactProvenanceRepository
} from './provenance-repository'
import { storeReproductionEvidence } from './reproduction-evidence'

const log = createLogger('artifacts:finalization')

// A restore reads the whole version to publish it again; 8 MB is the ceiling a single edit may carry
// (`readVersionContent` skips anything larger with `too-large` rather than half-restoring it).
const RESTORE_MAX_BYTES = 8 * 1024 * 1024

/**
 * The files inside a folder the person picked for comparison. Only regular files, no dotfiles, sorted —
 * and the same ceiling one check already enforces, raised as a named refusal instead of truncating: a
 * folder holding more than a check can compare is a folder whose extra files the person never saw the app
 * make a decision about.
 */
const listReproducedFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
  if (files.length > REPRODUCIBILITY_MAX_COMPARED_FILES) {
    throw new Error(
      `That folder holds ${files.length} files; one check compares at most ` +
        `${REPRODUCIBILITY_MAX_COMPARED_FILES}. Narrow the folder to the run's own outputs.`
    )
  }
  return files.map((name) => join(directory, name))
}

type ArtifactHandlers = {
  /** Re-runs a recorded version and compares the result with what it recorded producing. */
  replayVersion: (request: ReplayVersionRequest) => Promise<ReplayVersionResult>
  /** Grades a version's reproducibility (R0–R3). Wired from the composition root, same assembly as the agent's. */
  checkReproduction: (
    request: RendererReproductionCheckRequest
  ) => Promise<ArtifactReproducibilityReport>
  finalizeRunArtifacts: (request: FinalizeRunArtifactsRequest) => Promise<ArtifactFile[]>
  listProjectFiles: (request: ListProjectArtifactsRequest) => Promise<ArtifactFile[]>
  reconcilePendingArtifacts: (request: ReconcilePendingArtifactsRequest) => Promise<ArtifactFile[]>
  openFile: (request: OpenArtifactFileRequest) => Promise<void>
  // Same resolution as openFile, but the OS handoff is "show in the file manager". Kept a sibling rather
  // than folded into openFile: the two handoffs fail differently and a reader asking for one must not get
  // the other.
  revealFile: (request: OpenArtifactFileRequest) => Promise<void>
  readPreview: (request: ReadArtifactPreviewRequest) => Promise<ArtifactPreviewResult>
  probeAvailability: (
    request: ProbeArtifactAvailabilityRequest
  ) => Promise<ProbeArtifactAvailabilityResult>
  getLineage: (request: GetArtifactLineageRequest) => Promise<ArtifactLineageProvenance | undefined>
  writeUserEditedVersion: (request: WriteUserEditedVersionRequest) => Promise<ArtifactFile>
  /**
   * Publishes an older Version's text as a NEW Version on the same artifact — 「以这一版为准」 without
   * rewriting history. Refusals keep their reason: a binary version says `not-text`, not "failed".
   */
  restoreVersion: (request: RestoreArtifactVersionRequest) => Promise<RestoreArtifactVersionResult>
  /** The composer's explicit Generate image entry: one provider call, one new finalized Version. */
  generateImage: (request: GenerateImageArtifactRequest) => Promise<GenerateImageArtifactResult>
  getVersionProvenance: (
    request: GetArtifactVersionProvenanceRequest
  ) => Promise<ArtifactVersionProvenance>
  /**
   * Re-issue a reading this process recorded and report what came back. Supplied by the composition,
   * which owns the data root the readings live under — this factory owns Version rows, not the
   * connector journal.
   */
  verifyReading: (request: VerifyReadingRequest) => Promise<ReadingVerification>
  getVersionExecution: (
    request: GetArtifactVersionProvenanceRequest
  ) => Promise<ArtifactVersionExecutionProvenance>
  getVersionMessages: (
    request: GetArtifactVersionProvenanceRequest
  ) => Promise<ArtifactVersionMessagesProvenance>
  getVersionReview: (
    request: GetArtifactVersionProvenanceRequest
  ) => Promise<ArtifactVersionReviewProvenance>
  getCodeReconstruction: (
    request: GetArtifactCodeReconstructionRequest
  ) => Promise<ArtifactCodeReconstructionState>
  generateCodeReconstruction: (
    request: GenerateArtifactCodeReconstructionRequest
  ) => Promise<ArtifactCodeReconstructionState>
  resolveVersionDescriptors: (
    request: ResolveArtifactVersionDescriptorsRequest
  ) => Promise<ArtifactVersionDescriptor[]>
}

type ArtifactHandlerDependencies = {
  openPath?: (path: string) => Promise<string>
  reveal?: (path: string) => void
  logger?: Pick<Logger, 'error' | 'info'>
  // Run ids of turns in flight right now (live runtime state). Their pending files are still being
  // written, so the orphan scan excludes them; a crashed run is absent here and correctly surfaces.
  getActiveArtifactRunIds?: () => string[]
  /** 复现检查的装配在 composition root 里（要用 data root、解释器解析、隔离重跑），这里只转发。 */
  reproduction?: (
    request: RendererReproductionCheckRequest
  ) => Promise<ArtifactReproducibilityReport>
  withSessionMutation?: <Result>(
    projectId: string,
    sessionId: string,
    mutation: () => Promise<Result>,
    label?: string
  ) => Promise<Result>
  provenance?: Pick<
    ArtifactProvenanceRepository,
    | 'finalizeRun'
    | 'getLineage'
    | 'writeUserEditedVersion'
    | 'readVersionContent'
    | 'readVersionContentForRestore'
    | 'getVersionProvenance'
    | 'getVersionCore'
    | 'getVersionExecution'
    | 'getVersionMessages'
    | 'getVersionReview'
    | 'resolveVersionDescriptors'
    | 'resolveVersionContent'
    | 'resolveVersionPaths'
    | 'listUnpublishedProjectVersions'
  >
  verifyReading?: (request: VerifyReadingRequest) => Promise<ReadingVerification>
  // Uploads carry their own locator (`upload-version:<project>/<session>/<version>`) and live under the
  // uploads root, which the artifact-root resolver refuses by design. Supplied by the composition, which
  // owns the upload repository: without it every uploaded file read as missing — the tile was badged
  // "Missing" and every action on it, OCR included, was disabled.
  resolveUploadPath?: (
    request: { path: string },
    scope: { projectId?: string; sessionId?: string }
  ) => Promise<string>
  codeReconstruction?: {
    get(request: GetArtifactCodeReconstructionRequest): Promise<ArtifactCodeReconstructionState>
    generate(
      request: GenerateArtifactCodeReconstructionRequest
    ): Promise<ArtifactCodeReconstructionState>
  }
  /** Re-running a recorded version and comparing the result with what it recorded producing. */
  replay?: {
    replayVersion: (request: ReplayVersionRequest) => Promise<ReplayVersionResult>
  }
  /** The Generate image action's provider call + Version write; wired from the composition root. */
  generateImage?: (request: GenerateImageArtifactRequest) => Promise<GenerateImageArtifactResult>
}

// Serializes finalization per claim so duplicate renderer event processing cannot move files twice.
const withClaimLock = async <Result>(
  locks: Map<string, Promise<void>>,
  claimId: string,
  action: () => Promise<Result>
): Promise<Result> => {
  const previous = locks.get(claimId) ?? Promise.resolve()
  let release!: () => void
  const current = previous.then(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )

  locks.set(claimId, current)
  await previous

  try {
    return await action()
  } finally {
    release()

    if (locks.get(claimId) === current) {
      locks.delete(claimId)
    }
  }
}

// Creates artifact handlers with injectable dependencies for tests and Electron shell integration.
const createArtifactHandlers = (
  repository: ArtifactRepository,
  runRegistry: ArtifactRunRegistry,
  dependencies: ArtifactHandlerDependencies = {}
): ArtifactHandlers => {
  const finalizeLocks = new Map<string, Promise<void>>()
  const openPath =
    dependencies.openPath ?? ((filePath: string): Promise<string> => shell.openPath(filePath))
  const reveal =
    dependencies.reveal ?? ((filePath: string): void => shell.showItemInFolder(filePath))
  const getActiveArtifactRunIds = dependencies.getActiveArtifactRunIds ?? ((): string[] => [])

  // Both OS handoffs (open, reveal) must be reached through the same resolution: a preview item carries
  // either an immutable Version locator or a managed path, and neither is a filesystem path the shell may
  // be handed directly. Resolving here keeps `shell.*` from ever seeing an unmanaged location — and keeps
  // the two actions from drifting apart (reveal used to be wired to the raw preview handle, which is a
  // locator, so the file manager was asked to show a path that is not a path).
  const resolveOsHandoffPath = async (request: OpenArtifactFileRequest): Promise<string> => {
    const versionIdentity = parseArtifactVersionLocator(request.path)
    const filePath = versionIdentity
      ? await dependencies.provenance
          ?.resolveVersionContent(versionIdentity)
          .then((resolved) => resolved.path)
      : await repository.resolveManagedFilePath(request)
    if (!filePath) throw new Error('Artifact Provenance is not configured.')
    return filePath
  }

  // A pending run must be treated as in-flight (not orphaned) for its whole lifecycle: while the prompt
  // runs (getActiveArtifactRunIds), AND after stop while its claim awaits the renderer's finalize call
  // (runRegistry unfinalized claims) — the run leaves the runtime's active set at stop, before finalize.
  const inFlightRunIds = (): Set<string> =>
    new Set([...getActiveArtifactRunIds(), ...runRegistry.getUnfinalizedRunIds()])

  return {
    finalizeRunArtifacts: (request) =>
      withDataRootWrite(() =>
        withClaimLock(finalizeLocks, request.claimId, () => {
          const claim = runRegistry.resolve(request.claimId)
          const finalize = (): Promise<ArtifactFile[]> =>
            finalizeRunArtifacts(
              repository,
              runRegistry,
              request,
              dependencies.provenance,
              dependencies.logger ?? log
            )
          return dependencies.withSessionMutation
            ? dependencies.withSessionMutation(
                claim.projectName,
                claim.sessionId,
                finalize,
                'finalize-run-artifacts'
              )
            : finalize()
        })
      ),
    listProjectFiles: async (request) => {
      const files = await repository.listProjectArtifacts(request.projectName, inFlightRunIds())
      // A produced-but-never-published Version is absent from the compatibility listing. Show it anyway,
      // named for what it is, so "the run produced this file" and "this file became an artifact" cannot
      // be mistaken for each other. Without a Provenance authority there is nothing extra to add.
      if (!dependencies.provenance?.listUnpublishedProjectVersions) return files
      const unpublished = await dependencies.provenance.listUnpublishedProjectVersions(
        request.projectName
      )
      return [
        ...files,
        ...unpublished.map((version) => ({ ...version, publication: 'unpublished' as const }))
      ]
    },
    reconcilePendingArtifacts: (request) =>
      withDataRootWrite(() => repository.reconcilePendingArtifactPaths(request)),
    openFile: async (request) => {
      // Resolve through the repository first so shell.openPath never sees unmanaged locations.
      const filePath = await resolveOsHandoffPath(request)
      const openError = await openPath(filePath)

      if (openError) {
        throw new Error(openError)
      }
    },
    revealFile: async (request) => {
      reveal(await resolveOsHandoffPath(request))
    },
    readPreview: async (request) => {
      const versionIdentity = parseArtifactVersionLocator(request.path)
      if (!versionIdentity) return repository.readManagedFilePreview(request)
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      const { path } = await dependencies.provenance.resolveVersionContent(versionIdentity)
      return readBoundedManagedFilePreview(path, request, 'Invalid artifact preview encoding.')
    },
    probeAvailability: async (request) => {
      const items = Array.isArray(request?.items) ? request.items : []
      // Valid entries first, then dedupe by path: a malformed duplicate must not evict a good one.
      const managedSources = new Set(['artifact', 'upload', 'notebook-input'])
      const valid = items.filter(
        (item): item is (typeof items)[number] =>
          typeof item?.path === 'string' && item.path.length > 0 && managedSources.has(item.source)
      )
      const unique = [...new Map(valid.map((item) => [item.path, item])).values()]
      if (unique.length > MAX_ARTIFACT_AVAILABILITY_PATHS) {
        throw new Error(`At most ${MAX_ARTIFACT_AVAILABILITY_PATHS} paths may be probed at once.`)
      }
      if (unique.length === 0) return { unavailable: [] }

      // File-system path per request path. Locators (what a transcript card carries) resolve for the whole
      // batch in one query and read nothing; managed paths are resolved by the existing path check, which
      // touches no database at all.
      const resolved = new Map<string, string>()
      const locatorsByProject = new Map<string, Array<{ path: string; versionId: string }>>()
      for (const item of unique) {
        const identity = parseArtifactVersionLocator(item.path)
        if (!identity) {
          // An upload is addressed by its own locator and resolved through the upload repository, which is
          // the only layer that can answer for the uploads root. Asking the artifact resolver instead made
          // every upload unresolvable, so the window showed each one as Missing.
          const resolveUploadPath = dependencies.resolveUploadPath
          if (item.source === 'upload' && resolveUploadPath) {
            try {
              resolved.set(
                item.path,
                await resolveUploadPath(
                  { path: item.path },
                  { projectId: item.projectId, sessionId: item.sessionId }
                )
              )
            } catch {
              // Unresolvable is an answer, not an error: the caller is asking whether it exists.
            }
            continue
          }
          try {
            resolved.set(item.path, await repository.resolveManagedFilePath({ path: item.path }))
          } catch {
            // Unresolvable is an answer, not an error: the caller is asking whether it exists.
          }
          continue
        }
        const bucket = locatorsByProject.get(identity.projectId) ?? []
        bucket.push({ path: item.path, versionId: identity.versionId })
        locatorsByProject.set(identity.projectId, bucket)
      }
      if (locatorsByProject.size > 0) {
        if (!dependencies.provenance?.resolveVersionPaths) {
          throw new Error('Artifact Provenance is not configured.')
        }
        for (const [projectId, entries] of locatorsByProject) {
          const paths = await dependencies.provenance.resolveVersionPaths({
            projectId,
            // Many cards can point at the same version; the id travels once.
            versionIds: [...new Set(entries.map((entry) => entry.versionId))]
          })
          for (const entry of entries) {
            const filePath = paths.get(entry.versionId)
            if (filePath) resolved.set(entry.path, filePath)
          }
        }
      }

      const missing = new Set<string>()
      await Promise.all(
        unique.map(async (item) => {
          const filePath = resolved.get(item.path)
          if (!filePath) {
            missing.add(item.path)
            return
          }
          const present = await stat(filePath)
            .then((stats) => stats.isFile())
            .catch(() => false)
          if (!present) missing.add(item.path)
        })
      )
      // Answered in the order they were asked, so a caller can map the result back position by position.
      return { unavailable: unique.map((item) => item.path).filter((path) => missing.has(path)) }
    },
    getLineage: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      return dependencies.provenance.getLineage(request)
    },
    writeUserEditedVersion: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      const write = (): Promise<ArtifactFile> =>
        dependencies.provenance!.writeUserEditedVersion(request)
      return dependencies.withSessionMutation
        ? dependencies.withSessionMutation(
            request.projectId,
            request.appSessionId,
            write,
            'write-user-edited-version'
          )
        : write()
    },
    restoreVersion: async (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      const provenance = dependencies.provenance
      // The restore reader, not the comparison one: putting an image Version back means writing its
      // bytes, and the comparison reader declines binary by design.
      const recorded = await provenance.readVersionContentForRestore(
        { projectId: request.projectId, versionId: request.versionId },
        RESTORE_MAX_BYTES
      )
      if (recorded.state !== 'read') return { status: 'refused', reason: recorded.reason }
      const write = (): Promise<ArtifactFile> =>
        provenance.writeUserEditedVersion({
          projectId: request.projectId,
          appSessionId: request.appSessionId,
          artifactStorageSessionId: request.artifactStorageSessionId,
          sourceVersionId: request.versionId,
          content: recorded.content,
          encoding: recorded.encoding ?? 'utf8',
          ...(recorded.contentType ? { contentType: recorded.contentType } : {})
        })
      // Same lock as an edit: a restore is a write on the session and must not race one.
      const version = dependencies.withSessionMutation
        ? await dependencies.withSessionMutation(
            request.projectId,
            request.appSessionId,
            write,
            'restore-artifact-version'
          )
        : await write()
      return { status: 'restored', version }
    },
    verifyReading: (request) => {
      if (!dependencies.verifyReading) throw new Error('Reading verification is not configured.')
      return dependencies.verifyReading(request)
    },
    getVersionProvenance: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      // One Version, read by the window's provenance panel. The readings travel with this answer: a
      // number in a report has to be walkable back to the bytes in the window, not only inside the
      // repository — the projection said so and nothing rendered it. `getVersionCore` (read in bulk, one
      // call per card) keeps refusing the journal for exactly that reason; here it is one file read.
      return dependencies.provenance.getVersionProvenance(request, {
        execution: false,
        messages: false,
        review: false,
        readings: true
      })
    },
    getVersionExecution: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      return dependencies.provenance.getVersionExecution(request)
    },
    getVersionMessages: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      return dependencies.provenance.getVersionMessages(request)
    },
    getVersionReview: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      return dependencies.provenance.getVersionReview(request)
    },
    getCodeReconstruction: (request) => {
      if (!dependencies.codeReconstruction) {
        throw new Error('Artifact code reconstruction is not configured.')
      }
      return dependencies.codeReconstruction.get(request)
    },
    generateCodeReconstruction: (request) => {
      const codeReconstruction = dependencies.codeReconstruction
      if (!codeReconstruction) {
        throw new Error('Artifact code reconstruction is not configured.')
      }
      // Hold one migration lease across evidence reads, model work, and the cache commit so a data
      // root move cannot switch beneath an in-flight reconstruction.
      return withDataRootWrite(() => codeReconstruction.generate(request))
    },
    resolveVersionDescriptors: (request) => {
      if (!dependencies.provenance) throw new Error('Artifact Provenance is not configured.')
      return dependencies.provenance.resolveVersionDescriptors(request)
    },
    checkReproduction: async (request) => {
      const run = dependencies.reproduction
      if (!run) {
        return Promise.reject(
          new Error('Reproducibility grading is not configured in this build of the app.')
        )
      }
      // 声明先过形状：形状不对是调用方的错，不是「没有声明」—— 后者会悄悄把一次误会读成「未比对」。
      const declared = sanitizeDeclaredComparison(request.declaredComparison)
      if (!declared.ok) {
        throw new Error(
          `The declared comparison cannot be used (${declared.reason}). ` +
            'Its mode must be "text" or "numeric", and any tolerance must be a finite number ≥ 0.'
        )
      }

      // 人在窗口里选的那个文件夹：主进程来列，因为窗口自己没有目录读取，而「把猜测出来的路径交给
      // 观察器」等于让这段代码替用户授权文件。列出来的只是候选，每一份仍要过观察器与配方配对。
      const directory = request.reproducedDirectory?.trim() || undefined
      const fromDirectory = directory === undefined ? [] : await listReproducedFiles(directory)
      const reproducedFiles = [...(request.reproducedFiles ?? []), ...fromDirectory]
      const allowedImportRoots =
        directory === undefined
          ? request.allowedImportRoots
          : [...new Set([...(request.allowedImportRoots ?? []), directory])]

      const report = await run({
        ...request,
        reproducedFiles,
        ...(allowedImportRoots ? { allowedImportRoots } : {}),
        ...(declared.value ? { declaredComparison: declared.value } : {})
      })

      // 人选的文件夹就是这次重跑的证据。检查读过的文件在这里落一份副本（按会话 + 版本），full 包
      // 才有东西可带 —— 在此之前 `readReproductionOutputs` 在生产里没人提供，每个 full 包都写
      // `reproduction-outputs-unavailable`，而证据刚刚就在这个文件夹里。落盘失败不影响这次检查的
      // 结论：检查本身已经完成，缺的是包里的那一份，且它会被写进日志而不是被静默跳过。
      if (directory !== undefined) {
        try {
          const stored = await storeReproductionEvidence({
            dataRoot: resolveDataRoot(),
            projectId: request.projectId,
            sessionId: request.appSessionId,
            versionId: request.versionId,
            checkedAt: report.checkedAt,
            verdict: report.verdict,
            directory,
            comparisons: report.comparisons
          })
          if (stored.stored.length > 0 || stored.skipped.length > 0) {
            log.info(
              `reproduction evidence: kept ${stored.stored.length} file(s) for ${request.versionId}, ` +
                `skipped ${stored.skipped.length}`
            )
          }
        } catch (error) {
          log.error(
            `reproduction evidence: could not keep the files for ${request.versionId}`,
            error instanceof Error ? error.message : String(error)
          )
        }
      }

      return report
    },
    replayVersion: (request) => {
      if (!dependencies.replay) throw new Error('Artifact replay is not configured.')
      return dependencies.replay.replayVersion(request)
    },
    generateImage: (request) => {
      const generateImage = dependencies.generateImage
      if (!generateImage) throw new Error('Image generation is not configured in this build.')
      // Same session lock as an edit or restore: this writes a Version on the session.
      return dependencies.withSessionMutation
        ? dependencies.withSessionMutation(
            request.projectId,
            request.sessionId,
            () => generateImage(request),
            'artifact-generate-image'
          )
        : generateImage(request)
    }
  }
}

// A finalize that loses the durability race must wait for the writer, not fail the turn. Real run
// (2026-10-19, 04:52:38): the artifact was written and readable, both immediate attempts threw
// ArtifactOwnershipPersistenceRaceError ("message is not durable yet"), and the run was reported
// failed. The retry is bounded, applies only to that race, and is safe: every attempt re-validates
// the same ownership proof, so a later attempt that wins cannot publish bytes the first would reject.
const FINALIZE_RACE_RETRY_DELAYS_MS = [50, 150, 400] as const

// What one provenance attempt needed before it settled. `retries` and `waitedMs` are recorded, not just
// used: a finalize that only succeeds after the renderer's own retry has to say whether this loop helped
// at all, since "the race resolved while we slept" and "the race could only resolve after we returned"
// look identical in the log otherwise (measured 2026-10-23: 36 claims exhausted all three retries and
// were then published by the caller's next attempt).
//
// The sink is separate from the return value on purpose: when the retries are exhausted the loop THROWS,
// and a return value would lose exactly the reading that matters most (3 retries, 600 ms spent, still
// failed). The caller therefore owns the counters and reads them on both paths.
type ProvenanceFinalizationCost = { retries: number; waitedMs: number }
type ProvenanceFinalization = { artifacts: ArtifactFile[] } & ProvenanceFinalizationCost

const finalizeProvenanceWithRaceRetry = async (
  provenance: Pick<ArtifactProvenanceRepository, 'finalizeRun'>,
  request: Parameters<ArtifactProvenanceRepository['finalizeRun']>[0],
  cost: ProvenanceFinalizationCost = { retries: 0, waitedMs: 0 }
): Promise<ProvenanceFinalization> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { artifacts: await provenance.finalizeRun(request), ...cost }
    } catch (error) {
      const delay = FINALIZE_RACE_RETRY_DELAYS_MS[attempt]
      if (delay === undefined || !(error instanceof ArtifactOwnershipPersistenceRaceError)) {
        throw error
      }
      cost.retries += 1
      cost.waitedMs += delay
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

// Turns a runtime claim into message-owned files and permits idempotent replay for the same message.
export const finalizeRunArtifacts = async (
  repository: ArtifactRepository,
  runRegistry: ArtifactRunRegistry,
  request: FinalizeRunArtifactsRequest,
  provenance?: Pick<ArtifactProvenanceRepository, 'finalizeRun'>,
  logger: Pick<Logger, 'error' | 'info'> = log
): Promise<ArtifactFile[]> => {
  const claim = runRegistry.resolve(request.claimId)

  if (claim.finalizedMessageId) {
    // A retry for the same message should return the final list; a different message is a bug.
    if (claim.finalizedMessageId !== request.messageId) {
      throw new Error(
        `Artifact run claim already finalized for message: ${claim.finalizedMessageId}`
      )
    }

    return repository.listMessageFiles({
      projectName: claim.projectName,
      sessionId: claim.sessionId,
      messageId: request.messageId
    })
  }

  // Counted before any work so an attempt that fails early still advances the ordinal the retry reports.
  const attempt = runRegistry.noteFinalizeAttempt(request.claimId)

  let durableFinalizationCompleted = false
  let compatibilityPublicationCompleted = false
  let provenanceRetries = 0
  let provenanceWaitedMs = 0
  // Owned by this call, not by the retry loop: the loop throws when it exhausts its delays, and those
  // counters are the whole reading of a failed attempt.
  const provenanceCost: ProvenanceFinalizationCost = { retries: 0, waitedMs: 0 }
  let stage: 'durable-finalization' | 'compatibility-publication' = 'durable-finalization'

  try {
    let provenanceArtifacts: ArtifactFile[] | undefined
    let provenanceRequest: Parameters<ArtifactProvenanceRepository['finalizeRun']>[0] | undefined
    if (provenance) {
      if (
        !claim.rootFrameId ||
        !claim.agentFrameId ||
        !claim.messageBranchId ||
        !claim.runtimeSegmentId ||
        !claim.promptMessageId
      ) {
        throw new ArtifactFinalizationProofError(
          'provenance-context-incomplete',
          'Artifact run claim is missing complete provenance context.'
        )
      }
      if (!claim.artifactVersionIds || claim.artifactVersionIds.length === 0) {
        throw new ArtifactFinalizationProofError(
          'claim-version-ids-missing',
          'Artifact run claim is missing exact Artifact Version ids.'
        )
      }
      provenanceRequest = {
        projectId: claim.projectName,
        appSessionId: claim.sessionId,
        artifactRunId: claim.runId,
        artifactVersionIds: [...claim.artifactVersionIds],
        rootFrameId: claim.rootFrameId,
        agentFrameId: claim.agentFrameId,
        messageBranchId: claim.messageBranchId,
        runtimeSegmentId: claim.runtimeSegmentId,
        promptMessageId: claim.promptMessageId,
        messageId: request.messageId
      }
      // Commit the complete provenance proof and immutable message ownership before compatibility bytes
      // move. A later compatibility failure is retryable because the prepared marker remains durable.
      const provenanceFinalization = await finalizeProvenanceWithRaceRetry(
        provenance,
        provenanceRequest,
        provenanceCost
      )
      provenanceArtifacts = provenanceFinalization.artifacts
      provenanceRetries = provenanceFinalization.retries
      provenanceWaitedMs = provenanceFinalization.waitedMs
      durableFinalizationCompleted = true
    }

    stage = 'compatibility-publication'
    // Publish compatibility bytes only after the complete provenance transaction succeeds. The move is
    // idempotent, so a finalized-but-unlinked run can replay here or during prepared-marker recovery.
    const artifacts = await repository.finalizeRunArtifacts({
      projectName: claim.projectName,
      sourceSessionId: claim.artifactSessionId,
      sessionId: claim.sessionId,
      runId: claim.runId,
      messageId: request.messageId,
      ...(claim.artifactVersionIds ? { artifactVersionIds: claim.artifactVersionIds } : {}),
      ...(claim.rootFrameId &&
      claim.agentFrameId &&
      claim.messageBranchId &&
      claim.runtimeSegmentId &&
      claim.promptMessageId
        ? {
            provenanceContext: {
              rootFrameId: claim.rootFrameId,
              agentFrameId: claim.agentFrameId,
              messageBranchId: claim.messageBranchId,
              runtimeSegmentId: claim.runtimeSegmentId,
              promptMessageId: claim.promptMessageId
            }
          }
        : {})
    })
    compatibilityPublicationCompleted = true

    runRegistry.markFinalized(request.claimId, request.messageId)

    const publishedArtifacts = provenanceArtifacts ?? artifacts
    // The one line the failure record was missing: which attempt published this claim, and how much of
    // this attempt went into waiting. `recovered` is only present when an earlier attempt failed, so a
    // reading can count recovered claims without re-joining every failure row by claimId.
    logger.info('artifact finalization completed', {
      claimId: request.claimId,
      artifactRunId: claim.runId,
      messageId: request.messageId,
      attempt,
      provenanceRetries,
      provenanceWaitedMs,
      artifactCount: publishedArtifacts.length,
      ...(attempt > 1 ? { recovered: true } : {})
    })

    return publishedArtifacts
  } catch (error) {
    const failureKind =
      error instanceof ArtifactOwnershipPersistenceRaceError
        ? ARTIFACT_OWNERSHIP_PERSISTENCE_RACE
        : error instanceof ArtifactFinalizationProofError
          ? 'invalid-proof'
          : 'operational-failure'
    logger.error('artifact finalization attempt failed', {
      stage,
      failureKind,
      // Which proof rule refused the claim. A terminal proof rejection is not retryable, so this code is
      // the whole actionable content of the line: without it the reader can only see "invalid-proof" and
      // has to reproduce the run to learn anything (the same claim also retried 15 times silently before
      // this field existed). Bounded to the closed union in `provenance-repository`, so no id or path
      // reaches the log through it.
      ...(error instanceof ArtifactFinalizationProofError ? { proofCause: error.proofCause } : {}),
      durableFinalizationCompleted,
      compatibilityPublicationCompleted,
      attempt,
      // Read from the sink as well: a failed attempt that exhausted the retry loop never returns, so the
      // return value alone would report 0 retries for the case that spent all 600 ms.
      provenanceRetries: Math.max(provenanceRetries, provenanceCost.retries),
      provenanceWaitedMs: Math.max(provenanceWaitedMs, provenanceCost.waitedMs),
      claimId: request.claimId,
      artifactRunId: claim.runId,
      messageId: request.messageId,
      ...(claim.artifactVersionIds ? { artifactVersionIds: [...claim.artifactVersionIds] } : {}),
      ...(claim.rootFrameId ? { rootFrameId: claim.rootFrameId } : {}),
      ...(claim.agentFrameId ? { agentFrameId: claim.agentFrameId } : {}),
      ...(claim.messageBranchId ? { messageBranchId: claim.messageBranchId } : {}),
      ...(claim.runtimeSegmentId ? { runtimeSegmentId: claim.runtimeSegmentId } : {}),
      ...(claim.promptMessageId ? { promptMessageId: claim.promptMessageId } : {})
    })
    throw error
  }
}

// Artifacts are data-class: they follow the configurable data root (defaults to the config root).
const createDefaultArtifactRepository = (): ArtifactRepository =>
  new ArtifactRepository(resolveDataRoot())

// Registers the renderer-visible artifact commands without exposing internal message-file listing.
const registerArtifactIpcHandlers = (
  repository = createDefaultArtifactRepository(),
  runRegistry = new ArtifactRunRegistry(),
  getActiveArtifactRunIds?: () => string[],
  provenance?: Pick<
    ArtifactProvenanceRepository,
    | 'finalizeRun'
    | 'getLineage'
    | 'writeUserEditedVersion'
    | 'readVersionContent'
    | 'readVersionContentForRestore'
    | 'getVersionProvenance'
    | 'getVersionCore'
    | 'getVersionExecution'
    | 'getVersionMessages'
    | 'getVersionReview'
    | 'resolveVersionDescriptors'
    | 'resolveVersionContent'
    | 'resolveVersionPaths'
    | 'listUnpublishedProjectVersions'
  >,
  withSessionMutation?: ArtifactHandlerDependencies['withSessionMutation'],
  handlers: ArtifactHandlers = createArtifactHandlers(repository, runRegistry, {
    getActiveArtifactRunIds,
    provenance,
    withSessionMutation
  })
): void => {
  ipcMainHandle(
    'artifacts:finalize-run',
    async (_event, request: FinalizeRunArtifactsRequest): Promise<FinalizeRunArtifactsResult> => {
      try {
        return { ok: true, artifacts: await handlers.finalizeRunArtifacts(request) }
      } catch (error) {
        if (!(error instanceof ArtifactOwnershipPersistenceRaceError)) throw error
        return {
          ok: false,
          code: ARTIFACT_OWNERSHIP_PERSISTENCE_RACE,
          message: error.message
        }
      }
    }
  )
  ipcMainHandle('artifacts:list-project-files', (_event, request: ListProjectArtifactsRequest) =>
    handlers.listProjectFiles(request)
  )
  ipcMainHandle(
    'artifacts:reconcile-pending',
    (_event, request: ReconcilePendingArtifactsRequest) =>
      handlers.reconcilePendingArtifacts(request)
  )
  ipcMainHandle('artifacts:open-file', (_event, request: OpenArtifactFileRequest) =>
    handlers.openFile(request)
  )
  ipcMainHandle('artifacts:reveal-file', (_event, request: OpenArtifactFileRequest) =>
    handlers.revealFile(request)
  )
  ipcMainHandle(
    'artifacts:write-user-edited-version',
    (_event, request: WriteUserEditedVersionRequest) => handlers.writeUserEditedVersion(request)
  )
  ipcMainHandle('artifacts:restore-version', (_event, request: RestoreArtifactVersionRequest) =>
    handlers.restoreVersion(request)
  )
  ipcMainHandle('artifacts:generate-image', (_event, request: GenerateImageArtifactRequest) =>
    handlers.generateImage(request)
  )
  ipcMainHandle('artifacts:read-preview', (_event, request: ReadArtifactPreviewRequest) =>
    handlers.readPreview(request)
  )
  ipcMainHandle(
    'artifacts:probe-availability',
    (_event, request: ProbeArtifactAvailabilityRequest) => handlers.probeAvailability(request)
  )
  ipcMainHandle('artifacts:get-lineage', (_event, request: GetArtifactLineageRequest) =>
    handlers.getLineage(request)
  )
  ipcMainHandle(
    'artifacts:get-version-provenance',
    (_event, request: GetArtifactVersionProvenanceRequest) => handlers.getVersionProvenance(request)
  )
  ipcMainHandle(
    'artifacts:get-version-execution',
    (_event, request: GetArtifactVersionProvenanceRequest) => handlers.getVersionExecution(request)
  )
  ipcMainHandle(
    'artifacts:get-version-messages',
    (_event, request: GetArtifactVersionProvenanceRequest) => handlers.getVersionMessages(request)
  )
  ipcMainHandle(
    'artifacts:get-version-review',
    (_event, request: GetArtifactVersionProvenanceRequest) => handlers.getVersionReview(request)
  )
  ipcMainHandle(
    'artifacts:get-code-reconstruction',
    (_event, request: GetArtifactCodeReconstructionRequest) =>
      handlers.getCodeReconstruction(request)
  )
  ipcMainHandle(
    'artifacts:generate-code-reconstruction',
    (_event, request: GenerateArtifactCodeReconstructionRequest) =>
      handlers.generateCodeReconstruction(request)
  )
  ipcMainHandle(
    'artifacts:resolve-version-descriptors',
    (_event, request: ResolveArtifactVersionDescriptorsRequest) =>
      handlers.resolveVersionDescriptors(request)
  )
  ipcMainHandle('artifacts:replay-version', (_event, request: ReplayVersionRequest) =>
    handlers.replayVersion(request)
  )
  ipcMainHandle(
    'artifacts:check-reproduction',
    (_event, request: RendererReproductionCheckRequest) => handlers.checkReproduction(request)
  )
}

export { createArtifactHandlers, createDefaultArtifactRepository, registerArtifactIpcHandlers }
export type { ArtifactHandlers }
