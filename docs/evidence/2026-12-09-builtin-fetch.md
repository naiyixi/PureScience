# `fetch` 上岗：最小工具集的最后一件，在真窗口里读到一个「段落粘在一起」的缺陷（2026-12-09）

对应排期 W1 · #29（最小工具集）。上一档 `docs/evidence/2026-12-09-builtin-shell-windows.md` §三⑤ 与
`docs/evidence/2026-12-08-builtin-tool-set.md` §三② 都具名写着「`fetch` 在注册表里不存在——口径是『没有这个工具』，
不是『有但没测』」。本单元把它补上，并且**先取读数、再据读数改**：第一趟真窗口读数里，页面段落被拼成了
`Abstracthazard ratio 1.84 …`（`textContent` 没有布局概念），这不是含不含关键字的问题，是模型会读到的文本质地问题。

## 一 缺口与口径

- 排期 N6 点名的最小工具集是 `read / write / edit / shell / list / search / fetch`；本单元之前注册表里是
  9 个（`read / write / edit / undo / list / repo_map / search / shell / verify`），**没有 `fetch`**。
- 本单元不新造网络栈：走应用自己的 Electron `net`（`src/main/skills/net-fetch.ts`，与 GitHub 技能导入、审阅者
  取外部来源同一个栈），因此系统/VPN 代理与其它出站请求走同一条路。
- 也不新造权限面：`fetch` 在权限词汇里是**新的一类 `network`**——文件夹授权不覆盖它（`coveredByGrant` 只认
  read/write），要放行必须由权限档或一次审批决定；这与 `shell` 不进 grant 的口径一致。
- 网络白名单：进程内的 `net.fetch` 不继承子进程的 `HTTP_PROXY` 环境，所以**不能**假设 egress 代理会自动拦住它。
  新增 `isEgressHostAllowed()`，`fetch` 在每次拨号前（包括每一跳重定向）问它：deny 名单无条件拒绝；限制开启时
  只放行 allowlist；被拒时错误里点名「Settings → Network restrictions」，不静默绕过。

## 二 交付

| 文件 | 改动 |
| --- | --- |
| `src/main/agent-runtime/tools.ts` | `FetchResult` 类型 + `fetchUrl` 注入缝；`fetch` 工具（`requiredArguments: ['url']`，60 s 预算），**只在组合根接了 fetcher 时注册**（与 `generate_image` 同一口径：不会成功的工具比没有更糟） |
| `src/main/agent-runtime/gate.ts` | `ToolCapability` 增 `'network'`；`fetch → 'network'`；`coveredByGrant` 不覆盖它 |
| `src/main/agent-runtime/assemble.ts` | `fetchUrl` 选项透传；系统提示补一句「查网页用 `fetch`，引用时写 URL」 |
| `src/main/acp/builtin-web-fetch.ts`（新） | 生产 fetcher：http(s) only、拒绝 URL 内嵌凭据、拒绝 deny 名单与非 allowlist 主机、**逐跳重定向检查**（上限 5）、20 s 超时、2 MB 字节上限、12k 字符输出上限、HTML → 可读文本（JSDOM，不执行脚本；块级元素换行） |
| `src/main/net/egress-runtime.ts` | `isEgressHostAllowed(host)`：deny 名单无条件、限制开启时按 allowlist（含隐式主机）判定 |
| `src/main/acp/runtime-composition.ts` | 进程内建一份 `createBuiltinWebFetcher()`，`builtinTurn` 传给 `createPureBioAgent({ fetchUrl })` |
| `src/main/acp/builtin-web-fetch.test.ts`（新） | 11 例：HTML→文本并丢弃脚本/样式、块级段落分行、纯文本原样、非 http(s)、URL 凭据、非 allowlist 主机（且**未发请求**）、重定向后复查主机、跟随一跳、字节上限、字符上限、超时 |
| `src/main/agent-runtime/tools.test.ts` | 3 例：未接缝时**没有** `fetch`、结果串（状态/类型/字节/正文）、输出按 `maxOutputBytes` 截断并自述 |
| `src/main/agent-runtime/gate.test.ts` | 1 例：`auto-edit` + 覆盖工作区的 grant 仍要审批，能力记 `network` |
| `e2e/certification/builtin-agent-tool-turn.spec.ts` | 九回合扩到十回合：回合 10 `fetch` 读本进程起的 loopback 页面（`/abstract`）；断言模型收到 `HTTP 200` / `text/html` / 页面自己的句子与数字、**段落间有换行**、且不含 `<html`/`<script`/脚本正文；行 `purebio · fetch` 不带 `Failed` |

