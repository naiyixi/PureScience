# 最小工具集的真窗口读数：edit / search / list / shell 都在会话工作区上真执行；顺带修掉 `list` 永远报 0 字节（2026-12-08）

对应排期 W1 · #29（最小工具集 read / write / edit / shell / list / search / fetch）。
前一档 `docs/evidence/2026-12-08-builtin-tool-turn.md` §四 ② 自己具名留下的缺口是：
「只跑了 `write` 成功、`read` 失败；`shell` / `search` / `edit` / `undo` / `repo_map` 在真窗口里没有读数」。
本单元把其中三条补到真窗口，并在读数里抓到一个产品缺陷、当场修掉。

## 一 做法（同一支 spec，六个回合）

`e2e/certification/builtin-agent-tool-turn.spec.ts`：提供方仍是 spec 自起的 OpenAI 兼容 SSE 桩，
桩只决定模型「提出哪个调用」；工具执行、结果回喂、行渲染全部是应用代码。
回合按顺序落在**同一个**会话工作区（`…/workspaces/<sessionId>`）上，所以后一个回合读到的就是前一个回合写下的字节。

| 回合 | 模型提出 | 断言 |
| --- | --- | --- |
| 1 | `write agent-note.csv` | 文件在本进程读回逐字节相同（36 字节）；行 `purebio · write` |
| 2 | `read missing-note.csv` | 回喂正文 `[tool] tool "read" failed: … ENOENT …`；行 `purebio · read Failed` |
| 3 | `edit agent-note.csv`（`treated,2` → `treated,3`） | 回喂正文逐字 `edited agent-note.csv`；**磁盘内容变成 `treated,3`**（本进程读回比对）；行 `purebio · edit` |
| 4 | `search pattern="treated"` | 回喂正文 `agent-note.csv:3: treated,3` —— 搜到的是回合 3 写下的那份字节；行 `purebio · search` |
| 5 | `list path="."` | 回喂正文含 `agent-note.csv\t36`（真实字节数）；行 `purebio · list` |
| 6 | `shell command="wc -c < agent-note.csv"` | 回喂正文 `exit 0\nstdout:\n36` —— 与磁盘字节数一致；行 `purebio · shell` |

回合 3–5 以及非 Windows 的回合 6 都断言**不带** `Failed`（徽标只在失败时出现），回合 2 仍断言带 `Failed`：
成功与失败在同一份转录里同时可见，徽标不是常驻装饰。

## 二 读数（本机现取，macOS）

```
[builtin-tool] edit result to the model: edited agent-note.csv
[builtin-tool] edited bytes=36 equals="true"
[builtin-tool] search result to the model: agent-note.csv:3: treated,3
[builtin-tool] list result to the model: agent-note.csv	36
[builtin-tool] shell result to the model: "exit 0\nstdout:\n36"
1 passed (54.0s)
```

（`list` 那一行里的 `36` 是修复后的读数；修复前的同一条输出是 `agent-note.csv\t0`，见 §三。）

| 项 | 读数 |
| --- | --- |
| 该 spec | `1 passed (54.0s)`（六回合，含两次窗口重启前的引导） |
| `src/main/agent-runtime` | 19 files / **164 passed** |
| `src/main/acp` + `src/main/agent-runtime` | 116 files / **1709 passed**（41.6 s） |
| 双 typecheck | node **0** / web **0**（`NODE_OPTIONS=--max-old-space-size=8192`） |
| lint | 三个改动文件 `eslint --no-cache` **0** |
| `build:e2e` | ✓ built in 1m 12s |

## 三 读数抓到的缺陷：`list` 永远报 0 字节，`search` 的体积预算从不生效

第一次跑出来的是这句：

```
[builtin-tool] list result to the model: agent-note.csv	0
```

文件明明是 36 字节。根因在 `src/main/agent-runtime/assemble.ts` 的默认文件系统适配器：

