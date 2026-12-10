# 能力台账（N1–N34）· 2026-12-03 版

> 这一份回答一个问题：**对外能说的能力，逐条指向哪一个证据文件、哪一条命令。**
> 机器可读的同一份数据在 `docs/capability-ledger.json`；两者由 `scripts/ci/capability-ledger.test.ts` 钉在一起
> （id 集合、每格状态、三个合计数字、每条 `path:` 证据必须在仓里存在、tag 证据必须解得出）。
> 依据：`docs/evidence/2026-12-02-nominal-3.0-audit.md`（底稿）+ 两批现取复核
> （`2026-12-03-audit-recheck.md`、`2026-12-03-audit-recheck-rest.md`）。

## 0. 口径

| 判定 | 判据 |
| --- | --- |
| ✅ 已验收 | 生产路径里有可运行的实现符号 **+** 用例（单测或 e2e）**+** 实机读数（真窗口 / 真进程 / 真网络，或 CI 车道作业日志里的运行记录） |
| ⚠️ 部分 | 有实现，但缺一整块能力或缺读数（缺什么写在「缺什么」列） |
| ❌ 未做 | 生产路径无实现（只有计划稿或文档里的字） |

「有符号 + 有用例」**不**等于已验收 —— 这是 12-02 底稿最常犯的错（它把 N5–N10 判成完成，实际是生产组合里
历史 / 取消 / 审批 / 用量 / `fetch` 五处没接线）。

**复跑命令分六类**（`repro` 的 `kind` 字段）：`offline` 由 `node scripts/ci/capability-ledger-repros.mjs`
当场执行（不联网、不开窗口），`gh` 要一次已登录的 `gh`，`network` 要镜像 / GitHub 应答，`window` 是驱动打包应用的
Playwright spec，`history` 要 tag（CI 是 depth 1 的浅克隆，没有），`manual` 会自我递归或需要仓库带不动的输入。2026-12-03 之前这张表没有分类，也没有人跑过 ——
三条命令照抄就报错（`grep -c` 零命中返回 1、`gh --json isLatest` 字段不存在、`--help` 退出码 2），
四条会把「零命中」读成「有实现」。现在离线那一半在 CI 里逐条执行。

## 1. 合计

| 判定 | 本台账 | 12-03 审计口径 | 差 |
| --- | --- | --- | --- |
| ✅ 已验收 | **23** | 16 | +7：N33 由本文件自身交付；N1 的台账补齐到全仓 70 条；N20 三类样例跑到 R2；N21 引文图真机读数；N23 追踪三类跨度真机读数；12-09 N5 跨 prompt 带会话历史（真窗口两回合，第二条回答来自请求体里第一轮问答）；12-10 N9 压缩与按模型用量各有一条真窗口读数，且删掉了那条没有读者的账本 |
| ⚠️ 部分 | **8** | 10 | 12-06：N24 由「未做」上移为「部分」；12-08：N28 上移——四份模板、引文占位核验与「技能→成稿」入口均已落地，真实模型成稿仍缺；12-09：N5 下移到已验收；12-10：N9 上移到已验收；12-10：N13 上移到已验收；12-10：N6/N8 各收窄一格（权限三档接通），但都还缺一整块 |
| ❌ 未做 | **3** | 9 | −2（N29 三条公共 benchmark 真跑、N25 Ray 后端上线；同上 N24、N28 已上移） |
| 合计 | 34 | 34 | — |

对外口径：**「名义 3.0」= 23 项已验收 / 8 项部分 / 3 项未做**（截至 2026-12-10）。
引用旧数时不要再用底稿正文的 12/3/19，也不要用第一批的 17/4/13 —— 两者都会把部分当成完成。

范围：本台账逐格对应审计的 N1–N34。波 A 的 P2（ACP 转录分片合并）/ P3（失败活动自述原因）/ P4（feed 自动化）/
P24（认证证据制度化）是审计之后新立的计划项，**没有 N 编号**，不在本表的机器检查范围内，状态以
`docs/plan-2026-11-28-three-axis-release-train.md` 与各自的 `docs/evidence/` 记录为准。

## 2. 已验收（23）

