# 剩余 P 项重核（2026-12-08）：先跑认证 spec，再谈"未做"

背景：P1/P2/P3 三项我先前判成"未做"，实际全都已实现（见同目录另两份证据）。原因是只在 `src/main` 里
grep。所以这一轮换成**先跑真窗口认证 spec**，跑不过才算欠账——132 份 spec 是判断能力存在与否的事实源，
不是台账。

## 已由真窗口 spec 复跑通过（本轮实测）

| 项 | spec | 读数 |
| --- | --- | --- |
| P5 导入强制验签 + 未验证姿态可见 | `session-import-posture.spec.ts` | ✓ 23.8s：导入的会话重启后仍自述来处，普通会话什么都不说 |
| P9 R1 判定器 | `artifact-reproduction-grade.spec.ts` | ✓ 24.8s：给版本判级，并说明该级别没证明什么 |
| P10 输出比较/步骤回放 | `session-replay-steps.spec.ts` | ✓ 19.0s：会话卡片按只读列出自己的步骤 |
| P8 部分：缺依赖时列缺项且不建环境 | `lock-import.spec.ts:185` | ✓ 11.4s |

## 跑了但红的两条（这就是真欠账，不是猜的）

| 项 | spec | 失败点 |
| --- | --- | --- |
| P8 主路径：从外部 lock 导入环境（零下载） | `lock-import.spec.ts:92` | `expect(existsSync(envDir)).toBe(false)`（:181）——对话框在该"什么都不建"的情形下建出了环境目录 |
| P17 Notebook 内存准入 | `notebook-memory-pressure.spec.ts:90` | 等 `Python cell ran.` 或 fixture 失败文案超时（3.6 分钟）——本轮运行没有可用 Python 运行时，cell 根本没跑起来 |

两条性质不同：P8 是**产品行为**与断言不符（要么断言过严，要么真建了不该建的目录，需看 spec 上下文才能定）；
P17 更像**环境前置**没满足（spec 需要已 provision 的 Python），不是功能缺失——P17 原本就被标成
"实现已在，缺实机读数"，与本轮观察一致。

## 命令与总账

`npx playwright test <6 份 spec>` → **4 passed / 2 failed (5.7m)**。

## 后续补跑（2026-12-08 第二批，见同目录 `2026-12-08-p12-p16-certification.md`）

| 项 | spec | 读数 |
| --- | --- | --- |
| P8 主路径（导入 → 可删 → 文件真没了） | `lock-import.spec.ts:92` | ✓ 修的是 spec 的读点，见 `2026-12-08-p8-lock-import-closed.md`；整份 2 passed (1.7m) |
| P12 交互式引文图 | `citation-graph.spec.ts` | ✓ 26.8s：真窗口双向展开、重定中心、回原记录 |
| P16 配对重进 | `remote-pairing.spec.ts` | ✓ 21.9s（先红是因为 44100 被另一个 checkout 的 dev 实例占着，改成本次向 OS 要空闲端口） |
| P11 三类分析样例 | `analysis-samples-notebook-channel.spec.ts` | ✓ 4.8m：三条真读数 + 重跑逐字节一致；判级 R0→**R1**（环境锁进包后 gaps=(none)）。见 `2026-12-08-p11-samples-real-channel.md` |
| P11-R2 隔离重跑 | 同上 | ✓ 20.5s：种好两个 runtime root 后 **`replay execution.state=completed`（exit 0）**，`re-execution-failed` 消失。见 `2026-12-08-p11r2-replay-failure-named.md` |
| P11-R2 剩余缺口 | 同上 | ✅ **2026-12-12 已取到 R2**：真窗口 `grade=R2 reached=R0,R1,R2 gaps=no-third-party-attestation verdict=reproduced`，`compare descriptive.json @ p11-descriptive-stats/outputs/descriptive.json -> identical`。两处「两层各说各话」先后各挡一次：① 没人声明比对规则（`P10-余` 按 `content_type` 派生，已修）；② 重跑只在工作目录顶层找产出，而样例写进 `outputs/` ⇒ 恒定 `reproduction-file-missing`（本轮修，见 `2026-12-12-p11-r2-real-window.md`）。 |
| P16 取消（真主机） | `remote-job-cancel.spec.ts` | ✓ 58.9s：起 user-mode sshd 后跑通，取消到达主机、拒绝文案诚实、残留作业 0。见 `2026-12-08-p16-live-cancel.md` |

## 第三批（2026-12-08，本轮）

