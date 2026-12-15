// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ArtifactReplaySection } from './ArtifactReplaySection'
import type { ReplayVersionResult } from '../../../../shared/artifact-replay'

let container: HTMLDivElement
let root: Root
const replayVersion = vi.fn()
const checkReproduction = vi.fn()
const saveBlobFile = vi.fn()
const pickDirectory = vi.fn()

const render = async (): Promise<void> => {
  await act(async () => {
    root.render(
      <ArtifactReplaySection
        projectId="project-1"
        appSessionId="session-1"
        artifactId="artifact-1"
        versionId="version-2"
      />
    )
  })
}

const run = async (): Promise<void> => {
  await act(async () => {
    container
      .querySelector('[data-testid="artifact-replay-run"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
}

const clickGrade = async (): Promise<void> => {
  await act(async () => {
    container
      .querySelector('[data-testid="artifact-grade-run"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
}

const result: ReplayVersionResult = {
  report: {
    mode: 're-run',
    verdict: 'differs',
    origin: 'executed',
    reasons: ['app-version-mismatch:recorded-1.2.3'],
    files: [
      { path: 'out/alpha.txt', status: 'match' },
      {
        path: 'out/beta.txt',
        status: 'differs',
        firstDifferingByte: 7,
        originalBytes: 10,
        replayBytes: 12
      },
      { path: 'out/gamma.h5', status: 'not-comparable', reason: 'size-beyond-comparison-bound' }
    ]
  },
  environment: 'matched',
  execution: { via: 'micromamba', exitCode: 0, timedOut: false, durationMs: 1234, stderrTail: '' },
  environmentManifestChecksum: 'abc123'
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  ;(window as unknown as { api: unknown }).api = {
    artifacts: { replayVersion, checkReproduction },
    storage: { pickDirectory },
    saveBlobFile
  }
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  replayVersion.mockReset()
  checkReproduction.mockReset()
  pickDirectory.mockReset()
})

describe('ArtifactReplaySection', () => {
  it('replays the named version and lays the whole result out', async () => {
    replayVersion.mockResolvedValue(result)
    await render()
    await run()

    expect(replayVersion).toHaveBeenCalledWith({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactId: 'artifact-1',
      versionId: 'version-2'
    })
    const text = container.textContent ?? ''
    // Mode and verdict are separate claims and both are stated.
    expect(
      container.querySelector('[data-testid="artifact-replay-verdict"]')?.textContent
    ).toContain('Differs: the re-run does not match the record.')
    expect(text).toContain('Re-run: a fresh execution')
    expect(text).toContain('recorded from an execution')
    // The environment comparison and the manifest it produced are their own line, not folded into the verdict.
    const environment = container.querySelector('[data-testid="artifact-replay-environment"]')
    expect(environment?.textContent).toContain(
      'The re-run used the environment this Version recorded (identical digest).'
    )
    expect(environment?.textContent).toContain('manifest abc123')
    expect(
      container.querySelector('[data-testid="artifact-replay-execution"]')?.textContent
    ).toContain('via micromamba · exit 0 · 1234 ms')
    // Per-file verdicts keep the numbers they named.
    const files =
      container.querySelector('[data-testid="artifact-replay-files"]')?.textContent ?? ''
    expect(files).toContain('out/alpha.txt')
    expect(files).toContain('matches')
    expect(files).toContain('differs at byte 7 (recorded 10, replay 12)')
    expect(files).toContain('too large for a byte comparison')
    expect(
      container.querySelector('[data-testid="artifact-replay-reasons"]')?.textContent
    ).toContain('app-version-mismatch:recorded-1.2.3')
  })

  // Three different truths, three different sentences. "Could not compare" must never read as
  // "the environments differ", and a replay that never ran must not make an environment claim at all.
  it('gives each environment outcome its own sentence', async () => {
    replayVersion.mockResolvedValue({ ...result, environment: 'drifted' })
    await render()
    await run()
    expect(
      container.querySelector('[data-testid="artifact-replay-environment"]')?.textContent
    ).toContain('The re-run used a different environment than this Version recorded.')

    replayVersion.mockResolvedValue({ ...result, environment: 'not-recorded' })
    await run()
    expect(
      container.querySelector('[data-testid="artifact-replay-environment"]')?.textContent
    ).toContain(
      'This Version recorded no environment digest, so the environment could not be compared.'
    )

    replayVersion.mockResolvedValue({
      ...result,
      environment: 'not-reported',
      environmentManifestChecksum: undefined
    })
    await run()
    expect(
      container.querySelector('[data-testid="artifact-replay-environment"]')?.textContent
    ).toContain(
      'The re-run reported no environment digest, so the environment could not be compared.'
    )
  })

  it('claims nothing about the environment when nothing was executed', async () => {
    replayVersion.mockResolvedValue({ ...result, environment: 'not-run' })
    await render()
    await run()

    expect(container.querySelector('[data-testid="artifact-replay-environment"]')).toBeNull()
  })

  it('names why a replay stopped instead of dressing it up as a verdict', async () => {
    replayVersion.mockResolvedValue({ stopped: 'no-recorded-code' })
    await render()
    await run()

    expect(container.querySelector('[data-testid="artifact-replay-stopped"]')?.textContent).toBe(
      'Nothing was recorded to re-run.'
    )
    expect(container.querySelector('[data-testid="artifact-replay-verdict"]')).toBeNull()
  })

  it('reports a replay that could not be run at all', async () => {
    replayVersion.mockRejectedValue(new Error('Artifact replay is not configured.'))
    await render()
    await run()

    expect(container.querySelector('[data-testid="artifact-replay-failure"]')?.textContent).toBe(
      'Artifact replay is not configured.'
    )
    expect(container.querySelector('[data-testid="artifact-replay-verdict"]')).toBeNull()
  })

  it('shows the grade the check produced, with the gaps it names — and never a level alone', async () => {
    checkReproduction.mockResolvedValue({
      verdict: 'bytes-match',
      recipe: { identity: { filename: 'cos.png' } },
      environmentLock: {
        schemaVersion: 1,
        createdAt: '2026-11-30T00:00:00.000Z',
        environment: {
          name: 'conda: default-python',
          kernelKind: 'python',
          runtimeSource: 'managed',
          runtimeVersion: '3.12.4'
        },
        packages: [{ name: 'numpy', version: '2.1.0' }],
        capture: { status: 'complete', warnings: [] },
        gaps: []
      },
      comparisons: [
        { filename: 'cos.png', outcome: 'identical' },
        {
          filename: 'stats.csv',
          outcome: 'within-tolerance',
          comparison: {
            mode: 'numeric',
            outcome: 'within-tolerance',
            reason: 'within-declared-tolerance',
            maxDeviation: { index: 0, expected: 0.3, observed: 0.30000000000000004, delta: 5.5e-17 }
          }
        }
      ],
      grade: {
        grade: 'R1',
        reached: ['R0', 'R1'],
        gaps: ['never-re-executed', 'input-content-unavailable'],
        labels: ['reproduction-grade:R1', 'not-reached:never-re-executed']
      }
    })
    await render()

    await act(async () => {
      container
        .querySelector('[data-testid="artifact-grade-run"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="artifact-grade-badge"]')?.textContent).toBe(
      'R1 — the environment can be rebuilt'
    )
    // 缺口必须跟着级别一起出现：只有级别名会读成奖章。
    const gaps = container.querySelector('[data-testid="artifact-grade-gaps"]')
    expect(gaps?.textContent).toContain('nobody has re-run it')
    expect(gaps?.textContent).toContain('some inputs are gone')
    expect(checkReproduction).toHaveBeenCalledWith(
      expect.objectContaining({ reexecute: true, versionId: 'version-2', artifactId: 'artifact-1' })
    )
  })

  it('says grading failed instead of leaving the last badge standing', async () => {
    checkReproduction.mockRejectedValue(new Error('No provenance for this version.'))
    await render()

    await act(async () => {
      container
        .querySelector('[data-testid="artifact-grade-run"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="artifact-replay-failure"]')?.textContent).toBe(
      'No provenance for this version.'
    )
    expect(container.querySelector('[data-testid="artifact-grade-badge"]')).toBeNull()
  })

  // 逐文件比对是用户唯一能看见「差在容差内」的地方：容差内既不能写成一致，也不能省掉偏差数字。
  it('lays out each compared file with its own outcome and the largest deviation', async () => {
    checkReproduction.mockResolvedValue({
      grade: { grade: 'R1', reached: ['R0', 'R1'], gaps: [], labels: [] },
      environmentLock: {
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
      },
      comparisons: [
        { filename: 'cos.png', outcome: 'identical' },
        {
          filename: 'stats.csv',
          outcome: 'within-tolerance',
          comparison: {
            mode: 'numeric',
            outcome: 'within-tolerance',
            reason: 'within-declared-tolerance',
            maxDeviation: { index: 0, expected: 0.3, observed: 0.30000000000000004, delta: 5.5e-17 }
          }
        }
      ]
    })

    await render()
    await clickGrade()

    const rows = Array.from(container.querySelectorAll('[data-testid="artifact-grade-file"]'))
    expect(rows.map((row) => row.getAttribute('data-outcome'))).toEqual([
      'identical',
      'within-tolerance'
    ])
    // 容差内的那一行必须把偏差说出来，不是只说「还行」。
    expect(rows[1]?.textContent).toContain('0.3')
    expect(rows[1]?.textContent).toContain('0.30000000000000004')
    expect(rows[1]?.textContent).not.toBe(rows[0]?.textContent)
  })

  it('shows whether the environment lock is complete, and saves exactly the bytes the check produced', async () => {
    saveBlobFile.mockResolvedValue({ saved: true })
    checkReproduction.mockResolvedValue({
      verdict: 'reproduced',
      recipe: { identity: { filename: 'cos.png' } },
      environmentLock: {
        schemaVersion: 1,
        createdAt: '2026-11-30T00:00:00.000Z',
        environment: {
          name: 'conda: default-python',
          kernelKind: 'python',
          runtimeSource: 'managed'
        },
        packages: [],
        capture: { status: 'partial', warnings: [] },
        gaps: ['capture-incomplete', 'no-packages-recorded']
      },
      comparisons: [{ filename: 'cos.png', outcome: 'content-mismatch' }],
      grade: { grade: 'R2', reached: ['R0', 'R1', 'R2'], gaps: [], labels: [] }
    })
    await render()

    await act(async () => {
      container
        .querySelector('[data-testid="artifact-grade-run"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })

    // 不完整的 lock 必须自己说出来，不能因为级别是 R2 就当作完整。
    expect(container.querySelector('[data-testid="artifact-grade-lock"]')?.textContent).toBe(
      'Environment lock: 2 gaps'
    )

    await act(async () => {
      container
        .querySelector('[data-testid="artifact-grade-lock-save"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0]?.[0] as {
      suggestedName: string
      mimeType: string
      data: ArrayBuffer
    }
    expect(request.suggestedName).toBe('cos-conda-default-python.lock.json')
    expect(request.mimeType).toBe('application/json')
    const written = JSON.parse(new TextDecoder().decode(request.data)) as {
      gaps: string[]
      environment: { name: string }
    }
    expect(written.gaps).toEqual(['capture-incomplete', 'no-packages-recorded'])
    expect(written.environment.name).toBe('conda: default-python')
  })
})

// P10-余：比对声明从前面的控件进到检查里。这三条守的是同一件事的三面 —— 声明真的传出去、
// 选了产出目录就不再自己重跑、填错的数当场被拒而不是变成「未比对」。
describe('ArtifactReplaySection comparison declaration', () => {
  const gradeReport = {
    grade: { grade: 'R1', reached: ['R0', 'R1'], gaps: [], labels: [] },
    environmentLock: {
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
    },
    comparisons: [{ filename: 'metrics.csv', outcome: 'within-tolerance' }]
  }

  const click = async (testId: string): Promise<void> => {
    await act(async () => {
      container
        .querySelector(`[data-testid="${testId}"]`)
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  const type = async (testId: string, value: string): Promise<void> => {
    const input = container.querySelector(`[data-testid="${testId}"]`) as HTMLInputElement | null
    if (!input) throw new Error(`missing ${testId}`)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set as
        ((this: HTMLInputElement, value: string) => void) | undefined
      setter?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
    })
  }

  it('sends the numeric tolerance the person typed, with no default tolerance of its own', async () => {
    checkReproduction.mockResolvedValue(gradeReport)
    await render()
    await click('artifact-comparison-mode-numeric')
    await type('artifact-comparison-relative', '1e-6')
    await type('artifact-comparison-absolute', '0')
    await click('artifact-grade-run')

    expect(checkReproduction).toHaveBeenCalledWith(
      expect.objectContaining({
        reexecute: true,
        versionId: 'version-2',
        declaredComparison: { mode: 'numeric', tolerance: { relative: 1e-6, absolute: 0 } }
      })
    )
  })

  it('reports an undeclared numeric tolerance instead of filling in a lenient one', async () => {
    checkReproduction.mockResolvedValue(gradeReport)
    await render()
    await click('artifact-comparison-mode-numeric')
    // 两个框都空着：界面上必须说出来「没声明」，并且送出去的声明里没有 tolerance。
    expect(container.querySelector('[data-testid="artifact-comparison-hint"]')).not.toBeNull()
    await click('artifact-grade-run')

    const request = checkReproduction.mock.calls[0]?.[0] as { declaredComparison?: unknown }
    expect(request.declaredComparison).toEqual({ mode: 'numeric' })
  })

  it('compares the folder the person picked instead of re-running', async () => {
    checkReproduction.mockResolvedValue(gradeReport)
    pickDirectory.mockResolvedValue('/tmp/produced-run')
    await render()
    await click('artifact-comparison-directory')
    expect(
      container.querySelector('[data-testid="artifact-comparison-directory-hint"]')?.textContent
    ).toContain('produced-run')
    await click('artifact-grade-run')

    expect(checkReproduction).toHaveBeenCalledWith(
      expect.objectContaining({
        reexecute: false,
        reproducedDirectory: '/tmp/produced-run'
      })
    )
  })

  it('refuses a tolerance it cannot read, and checks nothing', async () => {
    await render()
    await click('artifact-comparison-mode-numeric')
    await type('artifact-comparison-relative', '1e-6x')
    await click('artifact-grade-run')

    expect(container.querySelector('[data-testid="artifact-replay-failure"]')?.textContent).toBe(
      'Each tolerance must be a number at or above 0, or empty.'
    )
    expect(checkReproduction).not.toHaveBeenCalled()
  })

  it('shows the grade stored beside the version on reopen, labelled as an earlier check', async () => {
    await act(async () => {
      root.render(
        <ArtifactReplaySection
          projectId="project-1"
          appSessionId="session-1"
          artifactId="artifact-1"
          versionId="version-2"
          savedGrade={{
            state: 'available',
            schemaVersion: 2,
            checkedAt: '2026-12-15T01:23:45.000Z',
            verdict: 'bytes-match',
            grade: 'R1',
            gaps: ['never-re-executed'],
            history: []
          }}
        />
      )
    })

    expect(
      container.querySelector('[data-testid="artifact-grade-saved-badge"]')?.textContent
    ).toContain('R1')
    expect(
      container.querySelector('[data-testid="artifact-grade-saved-gaps"]')?.textContent
    ).toContain('nobody has re-run it')
    expect(
      container.querySelector('[data-testid="artifact-grade-saved-at"]')?.textContent
    ).toContain('Checked 2026-12-15T01:23:45.000Z')
    // 存下来的那一次不能冒充本次检查：本次检查的徽标此刻不该出现。
    expect(container.querySelector('[data-testid="artifact-grade-badge"]')).toBeNull()

    // 本次真的跑了一次检查之后，显示的是这次的结果，存下来的那一块让位。
    checkReproduction.mockResolvedValue(gradeReport)
    await click('artifact-grade-run')
    expect(container.querySelector('[data-testid="artifact-grade-badge"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="artifact-grade-saved-badge"]')).toBeNull()
  })

  it('lists earlier checks with their gaps and times beside the latest one', async () => {
    await act(async () => {
      root.render(
        <ArtifactReplaySection
          projectId="project-1"
          appSessionId="session-1"
          artifactId="artifact-1"
          versionId="version-2"
          savedGrade={{
            state: 'available',
            schemaVersion: 2,
            checkedAt: '2026-12-15T01:23:45.000Z',
            verdict: 'bytes-match',
            grade: 'R1',
            gaps: ['never-re-executed'],
            history: [
              {
                checkedAt: '2026-12-14T09:00:00.000Z',
                verdict: 'bytes-match',
                grade: 'R0',
                gaps: ['record-not-readable']
              }
            ]
          }}
        />
      )
    })

    const history = container.querySelector('[data-testid="artifact-grade-saved-history"]')
    expect(history?.textContent).toContain('1 earlier checks stored')
    const entry = container.querySelector('[data-testid="artifact-grade-saved-history-entry"]')
    expect(entry?.textContent).toContain('R0')
    expect(entry?.textContent).toContain('record')
    expect(entry?.textContent).toContain('Checked 2026-12-14T09:00:00.000Z')
  })

  it('says nothing about a stored grade it could not read', async () => {
    await act(async () => {
      root.render(
        <ArtifactReplaySection
          projectId="project-1"
          appSessionId="session-1"
          artifactId="artifact-1"
          versionId="version-2"
          savedGrade={{ state: 'unavailable', reason: 'unreadable' }}
        />
      )
    })

    expect(container.querySelector('[data-testid="artifact-grade-saved-badge"]')).toBeNull()
    expect(container.querySelector('[data-testid="artifact-grade-badge"]')).toBeNull()
  })
})
