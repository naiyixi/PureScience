# 路径守卫只认前缀：`sub/../../outside/…` 这种「词里面自己走上去」的相对路径从来没被判定过

日期：2026-12-25（CST） · 基线 `b0de11c65`（含此前 12 笔未推） · 模块 `src/main/settings/path-guard-hook.ts`

## 一 缺陷

生成的 `hooks/path-guard.cjs` 判一条 shell 命令时，只把**以 `/`、`~`、`./`、`../`、盘符或 UNC 开头**的词
（`looksLikePath`）与 `..` 开头的词当成路径。相对路径可以在**自己的拼写里**走上去：

```
cat sub/../../outside/secret.txt        # bash 打开的是根的兄弟目录
```

这个 token 以 `sub` 开头，既不是 `/`、`~` 也不是 `../` ⇒ 一次都没进判定，决定日志只有一行
`{"tool":"Bash","decision":"allow"}`。与本模块已有结论同族（`../outside`、`./..''/`、`~root` 都会被判），
差别只在「走上去」发生在词中间。

本机现取（修前；探针用临时根 `<tmp>/path-guard-probe-*/root` 作唯一 root，喂真 stdin JSON）：

| 命令 | 修前 | 说明 |
| --- | --- | --- |
| `cat sub/../../outside/secret.txt` | **allow**（裸 allow，日志无 target） | shell 读到根的兄弟目录 `<tmp>/…/outside/secret.txt` |
| `cat 'sub/../../outside/secret.txt'` | **allow** | 引号包住整词后同样不判 |
| `cat ./sub/../../outside/secret.txt` | deny | 前缀 `./` 被 `looksLikePath` 抓到（对照） |
| `cat ../outside/secret.txt` | deny | 前缀 `../`（对照） |
| `cat sub/../inside.txt` | allow | 解析后仍在根内（应放行） |
| `cat sub/..\../outside/secret.txt`（单反斜杠） | allow | bash 的 `\.` 只产生一个字面点：`sub/..../…` 是 **4 个点的一段名**，不是走上去 —— 真的不是路径穿越 |

顺带更正上一轮（§四百七十九 §四②）留下的那句「`cat '/etc/pa ssword'` 仍放行」：本轮现取它是 **deny** ——
上一轮加的「引号从不闭合且前缀已是路径 ⇒ 具名拒答」抓住了首片 `'/etc/pa`（日志 `target:"'/etc/pa"`、
`resolved:null`）。即：带空格的越界路径现在是被拒的，但拒答理由是「引号不闭合」，记录的是半截路径，不是它真
打开的那个文件。改成懂引号的词法会把它变成按真实路径拒，但**同时会丢掉** `bash -c 'cat /etc/passwd'`、
`python3 -c "open('/etc/passwd')"` 这几条今天靠「碎片里剩下 `/etc/passwd'` 这个不闭合引号」才被拒的命令 ——
要一起做「引号内的内容当命令再判一遍」，属新一轮的设计分叉，本轮不动（见 §五①）。

## 二 修法

`commandTargets` 在被判定集合里加一条：解码后的词**只要有一段正好是 `..`** 也进判定（`hasParentSegment`），
之后的 `path.resolve(cwd, …)` → `realPath` → `inside` 原路不变，落到根外的就按越界拒，记录解码后的 `target`
与解析后的 `resolved`。

- `hasParentSegment` 按**字符码**比分隔符（`/`=47，`\`=92）：本文件在模板字面量里再编码一层，写出来的反斜杠会
  被再转义一次（模块头已有同一条教训）。POSIX 只认 `/`（反斜杠在 POSIX 是文件名字符；shell 自己的转义在
  解码那步已消掉），`win32` 同时认 `\`。
- 词里带 `://` 的**跳过**：URL 是去取的、不是 shell 打开的本地路径，守卫本来就不判它；若不跳过，
  一个 `../../` 很多的地址会被 `path.resolve` 当成相对路径而误拒（本轮用一条 `curl …6 个 ../…/etc/passwd`
  的用例把这个行为钉住）。

