import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// 真窗口读数：切项目到底卡多久。
//
// 用户的原话是"目前卡、不如对标产品流畅"。这种话不能靠观感回答，也不能靠在测试里点一下再
// `waitForTimeout` —— 那只测到"看起来好了"的时间。产品里已经在导航动作上打了点
// （`lib/perf/switch-timing.ts`：起点是 `openProject` 落下的瞬间，终点是第二帧画完），这个 spec
// 就是把那张表读出来：先要一条基线，才有资格谈优化。
//
// 判据（两条，都不许放宽）：
//   1. 至少 9 次切换被记到，且每一条都 > 0 ms —— 0 毫秒意味着打点没接上，不是"很快"；
//   2. p50 在本机安静窗口下低于 2 s。这是**回归护栏**，不是目标值：真目标是让 p50 进到
//      "一次点击不至于觉得停顿"的量级，那要等基线出来再定。

type SwitchSample = { kind: string; targetId: string; durationMs: number; at: number }

const percentile = (sorted: number[], p: number): number => {
  if (sorted.length === 0) return Number.NaN
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]!
}

test.setTimeout(300_000)

test('switching projects between three workspaces is measured and stays under the guardrail', async ({
  app
}) => {
  let workspace = await app.completeOnboarding()
  workspace = await app.configureFakeAgent()

  // 第一个项目走界面（顺带把 onboarding 之后的通道跑通），另外两个走同一个 bridge：
  // 建项目不是被测对象，少两次对话框只是少两次等待。
  await createProject(workspace, 'Latency project A')

  // 共用 helper 的 `sendPrompt` 用 `expect(...).toBeVisible()` 等回复，第二轮起回答文本重复会撞上
  // 严格模式（两处同文案）。这里按"回答条数增长"等，既避开重复文本，也不放松"真的答完了"。
  const sendTurn = async (text: string): Promise<void> => {
    const before = await workspace.getByText('Deterministic reply:').count()
    await workspace.getByRole('textbox', { name: 'Ask anything' }).fill(text)
    await workspace.getByRole('button', { name: 'Send message' }).click()
    await expect
      .poll(async () => workspace.getByText('Deterministic reply:').count(), { timeout: 90_000 })
      .toBeGreaterThan(before)
    const failure = workspace.getByText(/^E2E fixture failure:/)
    if (await failure.isVisible()) throw new Error(await failure.innerText())
  }

  // A 项目要有体量：只有一句话的项目切进去当然快，那样的读数回答不了"卡"。
  // 8 轮消息让切回来时列表与滚动容器真的需要重建。
  for (let turn = 1; turn <= 8; turn += 1) {
    await sendTurn(`Summarize the deterministic fixture, turn ${turn}.`)
  }

  const others = await workspace.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: { projects: { create: (input: { name: string }) => Promise<{ id: string; name: string }> } }
    }
    const created: Array<{ id: string; name: string }> = []
    for (const name of ['Latency project B', 'Latency project C']) {
      created.push(await bridge.api.projects.create({ name }))
    }
    return created
  })
  expect(others).toHaveLength(2)

  // 下拉里最多列 5 个、且排除当前项目，所以三个项目足以每次都点得到目标。
  const switchTo = async (name: string): Promise<number> => {
    const startedAt = Date.now()
    await workspace.getByRole('button', { name: 'Switch project' }).click()
    await workspace.getByRole('menuitem', { name }).click()
    // 工作区里没有以项目名命名的标题；项目名的权威显示是侧栏那颗切换按钮（`aria-label="Switch project"`
    // 是它的可访问名，项目名是里面的文本）。等它换名，才说明导航真的落了。
    await expect(workspace.getByRole('button', { name: 'Switch project' })).toContainText(name, {
      timeout: 30_000
    })
    return Date.now() - startedAt
  }

  await workspace.evaluate(() => {
    const bridge = globalThis as unknown as {
      __psSwitchPerf?: { clear: () => void; read: (kind?: string) => SwitchSample[] }
    }
    bridge.__psSwitchPerf?.clear()
  })

  const order = [
    'Latency project B',
    'Latency project C',
    'Latency project A',
    'Latency project C',
    'Latency project B',
    'Latency project A',
    'Latency project B',
    'Latency project C',
    'Latency project A'
  ]
  // 两个读数并排看：产品内打点（导航提交 + 两帧）与"点下去到侧栏换名"（含 Playwright 的轮询粒度）。
  // 前者是产品自己的体感证据，后者是外部观测；两者都不许为 0。
  const perceived: number[] = []
  for (const name of order) perceived.push(await switchTo(name))

  // 最后一次切换的读数要等两帧才落表：这里等的是"读数到齐"，不是等界面变快。
  await workspace.waitForFunction(
    () => {
      const bridge = globalThis as unknown as {
        __psSwitchPerf?: { read: (kind?: string) => Array<unknown> }
      }
      return (bridge.__psSwitchPerf?.read('project').length ?? 0) >= 9
    },
    undefined,
    { timeout: 15_000 }
  )

  const samples = await workspace.evaluate(() => {
    const bridge = globalThis as unknown as {
      __psSwitchPerf?: { read: (kind?: string) => SwitchSample[] }
    }
    return bridge.__psSwitchPerf?.read('project') ?? []
  })

  const durations = samples.map((sample) => sample.durationMs)
  const sorted = [...durations].sort((left, right) => left - right)
  const p50 = percentile(sorted, 50)
  const p95 = percentile(sorted, 95)
  const perceivedSorted = [...perceived].sort((left, right) => left - right)
  console.log(
    `[latency] project switches: n=${sorted.length} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms min=${sorted[0]?.toFixed(1)}ms max=${sorted.at(-1)?.toFixed(1)}ms`
  )
  console.log(
    `[latency] click-to-relabel: n=${perceivedSorted.length} p50=${percentile(perceivedSorted, 50)}ms p95=${percentile(perceivedSorted, 95)}ms max=${perceivedSorted.at(-1)}ms`
  )

  expect(sorted.length).toBeGreaterThanOrEqual(9)
  // 0 毫秒不是"很快"，是打点没接上：这条断言存在的意义就是不让空读数冒充成绩。
  expect(sorted[0]).toBeGreaterThan(0)
  expect(p50).toBeLessThan(2_000)

  // 三个项目都真的被打开过——否则测的可能是"点了没发生事"的速度。
  const visited = new Set(samples.map((sample) => sample.targetId))
  expect(visited.size).toBeGreaterThanOrEqual(3)
})
