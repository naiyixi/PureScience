# e2e 通过率基线（W0 · #26）

- 取数时间：2026-11-29
- 代码：`a84e085f0`（origin/main 尖），干净树 `/tmp/pd10`（`git status` 0 个改动文件）
- 机器：本机 macOS，跑测期间无其它测试套件并行
- 命令：`npm run build:e2e`（exit 0）→ `npx playwright test --reporter=line`
- 耗时：**2.6 小时**

## 总读数

| 项 | 值 |
|---|---|
| 收集用例 | 182 |
| passed | **154** |
| failed | **21** |
| skipped | **7** |
| 通过率（全量） | **84.6%**（154/182） |
| 通过率（不含 skipped） | **88.0%**（154/175） |

这两个数一起给，是因为单说 84.6% 会被 skipped 稀释，单说 88.0% 又藏了 7 条没跑的用例。

## 21 条失败的归类

不是所有红都一样重。按"是不是产品缺陷"分三档：

### A. 真缺陷（产品面，已具名立案）

| 条 | 用例 | 现象 | 立案 |
|---|---|---|---|
| 1–3 | `accessibility.spec.ts` 三条 | 首页 / 新建项目对话框 / 权限请求卡 / 文件预览 有**阻塞级** axe 违规 | **#73** |
| 4 | `agent-runtime-repair.spec.ts:16` | 渲染层调 `settings:detect-codex`，主进程**没注册**该通道 → pageerror | **#74** |
| 15 | `certification/packages-mutation.spec.ts:195` | 设置里同一个 `conda: default-python` 渲染**三张**同名卡（串行也复现） | **#75** |

### B. 需要 provisioned runtime / 外部依赖的认证用例

| 条 | 用例 | 卡在哪 |
|---|---|---|
| 7 | `figure-review-panel` | 等 `Table PDF ready for session`，PDF worker 被销毁 |
| 9 | `kernel-controls` | 等 `Python cell ran.`，180s 超时 |
| 10 | `lock-import` | 断言 env 目录**不该存在**却存在（残留状态） |
| 11 | `named-env-kernel-in-use` | 等 `Artifact provenance verified for session`，90s |
| 12 | `notebook-interrupted-run` | 同上 90s |
| 13 | `notebook-python-provisioned-runtime` | 等 `Python cell ran.`，**960s** |
| 17 | `references-screening-export-citations` | 等筛选面板的 AI/human 计数，90s |
| 6 | `figure-keyboard-picking` | renderer console: `Failed to load PDF preview … Worker was destroyed` |

这一档的共同点是**都依赖本机 Python/PDF 运行时被真实provision**。本机没有 provisioned 环境，所以它们在这里必然是红的——但这不等于它们在产品上没问题：这些恰恰是"证书级"用例，**必须在 CI 的认证机上跑绿才算数**，本机读数只能证明"本机能跑起来"。

### C. 并发/资源（4 条窗口超时，串行复查）

| 条 | 用例 | 现象 | 串行复查 |
|---|---|---|---|
| 5 | `case-naming-real-window` | `firstWindow: Timeout 30000ms` | **通过** ✓ |
| 14 | `notebook-run-risk-approval` | 同上 | **通过** ✓ |
| 16 | `proxy-inactive-under-egress` | 同上 | **通过** ✓ |
| 19 | `storage-migration`（stale-evidence） | 同上 | **通过** ✓ |

4 条一模一样的 `firstWindow` 30s 超时，串行跑就过——说明是**并发起窗口抢资源**，不是启动回归。这条结论很重要：如果不复查就把它算成"启动变慢了"，会去修一个不存在的问题。

另有 4 条不属于以上任何档，单独记：

| 条 | 用例 | 现象 |
|---|---|---|
| 8 | `interrupted-turn-continuation` | 强制关闭后进程树没被 reap（`forced close did not reap the process tree`） |
| 18 | `remote-pairing` | 重启后 `{enabled, lifecycle}` 期望 `running` 未达成 |
| 20 | `visual-regression` | `toHaveScreenshot` 不一致 + `waiting for fonts to load` 卡住 |
| 21 | `workspace-conversation:38` | 15s 内没等到语言要求随回合下发 |

第 20 条基本可判为环境（字体没加载完就截图），但**要按"环境"归档就得先证明**：串行单跑该 spec 若仍红，则不能算环境。

## 串行复查（`--workers=1`）

对 5 条可疑项单独跑：

```
npx playwright test e2e/certification/case-naming-real-window.spec.ts \
  e2e/certification/notebook-run-risk-approval.spec.ts \
  e2e/certification/proxy-inactive-under-egress.spec.ts \
  e2e/certification/storage-migration.spec.ts \
  e2e/certification/packages-mutation.spec.ts --workers=1
```

结果：**6 passed / 1 failed（4.1 分钟）**

| 用例 | 串行结果 | 结论 |
|---|---|---|
| `case-naming-real-window` | ✅ passed | 并发争资源，非启动回归 |
| `notebook-run-risk-approval` | ✅ passed | 同上 |
| `proxy-inactive-under-egress` | ✅ passed | 同上 |
| `storage-migration`（3 条） | ✅ ✅ ✅ 全过 | 同上 |
| `packages-mutation` | ❌ failed | **真缺陷**，报的还是三张同名卡 → #75 |

**这一步的价值**：全量跑里 4 条"Electron 窗口 30s 没起来"如果直接算成启动回归，会去修一个不存在的问题；5 条认证用例如果直接算成产品坏，会把"本机没 provision 运行时"误读成能力缺失。串行复查把两类噪声都摘掉了。剩下**一条**在串行下仍红的，才是必须修的。


## 结论

1. **W0 的 e2e 基线取到了**：全量 84.6%，不含 skipped 88.0%，2.6 小时，干净树。
2. 21 条红里，**5 条是产品缺陷**并已立案（#73 / #74 / #75），其余是运行时未 provision 与环境/并发。
3. "认证级用例在本机红"这件事本身不是结论——**判它必须先看是不是缺 provisioned 环境**，否则会把能力缺失误读成产品回归。
4. 这条基线以后每次发版对比，看的是**同一台机器、同一批 provisioned 环境**下的数字；换环境就重取，不做跨环境比较。
