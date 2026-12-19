import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject } from './helpers'

// 重会话下的切项目 / 切会话读数（2026-12-11 证据档「下一步」第 1、2 条）。
//
// 上一份 `project-switch-latency.spec.ts` 只量了 8 轮纯文本的会话，结论是切项目 p50 ≈ 30 ms——贴着两帧
// 下限。但那份读数回答不了「消息多、带工具卡时还快不快」，也没有量「切会话」：12-11 档里写明这两格没
// 明确，因此「用户说卡」不能算已解决。
//
// 这一份把同一条打点（`lib/perf/switch-timing.ts`：点下去 → 两帧画完）放到重会话上读：
//   - 项目 A 的会话跑 30 轮，且每轮带工具卡（夹具 `PURESCIENCE_E2E_TOOL_EVENTS=2`，分块上行
//     `PURESCIENCE_E2E_STREAM_CHUNKS=40`）；
//   - 同一项目里再开第二条会话（`Sessions → New`），量「切会话」（`openSession` 现在也打点）；
//   - 项目 B/C 与 A 用同一个默认工作目录建（不传路径），切项目与上一份同一条路径。
// 判据与上一份同口径：样本数够、每条 > 0（0 ms 是打点没接上，不是快）、p50 在回归护栏（2 s）内；
// 打印 p50/p95/max 供证据档留数。若重会话明显变慢，这条护栏就是第一个报信的。

type SwitchSample = { kind: string; targetId: string; durationMs: number; at: number }

const percentile = (sorted: number[], p: number): number => {
  if (sorted.length === 0) return Number.NaN
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]!
}

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_TOOL_EVENTS: '2',
    PURESCIENCE_E2E_STREAM_CHUNKS: '40'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

test.setTimeout(900_000)

