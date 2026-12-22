# 2026-12-02 三条主线排期（修订版）—— 3.0.0 记为「名义 3.0」，剩余 24 项并入 3.2

> 取代本文件 2026-11-28 版的波次表与版本口径（原文要点见文末「附录」）。
> 修订依据：`docs/evidence/2026-12-02-nominal-3.0-audit.md`（逐项核对 + 可复跑命令）。
> 验收一律实机三段式：**真入口 → 真执行 → 真数据**；单测绿与 CI 绿不构成完成。

## 0. 口径修正（先立规矩）

| 事实 | 结论 |
| --- | --- |
| 原排期的 5 个波次认证版（2.34.0–2.38.0）**从未发布** | 波次认证制度作废，改为「3.2.x 每个 patch 都带证据」 |
| `v3.0.0` 发于 2026-11-30，34 项里只完成 12 项 | **3.0.0 = 名义 3.0**，只代表版本线切换，不代表交付集达成 |
| 缺的交付集是「离线安装包 + 中文 benchmark + 一次全链路验收」 | 全部并入 3.2.x，完成后仍**不使用 major 号**宣称达成 |

对外（README / Release 说明 / 汇报）一律写「名义 3.0」，不得写「已达成 3.0」。
`v3.0.0` 的 tag 与 Release 页保留不动（有 Release 页的 tag 永不删除）。

## 1. 剩余 24 项（P1–P24）

编号沿用「按序推进」：每项完成后独立提交 + 本地双 typecheck + 相关簇测试 + CI 绿，再进下一项。
体量口径：S = ≤1 天，M = 2–3 天，L = ≥4 天。

