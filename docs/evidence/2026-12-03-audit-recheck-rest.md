# 2026-12-03 · 对 12-02「名义 3.0」审计的现取复核（第二批：剩余 27 格）

复核对象：`docs/evidence/2026-12-02-nominal-3.0-audit.md`（下称「底稿」）。
第一批（`docs/evidence/2026-12-03-audit-recheck.md`）只核了 7 格（N13/N14/N15/N17/N18/N19/N27），
并在文首写明「其余 27 格沿用底稿判定，没有经本轮重验」。本文补上那 27 格；另外把第一批的 N17、N18、N19
一并列进表里复判（N17 改判、N18/N19 补上它们此前缺的实机读数），N27 已在 12-03 交付，计入合计但不占表行。

判据沿用底稿与第一批的同一条：**可运行的实现符号 + 实机读数**。为了让「✅」不再含糊，本文对每格分开写三列：
**实现**（生产路径里的符号）/ **用例**（单测或 e2e）/ **实机读数**（真窗口、真进程、真网络，或 CI 车道作业日志里的运行记录）。
三列齐 = ✅；有实现但缺一整块能力、或缺读数 = ⚠️；无实现 = ❌。

工作树：`origin/main == db7fa3d03` 的隔离树（`/tmp/ps-r238`），主检出 138 个在制路径一个字节没碰。

## 一 逐格结论（27 格）

