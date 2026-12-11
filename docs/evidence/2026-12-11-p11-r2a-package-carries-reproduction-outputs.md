# P11-R2a：full 会话包开始携带重跑输出（2026-12-11）

## 1. 缺口不是「包忘了带」，是**生产里没人给**

`createSessionPackage` 早就有 `reproductionOutputs` 输入与 `reproduction-outputs-unavailable` 这条 note；
`service.ts` 也一直在问 `ports.readReproductionOutputs?.(…)`。缺的是同一层里那根线：`grep` 全仓，
`readReproductionOutputs` 只出现在 `service.ts`、它的类型与三处测试里 —— owner、ipc、组合根都没有提供。
于是**每个 full 包都写「复现产物未能包含」**，而窗口里刚刚跑完的复现检查已经把重跑文件读过了。

这与 `readEnvironment` 在 2026-12-08 之前的状态是同一种缺陷（见
`docs/evidence/2026-12-08-p11-samples-real-channel.md`）：两个面各自都很诚实，中间那根线谁也没接。

## 2. 先定「哪些输出算重跑证据」

结论（本轮拍板，写进代码注释与这里）：**一次复现检查真的读到并核过摘要的文件**才算。

- 判据落在数据上：`ReproducibilityFileComparison.reproducedSha256` 在场 = 观察器真的读过那份字节；
  没读到的（`not-found` / `not-allowed` / 读失败）不进包，写进记录里的 `skipped` 并带原因；
- 复制时**重算摘要**，与检查报告里的值不一致就整份不收（`unreadable`）—— 包里那份必须是检查看过的那份；
- 文件名只认 basename：`..`、分隔符、控制字符、点文件一律不是候选（包内是 zip 路径）；
- 单文件上限 = 检查本身的比较上限 64 MB；另有 **256 MB 的携带预算**，超出的逐个点名 `over-budget`，
  不是静默截断 —— 200 × 64 MB 的目录不该把一份记录变成一坨字节；
- **一次检查没读到任何文件就什么都不写**，包继续写 `reproduction-outputs-unavailable`。
  空文件夹 + 「已包含」是最坏的一种诚实话术。

顺带答了另一个边界：`reexecute:true` 那条路（应用自己重跑）的工作目录跑完即删，**本轮不覆盖**——
它没有可携带的字节，仍按「未包含」记。这里只覆盖「人在窗口里选的重跑产物文件夹」这一条。

## 3. 落点

| 文件 | 改动 |
| --- | --- |
| `src/main/artifacts/reproduction-evidence.ts`（新） | `storeReproductionEvidence`（按 project/session/version 落副本 + `check.json` 记录 verdict/时间/逐文件摘要/跳过原因）、`readReproductionEvidenceOutputs`（读成 `reproduction/<versionId>/<filename>` 包内路径）；同一版本重查**替换**上一代，避免「这批到底是哪次跑的」答不出来 |
| `src/main/artifacts/ipc.ts` | `artifacts:check-reproduction` 在人选目录存在时落盘；落盘失败只记日志、不改这次检查的结论（检查已经完成，缺的是包里那一份） |
| `src/main/session-package/owner.ts` | 新增可选 `readReproductionOutputs`，透传进 `SessionPackagePorts`（与 `readEnvironment` 同一写法） |
| `src/main/ipc.ts` | 组合根提供该端口：`readReproductionEvidenceOutputs({ dataRoot: resolveDataRoot(), … })` |

没有新增 IPC 通道，没有改包格式版本：`reproduction/…` 本来就是 `SessionPackageFile` 的一种路径。

## 4. 读数（本机现取）

### 4.1 单元

```
npx vitest run src/main/artifacts/reproduction-evidence.test.ts     → 6 passed
npx vitest run src/main/artifacts src/main/session-package          → 43 files / 491 passed
```

六条用例分别钉：观察到的文件被保存且 `check.json` 写出 verdict/时间/逐文件结局；未哈希的、`../` 的、
已消失的都不进包（并点名 `unreadable`）；超过比较上限的写 `too-large` 且整份不落；同一版本重查替换上一代；
超过携带预算的逐个点名 `over-budget`；从未检查过的会话返回空表。

### 4.2 真窗口（真 Electron，假提供方，路径全真）

```
npx playwright test e2e/certification/artifact-numeric-tolerance.spec.ts --workers=1
→ 1 passed (11.0s)   （同一棵树跑两次：11.0s / 11.0s）
[p11-r2a] package carries reproduction/19201710-…/numeric-series.csv (84 bytes),
          notes=["environment-lock-unavailable"]
```

同一条 spec 前四段沿用 P10-余 的读数（声明 → 人选目录 → 主进程列举 → 数值比对 → 结局词），第五段是本轮加的：

1. 窗口里选一个测试写的重跑目录（一个数改 ~2e-9，等宽）、跑检查 → `within-tolerance`；
2. 改零容差再跑 → `content-mismatch`（同一条路径、同一个文件，结局只由声明决定）；
3. 用 `sessions:export-package`（与导出对话框同一个通道、同一份 owner）导 **full** 包；
4. 打开包（fflate）读条目：`reproduction/<versionId>/numeric-series.csv` 在，内容**逐字节**等于重跑文件；
   manifest 的 `notes` 里**没有** `reproduction-outputs-unavailable`。

`environment-lock-unavailable` 仍在：这条假提供方的产物没有环境记录，包里就该这么说，本轮不替它编一个环境。

### 4.3 变异：把线摘掉，读数回到缺口

把组合根里 `readReproductionOutputs` 换掉（不提供该端口）后重建、重跑同一 spec：

```
Error: expect(received).not.toContain(expected)
Expected value: not "reproduction-outputs-unavailable"
Received array: ["environment-lock-unavailable", "reproduction-outputs-unavailable"]
   at e2e/certification/artifact-numeric-tolerance.spec.ts:164
```

→ 1 failed。还原后同 spec 再次 **1 passed**。守卫不是空转：它判的正是「生产里有没有人给这份文件」。

### 4.4 门禁（本机现取，终版源码重建后）

`typecheck:node` **0** / `typecheck:web` **0**（`NODE_OPTIONS=--max-old-space-size=8192`）；
`eslint --no-cache` 本轮改动文件 **0 problem**（先 `prettier --write` 清掉 9 条折行 warning）；
`build:e2e` ✓ 26.75s（终版重建）；`scripts/pre-push-checks.sh` EXIT=0（敏感词零命中、README 双语锚点一致、
脚本入口可解析）；重建后同 spec **1 passed (11.0s)**。

## 5. 边界（具名）

1. **只有「人选文件夹」这一条路进包**。`reexecute:true` 的自我重跑工作目录跑完即删，仍写 `unavailable`。
2. **记录不进包**：`check.json` 留在数据根的 `reproduction/<project>/<session>/<version>/` 供本机审计，
   包内只有输出文件本身 + manifest 的逐文件摘要（包已经用摘要说明了「哪个文件、多少字节、什么哈希」）。
3. **携带的是副本**：包与数据根各一份；数据根那份在同一版本重查时被替换，导出读的是最新一代。
4. **预算固定**：单文件 64 MB、合计 256 MB、最多 200 个文件（后两者来自检查侧既有上限）；
   超出的点名，不截断、不假装完整。
5. 原生目录对话框在 e2e 里被 stub（与既有 `stubSaveDialog` / `stubOpenDirectory` 同一道缝）；
   列目录、读字节、摘要、打包、读包全部是真代码。
