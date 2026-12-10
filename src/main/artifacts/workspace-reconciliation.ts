import { readdir, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'

/**
 * 工作区对账：把「框架自己写在工作区里的文件」捡回来登记成产物版本。
 *
 * 为什么需要它：应用只给**经过托管写入通道**的文件建版本、算校验和、留执行快照。一个框架如果用自己的
 * shell 或自己的 Write 工具写文件，工作区里会留下一堆真文件，而账上一片空白 —— 读起来像「这个框架什么
 * 也没做」，实际是「做了但没记账」。实测：hermes 会话 226 条消息、工作区 12,059 个文件、产物 0 条；
 * deepseek-harness 会话 1,257 条消息、工作区 39 个文件、产物 0 条。
 *
 * 这个模块只负责**挑**文件（纯函数式、可用临时目录测），不负责写账：登记必须走托管写入通道，
 * 由调用方注入，避免这里长成第二条写入路径。
 */

/** 递归时不进入的目录：版本库、依赖、缓存、应用自己的元数据。 */
const SKIPPED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.purescience',
  '.cache',
  'dist',
  'out'
])

export type WorkspaceReconciliationLimits = {
  /** 一次最多捡多少个文件。默认 50：一轮对话产出上百个文件通常意味着扫描到了构建目录。 */
  maxFiles: number
  /** 单文件上限。超过的不捡 —— 产物通道不是搬 4GB 中间文件的工具。 */
  maxFileBytes: number
  /** 本轮总量上限，防止一次对账把磁盘写满。 */
  maxTotalBytes: number
  /** 递归深度上限。 */
  maxDepth: number
}

export const DEFAULT_WORKSPACE_RECONCILIATION_LIMITS: WorkspaceReconciliationLimits = {
  maxFiles: 50,
  maxFileBytes: 32 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxDepth: 8
}

export type WorkspaceCandidate = {
  /** 绝对路径，用于读内容与去重。 */
  path: string
  /** 相对 cwd 的路径（含子目录），只用于报告与人读。 */
  relativePath: string
  /**
   * 登记用的产物名。产物账**不接受带分隔符的名字**（`assertSafeFilename` 会直接拒绝
   * `report/summary.csv`），所以子目录被压平成 `report__summary.csv`：
   * 用相对路径当文件名看着更好，但那条写入会整批失败。
   */
  filename: string
  sizeBytes: number
  modifiedAtMs: number
}

export type WorkspaceReconciliationScan = {
  candidates: WorkspaceCandidate[]
  /** 被跳过的文件数与原因分布。数字进报告，界面才能说清「为什么只捡了这些」。 */
  skipped: {
    olderThanWindow: number
    tooLarge: number
    overFileBudget: number
    overByteBudget: number
    alreadyKnown: number
    unreadable: number
  }
  truncated: boolean
}

export type WorkspaceReconciliationRequest = {
  cwd: string
  /** 只捡这个时间点之后改过的文件：一轮对话的开始时间。 */
  sinceMs: number
  /** 已经登记过的绝对路径（同会话历史版本），避免每轮重复登记同一份文件。 */
  knownPaths?: ReadonlySet<string>
  limits?: Partial<WorkspaceReconciliationLimits>
}

const resolveLimits = (
  limits: Partial<WorkspaceReconciliationLimits> | undefined
): WorkspaceReconciliationLimits => ({
  ...DEFAULT_WORKSPACE_RECONCILIATION_LIMITS,
  ...(limits ?? {})
})

/**
 * 扫描工作区，挑出「这一轮里被改动、还没登记过」的文件。
 *
 * 只做判定，不做 I/O 语义上的猜测：读不出 stat 的文件记 `unreadable` 而不是静默丢掉。
 */
