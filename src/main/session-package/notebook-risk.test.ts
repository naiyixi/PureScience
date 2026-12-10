import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { join as pathJoin } from 'node:path'

import type { PersistedChatSession } from '../../shared/session-persistence'
import { NotebookRunRepository } from '../notebook/repository'
import { exportSessionPackage, type SessionPackagePorts } from './service'
import { createNotebookRiskReader } from './notebook-risk'

let root: string

const writeRunDocument = async (
  projectName: string,
  sessionId: string,
  runs: readonly Record<string, unknown>[]
): Promise<void> => {
  const dir = join(root, 'notebooks', projectName, sessionId)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'run.json'),
    JSON.stringify({
      version: 1,
      projectName,
      sessionId,
      workspaceCwd: dir,
      notebookSessionRoot: dir,
      dataRoot: join(dir, 'data'),
      kernel: {
        language: 'python',
        kernelName: 'python3',
        lastKnownStatus: 'idle',
        runtimeRoot: join(root, 'runtime')
      },
      runs,
      updatedAt: Date.now()
    }),
    'utf8'
  )
}

// 形状照 run.json 的实际记录来写（`decodeRunDocumentDataPaths` 会读 cwd/workingFiles/artifacts），
// 不照抄测试方便的形状 —— 否则测的就不是真实文件。
const run = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  runId: 'run-1',
  cellId: 'cell-1',
  source: 'print(1)',
  status: 'success',
  createdAt: Date.now(),
  cwdBefore: root,
  cwdAfter: root,
  workingFiles: [],
  artifacts: [],
  ...overrides
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ps-notebook-risk-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('createNotebookRiskReader', () => {
  it('reads the receipt the app wrote, and drops runs that were never assessed', async () => {
    await writeRunDocument('Mpro', 'session-1', [
      run({
        riskReview: {
          verdict: 'review',
          ruleSetVersion: '2026.11.1',
          codeHash: 'b'.repeat(64),
          hits: [
            { ruleId: 'network-access', ruleVersion: '1', lines: [1], excerpts: ['requests.get'] }
          ]
        }
      }),
      run({ runId: 'run-2' })
    ])
    // 先确认仓储本身读得出来：读不出时下面的断言会以"空列表"失败，但原因会丢。
    const direct = await new NotebookRunRepository(root).findExisting('Mpro', 'session-1')
    expect(direct?.runs).toHaveLength(2)
    const read = createNotebookRiskReader({
      storageRoot: root,
      projectName: async () => 'Mpro'
    })
    const rows = await read({ projectId: 'project-1', sessionId: 'session-1' })
    expect(rows).toHaveLength(2)
    expect(rows[0].riskReview).toMatchObject({ verdict: 'review', ruleSetVersion: '2026.11.1' })
    // 没有回执的运行也要出现在列表里 —— 由导出层决定"没有回执 = 不携带"，而不是在这里消失。
    expect(rows[1].riskReview).toBeUndefined()
  })

  it('returns nothing when the project or the record is absent, never a guess', async () => {
    const read = createNotebookRiskReader({
      storageRoot: root,
      projectName: async () => 'Missing'
    })
    expect(await read({ projectId: 'project-1', sessionId: 'session-1' })).toEqual([])
    const readNoProject = createNotebookRiskReader({
      storageRoot: root,
      projectName: async () => undefined
    })
    expect(await readNoProject({ projectId: 'project-2', sessionId: 'session-1' })).toEqual([])
  })

  it('drops a malformed receipt instead of trusting it', async () => {
    await writeRunDocument('Mpro', 'session-9', [
      run({ riskReview: { verdict: 'review', ruleSetVersion: '', codeHash: 'nope', hits: [] } })
    ])
    const read = createNotebookRiskReader({ storageRoot: root, projectName: async () => 'Mpro' })
    const rows = await read({ projectId: 'project-1', sessionId: 'session-9' })
    expect(rows).toHaveLength(1)
    expect(rows[0].riskReview).toBeUndefined()
  })
})

