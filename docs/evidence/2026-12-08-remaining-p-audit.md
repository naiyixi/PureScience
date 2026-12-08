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

## 还没复跑的（不要读成已做，也不要读成未做）

P6 审计一页纸、P7 公钥公开用法、P11 三类样例 R1、P12 引文图、P13 图像生成 UI 面、P14 OTLP、
P16 K8s/HF/Ray、P19 benchmark 子集、P20 离线安装包、P21 中文临床 benchmark、P22 全链路验收。

其中 P12 有 `citation-graph.spec.ts`、P11 有 `analysis-samples-notebook-channel.spec.ts`、P16 有
`remote-pairing.spec.ts` / `remote-job-cancel.spec.ts`——下一轮直接跑这几份即可定论。