export const scanWorkspaceForReconciliation = async (
  request: WorkspaceReconciliationRequest
): Promise<WorkspaceReconciliationScan> => {
  const limits = resolveLimits(request.limits)
  const knownPaths = request.knownPaths ?? new Set<string>()
  const skipped = {
    olderThanWindow: 0,
    tooLarge: 0,
    overFileBudget: 0,
    overByteBudget: 0,
    alreadyKnown: 0,
    unreadable: 0
  }
  const candidates: WorkspaceCandidate[] = []
  let totalBytes = 0
  let truncated = false

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > limits.maxDepth || truncated) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      skipped.unreadable += 1
      return
    }

    for (const entry of entries) {
      if (truncated) return
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue
        await walk(absolute, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (knownPaths.has(absolute)) {
        skipped.alreadyKnown += 1
        continue
      }

      let fileStat: import('node:fs').Stats
      try {
        fileStat = await stat(absolute)
      } catch {
        skipped.unreadable += 1
        continue
      }
      if (fileStat.mtimeMs < request.sinceMs) {
        skipped.olderThanWindow += 1
        continue
      }
      if (fileStat.size > limits.maxFileBytes) {
        skipped.tooLarge += 1
        continue
      }
      if (candidates.length >= limits.maxFiles) {
        // 满了不代表「没别的」，报告里要写明是预算截断而不是扫描干净。
        truncated = true
        skipped.overFileBudget += 1
        return
      }
      if (totalBytes + fileStat.size > limits.maxTotalBytes) {
        truncated = true
        skipped.overByteBudget += 1
        return
      }

      totalBytes += fileStat.size
      const relativePath = relative(request.cwd, absolute).split(sep).join('/')
      candidates.push({
        path: absolute,
        relativePath,
        filename: toArtifactFilename(relativePath),
        sizeBytes: fileStat.size,
        modifiedAtMs: fileStat.mtimeMs
      })
    }
  }

  await walk(request.cwd, 0)

  // 新的在前：被预算截断时，先保住这一轮最后写出来的东西。
  candidates.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs)

  return { candidates, skipped, truncated }
}

/** 相对路径 → 产物账能接受的文件名：分隔符压平成 `__`，其余可疑字符替换掉。 */
const UNSAFE_FILENAME_CHARACTERS = new Set(['<', '>', ':', '"', '|', '?', '*'])

export const toArtifactFilename = (relativePath: string): string =>
  Array.from(
    relativePath
      .split('/')
      .filter((segment) => segment.length > 0)
      .join('__'),
    // 控制字符（换行、制表）也会让产物名不可用；用码点判断，避免在正则里写控制字符范围。
    (character) =>
      character.charCodeAt(0) < 0x20 || UNSAFE_FILENAME_CHARACTERS.has(character) ? '_' : character
  ).join('')

/** 文本类扩展名：按 utf8 读；其余一律 base64，避免把二进制当文本毁掉。 */
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.py',
  '.r',
  '.rmd',
  '.ipynb',
  '.tex',
  '.bib',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.sh',
  '.sql',
  '.log',
  '.xml',
  '.sdf',
  '.mol',
  '.mol2',
  '.pdb',
  '.fasta',
  '.fa',
  '.gb',
  '.gbk'
])

export const isTextArtifactPath = (path: string): boolean =>
  TEXT_EXTENSIONS.has(extname(path).toLowerCase())

/** 粗略的 MIME 推断：只用于让产物在界面上能预览，不声称权威。 */
export const inferArtifactMimeType = (path: string): string => {
  const extension = extname(path).toLowerCase()
  if (extension === '.png') return 'image/png'
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
  if (extension === '.svg') return 'image/svg+xml'
  if (extension === '.pdf') return 'application/pdf'
  if (extension === '.zip') return 'application/zip'
  if (extension === '.json') return 'application/json'
  if (extension === '.csv' || extension === '.tsv') return 'text/csv'
  if (extension === '.html' || extension === '.htm') return 'text/html'
  if (extension === '.md' || extension === '.markdown') return 'text/markdown'
  if (isTextArtifactPath(path)) return 'text/plain'
  return 'application/octet-stream'
}
