# 启动闭包预算按 HEAD 重设（2026-12-17）

## 一 红在哪

`Nightly` run `50061855484` 的 `build / Build linux-x64` 红在打包后一步：

```
main reachable     74 chunks  8191062 B  (7.81 MB)
renderer closure 3 chunks  8722085 B  (8.32 MB)
assets         897595 B  (0.86 MB)
TOTAL         17810742 B  (16.99 MB)
startup closure grew: 17810742 B > ceiling 17784106 B (+26636 B over, budget 17608026 B + 1% tolerance).
```

本机复现（隔离树 `/tmp/ps-exec-1214`，`npx electron-vite build` 后 `node scripts/perf/startup-closure.mjs --check`）：
`TOTAL 17810777 B > ceiling 17784106 B`（本地与 runner 差 35 B，与预算档 note 里「差几字节」的既有记录一致）。

## 二 为什么是「按 HEAD 重设」而不是再砍代码

守卫自己在 `scripts/perf/startup-closure.mjs` 里写的两条出路：**把新模块改成懒加载**，或**在同一次提交里
抬高预算并写明原因**。本次是后者，依据：

- 上次重设（`bada954f7`，2026-12-07）之后到 `5dab5787e` 共 **189 笔**提交，`main` 可触达 8,071,233 → 8,191,052 B（+119,819 B）、
  `renderer` 闭包 8,639,834 → 8,722,130 B（+82,296 B），增量来自功能提交：N22 显式出图对话框、工具表 / 模型表 / 每日活动表
  CSV 导出（`csv-export.ts` 与三个 csv 模块）、9 语新键、N10 后端互切注册表等。
- `main` 口径是「**可触达**字节」（lazy 也算），改懒加载对这一半不降数，唯一可动的只有删除或抬预算。
- 26,636 B 是 1% 容忍带（176,080 B）被 189 笔功能提交走完的结果，不是单笔大件。

## 三 改法

`scripts/perf/startup-closure-budget.json`：`total 17,608,026 → 17,810,777`、`main 8,071,233 → 8,191,052`、
`renderer 8,639,834 → 8,722,130`、`assets` 不变 `897,595`，`tolerance` 仍 0.01；note 写明重设日期、原因与本地/runner 差值。

## 四 读数

- `node scripts/perf/startup-closure.mjs --check`：`startup closure 17810777 B <= ceiling 17988884 B`（EXIT=0，余量 178,107 B）。
- 保留口子：下一波结束时仍应按 `--write-budget` 把基线收紧（守卫注释里的既有约定）。

## 五 边界

- 这是**代码体积上限**，不是启动耗时读数；启动归因仍是 P15 的运行时探针。
- 没有改任何业务代码；本次只抬预算基线并记录原因。