| 项 | spec | 读数 |
| --- | --- | --- |
| P17 Notebook 内存准入 | `notebook-memory-pressure.spec.ts` | ✓ **1.3m**：内存压力读数（受控 seam `PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE=warn`）→ 主进程拒跑 → 对话框等读者 → 点头后**同一格真跑出结果**。上一轮红是批次里没有可用运行时，不是产品问题；单独跑即绿 |
| P11-R1b | `environment-state-tracker.ts` | ✓ 修掉"第二次捕获必 partial"的自锁，见 `2026-12-08-p11-samples-real-channel.md` |
| P11-R1c | `shared/environment-lock.ts` | ✓ 内核加载的模块不再算"版本未知的包" |
| P11-R1a | `session-package/owner.ts` + `ipc.ts` | ✓ 环境锁进包，`carries environment.json: true`（4081→7845 字节） |
| P20a 坏包被拒 | `update-manual-install.spec.ts` 26.7s | ✓ `state=error reason=integrity`、无 ready、目标与 `.part` 均未落盘、日志 failures=1；并把"无法确定原因"改成完整性句子（9 语言）。见 `2026-12-08-p20-corrupt-package-refused.md` |
| P19 三集真跑 | `scripts/bench/public-benchmark-runner.mjs` + CMB/PubMedQA/MMLU 各 30 题 | ✅ CMB 三轮 28/26/27（86.7–93.3%）；PubMedQA 17/30（yes 10/10、maybe 2/10，按标签分层故意加难）；MMLU bio 29/30。日志含请求/响应原文、离线可复算、题集带哈希。见 `2026-12-08-p19-p21-cmb-baseline.md` |
| P21-part | 同一套题集 + 判分 + 说明 | ⚠️ "第三方复跑出同一基线分"不成立：temp=0 仍 2 题摆动（对外只能报区间），且无第三方真跑过 |
| P16-ray | `compute/ray-runner.ts` + gated 集成测试 | ✅ ray 2.61.0（隔离 env、清华镜像）+ 本机集群；真作业 `raysubmit_PFsiArUzph2kFpcE` succeeded、产物 `rows=150` 按绝对路径读回（15.6s）；单测 8 例。见 `2026-12-08-p16-ray-real-job.md` |
| P16-wire | `compute/job-dispatcher.ray.integration.test.ts`（`RUN_RAY=1`） | ✅ 真集群：`status=success exit=0 artifact=yes marker=ps-ray-dispatch`（25.5s），集群侧 `SUCCEEDED driver_exit_code=0`；SSH 替身抛错 ⇒ 未走 SSH。单测 ray-runner 11 + external-runner 7。见 `2026-12-08-p16-ray-wired.md` |
| P16 K8s/HF | — | ⛔ 仍为 0：`ExternalComputeKind` 只有 modal/nvidia_nim/ray；kind 要装容器运行时，HF Jobs 要 Pro 套餐 + token（官方要求 `Pro, Team, or Enterprise`）。见 `2026-12-08-p16-job-backends-absent.md` |
| P16 面板 | `external-compute-ray-panel.spec.ts` | ✅ 29.0s / 复跑 10.4s：面板落 `kind:"ray"` 端点、凭据字段 0、`credentialId:""` |
| P18 真模型成稿 | `clinical-draft-real-model.spec.ts` | ✅ **2026-12-11 扩到整份 16 章**：第二回合在 `full` 权限档下把全部 16 章写入会话工作区文件，三次读数 `h2=16`、模板 66 个占位符 `66/66`，字节 6,687 / 7,361 / 9,582；第一回合（前四章、transcript）原样保留。**旧结论「16 章受回合预算限制」撤回**：一次 `ask` 档探测显示轮次停在写文件的审批卡上，此后 transcript 只读到 116 字符。见 `2026-12-11-p18-full-sixteen-chapter-draft.md` |
| P18 技能送达（内置运行时） | 同上 + app 日志 | ✅ `builtin turn skill presentation` 遥测 + 模型引用 `templates/01-protocol.md` / `contract.json`；此前 `owner=0`，技能根本进不去 |
| P11-R2 声明通路 | — | ✅ 2026-12-12 收口（读数见上表同一格与 `2026-12-12-p11-r2-real-window.md`）：声明由 `content_type` 派生、产出位置由有界查找，真窗口读到 R2。 |
| P20b 篡改包 | v3.1.1 mac-arm64 dmg | ✅ 两层硬拒绝：应用层 `codesign/spctl → a sealed resource is missing or invalid`（exit 1）；映像层改 1 字节 → `hdiutil attach` exit 1。sha256 与 SHA256SUMS 相等。见 `2026-12-08-p20b-signed-artifact-tamper.md` |
| P20b staple 位置 | 同上 | ⚠️ 实测：票据在 dmg 上（`stapler validate app.dmg → The validate action worked!`），**.app 本身无票据**（`does not have a ticket stapled to it`）→ 只覆盖"从 dmg 装"，不覆盖"把 .app 拷到离线机" |
| P20b 断网安装 | `offline-gatekeeper.sh`（用户执行） | ⚠️ 断网本身成立（`net_during=000`→恢复 `200`），但无票据 `.app` 断网下仍被判 `accepted/Notarized Developer ID` —— 是 syspolicyd 缓存，不能归因于票据；B 格因挂载解析 bug 未跑。见 `2026-12-08-p20b-offline-launch.md` |
| P20b 真升级 | — | ⛔ 需已签名且版本更高的包（3.2.0 tag 产物） |
| P14 OTLP tracing | `otlp-collector-spans.spec.ts` 45.1s | ✓ 1 次 `POST /v1/traces`、3 span 同 trace（`acp.turn`/`gen_ai.chat`/`tool.fetch`），usage 1200/340。见 `2026-12-08-p14-otlp-collector-spans.md` |
| P6 审计一页纸六项 | `session-package-round-trip.spec.ts` 43.4s + 独立校验器子进程 | ✓ 一页纸六条：谁/何时/**e2e-model**/2 条消息无工具调用/4 个文件哈希/计划审批 `not recorded` 并明说另两类审批未随包。见 `2026-12-08-p6-audit-page-six-facts.md` |
| P7 公钥与校验器公开用法 | 隔离目录 + `env -i` 跑 `docs/verifying-a-record.md` 的两条命令 | ✓ 应用自己导出的 2,500 字节包：`--json` exit=0、`--markdown` 一页纸 exit=0、签名 `valid — totota (key 13023af3…)`；案例包 exit=0；改一字节 exit=1；非包 exit=2。见 `2026-12-08-p7-standalone-verifier.md` |

