# P1 换底座：同任务基准与选型结论（2026-12-11，第 4 条）

## 这一版交付了什么

一个可复跑的基准（`benchmarks/framework-bench/`）与它的读数：同一批**可机械判定**的任务，分别交给
`codex` CLI 与 `opencode` CLI，量成功率、耗时、token。

```bash
node benchmarks/framework-bench/run.mjs --trials=3
```

| framework | task | pass | p50 s | max s | median tokens |
| --- | --- | --- | --- | --- | --- |
| codex | write-file | 3/3 | 17.98 | 20.03 | 32,453 |
| codex | fix-and-test | 3/3 | 27.06 | 30.60 | 90,593 |
| opencode | write-file | 3/3 | 6.35 | 6.71 | 54,753 |
| opencode | fix-and-test | 3/3 | 11.31 | 11.70 | 139,626 |

第三个任务是**大上下文**（10 个模块约 900 行、只有 1 个真 bug、测试只跑得到 `mod_7`），各 2 次：

| framework | task | pass | p50 s | max s | median tokens |
| --- | --- | --- | --- | --- | --- |
| codex | large-context-fix | 2/2 | 45.27 | 55.28 | 124,778 |
| opencode | large-context-fix | 2/2 | 16.37 | 25.23 | 173,948 |

原始日志：`benchmarks/framework-bench/results/2026-12-11T14-43-18/`（前两个任务）、
`results/2026-12-11T15-06-30/`（大上下文），每轮一份，含完整 stdout/stderr 与判定结果。
`fix-and-test` 是真回路：跑测试 → 改 `calc.py` → 复跑到 `tests pass`。

三个任务上模式一致：**两边都做得成，opencode 快 2.4–2.8×，codex 省 40–55% token。**
倍数（17.98/6.35=2.83、27.06/11.31=2.39、45.27/16.37=2.77）随任务变但没跳量级，说明差距更像是每次
迭代的固定开销，而不是"扛不扛得住长上下文"。

## 结论：底座选 OpenCode

| 维度 | Codex CLI | OpenCode | 判定 |
| --- | --- | --- | --- |
| 同任务成功 | 3/3 + 3/3 | 3/3 + 3/3 | 平 |
| 耗时 | p50 17.98 / 27.06 s | p50 6.35 / 11.31 s | **OpenCode 快 2.4–2.8×** |
| token | 32k / 91k | 55k / 140k | Codex 省 40–55% |
| 国产模型可用性 | **不能**：0.139 起只认 responses API，DeepSeek 是 chat completions | 能：`-m deepseek/deepseek-v4-pro` 直连 | **OpenCode** |
| 许可 | Apache-2.0 | MIT | 都可 fork |
| 与我们技术栈 | Rust | TS/Node | **OpenCode** |
| ACP | 有（本仓已有适配） | 有（本仓已有适配） | 平 |

四条里三条指向 OpenCode，其中"国产模型可用性"是**交付性**的：codex 0.139 直接拒绝
`wire_api = "chat"`，而我们的主要模型都在 chat completions 一侧。以中文/国产模型为主的产品，把
循环建在 codex 上等于把自己锁死在 responses API 的供应商里。

速度差里含模型延迟，token 差里含工具清单大小与缓存记账口径——这张表**不用于**证明"哪个模型更强"，
只用于决定"人力投在哪"。即便如此，opencode 的差距（2.4× 以上）已经大于口径误差。

## 口径与没做到的地方

- **不是模型对比**：opencode 跑 deepseek-v4-pro，codex 跑本机 micu 配置；差异里 harness 与模型混在
  一起，无法拆分。要拆，得让两边跑同一模型——codex 目前做不到（见上一节）；
- 三个任务（前两个各 3 次、大上下文各 2 次）、单机单时段：够做"选谁"的决定，**不够**做性能结论；
- 大上下文只 2 次，样本量不足以下结论，只能当"没有塌掉"的旁证；
- 没有测多轮对话、上下文接近上限、需要大量文件读写的任务；这些是"底座能扛多久"的问题，属于换完
  底座后的回归项；
- 没有测失败恢复（CLI 崩溃、中途取消）——两边的 cancel 语义不同，接进产品前必须单独验。

## 踩过的坑（已修，留档）

1. `codex exec` 默认 read-only 沙箱，第一轮就"拒绝执行"——加 `-c sandbox_mode="workspace-write"`；
2. `opencode` 认 `PWD` 而非 cwd，导致第一次跑出**假的 3/3 全红**（文件写进了仓库根，临时目录里空着）——
   现在 spawn 时同时传 `PWD`，且失败 detail 里会列出临时目录内容，这样的假读数一眼能看出；
3. `codex` 的 `tokens used` 打在 stderr，只读 stdout 会永远拿到 n/a。

## 下一步

1. 把 `opencode` 作为底座接入的方式写成设计稿（fork 边界：循环/工具层/权限闸，哪些改、哪些不动）；
2. 用同一套基准加一轮"多轮 + 大上下文"任务，作为接入后的回归线；
3. codex 保留为 ACP 后端（不 fork），只做适配——这条与 3.2.x 的现状一致，不需要改。
