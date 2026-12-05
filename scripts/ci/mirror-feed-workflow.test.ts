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

  // 预算的下限不是「这次运行等了多久」，而是「发布之后多久指针才追上」。发布时刻只有 release 自己
  // 知道，所以要读 publishedAt；读不到写 unknown —— 写 0 会被读成「同一秒就追上了」。
  it('measures how long after the release the pointer caught up', () => {
    const resolve = step('Resolve the version the mirror must offer')
    expect(resolve.run).toContain('--json publishedAt')
    // dispatch 的输入不带前导 v、tag 带 —— 只试一种写法时真机读到的是 unknown（47512940755）。
    expect(resolve.run).toContain('for candidate_tag in "v$version" "$version"')
    expect(resolve.run).toContain('published=$published')
    const wait = step('Wait for the feed pointer')
    expect(wait.env?.PUBLISHED_AT).toBe('${{ steps.target.outputs.published }}')
    expect(wait.run).toContain('feed-pointer.elapsed')
    expect(wait.run).toContain('published: ${PUBLISHED_AT:-unknown}')
    const summary = step('Put the reading in the job summary')
    expect(summary.run).toContain('after this run started')
    const issue = step('Open or refresh the tracking issue')
    expect(issue.run).toContain('the release was published at %s')
  })
})

// 这条车道挂在 `release: published` 上，可是本仓库的 release 全部由 release.yml 用 GITHUB_TOKEN 创建，
// 而 GitHub 不会为 token 引起的事件启动工作流（`actions/runs?event=release` 至今 0 条）⇒ 发版当天
// 它从未被叫醒过，90 分钟预算从未执行，指针漂移只能靠 6 小时一次的采样撞见。dispatch 是 token 被允许的
// 唯一例外，所以由发版作业自己派发；这里钉的是「谁叫、带了什么参数、失败了怎么说」。
describe('release arms the feed watch', () => {
  type ReleaseJob = { permissions?: Record<string, string>; steps?: Step[] }
  const release = load(read('.github/workflows/release.yml')) as {
    jobs: Record<string, ReleaseJob>
  }
  const publish = release.jobs.publish
  const arm = (publish.steps ?? []).filter(
    (candidate) => candidate.name === 'Arm the mirror feed watch for this release'
  )

  it('dispatches the lane from the job that creates the release', () => {
    expect(arm).toHaveLength(1)
    expect(publish.permissions?.actions).toBe('write')
    expect(publish.permissions?.contents).toBe('write')
    expect(arm[0].run).toContain('gh workflow run mirror-feed-check.yml')
    expect(arm[0].run).toContain('-f "version=$VERSION"')
    expect(arm[0].run).toContain('wait_seconds=5400')
    expect(arm[0].env?.RELEASE_TAG).toBe('${{ inputs.release_tag || github.ref_name }}')
  })

  it('runs after the release exists, and refuses to be repaired by re-running the publish', () => {
    const names = (publish.steps ?? []).map((candidate) => candidate.name)
    expect(names.indexOf('Arm the mirror feed watch for this release')).toBeGreaterThan(
      names.indexOf('Publish GitHub Release')
    )
    // 资产已经发出去了：重跑本作业只会重传一遍，所以失败信息必须把补法指向手动派发。
    expect(arm[0].run).toContain('::error::could not arm mirror-feed-check')
    expect(arm[0].run).toContain('Do NOT re-run this job')
    expect(arm[0].run).toContain('gh workflow run mirror-feed-check.yml --repo')
    expect(arm[0].run).toContain('exit 1')
    expect(arm[0].run).toContain('attempt=$((attempt + 1))')
  })

  // 同一个根因的第二条车道：原地升级演练也只挂在 release 事件上，它的历史里 0 条 release 事件
  // （全是 dispatch 或早年的 push），所以「每次发版都演练一次」从未发生过。
  it('arms the in-place upgrade drill with the previous release, without inventing an event', () => {
    const drill = (publish.steps ?? []).filter(
      (candidate) => candidate.name === 'Arm the macOS upgrade drill for this release'
    )
    expect(drill).toHaveLength(1)
    const names = (publish.steps ?? []).map((candidate) => candidate.name)
    expect(names.indexOf('Arm the macOS upgrade drill for this release')).toBeGreaterThan(
      names.indexOf('Publish GitHub Release')
    )
    expect(drill[0].run).toContain('gh workflow run macos-upgrade-smoke.yml')
    // 上一版从仓库里取，不人手填：发布完成时本版已是「最新稳定版」，所以第二位才是它要跨过来的起点。
    expect(drill[0].run).toContain('--exclude-pre-releases --limit 2')
    expect(drill[0].run).toContain(`--jq '.[1].tagName // ""'`)
    expect(drill[0].run).toContain('-f "simulate_tag=v$VERSION"')
    // 仓库里只有一版时是说「没什么可演练」，不是失败。
    expect(drill[0].run).toContain('nothing to drill from, skipping')
    expect(drill[0].run).toContain('Do NOT re-run this job')
  })
})