| 项 | 底稿 | 现取 | 依据（现取） | 与底稿的差异 |
| --- | --- | --- | --- | --- |
| N1 issue 清单 | 部分 | **⚠️** | `gh issue list --state all` = **70** 条；带里程碑的 **39** 条（W0 9 / W1 6 / W2 5 / W3 5 / W4 4 / W5 5 / W6 5），无里程碑 31 条；`docs/evidence/2026-11-28-issue-ledger.md` 逐行登记 **42** 条（33 里程碑 + 9 backlog），证据列多为「见 issue 正文」；抽 `#49` 正文，确有「验收口径（实机三段式）」「证据位置」「边界」三段 | 底稿「未按报告逐条对齐」不准确：42 条已逐条对齐波次/版本/验收，缺的是 31 条历史 issue 未并入台账 |
| N2 度量基线 | ✅ | **✅** | `docs/evidence/2026-12-04-baseline.md`：启动→可交互 2133 ms（三次 2133/2183/1630）、滚动 p50 17 ms、大 CSV 中位 186 ms（20.5 MiB/36 万行）、长会话峰值 816 MB；每项都带复跑命令 | 同 |
| N3 e2e 基线 | ✅ | **✅** | 同档 §五：146 支 spec；macos-arm64 车道作业日志（run `46172258617` / job `141067931284`，绑定 `2b2f9d11a`）**127 passed / 12 skipped / 0 failed / 0 flaky**，逐支耗时中位 3.0 s、最长 41.0 s，最慢 10 支列名 | 同 |
| N4 发 2.33.12 | ✅ | **✅** | `git tag -l v2.33.12` 存在；`gh release view` ⇒ 非 draft/非 pre、**17 个资产**、发布 `2026-11-29T06:49:44Z` | 同 |
| N5 Agent 运行时骨架 | ✅ | **⚠️** | 实现：`src/main/agent-runtime/turn-loop.ts:51`（回合循环）、`tools.ts`、`compaction.ts`、`errors.ts`；`src/main/acp/builtin-turn-runner.ts:38` 把事件映射到既有事件流。用例：turn-loop / runner / assemble / routing 的单测。**缺口两条**（见 §二 1、2）：跨 prompt 不带 history；取消没有入口 | 底稿把「骨架在」写成完成；计划要求的「会话循环 / 取消」在**生产组合**里都还没成立 |
| N6 最小工具集 | ✅ | **⚠️** | `src/main/agent-runtime/tools.ts:315` 起 9 个：`read:320` / `write:345` / `edit:377` / `repo_map:476` / `undo:578` / `verify:640` / `list:683` / `search:708` / `shell:734`；**`fetch` 零命中**（全 `src/main/agent-runtime` 只有 compaction 注释里出现 fetched） | 计划点名的 `fetch` 没有；其余 8 个都在 |
| N7 Provider 直连 | ✅ | **⚠️** | 实现：`openai-provider.ts:64`（OpenAI 兼容流式）+ `runtime-composition.ts:299` 用 `resolveAuxiliaryChatTarget()`（解析当前活动 provider，注册表含 deepseek/bailian/kimi）。用例：provider 单测（注入 fetch）。**实机：零**——没有一次对真实 provider 的调用读数 | 「直连」只有单测；没有真 key 的一次真请求 |
| N8 计划与审批 | ✅ | **⚠️** | `gate.ts` 内有三档权限 + `ApprovalRequester`；但生产组合传的是 `createScopedWorkspaceGate(cwd)`（`builtin-runtime-routing.ts:57`，只判「路径在不在 root 内」），`runtime-composition.ts:309` 没有传 `approvals`；也没有复用 review-gated plan 的接线 | 模块里有审批能力，**生产路径没有审批**：shell/verify 直接放行 |
| N9 压缩 + 用量 | ✅ | **⚠️** | `compaction.ts:102/271` 有压缩；`usage.ts:61` 有 `UsageLedger`；但生产组合没传 ledger，`openai-provider.ts` 全文 **0 处 usage/stream_options**，`builtin-turn-runner.ts:52-115` 的 switch **没有 `usage` 分支**（`default: break`）⇒ 用量事件到不了 UI | 压缩成立；用量在自研路径上**从产生到展示都断**，底稿的 ✅ 不成立 |
| N10 灰度开关 | ✅ | **⚠️** | `src/shared/builtin-agent.ts` 默认 `{enabled:false, percent:100}`；`GeneralPanel.tsx:354-365` 有开关与比例；`builtin-runtime-routing.ts:38` 决定路由；单测覆盖 default/normalize/路由。实机：只有「关闭时 ACP 路径不变」由既有 P0 套件间接证明，**开关打开后的窗口路径没有 e2e** | 「默认关」成立；「与 4 个后端可切换、互不回归」没有真机读数 |
| N11 会话包签名 | ✅ | **✅** | `session-package/signing.ts`；`2026-11-29-w2-record-verifiability.md`：16 files / 129 tests；实机 `session-package-round-trip.spec.ts` **1 passed (49.7s)**、三面一致 `three-surfaces` **1 passed (1.6m)** | 同 |
| N12 独立校验器 | ✅ | **✅** | `scripts/verify-session-package.mjs`（339 行、零依赖、手写 ZIP 中央目录）；四种输入四种退出码（0/1/1/2）；跨语言用例用应用自己签的包起子进程；`package verify` 在 `connect` 之前 | 同 |
| N16 R0–R3 分级 | ✅ | **⚠️** | 实现：`src/shared/reproduction-grade.ts:137/194`、UI `ArtifactReplaySection.tsx:233-246`（徽标 + gaps 列表）。实机：`e2e/certification/artifact-reproduction-grade.spec.ts` 在 P0（run `46997444576`，arm64）**00:19:46 → 00:20:10 通过**。**缺口**：分级**不落库**（`reproducibility-service.ts:301` 每次按需算，返回对象里带 grade；Prisma 无对应列）；R3 永不达（`no-third-party-attestation` 由缺口自述） | 「模型 + 徽标」成立；计划里的「落库」没有 |
| N17 环境 lock | ⚠️ | **✅（第一批判轻了）** | 导出/可还原判定 `src/shared/environment-lock.ts:75/145`；**还原路径叫 `importLock` 而不是 `restore…`**：`environment-management.ts:209`、IPC `runtime:import-lock`；真机 5 条（`lock-import.spec.ts` 2：零下载建环境、缺项逐条具名且不建；`lock-import-download.spec.ts` 3：缺包按 lock URL 下载并核 md5、关下载则具名、坏字节整体拒绝不留环境），P0 arm64 里 `[51/146]`–`[55/146]` 全部跑过 | 第一批按「restore* 零命中」判「还原未见」是**命名误判**：导入即还原，且有真窗口读数 |
| N18 R1 判定器 | ✅ | **✅** | `reproduction-grade.ts` 的 `gradeReproduction`；`reproducibility-service.ts:301` 调用；实机 e2e 断言 grade + gaps + environmentLock 一起返回（上面 N16 那条 P0 读数） | 同 |
| N19 输出比较器 | ✅ | **✅** | `src/shared/reproduction-comparator.ts`（`compareNumericOutput` / `compareTextOutput`）；实机 e2e 的 `counts`/`comparisons` 断言走的就是它 | 同 |
| N20 三类样例 R1 | ❌ | **❌** | 描述统计 / 差异表达 / 生存分析三类样例端到端：`e2e/` 与 `docs/evidence/` 均零命中（grep `survival|DESeq|differential expression` 只命中无关连接器） | 同 |
| N21 交互引文图 | ❌ | **⚠️** | 实现：`src/main/references/citation-discovery.ts`（按记录取 references / citations 两个方向）+ IPC + 渲染面板 `ReferencesLibraryDialog.tsx:1069`（两段、逐行理由、examined/total、中文计数、incomplete 标记、unavailable/empty 分开）；单测 `citation-discovery.test.ts`、`references-citation-discovery.test.ts`。**没有**：图（只有列表）、重定中心、按方向过滤的图交互；`e2e/` 无对应 spec，无真机读数 | 底稿 ❌ 太粗：双向发现（列表形态）已在，缺的是「图」与交互闭环 |
| N22 图像生成/编辑 | ❌ | **❌** | `image-generation` 只在 `provider-registry.ts` 的模型能力表里；没有「prompt → 工件版本 → 编辑 → 对比回退」的实现 | 同 |
| N23 OTLP tracing | ❌ | **❌** | `otlp` 在 `src`、`scripts` 零命中 | 同 |
| N24 虚拟化 + 懒加载 | ❌ | **❌** | `previews/*.tsx` 无 `React.lazy`/`lazy(`；无虚拟列表符号。基线里只有滚动帧率读数（17 ms），不是本项要求 | 同 |
| N25 三算力后端 | ❌ | **❌** | `kubernetes` / `hf-jobs` 零命中 | 同 |
| N26 Notebook 风险审查 | ✅ | **✅** | `src/main/notebook/run-risk-rules.ts` 六条规则（`fs-delete` / `fs-overwrite` / `shell-exec` / `large-allocation` / `network-access` / `dynamic-eval`）+ 渲染层 `notebook-risk-copy.ts`；真机 `notebook-run-risk-approval.spec.ts` 在 P0 里两条都跑（`[66/146]`、`[67/146]`，含「网络 + eval 双双点名」那条） | 同 |
| N28 中文临床模板 | ❌ | **❌** | 「研究方案 / 伦理申请 / 统计分析计划 / 病例系列」在 `src` 零命中（只有无关 i18n 词条） | 同 |
| N29 三公共 benchmark | ❌ | **❌** | `LitQA` / `CORE-Bench` / `Biomni` 零命中；仓里的 `sci-bench` 是自建基准，不是本项 | 同 |
| N30 离线包 + 内网升级 | ❌ | **❌** | `airgap` / `air-gapped` / `intranet` 零命中；`offline` 只命中网络状态提示 | 同 |
| N31 中文临床 benchmark 公开 | ❌ | **❌** | 无脱敏数据集/判分脚本/基线分数 | 同 |
| N32 全链路验收 | ❌ | **❌** | 无「断网安装 → 课题 → 签名包 → 第三方校验 → R1 还原」的一次贯通读数 | 同 |
| N33 能力台账 | ❌ | **❌** | `docs/` 无能力台账（`capability-*` 只有 9 月的旧目录与计划稿） | 同 |
| N34 认证与分发 | ⚠️ | **✅** | v3.1.1：页 Latest、17 资产、`sourceSha` = `v3.1.1^{commit}`、`SHA256SUMS.txt` 8 条逐条等于 GitHub 的 `digest`、两架构公证 + staple；镜像 feed 有独立车道与真网络读数（`2026-12-02-mirror-feed-pointer.md`：三份 manifest 全 3.1.1、三归档 200、反向对照 3.2.0 EXIT=1、发布→切换 38.5 分钟） | 底稿的 ⚠️ 是「feed 停在 3.0.0」；12-01 已切到 3.1.1，12-02 起还有每 6 小时一次的观测车道 |