## P6 体检：六项里现在有几项（这是读数，不是计划）

`scripts/verify-session-package.mjs --markdown` 就是"审计一页纸"。对着清单结构逐项看：

| P6 六项 | 包里有没有 | 依据 |
| --- | --- | --- |
| 谁 | ✅ 部分 | `session.id/title/projectId/projectName` + `signature.json` 的签名人（一页纸写明 `Authorship: valid/invalid/unsigned` 与 signer） |
| 何时 | ✅ | `exportedAt`、审计时刻 |
| 产物哈希 | ✅ | `entries[].sha256`，一页纸逐文件列"声明 vs 实际" |
| 跑了什么 | ✅ | 一页纸第 4 问改成读包内 `evidence/tool-calls.json` 的字节聚合：哪几个工具、各几次、返回多少字节、最慢一次多久（真窗口读作 `4 messages carried, 1 tool call: `write_file` 1×.`）；工具超过 6 个折成 `+N more`；三种缺席分开说，清单说「有」而文件缺失时明确写 `declared but unreadable (file-missing)`。见 `2026-12-09-p6-notebook-risk-receipts.md` §五 |
| 哪个模型 | ✅ | `manifest.origin.model`（会话文档的 `agentModel`），真窗口读作 `e2e-model`；见 `df5bb0809` |
| 审批 | ⚠️ 一半 | 计划审批：`manifest.origin.planApproval` 通路已在（`df5bb0809`），真窗口会话没有计划，页面读作 `not recorded`；Notebook 风险回执：**已随包**（`manifest.approvals.notebookRisk`，只带判定/规则版本/代码摘要/命中条数），真 run.json → 真包 → 真校验器全链有读数，见 `2026-12-09-p6-notebook-risk-receipts.md`；工具权限决定仍未带 |

结论：**P6 不是"没测"，是差两项、弱一项**。要补的是一条新端口（审批 + 模型来源），不是改一页纸的排版。
按"一个功能做完再报"的口径，P6 单独一轮做，不塞进 P11 的收尾里。

## 还没复跑的（不要读成已做，也不要读成未做）


P13b 图像生成（生成侧无路可达，见 `2026-12-08-p13-image-compare-and-generation-reachability.md`；
对比/回退这半已收口）、P14 OTLP、
P16 作业侧（K8s/HF/Ray 各一个真作业）、P19 benchmark 子集、P20 离线安装包、
P21 中文临床 benchmark、P22 全链路验收。

（P11-R1 已于本批次收口，见上表与 `2026-12-08-p11-samples-real-channel.md`；P17 已转绿。）
