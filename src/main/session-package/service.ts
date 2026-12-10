import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { PersistedChatSession } from '../../shared/session-persistence'
import type { SessionPackageManifest, SessionPackageMode } from '../../shared/session-package'
import type { PackageSigner } from './signing'
import { createSessionPackage, type SessionPackageFile } from './export'
import { buildToolCallReadings } from './tool-readings'

// Everything the exporter needs from the rest of the app. Ports rather than direct imports so the
// wiring step can point them at the real stores and the tests can drive real files without a database.
export type SessionPackagePorts = {
  /**
   * 本机签名身份。缺席就导出未签名包 —— 导出不替调用方决定要不要暴露作者身份，
   * 但给了就必须签，否则「能签」和「导出会签」之间还隔着一个手工步骤。
   */
  signer?: PackageSigner
  loadSession: (
    projectId: string,
    sessionId: string
  ) => Promise<
    | { status: 'found'; session: PersistedChatSession }
    | { status: 'missing' }
    | { status: 'unreadable' }
  >
  /**
   * 这次会话跑过的 Notebook 运行里，带风险回执的那些。缺席 = 不携带这一半（老包、或没有运行过），
   * 一页纸据此写 `not carried`，绝不写成「没风险」。
   */
  readNotebookRiskReceipts?: (request: { projectId: string; sessionId: string }) => Promise<
    readonly {
      runId: string
      riskReview?: {
        verdict: 'allow' | 'review'
        ruleSetVersion: string
        codeHash: string
        hits?: readonly unknown[]
      }
    }[]
  >
  /** Review records for the session, exactly as the reviewer store holds them. */
  listReviews: (sessionId: string) => Promise<readonly unknown[]>
  /** Human-pinned evidence rows for the session. */
  listEvidence: (sessionId: string) => Promise<readonly unknown[]>
  /** Citations captured for the session (GB/T text travels inside them). */
  listCitations: (sessionId: string) => Promise<readonly unknown[]>
  /** The session's files, already read into bytes, under `files/…` package paths — plus the ones that
   * could not be read, named so the package can say which file it lost. */
  listFiles: (request: {
    projectId: string
    sessionId: string
  }) => Promise<{ files: readonly SessionPackageFile[]; unreadable: readonly string[] }>
  /**
   * How many files the session has, without reading them. An essential package omits the files but must
   * still tell its reader how many stayed behind.
   */
  countFiles?: (request: { projectId: string; sessionId: string }) => Promise<number>
  /** The project's reference-library PDFs, read into bytes under `references/…` paths. Optional: an app
   * without a reference library exports exactly as before. */
  listReferenceFiles?: (request: {
    projectId: string
  }) => Promise<{ files: readonly SessionPackageFile[]; unreadable: readonly string[] }>
  /** How many reference PDFs the project has, without reading them (essential mode names the count). */
  countReferenceFiles?: (request: { projectId: string }) => Promise<number>
  readEnvironment?: (request: {
    projectId: string
    sessionId: string
  }) => Promise<unknown | undefined>
  readReproductionOutputs?: (request: {
    projectId: string
    sessionId: string
  }) => Promise<readonly SessionPackageFile[]>
  appVersion: string
  now?: () => Date
}

export type ExportSessionPackageRequest = {
  projectId: string
  sessionId: string
  mode: SessionPackageMode
  destinationPath: string
  maxFileBytes?: number
}

// Named refusals, never prose: the renderer decides how to phrase them in the reader's language.
export type SessionPackageFailure = 'session-not-found' | 'session-unreadable' | 'write-failed'

export type ExportSessionPackageResult =
  | { ok: true; path: string; bytes: number; manifest: SessionPackageManifest }
  | { ok: false; error: SessionPackageFailure }