| 项 | 判定 | 能力 | 证据 | 复跑 |
| --- | --- | --- | --- | --- |
| N1 | ✅ | 对标报告逐条转 issue 台账（全仓 70 条在册） | `docs/evidence/2026-11-28-issue-ledger.md` | `grep -c '^| #[0-9]' docs/evidence/2026-11-28-issue-ledger.md` |
| N2 | ✅ | 度量基线六项 | `docs/evidence/2026-12-04-baseline.md` | `npx playwright test e2e/certification/csv-preview-large-file.spec.ts --workers=1` |
| N3 | ✅ | e2e 基线（spec 清单 + 车道读数） | `docs/evidence/2026-12-04-baseline.md` | `find e2e -name '*.spec.ts' \| wc -l` ; `gh run view 46997444576 --json jobs` |
| N4 | ✅ | 发出 2.33.12 | tag `v2.33.12` | `git tag -l v2.33.12` |
| N11 | ✅ | 会话包签名 | `src/main/session-package/signing.ts`、`docs/evidence/2026-11-29-w2-record-verifiability.md` | `npx playwright test e2e/certification/session-package-round-trip.spec.ts` |
| N12 | ✅ | 独立校验器（无本应用可跑） | `scripts/verify-session-package.mjs`、`docs/verifying-a-record.md` | `node scripts/verify-session-package.mjs --help 2>&1 \| grep -c 'usage:'` |
| N14 | ✅ | 审计一页纸导出 | `src/main/session-package/import-evidence.ts`（+ 同笔用例） | `grep -c "export " src/main/session-package/import-evidence.ts` |
| N15 | ✅ | 公钥与校验器公开用法（会话包 + 案例包，两个脚本都零依赖） | `docs/verifying-a-record.md`、`scripts/verify-case-bundle.mjs` | `node scripts/verify-case-bundle.mjs scripts/fixtures/case-bundle-signed` ; `grep -c 'verify-session-package' docs/verifying-a-record.md` |
| N17 | ✅ | 环境 lock：导出（从已装 prefix 现读）+ 预检 + 断网还原，导入走 `importLock` | `src/shared/environment-lock.ts`、`src/main/notebook/environment-management.ts`、`src/main/notebook/environment-lock-export.ts`、`docs/evidence/2026-12-04-lock-export-offline-rebuild.md`、`scripts/check-offline-lock-rebuild.sh` | `npx playwright test e2e/certification/lock-import.spec.ts e2e/certification/lock-import-download.spec.ts` ; `grep -c 'runtime:export-lock' src/main/notebook/runtime-ipc.ts` ; `bash scripts/check-offline-lock-rebuild.sh kras-chart` |
| N18 | ✅ | R1 判定器 | `src/shared/reproduction-grade.ts`、`src/main/artifacts/reproducibility-service.ts` | `grep -n "gradeReproduction\|gradeFactsFromReport" -r src/shared src/main/artifacts` |
| N19 | ✅ | 输出比较器 | `src/shared/reproduction-comparator.ts` | `grep -n "compareNumericOutput\|compareTextOutput" src/shared/reproduction-comparator.ts` |
| N20 | ✅ | 三类分析样例端到端 R1/R2（描述统计 / 差异表达 / 生存分析） | `samples/README.md`、三份 `samples/*/analysis.py`、`src/shared/samples-integrity.test.ts`、`scripts/run-analysis-samples.mjs`、`docs/evidence/2026-12-04-analysis-samples-r2.md` | `npx vitest run src/shared/samples-integrity.test.ts` ; `node scripts/run-analysis-samples.mjs --runtime-root /tmp/ps-p11/runtime` |
| N26 | ✅ | Notebook 代码风险静态审查 | `src/main/notebook/run-risk-rules.ts` | `npx playwright test e2e/certification/notebook-run-risk-approval.spec.ts` |
| N27 | ✅ | Notebook 内存压力准入 | `src/main/notebook/memory-pressure.ts`、`docs/evidence/2026-12-03-notebook-memory-admission.md` | `npx playwright test e2e/certification/notebook-memory-pressure.spec.ts --workers=1` |
| N33 | ✅ | 能力台账（本文件） | `docs/capability-ledger.md` + `.json` | `npx vitest run scripts/ci/capability-ledger.test.ts` |
| N34 | ✅ | 认证与分发（签名/公证/staple/feed 指针/Release 页） | `docs/evidence/2026-12-02-mirror-feed-pointer.md`、Release `v3.1.1` | `bash scripts/check-feed-pointer.sh 3.1.1` ; `gh api repos/naiyixi/PureScience/releases/latest --jq .tag_name` |
| N21 | ✅ | 交互式引文图：双向展开 / 重定中心 / 回原文献（句柄只认本次走查返回过的节点） | `docs/evidence/2026-12-04-citation-graph.md`、`src/main/references/citation-node-registry.ts` | `npx playwright test e2e/certification/citation-graph.spec.ts --workers=1` |
| N23 | ✅ | OTLP/HTTP tracing（turn / model / tool 三类 span） | `docs/evidence/2026-12-05-otlp-tracing.md`、`docs/telemetry.md`、`src/main/telemetry/runtime-spans.ts` | `npx vitest run src/main/telemetry` ; `grep -rIl 'purescience.model.span_basis' src/main/telemetry` |
| N9 | ✅ | 上下文压缩 + 按模型用量（请求带 `stream_options.include_usage`，stop 事件带 `turnUsage`，设置页按模型求和） | `docs/evidence/2026-12-09-builtin-context-compaction.md`、`docs/evidence/2026-12-08-builtin-turn-usage.md`、`src/main/agent-runtime/compaction.ts`、`src/main/agent-runtime/turn-loop.ts` | `npx playwright test e2e/certification/builtin-agent-compaction.spec.ts e2e/certification/builtin-agent-usage.spec.ts --reporter=line` |
| N5 | ✅ | Agent 运行时骨架：会话循环（跨 prompt 带历史）/ 停止（真取消到达提供方） | `docs/evidence/2026-12-09-builtin-conversation-across-prompts.md`、`docs/evidence/2026-12-05-builtin-agent-stop.md`、`src/main/acp/builtin-conversations.ts` | `npx playwright test e2e/certification/builtin-agent-conversation.spec.ts --reporter=line` ; `npx playwright test e2e/certification/builtin-agent-cancel.spec.ts --reporter=line` |
| N13 | ✅ | 导入侧强制验签（含「以未验证姿态导入」） | **已达成**：签名不成立的包默认被拒（原因 `signature-invalid`，与「读不懂」的 `manifest-invalid` 分开）；只有请求显式 `confirm.acceptInvalidSignature:true`（面板上独立按钮）才落地，落地记录与会话横幅仍如实写 `invalid`。真窗口 `session-package-invalid-signature.spec.ts` 1 passed，横幅 `bannerCount=1/invalidCount=1`，且不重启即见。**仍缺**：两窗并存的广播互见未读数；unsigned 包的文案未动 | `docs/evidence/2026-12-09-n13-unverified-import.md`、`e2e/certification/session-package-invalid-signature.spec.ts` |

