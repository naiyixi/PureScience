import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import type { ArtifactTurnOwner } from './artifact-turn-owner'
import {
  inferArtifactMimeType,
  isTextArtifactPath,
  scanWorkspaceForReconciliation
} from '../artifacts/workspace-reconciliation'

/**
 * 一轮对话结束时，把框架自己写在工作区里的文件捡回产物账。
 *
 * 两个运行路径（ACP 与内置）共用这一份实现：任何一条漏掉，用户看到的都是「跑了很久、产物 0 条」。
 * 实测（2026-12-10）：hermes 会话 226 条消息 / 工作区 12,059 个文件 / 产物 0；deepseek-harness
 * 1,257 条消息 / 39 个文件 / 产物 0；内置运行时同样 0。
 *
 * 三条不许越过的线：
 *  * 只登记**记录里真的是文件**的东西，读不出来的跳过并计数；
 *  * 工具自己写过的同一份内容不再登记第二遍（按 sha256 比对本轮清单）——否则产物页出现两条一样的版本；
 *  * 登记来源标 `workspace-adopted`，它不等于「已验证产物」。
 */
export const adoptWorkspaceOutputsForTurn = async (request: {
  turns: ArtifactTurnOwner
  sessionId: string
  cwd: string | undefined
  sinceMs: number | undefined
}): Promise<{ adopted: number; candidates: number; truncated: boolean }> => {
  const { turns, sessionId, cwd, sinceMs } = request
  if (!cwd || sinceMs === undefined) return { adopted: 0, candidates: 0, truncated: false }

  const ownedFiles = await turns.listTurnOwnedFiles(sessionId)
  const ownedByChecksum = new Set(
    ownedFiles.map((file) => file.checksum).filter((value): value is string => Boolean(value))
  )

  const scan = await scanWorkspaceForReconciliation({ cwd, sinceMs })
  let adopted = 0
  for (const candidate of scan.candidates) {
    let bytes: Buffer
    try {
      bytes = await readFile(candidate.path)
    } catch {
      // 读不出来的文件不登记，也不静默：scan.skipped.unreadable 记着这次跳过。
      continue
    }
    const checksum = createHash('sha256').update(bytes).digest('hex')
    if (ownedByChecksum.has(checksum)) continue

    await turns.writeForActiveTurn(sessionId, {
      filename: candidate.filename,
      content: isTextArtifactPath(candidate.path)
        ? bytes.toString('utf8')
        : bytes.toString('base64'),
      mimeType: inferArtifactMimeType(candidate.path),
      encoding: isTextArtifactPath(candidate.path) ? 'utf8' : 'base64',
      kind: 'workspace-adopted'
    })
    adopted += 1
  }

  if (adopted > 0) {
    console.info('[artifacts] adopted workspace outputs for this turn', {
      sessionId,
      adopted,
      candidates: scan.candidates.length,
      skipped: scan.skipped,
      truncated: scan.truncated
    })
  }
  return { adopted, candidates: scan.candidates.length, truncated: scan.truncated }
}
