# 应用内「技能 → 成稿」链路：真窗口读数（2026-12-08）

`e2e/certification/skill-to-draft.spec.ts` · 1 passed（9.8 s）· 模型侧提供方是 E2E 夹具

## 为什么要有这一格

P18（中文临床文档模板 v1）到 12-07 为止有三次读数：四份模板与离线结构校验（脚本 `--check`）、草稿
`{{cite:键}}` 在真窗口的核验入口（`draft-citation-check.spec.ts`）、成稿是模板文件本身（脚本渲染）。
三者都不经过应用内的入口：模板是脚本读的，草稿是夹具写进工件的。能力台账 N28 因此逐字写着
「应用内『技能 → 成稿』的完整链路没有真机读数」。

这一格补的就是这条链路：**在真窗口的创作器里选技能**，看它有没有真的跟着这一回合到达 agent，
再把回来的成稿打开。

## 一 交付

| 文件 | 改动 |
| --- | --- |
| `e2e/certification/skill-to-draft.spec.ts`（新） | 一条用例，五段断言：`/` 弹出 → chip → agent 收到的回合 → 成稿内容 → 条带与核验；外加一条无 chip 的对照回合 |
| `e2e/fixtures/fake-opencode.mjs` | ① 新行为 `Draft a protocol from the clinical skill.`：把**技能自带的模板文件**（`resources/skills/zh-clinical-documents/templates/01-protocol.md`）原样写成 `protocol-draft.md` 工件；② 每个 prompt 多写一行 `turn -> <session>: skills=<…> tail=<…>` |

为什么要加那行 `turn ->`：应用发给 agent 的提示**以「应答语言」硬要求开头**，夹具原有的
`session.prompt …${prompt.slice(0,90)}` 在 90 字符处就截断了，技能那一行永远落在截断之后 ——
第一次跑这条用例时，断言读到的就是 reviewer 会话的最后一条提示（`Your previous turn ended without
calling submit_findings`），失败在断言上，而不是产品上。改成结构化一行：技能名与请求文本尾巴并列，
「没有技能」（`(none)`）也写出来 —— 「没有这一行」与「这一回合没有技能」不能长得一样。

## 二 现取读数（同一趟，`PLAYWRIGHT_EXIT=0`）

```
[skill-to-draft] popup option: 中文临床文档模板 Featured  Drafts editable Chinese clinical documents —
  study protocol, ethics submission, statistical analysis plan, case series — from structural templates
  whose fields and citations are explicit placeholders, and checks their structure offline. Blank scaffolds
  only: no patient data, no clinical judgement, every output needs qualified review.

[skill-to-draft] skill turn: 2026-12-07T22:08:25.216Z pid=57380 turn -> e2e-session-1:
  skills=zh-clinical-documents tail=Draft a protocol from the clinical skill. /中文临床文档模板

[skill-to-draft] headings rendered in preview: 16 (template has 16)

[skill-to-draft] plain turn: 2026-12-07T22:08:26.149Z pid=57380 turn -> e2e-session-1:
  skills=(none) tail=Rich markdown fixture turn.

[skill-to-draft] {"chapters":16,"headingsRendered":16,"placeholders":11,"keys":6,
  "stripBefore":"11 citation placeholders · 6 keys","stripAfter":"0 linked · 6 not linked",
  "skillLineSeen":"for this task: zh-clinical-documents"}
```

| 判据 | 读数 |
| --- | --- |
| 创作器 `/` 弹出里的条目 | **中文临床文档模板** + `Featured` 徽标 + 技能自己的 description（不是空列表、也不是只有英文名） |
| 选中后的节点 | 一个 `[data-skill-id="zh-clinical-documents"]` chip（结构化节点，不是 `/中文临床文档模板` 文本） |
| 该回合到达 agent 的提示 | `Use the following skill(s) for this task: zh-clinical-documents.` —— 从 agent 自己的记录里读的，不是从界面猜的 |
| 同一用例的对照回合（无 chip） | `skills=(none)` —— 有 chip 的回合带技能名，无 chip 的回合不带，因果落在 chip 上 |
| 成稿章节 | 预览里 **16** 个 `h2`，与磁盘上模板的 `^## ` 计数（16）相等 |
| 成稿里的占位 | `{{var:研究题目}}`、`{{cite:背景-综述}}` 原样在屏幕上；草稿首行的免责句 `草稿 — 不可用于临床决策…` 也在 |
| 条带（核验前） | `11 citation placeholders · 6 keys` —— 与磁盘模板的正则计数（11 处、6 键）相等 |
| 条带（按一下核验后） | `0 linked · 6 not linked`，6 行逐键列出 —— 空文献库下模板的键一个都不会被当作已挂上 |

用例自己也守住了前提：模板的章节数、占位数、键数三项（16 / 11 / 6）在跑之前先 `expect` 一遍，
模板哪天变了，这条用例按名字红，而不是悄悄把断言换成别的数字。

## 三 门禁

| 项 | 读数 |
| --- | --- |
| `npx playwright test e2e/certification/skill-to-draft.spec.ts` | **1 passed (9.8 s)** |
| `npx playwright test e2e/certification/draft-citation-check.spec.ts`（夹具改动回归） | **1 passed (8.9 s)**，条带读数与上一轮逐字相同（3/2 → 1 linked · 1 not linked） |
| `vitest run scripts/ci`（台账 / 已知限制复核门 / 发布工作流） | 见本轮汇报 |

## 四 边界（具名）

1. **模型是夹具**。这条用例证明的是「应用把选中的技能交给了 agent，并把回来的成稿落成工件」；
   「真实模型读了技能正文、按 16 章写出中文方案」**不在**这条读数里 —— 那需要一次真 key 的请求（与 N7 同一类缺口）。
2. **成稿是「模板原样」**，不是模型填过的稿：夹具把模板文件写进工件，所以章节与占位是技能自带的字节；
   填字段那一步仍是作者的工作（`--strict` 会逐个报未填字段，见 12-07 的证据档）。
3. **只跑过 macOS 真窗口**；Windows 车道的 P0 会跑 `e2e/certification`，读数看 CI。
4. `turn ->` 行是本轮为读数新加的仪器；它只多写一行日志，不改夹具的任何应答行为。