## 3. 部分（9）

| 项 | 判定 | 能力 | 缺什么 | 证据 |
| --- | --- | --- | --- | --- |
| N6 | ⚠️ | 最小工具集 | `fetch` 与 `verify` 都已在真窗口跑通（verify 的命令来自工作区声明 `.purescience/verify.json`）；`write`/`edit`/`shell`/`search`/`list` 十回合真窗口；**权限三档已在生产路径接通**（`permissionTierFor` → `createScopedWorkspaceGate(cwd, { tier, approvals })`，ask 档 write 上卡、Deny 拒、Approve 落盘、read 不问）；仍欠与四个外部后端工具面等价的对照矩阵 | `src/main/agent-runtime/tools.ts`、`src/main/acp/builtin-web-fetch.ts`、`src/main/agent-runtime/workspace-verify.ts`、`e2e/certification/builtin-agent-tool-turn.spec.ts`、`e2e/certification/builtin-agent-permission.spec.ts`、`docs/evidence/2026-12-09-builtin-fetch.md`、`docs/evidence/2026-12-09-builtin-verify-declared-check.md`、`docs/evidence/2026-12-10-builtin-permission-tier.md` |
| N7 | ✅ | Provider 直连 | 真 DeepSeek 真窗口两轮（`clinical-draft-real-model.spec.ts`，1 passed ×2）：回合里模型按技能写出带模板章节的草稿 | `e2e/certification/clinical-draft-real-model.spec.ts` |
| N8 | ⚠️ | 计划与审批 | 三档权限门已在生产路径生效（`permissionTierFor` → `createScopedWorkspaceGate`，审批走 ACP 同一张卡），真窗口读数：ask 档 write 上卡、Deny 后文件不存在且模型收到具名理由、Approve 后 28 字节落盘、read 不问；剩「计划审批（review-gated plan）」——`PlanReviewBoard` 只有导出、无生产调用方，内置回合没有计划面板 | `src/main/acp/runtime-composition.ts`、`src/main/acp/builtin-runtime-routing.ts`、`src/main/agent-runtime/gate.ts`、`e2e/certification/builtin-agent-permission.spec.ts`、`docs/evidence/2026-12-10-builtin-permission-tier.md` |
| N10 | ⚠️ | 灰度开关 | 「默认关」成立；开关打开后的窗口路径已有读数（`builtin-agent-usage.spec.ts` 真窗口一回合）；剩四后端互不回归的矩阵读数 | `src/shared/builtin-agent.ts`、`e2e/certification/builtin-agent-usage.spec.ts` |
| N13 | ✅ | 导入侧强制验签（含「以未验证姿态导入」） | 签名不成立默认拒（`signature-invalid`），只有请求显式 `confirm.acceptInvalidSignature:true` 才落地；记录与横幅仍写 `invalid`。真窗口 1 passed（不重启即见） | `docs/evidence/2026-12-09-n13-unverified-import.md`、`e2e/certification/session-package-invalid-signature.spec.ts` |
| N16 | ⚠️ | R0–R3 复现分级 | 分级不落库（每次按需算，Prisma 无列）；R3 永不达（缺第三方存证） | `src/shared/reproduction-grade.ts`、`src/renderer/src/pages/workspace/ArtifactReplaySection.tsx` |
| N22 | ⚠️ | 工件版本化编辑：文本两版对比 + 「以这一版为准」回退（真机读数见证据） | **已达成**：生成→落工件版本（同名再生成即新版本）→按字节回退，且内置 agent 在真窗口里经自己的工具链调通（`/images/generations` 被真打 2 次，prompt 由模型自己写，同一 filename 的第二次是版本）。**仍缺**：没有独立的图像生成界面入口、预览面板不渲染图像版本（两版并排对比只能在文件层面）、回退单次上限 8 MB、**未对真实厂商发过请求**（读数用的是 OpenAI 形状的桩服务；要真厂商需另一家的 key 与额度） | `docs/evidence/2026-12-08-p13b-image-tool-wired.md`、`docs/evidence/2026-12-06-p13-image-generation.md`、`docs/evidence/2026-12-05-artifact-version-restore.md`、`e2e/certification/builtin-agent-image-generation.spec.ts` |

