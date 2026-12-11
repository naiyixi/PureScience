# 底座基准：Codex CLI vs OpenCode（同任务，可机械判定）

第 4 条（换底座）要决定"我们的 agent 循环站在谁的肩膀上"。这不是选模型，是选**循环 + 工具层 +
许可**。所以这里的任务都不看回答好不好看，只看三件事：**做成了没有、多久、多少 token**。

## 怎么跑

```bash
# 两个 harness、两个任务、各 3 次（每次全新临时目录）
node benchmarks/framework-bench/run.mjs --trials=3

# 只跑一个
node benchmarks/framework-bench/run.mjs --trials=5 --frameworks=opencode --tasks=fix-and-test
```

前提：`codex`、`opencode` 在 PATH 上；`opencode` 走 `DEEPSEEK_API_KEY`（脚本从 `~/.hermes/.env` 读，
不落仓库）；`codex` 用本机 `~/.codex/config.toml` 里配置的 provider。

## 两个任务

| 任务 | 内容 | 判定 |
| --- | --- | --- |
| `write-file` | 写 `bench.txt`，内容恰好 `ok` | 文件存在且 trim 后等于 `ok` |
| `fix-and-test` | 跑 `python3 test_calc.py` 失败 → 修 `calc.py` → 让测试通过（不许改测试） | `python3 test_calc.py` 退出 0 且输出 `tests pass` |
| `large-context-fix` | 10 个模块约 900 行、只有 1 个真 bug，测试只跑得到 `mod_7` | `python3 test_target.py` 退出 0 且输出 `tests pass` |

`fix-and-test` 是真实回路：读文件、执行、改、复跑。它比"写一个文件"更能分开"会说"和"会干"。

## 三条口径（读数字之前先读这里）

1. **不是模型对比**。`opencode` 跑 `deepseek-v4-pro`，`codex` 跑本机配置的 `micu`（gpt 系）。
   两边模型不同，所以差异里既有 harness 也有模型，**不能**从这张表读"哪个模型更强"。
2. **token 是各家自己的记账**，没有归一化：`opencode` 的 `tokens.total` 含 cache read，
   `codex` 的 `tokens used` 是它自己的合计。只用于量级参考。
3. **失败就是失败**：非零退出或判定不过记 false。超 5 分钟按卡死 kill，记失败并留日志。

## 读数（2026-12-11，本机，各 3 次）

| framework | task | pass | p50 s | max s | median tokens |
| --- | --- | --- | --- | --- | --- |
| codex | write-file | 3/3 | 17.98 | 20.03 | 32,453 |
| codex | fix-and-test | 3/3 | 27.06 | 30.60 | 90,593 |
| opencode | write-file | 3/3 | 6.35 | 6.71 | 54,753 |
| opencode | fix-and-test | 3/3 | 11.31 | 11.70 | 139,626 |

`large-context-fix`（各 2 次，另一次运行）：

| framework | task | pass | p50 s | max s | median tokens |
| --- | --- | --- | --- | --- | --- |
| codex | large-context-fix | 2/2 | 45.27 | 55.28 | 124,778 |
| opencode | large-context-fix | 2/2 | 16.37 | 25.23 | 173,948 |

原始日志与 `summary.json`：`results/2026-12-11T14-43-18/`（前两个任务）、
`results/2026-12-11T15-06-30/`（大上下文）；每轮一个 `.log`，含完整 stdout/stderr。

**读法**：两边都 6/6 成功，说明两个循环都能干活；差别在耗时（opencode 快 2.4–2.8 倍）与
token（codex 省 40–55%）。速度差里有一部分来自模型延迟，token 差里有一部分来自工具清单大小，
这张表分不开——但它已经足够回答"哪个底座值得投人力"。

## 一个被读数暴露的硬约束

`codex` 0.139 已**不再支持 `wire_api = "chat"`**（只认 responses API）。DeepSeek 只有 chat
completions，于是 codex 在"用国产模型"这条路上**直接出局**：

```
$ codex exec -c 'model_providers.ds={...wire_api="chat"}'
Error loading config.toml: `wire_api = "chat"` is no longer supported.
```

对一个以中文/国产模型为主的产品，这不是口味问题，是能否交付的问题。

## 踩过的坑（留给下一个人）

- `codex exec` 默认 sandbox 是 **read-only**，不加 `-c sandbox_mode="workspace-write"` 它会在
  第一轮就"拒绝执行"——那不是能力差距，是默认策略；
- `opencode` 用环境变量 **`PWD`** 认项目根，只改 spawn 的 `cwd` 不改 `PWD`，它会把文件写到父进程
  目录里，然后在临时目录报告"Wrote file successfully"（第一次跑就是这样假的 3/3 全红）；
- `codex` 的整段会话记录（含 `tokens used`）打在 **stderr**，stdout 只有最终答案。
