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
  // 额外需要扫描的根目录：内置运行时把文件写在内核的数据目录（`notebooks/<project>/<session>/data`），
  // 而不是工作区 cwd。实测 2026-12-27：一个跑了 25 分钟的内置会话，cwd 是空目录，13 个文件 7.8 MB
  // 全在内核目录里，`session.artifacts` 只有计划文件一条 —— 用户看到「产物 0 条」。同样的三条线仍然
  // 有效：只登记真文件、按 sha256 去重、来源标 workspace-adopted。
  alsoRoots?: ReadonlyArray<string>
}): Promise<{ adopted: number; candidates: number; truncated: boolean }> => {
  const { turns, sessionId, cwd, sinceMs, alsoRoots } = request
  if (!cwd || sinceMs === undefined) return { adopted: 0, candidates: 0, truncated: false }

  const ownedFiles = await turns.listTurnOwnedFiles(sessionId)
  const ownedByChecksum = new Set(
    ownedFiles.map((file) => file.checksum).filter((value): value is string => Boolean(value))
  )

  const roots = [cwd, ...(alsoRoots ?? []).filter((root) => root !== cwd)]
  let scan = await scanWorkspaceForReconciliation({ cwd: roots[0]!, sinceMs })
  for (const root of roots.slice(1)) {
    const extra = await scanWorkspaceForReconciliation({ cwd: root, sinceMs })
    scan = {
      candidates: [...scan.candidates, ...extra.candidates],
      skipped: {
        olderThanWindow: scan.skipped.olderThanWindow + extra.skipped.olderThanWindow,
        tooLarge: scan.skipped.tooLarge + extra.skipped.tooLarge,
        overFileBudget: scan.skipped.overFileBudget + extra.skipped.overFileBudget,
        overByteBudget: scan.skipped.overByteBudget + extra.skipped.overByteBudget,
        alreadyKnown: scan.skipped.alreadyKnown + extra.skipped.alreadyKnown,
        unreadable: scan.skipped.unreadable + extra.skipped.unreadable
      },
      truncated: scan.truncated || extra.truncated
    }
  }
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
    // 两个根目录里可能有同一份内容（工作区拷了一份、内核目录也留了一份）：登记过的校验和记进集合，
    // 后一个候选看到它就跳过，不然产物页会出现两条一模一样的版本。
    ownedByChecksum.add(checksum)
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
