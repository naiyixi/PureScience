// 切项目的手感是可测的：从点下去，到下一帧真正画完。
//
// 为什么要这一段而不只在 Playwright 里计时：用户抱怨的是"卡"，而卡发生在渲染进程里——IPC 往返、
// 消息重放、布局与绘制。只有把起点放在导航动作里、终点放在第二帧之后，测到的才是眼睛看到的东西；
// 在测试里点一下再 `waitForTimeout` 得到的只是"大概多久之后看起来好了"。
//
// 两次 requestAnimationFrame：第一帧是 React 提交后的绘制，第二帧表示浏览器已经把这一帧画出去。
// 只等一帧会漏掉慢帧本身。

export type SwitchKind = 'project' | 'session'

export type SwitchSample = {
  kind: SwitchKind
  targetId: string
  durationMs: number
  at: number
}

// 只留最近若干条：这是一条"刚刚那几次有多慢"的读数，不是统计系统，不该无界增长。
const MAX_SAMPLES = 64

const samples: SwitchSample[] = []
let sequence = 0

export const readSwitchSamples = (kind?: SwitchKind): SwitchSample[] =>
  kind ? samples.filter((sample) => sample.kind === kind) : [...samples]

export const clearSwitchSamples = (): void => {
  samples.length = 0
}

// 返回一个"结算"回调：调用它不会立刻记录，而是在下一次绘制之后记录。缺一次调用等于放弃这次读数，
// 不会留下假的 0 毫秒样本。
export const beginSwitch = (kind: SwitchKind, targetId: string): (() => void) => {
  const label = `ps-switch-${kind}-${sequence++}`
  const startedAt = performance.now()
  performance.mark(`${label}-start`)

  let settled = false
  return () => {
    if (settled) return
    settled = true
    const finish = (): void => {
      const endedAt = performance.now()
      performance.mark(`${label}-end`)
      try {
        performance.measure(`ps-switch-${kind}`, `${label}-start`, `${label}-end`)
      } catch {
        // performance.measure 在缺 mark 时会抛（例如被别的清理逻辑删掉了）；读数丢了不该影响导航。
      }
      samples.push({ kind, targetId, durationMs: endedAt - startedAt, at: Date.now() })
      if (samples.length > MAX_SAMPLES) samples.shift()
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(finish))
      return
    }
    finish()
  }
}

// 真窗口验收要读这张表，而 store 不挂在 window 上；把只读入口挂出来，避免为了读读数去引 store 实现。
type SwitchPerfBridge = {
  read: (kind?: SwitchKind) => SwitchSample[]
  clear: () => void
}

declare global {
  interface Window {
    __psSwitchPerf?: SwitchPerfBridge
  }
}

if (typeof window !== 'undefined') {
  window.__psSwitchPerf = { read: readSwitchSamples, clear: clearSwitchSamples }
}
