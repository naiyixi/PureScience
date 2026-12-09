# P18 真模型成稿：第一次读数 —— 技能只有名字到了模型面前（2026-12-08）

P18 的最后一个空格是「真实模型成稿」。此前所有「技能→成稿」读数里，模型都是 E2E fixture，回来的草稿
就是模板文件本身；`skill-to-draft.spec.ts` 头部明确写着这一条不在读数范围内。这份记录跨过了那条线。

## 怎么跑

```bash
set -a; . ~/.hermes/.env; set +a
npx playwright test e2e/certification/clinical-draft-real-model.spec.ts
```

- provider：`https://api.deepseek.com` + `deepseek-chat`（真 key 只走环境变量，未落仓库/日志）
- 入口：真窗口、composer 的 `/` 弹层点拨技能、真发一轮（`test.skip` 在没有 key 时生效并写明原因）
- 判据：草稿 > 400 字、模板 16 个章节里至少 1/3 按名字出现、`{{var:…}}/{{cite:…}}` 占位符 > 0

## 读数（1 failed，22.4s）

```
[p18-real] model=deepseek-chat base=https://api.deepseek.com
[p18-real] chars=543 placeholders=2 chapters=0/16
[p18-real] chapters matched:
[p18-real] head: I can't complete this as specified. Here's what I found and what I need from you.
                  情况说明 工作区是完全空的：list 返回空目录，repo_map 扫描 0 个文件，
                  search 对 临床|clinical|template 无任何匹配，find 也没有找到任何技能/模板文件。
```

模型的回答是**拒绝按规格完成**，理由具体：工作区里没有任何技能/模板文件。所以这不是「模型写不好」，
是**它拿不到技能内容**。

## 根因（读代码得到，不是推测）

`src/main/acp/session-presentation-policy.ts:255-260`：

```ts
const text =
  input.skillNames.length > 0
    ? `Use the following skill(s) for this task: ${input.skillNames.join(', ')}.\n\n${input.text}`
    : input.text
```

非 codex 后端（含内置运行时）只把**技能名字**拼进这一轮的文字。codex 那条分支走
`codexSkillInputs`（名字 + 磁盘路径），所以 codex 自己能把文件读进来；内置运行时没有这条通路，
技能正文与 `resources/skills/zh-clinical-documents/**` 的模板从未进入模型可见的任何地方。

`turn-skill-owner.ts:130-133` 也只取 `namesForIds()`——目录里没有「取正文」的调用点。

## 这意味着什么

- P18 的「真实模型成稿」**这一格没有达成**，且原因已定位到具体一行；
- 影响面不止临床模板：任何用内置运行时 + 技能的组合，模型都只看到一个名字；
- 之前 fixture 读数没暴露它，因为 fixture 假装「读到技能后回了模板文件」。

## 修法（后续：第一条已落地，见 `2026-12-08-p18-skill-body-and-assets.md`）

1. `skill-catalog` 增加「按 id 取正文（含文件清单）」；
2. 非 codex 分支把它拼进本轮文字（带长度上限与截断标记），codex 分支保持现状；
3. 更新那四个对 exact 文本有断言的测试（`session-presentation-policy.test.ts` 等）；
4. 用同一份 spec 复跑，读数应从 `chapters=0/16` 变成 ≥1/3。

测量与修改分两次提交：这份记录只有读数，不含产品改动。
