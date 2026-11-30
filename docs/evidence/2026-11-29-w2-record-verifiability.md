# W2 记录可验证 —— N11…N15 落地证据

波次目标：让「这份记录是谁写的、有没有被改过」成为一个**收件人自己能回答**的问题，而不是发件人的承诺。

三项并进不等于三件事都要我们做；这里的关键判断是：**可验证必须由第三方独立完成**，否则它只是我们自己的
说法。所以 N12 的校验器被写成零依赖脚本，而不是一条只能在我们应用里跑的命令。

---

## N11 会话包签名（`src/main/session-package/signing.ts`）

| 项 | 实测 |
| --- | --- |
| 单元用例 | `session-package` 全目录 **16 files / 129 tests passed**（本笔新增 15 条） |
| eslint | 0 problems |
| typecheck node / web | 均 exit 0 |

四条挡得住的具体绕过方式（各有对应用例）：

1. 只重排版清单 → **仍然有效**（签名对语义内容，不对缩进）
2. 改一个哈希 / 删一个条目 / **调换条目顺序** → 全部失效
3. 把别人的「签名+公钥」整对换进来并保留原 keyId → `key-mismatch`（keyId 由包里公钥现场算）
4. 复用到别的签名场景 → 领域分隔串 `purescience/session-package/v1` 阻断

`unsigned` 是独立状态，不与 `invalid` 合并。

---

## N12 脱机校验器（`scripts/verify-session-package.mjs` + `purescience package verify`）

零依赖：手写 ZIP 中央目录解析 + `node:zlib`，不 import 项目源码，不连网。

四种判定实跑：

| 输入 | 输出 | 退出码 |
| --- | --- | --- |
| 应用签的包 | `signature: valid · Able <able@lab>` | 0 |
| 翻一个字节 | `FAIL transcript.jsonl: changed` | 1 |
| 改内容并同步改清单哈希 | `signature: INVALID (payload-changed)` | 1 |
| 非 zip | `not a zip archive` | 2 |

两条设计约束写进了测试：

- **跨语言一致性**：用应用自己的 `signing.ts` 签包，再起子进程跑脚本。载荷定义一旦漂移，CI 立刻红——
  不会出现"应用说验过了、脚本说没验过"。
- **真的脱机**：`package verify` 在 `runTaskCommand` 里被提到 `connect` **之前**，测试断言 `connect` 一次
  都没被调用。这条命令唯一不能有的失败方式是"应用没启动所以验不了"。

---

## N13 导入侧认作者

| 场景 | 行为 |
| --- | --- |
| 签名有效 | 导入成功，`signature.status = valid` + 署名者写进记录 |
| 未签名 | **导入成功**，记录里原样写 `unsigned` |
| 签名无效（含哈希自洽的伪造） | **拒绝导入**，磁盘零写入，理由 `manifest-invalid` |

第三条是这一波的核心用例：先签、再改内容、并把清单里的哈希同步改掉——`integrity` 会认为一切正常，
只有签名能抓住它。用例断言 `drafts` 与 `landed` 都为空，即"拒绝"不是"导入了但标红"。

实测：`session-package` + 导入对话框 + 声明面 **19 files / 145 tests passed**，eslint 0 problems，
typecheck 双绿。

---

## N14 审计一页纸

`--markdown` 输出一份可贴在引用旁的页面：判定、逐文件结果、署名身份（含 keyId、签署时间），
最后一段固定是**本页不声称什么**——分析是否正确、实验是否可复现、签名者是否可信，三条都明说未检查。

只列"全部通过"的报告会诱使读者得出比检查更多的结论；边界写在报告里，比写在文档里等人翻更可靠。

---

## N15 收件人文档（`docs/verifying-a-record.md`）

两条命令、退出码三种含义、比对的是哪些字节、签名说明什么不说明什么、`unsigned` 与 `invalid` 为什么分开、
怎么用 keyId 认同一位作者，以及这套工具**做不到**的事：不重跑、无信任目录、不防一开始就伪造。

---

## 仍然没有做到的（写在明处）

1. ~~界面还没把署名讲出来~~ —— 已补：导入面板显示署名行（三态各自成句，9 种语言）。仍做的是
   「设置面板里我自己的 keyId」那一处，以及换钥/撤销的界面。
2. **撤销/换钥没有方案**：keyId 换了就是换了，没有公告渠道。当前口径是"换钥不该在你不知情时发生"，
   但没有机制强制。
3. ~~签名还没接到导出流程~~ —— 已补：`createSessionPackage({ signer })` 导出即签，本机身份由
   `identity.ts` 首次使用时生成（0600）。仍缺的是设置面板里「我的身份 keyId 是什么」这一处展示（归工作台波次）。

## N16 导出即签 + 署名进界面（实机三段式）

| 层 | 证据 | 读数 |
| --- | --- | --- |
| 契约 | `session-package` 全目录 + 导入对话框 + i18n | 27 files / 246 tests passed |
| 界面（真实窗口） | `session-package-round-trip.spec.ts`（build:e2e 后真跑） | **1 passed (49.7s)** |
| 三条路一致 | `session-package-three-surfaces.spec.ts` | **1 passed (1.6m)** |

三条路那支用例现在是更强的断言：桌面 / Web RPC / CLI 三份包的 `keyId` 与署名者**相同**，且每一份都能
拿自己的清单验过 —— 同一台机器一把身份，不是各端各自发明一把。`signature.json` 从「三份必须逐字节相同」
里移出：签名覆盖整份清单（含 `exportedAt`）—— 三次导出就是三个时刻、三份各自成立的签名。

round-trip 用例把界面那半也钉住了：`app.restart()` 之后从项目菜单打开导入面板、点「Choose a package…」，
`[data-testid="package-signature"]` 必须出现、带署名者名字、且不是 destructive 样式。

## 附：这一波自己抓到的漏洞

签名最初只覆盖 `{formatVersion, exportedAt, app, entries}`。用例「两个不同会话不能有同一个签名」红了：
**改标题后签名仍然有效**。顺着查下去，`counts`、`usage`、`toolReadings`、`notes`、`assertion` 全都不在
签名里 —— 一份签好的包可以被改名、改统计、改读数而依然「有效」。

处置是签整份 manifest，不做字段挑选：读者被要求相信的每一项都必须在签名里。回归用例钉住改标题与改计数。

**第二个（Windows lane 抓到的）**：`identity.test.ts` 断言身份文件是 `0600`，Windows 上 `stat` 报 `0o666`
（438 ≠ 384），整条 lane 红。Windows 没有 POSIX 权限位 ⇒ `it.skipIf(process.platform === 'win32')`，
并把「Windows 上 0600 不生效、私钥只靠用户目录 ACL」写进 `identity.ts` 的注释：藏起来等于让人以为它被保护了。

**第三个（e2e 抓到的）**：导入面板一直是个裸 `div`，无障碍树里只有 heading 与一组按钮 —— 没有
`role="dialog"`、没有 `aria-modal`、没有标题关联。导出面板是 Radix Dialog，导入面板不是。已补
role / aria-modal / aria-labelledby / Escape 关闭（空闲时才关）。发现方式就是 e2e 的 `getByRole('dialog')` 找不到它。
