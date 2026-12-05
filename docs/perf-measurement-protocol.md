# 性能读数协议（P15 及后续性能工作的判读前提）

这份文件存在的理由：2026-12-05 一天里做了三次「优化」，全部被证明是机器噪声。同一份代码、同一个夹具，
`spawnToInteractiveMs` 在 1446 与 3039 之间漂移。在没把测量条件固定下来之前，任何百分比都属于编造。

## 一、跑测前置条件（缺一条则读数只能内部参考，不得写入汇报或台账）

1. **关掉除被测实例以外的 PureScience**。你的 `/Applications/PureScience.app` 常驻时，
   仪器会在结果里写 `otherPureScience > 0`。
2. **确认负载**：仪器记录 `loadPerCore = loadavg[0] / ncpu`，要求 `≤ 0.5`。
3. **只有 `environment.suspectRuns === 0` 的那一组读数可以跨会话比较。**
4. **同一轮 A/B 必须紧邻**：成组跑（先全 A 再全 B）在这台机器上已被证明不可用——2026-12-05 的成组
   A/B 里 `without_tail` 出现 14465 ms 离群。要用配对（`scripts/perf/ab-tail-paired.sh` 的写法）。
5. **不要与构建、全量 vitest、e2e 同机并行**。

## 二、仪器与夹具

```bash
# 1. 造长会话夹具（一次即可；40 轮由应用自己跑，产出 80 条消息）
node scripts/perf/seed-long-session.mjs --profile /tmp/ps-long40 --turns 40

# 2. 在夹具上量（--profile 会额外量「打开长会话」与「真滚动」）
node scripts/perf/startup-timeline.mjs 5 --profile /tmp/ps-long40

# 3. 改动前后要用配对方式比较，不要跨时段
PAIRS=3 bash scripts/perf/ab-tail-paired.sh
```

## 三、能用到什么程度（已知的可测边界）

| 指标 | 稳定性 | 能判读什么 |
| --- | --- | --- |
| `spawnToWindowMs` | ±2.5% | 回归哨兵：超出即真回归 |
| `spawnToTrayMs` | ±2% | 同上 |
| `hydratedMs` | ±2.5% | 同上 |
| `spawnToInteractiveMs` | 双峰，主簇 ±3%，偶发 +460 ms | 只判「是否落在主簇内」，不判小于 400 ms 的改进 |
| `sessionOpenMs` | ±10% | 不判小于 200 ms 的改进 |
| `scrollFps` | **不可用绝对值**（空转 42–47，天花板低于 55） | 只能用 `blockingMs` / `longTaskCount`：滚动期间主线程是否被堵住 |
| `memoryMb` | ±15% | 只判量级 |

## 四、P15 的两条判据现状

- 「首次可交互 −30%」（基线 2827 → ≤1979）：**无可信读数**。三次优化尝试均落在噪声内。
- 「长会话滚动 ≥55 fps」：**本机不可测**（空转 43–47）。替代读数是 `longTaskCount`（当前 0 次）与
  `blockingMs`（当前 0 ms）。判据是否改写需要拍板。

## 五、已经被证伪、不要再试的方向

- 继续把首包切小：13.0 → 9.4 MB 已做，启动读数无可测变化。瓶颈不在解析字节。
- 调有界渲染门槛（150/60 ↔ 24/12）：A/B 不可区分；门槛在启动路径上根本不参与（`visibleMessageIds`
  为空时返回 `null`）。
- 首帧假定「可见的是尾部 24 条」：配对 A/B 三次方向正负摇摆，均值更差，已回退。
