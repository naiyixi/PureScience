# N8 收官一格：工具调用级计划板 `PlanReviewBoard` 退役（2026-12-18）

对应能力台账 N8 的缺口尾巴：「`PlanReviewBoard`（工具调用级计划板，与 Session Plan 是两套表面）未接线」。
本轮不接线，判定**退役**并把判定钉成机器可查的守卫。

## 一 为什么是退役，不是接线

1. **计划这份能力已有生产实现**：内置回合计接上了与 ACP 同一条 Session Plan —— `generate_plan` / `update_step_status`
   两个工具（`src/main/acp/builtin-plan-seam.ts` 一层翻译、`plan` 能力档）、同一张计划卡、同一条持久记录，
   并有 10 条真窗口读数（`e2e/certification/builtin-agent-plan.spec.ts`：批准、拒绝、打字反馈提修订、修订被批准、
   修订再被拒绝、blocked / skipped 收尾、终态重复记账）。计划内容本身按修订写为工件版本
   （`production-plan-service.ts` 的 `writeArtifactForActiveTurn`），修订号随命令递增 ——
   「每次改动都有记录」这一条已被生产路径覆盖。
2. **`PlanReviewBoard` 是接入 Session Plan 之前的一版草图**：`src/main/agent-runtime/plan-review.ts` 只有导出、
   只有自己的单测，`src/main` 里没有调用方（下面 §二 的 grep 读数），界面里没有它的入口。
3. **接线等于造第二个计划表面**：它的 steps 是「工具调用 + 参数」，Session Plan 的 steps 是「标题 + 描述」，
   同一个用户动作会被两张计划卡问两遍。前一轮已在计划档记为产品分叉（「计划从哪来」）且未拍板；
   分叉已由 Dec-14 的 `generate_plan` 接线落定（计划来自模型调用 `generate_plan` 工具）
   ⇒ 低风险路径是删掉这个从未接线的模块，而不是给应用加第二个计划表面。

## 二 改动

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/plan-review.ts`（删，185 行） | 无生产调用方的工具调用级计划板 |
| `src/main/agent-runtime/plan-review.test.ts`（删，100 行） | 它自己的 8 条单测 |
| `src/main/agent-runtime/index.ts` | 去掉 `./plan-review` 的导出块（`PlanReviewBoard` / `PlanActor` / `PlanAmendment` / `PlanReview` / `PlanReviewBoardOptions` / `PlanStatus` / `PlanStep`） |
| `docs/capability-ledger.{json,md}` | N8 gap 尾巴改为「只有 macOS 真窗口读数；`PlanReviewBoard` 已退役（…）」；evidence 增本档；离 line repro 改为**守卫**：`grep -rnE "PlanReviewBoard\|plan-review" src --include=*.ts --include=*.tsx \| wc -l` 期望 `0` |
| `docs/known-limitations.{json,md}` / `CHANGELOG.md` | N8 的 limitation / note 同步（limitation 改为「只在 macOS 有真窗口读数（`PlanReviewBoard` 已退役，Session Plan 是唯一计划表面）」；verdict 仍 `narrowed`） |
| `docs/plan-2026-10-03-next-queue-and-round-convention.md` | 顶部追加 §四百四十二 |

## 三 读数（本机现取，隔离树 `/tmp/ps-exec-1214`）

| 环 | 读数 |
| --- | --- |
| 退役前引用面 | `grep -rn "PlanReviewBoard\|PlanStep\b\|PlanAmendment" --include=*.ts --include=*.tsx . \| grep -v node_modules` = 只有 `plan-review.ts`、`plan-review.test.ts`、`agent-runtime/index.ts` 导出块三处 |
| 退役后守卫 repro | `grep -rnE "PlanReviewBoard\|plan-review" src --include=*.ts --include=*.tsx \| wc -l` = **0**；`node scripts/ci/capability-ledger-repros.mjs --id N8` ⇒ 4 offline ok / 0 failed / 2 window skipped |
| `npx vitest run src/main/agent-runtime scripts/ci/capability-ledger.test.ts scripts/ci/known-limitations.test.ts` | **20 files / 218 passed / 3 skipped**（删掉的 8 条单测不再计入） |
| `npx vitest run src/main/agent-runtime src/main/acp` | **119 files / 1789 passed / 3 skipped**（27.56s） |
| `node scripts/ci/known-limitations.mjs --version 3.2.1` | EXIT=0（`2 未变 · 8 收窄 · 0 已修`） |
| `npx eslint --no-cache src/main/agent-runtime/index.ts` | 0 problem |
| `npx tsc --noEmit -p tsconfig.node.json --composite false` / `tsconfig.web.json --composite false`（8 GB 堆） | exit 0 / exit 0 |
| `npx electron-vite build` | EXIT=0 |
| `bash scripts/pre-push-checks.sh` | EXIT=0 |

## 四 边界

1. **N8 仍是 `partial`，本轮不翻 ✅**：还缺「只有 macOS 读数」（认证 spec 不在 `Nightly` / `Windows Full Test`）；
   按台账口径，✅ 翻转要与下一次发布的已知限制复核块同笔。
2. **退役的判定属低风险路径，不是「能力被删」**：N8 的计划能力由 Session Plan 交付（10 条真窗口读数）；
   被删的模块从来没有生产调用方与界面入口。若要找回，它在 `98e2ea2fd` 里。
3. **守卫 repro 查的是「符号不再出现」**：它不判断将来是否有人另造第二套计划表面 ——
   那要新的计划表面入口才会显形，属 code review，不是 grep 能判的。
4. **没有新的真窗口读数**：本单元只删死代码 + 改台账/守卫，不改运行时行为；沿用的真窗口读数仍是
   `builtin-agent-plan.spec.ts` 那 10 条。
