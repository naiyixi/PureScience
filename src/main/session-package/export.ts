import { createHash } from 'node:crypto'

import { strToU8, zipSync } from 'fflate'

import {
  SESSION_PACKAGE_ASSERTION,
  SESSION_PACKAGE_FORMAT_VERSION,
  SESSION_PACKAGE_MANIFEST_PATH,
  SESSION_PACKAGE_ALWAYS_INCLUDED,
  type SessionPackageCounts,
  type SessionPackageEntry,
  type SessionPackageManifest,
  type SessionPackageMode,
  type SessionPackageNoteCode,
  type SessionPackageOrigin,
  type SessionPackageApprovals
} from '../../shared/session-package'
import { deriveSessionPackageUsage } from '../../shared/session-package-usage'
import { SIGNATURE_FILE_NAME, signSessionManifest, type PackageSigner } from './signing'
import {
  TOOL_CALL_READINGS_RECIPE,
  type SessionPackageToolReadings
} from '../../shared/tool-call-readings'

// A single file that would bloat the package is named and left out rather than silently dropped or
// silently included. 25 MB keeps an essential package mailable while still carrying figures.
export const DEFAULT_SESSION_PACKAGE_MAX_FILE_BYTES = 25 * 1024 * 1024

// The one timestamp every archive entry carries. Zip cannot represent anything before 1980, and using
// "now" would make the package bytes depend on when the export ran rather than on what it carries.
const SESSION_PACKAGE_ENTRY_MTIME = new Date(1980, 0, 1, 0, 0, 0)

export type SessionPackageFile = {
  /** Path inside the package, e.g. `files/figures/figA.png`. */
  path: string
  contents: Uint8Array
}

export type SessionPackageInput = {
  session: { id: string; title: string; projectId: string; projectName?: string }
  appVersion: string
  exportedAt?: string
  /** Required evidence — always written, in both modes. */
  conversation: unknown
  citations: readonly unknown[]
  reviewFindings: readonly unknown[]
  verificationRecords: readonly unknown[]
  files?: readonly SessionPackageFile[]
  // The reference library's PDFs travel under their own field rather than inside `files`, so a reader can
  // still tell a session artifact from a paper the session cited.
  referenceFiles?: readonly SessionPackageFile[]
  // Counted by the caller, for the same reason `filesNotRequested` is: an essential package never reads
  // them and must still tell its reader they are there.
  referenceFilesNotRequested?: number
  unreadableReferenceFiles?: readonly string[]
  /**
   * 本机签名身份。给了就签，没给就不签 —— 导出不替调用方决定要不要暴露作者身份。
   *
   * 签名时间默认取 `exportedAt`，不取"现在"：整份归档刻意做到只取决于会话内容，
   * 同一个会话导两次必须字节相同，否则"我发给你的那份"就无法用摘要比对。
   */
  signer?: PackageSigner
  signedAt?: string
  // How many files the session had that this mode deliberately leaves behind. Named by the CALLER,
  // because an essential package never reads the files and must still tell its reader they exist.
  filesNotRequested?: number
  // Files the session had that could not be read at all. They are named, never silently dropped: a
  // package that loses a file must say which one.
  unreadableFiles?: readonly string[]
  environment?: unknown
  reproductionOutputs?: readonly SessionPackageFile[]
  /**
   * 工具调用读数（会话包 D2）。`file` 缺席时必须对应「没有读数」的两种缺席态之一 —— 导出器会
   * 断言这一点，以及文件字节的 sha256 与清单声明一致（见下方自检）。
   */
  toolReadings?: {
    file?: SessionPackageFile
    summary: SessionPackageToolReadings
  }
  /**
   * 谁决定的：模型与计划审批。两者都来自会话文档，不是从消息里再猜一遍；都没记时整段不写。
   */
  origin?: SessionPackageOrigin
  /** Notebook 运行的风险回执；没有运行过就不要传这一整段。 */
  approvals?: SessionPackageApprovals
  maxFileBytes?: number
}

export type SessionPackageResult = {
  archive: Uint8Array
  manifest: SessionPackageManifest
}

const sha256 = (contents: Uint8Array): string => createHash('sha256').update(contents).digest('hex')

// Paths are written straight into a zip: keep them relative and free of traversal so an archive can
// never escape the directory a reader extracts into.
const normalizeEntryPath = (path: string): string => {
  const cleaned = path.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = cleaned.split('/').filter((part) => part.length > 0 && part !== '.')
  if (parts.includes('..')) throw new Error(`Package entry path escapes the archive root: ${path}`)
  if (parts.length === 0) throw new Error(`Package entry path is empty: ${path}`)
  return parts.join('/')
}

