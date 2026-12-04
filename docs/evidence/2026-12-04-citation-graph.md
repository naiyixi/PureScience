# 交互式引文图：真窗口读数（P12 / N21）

日期：2026-12-04
环境：macOS 27.0.1 / arm64；Playwright 驱动**构建产物**的隔离实例（`e2e/fixtures/electron-app`），
真实 OpenAlex 索引（无 stub）

## 1. 结论

真窗口里从一条真记录走出双向引文图，能在图里**重定中心**，并且能**回到原文献**。读数来自
`e2e/certification/citation-graph.spec.ts`（1 passed，18.1 s）：

```
[p12] original: "Deep learning"
[p12] re-centred on: "Very Deep Convolutional Networks for Large-Scale Image Recognition" 2014
[p12] trail after re-centre: "Deep learning › Very Deep Convolutional Networks for Large-Scale Image Recognition"
```

三次断言都在屏幕上读的，不是从返回值推的：面包屑从一站变两站、行集换了来源、点「回到原文献」后面包屑
收起且重新出现原始记录。

## 2. 这一版补的是什么（B2 已有的一半不算）

B2 的面板此前已经能：一次点击同时问两个方向、逐条给"为什么算这一条"、`examined x of y`、`incomplete`
徽标、外链原文。缺的是**从图里继续走**：

| 能力 | 实现 |
| --- | --- |
| 重定中心 | `references:expand-citation-node`（LOCAL）；界面每条带 DOI 的候选有「以此为中心」 |
| 回原文献 | 面板面包屑 + 「回到原文献」；回来是**重新读**一次，不用缓存冒充"原来那个" |
| 不许乱走 | 主进程 `citation-node-registry`：只接受**本次走查真的返回过**的句柄（每项目 500、最旧先出、只在内存）。界面能改图心，仍然不能指定查询目标 |

## 3. 真机才暴露的两个问题（都已修）

**3.1 通道漏装 ipcMain。** catalog、命令组、preload、`renderer-api.d.ts` 四处都改了、单测全绿，真窗口一点
就报 `No handler registered for 'references:expand-citation-node'`。

**3.2 同一族里还有两个从来没装过。** `references:mark-cited` / `references:clear-cited` 自 v2.6.0 A2 起
就暴露给窗口，ipcMain 里却没有 —— `window.api.references.markCited` 在真机上一直是坏的。

修法不是补三行，而是让这一类不再靠"点到才发现"：`src/main/references/ipc-channel-wiring.test.ts` 把
catalog 里所有面向桌面的 `references:*` 方法通道列出来，逐条要求在 `ipc.ts` 里存在 `ipcMainHandle`。
它写出来的第一次运行就报出上面那两个。

## 4. 边界

- **重定中心只对走查返回过的节点生效**。文件里直接粘一个 OpenAlex id 是走不通的 —— 这是有意为之，
  不是缺陷：允许界面指定查询目标等于把主进程的出站访问权借给渲染进程。
- **只有带 DOI 的候选**才出「以此为中心」按钮；没有 DOI 就没有可查的东西，宁可不给按钮。
- 每方向最多 2 页 / 每页 25 条的既有上限没有动；图不是"全库引文网络"，是**一个节点的邻域**。
- 需要网络。断网时走查会自述 `unavailable`（与"没人引用"分开），此时重定中心不可用 —— 本轮没有做
  离线兜底，也不声称有。
