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
| P11 三类分析样例 | `analysis-samples-notebook-channel.spec.ts` | ✓ 4.8m：三条真读数 + 重跑逐字节一致；但**判级 R0**（案例包不带 environment.json）。见 `2026-12-08-p11-samples-real-channel.md` |
| P16 取消（真主机） | `remote-job-cancel.spec.ts` | ✓ 58.9s：起 user-mode sshd 后跑通，取消到达主机、拒绝文案诚实、残留作业 0。见 `2026-12-08-p16-live-cancel.md` |

## 还没复跑的（不要读成已做，也不要读成未做）

P6 审计一页纸、P7 公钥公开用法、P11-R1（案例包带上外部解释器的锁）、
P13 图像生成与两版对比（回退这半已有读数：`artifact-version-restore.spec.ts` 20.0s，
见 `2026-12-08-p13-artifact-restore-reading.md`）、P14 OTLP、
P16 作业侧（K8s/HF/Ray 各一个真作业）、P19 benchmark 子集、P20 离线安装包、
P21 中文临床 benchmark、P22 全链路验收。
