import { resolve } from 'node:path'

import { NotebookRunRepository } from '../notebook/repository'

/**
 * Notebook 风险回执的读取端口（P6 第 6 问的另一半）。
 *
 * 为什么单独一个文件：这段逻辑要在真实 `run.json` 上被测到，而不是留在 `ipc.ts` 的装配闭包里
 * （那里只能靠整机窗口验证）。`NotebookRunRepository` 是 run.json 的唯一写入方，这里也只经它读，
 * 免得出现第二套"哪些运行被审过"的判据。
 *
 * 回执在仓储层已被再校验：格式不合法的会被丢掉，于是在包里表现为"缺席"，而不是"没风险"。
 */
export type NotebookRiskRun = {
  runId: string
  riskReview?: {
    verdict: 'allow' | 'review'
    ruleSetVersion: string
    codeHash: string
    hits?: readonly unknown[]
  }
}

export const createNotebookRiskReader =
  (options: {
    storageRoot: string
    /** 项目名解析：run.json 的路径以项目**名**为一级目录，导出请求里只有 projectId。 */
    projectName: (projectId: string) => Promise<string | undefined>
  }): ((request: {
    projectId: string
    sessionId: string
  }) => Promise<readonly NotebookRiskRun[]>) =>
  async ({ projectId, sessionId }) => {
    const projectName = await options.projectName(projectId)
    if (!projectName) return []
    let document: Awaited<ReturnType<NotebookRunRepository['findExisting']>> = null
    try {
      document = await new NotebookRunRepository(resolve(options.storageRoot)).findExisting(
        projectName,
        sessionId
      )
    } catch {
      // 一份坏掉的 run.json 不是"这次会话有风险"，也不该让整个导出失败：这一半按缺席处理，
      // 一页纸会写 `not carried`，读的人仍然看得到"没带上"，而不是被一份坏文件卡住。
      return []
    }
    return (document?.runs ?? []).map((run) => ({
      runId: run.runId,
      ...(run.riskReview ? { riskReview: run.riskReview } : {})
    }))
  }
