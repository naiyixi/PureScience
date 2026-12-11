# P18 整份 16 章：不是「回合预算不够」，是那张没人点的审批卡

日期：2026-12-11 · 隔离树 `/tmp/ps-exec-1211c`（基于 `origin/main` `1aa797f2c`）

## 一 要收回的旧结论

`docs/evidence/2026-12-08-p18-real-model-reading.md` 之后，`clinical-draft-real-model.spec.ts` 只测「前四章」，
理由写在文件注释与审计档里：**「问全部 16 章时模型在第 6 章停下，是回合预算，不是偷懒」**。那条判断来自
一次 703 字符、6 章的读数，没有看过工具事件。

本轮两次真机探测把它推翻了。

## 二 探测：卡在哪张卡上

### 探测 1：沿用默认档位（`ask`），同一个「全部 16 章」提问

- `[p18-real] chars=116 chapters=0/16`；
- 应用日志逐字出现 **`Approval needed`** 卡片（写文件要审批），E2E 里没有人点；
- 轮次就停在那里 —— 「写不出来」的读数撞的是审批门，不是模型预算。

### 探测 2：只改两件事 —— 权限档 `full`、把「文档」读在文件上

`settings.setDefaultPermissionProfile({ profile: 'full' })`，提问不变。模型自己跑完 6 轮，逐字事件：

```
turn 3  write  → 具名拒绝：tool "write" is missing required arguments — missing path; received {file, content}
turn 4  write  → wrote 7351 bytes to 研究方案-全文.md
turn 5  shell  → == count == 16（十六个 ## 章标题逐行列出）
turn 6  shell  → drafted count / template count = 70 / 70；in draft but NOT in template / in template but MISSING from draft 两个集合都为空
```

同一时刻 transcript 只有 **876 字符 / 5 条消息**，真文档在会话工作区：

```
<temp>/storage/PureScience-DEV/workspaces/7ffebbf5-…/研究方案-全文.md
```

而不是进程 cwd（`file …/ps-exec-1211c/研究方案-全文.md exists=false`）。**「成稿被截断」有一半是读错了地方。**

## 三 正式化：spec 里的第二回合

`e2e/certification/clinical-draft-real-model.spec.ts` 新增第二个 test（第一回合「前四章 + transcript」原样保留）：

1. 经应用自己的设置通道 `setDefaultPermissionProfile({ profile: 'full' })`，重启后从 `sessions.loadAll()` 的
   会话记录里断言 `permissionProfile === 'full'`（请求了档位 ≠ 档位生效，两件事分开证）；
2. 同一句「全部 16 章写入 `研究方案-全文.md`」；
3. 不信 transcript：遍历会话 `cwd`，读**拥有该文件的那个会话**工作区里的文件（不是「最新的会话」——
   `updatedAt` 并非每条记录都有，实测过一次排序落到旧会话、轮询看错目录，而模型在另一个工作区写了 5,516 字节）；
4. 断言：`^## ` 行 **16 条**、模板 16 个章标题全部按名字出现、模板 **66 个不同的**`{{var:…}}/{{cite:…}}`
   占位符一个不缺、字节数 > 3000。

## 四 读数（本机现取，`--workers=1`）

| # | 第一回合（前四章，transcript） | 第二回合（16 章，文件） |
| --- | --- | --- |
| 1 | 未计入 —— 默认 `ask` 下模型先跑 `shell` 看目录，卡在审批上，59 字符后超时（这正是要把第一回合同设 `full` 的读数） | **7361 bytes，`h2=16`，`placeholders=66/66`** |
| 2 | 747 字符 / `chapters=4/16` / `placeholders=15` | 轮询失败 —— `updatedAt` 缺失使排序落到旧会话，看错目录；模型实际写了 5516 bytes 在另一个工作区（判据改成「拥有该文件的会话」） |
| 3 | 747 字符 / `chapters=4/16` / `placeholders=15` | **6687 bytes，`h2=16`，`66/66`**；`2 passed (58.2s)` |
| 4 | 635 字符 / `chapters=4/16` / `placeholders=2` | **9582 bytes，`h2=16`，`68/66`**（多出 2 个模型自造的占位符，不构成缺失）；`2 passed (4.3m)` |

三次第二回合都取到 16 章与模板 66 个占位符全覆盖，字节数 6.7–9.6 KB。第一回合的 `placeholders` 在 2–15 之间浮动，
说明「transcript 里数占位符」本来就是会误导的量具 —— 文件才是判据。

## 五 边界（具名）

1. 第二回合只在 **`full` 权限档**下成立。默认 `ask` 档写文件必须有人点卡；这不是缺陷（`builtin-agent-permission.spec.ts`
   专门取证审批门），但「一次成稿」的读数必须写明档位。
2. 这条 spec 需要 `DEEPSEEK_API_KEY`，没有 key 时 `test.skip` 并写明原因；CI 不跑它，读数是本机真窗口。
3. 模型可能自造占位符（读数 3 的 68/66）：断言只查**模板的 66 个是否缺失**，不禁止额外符号。
4. 章标题比对去掉了标点、编号分隔与空白（模型写 `## 一、方案基本信息`，模板同形；换个标点不算缺章）。
5. 文件落在**会话工作区**（数据根下 `storage/…/workspaces/<session>/`），不进仓库、不进 transcript；导出/打包走既有的
   会话包路径，本记录不改变它。