| # | 内容 | 来源 | 体量 | 验收判据 |
| --- | --- | --- | --- | --- |
| P1 | 内建运行时（PureBio-agent）进入运行时注册区：`AgentFrameworkId` 增 `builtin`、安装面标「已内置·无需下载」、会话可选、九语种文案 | 本轮审计 | L | 设置面板出现内建卡片、会话能选它、跑完一轮有真产物 |
| P2 | ACP 转录分片合并（hermes / deepseek-harness） | 本轮审计 | M | 同一回合的消息中位长度 ≥60 字符；`agent-adapter-health.py` 不再报 FRAGMENTED |
| P3 | 失败活动自述原因 + 工具名映射 | 本轮审计 | M | 失败活动 `rawOutput` 非空且含工具名；`Tool activity` 泛化标题清零 |
| ~~P4~~ | ✅ **自动化在（2026-12-02 起，2026-12-06 演练过报警）**：发版后 dispatch 切指针 + 6 小时漂移采样 + 超预算去重 issue，判据仍由 `scripts/check-feed-pointer.sh` 给。见 `docs/evidence/2026-12-02-mirror-feed-pointer.md`、`2026-12-06-mirror-feed-alert-drill.md`。原判据：发版后指针在预算内 = 新版本（实测 38.5 分钟，见 D5）；超预算开去重 issue；6 小时漂移采样；`scripts/check-feed-pointer.sh` 可复跑 |
| P5 | 导入侧强制验签（可选「以未验证姿态导入」，状态全程可见） | N13 | M | **2026-12-09 收口**（`docs/evidence/2026-12-09-n13-unverified-import.md`）：篡改包默认被拒 `signature-invalid`；只有请求显式带 `acceptInvalidSignature:true`（面板独立按钮）才落地，记录与横幅仍写 `invalid`；真窗口 `session-package-invalid-signature.spec.ts` 1 passed（`bannerCount=1/invalidCount=1`，不重启即见）。顺带修掉两个真缺陷：预览 IPC 不回传 `packagePath` 导致「导入」按钮永远灰、导入后不发 `session:created` 导致侧栏不出现新会话 |
| ~~P6~~ | ✅ **2026-12-08 实测**：清单新增 `origin{model, planApproval}`（取自会话文档），一页纸新增"六个问题"六条；真窗口导出 + 独立校验器子进程读到 `3. Which model — e2e-model`、`6. Approvals — plan approval: not recorded`（另两类审批明确写出未随包）。见 `docs/evidence/2026-12-08-p6-audit-page-six-facts.md` | N14 | M | 六项齐；tool-permission/Notebook 风险回执未随包已被页面点名（另立案） |
| ~~P7~~ | ✅ **2026-12-08 实测**：隔离目录 + `env -i` 跑 `docs/verifying-a-record.md`；应用自导出的 2,500 字节包 `--json`/`--markdown` 双 exit=0、签名 valid；案例包 exit=0、改一字节 exit=1、非包 exit=2。见 `docs/evidence/2026-12-08-p7-standalone-verifier.md` | N15 | S | 已满足（等价 CLI 入口本轮未跑，已在证据里点名） |
| ~~P8~~ | ✅ **2026-12-08 真窗口收口**：`lock-import.spec.ts` 2 passed (1.7m) —— 导入 → 可删 → 文件真没了；缺依赖时列缺项且不建环境。见 `docs/evidence/2026-12-08-p8-lock-import-closed.md`。原判据：另一台机器还原成功；缺依赖时明确「不可还原」 |
| ~~P9~~ | ✅ **2026-12-08 真窗口**：`artifact-reproduction-grade.spec.ts` 24.8s —— 给版本判级并说明该级别没证明什么。见 `docs/evidence/2026-12-08-remaining-p-audit.md`。原判据：环境可重建 → R1 徽标真实；不可重建 → 给缺项清单 |
| P10 | 输出比较器（文件哈希 + 数值容差 + 图表元数据） | N19 | M | ✅ **2026-12-11**：引擎/服务/界面/单测 + **数值容差的生产通路**（`eb44e2bfa` 文本自动声明 + 本轮窗口侧声明面）；真窗口两条读数（容差内 `within-tolerance` / 零容差 `content-mismatch`）见 `docs/evidence/2026-12-10-p10-numeric-tolerance-gap.md` §五 |
| P11 | 三类分析样例端到端 R1 | N20 | M | ✅ **2026-12-13 真窗口收口**（`docs/evidence/2026-12-13-p11-three-samples.md`）：`analysis-samples-notebook-channel.spec.ts` **1 passed (56.3s)**，三样例都由**应用自己的内核**跑出——描述统计 `rows=150 / setosa mean=1.462 / sd=0.1737`、差异表达 `significant=27/30 / top=worst perimeter / log2=0.7003`、生存分析 `chi2=10.3267 / p=0.00131 / c-index=0.6371 (n=227)`；重跑逐字节相同（2090 B）；判级 `R2 gaps=no-third-party-attestation`；包 `carries environment.json: true` |
| ~~P12~~ | ✅ **2026-12-08 已验收**：`citation-graph.spec.ts` 26.8s 真窗口走完双向展开 → 重定中心 → 回原记录 | N21 | L |
| P13 | 图像生成与编辑（落工件版本、可对比回退） | N22 | L | ✅ **判据已满足**（拆 P13a 对比+回退 20.0s / P13b 真窗口生成 `/images/generations` 被调用 2 次，见两行） |
| P13a | ✅ **对比 + 回退有读数**：回退 `artifact-version-restore.spec.ts` 20.0s（v1→v2→恢复到 v3，checksum 与 v1 同）；对比补上图片分支（原先对 PNG 走行 diff，两张相同的图也报"全变了"），单测 2 例 + 9 语言词条。见 `docs/evidence/2026-12-08-p13-image-compare-and-generation-reachability.md` | N22 | M | 图片对比只有单测，真窗口等 P13b |
| P13b | ✅ **真窗口读数已取**（2026-12-08）：`e2e/certification/builtin-agent-image-generation.spec.ts` 在真 Electron 窗口里跑到 **`/images/generations` 被调用 2 次**（`prompt="Draw a clean bar chart of the two groups." n=1 response_format=b64_json`），模型收到的工具列表含 `generate_image`，两个回合各自把工件写进本轮。49.8s passed。读数成立的前提是**先 `npm run build:e2e`** —— 前两次红都是因为 `out/main` 是接线前的旧包（18:25 构建），这条已写进证据与 spec 注释 | N22 | L | 完成 |
| ~~P14~~ | ✅ **2026-12-08 实机**：`otlp-collector-spans.spec.ts` 45.1s —— spec 内的 `node:http` collector 收到 1 次 `POST /v1/traces`，3 个 span（`acp.turn` / `gen_ai.chat` / `tool.fetch`）**同一 traceId**，usage 属性 input=1200 output=340。首轮只到 `acp.turn` 的原因是假后端不报工具/用量，补 fixture seam 后到齐。见 `docs/evidence/2026-12-08-p14-otlp-collector-spans.md` | N23 | M | 已满足（未接真 Jaeger/Tempo，未覆盖重试/flush） |
| P15 | 会话虚拟化 + 预览懒加载 | N24 | M | **2026-12-09 复测**（`docs/evidence/2026-12-09-p15-remeasure.md`）：闭包字节 17,665,205 ≤ 17,784,106（`--check` exit 0，余量 118,901 B）、`smoothness.spec.ts` 1 passed（滚动最长 0 ms / p50 18 ms、重会话 IPC p95 1 ms）；**chunk 求值 ≤350 ms 这格今天不可判**（load 7.6–14，读 800–1404 ms(warm)，基线 305 ms@load 2.3），待安静窗口。**2026-12-16 已补齐**：load 2.13 下四对 warm=282/288/288/290 ms（max 290 ≤350），见 `docs/evidence/2026-12-16-p15-chunk-eval-quiet-window.md` → 三项判据全满足。原判据：**启动闭包字节单向下降**（渲染进程闭包 + 主进程可触达字节，`scripts/perf/startup-closure.mjs`，CI 守卫）、**主进程 chunk 求值 ≤350 ms**（隔离 A/B，逐对交替）、**长任务数与 DOM 节点上限**（替代 55fps）；原定「首次可交互 −30%」与「滚动 ≥55fps」本机不可测，2026-12-06 改判（见 `docs/evidence/2026-12-05-p15-startup-baseline.md`） |
| P16 | K8s / HF Jobs / Ray 三后端 | N25 | L | 各一个真作业跑完并回取产物 |
| P16-ray | ✅ **Ray 原语 + 真作业**：`compute/ray-runner.ts`（submit/status/logs/await + 六种失败原因）；ray 2.61.0 装进隔离 env、本机集群起得来（Ray 2.61 需 token，实测踩到）；真读数 `job=raysubmit_PFsiArUzph2kFpcE status=succeeded rows=150`（15.6s），产物按绝对路径读回。单测 8 例。见 `docs/evidence/2026-12-08-p16-ray-real-job.md` | N25 | M | 原语完成，未接调度 |
| P16-wire | ✅ **Ray 接进调度路径**（2026-12-08）：`ExternalComputeKind` 增 `ray`、sanitize/设置面板/调度器四处一致承认「Ray 不存凭据」（CLI 读自己的 token），`runRayJob` 走 `--working-dir` 提交。真集群读数 `status=success exit=0 artifact=yes marker=ps-ray-dispatch`（25.5s；集群侧 `raysubmit_yt3bfkrmxBB9snLf SUCCEEDED driver_exit_code=0`），该用例的 SSH runner 是抛错替身 ⇒ 确实走 Ray 分支。途中修掉两个自家缺陷：阻塞式 submit（改 `--no-wait`）、状态解析大小写敏感（成功作业被报失败）。见 `docs/evidence/2026-12-08-p16-ray-wired.md` | N25 | M | 设置面板真窗口读数已取（`e2e/certification/external-compute-ray-panel.spec.ts`：从面板加一条 Ray 端点并回读存储，29.0s passed，`credentialId:""`、凭据字段 0 个）；K8s 与 HF Jobs 仍为 0 |
| ~~P17~~ | ✅ **2026-12-08 真窗口读数已取**：`notebook-memory-pressure.spec.ts` 1.3m —— 受控 seam（`PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE=warn`）→ 主进程拒跑 → 对话框等读者 → 点头后同一格真跑出结果；平台读数本身由 `src/main/notebook/memory-pressure.test.ts` 用注入读数覆盖。见 `docs/evidence/2026-12-08-remaining-p-audit.md`。原判据：超阈值显式告警 + 确认，有实机读数 |
| P18 | 中文临床模板 v1（方案 / 伦理 / 统计分析计划 / 病例系列） | N28 | M | **判据已满足（方案一份）**：真模型 `deepseek-chat` 真窗口成稿 —— 四章 `4/16`、整份 16 章 `/9629 B`、模板 66 处占位全保留（`profile=full` 从持久化会话读出）。余项见 §6「P18-余」：伦理/统计分析计划/病例系列三份只有离线结构校验；「整份」那条用例高负载下偶发不落文件。见 `docs/evidence/2026-12-13-p18-real-model-draft.md` |
| P19 | 三公共 benchmark 子集真跑（原始日志入库） | N29 | M | 可复跑脚本 + 原始日志 + 诚实标注（自跑，非官方排名） |
| ~~P19~~ | ✅ **2026-12-08 三集真跑**：CMB-Exam 中文临床 30 题三轮 28/26/27（86.7–93.3%）；PubMedQA 30 题（按标签各 10，故意加难）17/30=56.7%（yes 10/10、maybe 2/10）；MMLU college_biology 30 题 29/30=96.7%。每集日志逐条含请求体/响应体原文、`--score-from` 离线可复算、题集与规则进 `benchmarks/`（含哈希）。见 `docs/evidence/2026-12-08-p19-p21-cmb-baseline.md` | N29 | M | 已满足（自跑，非官方排名，注已写在同页） |
| P21 | 中文临床 benchmark 公开（脱敏数据 + 判分脚本 + 基线分） | N31 | L | 第三方按说明复跑出同一基线分 |
| P21-part | ⚠️ **题集+判分+说明+对外口径已落**：`benchmarks/cmb-exam-test-choice-30.jsonl`（sha256 f2aa69d…）+ 运行器 + README + 三次原始日志。**「同一基线分」这个说法被自己的读数推翻**（temp=0 仍 86.7–93.3%）⇒ README 现在写的是**三次各自的分数与日志**（28/30 93.3% / 26/30 86.7% / 27/30 90.0%），并逐条标注「自跑，非官方排名」「PubMedQA 按标签分层、不可与公开精度比较」。**对外口径已改完**（不是待改）。剩下的只有第三方真跑过一遍。见 `benchmarks/README.md` 与 `docs/evidence/2026-12-08-p19-p21-cmb-baseline.md` 第四节 | N31 | M | 剩第三方按说明复跑、给出与 README 同一区间内的读数 |
| P20 | 离线安装包 + 内网升级（签名校验 + 回滚） | N30 | L | 断网机器装得上、升得动、坏包被拒 |
| P20a | ✅ **坏包被拒有读数**（26.7s）：清单钉错 sha256、线上发真字节 → `state=error reason=integrity`、无 `ready`、`Open installer` 不存在、**目标文件与 `.part` 都不存在**、日志 `failures=1`。顺手把"无法确定原因"改成完整性专属句子（新增 `UpdateFailureReason='integrity'`，9 语言，因果链识别 `DownloadChecksumError`）。同文件 3 passed (1.6m)。见 `docs/evidence/2026-12-08-p20-corrupt-package-refused.md` | N30 | M | 已满足（第三项） |
| P20b | ⚠️ **「升得动」✅ 双架构**（2026-12-10）：x64 与 arm64 各一条真读数，起点都是 `gh release download v3.1.1` 的发布包、终点都是镜像 feed 的 3.2.0（`downloadedBytes` 与 `latest-mac.yml` 的 zip `size` 逐字节相等；`on disk now 3.2.0`、`Gatekeeper accepted`、`data=userData:kept storage:kept`）。x64 由发布流水线自动派发，arm64 是手动 `workflow_dispatch` 补跑（首发那趟被 GitHub 15 分钟排队上限取消，`steps:[]`）。**断网安装仍 ⚠️**：断网首启成立，但无票据 `.app` 被判 accepted 是 syspolicyd 缓存，不能归因于票据。见 `docs/evidence/2026-12-10-p20b-in-place-upgrade-3.1.1-to-3.2.0.md` | N30 | L | 剩断网安装那一格 |
| P22 | 全链路验收（断网安装 → 真实课题 → 签名包 → 第三方校验 → R1 还原） | N32 | M | **本机段 2026-12-14 有读数**（`docs/evidence/2026-12-13-p22-acceptance-local.md` + `2026-12-14-p22-acceptance-s3-s5.md`）：镜像 zip 逐字节对 feed、codesign+notarized、断网等效首启进首次设置、打包版真课题 15m44s（km.png 72801 B / log-rank 10.3267 p=0.001311 / 中位 270 vs 426 天）、exportPackage 83532 B、干净环境零依赖校验 ok true 8 项 intact、另一解释器复算数字逐位相等（图不逐字节同，CJK 字体缺口）。**R1 重放 2026-12-14 已实机点通**（导入 p22-real.science → 文件→km.png→溯源→重放→运行重放：`复现：所有可比对的产物逐字节一致`、`环境指纹相同`、`notebook:python 退出码 0 · 40727 ms`、`km.png 一致`，见 `docs/evidence/2026-12-14-p22-r1-replay.md`）；**断网+录像 2026-12-15 补**（`docs/evidence/2026-12-15-p22-offline-and-recording.md`）：sandbox-exec `(deny network*)` 内核级封网（curl 对比 000/200，回环仍通）下新数据根首启进向导、运行时 `INSTALLED · 3 / AVAILABLE · 4`；三段 mp4 存 `docs/evidence/media/`（01 断网向导 12.8s / 02 断网装 Codex 无反馈 47.2s / 03 界面重放 R1 39.4s）。**仍缺**：整机真断网、录像无时间戳叠加、断网下点 App-managed 安装 66ms 返回后界面 48s 零反馈（缺口，已立案） |
| P23 | 能力台账（已验收 / 未验收 / 已知边界，含「未达」如实标注） | N33 | S | 台账逐条可指向证据文件 |
| P24 | 认证证据制度化：每个 3.2.x 都落 `docs/evidence/`，发版清单加「feed 指针已切」 | N34 | S | 清单落 `docs/release-checklist.md`（17 条，可勾选），缺项即不发；feed 判据由 `scripts/check-feed-pointer.sh` 执行 |

