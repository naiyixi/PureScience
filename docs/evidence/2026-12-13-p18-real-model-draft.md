# P18 收口：真模型读技能正文并写成稿（2026-12-13 真窗口读数）

## 一 结论

台账 N28 最后那格「真实模型读技能正文并写成稿的一次读数（E2E 的提供方是夹具，需真 key）」已经有读数，
两个测试各自证明一件事，`deepseek-chat` 走真 OpenAI 兼容端点（`https://api.deepseek.com`）：

| 测试 | 读数 | 证明什么 |
| --- | --- | --- |
| `a real model reads the clinical skill and writes a draft with the template's own chapters` | **1 passed**；`streamed=677 persisted=677`、`chapters=4/16`、`placeholders=20` | 模型看见技能正文（含 `templates/01-protocol.md`），回来的是它自己写的四章，章标题沿用模板原话、占位符原样保留 —— 不再是把模板文件原样吐回来 |
| `a real model writes all sixteen chapters to a workspace file under the full permission tier` | **1 passed (1.8m)**；`profile=full`、`bytes=9629`、`chars=4223`、`h2=16`、`placeholders=66/66` | 整份 16 章落到会话工作区文件，「全权限档」是持久化会话里读出来的事实；模板里的 66 处 `{{var:}}`/`{{cite:}}` 一处没丢 |

16 个章标题（应用里读到的，不是模板抄的）：

```
一 方案基本信息 | 二 研究背景与立题依据 | 三 研究目的与假设 | 四 研究设计 | 五 研究人群 |
六 干预措施或暴露 | 七 结局指标 | 八 样本量估算 | 九 数据采集与随访 | 十 统计分析计划 |
十一 质量控制与质量保证 | 十二 伦理与知情同意 | 十三 风险与受益 | 十四 数据管理与保存 |
十五 组织职责与时间表 | 十六 参考文献
```

## 二 一条必须记下的不稳定（不许当成已解决）

同一条 spec **连跑两次，第二次那条用例第一次是红的**：

```
Expected: > 3000
Received:   0
Timeout 300000ms exceeded while waiting on the predicate     ← 文件 300 秒内没出现
```

那次的应用日志里：`acp:send-prompt` 耗时 **159s**、会话里见到一次工具调用
（`activity:call_01_JP431lkUrjU5zHOKYF2f0774`）、`auto-review skipped: the finished turn never
became readable`。紧接着**只跑这一条用例就 1.8 分钟过了**（上表第二行读数）。

结论只写到这里：**是「同一条用例在同一份代码上两种结果」，不是回归，也不是已修**。它的边界是本机负载
（同轮 `build:e2e` 15m33s）+ 模型单轮产出长度的波动；真实用户遇到的表现会是「让它整份写，偶尔一轮没落文件」。
后续判据：在安静机器上连跑 3 次全过，才算这条用例可当门禁；在此之前它只作「已取到读数」的证据，不作门禁。

## 三 复跑

```bash
set -a; . ~/.hermes/.env; set +a          # DEEPSEEK_API_KEY 只在环境变量里，不写仓库/日志
NODE_OPTIONS=--max-old-space-size=8192 npm run build:e2e
npx playwright test e2e/certification/clinical-draft-real-model.spec.ts --workers=1 --reporter=line
# 只跑整份那一条：
npx playwright test e2e/certification/clinical-draft-real-model.spec.ts -g "all sixteen chapters" --workers=1
```

没有 key 时 spec **skip 并打印原因**（stub 在这里什么都测不到，绿了就是假话）。

## 四 已知边界

- 只验了「方案」这一份模板的整篇成稿；伦理 / 统计分析计划 / 病例系列三份模板有离线结构校验
  （`--check` 四份全过），但没有各自的真模型成稿读数。
- 引文占位保留 ≠ 引文可用：`{{cite:键}}` 的核验入口在 `draft-citation-check.spec.ts`（3 处占位 / 2 键 →
  1 linked · 1 not linked），本轮没有对这份真模型成稿逐键核验。
- 模型是 `deepseek-chat`；换模型不会改变「技能正文进没进上下文」这件事的测法，但读数要另取。
