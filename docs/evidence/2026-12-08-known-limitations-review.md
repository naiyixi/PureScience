# 2026-12-08 · 每版逐条复核已知限制（#66）：从「CHANGELOG 里一句自陈」变成「台账 + 门禁」

## 〇 开工核对

- 进轮 `origin/main == 7d2bd320a`；主检出仍在 `probe/upgrade-instrument-and-sweep`，`git status` **138 个会话在制路径**
  （`src/renderer/src` 32 / `src/main/settings` 23 / `session-package` 12 …）⇒ 主树一个字节没碰，本轮全部工作在
  隔离树 `/tmp/ps-nightly`。
- 先收上一轮的欠账：`b8b768bf8`（草稿引文占位核验入口）已 commit + push（见 §一）。
- 队列：B 段（A7 ✅ / S3 ✅ / M2 ⛔ 卡产品决定）仍耗尽；`src/main/notebook/mcp-server.ts` 仍在会话在制
  ⇒ `notebook_state` 预算截断继续让路。本轮取 issue **#66**（发布纪律：每版 known-limitations 逐条复核到提交），
  它不在「已完成」清单里，`scripts/ci` 与 `.github/**` 与会话在制目录不相交。

## 一 上一轮的交付已落地（`b8b768bf8`）

推上去的就是上一轮做好的 17 个文件（纯函数扫描 + 预览顶部条 + 九语 + 夹具 + 真机 spec + 证据档）。
`git push` 后两条车道新建：`Nightly` `47905088566`、`Windows Full Test` `47905087085`（判决在 §四，45 分钟内取）。

## 二 缺口（issue #66 的原文）

> 现状：CHANGELOG 有成熟度块，但没有「逐条复核到 commit」的机制。
> 验收：每版每条限制要么有对应 commit 或「未变」说明；发布页与 CHANGELOG 一致。

后果是两种都会发生：一条**已经修掉**的限制继续印在页面上（台账里它早就是 ✅），以及一条**没人看过**的限制
被原样带到下一版。这一轮之前，后者没有任何地方能发现。

## 三 交付

| 路径 | 内容 |
| --- | --- |
| `docs/known-limitations.json`（新） | 复核台账：**范围 = 能力台账里 16 条 partial/missing**，一条不多一条不少；每条带 `verdict`（未变/收窄/已修）、`reviewedAt`（版本）、`reviewedOn`（日期）、`note`（这次看到什么）、`evidence`（仓里的路径） |
| `docs/known-limitations.md`（新） | 人读镜像：同一 16 条 + 口径 + 「这一栏不做什么」 |
| `scripts/ci/known-limitations.mjs`（新） | 四条它能判的：① 台账覆盖 = 能力台账的 partial/missing 集合（多一条、少一条都具名）；② 每条都为**这一版**复核过（`reviewedAt` 必须等于发布版本）；③ `已修` 必须给出提交、提交必须是本树的祖先、且能力台账同时已改成 verified；④ CHANGELOG 里同一版的「已知限制复核」块与台账**逐条逐结论**相同 —— 发布页正文由 `release-notes.mjs` 从 CHANGELOG 生成，所以这一条就是「页面与 CHANGELOG 一致」 |
| `.github/workflows/release.yml` | `Release preflight` 新增 `Known limitations reviewed for this version`（在任何 build 之前；tag push 或带 `release_tag` 的 dispatch 才跑，版本回落到 `GITHUB_REF_NAME`，绝不回落到分支名） |
| `CHANGELOG.md` | v3.1.1 一节追加「已知限制复核（v3.1.1 · 2026-12-08）」16 条，**正文写明这是发布后的补记**，不是发布当天的复核 |
| `docs/capability-ledger.json` / `.md` | N28 由 ❌ → ⚠️（四份模板与离线结构校验落地、草稿引文占位有真窗口核验入口），计数 18/10/6 → **18/11/5**，N28 的 repro 换成现在能跑的两条 |
| `docs/release-checklist.md` | 新增第 4b 条：发版前跑 `known-limitations.mjs --version <版本>` |
| `scripts/ci/known-limitations.test.ts`（新） | 15 例：真实台账过、md 镜像逐行一致、版本不符、已修无提交/提交不在树/台账仍 partial、已验收项被当限制、漏审一条、重复 id、证据路径不存在、CHANGELOG 缺块/结论不符/日期不符、`parseChangelogReview` 的提交与边界 |
| `scripts/ci/release-workflow.test.ts` | +1 例钉住门禁接线（在 preflight、tag 才跑、不接受分支名） |

## 四 本机读数（现取）

