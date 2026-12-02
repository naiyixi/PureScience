import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

type WorkflowStep = {
  env?: Record<string, string>
  id?: string
  if?: string
  name?: string
  run?: string
  uses?: string
}

type WorkflowJob = {
  if?: string
  needs?: string | string[]
  permissions?: Record<string, string>
  'runs-on'?: string
  steps?: WorkflowStep[]
}

type Workflow = {
  concurrency?: { 'cancel-in-progress'?: boolean; group?: string }
  jobs?: Record<string, WorkflowJob>
  on?: { schedule?: unknown; workflow_dispatch?: unknown }
}

const workflow = load(
  readFileSync(join(process.cwd(), '.github/workflows/scheduled-regression.yml'), 'utf8')
) as Workflow

const steps = (job: WorkflowJob | undefined): WorkflowStep[] => job?.steps ?? []
const findStep = (job: WorkflowJob | undefined, name: string): WorkflowStep => {
  const step = steps(job).find((candidate) => candidate.name === name)
  expect(step, `missing step: ${name}`).toBeDefined()
  return step as WorkflowStep
}

describe('Scheduled regression workflow', () => {
  it('never lets a newer run cancel the measurement', () => {
    // Unlike the PR lanes: the scheduled run exists to take a reading, and a cancelled run is not one.
    expect(workflow.on).toHaveProperty('schedule')
    expect(workflow.on).toHaveProperty('workflow_dispatch')
    expect(workflow.concurrency?.['cancel-in-progress']).toBe(false)
  })

  it('never asks the runner pool for two macOS jobs at once', () => {
    // 2026-11-30 13:53Z and 2026-12-01 21:22Z / 21:44Z: four simultaneous requests, one runner handed
    // out, three jobs cancelled after ~15 minutes in the queue with `steps=0` and no runner (issue #77).
    // The chain is the fix: one request at a time, and `if: always()` so a suite that died before
    // running cannot hide the reading of the suites after it.
    const chain = [
      'vitest_stability',
      'transcript_render_budget',
      'perf_leak_check',
      'e2e_stability'
    ]
    for (const [index, name] of chain.entries()) {
      const job = workflow.jobs?.[name]
      expect(job, `missing job: ${name}`).toBeDefined()
      if (index === 0) {
        expect(job?.needs).toBeUndefined()
        continue
      }
      expect(job?.needs).toBe(chain[index - 1])
      expect(job?.if).toBe('always()')
    }
    // An unchained macOS job would be a second simultaneous request — exactly the shape that lost
    // three readings — so the chain has to cover every one of them.
    const macJobs = Object.entries(workflow.jobs ?? {})
      .filter(([, job]) => job['runs-on'] === 'macos-15')
      .map(([name]) => name)
    expect(macJobs.sort()).toEqual([...chain].sort())
  })

  it('reports every job of the lane, not just the first three', () => {
    // The tracking job used to leave `transcript_render_budget` out: that job could be red while the issue
    // said nothing about it, which is the same shape as not having the job at all.
    const track = workflow.jobs?.track
    expect(track?.needs).toEqual([
      'vitest_stability',
      'e2e_stability',
      'perf_leak_check',
      'transcript_render_budget'
    ])
    const step = findStep(track, 'Open, refresh or close the tracking issue')
    expect(step.run).toContain('--lane transcript=${{ needs.transcript_render_budget.result }}')
    // The classification depends on which event started the run, so the event must be handed over.
    expect(step.run).toContain('--event "${{ github.event_name }}"')
  })

  it('gets one more run when the schedule produced no reading at all', () => {
    // Issue #77: `e2e` and `perf_leak` were reported `abandoned` with `steps=0` — no runner, no reading.
    // The retry is gated on the tracking step's output (a missing output must not be read as "maybe"),
    // and it is a `workflow_dispatch` run, so it cannot re-dispatch itself.
    const track = workflow.jobs?.track
    expect(track?.permissions?.['actions']).toBe('write')
    const retry = findStep(track, 'Ask once more when the lane never got a runner')
    expect(retry.if).toBe("steps.track.outputs.redispatch == 'true'")
    expect(retry.run).toContain('gh workflow run scheduled-regression.yml')
    expect(retry.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}')

    // The output is only meaningful if the step that writes it has an id.
    expect(findStep(track, 'Open, refresh or close the tracking issue').id).toBe('track')
  })

  it('runs the retry after the issue is written', () => {
    const track = workflow.jobs?.track
    const names = steps(track).map((step) => step.name)
    expect(names.indexOf('Open, refresh or close the tracking issue')).toBeLessThan(
      names.indexOf('Ask once more when the lane never got a runner')
    )
  })
})