## 三 读数（本机现取，macOS，2026-12-09 06:3x CST）

**十回合真窗口 spec**（`npx playwright test e2e/certification/builtin-agent-tool-turn.spec.ts --workers=1 --reporter=line`，
先 `npm run build:e2e`）：

```
[builtin-tool] fetch result to the model: fetched http://127.0.0.1:49830/abstract — HTTP 200, text/html, 179 bytes

Abstract
hazard ratio 1.84 (95% CI 1.21-2.79)
n = 240
[builtin-tool] fetch row: purebio · fetch / Input{ "url": "http://127.0.0.1:49830/abstract" }Outputfetched http://127.0.0.1:49830/abstract — HTTP 200, text/html, 179 bytes Abstract hazard ratio 1.84 (95% CI 1.21-2.79) n = 240
1 passed (26.3s)
```

（行详情面板会把空白折叠成空格，这是既有渲染行为；模型收到的正文是带换行的——断言 `Abstract\nhazard ratio 1.84`
就在这条读数上。）

**第一趟读数（同一 spec，修前）**：`fetch result to the model: fetched http://127.0.0.1:49736/abstract — HTTP 200,
text/html, 179 bytes` 后接 `Abstracthazard ratio 1.84 (95% CI 1.21-2.79)n = 240` —— 段落与标题粘连。原因：
JSDOM `textContent` 不表达布局。修法：块级元素后补换行、表格单元格补空格，再收敛多余空白；单测与真窗口各钉一条。

| 项 | 读数 |
| --- | --- |
| `src/main/acp/builtin-web-fetch.test.ts` | 11 passed |
| `src/main/agent-runtime` + `src/main/acp` 定向 | 118 files / **1732 passed / 3 skipped**（19.5 s） |
| 双 typecheck | node **0** / web **0**（`NODE_OPTIONS=--max-old-space-size=8192`，默认堆下 tsc 会先 OOM） |
| eslint（10 个改动文件，`--no-cache`） | 0 |
| `build:e2e` | ✓ 22.60 s |

## 四 边界（具名）

1. **读数是 loopback**：页面由测试进程自己起（`127.0.0.1`），证明的是应用网络栈 + 接线 + 文本归约；**没有**对公网
   站点取读数（本机代理可用，但公网站点内容会变，不适合做判据）。公网路径的失败面（DNS、TLS、403）由既有
   `describeEgressFailure` 负责，不在本单元。
2. **不是浏览器**：不执行脚本、不取子资源、无 cookie/登录态；需要登录的页面会拿到登录页。二进制/PDF 不做解析，
   会按可读文本上限截断。
3. **权限门仍是路径作用域**：生产 `createScopedWorkspaceGate` 对无 path 的工具（`fetch`/`shell`/`verify`）一律放行；
   三档 + `ApprovalRequester` 仍未接生产（N8 的缺口）。`fetch` 的 `network` 能力在 `gate.ts` 的通用门里已成立并有
   单测，但生产还没用它。台账 N6 因此保持「部分」，只把缺口的名字换掉。
4. **egress 判定是进程内复刻**：`isEgressHostAllowed` 用与代理相同的 `isHostAllowed`/`isHostDenied` 语义，但代理还
   支持「被拦时问用户」；内置回合没有审批卡，所以这里是**拒绝**而不是询问。两者会不会漂移由单测与共享函数约束，
   没有做端到端对照。
5. **重定向逐跳检查**，但请求头/Cookie 不跨跳保留语义由 `net.fetch` 决定；跳数上限 5。
6. `fetch` 只在组合根接了 fetcher 时存在；一次性运行（测试、脚本）不接线则模型看不到这个工具（单测钉住）。