describe('P6 — the audit page answers the receipt question end to end', () => {
  it('exports a real package and the independent verifier prints the verdict, rules and code digest', async () => {
    await writeRunDocument('Mpro', 'session-e2e', [
      run({
        riskReview: {
          verdict: 'review',
          ruleSetVersion: '2026.11.1',
          codeHash: 'c'.repeat(64),
          hits: [
            { ruleId: 'network-access', ruleVersion: '1', lines: [1], excerpts: ['requests.get'] }
          ]
        }
      })
    ])
    const read = createNotebookRiskReader({ storageRoot: root, projectName: async () => 'Mpro' })
    const destination = pathJoin(root, 'session-e2e.science')
    const session = {
      id: 'session-e2e',
      projectId: 'project-1',
      title: 'Mpro 模拟',
      cwd: root,
      status: 'idle',
      messages: [{ id: 'm1', role: 'user', text: '跑一下' }],
      artifacts: []
    } as unknown as PersistedChatSession
    const ports: SessionPackagePorts = {
      loadSession: async () => ({ status: 'found', session }),
      listReviews: async () => [],
      listEvidence: async () => [],
      listCitations: async () => [],
      listFiles: async () => ({ files: [], unreadable: [] }),
      readNotebookRiskReceipts: read,
      appVersion: '3.2.0',
      now: () => new Date('2026-12-10T00:00:00.000Z')
    }
    const result = await exportSessionPackage(ports, {
      projectId: 'project-1',
      sessionId: 'session-e2e',
      mode: 'essential',
      destinationPath: destination
    })
    expect(result.ok).toBe(true)

    // 独立校验器就是文档让接收方跑的那个脚本（只 import node: 内置模块），这里起子进程真跑一次。
    const audit = execFileSync(
      process.execPath,
      [pathJoin(process.cwd(), 'scripts/verify-session-package.mjs'), destination, '--markdown'],
      { encoding: 'utf8' }
    )
    expect(audit).toMatch(
      /6\. \*\*Approvals\*\* — plan approval: [^;]+; tool-permission decisions are not carried by this package; Notebook run-risk receipts: `run-1`: review \(rules 2026\.11\.1, code c{12}…, 1 hit\(s\)\)\./
    )
    expect(audit).not.toContain('requests.get')
  })
})

describe('P6 — plan approval reaches the audit page from the session document', () => {
  it('prints the terminal approval state the app recorded, and says not recorded when there was none', async () => {
    const exportWith = async (
      approval: 'approved' | 'rejected' | 'pending' | undefined,
      name: string
    ): Promise<string> => {
      const destination = pathJoin(root, `${name}.science`)
      const session = {
        id: `session-${name}`,
        projectId: 'project-1',
        title: 'Mpro 模拟',
        cwd: root,
        status: 'idle',
        agentModel: 'deepseek-chat',
        messages: [{ id: 'm1', role: 'user', text: '跑一下' }],
        artifacts: [],
        ...(approval ? { runtimeContext: { plan: { approval } } } : {})
      } as unknown as PersistedChatSession
      const ports: SessionPackagePorts = {
        loadSession: async () => ({ status: 'found', session }),
        listReviews: async () => [],
        listEvidence: async () => [],
        listCitations: async () => [],
        listFiles: async () => ({ files: [], unreadable: [] }),
        appVersion: '3.2.0',
        now: () => new Date('2026-12-10T00:00:00.000Z')
      }
      const result = await exportSessionPackage(ports, {
        projectId: 'project-1',
        sessionId: session.id,
        mode: 'essential',
        destinationPath: destination
      })
      expect(result.ok).toBe(true)
      return execFileSync(
        process.execPath,
        [pathJoin(process.cwd(), 'scripts/verify-session-package.mjs'), destination, '--markdown'],
        { encoding: 'utf8' }
      )
    }

    const approved = await exportWith('approved', 'approved')
    expect(approved).toContain('3. **Which model** — deepseek-chat.')
    expect(approved).toContain('6. **Approvals** — plan approval: approved;')

    const pending = await exportWith('pending', 'pending')
    expect(pending).toContain('plan approval: pending;')

    const none = await exportWith(undefined, 'none')
    expect(none).toContain('plan approval: not recorded;')
  })
})