## 2. 波次与版本（3.2.x，每波末版附证据）

| 波 | 起止 | 版本 | 主题 | 项 | 认证 |
| --- | --- | --- | --- | --- | --- |
| A | 12-02 → 12-13 | **3.2.0** | 可用性收口（先能用，再谈能力） | P1 P2 P3 P4 P24 | 必须 |
| B | 12-14 → 12-27 | **3.2.1** | 记录可验证收口 | P5 P6 P7 P8 P9 P10 P11（＋ N35 限制收窄复核） | 必须 |
| C | 12-28 → 01-10 | **3.2.2** | 工作台面 | P12 P13 P14 P15 | 必须 |
| D | 01-11 → 01-31 | **3.2.3** | 宽度与临床 | P16 P17 P18 P19 | 必须 |
| E | 02-01 → 02-21 | **3.2.4** | 对外交付物（名义 3.0 的真正补足） | P20 P21 P22 P23 | 必须 |

> **B 波已收口（3.2.1）**：tag `239021bef`，Release `2026-12-15T23:19:27Z`，17 资产，macOS 两条签名+公证+staple 均 success，
> feed 于 2026-12-16 08:12 指向 3.2.1；记录见 `docs/evidence/2026-12-16-v3-2-1-release.md`。
> Windows 闸门前置修复 `8a24066d2`（合并转写读数等流结束）；限制表 12 条 ⚠️（9 未变 · 3 收窄；N24 12-16 取齐读数后移出）。
> **C 波（3.2.2）已开工**：P12/P13/P14 判据此前已满足，P15 的最后一格「chunk 求值 ≤350 ms」12-16 读到 282–290 ms @ load 2.13 → 四项判据齐，待 3.2.2 版本号与复核块。
> **3.2.3 修复累积版已发布（2026-12-22）**：tag `ce575c1d4`，Release `2026-12-21T19:19:29Z`，17 资产，macOS 两条签名+公证+staple 均 success（`TeamIdentifier=UGQZPJ74DF`），feed 于 2026-12-22 18:42 指向 3.2.3；记录见 `docs/evidence/2026-12-22-v3.2.3-release.md`。本版为 3.2.2 后修复累积（workspace chrome 五修、项目切换有界池、PureBio 笔记本/RDKit 化学桥/已装运行时更新、N28 与 9 MB 超时），不改变 D 波（P16–P19）未开工。tag 后 main 的 UI 极简重构（`416556e2b` 起）属下一版。
> **D 波（P16–P19）已收口（2026-12-22）**：P17/P19 此前已验收；P16 按 P16-余 最低判据完成（Ray 真集群 12-08 + Kubernetes kind 真集群 12-22：调度 `status=success exit=0 artifact=true marker=ps-k8s-dispatch`、面板真窗口 17.3s；HF Jobs 仍缺 token/套餐未做，N25 保持 ⚠️ partial）；P18 四份模板整份成稿齐，协议整份 3 次安静对照 2 成 1 败（1.2m / 超时 9.7m / 1.5m），已按判据改为轮询 540 s + 单次重试并实测 attempt1 超时 → attempt2 通过（1 flaky，`bytes=8970 chars=3970 h2=16 placeholders=66/66`），N28 保持 ⚠️ partial（判定已定性）；记录见 `docs/evidence/2026-12-22-p16-k8s-backend.md` 与 `docs/evidence/2026-12-22-d-wave-closure.md`。

