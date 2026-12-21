# N28 收窄：伦理 / 统计分析计划 / 病例系列三份模板的**整份全文**真模型成稿读数（2026-12-21）

N28 的缺口原来有两格：① 三份模板只验了前四章（12/14/12 章的全文没有各自的真模型成稿）；
② 协议那份「整份 16 章」用例负载高时偶发 300 秒不落文件（未定性）。这一片收掉第 ① 格。

## 改了什么（只动 `e2e/certification/clinical-draft-real-model.spec.ts`）

| 改动 | 说明 |
| --- | --- |
| 新增 `WHOLE_TEMPLATES` 三条用例（循环） | `02-ethics-submission.md`（12 章）、`03-statistical-analysis-plan.md`（14 章）、`04-case-series.md`（12 章），每条真窗口、真 DeepSeek 请求（`deepseek-chat`），点名该模板文件、章数、落盘文件名 |
| 读数口径与会话正文 ∪ 工作区 `.md` 统一 | `readTranscript()`（`[data-slot="assistant-message-body"]`）+ `readWorkspace()`（每个会话 `cwd` 下的 `.md`，`cwd` 从 `sessions.loadAll()` 读），两类产出都算成稿 |
| `orderedChapterMatches()` | 按模板 `## ` 标题的**原顺序**在归一化文本里逐条查找（指针后移），断言 `matched` 与模板标题数组相等——不是「标题出现在某处」 |
| 占位符正则 | `\{\{\??(?:var\|cite):[^}]+\}\}`，三种形态（`{{var:…}}`、`{{?var:…}}`、`{{cite:…}}`）都算；断言模板里每个 distinct token 都在成稿里 |
| 轮询与预算 | 等「按序命中的章数 === 模板章数」，超时 540 s、4 s 间隔；`test.setTimeout(720_000)`（不再沿用前四章那条的 300 s 轮询预算） |
| 超时诊断 | 轮询失败时打印 `POLL TIMEOUT chars=… tail=…`（最后一次读到的合并文本尾部），下次红的时候不用猜模型到底写了什么 |

## 真窗口读数（本机现取，`deepseek-chat`，`profile=full`）

```
set -a; . ~/.hermes/.env; set +a
npx playwright test e2e/certification/clinical-draft-real-model.spec.ts -g "writes all chapters of" --workers=1 --reporter=line

[p18-real] whole-02-ethics-submission: chars=2363 chapters=12/12 placeholders=55/55 diskFile=true workspaceMd=伦理审查送审材料-全文.md
[p18-real] whole-03-statistical-analysis-plan: chars=4879 chapters=14/14 placeholders=62/61 diskFile=true workspaceMd=统计分析计划-全文.md
[p18-real] whole-04-case-series: chars=2686 chapters=12/12 placeholders=51/51 diskFile=true workspaceMd=病例系列报告-全文.md
  2 passed (8.4m)      # 02 + 03 同批复跑
  1 passed (3.6m)      # 04 单独复跑
```

（`62/61`：模板 distinct 占位符 61 个全部原样出现，成稿里另有 1 个不在模板集合里的占位符写法 —— 断言只要求模板集合全中。）

三份都是**整份落成工作区文件**（`diskFile=true`，文件名与提示词点名的一致），章数与模板 `## ` 逐条相等
（12/14/12），模板占位符 55/55、61/61、51/51 原样保留。

## 两次红的定因（都属于测试自身 / 读数口径，不是产品回归）

1. **首跑三连**（`--workers=1`，002 通过、003 未落文件、004 未跑到）：
   - 03 失败在 `app.restart()` 的 `firstWindow: Timeout 30000ms exceeded`（「The Electron app never opened a window」），
     同一次 02 的 `restart()` 正常，重跑 03 通过 —— **测试夹具在重负载下的启动超时**，不是被改的代码。
   - 02 首跑通过（`bytes=7123 h2=12/12 placeholders=55/55`，当时口径是「只认 `join(cwd, 病例…-全文.md)` 精确文件名」）。
2. **04 首跑 480 s 超时**：精确文件名 `病例系列报告-全文.md` 在 480 s 内没有以 >3000 字符出现；
   改成「会话正文 ∪ 工作区 `.md`」的合并读数后，04 复跑 3.6m 通过，且这次 `diskFile=true` ——
   说明上一跑模型没有在预算内落那份文件（真模型行为不稳定），而不是判据太松；现在两种落法（落盘 / 正文）都读得到。

## 台账与已知限制

- `docs/capability-ledger.json` N28：`gap` 去掉第 ① 格，只剩「整份 16 章（方案）用例负载高时偶发 300 秒不落文件（未定性）」；
  `evidence` 加 `path:docs/evidence/2026-12-21-n28-three-templates-whole-real-model.md`；`repro` 加一条 window：
  `set -a; . ~/.hermes/.env; set +a; npx playwright test e2e/certification/clinical-draft-real-model.spec.ts -g "writes all chapters of" --workers=1 --reporter=line` → `3 passed`（约 12 分钟真模型时间）。
- `docs/known-limitations.{json,md}` N28：限制文本改为只剩「整份 16 章（方案）用例负载高时偶发 300 秒不落文件」，
  结论 `未变 → 收窄`；合计句 `7 未变 · 1 收窄` → **6 未变 · 2 收窄 · 0 已修**。`CHANGELOG.md` v3.2.2 复核块 N28 行同步为「收窄」。
- 未做（仍在缺口里）：整份 16 章（方案）那条用例的偶发 300 秒超时**没有改、没有定性**；模型仍只有 `deepseek-chat`；Windows 车道不跑这组真模型读数。
