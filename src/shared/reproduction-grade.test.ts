import { describe, expect, it } from 'vitest'

import {
  environmentCaptureFromLock,
  gradeReproduction,
  gradeLabels,
  parseStoredReproductionGrade,
  REPRODUCTION_GRADE_LEVELS,
  serializeStoredReproductionGrade,
  STORED_REPRODUCTION_GRADE_HISTORY_LIMIT,
  storedReproductionGradeFromReport,
  type ReproductionGradeFacts,
  type StoredReproductionGrade
} from './reproduction-grade'

const facts = (overrides: Partial<ReproductionGradeFacts> = {}): ReproductionGradeFacts => ({
  recordPresent: true,
  recipeSealed: true,
  environmentCapture: 'complete',
  inputsAvailable: true,
  reexecution: 'not-attempted',
  verdict: 'bytes-match',
  localMachineId: 'machine-a',
  localKeyId: 'key-a',
  ...overrides
})

describe('reproduction grade', () => {
  it('stops below R0 when the record cannot even be read, and says so instead of the lowest passing label', () => {
    const report = gradeReproduction(facts({ recordPresent: false }))

    expect(report.grade).toBe('R0')
    expect(report.reached).toEqual([])
    expect(report.gaps).toContain('record-not-readable')
    // 连 R0 都没真达到：级别名照给，但标签里必须带着「未达 record-not-readable」。
    expect(report.labels).toContain('not-reached:record-not-readable')
  })

  it('reports R0 when the record holds but the environment cannot be rebuilt', () => {
    const report = gradeReproduction(facts({ recipeSealed: false, environmentCapture: 'partial' }))

    expect(report.grade).toBe('R0')
    expect(report.reached).toEqual(['R0'])
    expect(report.gaps).toEqual(['recipe-not-sealed', 'environment-capture-incomplete'])
  })

  it('reaches R1 only when every rebuild precondition holds, and admits nobody re-ran it', () => {
    const report = gradeReproduction(facts())

    expect(report.grade).toBe('R1')
    expect(report.reached).toEqual(['R0', 'R1'])
    expect(report.gaps).toEqual(['never-re-executed'])
  })

  it('refuses to call matching bytes a re-run', () => {
    // 这条是分级的门槛：bytes-match 说明文件对得上，说明不了有人重跑过。
    const report = gradeReproduction(facts({ reexecution: 'completed', verdict: 'bytes-match' }))

    expect(report.grade).toBe('R1')
    expect(report.gaps).toEqual(['bytes-match-is-not-a-re-run'])
  })

  it('reaches R2 when this machine re-ran the recipe and the outputs agreed', () => {
    const report = gradeReproduction(facts({ reexecution: 'completed', verdict: 'reproduced' }))

    expect(report.grade).toBe('R2')
    expect(report.reached).toEqual(['R0', 'R1', 'R2'])
    expect(report.gaps).toEqual(['no-third-party-attestation'])
  })

  it('keeps the four failures distinct, because their remedies differ', () => {
    const failed = gradeReproduction(facts({ reexecution: 'failed' }))
    const timedOut = gradeReproduction(facts({ reexecution: 'timed-out' }))
    const refused = gradeReproduction(facts({ reexecution: 'refused' }))

    expect(failed.gaps).toEqual(['re-execution-failed'])
    expect(timedOut.gaps).toEqual(['re-execution-timed-out'])
    expect(refused.gaps).toEqual(['re-execution-refused'])
  })

  it('reaches R3 only on an attestation from another machine', () => {
    const report = gradeReproduction(
      facts({
        reexecution: 'completed',
        verdict: 'reproduced',
        attestations: [
          {
            machineId: 'machine-b',
            keyId: 'key-b',
            verdict: 'reproduced',
            attestedAt: '2026-12-01T00:00:00.000Z'
          }
        ]
      })
    )

    expect(report.grade).toBe('R3')
    expect(report.gaps).toEqual([])
  })

  it('does not let this machine attest for itself', () => {
    const selfByMachine = gradeReproduction(
      facts({
        reexecution: 'completed',
        verdict: 'reproduced',
        attestations: [
          {
            machineId: 'machine-a',
            keyId: 'key-b',
            verdict: 'reproduced',
            attestedAt: '2026-12-01T00:00:00.000Z'
          }
        ]
      })
    )
    const selfByKey = gradeReproduction(
      facts({
        reexecution: 'completed',
        verdict: 'reproduced',
        attestations: [
          {
            machineId: 'machine-b',
            keyId: 'key-a',
            verdict: 'reproduced',
            attestedAt: '2026-12-01T00:00:00.000Z'
          }
        ]
      })
    )

    expect(selfByMachine.grade).toBe('R2')
    expect(selfByMachine.gaps).toEqual(['no-third-party-attestation'])
    expect(selfByKey.grade).toBe('R2')
    expect(selfByKey.gaps).toEqual(['no-third-party-attestation'])
  })

  it('distinguishes an attestation that exists from one that agreed', () => {
    const report = gradeReproduction(
      facts({
        reexecution: 'completed',
        verdict: 'reproduced',
        attestations: [
          {
            machineId: 'machine-b',
            keyId: 'key-b',
            verdict: 'not-reproduced',
            attestedAt: '2026-12-01T00:00:00.000Z'
          }
        ]
      })
    )

    expect(report.grade).toBe('R2')
    expect(report.gaps).toEqual(['third-party-attestation-not-reproduced'])
  })

  it('never claims a level above the facts, whatever a caller passes for the verdict', () => {
    // 没重跑却给了 reproduced：仍然停在 R1。级别来自事实，不来自判定字段。
    const report = gradeReproduction(facts({ reexecution: 'not-attempted', verdict: 'reproduced' }))

    expect(report.grade).toBe('R1')
    expect(report.gaps).toEqual(['never-re-executed'])
  })

  it('carries the claim of the level it stopped at, not the one it wished for', () => {
    const report = gradeReproduction(facts())
    const claim = REPRODUCTION_GRADE_LEVELS.find((level) => level.grade === 'R1')?.claim

    expect(report.labels).toContain(`reproduction-grade:R1`)
    expect(report.labels).toContain(`claim:${claim}`)
  })

  it('emits labels with no gaps at R3, so a surface cannot invent an unmet item', () => {
    const labels = gradeLabels('R3', [])

    expect(labels).toEqual(['reproduction-grade:R3', `claim:${REPRODUCTION_GRADE_LEVELS[3].claim}`])
  })

  // N18：R1 的证据是导出的那份 lock，不是配方里的一句 captureStatus。两者可以不一致，
  // 不一致时以 lock 为准 —— 否则「捕获完成」这句自述就能换来一个 R1。
  describe('the environment claim comes from the lock, not from the recipe', () => {
    it('calls a lock with no gaps complete', () => {
      expect(
        environmentCaptureFromLock({
          schemaVersion: 1,
          createdAt: '2026-11-30T00:00:00.000Z',
          environment: {
            name: 'conda: default-python',
            kernelKind: 'python',
            runtimeSource: 'managed'
          },
          packages: [],
          capture: { status: 'complete', warnings: [] },
          gaps: []
        })
      ).toBe('complete')
    })

    it('downgrades any listed gap to partial, whatever the capture status says', () => {
      expect(
        environmentCaptureFromLock({
          schemaVersion: 1,
          createdAt: '2026-11-30T00:00:00.000Z',
          environment: {
            name: 'conda: default-python',
            kernelKind: 'python',
            runtimeSource: 'managed'
          },
          packages: [],
          // 捕获器自称完成，但 lock 里记着一个版本未知的包 —— 它照样还原不了。
          capture: { status: 'complete', warnings: [] },
          gaps: ['package-version-missing']
        })
      ).toBe('partial')
    })

    it('treats a missing environment as no environment at all, and a missing lock likewise', () => {
      expect(
        environmentCaptureFromLock({
          schemaVersion: 1,
          createdAt: '2026-11-30T00:00:00.000Z',
          // 环境没被捕获时，这几格就是空的 —— 不是 null：lock 里没有「可能是字符串」这回事。
          environment: { name: '', kernelKind: '', runtimeSource: '' },
          packages: [],
          capture: { status: 'missing', warnings: [] },
          gaps: ['environment-missing']
        })
      ).toBe('missing')
      // 没有 lock 就是没有证据；「报告里没说」不能读成「环境没问题」。
      expect(environmentCaptureFromLock(undefined)).toBe('missing')
    })
  })
})