波内 patch 不发认证。波 A 未收口前不开波 B 的实现（同一批文件不双改）。

## 3. 发版红线（每版必查，含本轮新增两条）

1. CHANGELOG / `package.json`(+lock) / 双语 README 横幅逐字节一致（`node scripts/check-readme-sync.mjs`）；
2. `main` 与 tag 同一次 push；tag 上的 Verify 红就移到修好的提交重推（无 Release 页的 tag 可 `-f` 移动）；
3. macOS：Developer ID 签名 + 公证 + staple，证据只读公证作业自己的日志（`status=Accepted`、`The staple and validate action worked!`）；
4. **镜像 feed：发版后必须回读 `feed/latest*.yml` 的版本号 = 新版本**（此前一直停在 3.0.0，客户端因此收不到更新）；
5. 发布完成判据是资产：`gh api repos/<o>/<r>/releases/tags/v<x>` 的 `draft=false` + 四平台资产 + `SHA256SUMS.txt` 与认证记录逐条相等；
6. CI 只认当前 HEAD 的整条 run，不许重跑单个 job（`cancelled` 且 `steps=0` 的作业除外，它一步没跑、无产物）；
7. 有 Release 页的 tag 永不删除；
8. 每项交付附 `docs/evidence/` 记录（命令 + 输出 + 读数）。

