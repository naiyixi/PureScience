# `undo` 跨回合才算数：一次真窗口读数抓到的「nothing to undo」（2026-12-09）

对应排期 W1 · #29（最小工具集）。上一档 `docs/evidence/2026-12-09-builtin-shell-windows.md` §四⑤ 自己具名
留下的缺口是：「`verify` / `undo` / `repo_map` 仍无真窗口读数」。本单元补 `undo` 与 `repo_map`，并且在取读数的
过程中**发现了一个真缺陷**：`undo` 在生产的真实回合里永远回 `nothing to undo`。

## 一 缺陷形状（读数先于修法）

内置运行时**每回合组装一个 agent**（`runtime-composition.ts` 的 `builtinTurn` 注释与调用点都是这个形状：
一个回合一个 `createPureBioAgent`）。而 `assemble.ts` 在 agent 内部 `new CheckpointStore()` —— 于是：

- 回合 N 的 `write` 把「改动前是什么」记进**只属于回合 N 的** store；
- 回合 N 结束时 agent 被丢掉，store 一起丢；
- 回合 N+1 的 `undo` 看到空 store ⇒ `nothing to undo`。

`undo` 的单元测试没能发现它：那些用例在一个 agent 实例里 write 完立刻 undo（`checkpoints.test.ts`、
`tools.test.ts`），跨回合那一层没有测试也没有读者。

## 二 修法

| 文件 | 改动 |
| --- | --- |
| `src/main/acp/builtin-checkpoints.ts`（新） | `createBuiltinCheckpointStores(limit = 32)`：按 **sessionId** 取 store；**workspace root 进 key**（检查点记的是相对 root 的路径，换 root 重放会把字节写回模型没碰过的目录，所以 root 变了就换新 store）；Map 按最近使用淘汰，上限 32 个会话——淘汰丢的是撤销历史，不是用户数据 |
| `src/main/agent-runtime/assemble.ts` | `PureBioAgentOptions.checkpoints?: CheckpointStore`；`const checkpoints = options.checkpoints ?? new CheckpointStore()`（不传 = 一次性运行，行为不变） |
| `src/main/acp/runtime-composition.ts` | 组合根建一份 `builtinCheckpointStores`，`builtinTurn` 里 `checkpoints: builtinCheckpointStores.forSession(sessionId, cwd)` |
| `src/main/agent-runtime/assemble.test.ts` | 新用例：回合 1 的 agent 写入 → 回合 2 的**另一个** agent 用同一 store `undo` → 文件真的被删；同一回合 2 若给新 store，则回 `nothing to undo`（缺陷形状本身） |
| `src/main/acp/builtin-checkpoints.test.ts`（新） | 同一会话同 root ⇒ 同一 store；root 变 ⇒ 新 store（空）；上限 2 时淘汰最久未用，复活的是空 store |
| `e2e/certification/builtin-agent-tool-turn.spec.ts` | 六个回合扩到九个：新增 `write prepare.py`、`repo_map`（`query: "prepare"`）、`undo`（`steps: 1`）；undo 断言在**磁盘**上（`prepare.py` 不存在、`agent-note.csv` 仍是编辑后的字节），不只看那句话 |

## 三 读数（本机现取，macOS 26，2026-12-09 04:1x CST）

九回合真窗口 spec（`npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=line`），
这是**修后**：

```
[builtin-tool] shell result to the model: "exit 0\nstdout:\n36"
[builtin-tool] shell row: purebio · shell
[builtin-tool] second write to the model: wrote 37 bytes to prepare.py
[builtin-tool] second write row: purebio · write
[builtin-tool] map result to the model: repo_map: 1 of 1 files with declarations, 1 symbols (1 of 1 files read, budget 4000 characters)
prepare.py:1 prepare
[builtin-tool] map row: purebio · repo_map
[builtin-tool] undo result to the model: "undid 1 change(s):\nprepare.py — removed (it did not exist before turn 1)"
[builtin-tool] undo row: purebio · undo
  1 passed (25.0s)
```

**变异证据**（把 `runtime-composition.ts` 里那一行 `checkpoints:` 删掉 = 修前的行为，重跑同一支 spec）：

```
[builtin-tool] undo result to the model: "nothing to undo"
    > 468 |     expect(undoText).toContain('undid 1 change(s)')
  1 failed
```

还原后重建再跑：`1 passed (25.0s)`。也就是说这条读数是**这支 spec 抓得住**的，不是顺手写上去的。

其他门禁（本机现取）：`agent-runtime` + `builtin-checkpoints` + `builtin-runtime-routing` + `builtin-turn-runner`
= **22 files / 192 passed / 3 skipped**；双 typecheck **0/0**；六个改动文件 `eslint --no-cache` **0 problem**；
契约 pin（renderer-contract-catalog / renderer-surface-contract / entry-coverage / inventory / web-rpc /
application-commands）= **6 files / 29 passed**；`build:e2e` ✓ 19.61s；`scripts/pre-push-checks.sh` 全过。

## 四 边界（具名）

1. **`verify` 在生产里仍然接不上**：`createWorkspaceTools({ verifyCommand })` 只有组合根能传，而
   `runtime-composition.ts` 的 `builtinTurn` **没有传** ⇒ 真窗口里调用 `verify` 会回
   `verify is not configured for this workspace`。这不是「没取到读数」，是**生产路径缺一根线**。
   补它要做产品决定（检查命令从哪来：项目设置 / 工作区声明文件 / 探测 package.json），且 `settings/**`
   此刻是会话在制，本单元不动；已立案到下一轮。
2. **`repo_map` 是词法大纲**（正则声明），不是语义索引；本读数只证明 `prepare.py:1 prepare` 这一条
   Python 声明被列出来，没有覆盖 TypeScript/Go/Rust/Java 的匹配质量。
3. **undo 文案里的 turn 号是 agent 内的回合号**：每回合一个 agent，所以跨回合撤销的提示恒为 `turn 1`。
   字节与路径是对的，编号不是全局的；要改得把回合号从运行时传下来，属下一轮。
4. **淘汰会丢撤销历史**：32 个会话之外（或 root 变更）的 store 被丢弃，`undo` 回 `nothing to undo`；
   这是有意的上限，不是缺陷，但写在读数旁边。
5. **stub 提供方**：spec 证明的是应用侧调度 / 回喂 / 渲染 + 真实文件系统；模型仍是桩。

## 五 复跑命令

```bash
npx vitest run src/main/agent-runtime src/main/acp/builtin-checkpoints.test.ts
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=line
```
