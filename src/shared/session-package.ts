// The portable session package (`.science`): a session's conversation plus the evidence and the
// conclusions a second machine needs to judge the work — without ever letting the sender's claims
// masquerade as the receiver's own verification.
//
// Two rules are structural here, not advisory:
//   · required evidence (conversation, citations, review findings, verification records) is included
//     in EVERY mode, including `essential`. A package without its evidence is not a package.
//   · everything inside is the SOURCE PARTY's assertion. `locallyVerified` is pinned to `false` by the
//     type, so no package can claim a verification this machine did not run.
import type { SessionPackageUsage } from './session-package-usage'
import type { SessionPackageToolReadings } from './tool-call-readings'

export const SESSION_PACKAGE_EXTENSION = '.science'
export const SESSION_PACKAGE_MANIFEST_PATH = 'manifest.json'
export const SESSION_PACKAGE_FORMAT_VERSION = 1

export type SessionPackageMode = 'essential' | 'full'

export type SessionPackageEvidenceKind =
  'conversation' | 'citations' | 'review-findings' | 'verifications'

// Carried in both modes. `full` adds the files, the environment lock and the reproduction outputs.
export const SESSION_PACKAGE_ALWAYS_INCLUDED: readonly SessionPackageEvidenceKind[] = [
  'conversation',
  'citations',
  'review-findings',
  'verifications'
]

// Named reasons a package can be smaller than the session it describes. Codes, not prose: the reader's
// interface language is the receiver's business.
export type SessionPackageNoteCode =
  | `file-omitted-too-large:${string}`
  | `artifact-unreadable:${string}`
  | `files-not-requested:${number}`
  | `environment-lock-unavailable`
  | `reproduction-outputs-unavailable`
  // Reference-library PDFs follow the same three rules as session files: named when unreadable, named
  // when too large, and counted when the essential mode leaves them behind.
  | `reference-unreadable:${string}`
  | `reference-omitted-too-large:${string}`
  | `reference-pdfs-not-requested:${number}`

export type SessionPackageAssertion = {
  /** Every claim in this package was produced by the exporting machine. */
  origin: 'source-party'
  /** Pinned false: a package can never carry local verification for the importing machine. */
  locallyVerified: false
}

export type SessionPackageCounts = {
  messages: number
  citations: number
  reviewFindings: number
  verificationRecords: number
  files: number
  /** PDFs carried from the project's reference library. */
  referenceFiles: number
}

export type SessionPackageEntry = {
  path: string
  bytes: number
  sha256: string
  /** Present on entries the sender named but did not carry (bounded packages stay honest). */
  omitted?: true
  note?: SessionPackageNoteCode
}

export type SessionPackageManifest = {
  formatVersion: number
  mode: SessionPackageMode
  exportedAt: string
  app: { version: string }
  session: { id: string; title: string; projectId: string; projectName?: string }
  counts: SessionPackageCounts
  entries: SessionPackageEntry[]
  assertion: SessionPackageAssertion
  /**
   * What the carried transcript cost, derived by the exporter and re-derived by the importer from the
   * same bytes (`session-package-usage.ts`). Optional: packages written before this summary existed
   * carry none, and the importer reports that as `not-recorded` rather than assuming agreement.
   */
  usage?: SessionPackageUsage
  /**
   * 这次会话的工具调用读数：逐条的耗时/结果大小/结果摘要 + 未命名活动数 + 那份文件的字节摘要。
   *
   * 为什么它与 `usage` 分开放：`usage` 是从**随包的消息**里重算出来的（成本），而工具活动在包里
   * 只剩这份投影 —— 它自己就是被携带的事实，所以它的校验是「清单声明 vs 包内字节」，不是
   * 「声明 vs 重算」。老包没有这一段，接收端读作 `not-recorded`。
   */
  toolReadings?: SessionPackageToolReadings
  /**
   * 谁在什么授权下做的这件事：跑这个会话的模型，以及人对计划给出的那次审批。
   *
   * 为什么单独一段而不是塞进 `session`：`session` 描述的是"记录属于谁"，这一段描述的是"谁决定的"。
   * 审计一页纸要回答的六项里，这两项原先只能靠接收方去猜（清单里根本没有），而两份事实都在会话文档里
   * 躺着：`agentModel` 与 `runtimeContext.plan.approval`。缺席时（老包、或会话确实没记）不写这一段，
   * 一页纸按 `not-recorded` 逐条点出，而不是留白让人误读成"没问题"。
   */
  origin?: SessionPackageOrigin
  /**
   * Notebook 运行的风险回执（P6 的第 6 问里那一半）。只在会话真的跑过 Notebook 时出现；
   * 缺席时一页纸写 `not carried`，而不是写成"没风险"。
   */
  approvals?: SessionPackageApprovals
  notes: SessionPackageNoteCode[]
}

/**
 * Notebook 一次运行的**风险回执**：跑之前判过、判的是什么、代码哪一版。
 *
 * 只带摘要不带 `hits[].excerpts`：包里已经有会话正文与产物，再塞进代码片段既超预算，也把
 * "判定依据"变成了又一份需要接收方核对的原文。摘要足够回答审计一页纸的第 6 问 —— 这次运行
 * 是被审过的（`review`/`allow`）、按哪套规则版本、代码摘要是什么。
 */
export type SessionPackageNotebookRisk = {
  runId: string
  verdict: 'allow' | 'review'
  ruleSetVersion: string
  codeHash: string
  /** 命中的规则条数（证据原文不随包走）。 */
  hitCount: number
}

/** 包里携带的"审批类事实"。缺席 = 没带，不等于没发生。 */
export type SessionPackageApprovals = {
  notebookRisk: readonly SessionPackageNotebookRisk[]
}

/** 一个会话的来处里"人做的决定"那一半。字段都可缺席，缺席即没记录，不等于没有发生。 */
export type SessionPackageOrigin = {
  /** 这一轮跑在哪个模型上（会话文档的 `agentModel`：最近一次运行时的选择）。 */
  model?: string
  /** 计划审批的终态。`pending` 也是事实：计划还没被拍板过。 */
  planApproval?: 'pending' | 'approved' | 'rejected'
}

/** The one assertion every manifest must carry. Kept as a value so producers cannot vary it. */
export const SESSION_PACKAGE_ASSERTION: SessionPackageAssertion = Object.freeze({
  origin: 'source-party',
  locallyVerified: false
})

/** What a renderer asks for. The destination comes from the desktop save dialog. */
export type ExportSessionPackageRequest = {
  projectId: string
  sessionId: string
  mode: SessionPackageMode
  destinationPath?: string
}

// Named refusals, never prose. `cancelled` and `no-destination` are the desktop dialog's two ways of
// not producing a file; the rest say what could not be written.
export type ExportSessionPackageFailure =
  'cancelled' | 'session-not-found' | 'session-unreadable' | 'no-destination' | 'write-failed'

export type ExportSessionPackageResult =
  | { ok: true; path: string; bytes: number; notes: readonly SessionPackageNoteCode[] }
  | { ok: false; error: ExportSessionPackageFailure }