修后（同一探针）：

| 命令 | 结果 |
| --- | --- |
| `cat sub/../../outside/secret.txt` | deny —— `Refused: … <tmp>/outside/secret.txt is outside this project scope`，日志 `target:"sub/../../outside/secret.txt"`、`resolved` 到兄弟目录 |
| `cat sub/..''/../outside/secret.txt` | deny（解码后同一条路） |
| `cat 'sub/../../outside/sec ret.txt'` | deny（空白仍把词切开，首片是 `sub/../../outside/sec` 的未闭合引号 ⇒ 具名 `never closes`） |
| `cat sub/../inside.txt` / `git log --oneline` / `cat s../inside.txt` | allow（根内 / 旗标 / `s..` 是一段名不是两段） |
| `curl https://example.com/a/../../b` 与 `…/../../../../../../etc/passwd` | allow（URL 不判） |

## 三 门禁（本机现取）

| 门 | 读数 |
| --- | --- |
| `npx vitest run src/main/settings/path-guard-hook.test.ts` | **17 passed**（原 16，本轮加 1 例；`denied` 9 条断言 + 4 条对照） |
| 同目录两个引用方 `claude-config-provision` / `agent-runtime-manager` | 2 files / **37 passed** |
| `npx vitest run src/main/settings` | 105 passed + 1 skipped / **1565 passed**（3 skipped；原 1564） |
| `npx eslint --no-cache` 两文件 / `prettier --check` | 0 problem / 全过 |
| `npx tsc --noEmit -p tsconfig.node.json --composite false`（`NODE_OPTIONS=8192`） | **EXIT=0** |
| `npx tsc --noEmit -p tsconfig.web.json --composite false` | **EXIT=0** |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（96 launcher、8 文件 lint 0 problem、敏感词零命中） |

## 四 变异自证（三次，均已还原）

| 变异 | 结果 |
| --- | --- |
| ① 判定条件里不查 `hasParentSegment` | **1 failed**（新用例 `JSON.parse` 空输出） |
| ② 去掉 `://` 跳过 | **1 failed**（那条 6 个 `../` 的 URL 被拒） |
| ③ `hasParentSegment` 只查第一段（`start === 0`） | **1 failed**（`sub/../../…` 不再被判） |

## 五 边界（具名未办）

1. **懂引号的词法切分不做**：目前空白切分在引号内也切，这既造成误拒（`echo 'see /etc/passwd'`、`echo "path is /etc/foo"` 现为 deny），
   也**恰好**挡住 `bash -c 'cat /etc/passwd'`、`sh -c "cat /etc/passwd"`、`python3 -c "open('/etc/passwd')"`。
   单纯换词法会把后三条放行（`cat /etc/passwd` 作为一整个词不以路径符号开头），除非同时判「引号里的内容像命令再判一遍」。
   属设计分叉，本轮具名留档，未改。
2. **`$VAR` / `${X}` / 命令替换仍是 named residual**（与上轮同一条），未改。
3. **没有真 agent 回合读数**：判据是「真 Bash 工具跑一次 `cat sub/../../outside/secret.txt`，决定日志出现 deny」。
   本轮内存压力仍高（空闲页 3,714 ≈59 MB、swap 已用 24,235/25,600 MB）⇒ 未启动 Electron；上面是「生成脚本真跑
   （node 子进程 + 真 stdin JSON）」的读数，按「单测不算实机」具名立案。
4. **Windows 读数**：`hasParentSegment` 在 `win32` 同时认 `\`，但本机（darwin）给不出 Windows 读数；该用例在
   `Windows Full Test` 分片里会跑，盘符路径本就由 `looksLikePath` 判（未变）。
5. 未推：本轮 2 笔（`fix` + 本节证据档/计划）叠在此前 12 笔上 = **14 笔**在 `/tmp/ps-exec-1225`；
   `cron_mode` 拦 push，`origin/main` 仍 `b0de11c65` ⇒ 本单元没有新的 CI 读数。
