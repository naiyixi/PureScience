# P18 收口（第二格）：三份剩余临床模板各取一次真模型成稿读数（2026-12-15）

## 一 缺口

2026-12-13 的真模型读数只覆盖了 `templates/01-protocol.md`（研究方案）。伦理审查送审材料、
统计分析计划、病例系列报告三份模板只有离线结构校验（`render_template.py --check`）——
「真模型读技能正文并按这份模板起草」只在一份骨架上被证明过。

本轮把这格补上：同一支 spec（`e2e/certification/clinical-draft-real-model.spec.ts`）新增三条用例，
每份模板一次真窗口、真 DeepSeek 请求，**问的是那份模板自己的前四章**，断言章标题是那份模板的原话、
占位符是那份模板前四章里的原样 token。

## 二 交付（只改 spec 一个文件）

| 改动 | 说明 |
| --- | --- |
| `OTHER_TEMPLATES` 三条用例（循环生成） | `02-ethics-submission.md` / `03-statistical-analysis-plan.md` / `04-case-series.md`，每条提示词点名文件与模板名，要求前四章 |
| `collectMarkdownText` + `readProduced` | 真模型在 `full` 档下有时把成稿写进工作区文件、回复里只给摘要（04 实测就是这样）；读数取「会话正文 ∪ 每个会话 `cwd` 下的 `.md`」，`cwd` 由 `sessions.loadAll()` 读出 |
| 占位符正则 | 改为 `\{\{\??(?:var\|cite):[^}]+\}\}`，把可选占位 `{{?var:…}}` 也算进去（旧正则漏了它）；匹配集限定在该模板**前四章**的占位符 |
| 章标题归一 | `二、摘要` → `摘要`（2 个字）。长度门槛从 `> 2` 改为 `>= 2`，否则 `摘要`/`引言` 两个真标题会被滤掉 |
| 轮询条件 | 不再等「正文长度」，改为等**四章标题都出现**（真模型先回 ~250 字的开场白，长度轮询会提前返回） |

## 三 读数（本机现取，`deepseek-chat`，真窗口）

```
$ set -a; . ~/.hermes/.env; set +a
$ npx playwright test e2e/certification/clinical-draft-real-model.spec.ts -g "first four chapters" --workers=1 --reporter=line
[p18-real] 02-ethics-submission: chars=2174 chapters=一、申请基本信息 | 二、研究者与机构信息 | 三、研究背景与目的 | 四、研究设计与方法
[p18-real] 02-ethics-submission: placeholders=47 own-in-first-four=21/21
[p18-real] 03-statistical-analysis-plan: chars=2419 chapters=一、文件信息与修订记录 | 二、研究概述 | 三、分析人群 | 四、主要终点与估计目标
[p18-real] 03-statistical-analysis-plan: placeholders=46 own-in-first-four=24/24
[p18-real] 04-case-series: chars=2268 chapters=一、标题与关键词 | 二、摘要 | 三、引言 | 四、病例资料
[p18-real] 04-case-series: placeholders=46 own-in-first-four=20/20
  3 passed (1.4m)
```

三条用例的判据（不是「有回复」就算）：

1. 章标题前四条与模板 `## ` 逐条相等（归一后比较：去序号、标点、空白）；
2. 该模板前四章里的占位符 token 原样命中 > 0（本轮三条都是全中：21/21、24/24、20/20）；
3. 没有 key 时三条 skip 并打印原因 —— 不拿 stub 冒充真模型。

## 四 两次假红与定因（留给后来者）

| 现象 | 定因 | 修法 |
| --- | --- | --- |
| 02 / 04 首跑只有 259 / 271 字、零章标题 | 长度轮询 >250 字提前返回，真模型的开场白已经超过 250 字 | 轮询改判「四章标题都出现」 |
| 03 首跑读到 4 章但 own-in-first-four=0/24 | 模型收到的提示只说「保留该章出现的占位符」，它把占位符改写了 | 提示词点名 `{{var:…}} / {{?var:…}} / {{cite:…}}` 逐字原样保留；复跑 24/24 |
| 04 首跑 300 秒超时只读到 2 个标题 | 模型把成稿写进工作区文件、正文只做摘要；且 `> 2` 字门槛滤掉了 `摘要`/`引言` | 读数合并会话 `cwd` 下的 `.md`；门槛改 `>= 2` |

## 五 边界与具名未办

1. **仍只验四章**，不是整份：伦理 12 章、统计计划 14 章、病例系列 12 章全文没有各自的真模型成稿读数。
2. **模型只有 `deepseek-chat`**；换模型要另取读数。
3. **2026-12-13 记的那条不稳定仍在**：整份 16 章那条用例在高负载下偶发 300 秒不落文件，本轮未动、未定性。
4. 三条用例依赖 `DEEPSEEK_API_KEY`，无 key 时 skip，因此**不在 CI 车道上**；CI 只跑离线结构校验。
5. `chars=` 是「会话正文 + 工作区 `.md`」的合并长度，不是单个文件的字节数；未单独记哪一份落在文件里。
6. 只覆盖 macOS 本机真窗口；Windows 车道不跑这组读数。
7. N28 台账仍为 `partial`：上面 1、3 是剩下的两格。
