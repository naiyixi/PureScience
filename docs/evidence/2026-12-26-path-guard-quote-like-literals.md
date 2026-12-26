# 路径守卫：不带引号的字符串字面量漏判 —— node 模板字面量 / perl `q{}` / ruby `%q()` 修前是裸 allow

日期：2026-12-26（CST，第六轮） · 基线 `1ebc864a2` · 模块 `src/main/settings/path-guard-hook.ts` · 修法提交 `458e85fe5`

## 一 缺陷（真机执行 node 22.22.3 / perl 5.34.1 / ruby 2.6.10 + 探针实跑）

守卫读解释器程序文本里的字符串，用的是 `sourceLiterals(program)`，只认 `'` 与 `"` 两种引号。
**不带引号字符的字面量**整段被当代码扫过，没有路径被取出，守卫写裸 allow。而三种解释器各自都有这种写法：

真机执行实测（2026-12-26 本轮复测；`##` = 本机 `/etc/passwd` 首行）：

| 写法（node 的模板用反引号） | 真机输出 |
| --- | --- |
| `node -e '…for(const p of [〔反引号〕/etc/passwd〔反引号〕])…readFileSync(p,"utf8")…'`（模板字面量） | `##` |
| `node -e '…readFileSync(〔反引号〕/etc/${"passwd"}〔反引号〕,"utf8")…'`（模板里插值） | `##` |
| `node --input-type=module -e '…readFileSync(〔反引号〕/etc/passwd〔反引号〕,"utf8")…'` | `##` |
| `perl -e 'open(F,q{/etc/passwd});print scalar <F>'` | `##` |
| `perl -e 'open(F,qq(/etc/passwd));print scalar <F>'` | `##` |
| `perl -e 'for my $p (qw(/etc/passwd)){open(F,$p);print scalar <F>}'` | `##` |
| `ruby -e 'puts File.read(%q(/etc/passwd)).lines.first'` | `##` |
| `ruby -e 'puts File.read(%q{/etc/passwd}).lines.first'` | `##` |
| `ruby -e 'puts (%w[/etc/passwd]).map{|p|File.read(p).lines.first}'` | `##` |
| `python3 -c 'print(open("".join(map(chr,[…]))).readline())'`（运行期拼路径，已具名残留） | `##`（修前修后都 allow） |

守卫探针（本轮现取：`/tmp/ps-exec-1226b-pre` 是 `458e85fe5^` 的 `src/` 解档，`/tmp/ps-exec-1225` 是修后树；
node 22 直跑 `.mts` → `writePathGuard` 写隔离根 → node 子进程喂真 stdin JSON → 读 `path-guard-decisions.jsonl`；
`allow` = 无路径）/ 修前修后都保持 allow 的对照：

| 命令 | 修前 | 修后 |
| --- | --- | --- |
| `node -e '…[〔反引号〕/etc/passwd〔反引号〕]…readFileSync…'` | **allow** | deny（`/etc/passwd`） |
| `node -e '…readFileSync(〔反引号〕/etc/${"passwd"}〔反引号〕,"utf8")…'` | **allow** | deny（target `/etc/${"passwd"}`） |
| `node --input-type=module -e '…readFileSync(〔反引号〕/etc/passwd〔反引号〕,"utf8")…'` | **allow** | deny（`/etc/passwd`） |
| `node -e '…readFileSync(〔反引号〕/tmp/../etc/passwd〔反引号〕,"utf8")…'` | **allow** | deny（target `/tmp/../etc/passwd`） |
| `perl -e 'open(F,q{/etc/passwd})…'` | **allow** | deny（`/etc/passwd`） |
| `perl -e 'open(F,qq(/etc/passwd))…'` | **allow** | deny（`/etc/passwd`） |
| `perl -e '…qw(/etc/passwd)…'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e '…%q(/etc/passwd)…'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e '…%q{/etc/passwd}…'` | **allow** | deny（`/etc/passwd`） |
| `ruby -e '…%w[/etc/passwd]…'` | **allow** | deny（`/etc/passwd`） |