## 4. 未做（4）

| 项 | 判定 | 能力 | 计划项 |
| --- | --- | --- | --- |
| N24 | ⚠️ | 会话虚拟化 + 预览懒加载（会话虚拟化已落地（WorkspaceMessageScroller 的 boundedRenderWindow，窗口外条目折叠为占位骨架）；V8 编译缓存上线（同一 profile 冷/热 chunk 求值 517→305 ms，四对一致）；mermaid 插件改为挂载后加载（渲染进程入口 9,884,984→8,636,036 B，−12.6%）。判据已于 2026-12-06 改判为三项可测量：启动闭包字节单向下降（scripts/perf/startup-closure.mjs + CI 守卫，当前 17,606,269 B）、主进程 chunk 求值 ≤350 ms（隔离 A/B）、长任务数与 DOM 节点上限（替代不可测的 55fps）。原「首次可交互 −30%」本机不可测：隔离收益 −205 ms vs 端到端 ±800 ms 噪声带） | `docs/evidence/2026-12-05-p15-startup-baseline.md`、`scripts/perf/startup-closure.mjs`、`src/renderer/src/pages/workspace/WorkspaceMessageScroller.tsx` | `node scripts/perf/startup-closure.mjs --check` |
| N25 | ⚠️ | K8s / HF Jobs / Ray 三后端 | **Ray 已通三格**：本地 head 真作业 `raysubmit_… status=succeeded`、真集群 `status=success driver_exit_code=0 artifact=yes`（25.46s）、设置面板真窗口落端点且不要求凭据（实测凭据字段 0，`credentialId:""`）。**K8s / HF Jobs 仍未实现**：
K8s 卡在本机没有容器运行时（docker/kind/minikube/kubectl 全无），HF Jobs 需 Pro 及以上套餐 + token（官方要求 `Pro, Team, or Enterprise`）。`src/shared/compute.ts:102` 的 `ExternalComputeKind` 目前只有 `'modal' \| 'nvidia_nim' \| 'ray'` | `docs/evidence/2026-12-08-p16-ray-wired.md`、`e2e/certification/external-compute-ray-panel.spec.ts` |
| N28 | ⚠️ | 中文临床模板 v1（四份模板与离线结构校验已落地；草稿引文占位在真窗口有核验入口；应用内「技能→成稿」入口在真窗口有读数，真实模型成稿仍缺） | `resources/skills/zh-clinical-documents/SKILL.md`、`docs/evidence/2026-12-08-draft-citation-check.md`、`e2e/certification/skill-to-draft.spec.ts` | `python3 resources/skills/zh-clinical-documents/scripts/render_template.py --check` |
| N29 | ✅ | 三条公共 benchmark 子集真跑 | CMB 中文临床 30 / PubMedQA-30 / MMLU college-biology-30，原始日志入库（`01c068675`、`e6821746c`） | `benchmarks/*.jsonl`、`docs/bench-runs/` |
| N30 | ❌ | 离线安装包 + 内网升级 | P20 |
| N31 | ❌ | 中文临床 benchmark 公开 | P21 |
| N32 | ❌ | 全链路验收（断网安装 → 课题 → 签名包 → 第三方校验 → R1 还原） | P22 |

