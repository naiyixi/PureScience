import type { PersistedChatSession } from '../../shared/session-persistence'
import {
  SESSION_PACKAGE_EXTENSION,
  type ExportSessionPackageRequest,
  type ExportSessionPackageResult
} from '../../shared/session-package'
import { DEFAULT_SESSION_PACKAGE_MAX_FILE_BYTES, type SessionPackageFile } from './export'
import { exportSessionPackage, type SessionPackagePorts } from './service'
import type { PackageSigner } from './signing'

// Everything the exporter needs from the rest of the app, injected so the wiring stays testable and the
// native dialog stays at the edge.
export type SessionPackageOwnerDeps = {
  loadSession: (
    projectId: string,
    sessionId: string
  ) => Promise<
    | { status: 'found'; session: PersistedChatSession }
    | { status: 'missing' }
    | { status: 'unreadable' }
  >
  /**
   * Notebook 风险回执（P6 第 6 问的另一半）。缺席时包不带这一段，一页纸写 `not carried`。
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
  listReviews: (sessionId: string) => Promise<readonly { id: string }[]>
  /** Human-pinned evidence rows, asked for by the reviews they belong to. */
  listEvidence: (reviewIds: readonly string[]) => Promise<readonly unknown[]>
  /** The project's reference library — the citations a session cites travel inside it. */
  listReferences: (projectId: string) => Promise<readonly unknown[]>
  /**
   * Where this session's files come from. The app records them in a catalog keyed by session (NOT in the
   * session document — reading the document finds nothing), so the caller that owns that catalog
   * supplies both the count and the bytes.
   */
  files: {
    countFiles: (request: { projectId: string; sessionId: string }) => Promise<number>
    listFiles: (request: {
      projectId: string
      sessionId: string
    }) => Promise<{ files: readonly SessionPackageFile[]; unreadable: readonly string[] }>
  }
  /**
   * The project's reference-library PDFs. Optional: without it the package carries the citations and
   * says nothing about PDFs, which is the behaviour every existing caller already has.
   */
  referenceFiles?: {
    countReferenceFiles: (request: { projectId: string }) => Promise<number>
    listReferenceFiles: (request: {
      projectId: string
    }) => Promise<{ files: readonly SessionPackageFile[]; unreadable: readonly string[] }>
  }
  /**
   * 这个会话的环境锁。`full` 包会把它写成 `environment.json`；缺席时包会记
   * `environment-lock-unavailable` —— 缺口被点出来，而不是猜一个环境填进去。
   *
   * 2026-12-08 之前这里连字段都没有：`service.ts` 里 `ports.readEnvironment?.(…)` 是一次可选调用，
   * owner 与 ipc 两层都没人提供，于是每个 full 包都声称"锁不可用"，而应用其实早就能自己建这份锁。
   */
  readEnvironment?: (request: { projectId: string; sessionId: string }) => Promise<unknown>
  /**
   * 这个会话某次复现检查留下的重跑输出（`reproduction/<versionId>/…`）。缺席时包会记
   * `reproduction-outputs-unavailable` —— 与 `readEnvironment` 同一种写法：缺口点名，而不是猜一份。
   */
  readReproductionOutputs?: (request: {
    projectId: string
    sessionId: string
  }) => Promise<readonly SessionPackageFile[]>
  appVersion: string
  /**
   * 本机签名身份，惰性取。缺席 = 这台机器没有身份可用，此时导出未签名包而不是失败：
   * 一份未签名的记录仍然有用，一次失败的导出没有。
   */
  loadSigner?: () => Promise<PackageSigner | undefined>
  /** Native save dialog (desktop only). Absent where no dialog can exist, which refuses the export. */
  showSaveDialog?: (suggestedFileName: string) => Promise<string | null>
  now?: () => Date
  maxFileBytes?: number
}

// The request and result shapes are the wire contract, so they live in shared/session-package.ts.

