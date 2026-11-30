import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { ArtifactVersionProvenance } from '../../shared/artifact-provenance'
import { createArtifactReproducibilityService } from './reproducibility-service'
import { runSealedRecipeReplay } from './reproducibility-replay-runner'

// 真实执行，不是模拟：真 python 解释器跑真脚本，产出真文件，再由真服务定级。
//
// 为什么需要这一支：fake-agent 的 e2e 到不了 R1 —— 它不执行 kernel，因此没有 execution 记录，
// 配方封不住（缺口 `recipe-not-sealed`）。要证明「记录能被重跑」，就必须真跑一次。
// 这里绕开的是 agent 那一层（不调模型），repository/service/replay-runner 全是产品自己的代码。
//
// 没有 python3 的机器跳过并说明原因：跳过不是通过，报告里必须看得出来。

const PYTHON = process.env.PURESCIENCE_TEST_PYTHON ?? 'python3'
const pythonAvailable = spawnSync(PYTHON, ['-c', 'print(1)'], { timeout: 10_000 }).status === 0

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

// 一个最小的分析脚本：产出稳定的 CSV（浮点数刻意写成 0.1 + 0.2 的形状，便于将来接内容比对）。
const produceRecordedOutput = async (
  dir: string,
  script: string,
  filename: string
): Promise<{ path: string; bytes: Buffer }> => {
  const scriptPath = join(dir, 'make.py')
  await writeFile(scriptPath, script, 'utf8')
  const run = spawnSync(PYTHON, [scriptPath], { cwd: dir, timeout: 60_000 })
  if (run.status !== 0) throw new Error(`fixture script failed: ${run.stderr?.toString()}`)
  const path = join(dir, filename)
  return { path, bytes: await readFile(path) }
}

const provenanceOf = ({
  filename,
  checksum,
  sizeBytes,
  script
}: {
  filename: string
  checksum: string
  sizeBytes: number
  script: string
}): ArtifactVersionProvenance =>
  ({
    readings: { state: 'unavailable', reason: 'not-recorded' },
    structureObservations: { state: 'unavailable', reason: 'not-recorded' },
    descriptor: {
      id: 'version-1',
      artifactId: 'artifact-1',
      versionId: 'version-1',
      versionNumber: 1,
      checksum,
      createdAt: '2026-09-13T00:00:00.000Z',
      state: 'finalized',
      projectName: 'project-1',
      sessionId: 'session-1',
      runId: 'artifact-run-1',
      name: filename,
      size: sizeBytes,
      mtimeMs: 1
    },
    contentStatus: { state: 'available' },
    evidence: {
      schema_version: 1,
      project_id: 'project-1',
      app_session_id: 'session-1',
      artifact_id: 'artifact-1',
      version_id: 'version-1',
      version_number: 1,
      filename,
      content_type: 'text/csv',
      size_bytes: sizeBytes,
      checksum,
      created_at: '2026-09-13T00:00:00.000Z',
      conversation: {
        root_frame_id: 'root-1',
        agent_frame_id: 'agent-1',
        message_branch_id: 'branch-1',
        runtime_segment_id: 'segment-1',
        prompt_message_id: 'prompt-1'
      },
      is_user_upload: false,
      execution_status: { state: 'available' },
      inputs: [],
      producer: {
        state: 'available',
        notebook_session_id: 'session-1',
        producer_run_id: 'run-1',
        run_index: 1,
        kernel_kind: 'python',
        association_method: 'agent-declared-and-session-validated'
      },
      environment: {
        capture_kind: 'completed-run',
        environment_name: 'python',
        runtime_version: '3.13.5',
        runtime_source: 'managed',
        kernel_kind: 'python',
        platform: 'darwin',
        architecture: 'arm64',
        // 空清单会让 lock 自己报「没记录任何包」（`no-packages-recorded`），环境就算不完整 —— R1 卡在这里，
        // 不是产品判错，是记录本身缺东西。
        packages: [
          {
            name: 'csv',
            version: '3.13.5',
            version_status: 'known',
            ecosystem: 'python',
            evidence_sources: ['interpreter-native'],
            loaded_state: 'loaded'
          }
        ],
        inventory_sources: ['interpreter-native'],
        installed_inventory: {
          captured_at: '2026-09-13T00:00:00.000Z',
          source: 'full-scan',
          validation: 'full-scan'
        },
        captured_at: '2026-09-13T00:00:00.000Z',
        source_manifest_checksum: 'd'.repeat(64),
        complete: true,
        capture_status: 'complete'
      },
      environment_status: { state: 'available' }
    },
    execution: {
      schemaVersion: 2,
      rootFrameId: 'root-1',
      agentFrameId: 'agent-1',
      runs: [
        {
          runId: 'run-1',
          runIndex: 1,
          kernelKind: 'python',
          script,
          scriptTruncated: false,
          status: 'completed',
          startedAt: '2026-09-13T00:00:00.000Z',
          finishedAt: '2026-09-13T00:00:01.000Z'
        }
      ]
    }
  }) as unknown as ArtifactVersionProvenance