## 二 复核时新发现的五处缺口（都不是读数问题，是能力没接完）

这五条都在 W1「自研 Agent」的验收面上，且都在**生产组合**里，不在测试里。按计划它们属于会话正在推进的
`src/main/acp/**` 与 `src/main/agent-runtime/**`，本文只取证、不改代码。

1. **跨 prompt 没有会话历史。** `runtime-composition.ts:297` 每次 `builtinTurn` 都新建一个
   `createPureBioAgent(...)`；`builtin-turn-runner.ts:50` 调 `agent.run(promptText)` 不传 `history`；
   `turn-loop.ts:78` 的缺省是 `options.history ?? []`。⇒ 同一会话的第二条用户消息，模型看不到第一条。
   计划 N5 写的是「会话循环、消息序列化」，这一条现在只成立在单个 prompt 内部（模型—工具循环）。
2. **取消没有入口。** `runBuiltinTurn` 不接 `CancellationToken`（`turn-loop.ts:75` 支持 `options.token`，但没被传）；
   `runtime.ts` 的 `cancelPrompt` 只在 `connection && activeSession` 时动作（ACP 路径），builtin 会话没有连接
   ⇒ 用户点停止是空操作。计划 N5 的「取消」不成立。
3. **用量从产生到展示都断。** `openai-provider.ts` 从不请求/解析 usage（`stream_options` 零命中）；
   `runtime-composition.ts` 建 agent 时没传 `ledger`；`builtin-turn-runner.ts` 的 switch 没有 `usage` 分支。
   ⇒ 即使 provider 以后报了用量，也到不了 composer 的用量药丸。计划 N9 的「用量统计接现有 UI」不成立。