## 3.5 进度快照（2026-12-10，执行器；只记本机/CI 现取到的）

**3.2.0 发布后核验（波 A 收尾）**：页 `Latest`（`publishedAt 2026-12-09T20:42:33Z`）、**17 资产**、
`RELEASE-CERTIFICATION.json` 的 `sourceSha = 0a3f6447…` 与 `v3.2.0^{commit}` 逐字符相同、
`SHA256SUMS.txt` 8 条**逐条**等于 GitHub 自己算的 asset `digest`、`version.json` 5 条与摘要一致，
**镜像 feed 已翻**（`latest-mac.yml` → `version: 3.2.0`，两个 mac zip 在）。见
`docs/evidence/2026-12-09-wave-a.md` §六。

**P20b「升得动」双架构读数**（2026-12-10）：x64 与 arm64 各一条，起点 `gh release download v3.1.1`
（x64 312,692,404 B），终点都是镜像 feed 的 3.2.0（`downloadedBytes` x64 313,372,841 / arm64 296,870,891，
与 `latest-mac.yml` 的 zip `size` 逐字节相等），`on disk now: 3.2.0 (was 3.1.1)`、`relaunched 3.2.0`、
`Gatekeeper: accepted`、`data=userData:kept storage:kept`。x64 是发布流水线自动派发；arm64 首发那趟
`steps:[]` 在 15 分 01 秒被排队上限取消（runner 从未分配），手动补跑 run `48447217225` success（20 分 05 秒）。
**断网安装那一格仍是 ⚠️**（无票据 `.app` 被判 accepted 属 syspolicyd 缓存，不能归因于票据）。见
`docs/evidence/2026-12-10-p20b-in-place-upgrade-3.1.1-to-3.2.0.md`。

**N9 的「按模型用量」（波 A 的可用性面）**：模型名随 token 一起落进消息（`AcpTurnTokenUsage` 增可选
`provider/model`，`runtime-composition` 传 `{provider:'builtin', model}`），设置页新增按模型表（9 语言）；
不报模型名的后端进「未记录」计数，不造叫 unknown 的假模型行。真窗口
`builtin-agent-usage.spec.ts` **1 passed (11.9s)**：popover `Input 1,234 / Output 56 / Total 1,290`、
持久化 `[{model:'probe-model',provider:'builtin'}]`、面板行 `probe-model 1 1,234 0 56 1,290`。

