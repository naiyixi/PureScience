# 中文临床文档模板 v1 —— 空白骨架与离线结构校验

本单元交付的是一个**应用自带技能**（不是新 UI 面）：四份按公开框架排的中文临床文档骨架，
每处要填的字段、每条要挂的引文都是显式占位；配套一个纯 stdlib、不联网的渲染/校验脚本。

设计前提：这类文档最容易坏的方式不是写错字，而是**悄悄变空**——少一章、占位写成别的形状、
引文占位被顺手删掉，成稿照样「看起来完整」。所以骨架里不留任何取值，守卫钉的是「结构还在不在」。

提交：`feat(skills): 中文临床文档模板 v1 —— 空白骨架 + 离线结构校验`（见该笔 commit）。

---

## 一 交付物

| 路径 | 作用 |
| --- | --- |
| `resources/skills/zh-clinical-documents/SKILL.md` | 技能正文；中英双语 description（zh 不是 en 的复制）；边界单独一节 |
| `resources/skills/zh-clinical-documents/templates/01-protocol.md` | 临床研究方案骨架，SPIRIT 2013 分组，16 章 |
| `resources/skills/zh-clinical-documents/templates/02-ethics-submission.md` | 伦理送审材料骨架，常见要件，11 章 |
| `resources/skills/zh-clinical-documents/templates/03-statistical-analysis-plan.md` | 统计分析计划骨架，ICH E9(R1) 估计目标五要素逐项留位，14 章 |
| `resources/skills/zh-clinical-documents/templates/04-case-series.md` | 病例系列报告骨架，CARE 清单，12 章 |
| `resources/skills/zh-clinical-documents/templates/contract.json` | **结构契约唯一来源**：章节清单、最少引文数；脚本与测试都读这一份 |
| `resources/skills/zh-clinical-documents/scripts/render_template.py` | 纯 stdlib 离线渲染器：`--list` / `--check` / `--template … --set … --out … [--strict]` |
| `resources/skills/zh-clinical-documents/references/standards.md` | 每份骨架按哪份公开框架排、**未覆盖什么**（不冒充合规结论） |
| `resources/skills/manifest.json` | 新增一行：`source: featured`，无 `thirdParty`（我们自己写的） |
| `src/main/skills/zh-clinical-documents.test.ts` | 守卫：注册表可见、双语描述不同、章节齐全、占位形状合法、引文数达标 |

## 二 本机现取读数

### 结构校验（`--check`，离线）

```
protocol     章节 16/16 · 字段 74 · 引文 11
ethics       章节 11/11 · 字段 53 · 引文  7
sap          章节 14/14 · 字段 59 · 引文  8
case-series  章节 12/12 · 字段 46 · 引文 11
✓ 结构契约满足        EXIT=0
```

`--list` 列出四个 id：`protocol` / `ethics` / `sap` / `case-series`，EXIT=0。

### 渲染（四份骨架各落一份文件）

| 骨架 | 退出码 | 落盘行数 |
| --- | --- | --- |
| protocol | 0 | 146 |
| ethics | 0 | 94 |
| sap | 0 | 124 |
| case-series | 0 | 97 |

`--strict` 下未填必填字段以 **退出码 2** 结束，并逐个具名（protocol：**60 个**，按名字排序打印）。
未填字段与引文占位**原样留在成稿里** —— 这正是「不允许看起来完整」的落点。

### 变异自证（破坏 → 被拒 → 还原 → 再绿）

对 `02-ethics-submission.md` 删掉一章「## 七、风险与受益评估」，对 `01-protocol.md` 把一处
`{{cite:背景-综述}}` 改成 `{{cite: }}`，然后：

| 判据 | 读数 |
| --- | --- |
| `render_template.py --check` | **EXIT=1**，逐条具名：`protocol (01-protocol.md): 第 26 行占位写法不合法：{{cite: }}` / `ethics (02-ethics-submission.md): 缺少必备章节「## 七、风险与受益评估」`；概要里 `章节 10/11`、`引文 10`（少一条） |
| `vitest run src/main/skills/zh-clinical-documents.test.ts` | **2 failed / 3 passed**（丢章节断言、坏占位断言） |
| 还原后同一用例 | **5 passed** |

### 门禁

| 项 | 读数 |
| --- | --- |
| `src/main/skills` 全目录 | **26 files / 324 passed** |
| typecheck node / web | 0 / 0 |
| eslint（测试文件） | 0 problems |

## 三 边界（如实记）

1. **入口是技能目录，不是新 UI 面**：Settings 技能面板可见、agent 可加载；没有为此新增渲染层界面。
2. **「产出可直接改的文档」由脚本落文件证明**，不由模型跑通证明 —— 一次真机「用户从技能到成稿」的
   完整链路（在应用里点开技能、让模型起草、打开成稿）本轮**没有取读数**。
3. **`--check` 只验结构**：章节在不在、占位语法对不对、引文数够不够；不验内容，不联网核指南版本。
4. **引文是占位**：`{{cite:键}}` 原样保留，真实条目要作者挂；骨架里不写条目编号，避免凭记忆出错。
5. **不做医学判断**：无剂量、无入排取值、无样本量数值、无统计结论、无合规结论；成稿必须由具备资质的
   研究者、统计学家与伦理委员会复核。
