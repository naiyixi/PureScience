# 对话进行中的界面逐面审计（v3.2.5 之后，2026-12-26）

接 `docs/evidence/2026-12-25-v3.2.5-fixes.md` §5.2 的溢出巡检（那一轮只盖了首页 / 新建项目对话框 / 空工作区 / 23 个设置页），
本轮补**对话进行中**的表面。方法与上一轮同一套：真窗口（Electron）、`page.evaluate` 里跑三类探测器
（文字被自己盒子裁剪 `clipped`、文字越出带边框/圆角祖先 `over-box`、行内元素越出视口 `beyond-viewport-x`），
数字来自 DOM `client/scroll` 读数，不靠截图判断。

## 巡检脚本（临时 spec，跑完已删）

`e2e/zz-ui-survey-conversation.spec.ts`：`completeOnboarding` → `configureFakeAgent` → 新建项目
→ `PURESCIENCE_E2E_TOOL_EVENTS=2`（每轮带 2 个工具调用生命周期）连发 3 轮 → 第 4 轮带附件
→ **英文面**：转录（含工具卡）/ 等自动审查落定后再量一次 / Files 视图 / 预览对话框 / 侧边对话
→ 设置对话框 General → Language → 简体中文 → 回到工作区 → **中文面**：转录 / Files 视图。
设置对话框与语言切换沿用 `e2e/update-release-notes.spec.ts` 的选中路径（`getByRole('combobox', { name: 'Language' })`）。

## 读数

```
[ui-survey] conversation (en): 0 finding(s)
[ui-survey] conversation after review (en): 0 finding(s)
[ui-survey] files view (en): 0 finding(s)
[ui-survey] preview dialog (en): 0 finding(s)
[ui-survey] side chat (en): 1 finding(s)
[ui-survey]   clipped | [workspace-sidebar-surface] #left-panel <span class="line-clamp-2 …"> "Audit turn 1: summarize the deterministic fixture." | client 116x30 scroll 116x61
[ui-survey] conversation (zh): 0 finding(s)
[ui-survey] files view (zh): 0 finding(s)
  ✓  1 … in-conversation surfaces have no clipped or spilling text (21.2s)
  1 passed (21.2s)
```

- 唯一一条是侧栏会话行的 `line-clamp-2`（两行截断，scroll 61 / client 30）——**有意的单行/多行省略号**，与上一轮同判。
- 中文面转录与 Files 视图 0 条：中文文案（`会话状态：空闲`、`会话与书签`、`文献库`、`复核员 · 审查出错 · 没有结论`、`随便问问` 占位提示等）没有撑破盒子。

## 本轮修掉的一处（中文面发现的硬编码英文）

中文界面的**通知铃**无障碍名仍是英文：`src/renderer/src/components/NotificationBell.tsx:258` 写死
``unreadCount > 0 ? `Messages, ${unreadCount} unread` : 'Messages, no unread messages'``，
中文界面下读屏读到 "Messages, 1 unread"（从中文面按钮 dump 里抓到的 `Messages, 1 unread`）。
改成走字典：新增 `notifications.bellUnread`（`消息，{count} 条未读`）/ `notifications.bellNone`（`消息，没有未读消息`），
九个语种字典同笔补齐（de / en / es / fr / ja / ko / ru / zh / zh-Hant）。

测试：`NotificationBell.render.test.tsx` 里原来靠 `[aria-label^="Messages"]` 找铃，本地化后这个选择器在中文下失效
（已换成 `button[aria-expanded][aria-controls]`），并新增两条断言钉住中英两种语言的铃标签；
`npx vitest run src/renderer/src/components/NotificationBell.render.test.tsx src/renderer/src/i18n/languages.test.ts src/renderer/src/i18n/translation-quality.test.ts`
→ **3 files / 56 passed**。

## 还没覆盖的（下一轮）

- **笔记本面板**与**diff 预览**：本轮没在对话里造出单元/版本对比，这两个面未量。
- **更窄窗口**（1024 宽）下的对话面未跑；上一轮只量了 1024 宽的空工作区。
- 审查卡展开态、工具卡展开态只量了折叠态（默认渲染）；长转录（30 轮以上）只在别处做过虚拟化读数，没做溢出巡检。
- 观察但未立案：中文面按钮 dump 里那行 `Fetched 2 pages2 steps · 1ms · 未记录用量` 是夹具工具输出的英文数据，不是界面文案。