// 三类样例：表格（文本数值）、图（二进制）、文本报告。跑的不是三份代码，是三种产出形态 ——
// 判定对它们说的是同一句话（一致 / 不一致），但路径不同：二进制不能被当文本吞掉，CSV 的换行
// 与浮点写法必须逐字节稳定。
const SAMPLES: Array<{ name: string; filename: string; body: string }> = [
  {
    name: 'table',
    filename: 'stats.csv',
    body: `import csv
rows = [["group", "value"], ["a", repr(0.1 + 0.2)], ["b", "2.0"]]
with open("stats.csv", "w", newline="", encoding="utf-8") as handle:
    csv.writer(handle).writerows(rows)
`
  },
  {
    name: 'figure',
    filename: 'plot.png',
    body: `# 8x8 PNG 头 + 全零像素数据：二进制样例，用来证明摘要比对不经过文本解码
data = bytes([137, 80, 78, 71, 13, 10, 26, 10]) + bytes(64)
open("plot.png", "wb").write(data)
`
  },
  {
    name: 'text report',
    filename: 'report.txt',
    body: `lines = ["# 分析报告", "", "- 样本数: 2", "- 结论: 见附表"]
open("report.txt", "w", encoding="utf-8").write(chr(10).join(lines) + chr(10))
`
  }
]

describe.skipIf(!pythonAvailable)('reproduction end to end with a real interpreter', () => {
  it.each(SAMPLES)(
    'grades a $name version the app re-ran itself, and reaches R2 only because it really ran',
    async (sample) => {
      const dir = await mkdtemp(join(tmpdir(), `ps-repro-${sample.name.replace(/\s+/g, '-')}-`))
      const recorded = await produceRecordedOutput(dir, sample.body, sample.filename)
      const recordedChecksum = sha256(recorded.bytes)

      const service = createArtifactReproducibilityService({
        getVersionProvenance: async () =>
          provenanceOf({
            filename: sample.filename,
            checksum: recordedChecksum,
            sizeBytes: recorded.bytes.byteLength,
            script: sample.body
          }),
        // 观测器就是产品那个：真读磁盘、真算摘要。
        observeFile: async (path) => ({
          state: 'observed',
          path,
          filename: path.split('/').at(-1) ?? path,
          sizeBytes: (await readFile(path)).byteLength,
          sha256: sha256(await readFile(path))
        }),
        // 重放就是产品那个 runner：真起 python、真产出文件。
        runReplay: async ({ plan }) =>
          runSealedRecipeReplay({
            kernelKind: plan.kernelKind,
            scripts: plan.scripts,
            interpreterPath: PYTHON,
            expectedOutputFilenames: plan.expectedOutputs.map((output) => output.filename),
            inputs: []
          }),
        readRecordedContent: async () => ({
          state: 'read',
          content: recorded.bytes.toString('utf8')
        }),
        now: () => new Date('2026-09-13T00:00:00.000Z')
      })

      const report = await service.check({
        projectId: 'project-1',
        appSessionId: 'session-1',
        artifactId: 'artifact-1',
        versionId: 'version-1',
        artifactStorageSessionId: 'session-1',
        artifactRunId: 'artifact-run-1',
        reexecute: true,
        reproducedFiles: [],
        allowedImportRoots: [dir]
      })

      // 读数：真实重跑才有 R2；gaps 里不该再有 never-re-executed。
      expect(report.replay?.execution?.state).toBe('completed')
      expect(report.grade.grade).toBe('R2')
      expect(report.grade.gaps).not.toContain('never-re-executed')
      expect(report.verdict).toBe('reproduced')
      expect(report.counts).toMatchObject({ compared: 1, identical: 1, mismatched: 0 })
      expect(report.environmentLock.gaps).toEqual([])
    }
  )
})
