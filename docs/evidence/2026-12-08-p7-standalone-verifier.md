# P7 / N15：公钥与校验器的公开用法 —— 在隔离目录里按文档跑通（2026-12-08）

判据（台账 §3）：**断网机器上按文档跑通校验脚本**。

这一份记录的就是"照 `docs/verifying-a-record.md` 做，不给任何特权"：

- 目录：`/tmp/p7`，只有两个脚本 + 一个真包 + 一个案例包目录，**上面没有仓库、没有 node_modules**；
- 进程环境：`env -i`（空环境，只给 `PATH` 与 `HOME`），即没有本项目的任何变量；
- 包由**应用自己导出**：`e2e/certification/session-package-round-trip.spec.ts`（33.1s，绿）在真窗口里从
  UI 导出 `round-trip.science`（2,500 字节），本记录把它拷到 `/tmp/p7` 再验——不是手搓的 zip。

## 一、文档第一条命令（机器读）

```bash
$ env -i PATH=... HOME=/tmp/p7 node verify-session-package.mjs round-trip.science --json
exit=0
{
  "ok": true,
  "manifest": {
    "formatVersion": 1,
    "mode": "full",
    "exportedAt": "2026-12-08T06:34:44.633Z",
    "app": { "version": "3.1.1" },
    "session": { "id": "e2e-session-1", "title": "Summarize the deterministic fixture.", "projectId": "cmxebqq8i0000jq85hym4vtdy" },
    "counts": { "messages": 2, "citations": 0, "reviewFindings": 1, "verificationRecords": 0, "files": 0, "referenceFiles": 0 },
    "entries": [
      { "path": "conversation.json", "bytes": 994, "sha256": "82265105d1b89bb26d8d8f484071289b305d327aa2a126ba07100f32dd2a2999" },
      ...
```

## 二、文档第二条命令（人读一页纸）

```bash
$ env -i PATH=... HOME=/tmp/p7 node verify-session-package.mjs round-trip.science --markdown > audit.md
exit=0
# Record audit — Summarize the deterministic fixture.

Package: `round-trip.science`
Exported by PureScience 3.1.1 at 2026-12-08T06:34:44.633Z.
Audited 2026-12-08T06:34:58.981Z.

## Verdict

- Record vs bytes: **intact** — 4 files declared, 0 changed, 0 unlisted.
- Authorship: **valid** — totota, signed 2026-12-08T06:34:44.633Z (key 13023af344d4e199bddade81f3eac255).

## What was checked

| File | Bytes as declared | Result |
| --- | --- | --- |
| `conversation.json` | `82265105d1b8…` | intact |
| `evidence/citations.json` | `37517e5f3dc6…` | intact |
| `evidence/review-findings.json` | `fbdbbec0366a…` | intact |
| `evidence/verifications.json` | `37517e5f3dc6…` | intact |

## What this page does not claim
- That the analysis, figures or conclusions are **correct**.
- That the run would **reproduce**. This is a record-integrity check: the files are the ones the
  manifest describes, not a second execution of the work.
- That the signer is trustworthy, only that the record is the one they signed.
```

## 三、案例包（目录形态）也照文档跑

```bash
$ env -i ... node verify-case-bundle.mjs bundle
bundle: bundle
case: demo case · domain structure
files: 2 declared · 0 not matching · 0 unlisted
signature: valid · fixture <fixture@purescience.invalid> · 2026-12-03T13:21:51.632Z
verdict: bundle-intact
exit=0
```

## 四、退出码就是文档写的那个意思（三种都实测）

| 情形 | 命令 | 读数 |
| --- | --- | --- |
| 完好 | `verify-case-bundle.mjs bundle` | `verdict: bundle-intact` · **exit=0** |
| 改一个字节 | `printf 'x' >> bundle/files/notes.md` 后同上 | `FAIL files/notes.md: changed` · `verdict: bundle-broken` · **exit=1** |
| 根本不是包 | `printf 'hello' > notazip.science` 后 `verify-session-package.mjs notazip.science` | `unreadable: not a zip archive (no end-of-central-directory record)` · **exit=2** |
| 没给参数 | `verify-session-package.mjs` | `usage: node verify-session-package.mjs <package.science> [--json \| --markdown]` · **exit=2** |

## 五、零依赖不是声明，是结构事实

```
$ grep -n '^import' scripts/verify-session-package.mjs scripts/verify-case-bundle.mjs
scripts/verify-session-package.mjs:20:import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
scripts/verify-session-package.mjs:21:import { readFileSync } from 'node:fs'
scripts/verify-session-package.mjs:22:import { resolve } from 'node:path'
scripts/verify-session-package.mjs:23:import { fileURLToPath } from 'node:url'
scripts/verify-session-package.mjs:24:import { inflateRawSync } from 'node:zlib'
scripts/verify-case-bundle.mjs:25:import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
scripts/verify-case-bundle.mjs:26:import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
scripts/verify-case-bundle.mjs:27:import { join, resolve } from 'node:path'
scripts/verify-case-bundle.mjs:28:import { fileURLToPath } from 'node:url'
```

全部是 `node:` 内置模块：没有本项目源码，没有第三方包，没有网络调用。把它拷到只有 Node 的机器上就能跑，
这一条由上面"在 `/tmp/p7` + `env -i` 里跑通"直接证明。

## 这份记录**不**证明的事

- **没跑**文档里那条等价 CLI（`purescience package verify <包> --json`）：本轮走的是脚本入口。CLI 与脚本
  共用同一份实现的说法，本轮没有在真机上加测。
- 没有在"物理断网"的机器上跑：脚本无网络调用是结构事实（上节 import 清单），但没有做断网复验。
- 一页纸目前只含六项中的四项：**缺"哪个模型""审批"，"跑了什么"只有 `toolReadings` 摘要** —— 详见
  `2026-12-08-remaining-p-audit.md` 的 P6 体检表。这不是 P7 的缺口，但引用一页纸时要知道它证明了什么。