**撤销措辞的假事实**：工具行原先印 `removed (it did not exist before turn N)`，那个 N 是**写入那一 run 内的
模型步序号**（每个用户轮从 1 重数），而 checkpoint 存储是会话级的 ⇒ 在跨轮撤销（spec 第 7 轮写、第 9 轮撤）
时读成「会话第 1 轮之前不存在」。改为不带编号的句子并删掉 `CheckpointEntry.turn`（无读者）；
真窗口 `builtin-agent-tool-turn.spec.ts` **1 passed (33.0s)**。见 `docs/evidence/2026-12-10-undo-turn-number.md`。

**一条被 CI 抓到的时区依赖**：`Windows Full Test` 分片 2/8 与 `Nightly` 的 Verify（ubuntu）都红在
`token-usage-analytics.test.ts > respects the selected period`（`expected [] to deeply equal ['model-a']`）——
夹把 `now` 钉在 `10 × 86_400_000`（= 00:00 UTC），UTC runner 上 `now - 1s` 落到前一个本地日。本机
`TZ=UTC` 复现同一条；夹改本地正午锚点后 **TZ=UTC 5 passed / 本地 5 passed**，`03b41a0fc` 的
`Windows Full Test` **8/8 success**、`Nightly` 的 `Verify` **success**。

## 3.5 进度快照（2026-12-08 第三批，只记已逐条核对过的）

**P18 真实模型成稿 ✅（范围写明：前四章）**：内置运行时此前 `owner=0`，技能名/正文/模板三样都进不去；
接通后连续两轮真 DeepSeek 真窗口 `1 passed`（1.3m / 57.6s），四个章标题为模板原话、`placeholders=3~4`。
整份 16 章受回合预算限制，记已知限制不计达成。**P16 面板 ✅**（29.0s / 10.4s，凭据字段 0）。
**P20b 篡改包 ✅ 两层**（应用层 `codesign/spctl` exit 1；映像层改 1 字节 `hdiutil attach` exit 1），
并量出**票据 stapled 在 dmg 上、`.app` 本身没有**——只覆盖"从 dmg 装"，不覆盖"把 .app 拷到离线机"。
见 `docs/evidence/2026-12-08-p18-builtin-skill-wired.md`、`2026-12-08-p20b-signed-artifact-tamper.md`。

## 3.5 进度快照（2026-12-08 第二批，只记已逐条核对过的）

波 A/B：**P5 ✅ P8 ✅ P9 ✅ P10 ✅** 由真窗口认证 spec 复跑通过（P8 的红是 spec 读点错，已修：
`docs/evidence/2026-12-08-p8-lock-import-closed.md`）。**P12 ✅ 已验收**（`citation-graph.spec.ts`
26.8s：双向展开、重定中心、回原记录 —— 原"未开工"判定作废，机制早在）。**P16 配对 ✅ 已验收**
（`remote-pairing.spec.ts` 21.9s；先红只因 44100 被另一 checkout 的 dev 实例占用，spec 改为向 OS
要空闲端口）。**P11 三类样例 ✅ 实机读数 + 判级 R1**（三条真数、重跑逐字节一致；修掉捕获自锁与"模块当包"两处后
`grade=R1 / lock gaps=(none)`，只剩 R2 的 `re-execution-failed` 与包不带 environment.json 的 P11-R1a）。**P16 取消 ✅ 真主机闭合**（起 status
2222 的 user-mode sshd 后 58.9s：取消到达、拒绝文案诚实、残留 0）。见
`docs/evidence/2026-12-08-p11-samples-real-channel.md`、`docs/evidence/2026-12-08-p16-live-cancel.md`。

## 3.5（历史）进度快照（2026-12-08 第一批）

波 A：P3 ✅ 已验收（真窗口 1 passed，行写工具名 + Output 写原因 + 重启后仍在）、
P4 ✅ 自动化在（指针切换 + 6 小时漂移采样 + 去重 issue）、P24 ✅ 台账与清单在；
**P1 ✅ 已验收**（注册区/设置卡片/九语种/会话记 id 且路由压过开关/真窗口执行与取消链路；仅缺「给单个会话选内置」的 UX 入口，不违背判据）、**P2 已验收**（`lib/acp/stream-segments.ts`，
真窗口 medianLength=225、fragments=0、重启后一致）。

> 这两条（P2/P3）先前被我当成未做，是因为只在 `src/main` 里搜。机制的落点在
> `src/renderer/src/lib/acp/` 与 `src/main/acp/runtime-events.ts`——判断前要看这四处 + `e2e/certification/`。

## 4. 风险与降级

