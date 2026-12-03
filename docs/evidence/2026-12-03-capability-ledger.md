# 2026-12-03 · 能力台账落地（N33 / P23）—— 34 格逐条指向证据，且有一条守卫盯着它与读数不许漂

> 对象：审计底稿 `2026-12-02-nominal-3.0-audit.md` 的 N33「能力台账」这一格（排期档 P23）。
> 底稿判 ❌ 的理由只有一句「无此文档」；本轮把它做成**可核验**的台账，而不是一篇散文：
> 数据在 `docs/capability-ledger.json`，读数在 `docs/capability-ledger.md`，
> 钉住两者的是 `scripts/ci/capability-ledger.test.ts`（8 例）。

## 一 交付

| 文件 | 作用 |
| --- | --- |
| `docs/capability-ledger.json` | 机器可读：34 条 × {id, title, status, plan, evidence[], gap, repro[]} + `counts` + `basis` |
| `docs/capability-ledger.md` | 人读：按三态分节（已验收 14 / 部分 10 / 未做 10）、逐条证据与复跑命令、已知边界、维护规则 |
| `scripts/ci/capability-ledger.test.ts` | 守卫：id 集合 = N1–N34 各一次；`counts` 与逐条统计相等且合计 34；每条 `path:` 证据必须在仓里存在；`tag:`/`release:` 只接受 `vX.Y.Z`；✅ 必须带证据且无 gap，⚠️/❌ 必须点名缺什么；每条都要有复跑命令；markdown 每格的符号与 json 一致、§1 的三个数字与 json 一致；`basis` 引用的三份审计文件存在 |

状态口径沿用两批复核的同一条：**实现符号 + 用例 + 实机读数**三列齐才算 ✅。因此 N5–N10 仍是 ⚠️
（自研 Agent 生产组合里历史 / 取消 / 审批 / 用量 / `fetch` 五处没接完），N16 仍 ⚠️（分级不落库、R3 永不达），
N21 仍 ⚠️（双向发现在、图不在），N13 仍 ⚠️（缺「以未验证姿态导入」）。

## 二 读数（本机实跑，`HEAD = 3a10aab93`）

| 项 | 命令 | 读数 |
| --- | --- | --- |
| 守卫（原始） | `npx vitest run scripts/ci/capability-ledger.test.ts` | **1 file / 8 passed**（207 ms） |
| 守卫（全目录回归） | `npx vitest run scripts/ci` | **26 files / 299 passed**（2.62 s）—— 上一轮是 25 / 291，本笔 +1 file / +8 例 |
| eslint（新文件） | `npx eslint --no-cache scripts/ci/capability-ledger.test.ts` | **0 error 0 warning**（`--fix` 修掉 4 条 prettier 折行警告） |
| typecheck:node | `NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node` | **EXIT=0**（`tsc --noEmit -p tsconfig.node.json --composite false`，无诊断输出） |
| typecheck:web | 同上换 `tsconfig.web.json` | **EXIT=0**（本轮没动 `src/renderer/**`，为「树保持绿」照跑一次） |
| N34 的真网络读数（台账里那一格的证据今天仍然成立） | `bash scripts/check-feed-pointer.sh 3.1.1` | 三份 manifest 全 `3.1.1`、三个归档 HEAD 200、`OK: the client will see 3.1.1`、EXIT=0 |
| Latest 是哪个版本 | `gh release list --limit 3` | `PureScience v3.1.1  Latest  v3.1.1`（`Nightly` 为 Pre-release，不影响 Latest） |

### 变异（守卫必须咬住）

| 变异 | 改动 | 结果 |
| --- | --- | --- |
| M1 | json 把 N20 改成 `verified`、gap 置空，`counts` 写成 15/9/10 | **4 failed / 4 passed** |
| M2 | json 把 N12 的 `path:` 证据改成仓里不存在的文件 | **1 failed / 7 passed** |
| M3 | markdown 把 N6 那格写成 ✅（json 仍是 ⚠️） | **1 failed / 7 passed** |
| M4 | json `counts` 写回旧的 13/10/11（逐条仍是 14/10/10） | **2 failed / 6 passed** |
| 恢复 | 两份文件还原 | **8 passed** |

## 三 口径变化（对外要改的地方）

- 审计口径（台账落地前）：**13 ✅ / 10 ⚠️ / 11 ❌**。
- 台账落地后：**14 ✅ / 10 ⚠️ / 10 ❌** —— 唯一变化是 N33 由本文件自身交付（P23）。
- 这一格的翻转有可跑的判据：`npx vitest run scripts/ci/capability-ledger.test.ts`，不是「写了一份文档」。
- 引用旧数时不要再用底稿正文的 12/3/19，也不要用第一批复核的 17/4/13。

## 四 边界（不许读成更强）

1. **台账不改任何能力的判定**：13 格的翻转只在 N33 一格，其余 33 格逐字沿用两批复核的结论与依据；本笔没有重跑
   任何 e2e，也没有重读任何车道日志。
2. **N5–N10 的五处缺口仍开着**（历史 / 取消 / 用量 / `fetch` / 审批），它们落在会话在制的
   `src/main/acp/**` 与 `src/main/agent-runtime/**`；台账里只如实记 ⚠️ 与缺口文字，不抢改。
3. **守卫只校验「证据存在」与「两侧一致」**，不校验「证据里的读数今天仍然成立」——后者是每格 `复跑` 命令的职责，
   跑不跑由复核者决定。
4. **波 A 的 P2 / P3 / P4 / P24 没有 N 编号**，不在本台账的机器检查范围内（md §1 已写明范围）。
5. `tag:` / `release:` 证据只做形状校验（`vX.Y.Z`）；浅克隆里 `git rev-parse refs/tags/...` 不可靠，
   所以守卫**不**在 CI 里查 tag 是否存在 —— 这是取舍，不是遗漏。

## 五 复跑

```bash
npx vitest run scripts/ci/capability-ledger.test.ts          # 守卫 8 例
npx vitest run scripts/ci                                   # 全目录 26 files / 299 例
npx eslint --no-cache scripts/ci/capability-ledger.test.ts   # 0 problem
bash scripts/check-feed-pointer.sh 3.1.1 ; echo "exit=$?"     # N34 的那条真网络读数
```