describe('stored reproduction grade', () => {
  const stored: StoredReproductionGrade = {
    schemaVersion: 2,
    checkedAt: '2026-12-15T01:23:45.000Z',
    verdict: 'bytes-match',
    grade: 'R1',
    gaps: ['never-re-executed'],
    history: []
  }

  it('round-trips what a check concluded, byte for byte', () => {
    expect(parseStoredReproductionGrade(serializeStoredReproductionGrade(stored))).toEqual(stored)
  })

  it('builds the stored shape from the report it came from, gaps included', () => {
    expect(
      storedReproductionGradeFromReport({
        checkedAt: stored.checkedAt,
        verdict: stored.verdict,
        grade: { grade: 'R1', reached: ['R0', 'R1'], gaps: ['never-re-executed'], labels: [] }
      })
    ).toEqual(stored)
  })

  it('keeps the earlier check as history when the same version is graded again', () => {
    const next = storedReproductionGradeFromReport(
      {
        checkedAt: '2026-12-15T02:00:00.000Z',
        verdict: 'reproduced',
        grade: {
          grade: 'R2',
          reached: ['R0', 'R1', 'R2'],
          gaps: ['no-third-party-attestation'],
          labels: []
        }
      },
      stored
    )

    expect(next.grade).toBe('R2')
    expect(next.history).toEqual([
      {
        checkedAt: stored.checkedAt,
        verdict: stored.verdict,
        grade: stored.grade,
        gaps: stored.gaps
      }
    ])
  })

  it('keeps history newest-first and caps it instead of growing without bound', () => {
    let current: StoredReproductionGrade = {
      schemaVersion: 2,
      checkedAt: '2026-12-01T00:00:00.000Z',
      verdict: 'bytes-match',
      grade: 'R0',
      gaps: ['record-not-readable'],
      history: []
    }
    for (let day = 2; day <= 30; day += 1) {
      current = storedReproductionGradeFromReport(
        {
          checkedAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`,
          verdict: 'bytes-match',
          grade: {
            grade: 'R1',
            reached: ['R0', 'R1'],
            gaps: ['never-re-executed'],
            labels: []
          }
        },
        current
      )
    }

    expect(current.checkedAt).toBe('2026-12-30T00:00:00.000Z')
    expect(current.history).toHaveLength(STORED_REPRODUCTION_GRADE_HISTORY_LIMIT)
    expect(current.history[0]?.checkedAt).toBe('2026-12-29T00:00:00.000Z')
    expect(current.history.at(-1)?.checkedAt).toBe('2026-12-10T00:00:00.000Z')
  })

  it('reads a v1 file back as one check with no history', () => {
    const legacy = {
      schemaVersion: 1,
      checkedAt: '2026-12-15T01:23:45.000Z',
      verdict: 'bytes-match',
      grade: 'R1',
      gaps: ['never-re-executed']
    }

    expect(parseStoredReproductionGrade(JSON.stringify(legacy))).toEqual({
      schemaVersion: 2,
      checkedAt: legacy.checkedAt,
      verdict: legacy.verdict,
      grade: 'R1',
      gaps: ['never-re-executed'],
      history: []
    })
  })

  it('refuses a file it cannot recognise instead of reading it as a pass', () => {
    // 坏 JSON / 未知 schema / 未知级别 / 未知缺口 / 缺口不是字符串 / 时间解析不了 / 坏历史 —— 全部按「读不出」。
    const cases: string[] = [
      '{not json',
      JSON.stringify({ ...stored, schemaVersion: 3 }),
      JSON.stringify({ ...stored, grade: 'R9' }),
      JSON.stringify({ ...stored, verdict: 'looks-fine' }),
      JSON.stringify({ ...stored, gaps: ['never-re-executed', 'made-up-gap'] }),
      JSON.stringify({ ...stored, gaps: [42] }),
      JSON.stringify({ ...stored, gaps: 'never-re-executed' }),
      JSON.stringify({ ...stored, checkedAt: 'yesterday' }),
      JSON.stringify({ ...stored, checkedAt: '' }),
      JSON.stringify({ ...stored, history: undefined }),
      JSON.stringify({ ...stored, history: 'none' }),
      JSON.stringify({ ...stored, history: [{ ...stored, history: undefined, grade: 'R9' }] }),
      JSON.stringify([stored])
    ]
    for (const serialized of cases) {
      expect(parseStoredReproductionGrade(serialized), serialized).toBeUndefined()
    }
  })
})