export const createSessionPackage = (
  input: SessionPackageInput,
  mode: SessionPackageMode
): SessionPackageResult => {
  const maxFileBytes = input.maxFileBytes ?? DEFAULT_SESSION_PACKAGE_MAX_FILE_BYTES
  const notes: SessionPackageNoteCode[] = []
  const entries: SessionPackageEntry[] = []
  const write: Record<string, Uint8Array> = {}

  const addJson = (path: string, value: unknown): void => {
    const contents = strToU8(`${JSON.stringify(value, null, 2)}\n`)
    const normalized = normalizeEntryPath(path)
    write[normalized] = contents
    entries.push({ path: normalized, bytes: contents.byteLength, sha256: sha256(contents) })
  }

  // Required evidence: present in both modes, by construction.
  addJson('conversation.json', input.conversation)
  addJson('evidence/citations.json', input.citations)
  addJson('evidence/review-findings.json', input.reviewFindings)
  addJson('evidence/verifications.json', input.verificationRecords)

  // Tool-call readings travel in BOTH modes: they are derived from the session document, not from the
  // session's files, and they are the only place a receiver can see what the tools cost. No file when
  // the session recorded no calls at all — the manifest says which absence it is.
  const toolReadings: SessionPackageToolReadings = input.toolReadings
    ? input.toolReadings.summary
    : { recipe: TOOL_CALL_READINGS_RECIPE, state: 'absent:not-collected' }
  if (input.toolReadings?.file) {
    const normalized = normalizeEntryPath(input.toolReadings.file.path)
    write[normalized] = input.toolReadings.file.contents
    entries.push({
      path: normalized,
      bytes: input.toolReadings.file.contents.byteLength,
      sha256: sha256(input.toolReadings.file.contents)
    })
  }

  const candidateFiles: SessionPackageFile[] = [...(input.files ?? [])]
  let fileCount = 0
  const candidateReferenceFiles: SessionPackageFile[] = [...(input.referenceFiles ?? [])]
  let referenceFileCount = 0

  if (mode === 'full') {
    for (const path of input.unreadableFiles ?? []) {
      const normalized = normalizeEntryPath(path)
      const note: SessionPackageNoteCode = `artifact-unreadable:${normalized}`
      notes.push(note)
      // No hash: the bytes were never read, and a made-up one would be worse than none.
      entries.push({ path: normalized, bytes: 0, sha256: '', omitted: true, note })
    }

    for (const file of candidateFiles) {
      const normalized = normalizeEntryPath(file.path)
      if (file.contents.byteLength > maxFileBytes) {
        const note: SessionPackageNoteCode = `file-omitted-too-large:${normalized}`
        notes.push(note)
        entries.push({
          path: normalized,
          bytes: file.contents.byteLength,
          sha256: sha256(file.contents),
          omitted: true,
          note
        })
        continue
      }
      write[normalized] = file.contents
      entries.push({
        path: normalized,
        bytes: file.contents.byteLength,
        sha256: sha256(file.contents)
      })
      fileCount += 1
    }

    for (const path of input.unreadableReferenceFiles ?? []) {
      const normalized = normalizeEntryPath(path)
      const note: SessionPackageNoteCode = `reference-unreadable:${normalized}`
      notes.push(note)
      entries.push({ path: normalized, bytes: 0, sha256: '', omitted: true, note })
    }

    for (const file of candidateReferenceFiles) {
      const normalized = normalizeEntryPath(file.path)
      if (file.contents.byteLength > maxFileBytes) {
        const note: SessionPackageNoteCode = `reference-omitted-too-large:${normalized}`
        notes.push(note)
        entries.push({
          path: normalized,
          bytes: file.contents.byteLength,
          sha256: sha256(file.contents),
          omitted: true,
          note
        })
        continue
      }
      write[normalized] = file.contents
      entries.push({
        path: normalized,
        bytes: file.contents.byteLength,
        sha256: sha256(file.contents)
      })
      referenceFileCount += 1
    }

    if (input.environment === undefined) {
      notes.push('environment-lock-unavailable')
    } else {
      addJson('environment.json', input.environment)
    }

    if ((input.reproductionOutputs ?? []).length === 0) {
      notes.push('reproduction-outputs-unavailable')
    } else {
      for (const output of input.reproductionOutputs ?? []) {
        const normalized = normalizeEntryPath(output.path)
        write[normalized] = output.contents
        entries.push({
          path: normalized,
          bytes: output.contents.byteLength,
          sha256: sha256(output.contents)
        })
      }
    }
  } else if (input.filesNotRequested !== undefined && input.filesNotRequested > 0) {
    // Essential packages carry the conversation and the evidence, not the files — say so by name.
    notes.push(`files-not-requested:${input.filesNotRequested}`)
  }

  if (
    mode === 'essential' &&
    input.referenceFilesNotRequested !== undefined &&
    input.referenceFilesNotRequested > 0
  ) {
    notes.push(`reference-pdfs-not-requested:${input.referenceFilesNotRequested}`)
  }

  const counts: SessionPackageCounts = {
    messages: Array.isArray(input.conversation)
      ? input.conversation.length
      : ((input.conversation as { messages?: unknown[] } | undefined)?.messages?.length ?? 0),
    citations: input.citations.length,
    reviewFindings: input.reviewFindings.length,
    verificationRecords: input.verificationRecords.length,
    files: fileCount,
    referenceFiles: referenceFileCount
  }

  // The summary the receiver will recompute and compare against. Omitted when the carried transcript is
  // not a shape we can read: an absent summary is honest, a fabricated one is not.
  const usage = deriveSessionPackageUsage(input.conversation)

  const manifest: SessionPackageManifest = {
    formatVersion: SESSION_PACKAGE_FORMAT_VERSION,
    mode,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    app: { version: input.appVersion },
    session: input.session,
    counts,
    entries: entries.sort((left, right) => left.path.localeCompare(right.path)),
    assertion: { ...SESSION_PACKAGE_ASSERTION },
    ...(usage ? { usage } : {}),
    toolReadings,
    // Both facts come from the session document. An empty origin is left out entirely, so a package whose
    // session never recorded a model does not gain a section that says nothing.
    ...(input.origin && Object.keys(input.origin).length > 0 ? { origin: input.origin } : {}),
    ...(input.approvals && input.approvals.notebookRisk.length > 0
      ? { approvals: input.approvals }
      : {}),
    notes
  }

  // The manifest is written last so it can describe every other entry, then re-added with itself.
  const manifestEntry = strToU8(`${JSON.stringify(manifest, null, 2)}\n`)
  write[SESSION_PACKAGE_MANIFEST_PATH] = manifestEntry

  // 签名作为包里的又一个文件，不写进 entries：它证明的是 manifest 本身，把签名列进 manifest 会
  // 变成"清单为一串覆盖自己的字节背书"这种循环。
  if (input.signer) {
    const signature = signSessionManifest(manifest, input.signer, {
      signedAt: new Date(input.signedAt ?? manifest.exportedAt)
    })
    write[SIGNATURE_FILE_NAME] = strToU8(`${JSON.stringify(signature, null, 2)}\n`)
  }

  // A fixed entry timestamp, so the archive is a function of the SESSION and not of the instant it was
  // written. fflate stamps "now" into every local header and central-directory record, which made two
  // exports of one unchanged session differ in every one of those fields — and made "the file the Web
  // download produced is the file the desktop produced" unverifiable. 1980-01-01 is the zip epoch: the
  // only timestamp the format can hold that means "not a fact about this export".
  const archive = zipSync(write, { level: 6, mtime: SESSION_PACKAGE_ENTRY_MTIME })

  // A reader must be able to see all four evidence kinds without unpacking anything else.
  const evidencePaths = [
    'conversation.json',
    'evidence/citations.json',
    'evidence/review-findings.json',
    'evidence/verifications.json'
  ]
  for (const path of evidencePaths) {
    if (!write[path]) throw new Error(`Session package dropped required evidence: ${path}`)
  }
  if (SESSION_PACKAGE_ALWAYS_INCLUDED.length !== evidencePaths.length) {
    throw new Error('Session package evidence list and written evidence disagree.')
  }

  // The tool-call declaration is checked against the bytes actually packed, here, before the archive is
  // returned: a manifest that says "included, N rows, digest X" must be a statement about this archive.
  if (toolReadings.state === 'included') {
    const file = input.toolReadings?.file
    if (!file) throw new Error('Session package declared tool readings it did not carry.')
    const digest = sha256(file.contents)
    if (digest !== toolReadings.sha256) {
      throw new Error('Session package tool-readings digest disagrees with the bytes it packed.')
    }
  } else if (input.toolReadings?.file) {
    throw new Error('Session package carried tool readings its manifest says are absent.')
  }

  return { archive, manifest }
}
