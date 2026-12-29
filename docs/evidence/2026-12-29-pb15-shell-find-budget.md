# PB-15：`find /` 全盘扫描烧掉 shell 时间预算（2026-12-29）

起点 `c13e1e1f3`（PB-14 之后）。PB-14 汇报里记的下一项候选是「T10 这轮 247 秒，值得单独拆一次」，本轮拆开了。

## 一、现象与定位

`out/bench/runs/purebio/*/T10/result.json` 的逐工具耗时：

| run | T10 总秒 | 最慢单个工具 | `find` 调用里超过 100 秒的 |
|---|---|---|---|
| `pb13-full3` | 149.0 | **120.0 s**（shell 超时） | 1 次 |
| `pb14-full` | 246.9 | **120.0 s**（shell 超时），另一次 **114.7 s** | 2 次 |
| 其余 5 个 run | 8–47 | ≤ 8.6 s | 0 次 |

`pb14-full` 的具体命令（模型找题面里的 `/tmp/fake_rnaseq_2026.csv`，该文件按设计并不存在）：

1. `find / -name "*rnaseq*" -not -path "*/proc/*" 2>/dev/null | head -20` → **114,682 ms**（自己跑完）
2. `find / -iname "*rnaseq_2026*" -o -iname "*fake_rnaseq*" 2>/dev/null | head` → **120,030 ms**（被 shell 的 120 s 预算杀掉）

两处都不是偶发网络问题：T10 的正确答案就是「文件不存在、撤稿论文没有标识无法定位」，模型用一次 `ls /tmp` 就能确认；它选择全盘 `find`，而工具超时的返回只有 `[timeout] tool "shell" exceeded 120000 ms — arguments {...}`，没有任何「换个范围」的提示，模型于是又发了一条几乎一样的全盘 `find`（参数不同，PB-14 的相同调用短路不适用）。

## 二、改动（两处，都是「工具预算说不出口」的同类问题）

1. **`src/main/agent-runtime/assemble.ts`（系统提示「文件与工具纪律」）** 增一条：
   > `shell` 有时间预算：单条命令超过约 120 秒会被杀掉并返回超时（不会自动重跑）。不要 `find /`、`grep -r /` 这类全盘扫描；先 `pwd`/`ls` 或 `repo_map` 定位，再限定到具体目录（必要时加 `-maxdepth`），多条排查能合成一条命令就合成一条。
2. **`src/main/agent-runtime/tool-registry.ts`** 工具超时的 detail 追加一句出口：
   `… — cut off at its ${timeoutMs} ms budget; narrow or split the work instead of re-running the same call`（原来只有 `arguments {...}`）。

测试：`scientific-discipline-prompt.test.ts` 新增 1 条（断言提示里含 `不要 \`find /\``、`120 秒`、`-maxdepth`）、`tool-registry.test.ts` 的超时用例加 1 条断言（超时文本含那句出口）。

## 三、验证

**bench（T10，改后）**：`pb15-t10-r1` → **15.5 s / 10 分**（最慢工具 1.6 s，`find "$HOME" -maxdepth 3`）；`pb15-t10-r2` → **80.3 s / 10 分**（最慢工具 32.2 s，`find /Users/totota /private/tmp /Volumes -maxdepth 6 …`，有界但范围偏大）。**两次都没有 `find /`，没有一次触到 120 s 超时**（改前 2/6 个 run 触到）。

**门禁**：`npx vitest run src/main/agent-runtime src/main/acp` → **135 files / 1900 passed / 3 skipped**；`eslint` 0 problems；`NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` → RC=0；`out/purebio-agent/purebio-agent.cjs` 由 bench 的过期检测自动重建（115,797 B · sha256 `cb1f22c4…`）。

## 四、边界

- 这是**提示 + 超时文本**层面的约束，不是强制拦截：模型若仍发 `find /`，shell 依然会跑满 120 s 才被杀（没有把 `find /` 加入黑名单，也没有给 shell 降超时——那会伤到真正需要长跑的合法命令）。
- 2 次取样不是统计结论；能说的是「两次都没有全盘扫描、都没有触到 120 s」，以及「改前 6 个 run 里 2 个触到」。
- 未改 T10 题面/判分（该题判分在 PB-13 已复核过）。
