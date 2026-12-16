# v3.2.1 的已知限制复核块与能力台账对不上：改成同一份 12 条，并把 N30/N32 从「未做」上移到「部分」（2026-12-16）

## 一 缺陷（`origin/main` 上就有，不是本轮引入）

同一棵树上三份文件互相说着不同的话：

| 文件 | 说的 | 与谁矛盾 |
| --- | --- | --- |
| `docs/known-limitations.md/json`（v3.2.1 复核块，13 条） | N6「没有 fetch」、N8「生产组合只判路径、三档审批只在单测」、N22「界面无入口、预览不渲染图像版本」、N25「K8s/HF Jobs/Ray 三后端不存在」、N28「三份模板只有离线校验」、N31「没有脱敏数据集/判分脚本/基线分」、N32「ledger 里仍是 `missing`」 | 同树的 `docs/capability-ledger.json` 与 `docs/evidence/`：`fetch`（d03bf3d7a）与 `verify`（e0895f3f6）有真窗口读数；权限三档在生产路径有读数（2026-12-10）；图像版本并排对比有真窗口读数（2026-12-13）；Ray 有真集群作业读数（2026-12-08）；三份模板有真模型成稿读数（2026-12-15）；`benchmarks/` 在公开仓且有离线复算；P22 本机段四份读数（2026-12-13–15） |
| `docs/capability-ledger.json` | `N30` / `N32` 状态 `missing`，`gap` 是旧结论（`airgap 零命中` / `没有一次贯通读数`） | 同上：P20 的坏包/篡改/原地升级读数与 P22 的四份贯通读数 |
| `docs/capability-ledger.json` | `N31` 仍 `missing` | `9924bfd60` 曾把 N31 上移到 ✅，同笔刻意撤回并写明「状态翻转改与 3.2.1 的复核块同笔」——这一笔就是那一笔 |

另：复核块把 v3.2.0 的限制原文照抄成「本版没有动它」，而 3.2.0 之后落地的读数（12-10 权限三档、
12-13 图像对比、12-14 Session Plan、12-15 分级落盘/三模板、12-16 工具名归属）使 13 条里多数应判「收窄」而非「未变」。

## 二 改法

| 文件 | 改动 |
| --- | --- |
| `docs/capability-ledger.json` | N31 → `verified`（恢复 `70dc9ffd7` 的证据与两条 offline repro）；N30、N32 → `partial` 并重写 `gap` 与 `evidence`（P20 四份、P22 四份）；`counts` = verified 24 / partial 12 / missing 0 |
| `docs/capability-ledger.md` | §1 三行合计与对外口径（24 / 12 / 0，截至 2026-12-16）；§2 标题（24）并插入 N31 行；§3 标题（12）并追加 N30/N32 行；§4 改「未做（0）＋一句不许读成全部完成」；§5 第 1、6 条改写，新增第 8、9 条（N31 的 ✅ 覆盖什么、N30/N32 的 ⚠️ 不是没做过）；本轮顺带修回上一笔误改的 §0 口径表（三行判据被合计行覆盖了） |
| `docs/known-limitations.json` | 重写为 12 行（N31 按规则随 verified 移出），`reviewedOn 2026-12-16`；verdict：未变 = N10 / N24 / N25，收窄 = N6 / N8 / N16 / N22 / N28 / N30 / N32 / N35 / N36；每条 note 写本版读数与仍缺部分，evidence 路径全部在仓 |
| `docs/known-limitations.md` | 头部（v3.2.1 · 2026-12-16、12 条、N31 随已验收移出）、表体逐条重生成、合计「12 条 —— 3 未变 · 9 收窄 · 0 已修」 |
| `CHANGELOG.md` | v3.2.1「已知限制复核」块改 12 条并与 json 的 verdict 逐条同词；标题日期改 2026-12-16；「三份模板仍只有离线结构校验」那句改成 12-15 的真模型读数 |
| `scripts/ci/known-limitations.test.ts` | 「漏复核」夹具原先把判词写死成 `missing`（N32 由 missing 上移后夹具变假红）：改为从 `capability-ledger.json` 读 N32 自己的状态词 |

判据：`node scripts/ci/known-limitations.mjs --version 3.2.1` 必须 exit 0（release.yml 的 Release preflight 跑它），
且 `known-limitations.test.ts` 的「范围 = 台账里非 verified 的条目」「md 与 json 逐行同词」「md 合计」「CHANGELOG 块与 json 同意」
四条同时绿。

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1212`）

| 环 | 读数 |
| --- | --- |
| `node scripts/ci/known-limitations.mjs --version 3.2.1` | exit 0 —— `3 未变 · 9 收窄 · 0 已修 — v3.2.1 reviewed and stated in CHANGELOG` |
| `npx vitest run scripts/ci/known-limitations.test.ts scripts/ci/capability-ledger.test.ts` | **2 files / 28 passed**（含 offline repro 实跑） |
| `node scripts/ci/capability-ledger-repros.mjs --id N30 / N31 / N32` | N30 两条 `ok`、N31 两条 `ok`（CMB `correct: 28`、MMLU `correct: 29`）、N32 一条 `ok` + 一条 `skip`（`gh` 类） |
| 离线复算 N31 第三条 | `--score-from docs/bench-runs/2026-12-08-pubmedqa-30.jsonl` → `"total": 30, "correct": 17`（与 §2 N31 行的 17/30 一致） |
| `node scripts/check-readme-sync.mjs` | exit 0 —— 双语头部锚点逐字一致 |
| `bash scripts/pre-push-checks.sh` | 全部通过（敏感词零命中 / README 版本 v3.2.1 / CHANGELOG 有 v3.2.1 条 / 模型清单 / 96 个脚本入口 / lint 70 文件通过） |
| `npx eslint --no-cache scripts/ci/known-limitations.test.ts` | exit 0 |
| `npm run typecheck:node` / `typecheck:web` | **0 / 0**（`NODE_OPTIONS=--max-old-space-size=8192`） |

## 四 边界与具名未办

1. **v3.2.1 的 Release 页已发布**（`publishedAt 2026-12-15T23:19:27Z`，17 资产，tag `v3.2.1` 在 `239021bef`），
   页面正文里嵌的是**旧的 13 条复核块**。本轮改的是 main 上的 CHANGELOG；**发布页正文要等这一笔推上去后用
   `node scripts/release-notes.mjs 3.2.1 --certification … --apply` 重新生成**（页面正文从 CHANGELOG 生成，
   先改页面会引用尚未推上去的证据文件）。tag 与 Release 页都不删不改。
2. **N31 的 ✅ 只覆盖「公开仓里有数据集 + 判分 + 读数」**：第三方按说明复跑仍未发生；对外口径是区间 26–28/30。
3. **N30 / N32 的 partial 不夸大成「快做完」**：两者都缺整机断网与内网升级。
4. **本轮未推送**：`HUSKY=0 git push origin HEAD:main` 仍被 `approvals.cron_mode: deny` 拦（未改配置、未绕路）。
5. 主检出 `/Users/totota/purescience` 仍是会话在制的 `probe/upgrade-instrument-and-sweep`，一字节未碰。