```ts
readdir: async (path) =>
  (await nodeFs.readdir(path, { withFileTypes: true })).map((entry) => ({
    name: entry.name,
    isDirectory: entry.isDirectory(),
    size: 0            // ← 每个文件都是 0
  })),
```

`dirent` 本身不带体积，这个适配器就直接填了 0。两个调用方都把它当真数用：

1. `list` 把它打印在行尾 ⇒ 模型与用户看到的所有文件都是 0 字节；
2. `search` 用它做单文件预算（`SEARCH_MAX_FILE_BYTES = 200_000`）⇒ `0 > 200000` 永远为假，
   **超大文件保护从来没有生效过**，任何体积的文件都会被整个读进内存再逐行匹配。

单测没抓到，是因为测试里的内存适配器自己 stat 了体积（`tools.test.ts` 的 `nodeFs`），
只有「真实文件系统 + 真执行」这一层才会暴露——这正是本轮读数的价值。

### 修法

`readdir` 逐条 `stat` 取真实体积（目录不取），`readdir` 与 `stat` 之间被删掉的条目才回退到 0：

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/assemble.ts` | `readdir` 从「`size: 0`」改为逐条 `stat(join(path, entry.name))`，失败回退 0 |
| `src/main/agent-runtime/assemble.test.ts` | ① 真文件系统用例断言 `list` 行尾是 `sample.ts\t<真实字节数>`；② 新增一例：250 KB 文件里的 `needle` **必须搜不到**（预算生效），并断言返回 `no matches` |

### 变异证据

把 `size: info?.size ?? 0` 改回 `size: 0`，同一支用例：

```
Test Files  1 failed (1)
     Tests  2 failed | 6 passed (8)
```

红的正是这两条：`sample.ts\t36` 对不上、`huge.txt` 被搜了出来。还原后 8 passed。

## 四 边界（具名）

1. **`shell` 在 Windows 上没有 POSIX shell**：运行器 `spawn('/bin/sh', ['-lc', …])`（`sandbox.ts`，`platform !== 'darwin'|'linux'` 时
   走 `kind: 'none'` 但仍用 `/bin/sh`）。`/bin/sh` 在 Windows runner 上不存在 ⇒ 调用回来是 `exit 127`，
   不是字节数。spec 对 `win32` **断言这个具名失败**（`/^exit (127|1|2)/`）并在日志里写明「no POSIX shell backend」，
   **不把它写成通过**。这一格是产品缺口，不是测量手段问题。→ **已由 `docs/evidence/2026-12-09-builtin-shell-windows.md` 补掉**
   （Windows 走 `%ComSpec%` + `cmd.exe /d /s /c`，spec 两平台都断言真实字节数；Windows 读数为 CI 车道）。
2. **`verify` / `undo` / `repo_map` 仍无真窗口读数**（有单测）。`verify` 需要一条 workspace 检查命令；
   `undo` 需要「先改后撤」的两回合；`repo_map` 是纯读。留给下一格。
3. **`fetch` 不在实现里**：#29 的清单写了 `fetch`，但 `createWorkspaceTools` 注册表里没有这个工具
   （`read/write/edit/undo/list/repo_map/search/shell/verify`）。这不是本轮引入的，也没有被任何 UI 宣称；
   口径是「没有这个工具」，不是「有但没测」。
4. **提供方是桩**：不证明某家真厂商对 `tools` 的处理；只证明应用侧的调度、回喂与渲染。
5. **`search` 的跳跃目录与 5000 文件上限**：预算生效后，超限文件被跳过、不计入匹配；但「跳过多少」没有单独报给模型
   （结果里只有匹配行）。这是既有行为，本单元没改。
6. macOS 沙箱是 `seatbelt`：回合 6 的 `wc` 在 deny-by-default、只允许 workspace 写入的 profile 下跑，`file-read*` 全开 ⇒ 能读到文件。

## 五 复跑命令

```bash
npx vitest run src/main/agent-runtime
npm run build:e2e
npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --reporter=list
```
