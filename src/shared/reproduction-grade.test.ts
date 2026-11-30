import { describe, expect, it } from 'vitest'

import {
  gradeReproduction,
  gradeLabels,
  REPRODUCTION_GRADE_LEVELS,
  type ReproductionGradeFacts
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
})