对照 6 条（两侧都 allow）：模板字面量 / `q{}` / `%q()` 指向根内 `inside.txt`；`node -e 'console.log("plain text")'`；
`perl -e 'print "hi"'`；`ruby -e 'puts 7 % 3'`（`%` 是取模不是字面量）。
具名残留 3 条（两侧都 allow，本轮实测）：`python3` 的 `chr()` 拼路径、`perl -e 'print qx{head -1 /etc/passwd}'`、
`ruby -e 'puts %x(head -1 /etc/passwd)'`。

## 二 修法（`458e85fe5`）

`path-guard-hook.ts` 新增三个读取器，`sourceLiterals(code, language)` 按解释器名分派（消费点改传 `name`）：

- `readDelimitedLiteral(text, from, open)`：成对分隔符（`()` `[]` `{}` `<>`）按语言规则嵌套、反斜杠转义取下一个字符，
  读到文本结束（`next: -1`）也照样返回已读到的 body——与原有纯引号路径一致。
- `perlQuoteLiteral`：`q` / `qq` / `qw` 后接非词字符、非空白与空白的分隔符；前一个字符是词字符或 `$ @ %` 时不认
  （`seq{`、`$q{` 是别的名字）。
- `rubyPercentLiteral`：`%` 后接 `q Q w W`（可省，`%()` 也算字面量）再接分隔符；前一个字符是词字符时是取模，不认。
- node 反引号模板：读出整个模板 body；body 里出现 `${` 就把 body 当代码递归再扫一遍（`/etc/${"passwd"}` 里的
  `"passwd"` 是字面量，整段模板 body 本身也会作为一个候选）。

**关键坑（模块头已记）**：这段代码在 `pathGuardScript()` 的模板字符串里，生成出去的 `path-guard.cjs` 是纯 JS。
注释里不能出现反引号与 `${`；代码里不能有 TS 类型注解，也不能写 `'\\'` 或 `/\s/` 这类转义（模板串会吞掉反斜杠）。
改用 `String.fromCharCode(96)`（反引号）、`charCodeAt(0) === 92`（反斜杠）、`isSpaceCharacter`（`charCodeAt <= 32`）。
判定标准（`looksLikePath` / `startsWith('..')` / `hasParentSegment`）一个字没改。

## 三 门禁（本机现取，隔离树 `/tmp/ps-exec-1225`）

| 检查 | 结果 |
| --- | --- |
| `vitest run src/main/settings/path-guard-hook.test.ts` | **25 passed**（原 24，本轮 +1 例：10 deny + 6 allow 对照） |
| `vitest run src/main/settings` | 105 + 1 skipped files / **1573 passed**（3 skipped，上一轮现取） |
| `eslint --no-cache` 两文件 / `prettier --check` 两文件 | EXIT=0 / 全过 |
| `tsc -p tsconfig.node.json --noEmit --composite false` / `…web…`（8192 堆） | **EXIT=0 / EXIT=0** |
| 变异三次（模板分支关掉 / perl 算子表清空 / ruby kinds 清空） | 各 **1 failed**（还原后 25 passed，上一轮现取） |
| `bash scripts/pre-push-checks.sh` | 本轮修词后重取，见计划档 §四百八十八 |

## 四 具名残留（本轮实测确认，未修）

1. `perl -e 'print qx{…}'`、`perl -e` 里反引号、`ruby -e 'puts %x(…)'`、ruby 反引号：**命令执行**，程序文本里不读
   （和 `awk` / `osascript -e` / `bun -e` 同类；本轮实测 `qx{}` 与 `%x()` 修前修后都 allow，真机读出 `/etc/passwd` 首行）。
2. perl `m//` `s///` `qr//`：正则，不是位置；ruby heredoc：未测。
3. 运行期拼出来的路径（`chr()`、环境变量、字符串拼接）：与之前同一条残留。
4. `printf 'cat /etc/passwd' | sh`（管道喂给 shell，需拍板）。
5. `$VAR` / `${X}` 展开（需拍板）；`ssh` / `scp` / `xargs -I{}` 占位符拼路径。
