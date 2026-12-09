# P18 第三读数：内置运行时根本不走「技能」这条通路（2026-12-08）

上两份记录修的是「正文没送到」。这一份说明：**送到的那条路，内置运行时压根没走。**

## 改了第二处（技能文件随正文一起送）

`skill-catalog.inlineSkillFiles()`：把技能的 `templates/*.md`、`references/*.md` 内联进正文
（`## Files this skill ships` + 逐文件标题，单技能上限提到 20k / 合计 40k，超了标 `… (file truncated)`）。
理由：`01-protocol.md` 的 16 个章节在模板文件里，不在 `SKILL.md` 里 —— 真模型上一轮说"找不到模板"，
它说的是实话。

读数：`tsc node` 退出码 0；`vitest src/main/acp + src/main/settings` **1574 passed**；`build:e2e` 0。

## 真模型复跑：更短，而且这次连遥测都没有

```
✘ a real model reads the clinical skill and writes a draft … (5.6m)
Error: expect(received).toBeGreaterThan(expected)
Expected: > 200, Received: 52
```

同一轮里查 app 日志：

```
002-certification-skill-to-draft-spec…  owner=2  presentation=2     ← opencode（fixture）路径
003-certification-clinical-draft…       owner=0  presentation=0     ← 内置运行时（真 provider）路径
```

**`acp-turn-skill-owner` 在内置运行时这一轮里一次都没执行。** 也就是说：技能名字、正文、文件，
三样都不会被送进去 —— 不是"送少了"，是这条通路没被调用。上一格修的东西对内置运行时是**无效**的，
它只对走 owner 的后端（opencode / claude-code 等）生效。

## 结论

| 层次 | 状态 |
| --- | --- |
| 非 codex 后端拿不到技能正文 | ✅ 已修（fixture 读数 `bodies: 1`） |
| 技能自带的模板/引用文件 | ✅ 已内联进正文（同一条通路） |
| **内置运行时走不走这条通路** | ❌ **不走（`owner=0`）** |

所以 P18 的「真实模型成稿」仍**未达成**，且原因从"提示里没有内容"前进到"内置运行时没有这条流程"。

## 下一步（未做）

1. 找内置运行时的提示组装点（`runtime-composition` 的 builtin 分支 / `createPureBioAgent` 一侧），
   确认技能选择是否在别处被丢弃；
2. 二选一：让内置运行时的回合也经过 `turn-skill-owner`（与其它后端同一条路，遥测自然一致），
   或在它自己的系统提示里注入选中技能的正文与文件；
3. 复跑同一份 spec，判据不变：模板章节 ≥60% 按名字出现。

在此之前不要宣称 P18 达标。