test('30-turn sessions with tool cards switch projects and sessions within the guardrail', async ({
  app
}) => {
  let workspace = await app.completeOnboarding()
  workspace = await app.configureFakeAgent()

  await createProject(workspace, 'Heavy latency A')

  // 长会话里 DOM 只保留虚拟化窗口内的条目（实测 30 轮时 `Deterministic reply:` 的节点数停在 7），
  // 所以「这一轮答完了没有」不能靠数界面节点，改读夹具自己写的应答日志（`reply ->` 一行一条）。
  const replyLines = (): number => {
    try {
      return readFileSync(resolve(process.cwd(), 'test-results', 'fake-agent.log'), 'utf8')
        .split('\n')
        .filter((line) => line.includes('reply ->')).length
    } catch {
      return 0
    }
  }
  const baselineReplies = replyLines()
  let sentTurns = 0
  const sendTurn = async (text: string): Promise<void> => {
    await workspace.getByRole('textbox', { name: 'Ask anything' }).fill(text)
    await workspace.getByRole('button', { name: 'Send message' }).click()
    sentTurns += 1
    await expect
      .poll(replyLines, { timeout: 120_000 })
      .toBeGreaterThanOrEqual(baselineReplies + sentTurns)
    const failure = workspace.getByText(/^E2E fixture failure:/)
    if (await failure.isVisible()) throw new Error(await failure.innerText())
  }

  for (let turn = 1; turn <= 30; turn += 1) {
    await sendTurn(`Long session fixture, turn ${turn}.`)
  }

  // 工具卡真的进过会话：没有它，这份读数就只是把上一份的 8 轮文本会话放大而已。工具组以
  // `tool-group` 节点存在（折叠后的摘要行同样由它渲染），数 DOM 节点而不是某个具体标题。
  const toolGroups = await workspace.evaluate(
    () => document.querySelectorAll('[data-testid="tool-group"]').length
  )
  console.log(`[latency-heavy] tool groups in transcript: ${toolGroups}`)
  expect(toolGroups).toBeGreaterThan(0)

  // 同一项目里的第二条会话（切会话的对照目标）。
  const sessionsNav = workspace.getByRole('navigation', { name: 'Sessions' })
  await sessionsNav.getByRole('button', { name: 'New', exact: true }).click()
  await expect(workspace.getByRole('heading', { name: 'New conversation' })).toBeVisible()
  await sendTurn('Short second session for switching.')
  const sessionRows = sessionsNav.getByRole('button', { name: /Session status/ })
  await expect(sessionRows).toHaveCount(2)

  const others = await workspace.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        projects: { create: (input: { name: string }) => Promise<{ id: string; name: string }> }
      }
    }
    const created: Array<{ id: string; name: string }> = []
    for (const name of ['Heavy latency B', 'Heavy latency C']) {
      created.push(await bridge.api.projects.create({ name }))
    }
    return created
  })
  expect(others).toHaveLength(2)

  const switchProject = async (name: string): Promise<void> => {
    await workspace.getByRole('button', { name: 'Switch project' }).click()
    await workspace.getByRole('menuitem', { name }).click()
    await expect(workspace.getByRole('button', { name: 'Switch project' })).toContainText(name, {
      timeout: 30_000
    })
  }

  const clearSamples = async (): Promise<void> => {
    await workspace.evaluate(() => {
      const bridge = globalThis as unknown as { __psSwitchPerf?: { clear: () => void } }
      bridge.__psSwitchPerf?.clear()
    })
  }

  const readSamples = async (kind: 'project' | 'session'): Promise<SwitchSample[]> =>
    workspace.evaluate((which) => {
      const bridge = globalThis as unknown as {
        __psSwitchPerf?: { read: (kind?: string) => SwitchSample[] }
      }
      return bridge.__psSwitchPerf?.read(which) ?? []
    }, kind)

  const report = (kind: 'project' | 'session', samples: SwitchSample[]): void => {
    const sorted = samples.map((sample) => sample.durationMs).sort((a, b) => a - b)
    console.log(
      `[latency-heavy] ${kind} switches: n=${sorted.length} p50=${percentile(sorted, 50).toFixed(1)}ms p95=${percentile(sorted, 95).toFixed(1)}ms min=${sorted[0]?.toFixed(1)}ms max=${sorted.at(-1)?.toFixed(1)}ms`
    )
  }

  // ---- 切项目：A（30 轮带工具卡）↔ B ↔ C，9 次 ----
  await clearSamples()
  const projectOrder = [
    'Heavy latency B',
    'Heavy latency C',
    'Heavy latency A',
    'Heavy latency C',
    'Heavy latency B',
    'Heavy latency A',
    'Heavy latency B',
    'Heavy latency C',
    'Heavy latency A'
  ]
  for (const name of projectOrder) await switchProject(name)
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
  const projectSamples = await readSamples('project')
  report('project', projectSamples)
  expect(projectSamples.length).toBeGreaterThanOrEqual(9)
  expect(Math.min(...projectSamples.map((sample) => sample.durationMs))).toBeGreaterThan(0)
  expect(new Set(projectSamples.map((sample) => sample.targetId)).size).toBeGreaterThanOrEqual(3)

  // ---- 切会话：回到 A，在两条会话之间来回 8 次 ----
  const conversation = workspace.locator('section[data-session-id]')
  const currentSessionId = async (): Promise<string> =>
    (await conversation.getAttribute('data-session-id')) ?? ''
  // 会话行上 aria-current='page' 标出当前会话；点当前行不会发生切换，也就没有样本。
  const activeRowIndex = async (): Promise<number> => {
    for (let index = 0; index < 2; index += 1) {
      if ((await sessionRows.nth(index).getAttribute('aria-current')) === 'page') return index
    }
    return -1
  }
  const clickOtherRow = async (): Promise<void> => {
    const before = await currentSessionId()
    const active = await activeRowIndex()
    await sessionRows.nth(active === 0 ? 1 : 0).click()
    await expect.poll(currentSessionId, { timeout: 30_000 }).not.toBe(before)
  }

  // 先把两条会话都开到过：只量到一条会话上的点击说明不了「切」。
  const opened = new Set<string>([await currentSessionId()])
  for (let guard = 0; guard < 6 && opened.size < 2; guard += 1) {
    await clickOtherRow()
    opened.add(await currentSessionId())
  }
  expect(opened.size).toBe(2)

  await clearSamples()
  for (let round = 0; round < 8; round += 1) {
    await clickOtherRow()
  }
  await workspace.waitForFunction(
    () => {
      const bridge = globalThis as unknown as {
        __psSwitchPerf?: { read: (kind?: string) => Array<unknown> }
      }
      return (bridge.__psSwitchPerf?.read('session').length ?? 0) >= 8
    },
    undefined,
    { timeout: 15_000 }
  )
  const sessionSamples = await readSamples('session')
  report('session', sessionSamples)
  expect(sessionSamples.length).toBeGreaterThanOrEqual(8)
  expect(Math.min(...sessionSamples.map((sample) => sample.durationMs))).toBeGreaterThan(0)
  expect(new Set(sessionSamples.map((sample) => sample.targetId)).size).toBe(2)

  // 回归护栏：和上一份同口径（2 s）。重会话若把首帧拖过这条线，这里会红。
  const projectSorted = projectSamples.map((sample) => sample.durationMs).sort((a, b) => a - b)
  const sessionSorted = sessionSamples.map((sample) => sample.durationMs).sort((a, b) => a - b)
  expect(percentile(projectSorted, 50)).toBeLessThan(2_000)
  expect(percentile(sessionSorted, 50)).toBeLessThan(2_000)
})
