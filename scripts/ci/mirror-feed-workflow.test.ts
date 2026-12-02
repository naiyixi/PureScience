import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

type Step = {
  env?: Record<string, string>
  if?: string
  name?: string
  run?: string
  uses?: string
  with?: Record<string, unknown>
}
type Job = {
  if?: string
  name?: string
  needs?: string | string[]
  'runs-on'?: string
  steps?: Step[]
  'timeout-minutes'?: number
}
type Triggers = {
  release: { types?: string[] }
  workflow_dispatch: { inputs: Record<string, { default?: string }> }
  schedule: { cron: string }[]
}
type Workflow = {
  on: Triggers
  permissions?: Record<string, string>
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean }
  jobs: Record<string, Job>
}

const root = join(__dirname, '..', '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')
const workflow = load(read('.github/workflows/mirror-feed-check.yml')) as Workflow
const pointer = workflow.jobs.pointer
const step = (name: string): Step => {
  const found = (pointer.steps ?? []).filter((candidate) => candidate.name === name)
  if (found.length !== 1)
    throw new Error(`expected exactly one step named ${name}, found ${found.length}`)
  return found[0]
}

// 镜像指针是「发版之后用户能不能收到更新」的唯一观测面（2026-12-01 的停更就是这么发生的：
// feed 停在 3.0.0，两版都没被指针看见，客户端只会说「已是最新」）。这些 pin 钉的是仪器的接法与报警的去处，
// 不是它的措辞。
describe('mirror feed check lane', () => {
  it('runs when a stable release is published, on demand, and on a drift schedule', () => {
    const triggers = workflow.on
    expect(triggers.release).toEqual({ types: ['published'] })
    expect(triggers.workflow_dispatch.inputs.wait_seconds.default).toBe('5400')
    expect(triggers.schedule).toEqual([{ cron: '41 */6 * * *' }])
  })

  it('measures the present on the drift lane instead of waiting for a change', () => {
    const resolve = step('Resolve the version the mirror must offer')
    expect(resolve.run).toContain('[ "${{ github.event_name }}" = "schedule" ]')
    expect(resolve.run).toContain('wait=0')
    // 最新稳定版取 GitHub 的口径，而不是这个 checkout 的 package.json（它大多数时候领先于上一版）。
    expect(resolve.run).toContain('--exclude-pre-releases')
    // 版本号进 shell 之前先过形状：它是从 release tag 来的，不能原样拼进命令行。
    expect(resolve.run).toContain('^[0-9A-Za-z.+-]+$')
  })

  it('never measures the rolling pre-release', () => {
    expect(pointer.if).toContain('github.event.release.prerelease == false')
    expect(pointer.if).toContain("startsWith(github.event.release.tag_name, 'v')")
  })

  // 差一点就会出现第二份 feed 解析逻辑：发版清单里已经有一份脚本，车道若自己再解析一遍 YAML，
  // 两者迟早各说各话（同 2026-12-02 那处「颜色写了两份」的缺陷一个形状）。
  it('asks the committed checker instead of parsing the feed a second time', () => {
    const wait = step('Wait for the feed pointer')
    expect(wait.run).toContain('bash scripts/check-feed-pointer.sh "$TARGET"')
    expect(wait.run).toContain('set -o pipefail')
    expect(wait.run).not.toContain('latest-mac.yml')
    expect(wait.run).not.toMatch(/sed -n .*version:/)
    expect(read('scripts/check-feed-pointer.sh')).toContain(
      'latest-mac.yml latest.yml latest-linux.yml'
    )
  })

  it('bounds the wait by the budget it resolved, and keeps the last reading for the ticket', () => {
    const wait = step('Wait for the feed pointer')
    expect(wait.run).toContain('deadline=$((SECONDS + WAIT))')
    expect(wait.run).toContain('sleep 30')
    // The log has to survive the failing step: the issue body quotes it.
    expect(wait.run).toContain('feed-pointer.log')
    const summary = step('Put the reading in the job summary')
    expect(summary.if).toBe('always()')
    expect(summary.run).toContain('GITHUB_STEP_SUMMARY')
  })

  it('treats the sync hook as optional and says so when it is absent', () => {
    const hook = step('Ask the mirror to pick this release up now (optional)')
    expect(hook.env?.MIRROR_SYNC_HOOK).toBe('${{ secrets.MIRROR_SYNC_HOOK }}')
    expect(hook.run).toContain('exit 0')
    expect(hook.run).toContain('::notice::MIRROR_SYNC_HOOK is unset')
    expect(hook.if).toBeUndefined()
  })

  it('routes a miss into one deduplicated issue and closes it when the pointer catches up', () => {
    expect(workflow.permissions?.issues).toBe('write')
    const report = step('Open or refresh the tracking issue')
    expect(report.if).toBe('failure()')
    expect(report.run).toContain('gh label create ci-mirror-feed')
    expect(report.run).toContain('--label ci-mirror-feed --state open')
    expect(report.run).toContain('gh issue comment')
    expect(report.run).toContain('gh issue create')
    const close = step('Close the tracking issue once the pointer catches up')
    expect(close.if).toBe('success()')
    expect(close.run).toContain('gh issue close')
  })

  it('keeps every action reference pinned to a full commit SHA', () => {
    for (const candidate of pointer.steps ?? []) {
      if (!candidate.uses || candidate.uses.startsWith('./')) continue
      expect(candidate.uses).toMatch(/@[0-9a-f]{40}$/i)
    }
  })

  it('installs nothing and installs no toolchain, so the reading cannot be pre-empted', () => {
    // The lane must not install anything: one fewer step that can fail before the reading.
    expect(
      (pointer.steps ?? []).some((candidate) => (candidate.run ?? '').includes('npm ci'))
    ).toBe(false)
    // And no setup-node: the checker is bash + curl, so there is no runtime to provision.
    expect(
      (pointer.steps ?? []).some((candidate) => (candidate.uses ?? '').includes('setup-node'))
    ).toBe(false)
  })
})
