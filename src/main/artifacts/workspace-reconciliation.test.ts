import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

import {
  DEFAULT_WORKSPACE_RECONCILIATION_LIMITS,
  inferArtifactMimeType,
  isTextArtifactPath,
  scanWorkspaceForReconciliation,
  toArtifactFilename
} from './workspace-reconciliation'

// 对账的判据只有一条：**这一轮里被改动的、还没登记过的文件，能被挑出来**；挑不出来或挑多了都算错。
// 这些用例都在临时目录里跑，不碰用户工作区。

describe('workspace reconciliation scan', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-reconcile-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const write = async (relativePath: string, content = 'x'): Promise<string> => {
    const absolute = join(root, relativePath)
    await mkdir(join(absolute, '..'), { recursive: true })
    await writeFile(absolute, content)
    return absolute
  }

  it('picks up files written after the turn started and ignores older ones', async () => {
    await write('old.txt', 'old')
    // 窗口起点取在两次写入之间：mtime 比 Date.now() 细，隔 20ms 足够把「上一轮的文件」和
    // 「这一轮的文件」分开，而不是靠睡一秒钟来赌时间戳。
    await new Promise((resolve) => setTimeout(resolve, 20))
    // +1ms 让窗口起点严格晚于 old.txt 的 mtime：mtime 是纳秒精度、Date.now() 只有毫秒，
    // 相等会让「上一轮的文件」混进这一轮。
    const windowStart = Date.now() + 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    const fresh = await write('report/summary.csv', 'a,b\n1,2\n')

    const scan = await scanWorkspaceForReconciliation({ cwd: root, sinceMs: windowStart })

    // fresh 是在窗口之后改的，old 不在窗口里。
    expect(scan.candidates.map((candidate) => candidate.relativePath)).toEqual([
      'report/summary.csv'
    ])
    expect(scan.candidates.map((candidate) => candidate.filename)).toEqual(['report__summary.csv'])
    expect(scan.candidates[0]?.path).toBe(fresh)
  })

  it('keeps a relative filename so the artifact does not carry an absolute machine path', async () => {
    await write('nested/deep/table.tsv', 'a\tb\n')

    const scan = await scanWorkspaceForReconciliation({ cwd: root, sinceMs: 0 })

    // 报告用原相对路径，登记用压平的名字（产物账拒绝带分隔符的名字）。
    expect(scan.candidates[0]?.relativePath).toBe('nested/deep/table.tsv')
    expect(scan.candidates[0]?.filename).toBe('nested__deep__table.tsv')
  })

  it('skips dependency and VCS directories instead of reporting thousands of files', async () => {
    await write('node_modules/pkg/index.js', 'module.exports = 1')
    await write('.git/config', '[core]')
    await write('figure.png', 'png')

    const scan = await scanWorkspaceForReconciliation({ cwd: root, sinceMs: 0 })

    expect(scan.candidates.map((candidate) => candidate.relativePath)).toEqual(['figure.png'])
  })

  it('does not re-register files the caller already knows', async () => {
    const known = await write('already.txt', 'done')

    const scan = await scanWorkspaceForReconciliation({
      cwd: root,
      sinceMs: 0,
      knownPaths: new Set([known])
    })

    expect(scan.candidates).toHaveLength(0)
    expect(scan.skipped.alreadyKnown).toBe(1)
  })

  it('reports truncation when the file budget is reached instead of pretending the scan was clean', async () => {
    for (let index = 0; index < 5; index += 1) {
      await write(`f${index}.txt`, String(index))
    }

    const scan = await scanWorkspaceForReconciliation({
      cwd: root,
      sinceMs: 0,
      limits: { maxFiles: 2 }
    })

    expect(scan.candidates).toHaveLength(2)
    expect(scan.truncated).toBe(true)
    expect(scan.skipped.overFileBudget).toBeGreaterThan(0)
  })

  it('skips a file larger than the per-file cap and says so', async () => {
    await write('huge.bin', 'x'.repeat(2048))

    const scan = await scanWorkspaceForReconciliation({
      cwd: root,
      sinceMs: 0,
      limits: { maxFileBytes: 1024 }
    })

    expect(scan.candidates).toHaveLength(0)
    expect(scan.skipped.tooLarge).toBe(1)
  })

  it('stops before the total byte budget is exceeded', async () => {
    await write('a.txt', 'x'.repeat(800))
    await write('b.txt', 'x'.repeat(800))

    const scan = await scanWorkspaceForReconciliation({
      cwd: root,
      sinceMs: 0,
      limits: { maxTotalBytes: 1000 }
    })

    expect(scan.candidates).toHaveLength(1)
    expect(scan.truncated).toBe(true)
  })

  it('ships a default budget that no run can exceed silently', () => {
    expect(DEFAULT_WORKSPACE_RECONCILIATION_LIMITS.maxFiles).toBeGreaterThan(0)
    expect(DEFAULT_WORKSPACE_RECONCILIATION_LIMITS.maxTotalBytes).toBeGreaterThan(
      DEFAULT_WORKSPACE_RECONCILIATION_LIMITS.maxFileBytes
    )
  })
})

describe('artifact filename flattening', () => {
  it('flattens subdirectories because the artifact account rejects separators', async () => {
    // 这条不是为了好看：`assertSafeFilename` 直接拒绝 `report/summary.csv`，用相对路径登记会整批失败。
    expect(toArtifactFilename('report/summary.csv')).toBe('report__summary.csv')
    expect(toArtifactFilename('/a//b.txt')).toBe('a__b.txt')
    expect(toArtifactFilename('weird:name?.txt')).toBe('weird_name_.txt')
  })
})

describe('artifact typing helpers', () => {
  it('treats tabular and prose outputs as text, images as binary', () => {
    expect(isTextArtifactPath('/tmp/a.csv')).toBe(true)
    expect(isTextArtifactPath('/tmp/a.md')).toBe(true)
    expect(isTextArtifactPath('/tmp/a.png')).toBe(false)
  })

  it('infers a previewable mime type without claiming authority', () => {
    expect(inferArtifactMimeType('/tmp/a.png')).toBe('image/png')
    expect(inferArtifactMimeType('/tmp/a.json')).toBe('application/json')
    expect(inferArtifactMimeType('/tmp/a.parquet')).toBe('application/octet-stream')
  })
})
