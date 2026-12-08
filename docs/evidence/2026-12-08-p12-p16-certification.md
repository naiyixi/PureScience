# P12 / P16（配对）实机认证（2026-12-08）

同批跑了 4 份认证 spec，这里记两条绿的与两条"环境前置未满足"的——不把跳过读成通过。

## 实测命令与读数

```
npx playwright test e2e/certification/citation-graph.spec.ts \
  e2e/certification/analysis-samples-notebook-channel.spec.ts \
  e2e/certification/remote-pairing.spec.ts \
  e2e/certification/remote-job-cancel.spec.ts --reporter=list
```

| 项 | 结果 | 读数 |
| --- | --- | --- |
| P12 交互式引文图 | ✅ **passed 26.8s** | `re-centres on a real work surfaced by the walk, then returns to the original record` |
| P11 三类分析样例 | ⏭ skipped | `staged sample environment missing at /tmp/ps-p11/runtime/envs/default-python/bin/python` |
| P16 remote-job-cancel | ⏭ skipped | `no user-mode sshd on 127.0.0.1:<port>` |
| P16 配对重进 | ✅ **passed 21.9s**（修端口后） | 见下 |

## P12 判据核对

判据（`docs/plan-2026-11-28-three-axis-release-train.md` §6）：**真机点开文献出双向图；能重定中心并回到原文献**。

spec 名与断言就是这两件事：`re-centres on a real work surfaced by the walk, then returns to
the original record`。真窗口、真文献库、走的是应用自己的引文图面，26.8 s 内走完双向展开 → 重定
中心 → 回原记录。**判据满足**，不再作为"未开工"项。

## P16 配对：先红后绿，红的原因不是产品

第一次跑红在 `:64`：

```
- Expected  - 2
-   "enabled": true,
-   "lifecycle": "running",
+   "enabled": false,
+   "lifecycle": "error",
```

加一句 snapshot 读数就拿到应用自己的原因：

```
[p16-pair] setMode={...,"enabled":false,"lifecycle":"error",
  "error":"listen EADDRINUSE: address already in use 127.0.0.1:44100", ...}
```

`44100` 是 web 服务的默认端口，占它的是**另一个 checkout 的 dev 实例**
（`/Users/totota/purescience`，PID 41411，从周日就跑着）。所以这不是 remote-access 的缺陷，
而是认证 spec 依赖了一个固定端口。

改法（只改 spec，不杀用户进程、不改产品默认值）：spec 启动前向 OS 要一个空闲端口，经产品自己的
`PURESCIENCE_WEB_PORT` 交给被测应用，再用同一个端口发起配对请求。

```ts
const pickFreePort = async (): Promise<number> => /* listen(0) 取端口再关掉 */
test.beforeAll(async () => {
  remotePort = await pickFreePort()
  restoreEnvironment = scopeEnvironmentToThisSpec({ PURESCIENCE_WEB_PORT: String(remotePort) })
})
```

复跑：

```
[p16-pair] setMode={"mode":{"mode":"remoteit","enabled":true,"lifecycle":"running",
  "remoteIt":{"installed":true,"loggedIn":true,"registered":true,
  "service":{"id":"app-service","host":"127.0.0.1","port":63051,"enabled":true,"ready":true}}, ...}}
  1 passed (21.9s)
```

即：`setMode('remoteit')` 起得来、service `ready:true`、配对请求被 surface、批准后信任浏览器落库、
重启后仍 `enabled:true / lifecycle:'running'` 且原 session cookie 还能拿 `/api/bootstrap` 200。

**P16 的配对半边因此判已验收**；P16 的作业侧（K8s / HF Jobs / Ray 各跑一个真作业并回取产物）仍未做，
它要的是真集群/额度，不属于这份 spec 能证明的范围。

## 两条 skip 的性质（不要读成"已做"）

- **P11**：spec 需要一个已 stage 的样例运行时 `/tmp/ps-p11/runtime/envs/default-python/bin/python`（numpy/pandas 等）。本机没有 —— 属环境前置。下一轮用 curated pack（零下载）把它建出来再跑。
- **P16 取消**：需要一个 user-mode sshd 在 127.0.0.1 上接受连接，本机没起。要么在容器/CI 里给，要么明确标注该项只能在带 sshd 的机器上认证。

## 附带记下的一条性能观察（不并入 P8）

同批运行的主进程日志里，322 MB 名字环境前缀的尺寸探测把别的读一起拖慢：
`runtime:list-package-counts` 10.5 s / 16.3 s / 20.2 s，`runtime:list-environments` 2.1 s。
在这台 `loadAvg1m` 14–30 的机器上，首次打开 Settings → Runtimes 会显得卡。归性能账，单独处理。
