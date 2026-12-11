import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { beginSwitch, clearSwitchSamples, readSwitchSamples } from './switch-timing'

// 立刻执行的 rAF：测的是"结算真的落在绘制之后"，不是真的等两帧。
const immediateFrames = (): void => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 0
  })
}

describe('switch-timing', () => {
  beforeEach(() => {
    clearSwitchSamples()
    immediateFrames()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    clearSwitchSamples()
  })

  it('records one sample per settled switch, tagged with what was opened', () => {
    const settle = beginSwitch('project', 'project-b')
    settle()

    const samples = readSwitchSamples('project')
    expect(samples).toHaveLength(1)
    expect(samples[0]?.targetId).toBe('project-b')
    expect(samples[0]?.kind).toBe('project')
    expect(samples[0]?.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('ignores a second settle for the same switch', () => {
    const settle = beginSwitch('project', 'project-c')
    settle()
    settle()

    expect(readSwitchSamples('project')).toHaveLength(1)
  })

  it('drops nothing when a switch is never settled', () => {
    // 放弃结算的导航不该留下一条 0 毫秒的假样本。
    beginSwitch('project', 'project-d')

    expect(readSwitchSamples('project')).toHaveLength(0)
  })

  it('keeps the two kinds apart', () => {
    beginSwitch('project', 'project-e')()
    beginSwitch('session', 'session-1')()

    expect(readSwitchSamples('project')).toHaveLength(1)
    expect(readSwitchSamples('session')).toHaveLength(1)
    expect(readSwitchSamples()).toHaveLength(2)
  })
})
