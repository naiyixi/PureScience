# 设置页的 IPC 通道：一张从契约读、另一张从注册表读，缺一条就点名（2026-12-13）

issue #74 的第三格：把「渲染层调了、主进程没挂」这一类问题一次性挡住。
前两格早已有读数（主进程补挂 `settings:detect-codex`；真窗口 `agent-runtime-repair.spec.ts` 1 passed），
而那一格一直空着，且原先是**手列三条通道**的写法（`ipc.test.ts` 里 `registers the OpenCode /
framework-switch channels`），新增后端时靠人记得补。

## 一 这份守卫比的是哪两张表

| 边 | 来源 | 为什么是它 |
| --- | --- | --- |
| 渲染层能看到什么 | `src/shared/renderer-contract-catalog.ts` 的 `RENDERER_CONTRACT_CATALOG` | preload 的 `renderer-api.d.ts` 与 `web-api-map.generated.ts` 都从这一份生成 ⇒ 它就是「渲染层会调哪些通道」的单一来源，不是手抄清单 |
| 主进程真的挂上了什么 | `src/main/ipc-handler-registry.ts` 的 `listRegisteredIpcChannels()` | 它记录的是**真正交给 `ipcMain.handle` 的通道**（注册顺序），类型系统证明不了这件事 |

比较三条：

1. 契约里 `kind === 'method'` 且通道以 `settings:` 开头的每一条，都必须在注册表里 ⇒ **缺一条就点名**；
2. 契约里 `kind === 'event'` 的设置通道**不得**被当成 invoke 处理器挂上（事件是 `send` 出去的，挂了反而是错的）；
3. 注册表里出现的 `settings:*` 通道必须仍在契约里 ⇒ 通道改名/删除后留下的**死处理器**也会被点名。

## 二 读数（本机现取）

```
npx vitest run src/main/settings/ipc-channel-coverage.test.ts
  Test Files  1 passed (1)     Tests  4 passed (4)

同一趟里读出的两张表规模（临时打印，已删）：
  request=117   event=1   registered=117
  event 通道：settings:install-log
```

117 条请求通道全部有处理器；唯一的设置事件通道 `settings:install-log` 不在处理器集合里（正确——它由
`broadcastToRenderers` 发出去）。

同树的其余设置侧用例一并复跑：

```
src/main/settings/ipc.test.ts + ipc-channel-coverage.test.ts
  + src/main/ipc-handler-registry.test.ts + src/main/settings/application-commands.test.ts
  Test Files  4 passed (4)     Tests  70 passed (70)
```

## 三 两个变异（证明守卫真的会红，而不是恒绿）

| 变异（同一棵树，改完即跑） | 读数 |
| --- | --- |
| 删掉 `ipcMainHandle('settings:detect-codex', …)` —— 即 issue #74 的原始形状 | **1 failed**：`AssertionError: expected [ 'settings:detect-codex' ] to deeply equal []`（4 例里第 2 例） |
| 留一个契约里没有的处理器 `ipcMainHandle('settings:legacy-thing', …)` | **1 failed**：`expected [ 'settings:legacy-thing' ] to deeply equal []`（第 4 例） |

两处变异后都按备份还原，`git diff src/main/settings/ipc.ts` 为空。

## 四 真窗口读数（同树重建后）

```
npm run build:e2e            → 29.58s
npx playwright test e2e/agent-runtime-repair.spec.ts --workers=1
  → 1 passed (12.5s)
```

主进程日志（`test-results/app-process/003-agent-runtime-repair-….log`）：

- `channel: 'settings:detect-codex'` 出现 **16** 次（调用被真的打到并答上了，不是「没触发所以没报错」）；
- 渲染进程侧 `Error invoking remote method` **0** 次；
- **一处必须如实记下的尾巴**：第 16 次之后有一行
  `Error occurred in handler for 'settings:detect-codex': Error: No handler registered for 'settings:detect-codex'`，
  它出现在 `application-shutdown completed` **之后**（同段还先有一行 `ipc handler was slow … durationMs: 105.4`），
  栈落在 `Session.emit` 上。这一条**不是** issue #74 的复现（#74 是每次调用都失败），是**退出阶段**还有一次
  设置页的检测调用落在已拆除的通道上。已在 §六 具名立案，本单元不动它。

## 五 边界（具名）

1. **只覆盖 `settings:*`**。契约里其余能力（`acp` / `artifacts` / `projects` 等）的注册分散在多个模块，
   要做同样的对照得先有一张「哪个模块挂哪些通道」的归属表，本轮不做。
2. 守卫只证明**通道挂上了**，不证明处理器行为；行为各有自己的用例（这一份不替它们背书）。
3. 两条表规模没有钉死（门是 `>100` / `>0` 的自检门）——把 117 写死就又变回手数，正是这条要治的病。
4. 启动期那条自检（`src/main/index.ts` 的 5 秒 setTimeout）仍只列 **6 条安装通道**并只写日志，不判红；
   要不要把它改成读整份契约，属同一类问题的「运行期版」，留给下一轮（要动 `src/main/index.ts`，该文件
   此刻在会话的在制品里）。
5. 真窗口读数只在 macOS 本机取得；Windows 车道的 P0 会跑同一个 spec，读数看 CI。

## 六 具名未办

- **退出阶段的这最后一次检测调用**：`application-shutdown completed` 之后仍有一次 `settings:detect-codex`
  进入处理器并以 `No handler registered` 收尾（见 §四第三条）。它不影响任何功能读数（spec 绿、渲染侧零错误），
  但它是「关闭期间还往已拆除的桥上打一次」的真实痕迹，立为下一轮候选。