| 判据 | 读数 |
| --- | --- |
| `node scripts/ci/known-limitations.mjs --version 3.1.1` | **EXIT=0**，`15 未变 · 1 收窄 · 0 已修 — v3.1.1 reviewed and stated in CHANGELOG` |
| 变异甲：按 v3.1.0 检查（这一版没复核过） | **EXIT=1**，**17 条**问题：16 条 `Nx was reviewed at v3.1.1, not v3.1.0` + `CHANGELOG.md has no 已知限制复核 block for v3.1.0` |
| 变异乙：只改 CHANGELOG 一条结论（N6 未变→收窄） | **EXIT=1**，`CHANGELOG says N6 is narrowed, the ledger says unchanged` |
| 能力台账离线复跑（34 条 `offline` repro） | **34/34 ok**（`capability-ledger-repros.mjs --json`）—— 台账底下的证据没有漂 |
| 新增 N28 repro 两条 | `16`（protocol 一级标题数）、`1`（manifest 里的注册行），均 ok |
| `vitest run scripts/ci` | **31 files / 370 passed**（上轮 30 / 354；新增 15 例 + 工作流 1 例） |
| `vitest run` capability-ledger + known-limitations + release-workflow | 3 files / **32 passed** |
| 双 typecheck（`NODE_OPTIONS=8G`） | node **0** / web **0** |
| `eslint --no-cache` 三个改动文件 | 0 error / 0 warning |

## 五 边界（具名）

1. **它判不了「看得够不够细」**：结构、版本、提交、镜像一致都由机器判；`未变` 要写出这次看到的读数，
   但复核者有没有认真看，机器不能替它签字 —— 台账里写明这一条，不用「0/通过」粉饰。
2. **N7 这一格是「未复核」**：要补「一次真实供应商请求」的读数需要真 key，本机没有；按既有口径写原因，
   不写成 0、不写成通过。
3. **v3.1.1 的复核块是补记**：v3.1.1 发布时没有这份台账（12-01），这一段是 12-08 针对其后的 main
   （`b8b768bf8`）补的，块内第一行就写明；门禁的**第一趟真跑在下一版稳定发布**。
4. **门禁只在稳定发版跑**：`Nightly`/`Windows Full Test` 不跑它（版本号不变），所以它不会挡住日常推送，
   也不会在 tag 之前误报。
5. **台账范围跟着能力台账走**：能力台账若把某条改成 ✅ 而这里是 `未变`，脚本会具名拦下 —— 这是故意的，
   防止「修了但页面继续印」；反过来漏掉一条也会具名。

## 六 下一轮第一步

- ① 按 40 位 SHA 读 `b8b768bf8` 的两条车道（`Nightly` `47905088566` / `Windows Full Test` `47905087085`）；
  新 spec（`e2e/certification/draft-citation-check.spec.ts`）会进 Windows P0，红了当场修。
- ② 本轮这批（`scripts/ci` + `docs` 为主）在同一轮 push 后按同样口径读两条车道。
- ③ 回队列：`notebook_state` 预算截断（看 `mcp-server.ts` 是否离开在制）；issue #51 剩下那条
  「应用内技能 → 成稿」的真机链路仍缺读数（已作为 N28 的 `收窄` 写明，不许当成完成）。

## 七 2026-12-09 追加：N5 翻 ✅ 带出的联动（上一轮漏掉的那一处）

上一轮把 N5（跨 prompt 不带会话历史）改成 ✅（`fabe97127` / `f655fcac5`），却把这份复核表留在「N5：未变」——
`Windows Full Test` 8/8 与 `Nightly` 的 `Verify` 同时红在 4 例上，逐字是
`N5 is reviewed as a limitation, but the capability ledger calls it verified — a fixed limitation must not keep printing`。
这正是这份台账存在的第二种失效（修了却继续印），被它自己的门禁抓到了。

**处置**：N5 从 `docs/known-limitations.json`、`docs/known-limitations.md`、CHANGELOG 的 v3.1.1 复核块三处**移出**
（不是改成「已修」：12-09 的修复不在 v3.1.1 里，把它写成 v3.1.1 已修是另一种失真），计数 16 → **15（12 未变 · 3 收窄 · 0 已修）**，
三处各自留一句「N5 于 12-09 修掉并翻 ✅」的说明；用例的夹具从「按下标改第 0 条」改成「按 id 改」，并把 4 条以 N5 为夹具的
期望换成仍为 partial 的 N6 —— 下标夹具下次再有一条翻 ✅ 时会静默改错行。

**读数（本机现取）**：`node scripts/ci/known-limitations.mjs --version 3.1.1` → `EXIT=0`，
`12 未变 · 3 收窄 · 0 已修`；`vitest run scripts/ci` → **31 files / 370 passed**。

**顺带发现一处设计缺口（未修，具名）**：`known-limitations.mjs` 对 `verdict: fixed` 的判据自相矛盾 ——
`fixed` 要求能力台账同时是 `verified`，而「能力台账是 verified」本身又无条件报错（`line 147`）⇒
**`已修` 这个结论在落库形态下永远无法通过门禁**，只有用例用覆盖参数才走得到。本轮不擅自改判据语义
（它到底是「修掉的行当版留档」还是「修掉即移出」，是产品口径，需要拍板），只按现行门禁的语义（移出）处置，
并把这条写进排期档待办。