// Titles come from prompts and can hold anything a path cannot; the package name must not decide
// whether the export works.
const packageFileName = (title: string): string => {
  const stem = title
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return `${stem || 'session'}${SESSION_PACKAGE_EXTENSION}`
}

export const createSessionPackageOwner = (
  deps: SessionPackageOwnerDeps
): {
  exportPackage: (
    request: ExportSessionPackageRequest,
    // A per-call dialog: the desktop adapter knows which window invoked it, and that window owns the
    // sheet. Falls back to the one on the deps, then to a named refusal.
    options?: { showSaveDialog?: (suggestedFileName: string) => Promise<string | null> }
  ) => Promise<ExportSessionPackageResult>
} => {
  const exportPackage = async (
    request: ExportSessionPackageRequest,
    options?: { showSaveDialog?: (suggestedFileName: string) => Promise<string | null> }
  ): Promise<ExportSessionPackageResult> => {
    const loaded = await deps.loadSession(request.projectId, request.sessionId)
    if (loaded.status !== 'found') {
      return {
        ok: false,
        error: loaded.status === 'missing' ? 'session-not-found' : 'session-unreadable'
      }
    }

    const maxFileBytes = deps.maxFileBytes ?? DEFAULT_SESSION_PACKAGE_MAX_FILE_BYTES

    let destination = request.destinationPath
    if (!destination) {
      const showSaveDialog = options?.showSaveDialog ?? deps.showSaveDialog
      if (!showSaveDialog) return { ok: false, error: 'no-destination' }
      destination = (await showSaveDialog(packageFileName(loaded.session.title))) ?? undefined
      if (!destination) return { ok: false, error: 'cancelled' }
    }

    // 身份取在这里而不是调用方：Web/CLI 与桌面走的是同一个 owner，两边不该各自决定要不要签。
    const signer = await deps.loadSigner?.()

    const fileRequest = { projectId: request.projectId, sessionId: request.sessionId }
    const ports: SessionPackagePorts = {
      loadSession: deps.loadSession,
      listReviews: (sessionId) => deps.listReviews(sessionId),
      listEvidence: async (sessionId) => {
        const reviews = await deps.listReviews(sessionId)
        return deps.listEvidence(reviews.map((review) => review.id))
      },
      listCitations: () => deps.listReferences(request.projectId),
      ...(deps.readEnvironment
        ? { readEnvironment: () => deps.readEnvironment!(fileRequest) }
        : {}),
      ...(deps.readReproductionOutputs
        ? { readReproductionOutputs: () => deps.readReproductionOutputs!(fileRequest) }
        : {}),
      // Counting is free; reading is not. Essential packages name how many files they left behind.
      countFiles: () => deps.files.countFiles(fileRequest),
      listFiles: () => deps.files.listFiles(fileRequest),
      ...(deps.referenceFiles
        ? {
            countReferenceFiles: (request: { projectId: string }) =>
              deps.referenceFiles!.countReferenceFiles(request),
            listReferenceFiles: (request: { projectId: string }) =>
              deps.referenceFiles!.listReferenceFiles(request)
          }
        : {}),
      appVersion: deps.appVersion,
      now: deps.now,
      ...(deps.readNotebookRiskReceipts
        ? { readNotebookRiskReceipts: deps.readNotebookRiskReceipts }
        : {}),
      ...(signer ? { signer } : {})
    }

    const result = await exportSessionPackage(ports, {
      projectId: request.projectId,
      sessionId: request.sessionId,
      mode: request.mode,
      destinationPath: destination,
      maxFileBytes
    })
    if (!result.ok) return { ok: false, error: result.error }

    return {
      ok: true,
      path: result.path,
      bytes: result.bytes,
      notes: result.manifest.notes
    }
  }

  return Object.freeze({ exportPackage })
}

export type SessionPackageOwner = ReturnType<typeof createSessionPackageOwner>