4. **`fetch` 工具不存在。** 计划 N6 点名 `read / write / edit / shell / list / search / fetch`；
   `tools.ts` 有 9 个工具但没有 `fetch`（多出来的是 `repo_map` / `undo` / `verify`）。
5. **审批没接线。** `gate.ts` 的三档 + `ApprovalRequester` 只在模块里；生产传的是
   `createScopedWorkspaceGate`（只判路径），`approvals` 参数没有调用方。计划 N8 的「复用 review-gated plan
   + 权限档位」只在「档位」一半成立。

## 三 合计（把两批合起来重算）

底稿正文写「完成 12 项 / 部分 3 项 / 未做 19 项」，底稿自己的表逐项数是 ✅14 / ⚠️3 / ❌17，两处对不上。
两批复核后（N27 已由 `1df62f62e` 交付，按交付后的实现 + 真机读数计）：

| 判定 | 底稿表 | 第一批后 | 两批后（本文） |
| --- | --- | --- | --- |
| ✅ 完成 | 14 | 17 | **13** |
| ⚠️ 部分 | 3 | 4 | **10** |
| ❌ 未做 | 17 | 13 | **11** |
| 合计 | 34 | 34 | 34 |

与第一批的差：N5–N10 与 N16 由 ✅ 降为 ⚠️（缺整块能力或缺读数，逐条见上表），N17 由 ⚠️ 升为 ✅（命名误判已纠正），
N21 由 ❌ 升为 ⚠️（双向发现已在、缺图），N27 由 ❌ 升为 ✅（已交付），N34 由 ⚠️ 升为 ✅。**「名义 3.0」的对外口径应写成 13/10/11，
不能再引用底稿正文的 12/3/19，也不要引用第一批的 17/4/13**（那一版把「有符号 + 有用例」当成了完成）。

## 四 顺带取到的一条 CI 读数（不是审计项，但会影响下一次 P0 的判读）