export const exportSessionPackage = async (
  ports: SessionPackagePorts,
  request: ExportSessionPackageRequest
): Promise<ExportSessionPackageResult> => {
  const loaded = await ports.loadSession(request.projectId, request.sessionId)
  if (loaded.status === 'missing') return { ok: false, error: 'session-not-found' }
  if (loaded.status === 'unreadable') return { ok: false, error: 'session-unreadable' }

  const [citations, reviews, evidence] = await Promise.all([
    ports.listCitations(request.sessionId),
    ports.listReviews(request.sessionId),
    ports.listEvidence(request.sessionId)
  ])

  const full = request.mode === 'full'
  const readFiles = full
    ? await ports.listFiles({ projectId: request.projectId, sessionId: request.sessionId })
    : { files: [], unreadable: [] }
  const files = readFiles.files
  const readReferenceFiles = full
    ? await (ports.listReferenceFiles?.({ projectId: request.projectId }) ?? {
        files: [],
        unreadable: []
      })
    : { files: [], unreadable: [] }
  const referenceFilesNotRequested = full
    ? undefined
    : await ports.countReferenceFiles?.({ projectId: request.projectId })
  const unreadableFiles = readFiles.unreadable
  const filesNotRequested = full
    ? undefined
    : await ports.countFiles?.({ projectId: request.projectId, sessionId: request.sessionId })
  const environment = full
    ? await ports.readEnvironment?.({ projectId: request.projectId, sessionId: request.sessionId })
    : undefined
  const reproductionOutputs = full
    ? ((await ports.readReproductionOutputs?.({
        projectId: request.projectId,
        sessionId: request.sessionId
      })) ?? [])
    : []

  // Who decided: the model the run was on, and the terminal state of the plan's approval. Both are facts
  // already in the session document — the audit page used to have no way to answer either (P6).
  const planApproval = loaded.session.runtimeContext?.plan?.approval
  const origin = {
    ...(loaded.session.agentModel ? { model: loaded.session.agentModel } : {}),
    ...(planApproval ? { planApproval } : {})
  }

  // Notebook 的风险回执：只留能核对的那几项（判定/规则版本/代码摘要/命中条数），证据原文不随包走。
  const notebookRisk = (
    (await ports.readNotebookRiskReceipts?.({
      projectId: request.projectId,
      sessionId: request.sessionId
    })) ?? []
  )
    .filter(
      (run): run is typeof run & { riskReview: NonNullable<typeof run.riskReview> } =>
        Boolean(run.riskReview?.codeHash) && Boolean(run.riskReview?.ruleSetVersion)
    )
    .map((run) => ({
      runId: run.runId,
      verdict: run.riskReview.verdict,
      ruleSetVersion: run.riskReview.ruleSetVersion,
      codeHash: run.riskReview.codeHash,
      hitCount: run.riskReview.hits?.length ?? 0
    }))
  const approvals = notebookRisk.length > 0 ? { notebookRisk } : undefined

  const { archive, manifest } = createSessionPackage(
    {
      session: {
        id: loaded.session.id,
        title: loaded.session.title,
        projectId: loaded.session.projectId
      },
      ...(Object.keys(origin).length > 0 ? { origin } : {}),
      ...(approvals ? { approvals } : {}),
      appVersion: ports.appVersion,
      exportedAt: (ports.now?.() ?? new Date()).toISOString(),
      ...(ports.signer ? { signer: ports.signer } : {}),
      conversation: {
        messages: loaded.session.messages,
        artifacts: loaded.session.artifacts ?? [],
        // The receiver materializes a session document from this slice, and such a document needs its
        // container timestamps: without them the graph it builds has frames the app's own validator
        // drops, so the imported session was quarantined as invalid the moment anything read it back.
        createdAt: loaded.session.createdAt,
        updatedAt: loaded.session.updatedAt
      },
      citations,
      reviewFindings: reviews,
      verificationRecords: evidence,
      files,
      filesNotRequested,
      unreadableFiles,
      referenceFiles: readReferenceFiles.files,
      referenceFilesNotRequested,
      unreadableReferenceFiles: readReferenceFiles.unreadable,
      environment,
      reproductionOutputs,
      // Tool-call readings come from the session document that was just loaded — the same one the
      // conversation slice came from, read through the one extraction the trajectory bundle uses.
      toolReadings: buildToolCallReadings(loaded.session),
      maxFileBytes: request.maxFileBytes
    },
    request.mode
  )

  // Write beside the destination and rename: a reader never finds a half-written package, and a failed
  // export leaves no `.science` claiming to be complete.
  const temporary = `${request.destinationPath}.partial`
  try {
    await mkdir(dirname(request.destinationPath), { recursive: true })
    await writeFile(temporary, archive)
    await rename(temporary, request.destinationPath)
  } catch {
    // Best-effort cleanup: a failing cleanup must never replace the named refusal the caller needs.
    await rm(temporary, { force: true }).catch(() => {})
    return { ok: false, error: 'write-failed' }
  }

  return { ok: true, path: request.destinationPath, bytes: archive.byteLength, manifest }
}
