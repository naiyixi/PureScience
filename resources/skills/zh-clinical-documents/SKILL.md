---
name: zh-clinical-documents
description: 'Drafts editable Chinese clinical documents — study protocol, ethics submission, statistical analysis plan, case series — from structural templates whose fields and citations are explicit placeholders, and checks their structure offline. Blank scaffolds only: no patient data, no clinical judgement, every output needs qualified review.'
description-zh: '按结构模板起草可直接修改的中文临床文档（研究方案、伦理送审、统计分析计划、病例系列），字段与引文均为显式占位，并离线校验结构完整性。只产出空白骨架：不处理患者数据、不做临床判断，每份成稿都必须由具备资质的人复核。'
license: MIT
metadata:
  version: "1.0"
  last-reviewed: "2026-12-07"
---

# 中文临床文档模板（v1）

## 这个技能做什么

按四份固定骨架起草**可直接改**的中文临床文档，并把两件事显式写在纸面上：

- **字段占位** —— `{{var:字段名}}`：这一处必须由作者填，脚本不会替你编；
- **引文占位** —— `{{cite:键}}`：这一处要挂一条文献库条目（键即文献库里的条目 key），
  在成稿里保留原样，交给引用功能或作者本人补齐。

四份骨架：**临床研究方案** / **伦理审查送审材料** / **统计分析计划** / **病例系列报告**。
骨架自身不带任何结论、诊断、剂量或推荐。

## 边界（先读这一段）

本技能只提供空白结构与离线结构校验，**不**提供：医学判断、诊疗建议、剂量、入排标准的
取值、样本量的数值、统计学结论、伦理或法规合规结论、可直接签署或提交的文本。

- 不接收真实患者资料；示例只在占位说明里出现，且不含任何标识信息。
- 生成物一律带草稿横幅，未填字段与未挂引文处**保持可见**，不允许「看起来完整」。
- 成稿必须经具备资质的研究者、统计学家与伦理委员会复核后才能使用。

## 怎么用

```bash
# 看有哪几份骨架
python3 scripts/render_template.py --list

# 校验四份骨架的结构契约（离线、无网络）
python3 scripts/render_template.py --check

# 起草一份：已确定的字段用 --set 传入，未传的字段原样留在成稿里
python3 scripts/render_template.py --template protocol \
  --out 研究方案-v0.1.md \
  --set '研究题目=某靶点抑制剂在晚期实体瘤中的单臂Ⅱ期研究' \
  --set '方案版本=v0.1' --set '日期=2026-12-07'
```

`--check` 只证明三件事：四份骨架文件都在、各自的必备章节标题都在、占位语法没有写坏。
它**不**证明内容正确，也不联网核对任何指南原文。

## 四份骨架各自对齐的公开框架

| 骨架 | 依据的公开框架 | 对齐的是「章节」还是「全文条目」 |
| --- | --- | --- |
| 临床研究方案 | SPIRIT 2013 条目清单 | 章节骨架；条目级对应见 `references/standards.md` |
| 伦理审查送审材料 | 伦理委员会送审材料的常见要件（研究方案、知情同意书、招募材料、病例报告表等） | 要件清单，不替代任何机构自己的表格 |
| 统计分析计划 | ICH E9(R1) 的估计目标（estimand）五要素与预设分析 | 章节骨架；估计目标五要素逐项留位 |
| 病例系列报告 | CARE 报告清单 | 章节骨架；逐例资料与时间线各自留位 |

上表只是「章节按谁排」的说明。**引用原文请挂 `{{cite:键}}`**，不要凭记忆写条目编号。

## 占位语法

| 写法 | 含义 | 渲染时 |
| --- | --- | --- |
| `{{var:字段名}}` | 必填字段 | 给 `--set 字段名=值` 就替换；没给就原样留在成稿里并计入「未填」 |
| `{{?var:字段名}}` | 选填字段 | 同上，但没给不算未填 |
| `{{cite:键}}` | 引文占位 | 永远保留原样（由引用功能或作者补齐） |

`--strict`：只要还有必填字段未填就以退出码 2 结束（用于「必须填完才能进下一步」的场合）。

## 结构契约的唯一来源

`templates/contract.json` 同时被渲染脚本与仓库测试读取 —— 章节清单只有这一份，
脚本与测试不会各说各话。

## 证据

`docs/evidence/2026-12-07-zh-clinical-document-templates.md` 记着四份骨架的渲染读数、
结构校验读数、以及「一份故意写坏的骨架会怎样被拒」。