`7a12f6d19` 的 Nightly（run `46997444576`）本轮落地：**7 个作业全 success**（Verify、四平台 Build、
publish），`macos-x64` 也已 success（`2026-12-03T01:33:43Z`）——§三百七十二 里「macos-x64 仍在排队」
到此结案。arm64 的 P0 汇总行是：

```
1 flaky
131 passed (58.8m)
14 skipped
```

那条 flaky 是 `e2e/certification/session-turn-readings-real-window.spec.ts:48` 里的 `:91`
（`await expect(group.locator('[data-testid="tool-chip"]')).toHaveCount(2)`）：首跑 **20 s 内只解析到 1 个
tool-chip**（日志逐字 `43 × locator resolved to 1 element / unexpected value "1"`），retry #1 通过。
同一支 spec 的另两条用例同轮通过。20 s 不是短预算，所以「负载慢」解释不了「一直是 1 个」；
但本地没有 trace（P0 只在失败时上传附件，而整条 run 最终 success），**不下结论**，只把它记成下一次
P0 的观察点（若再出现，取 `test-results/.../trace.zip` 判是事件丢了一条，还是夹具那回合只发了一次）。

## 五 复跑命令

```bash
# N1
gh issue list --state all --limit 200 --json milestone --jq '[.[]|.milestone.title//"(none)"]|group_by(.)|map({m:.[0],n:length})'
grep -c '^| #' docs/evidence/2026-11-28-issue-ledger.md

# N5–N10（缺口的行号）
grep -n "agent.run(promptText)" src/main/acp/builtin-turn-runner.ts
sed -n '75,78p' src/main/agent-runtime/turn-loop.ts
grep -n "case '" src/main/acp/builtin-turn-runner.ts
grep -n "name: '" src/main/agent-runtime/tools.ts
grep -n "createScopedWorkspaceGate\|approvals" src/main/acp/runtime-composition.ts
grep -n "usage\|stream_options" src/main/agent-runtime/openai-provider.ts || echo 'no usage at all'

# N16 / N17
grep -rn "grade\b" src/main/artifacts/reproducibility-service.ts | head
grep -rn "importLock" src/main/notebook/environment-management.ts src/main/runtime-ipc.ts 2>/dev/null
ls e2e/certification/lock-import*.spec.ts

# N21（双向发现在，图不在）
grep -rn "citation-discovery" src/main/references src/shared | head -5
grep -n "citation-discovery-panel" src/renderer/src/components/references/ReferencesLibraryDialog.tsx

# N20–N33（应当零命中）
for p in 'otlp' 'LitQA' 'CORE-Bench' 'Biomni' 'airgap' 'React.lazy' 'useVirtualizer'; do
  echo "--- $p"; grep -rIl "$p" src scripts e2e | head -3
done

# N34
gh release view v3.1.1 --json assets --jq '.assets|length'
bash scripts/check-feed-pointer.sh 3.1.1 ; echo "exit=$?"
```

## 六 边界（不许读成更强）

1. **N2/N3 的读数是未打包构建与本机静默机**；打包态启动成本另测（档内已具名）。
2. **N5–N10 的「⚠️」不是「没有实现」**：运行时骨架、工具、压缩、路由、开关都在，缺的是生产组合里的
   历史、取消、审批、用量、`fetch` 这几处接线，以及一次真机读数。修它们属于 W1，当前 `src/main/acp/**`
   与 `src/main/agent-runtime/**` 会话在制，本文不抢。
3. **N7 的「⚠️」是缺真 key 的一次请求**，不是怀疑代码；`openai-provider` 的单测用注入 fetch。
4. **N17 的 ✅ 是「导入外部 lock → 真建环境」闭环**，不等于「本应用导出的 lock 拿到另一台机器还原」那条
   更长的链路（后者属 N20 的验收，仍未做）。两者不要混读。
5. **N34 的 ✅ 只覆盖「发版与分发」**：四件套、签名/公证/staple、17 资产、feed 指针与观测车道；
   不覆盖「离线包」与「内网升级」（N30 仍 ❌）。
6. **本文只回答「代码与读数是否支持底稿那一格」**，不评价这些能力的产品价值，也不把 ⚠️ 折算成「已完成一半」。