| 风险 | 触发 | 降级 |
| --- | --- | --- |
| 内建运行时进注册区牵动面大（`AgentFrameworkId` 有 165 处引用） | P1 工期超 | 先只读接入（会话可选），安装面下一版补；不得只存在于内部开关里 |
| 环境还原跨平台不稳 | P8 平台差异 | R1 先只承诺 macOS/Linux，Windows 标「预览」 |
| 无真实集群 | P16 | kind/minikube + 免费额度 + 本地 Ray；语义验收优先于规模 |
| benchmark 吃时间 | P19 | 限定子集（每集 25–50 题），宁少不假 |
| 与自主执行器撞文件 | 并行改动 | 同波内按目录分域，禁止同批文件双改 |

## 5. 拍板记录（2026-12-02 修订）

| # | 决策 | 结论 | 影响 |
| --- | --- | --- | --- |
| D1 | 3.0.0 的对外含义 | **名义 3.0**：版本线已切，交付集未达 | 对外文案统一改写；不再用 major 号宣称达成 |
| D2 | 剩余 24 项的去向 | 全部并入 3.2.0–3.2.4 五波 | 波次认证制度恢复，每波末版必须附证据 |
| D3 | 缺陷优先级 | 先修「转录不可用」再修「能力缺口」 | P1–P4 排在所有能力项之前 |
| D4 | 内建运行时的产品位 | 与外部后端并列的**一等运行时**（不是隐藏开关） | 必须出现在运行时列表与会话选择里 |
| D5 | 镜像指针「5 分钟内切」 | 改为「预算 90 分钟 + 漂移告警」 | 30 分钟 sync cron + 2.35 GB 传输，实测 38.5 分钟；车道 `mirror-feed-check.yml`，判据仍由 `scripts/check-feed-pointer.sh` 给 |

---

## 6. 已立案的余项（做完仍不算完的，写在这里而不是留在汇报里）

