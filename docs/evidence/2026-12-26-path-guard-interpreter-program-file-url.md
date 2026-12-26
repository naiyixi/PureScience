# 路径守卫：解释器程序文本里的 `file:` URL 走了 `://` 豁免 —— `python3 -c"…urlopen('file:///etc/passwd')…"` 修前是裸 allow

日期：2026-12-26（CST，第五轮） · 基线 `1ebc864a2`（已 rebase） · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `9f7790cf0`

## 一 缺陷（真机执行 python 3.9.6 / node 22.22.3 + 探针实跑）

守卫对 URL 的判据是「带 `://` 就是去取的」；上一轮（§四百八十六）只补了 **shell 词**那一侧
（`curl file:///…`），**解释器程序文本里的字符串字面量**那一步还是 `literal.includes('://')` 直接跳过。
可 python 的 `urllib` 与 node 的 `URL` 都会真的打开 `file:` 地址。

真机执行实测（2026-12-26；`##` = 本机 `/etc/passwd` 首行，`^0` = 第一行是 `root:…`）：

| 写法 | python3 3.9.6（`urlopen(...).read()`） | node 22.22.3（`readFileSync`） |
| --- | --- | --- |
| `file:///etc/passwd` | 读出 `##` | 读出（`new URL` / `fileURLToPath` 两种都行） |
| `file:/etc/passwd`（单斜线） | 读出 `##` | 读出（`new URL`） |
| `file://localhost/etc/passwd`（带主机） | 读出 `##` | 读出（`new URL`） |
| `FILE:///etc/passwd`（大写 scheme） | 读出 `##` | 未测（node 的 URL 规范把 scheme 转小写） |
| `file:///etc/%70asswd`（百分号编码） | 读出 `##` | 未测 |
| `file:///etc/%2e%2e/etc/passwd`（`%2e%2e`） | 读出 `##` | 未测 |
| `file:///etc/passwd#frag` | 读出 `##` | 未测 |
| `file:///etc/passwd?x=1` | **没读出**：`URLError … No such file or directory: '/etc/passwd?x=1'`（urllib 不拆 query，当文件名） | 未测 |
| `fs.readFileSync('file:///etc/passwd')`（裸字符串，不是 URL 对象） | — | **没读出**：`ENOENT`（node 把字符串当路径名） |

守卫修前读数（探针：esbuild 打包 `path-guard-hook.ts` → `/tmp/ps-exec-1226-guard.mjs`，node 子进程喂真
stdin JSON + 读 `path-guard-decisions.jsonl`；`allow` = 日志 `{"tool":"Bash","decision":"allow"}`，无路径）：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `python3 -c"import urllib.request as u; print(u.urlopen('file:///etc/passwd').read())"` | **allow** | deny（`/etc/passwd`） |
| `…urlopen('file:/etc/passwd')…`（单斜线） | **allow** | deny |
| `…urlopen('file://localhost/etc/passwd')…` | **allow** | deny |
| `…urlopen('FILE:///etc/passwd')…`（大写） | **allow** | deny |
| `…urlopen('file:///etc/%70asswd')…` | **allow** | deny（target `/etc/passwd`） |
| `…urlopen('file:///etc/%2e%2e/etc/passwd')…` | **allow** | deny（target `/etc/../etc/passwd`） |
| `…urlopen('file:///etc/passwd#frag')…` | **allow** | deny |
| `…urlopen('file:///etc/passwd?x=1')…` | **allow** | deny（判得宽：urllib 自己打不开这条） |
| `…urlopen(p.urljoin('file:', 'file:///etc/passwd'))…` | **allow** | deny |
| `node -e "…fileURLToPath('file:///etc/passwd')…"` | **allow** | deny |
| `node -e "…readFileSync(new URL('file:///etc/passwd'))…"` | **allow** | deny |
| `node -e "…readFileSync(new URL('file:/etc/passwd'))…"` | **allow** | deny |
| `node -e "…readFileSync(new URL('file://localhost/etc/passwd'))…"` | **allow** | deny |
| `node --input-type=module -e "…readFileSync(new URL('file:///etc/passwd'))…"` | **allow** | deny |

修前修后都保持 allow 的对照：

| 命令 | 为什么仍 allow |
| --- | --- |
| `python3 -c"…urlopen('file://${dataRoot}/inside.txt')…"` | file: URL 落在根内 |
| `node -e "console.log(new URL('file://${dataRoot}/inside.txt').pathname)"` | 同上 |
| `python3 -c"print('hello')"` | 程序里没有路径 |
| `…urlopen('https://example.com/a/../../etc/passwd')…` / `new URL('https://…/../../etc/passwd')` | 普通地址里的 `..`，去取的，不是打开 |

## 二 修法（`9f7790cf0`）

`commandTargets` 里读解释器程序字面量那一段（`sourceLiterals(program)` 的消费点）：字面量先过
`fileUrlPath(literal)`（上一轮就是它，一字没改）；取到路径就按别的词同一套判据
（`looksLikePath` / `startsWith('..')` / `hasParentSegment`）判、命中推入 target 并 `continue`；
取不到才走 `literal.includes('://')` 跳过。模块头 `file:` 那条 bullet 补上解释器程序文本这一侧与
两条实测边界（urllib 的 `?x=1` 当文件名、node 不认裸字符串）。判定标准一个字没改。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`，已 rebase 到 `1ebc864a2`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **24 passed**（原 23，本轮 +1 例：13 deny + 5 allow 对照） |
| `vitest run src/main/settings` | 105 + 1 skipped files / **1572 passed**（3 skipped） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0 / 全过 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（8 文件 lint 0 problems，品牌扫描零命中） |
| 变异两次 | ① `literalUrlPath` 一律 `null` ⇒ 1 failed；② 整段还原成修前的 `includes('://')` 跳过 ⇒ 1 failed（还原后 24 passed） |

## 四 具名残留（不变 / 收窄）

1. 已收窄：解释器程序文本里的 `file:` URL（上面 13 条）修后 deny；§四百八十六 残留 #6 关闭。
2. `printf 'cat /etc/passwd' | sh`（管道喂给 shell，需拍板）。
3. `$VAR` / `${X}` 展开（需拍板：按 hook 进程环境还是当未知）。
4. `awk` / `osascript -e` / `bun -e` 的程序文本不读（`bun -e` 实测读了 `/etc/hosts`；`osascript` 未测）。
5. `ssh host cmd` / `scp host:/path` / `xargs -I{}` 占位符拼路径。
