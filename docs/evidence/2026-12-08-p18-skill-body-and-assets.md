# P18 第二读数：技能正文进去了，技能的「模板文件」还是没有去处（2026-12-08）

第一读数（`2026-12-08-p18-real-model-reading.md`）说的是：真模型只拿到技能**名字**，回的是「工作区是完全
空的」。这一份记录修了什么、修到什么程度、还差什么。

## 改了什么（已落地）

| 文件 | 改动 |
| --- | --- |
| `src/main/settings/skill-catalog.ts` | 新增 `skillBodiesForIds()`：按 id 读 `join(sourceDir,'SKILL.md')`，单技能 12k / 合计 24k 字符上限，超了标 `… (skill body truncated)` |
| `src/main/acp/session-presentation-policy.ts` | 非 codex 分支在有正文时把它拼成 `## Skill: <name>` 段插在名字行之后；正文为空时输出与改动前**逐字节相同** |
| `src/main/acp/turn-skill-owner.ts` | 调 `bodiesForIds`，并加一行遥测 `turn skill presentation { selected, names, bodies, bodyChars }`——「技能没到模型」有三种成因（没选中 / 只有名字 / 没有正文），没有这行三者长得一样 |
| `src/main/settings/service.ts`、`service-capabilities.ts`、`src/main/acp/runtime-composition.ts` | 能力声明与接线 |

单测：`session-presentation-policy.test.ts` 增两条（有正文拼进去、正文为空保持原样）；
`acp + settings` 三个测试文件 **41 passed**；`tsc -p tsconfig.node.json` **退出码 0**。

## 真窗口里的接线读数（fixture 路径，34.1s，1 passed）

```
[acp-turn-skill-owner] turn skill presentation { selected: 1, names: 1, bodies: 1, bodyChars: 2309 }
[acp-turn-skill-owner] turn skill presentation { selected: 0, names: 0, bodies: 0 }   ← 评审回合，没选技能
```

`bodyChars: 2309` 就是 `resources/skills/zh-clinical-documents/SKILL.md` 的正文长度（同一份文件 **4430 字节 /
2310 字符**，中文多字节；尾部空白被 `trim()` 去掉一个字符）。先写成「4430 字符」是我拿字节当字符，已改。

## 真模型复跑：仍然 `chapters=0/16`

```
[p18-real] model=deepseek-chat base=https://api.deepseek.com
[p18-real] chars=497 placeholders=1 chapters=0/16
[p18-real] head: 我把技能库找了一遍，结论是：这台机器上不存在名为「中文临床文档模板」的技能……
                 工作区 94ba2475-… 是空的（ls -la 只有 . 和 ..），search「中文临床文档模板」无匹配。
                 技能库在（路径略），共 29 个技能，完整列表里没有中…
```

## 为什么还没成：正文 ≠ 模板

`resources/skills/zh-clinical-documents/SKILL.md` 只有 **7 个二级标题、4430 字节**，里面**不包含**
`templates/01-protocol.md` 的 16 个章节（`grep -n "01-protocol" SKILL.md` 无命中）。

那条 spec 判的是「模板的章节按名字出现」，而模板文件本身从未进入模型能读的任何地方：

- 提示里给它的是技能说明（它现在拿到了）；
- 技能的 `templates/`、`references/`、`scripts/` 不在工作区，也不在它翻过的那个物化技能目录里
  （它自己数了 29 个，里面没有随包发的这一份）。

所以「技能正文」这一格修好了，「技能的**文件**」这一格没修。真模型两次说的话不同（第一次「工作区完全为空」，
第二次点名去找技能库），但两次都指向同一件事：它拿不到模板。

## 下一步（未做）

1. 把技能的**文件**交给模型，二选一：
   - a. 选中技能时把 `templates/*.md` 等资产一并内联进本轮提示（简单、不改磁盘布局，但会吃掉上下文）；
   - b. 把技能目录物化进会话工作区（`<workspace>/skills/<id>/…`），模型用自己的工具读（更接近 codex 的做法，
     也不受 24k 上限约束）；
2. 用同一份 spec 复跑，判据仍是「模板章节 ≥ 60% 按名字出现」。

我倾向 b：它同时解释并修掉「模型自己的技能库里有 29 个、唯独没有随包发的这一份」这件事。