## 5. 已知边界（不许读成更强）

1. **N5 已翻 ✅，N6–N10 的 ⚠️ 不是「没有实现」**：运行时骨架、工具、压缩、路由、开关都在。N5 的两半各有
   自己的真窗口读数（跨 prompt 历史 `docs/evidence/2026-12-09-builtin-conversation-across-prompts.md`；
   停止 `docs/evidence/2026-12-05-builtin-agent-stop.md`）。其余缺的是**计划审批**（N8：`PermissionTier` 那一半
   已接通并有真窗口读数 `docs/evidence/2026-12-10-builtin-permission-tier.md`，缺的是 `PlanReviewBoard` 没有生产
   调用方、内置回合没有计划面板）；用量一侧已收口（N9 翻 ✅：压缩与按模型用量各有一条真窗口读数，且删掉了那条
   没有读者的账本）；`fetch` / `verify` 已有真窗口读数（N6 只剩「四个外部后端工具面的对照矩阵」）。
2. **N7 的 ⚠️ 是缺真 key 的一次请求**，不是怀疑代码；`openai-provider` 的单测用注入 fetch。
4. **N20 的 R2 是本机重跑一致**：三个样例都在同一台机器上跑了两遍、输出字节相同；R3（别人机器上重跑也一致）没有证词，缺口自述为 `no-third-party-attestation`。另外这条链路的执行者是环境里的解释器，不是应用的 notebook 通道 —— 后者还没接。
3. **N16 的 R3 永不达**：`no-third-party-attestation` 由缺口自述，属模型设计而非缺陷；但「分级落库」确实没有。
4. **N17 的 ✅** 两个方向都在，但「另一台机器」仍是本机空目录 + 断网 + 独立包缓存（`docs/evidence/2026-12-04-lock-export-offline-rebuild.md` §5）：真换机器没测；保存框那一跳受 TCC 限制未点完，落盘改为桥取值
   （后者属 N32）。
5. **N34 的 ✅** 只覆盖发版与分发（四件套、签名/公证/staple、17 资产、feed 指针与 6 小时观测），
   不覆盖离线包与内网升级（N30 仍 ❌）。
6. **N2 / N3 的读数是未打包构建 + 本机静默机**；打包态启动成本另测（档内已具名）。
7. **本台账不评价产品价值**，也不把 ⚠️ 折算成「完成一半」；一格的判定只回答「代码与读数是否支持这句话」。

## 6. 维护规则

1. 改任何一格：先改 `docs/capability-ledger.json`，再改本文件的对应行；两处不一致守卫会红。
2. 每格的 `path:` 证据必须是仓里的真实文件或目录；新增条目没有证据文件就先别写 ✅。
3. 合计数字写在 json 的 `counts` 里，守卫按 `items` 重算并与 `counts`、与本文件 §1 对照。
4. 状态翻转必须同时给「为什么现在能翻」的读数（真窗口 / 车道日志 / 真网络），否则保持 ⚠️。