| # | 余项 | 为什么现在没做 | 下一步判据 |
| --- | --- | --- | --- |
| ~~P11-余~~ | ✅ **2026-12-13 收口**：分析样例现在走**应用自己的** notebook 通道 —— 真窗口注册 staged 环境 → 启用 → `notebook.bindRuntime` → `notebook.execute` 跑每个 `analysis.py` → 回读产出 → agent 回合用 notebook MCP 挂成 Artifact Version → 应用判级 → 导出 full 包回读。读数 `1 passed (56.3s)`：三样本数字与脚本基线逐项相等、重跑 2090 B 逐字节相同、判级 `R2`（`gaps=no-third-party-attestation`）、包 `carries environment.json: true`。见 `docs/evidence/2026-12-13-p11-three-samples.md` | 剩下的 R3 需要第三方存证，设计上没有通路；本趟包 `notes=reproduction-outputs-unavailable`（导出时机，与判级无关） | 已满足（P11 判据「三类各一条真读数」） |
| P12 | ~~交互式引文图~~ | **已验收 2026-12-08**：`citation-graph.spec.ts` 26.8s 真窗口走完双向展开 → 重定中心 → 回原记录 | 无（判据已满足） |
| ~~P11-R1a~~ | ✅ **已修 2026-12-08**：`owner.ts` 转发 `readEnvironment` + `ipc.ts` 从最近工件版本的 provenance 建锁；实机 `package carries environment.json: true`（4081→7845 字节） | 无 | 已满足 |
| ~~P11-R2~~ | ✅ **2026-12-10 按建议修**：检查侧用记录自带 `content_type` 推比对声明（文本类 → `mode:'text'`，二进制/数值不推）；显式声明仍优先。`reproducibility-service.test.ts` 22 passed（新增「文本自动声明」「PNG 不造比对」两条）。**仍未解**：数值容差须作者声明 | 无（文本类已满足；数值类按设计不推） | 已满足（文本类） |
| ~~P11-R2a~~ | ✅ **2026-12-11 收口**：production 侧补上 `readReproductionOutputs`（owner + 组合根），复现检查读到并核过摘要的文件落一份副本（`reproduction/<versionId>/…` + `check.json`），full 包携带；真窗口 `artifact-numeric-tolerance.spec.ts` **1 passed (11.0s，终版源码 ×2)** 第五段：包内 `reproduction/<versionId>/numeric-series.csv` 逐字节等于重跑文件、`notes` 不再含 `reproduction-outputs-unavailable`；变异（摘掉端口）⇒ 同 spec 红在该断言。见 `docs/evidence/2026-12-11-p11-r2a-package-carries-reproduction-outputs.md` | 「哪些输出算重跑证据」= 检查真的读到并核过摘要的文件；`reexecute` 自跑路径工作目录跑完即删，仍写未包含 | 已满足 |
| P16-作业 | K8s / HF Jobs / Ray 各跑一个真作业并回取产物 | 需真集群或免费额度 | 至少 kind/minikube + 本地 Ray 各一条真作业读数 |
| ~~P10-余~~ | ✅ **2026-12-11 收口**：版本页「比对声明」真入口（`exact bytes / text / numbers` + 相对/绝对容差 + 选重跑产物文件夹，九语种 11 键），声明经 `sanitizeDeclaredComparison` 过形状后进 `declaredComparison`；`artifact-numeric-tolerance.spec.ts` 真窗口 **1 passed (13.1s)**：相对 1e-6 → `within-tolerance` + `largest deviation at #3`，改成 0 → `content-mismatch`。变异（摘掉声明透传）⇒ 同 spec 红。见 `docs/evidence/2026-12-10-p10-numeric-tolerance-gap.md` §五 | 无（判据已满足；「应用自己重跑再比数值」仍是具名边界，走 `reexecute:true` 那条分支） | 已满足 |
| P18-余 | 伦理 / 统计分析计划 / 病例系列三份模板只有离线结构校验（`render_template.py --check` 四份全过），没有各自的真模型成稿读数；另有一条已观察到的**未定性不稳定**：`clinical-draft-real-model.spec.ts` 的「整份 16 章」用例在负载高时 300 秒内文件不落（同代码两次跑出两种结果，第二次单独跑 1.8 分钟过） | 先写三份各自的真模型成稿读数不是必需（模板结构已由 `--check` 保证，真模型那格证明的是「技能正文进上下文」，一份足够）；不稳定那条不做成门禁，直到安静机器上连跑 3 次全过 | 判定不稳定已定性：安静机器连跑 3 次全过则在 spec 头注释写明「可作门禁」；仍偶发则改用「轮询 + 一次重试」并把重试次数记进读数 |
| P22-余 | 断网下点「Install」（Codex）→ 选 App-managed download → IPC `settings:install-codex` 66.6 ms 返回后，界面 48 s 内零反馈（无错误、无进度、无 toast）；另：两次重放判词相同但「清单」哈希不同（2f0d9664… / ecdad4b8…）——**✅ 2026-12-15 口径已查清**：那是**本次重放自己**的环境捕获文档（`environment-manifests/<sha256>.json`）的字节哈希，文档含 `capturedAt` ⇒ 隔时重放必不同；判词比的是归一化环境摘要（两次重放同为 `1b80cee2…`，文档只差顶层 `capturedAt` 一行），不是缺陷。见 `docs/verifying-a-record.md` §十 + `docs/evidence/2026-12-15-replay-manifest-checksum-scope.md` | 断网安装必然失败，但界面必须明说失败/进行中（这一格仍未修：要动设置页安装流 `settings-runtime-slice.ts` / `AgentPanel.tsx`，会话在制路径） | 缺口判定：安装源走不通时给明确错误文案（可截图取证）；~~查清「清单」哈希口径后写进 `docs/verifying-a-record.md`~~ ✅ 已落 §十 |
| N35-余 | **3.2.1 必须把 N35 的已知限制复核改成 `narrowed`**。3.2.0 那条（`verdict: unchanged`，正文「化学工具只有 MCP 这一条通路，且没有界面开关」）在 3.2.0 发布时是真话，按「补记不回填」的规矩**没有回改**；界面开关已随 3.2.0 之后的提交落地（`053fbb919`，真窗口 `tools-switch.spec.ts` 1 passed：关掉那支路由清单无 `purescience_chemistry`、打开那支有），所以 3.2.1 的复核行不能继续写 `unchanged`，也不能写 `fixed`（HTTP 传输仍只有 parity 证据、开关粒度仍是整机）。见 `docs/evidence/2026-12-12-chemistry-tools-switch.md` | 不改 json 是刻意的：`reviewedAt` 是「上一次复核在哪个版本」，提前改成 3.2.1 等于替还没发生的复核签字 | 3.2.1 发版时 `docs/known-limitations.json` 的 N35 行改成：`limitation` =「化学工具只有 MCP 这一条通路，HTTP 传输只到 parity 级证据；开关粒度是整机（没有按项目/按会话关）」、`verdict` = `narrowed`、`reviewedAt` = `3.2.1`、`note` 记「3.2.1 起有界面开关（设置 → 工具），关掉即不给新会话挂服务器」，`evidence` 补 `path:docs/evidence/2026-12-12-chemistry-tools-switch.md`；判据是 `node scripts/ci/known-limitations.mjs --version 3.2.1` 退出码 0，且 CHANGELOG 的「已知限制复核」块与 json 逐条相同。**这条不会漏**：N35 在台账里仍是 `partial`，`known-limitations.mjs` 对每个非 verified 条目都要求本版复核行，`reviewedAt` 不等于发布版本会直接报 `re-review it for this release` |

---

## 附录：原排期要点（2026-11-28，保留备查，不再具约束力）

- 起点 v2.33.11（2026-11-26），原定终点 3.0.0（2027-02-26）；2 周一个波次，每波末版为认证版。
- 原 34 项任务 N1–N34，分 W0–W6 七波：W0 基线、W1 自研 Agent MVP、W2 记录签名、W3 复现分级、W4 工作台面、W5 宽度与临床、W6 对外收口。
- 原验收口径「断网机器全新安装 → 新会话 → 让 Agent 读 CSV、写脚本、跑出图；全程零 node/npm」仍然有效，并入 P1/P22。
- 原「60 天校验点（2027-01-29 应有五个认证版）」作废；原风险表由 §4 取代。
- 原拍板 D1「3.0.0 作为对外大版本」已由本轮 D1 修正为「名义 3.0」。
