import { describe, expect, it, vi, type Mock } from 'vitest'

import type { ArtifactVersionProvenance } from '../../shared/artifact-provenance'
import {
  REPRODUCIBILITY_MAX_COMPARE_BYTES,
  type ArtifactReproducibilityCheckRequest
} from '../../shared/reproducibility'
import {
  createArtifactReproducibilityService,
  type ArtifactReproducibilityServiceOptions,
  type RecipeReplayPort,
  type RecipeReplayRequest
} from './reproducibility-service'

const VERSION_SHA = 'a'.repeat(64)
const INPUT_SHA = 'c'.repeat(64)

const provenance = (): ArtifactVersionProvenance => ({
  // This fixture carries no connector reading journal; the projection says so by name rather than
  // omitting the section, so a reader cannot mistake an absent field for an unread one.
  readings: { state: 'unavailable', reason: 'not-recorded' },
  structureObservations: { state: 'unavailable', reason: 'not-recorded' },
  descriptor: {
    id: 'version-1',
    artifactId: 'artifact-1',
    versionId: 'version-1',
    versionNumber: 1,
    checksum: VERSION_SHA,
    createdAt: '2026-08-06T00:00:00.000Z',
    state: 'finalized',
    projectName: 'project-1',
    sessionId: 'session-1',
    runId: 'artifact-run-1',
    name: 'cos.png',
    size: 8,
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
    filename: 'cos.png',
    content_type: 'image/png',
    size_bytes: 8,
    checksum: VERSION_SHA,
    created_at: '2026-08-06T00:00:00.000Z',
    conversation: {
      root_frame_id: 'root-1',
      agent_frame_id: 'agent-1',
      message_branch_id: 'branch-1',
      runtime_segment_id: 'segment-1',
      prompt_message_id: 'prompt-1'
    },
    is_user_upload: false,
    execution_status: { state: 'available' },
    inputs: [
      {
        ordinal: 0,
        input_file_version_id: 'upload-version-1',
        source_kind: 'upload-version',
        source_file_id: 'upload-1',
        source_version_number: 1,
        source_created_at: '2026-08-05T23:00:00.000Z',
        source_project_id: 'project-1',
        source_session_id: 'session-1',
        filename: 'groups.csv',
        content_type: 'text/csv',
        size_bytes: 20,
        checksum: INPUT_SHA,
        storage_key: 'uploads/project-1/groups.csv',
        strongest_association: 'resolver-accessed'
      }
    ],
    producer: {
      state: 'available',
      notebook_session_id: 'session-1',
      producer_run_id: 'run-2',
      run_index: 2,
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
      packages: [
        {
          name: 'pandas',
          version: '2.3.1',
          version_status: 'known',
          ecosystem: 'python',
          evidence_sources: ['python-importlib-metadata'],
          loaded_state: 'loaded'
        }
      ],
      inventory_sources: ['interpreter-native'],
      installed_inventory: {
        captured_at: '2026-08-06T00:00:00.000Z',
        source: 'full-scan',
        validation: 'full-scan'
      },
      captured_at: '2026-08-06T00:00:00.000Z',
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
    messageBranchId: 'branch-1',
    terminalPromptMessageId: 'prompt-1',
    producerRunId: 'run-2',
    producerRunIndex: 2,
    createdAt: '2026-08-06T00:00:00.000Z',
    inputFiles: [
      {
        inputFileVersionId: 'upload-version-1',
        sourceKind: 'upload-version',
        sourceFileId: 'upload-1',
        sourceProjectId: 'project-1',
        sourceSessionId: 'session-1',
        filename: 'groups.csv',
        sizeBytes: 20,
        checksum: INPUT_SHA,
        association: 'resolver-accessed',
        availability: { state: 'available' }
      }
    ],
    runs: [
      {
        runId: 'run-2',
        runIndex: 2,
        agentFrameId: 'agent-1',
        messageBranchId: 'branch-1',
        runtimeSegmentId: 'segment-1',
        promptMessageId: 'prompt-1',
        kernelKind: 'python',
        environmentName: 'python',
        script: 'import matplotlib.pyplot as plt\nplt.plot([1, 2])\nplt.savefig("cos.png")',
        status: 'completed',
        startedAt: '2026-08-06T00:00:00.000Z',
        completedAt: '2026-08-06T00:00:01.000Z',
        outputs: [{ type: 'text', text: 'saved cos.png' }],
        inputFileVersionKeys: [
          { sourceKind: 'upload-version', inputFileVersionId: 'upload-version-1' }
        ]
      }
    ]
  },
  messages: { state: 'unavailable', reason: 'not-loaded' },
  review: { state: 'unavailable', reason: 'not-loaded' }
})

const request = (
  overrides: Partial<ArtifactReproducibilityCheckRequest> = {}
): ArtifactReproducibilityCheckRequest => ({
  projectId: 'project-1',
  appSessionId: 'session-1',
  artifactId: 'artifact-1',
  versionId: 'version-1',
  artifactStorageSessionId: 'session-1',
  artifactRunId: 'artifact-run-1',
  reexecute: false,
  reproducedFiles: ['/workspace/rerun/cos.png'],
  allowedImportRoots: ['/workspace'],
  ...overrides
})

// The app's own replay: by default it reproduces the sealed Version byte for byte.
const replayProducing = (sha256 = VERSION_SHA): Mock<RecipeReplayPort> =>
  vi.fn(async ({ plan }: RecipeReplayRequest) => ({
    state: 'completed' as const,
    exitCode: 0,
    detail: 'The replay exited with code 0.',
    outputs: plan.expectedOutputs.map((output) => ({
      filename: output.filename,
      sizeBytes: output.sizeBytes,
      sha256
    })),
    missingOutputs: [],
    stdoutTail: '',
    stderrTail: ''
  }))

const refusedReplay = (
  refusal: 'interpreter-missing' = 'interpreter-missing'
): Mock<RecipeReplayPort> =>
  vi.fn(async () => ({
    state: 'refused' as const,
    refusal,
    detail: 'The recorded environment "python" is not installed in this app.',
    outputs: [],
    missingOutputs: [],
    stdoutTail: '',
    stderrTail: ''
  }))

const compareTwoFiles = vi.fn(async (path: string) => ({
  state: 'observed' as const,
  path,
  filename: path.split('/').at(-1) ?? path,
  sizeBytes: path.endsWith('groups.csv') ? 20 : 8,
  sha256: path.endsWith('groups.csv') ? INPUT_SHA : VERSION_SHA
}))

const harness = (
  overrides: Partial<ArtifactReproducibilityServiceOptions> = {}
): {
  service: ReturnType<typeof createArtifactReproducibilityService>
  observeFile: ArtifactReproducibilityServiceOptions['observeFile']
  runReplay: Mock<RecipeReplayPort>
} => {
  const defaultObserveFile = vi.fn(async (path: string) => ({
    state: 'observed' as const,
    path,
    filename: path.split('/').at(-1) ?? path,
    sizeBytes: 8,
    sha256: VERSION_SHA
  }))
  const defaultRunReplay = replayProducing()
  const service = createArtifactReproducibilityService({
    getVersionProvenance: async () => provenance(),
    observeFile: defaultObserveFile,
    runReplay: defaultRunReplay,
    now: () => new Date('2026-09-13T00:00:00.000Z'),
    ...overrides
  })

  return {
    service,
    observeFile: overrides.observeFile ?? defaultObserveFile,
    runReplay: (overrides.runReplay ?? defaultRunReplay) as Mock<RecipeReplayPort>
  }
}

describe('createArtifactReproducibilityService', () => {
  // 端到端的那一格：记录侧内容 + 声明容差 → 差别被命名，但判定不放水。
  // 重跑那条路同样要能用容差：产出的内容是 runner 在删除工作目录之前交回来的。
  // R2 的两格：记录里写着 content_type，就不该让每次检查都退化成「没法比」。
  it('declares a text comparison from the recorded content type when the caller declares nothing', async () => {
    const { service } = harness({
      getVersionProvenance: async () => {
        const base = provenance()
        return {
          ...base,
          descriptor: { ...base.descriptor, name: 'groups.txt' },
          evidence: { ...base.evidence, filename: 'groups.txt', content_type: 'text/plain' }
        }
      },
      observeFile: async (path) => ({
        state: 'observed' as const,
        path,
        filename: 'groups.txt',
        sizeBytes: 8,
        // 字节不同（同一份文本的另一种编码/行尾），内容比对才是唯一能说「内容一致」的东西。
        sha256: 'f'.repeat(64),
        text: { state: 'read' as const, content: 'a,b\n1,2\n' }
      }),
      readRecordedContent: async () => ({ state: 'read' as const, content: 'a,b\n1,2\n' })
    })

    const report = await service.check(request({ reproducedFiles: ['/tmp/groups.txt'] }))

    expect(report.comparisons[0]?.comparison).toMatchObject({ outcome: 'identical' })
  })

  it('does not invent a comparison for a binary artifact', async () => {
    // image/png 没有「怎么比」的默认答案 —— 推一条出来就是在替作者宣布两个 PNG 相等。
    const { service } = harness({
      observeFile: async (path) => ({
        state: 'observed' as const,
        path,
        filename: 'cos.png',
        sizeBytes: 8,
        sha256: 'f'.repeat(64),
        text: { state: 'read' as const, content: 'binary-ish' }
      }),
      readRecordedContent: async () => ({ state: 'skipped' as const, reason: 'not-text' as const })
    })

    const report = await service.check(request({ reproducedFiles: ['/tmp/cos.png'] }))

    expect(report.comparisons[0]?.comparison).toBeUndefined()
  })

  it('applies a declared tolerance to what the replay itself produced', async () => {
    const { service } = harness({
      runReplay: async () => ({
        state: 'completed' as const,
        detail: 'The replay exited with code 0.',
        outputs: [
          {
            filename: 'cos.png',
            sizeBytes: 8,
            sha256: 'f'.repeat(64),
            text: { state: 'read' as const, content: '0.30000000000000004 1' }
          }
        ],
        missingOutputs: [],
        stdoutTail: '',
        stderrTail: ''
      }),
      readRecordedContent: async () => ({ state: 'read' as const, content: '0.3 1' })
    })

    const report = await service.check(
      request({
        reexecute: true,
        declaredComparison: { mode: 'numeric', tolerance: { relative: 1e-9, absolute: 0 } }
      })
    )

    expect(report.comparisons[0]).toMatchObject({ outcome: 'within-tolerance' })
    expect(report.counts.withinTolerance).toBe(1)
    expect(report.verdict).toBe('not-reproduced')
  })

  it('reports where the replay actually found a nested output', async () => {
    const { service } = harness({
      runReplay: async () => ({
        state: 'completed' as const,
        detail: 'The replay exited with code 0.',
        outputs: [
          {
            filename: 'cos.png',
            relativePath: 'outputs/cos.png',
            sizeBytes: 8,
            sha256: VERSION_SHA
          }
        ],
        missingOutputs: [],
        stdoutTail: '',
        stderrTail: ''
      })
    })

    const report = await service.check(request({ reexecute: true }))

    expect(report.comparisons[0]).toMatchObject({
      filename: 'cos.png',
      path: 'outputs/cos.png',
      outcome: 'identical'
    })
    // 重跑产出且每一份都比对成功 ⇒ 判定是 `reproduced`（`bytes-match` 只用于「没有重跑、只比外部字节」）。
    expect(report.verdict).toBe('reproduced')
  })

  it('says a same-named output was ambiguous rather than claiming it is missing', async () => {
    const { service } = harness({
      runReplay: async () => ({
        state: 'completed' as const,
        detail: 'The replay exited with code 0. Could not pick a single cos.png',
        outputs: [],
        missingOutputs: [],
        ambiguousOutputs: [{ filename: 'cos.png', candidates: ['a/cos.png', 'b/cos.png'] }],
        stdoutTail: '',
        stderrTail: ''
      })
    })

    const report = await service.check(request({ reexecute: true }))

    expect(report.comparisons[0]).toMatchObject({
      outcome: 'not-compared',
      reason: 'reproduction-file-ambiguous'
    })
    expect(report.verdict).toBe('inconclusive')
  })

  it('names a difference inside a declared tolerance without calling the check a reproduction', async () => {
    const { service } = harness({
      observeFile: async (path) => ({
        state: 'observed' as const,
        path,
        filename: path.split('/').at(-1) ?? path,
        // 大小与记录一致（8）：大小不同会在内容比对之前就判 size-mismatch，那是另一回事。
        sizeBytes: 8,
        // 字节与记录不同 —— 这正是容差要处理的情形。
        sha256: 'f'.repeat(64),
        text: { state: 'read' as const, content: '0.30000000000000004 1' }
      }),
      readRecordedContent: async () => ({ state: 'read' as const, content: '0.3 1' })
    })

    const report = await service.check(
      request({
        declaredComparison: { mode: 'numeric', tolerance: { relative: 1e-9, absolute: 0 } }
      })
    )

    expect(report.comparisons[0]).toMatchObject({ outcome: 'within-tolerance' })
    expect(report.comparisons[0]?.comparison?.maxDeviation?.index).toBe(0)
    expect(report.counts).toMatchObject({ withinTolerance: 1, mismatched: 0, identical: 0 })
    expect(report.requiredLabels).toContain('within-declared-tolerance')
    // 容差内的差别仍不是复现成功。
    expect(report.verdict).toBe('not-reproduced')
  })

  it('reports a byte match without re-execution as bytes-match, never reproduced', async () => {
    const { service } = harness()
    const report = await service.check(request())

    expect(report.verdict).toBe('bytes-match')
    expect(report.evidenceKind).toBe('external-bytes')
    expect(report.requiredLabels).toContain('external-bytes-no-reexecution')
    expect(report.counts).toEqual({
      compared: 1,
      identical: 1,
      withinTolerance: 0,
      mismatched: 0,
      notCompared: 0
    })
    expect(report.checkedAt).toBe('2026-09-13T00:00:00.000Z')
    expect(report.replay?.execution).toBeUndefined()
  })

  it('grades matching bytes as R1 and names the missing re-run as the gap', async () => {
    const { service } = harness()

    const report = await service.check(request())

    // 字节对得上只到 R1：没人重跑过，就不该有任何更高级别的样子。
    expect(report.grade.grade).toBe('R1')
    expect(report.grade.reached).toEqual(['R0', 'R1'])
    expect(report.grade.gaps).toEqual(['never-re-executed'])
    expect(report.grade.labels).toContain('reproduction-grade:R1')
    expect(report.grade.labels).toContain('not-reached:never-re-executed')
  })

  it('reports whether the app could replay the recipe, without ever claiming it did', async () => {
    const { service } = harness()
    const report = await service.check(request())

    expect(report.replay).toEqual({
      runnable: true,
      refusals: [],
      notes: [
        'Replay runs the recorded cells in order inside one fresh interpreter session in an isolated working directory.',
        'Only the sealed Version file is graded; other outputs of the replay have no recorded counterpart and are reported as not-compared.'
      ],
      kernelKind: 'python',
      stagedInputCount: 1,
      expectedOutputCount: 1
    })
    // A runnable plan is still not an execution: the verdict stays a byte comparison.
    expect(report.verdict).toBe('bytes-match')
  })

  it('says what the replay is missing when the recipe is not sealed', async () => {
    const value = provenance()
    const { service } = harness({
      getVersionProvenance: async () => ({ ...value, execution: undefined })
    })
    const report = await service.check(request())

    expect(report.replay).toMatchObject({ runnable: false })
    expect(report.replay?.refusals).toContain('recipe-not-sealed')
    expect(report.replay?.refusals).toContain('execution-evidence-missing')
  })

  it('reports reproduction only when the app itself re-ran the recipe', async () => {
    const { service, runReplay } = harness()
    const report = await service.check(request({ reexecute: true }))

    expect(runReplay).toHaveBeenCalledTimes(1)
    expect(report.verdict).toBe('reproduced')
    expect(report.evidenceKind).toBe('app-reexecution')
    expect(report.requiredLabels).not.toContain('external-bytes-no-reexecution')
    expect(report.replay?.execution).toEqual({
      state: 'completed',
      detail: 'The replay exited with code 0.',
      producedOutputCount: 1,
      missingOutputCount: 0
    })
  })

  it('hands the app the recorded inputs to stage, not caller-supplied paths', async () => {
    const { service, observeFile, runReplay } = harness()
    await service.check(request({ reexecute: true, reproducedFiles: ['/workspace/rerun/cos.png'] }))

    expect(observeFile).not.toHaveBeenCalled()
    expect(runReplay.mock.calls[0][0].inputs).toEqual([
      {
        filename: 'groups.csv',
        sha256: INPUT_SHA,
        sizeBytes: 20,
        path: 'uploads/project-1/groups.csv'
      }
    ])
  })

  it('fails the check when the app replay produced different bytes', async () => {
    const { service } = harness({ runReplay: replayProducing('e'.repeat(64)) })
    const report = await service.check(request({ reexecute: true }))

    expect(report.verdict).toBe('not-reproduced')
    expect(report.counts.mismatched).toBe(1)
    expect(report.evidenceKind).toBe('app-reexecution')
  })

  it('refuses to grade a replay whose environment is missing, and says why', async () => {
    const { service, runReplay } = harness({ runReplay: refusedReplay() })
    const report = await service.check(request({ reexecute: true }))

    expect(runReplay).toHaveBeenCalledTimes(1)
    expect(report.verdict).toBe('not-checkable')
    expect(report.verdict).not.toBe('reproduced')
    expect(report.replay?.execution).toMatchObject({
      state: 'refused',
      refusal: 'interpreter-missing',
      producedOutputCount: 0
    })
  })

  it('never claims a reproduction when no replay runner is configured', async () => {
    const { service } = harness({ runReplay: undefined })
    const report = await service.check(request({ reexecute: true }))

    expect(report.verdict).toBe('not-checkable')
    expect(report.replay?.execution).toMatchObject({
      state: 'refused',
      refusal: 'replay-not-configured'
    })
  })

  it('compares declared recipe inputs as well as the Version file when handed paths', async () => {
    const { service, observeFile } = harness({ observeFile: compareTwoFiles })
    const report = await service.check(
      request({
        reproducedFiles: ['/workspace/rerun/cos.png', '/workspace/rerun/groups.csv']
      })
    )

    expect(observeFile).toHaveBeenCalledTimes(2)
    expect(report.verdict).toBe('bytes-match')
    expect(report.comparisons.map((comparison) => comparison.outcome)).toEqual([
      'identical',
      'identical'
    ])
  })

  it('turns an unreadable reproduction into a per-file not-compared outcome', async () => {
    const { service } = harness({
      observeFile: vi.fn(async (path: string) => ({
        state: 'unreadable' as const,
        path,
        filename: 'cos.png',
        reason: 'not-found' as const
      }))
    })
    const report = await service.check(request())

    expect(report.comparisons[0].outcome).toBe('not-compared')
    expect(report.comparisons[0].reason).toBe('reproduction-file-missing')
    expect(report.verdict).toBe('inconclusive')
  })

  it('does not credit a file the sealed recipe has no counterpart for', async () => {
    const { service } = harness({
      observeFile: vi.fn(async (path: string) => ({
        state: 'observed' as const,
        path,
        filename: 'unrelated.csv',
        sizeBytes: 8,
        sha256: VERSION_SHA
      }))
    })
    const report = await service.check(request())

    expect(report.comparisons[0].reason).toBe('no-counterpart-in-recipe')
    expect(report.verdict).toBe('inconclusive')
  })

  it('withholds a verdict when the compared file exceeds the byte bound', async () => {
    const { service } = harness({
      observeFile: vi.fn(async (path: string) => ({
        state: 'observed' as const,
        path,
        filename: 'cos.png',
        sizeBytes: REPRODUCIBILITY_MAX_COMPARE_BYTES + 1,
        sha256: VERSION_SHA
      }))
    })
    const report = await service.check(request())

    expect(report.verdict).toBe('inconclusive')
    expect(report.requiredLabels).toContain('partial-comparison')
    expect(report.reasons).toContain('comparison-bound-exceeded')
  })

  it('refuses to grade a check when the recipe is not sealed', async () => {
    const value = provenance()
    const { service, runReplay } = harness({
      getVersionProvenance: async () => ({ ...value, execution: undefined })
    })
    const report = await service.check(request({ reexecute: true }))

    expect(report.recipe.sealed).toBe(false)
    expect(report.verdict).toBe('not-checkable')
    expect(report.requiredLabels).toContain('recipe-not-sealed')
    // A recipe that cannot be replayed faithfully is not replayed at all.
    expect(runReplay).not.toHaveBeenCalled()
  })

  it('reports no reproduced files instead of inventing a pass', async () => {
    const { service } = harness()
    const report = await service.check(request({ reproducedFiles: [] }))

    expect(report.comparisons).toEqual([])
    expect(report.verdict).toBe('not-checkable')
    expect(report.reasons).toContain('no-reproduced-files')
  })

  it('rejects an unknown Version instead of grading it', async () => {
    const { service } = harness({ getVersionProvenance: async () => undefined })

    await expect(service.check(request())).rejects.toThrow(
      'Artifact Version not found in this Project and Session.'
    )
  })

  it('bounds how many files one check may compare', async () => {
    const { service } = harness()

    await expect(
      service.check(
        request({ reproducedFiles: Array.from({ length: 201 }, (_, index) => `/w/f${index}.png`) })
      )
    ).rejects.toThrow('At most 200 reproduced files may be compared in one check.')
  })

  it('reads only the sections a reproducibility verdict grades', async () => {
    // The verdict grades the descriptor, evidence and execution sections. Messages, review and the
    // readings journal take no part in it, so the read asks for them off rather than paying for the
    // journal file (v1.93.1's contract: only the reads that can carry readings pay for them).
    const getVersionProvenance = vi.fn(async (_request: unknown, _sections?: unknown) =>
      provenance()
    )
    const { service } = harness({ getVersionProvenance })

    await service.check(request())

    expect(getVersionProvenance.mock.calls[0]?.[1]).toEqual({
      execution: true,
      messages: false,
      review: false,
      readings: false,
      // D3: the structure-observation journal is a per-session file read like the readings, so the
      // verdict's read says so explicitly as well instead of paying for it implicitly.
      structureObservations: false,
      reproduction: false
    })
  })
})
