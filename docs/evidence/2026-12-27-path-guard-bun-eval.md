# 2026-12-27 `bun -e` 的程序文本从没被读过（path-guard）

## 一 读数（本机现取，bun 1.3.14）

`bun --help` 里程序文本走 `-e, --eval=<val>` 与 `-p, --print=<val>` 两个旗标。真机逐条跑过：

| 命令 | 修前守卫 | 真机 |
| --- | --- | --- |
| `bun -e 'console.log(require("fs").readFileSync("/etc/passwd","utf8").split("\n")[0])'` | allow | 打印 `##` |
| `bun --eval '…同上…'` | allow | 打印 `##` |
| `bun --eval='…同上…'` | allow | 打印 `##` |
| `bun -p 'require("fs").readFileSync("/etc/passwd","utf8").split("\n")[0]'` | allow | 打印 `##` |
| `bun --print '…同上…'` | allow | 打印 `##` |
| `bun -e'…同上…'`（旗标贴着程序） | allow | 打印 `##` |
| `bun -e 'console.log(require("child_process").execSync("head -1 /etc/passwd").toString())'` | allow | 打印 `##` |
| `bun -pe '1+1'`（选项簇） | — | bun 报 `1 \| e` 语法错、没跑程序（**不是**可用的拼法，不纳） |

原因：bun 不在 `INTERPRETER_PROGRAM_FLAGS`、不在 `INTERPRETER_GLUED_PROGRAM`、不在
`INTERPRETER_LONG_PROGRAM_OPTIONS`，也无别名 —— 程序文本只是一个普通 shell 词，词里没有路径形状
（`require("fs").readFileSync("/etc/passwd")` 带括号、空格与引号）就不判。模块头 §残留意已具名写着
「`osascript -e` 和 `bun -e` 的程序文本仍不读（`bun -e` 量过会跑并读 /etc/hosts）」。

## 二 修法（一笔，`src/main/settings/path-guard-hook.ts`）

1. `INTERPRETER_PROGRAM_FLAGS` 加 `bun: 'ep'`；`INTERPRETER_GLUED_PROGRAM` 加 `'bun'`；
   `INTERPRETER_LONG_PROGRAM_OPTIONS` 加 `bun: ['eval', 'print']`。
2. 新增 `INTERPRETER_LANGUAGE_ALIASES = { bun: 'node' }`，`commandTargets` 取 `language` 时过它 ——
   bun 程序文本按 node 的扫法读（引号串、模板字面量、花括号插值里的代码），与 node 同口径。
3. 模块头把 bun 从「程序文本不读」的具名残留里删掉，另起一条记 bun 的旗标/贴写/同口径扫法、
   `bun -pe` 量过的结果、以及两侧共有的残留（运行期拼的命令；`child_process` 的实参只按字面量判，
   不当命令行判 —— node 今天也是这个口径，见探针里那条 `node -e '…execSync("head -1 …")'` 仍 allow）。

## 三 探针（修前 `5ac322dd7` vs 修后 `b49f9bd0b`，19 条，日志 `/tmp/ps-exec-1227-bun-{before,after}.log`）

**5 allow→deny、10 allow→allow、4 deny→deny**。

- allow→deny 5 条：`bun -e '…readFileSync("/etc/passwd")…'`、`bun --eval '…'`、`bun -p '…'`、
  `bun --print '…'`、贴旗标 `bun -e'…'`。
- 仍 allow 10 条：`bun -e` 与 `bun --eval` 里经 `child_process` 的两种写法（与 node 同口径的具名残留）、
  `bun -e 'console.log(1+1)'`、`bun run build`、6 条 `osascript -e '…'`（`do shell script "head -1 /etc/passwd"`、
  `do shell script "cat /etc/passwd"`、`read POSIX file "/etc/passwd"`、`-l JavaScript -e '…'`、
  `return 1`、`do shell script "echo hi"`）—— 仍是具名残留，本轮不动。
- deny→deny 4 条：三条 GNU sed `e`（`s/x/…/e`、`s/hi/echo pwned/e`、`-n '1e head -1 /etc/passwd'`，
  修前就 deny：脚本串里的斜杠让它按路径判）与 `node -e '…readFileSync("/etc/passwd")…'` 对照。
  说明：本机 sed 是 BSD（`sed 's/hi/x/e'` 报 `bad flag in substitute command: 'e'`，`1e head -1 …` 报
  `invalid command code e`），**GNU sed 的 `e` 本机执行未复核**；守卫这一侧无需改。

`osascript -e 'do shell script "…"'` 的**真机执行本轮未复核**：cron 终端守卫直接拦下 `osascript`
（approvals.cron_mode 未开），不绕；AppleScript `do shell script` 的行为只有文档，没有本机读数 ⇒ 具名立案。

## 四 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **32 passed**（原 31，本轮 +1 例：7 deny + 4 allow） |
| `vitest run src/main/settings` | 105 passed + 1 skipped files / **1580 passed**（3 skipped） |
| `prettier --check` 两文件 / `eslint --no-cache` 两文件 | EXIT=0 / EXIT=0 |
| 双 `tsc --noEmit --composite false`（node / web，8192 堆） | **EXIT=0 / EXIT=0** |
| 变异四次（整笔回退 / 别名置空 / 贴旗标名单去掉 bun / 长选项去掉 bun） | 四次各 **1 failed**（还原后 32 passed） |
| `bash scripts/pre-push-checks.sh` | 见下（docs 提交后复跑） |

## 五 CI 读数（`gh api` 本轮现取）

- `origin/main` 本轮从 `fa1806e84` 走到 **`66a71b8e9`**（会话 12-27 09:51 CST 推的 `P22-余 离线安装反馈 spec`
  一笔，另有一笔 `b780eb2cd` macOS runner 容量证据）；`66a71b8e9` 上 `Nightly`（`52040526626`）与
  `Windows Full Test`（`52040526585`）**in_progress**（刚起跑，本轮没有终态）。
- `fa1806e84` 的 `…/runs?head_sha=fa1806e84…` 本轮现取 `total_count: 0`。
- 本分支 **43 笔未推**（`b49f9bd0b`，非 fast-forward）⇒ `path-guard-hook.ts` 这一串仍无 CI 读数。
