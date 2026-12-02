import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

type WorkflowJob = {
  'runs-on'?: string
  concurrency?: { 'cancel-in-progress'?: boolean; group?: string }
}

type Workflow = { jobs?: Record<string, WorkflowJob> }

const workflow = load(
  readFileSync(join(process.cwd(), '.github/workflows/build.yml'), 'utf8')
) as Workflow

describe('Build workflow macOS runner requests', () => {
  it('never lets the two macOS lanes ask for a runner at the same time', () => {
    // 2026-12-02, three consecutive nightlies (5dac0b25b, 84e92facc, 31028b763): arm64 and x64
    // requested within seconds, x64 got a runner immediately, arm64 waited exactly 15 minutes and
    // was cancelled with `steps: []`. That shape is indistinguishable from a product failure in the
    // certification gate even though nothing ran. Rerunning arm64 alone acquired a runner in five
    // minutes, so the second simultaneous macOS request is what the pool cannot satisfy — the same
    // root cause the scheduled-regression lane fixed by chaining its macOS jobs (issue #77).
    const concurrency = workflow.jobs?.build?.concurrency
    expect(concurrency, 'build job needs a concurrency group').toBeDefined()
    expect(concurrency?.['cancel-in-progress']).toBe(false)
    const group = concurrency?.group ?? ''
    // One shared key for every macOS matrix entry: that is what queues them behind each other.
    expect(group).toContain('matrix.platform')
    expect(group).toContain("'macos'")
    // Keyed by commit as well, so a newer push never waits behind an older one's build.
    expect(group).toContain('github.sha')
  })

  it('keeps the non-macOS lanes independent of that group', () => {
    // Linux and Windows were never starved; putting them in the same key would serialize the whole
    // matrix behind a two-and-a-half-hour macOS certification lane.
    const group = workflow.jobs?.build?.concurrency?.group ?? ''
    expect(group).toContain('matrix.name')
  })
})
