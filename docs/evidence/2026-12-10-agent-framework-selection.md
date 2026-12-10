# 智能体框架选择：把「内置运行时」从叠加开关变成并列选项（2026-12-10）

针对用户报的第 3、6 条（PureBio 要与 Claude Code 一起选、Usage 显示 Claude Code、切换对话框中英混排）。
本文件只记**这一轮真正改掉的部分**；没改的在最后一节逐条列明，不在这里冒充完成。

## 诊断（读代码得出的，不是猜）

| 现象 | 根因 | 位置 |
| --- | --- | --- |
| 中文界面里出现半句英文（`Switch to OpenCode? A conversation can't be resumed…`） | 对话框把一句话拆成「JSX 里的英文前缀 + 一条 i18n 键 + 英文后缀」，其中 `settings.switchStartsFreshSession` 的中文值直接接在英文后面 | `SwitchFrameworkDialog.tsx:49-56` |
| PureBio 要和 Claude Code 一起选 | 内置运行时是**叠加开关**：`builtinAgent.enabled` 与 `agentFrameworkId` 两个状态，卡片 `active` 只看是否等于所选 CLI ⇒ 开了内置时 Claude Code 卡片仍然亮着 | `AgentPanel.tsx:672` |
| 同一个开关出现在两处 | 「智能体」面板的 PureBio-agent 卡片与「通用」里的内置运行时开关写的是**同一个值** | `GeneralPanel.tsx:353-370` |

## 改了什么

1. **切换对话框整句走 i18n**：新增 `settings.switchFrameworkTitle` / `settings.switchFrameworkBody`（9 语），JSX 不再拼英文残句。
2. **卡片亮灯互斥**：内置开着时任何 CLI 卡都不算 active；反过来点 CLI 卡会先关内置再切后端 —— 避免「界面是 Claude Code、实际跑 PureBio」。
3. **删掉「通用」里的重复开关**，留一句指向「智能体」的说明（`data-testid="builtin-agent-moved"`）。

## 读数

```
$ npx vitest run src/renderer/src/i18n
Tests  62 passed (62)

$ npx vitest run src/renderer/src/pages/settings/GeneralPanel.render.test.tsx \
                 src/renderer/src/pages/settings/AgentPanel.render.test.tsx
Tests  10 passed (10)

$ NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.web.json --composite false
tsc-web=0
```

`GeneralPanel.render.test.tsx` 里那条「翻转内置开关」的断言改成了它的反面：这里**不该再有**那个开关，且不该再调 `setBuiltinAgent`（同一个选择两个入口 ⇒ 只改一半）。

## 仍没改（下一轮，别当成已完成）

- **Usage 仍可能显示 Claude Code**：会话记录的 `backendId` 是 `<framework>:<provider>`，内置运行时跑出来的会话仍挂 `claude-code:*` 形状的 backendId；Usage/上下文窗口这类「按 backend 取名」的展示因此会写出 CLI 名。要改的是**记名与展示**，不是把 CLI 藏起来。
- **PureBio 还不是 `agentFrameworkId` 的一等值**：仍是 `builtinAgent.enabled` 覆盖层。要彻底并列，需要把 `'builtin'` 变成合法的 framework id，并让运行时分派、会话归属、卸载保护一起改口径。
- **第 2 条（四个框架跑同一项目产物不可复现）**、**第 4 条（为何要基于 Claude Code / ChemCrow 等魔改）**、**第 5 条（切项目卡顿）** 未动，见会话里的诊断与排期。
