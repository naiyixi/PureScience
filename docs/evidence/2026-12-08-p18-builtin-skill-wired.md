# P18 第四读数：内置运行时接上了技能，但"成稿"还没达成（2026-12-08）

上一份记录（`2026-12-08-p18-builtin-skips-skill-owner.md`）的结论是：内置运行时 `owner=0`，技能根本没进去。
这一份是把它接上之后的读数，以及为什么仍不算达成。

## 改了什么

`runtime.ts` 新增可选钩子 `builtinPromptText`（Runtime 只问文字，不构造策略对象——那里有一条架构测试
明确禁止 Runtime 里 `new AcpSessionPresentationPolicy`），由 `runtime-composition.ts` 提供实现：取
`request.forcedSkillIds` → `skillNudgeNamesForIds` → `skillBodiesForIds` → 走**同一个**
`presentTurnSkills`，并打一行 `builtin turn skill presentation { selected, names, bodies, bodyChars }`。

这是「同一条路，两处入口」：ACP 回合走 owner，内置回合走这个钩子，文本形状一致。

## 读数（真 DeepSeek，真窗口）

接线证据（模型自己说的，不是日志推断）：

- 第一次（未接线）："工作区是完全空的 …… find 也没有找到任何技能/模板文件"
- 接线后第一次："以技能说明中给出的四份骨架为依据 …… templates/01-protocol.md"
- 接线后第二次："我读取的是磁盘上技能包 `…/resources/skills/zh-clinical-documents/templates/` 的文件，
  章节顺序与 `templates/contract.json` 的 requiredSections 逐条核对一致"

也就是说它**确实拿到了技能正文与模板**，并能指出 `contract.json` 里的字段名。

但判据仍未过：

```
[p18-real] chars=435 placeholders=0 chapters=0/16
head: 我会先建立工作区的整体结构感，然后阅读模板表和结构校验约定。 工作区是空的——技能附带文件不在磁盘上……
      在 /private/tmp/ps-zh-mut 找到了一份副本…… 用户的请求是"模板自己的章节顺序"——这有歧义，
      因为四份模板的章节各不相同。
```

## 读数本身承认的两个问题

1. **我的提问有歧义**：技能里是四份模板（方案 / 伦理 / 统计分析计划 / 病例系列），我要求"按模板顺序
   列出章节"但没说哪一份。模型的抱怨是对的。
2. **我的读取可能仍不全**：三轮回读分别是 223 / 374 / 435 字符，而且都以半句话结尾。上次我把
   `bodies.last()` 改成拼接全部 assistant 体，长度变了但仍是片段 —— 说明真实回合的文字不止这些，
   或者回合被预算截断。**这一格我没有量清，不能当作"模型写得少"。**

## 结论

| 格 | 状态 |
| --- | --- |
| 技能名字送到内置运行时 | ✅ 有遥测 + 模型行为双重证据 |
| 技能正文与模板文件送到 | ✅ 模型引用了 `templates/` 与 `contract.json` |
| 真实模型产出**模板章节级**的成稿 | ❌ 未达成：提问歧义 + 回读不完整两处都要先修 |

下一步（按顺序）：① 把提问钉死到一份模板（`01-protocol.md`），去掉歧义；② 量清回合实际输出
（读落库的 transcript 而不是 DOM 片段）；③ 复跑，判据不变（那份模板 16 章 ≥60% 按名字出现）。
