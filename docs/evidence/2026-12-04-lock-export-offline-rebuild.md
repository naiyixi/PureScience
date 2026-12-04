# 环境 lock：从已装的 prefix 导出，在断网的机器上还原（P8 实机读数）

日期：2026-12-04
环境：macOS 27.0.1 / arm64，Electron 由 `out/` 直起，`PURESCIENCE_STORAGE_ROOT=/tmp/ps-p8-iso`（隔离根，未碰用户的 `~/.purescience`）

## 为什么要有这一步

N17 的 ✅ 是「导入外部 lock → 真建环境」。它不覆盖「本应用导出的 lock 能不能在另一台机器还原」——
一条更长的链路，也是这个功能存在的理由。本轮把这条链路走完，并把三件事分开取证：入口、执行、数据。

## 1. 入口（真界面点击，不是直接调 API）

`设置 → 运行时` 列出两个命名环境，每行一个「导出 lock」按钮：

```
rows: kras-chart (python, 就绪, /tmp/ps-p8-iso/runtime/envs/kras-chart/bin/python, 328.6 MB)
      structure-recognition (python, 就绪, …/structure-recognition/bin/python, 98.9 MB)
```

点第一行的按钮后，DOM 读数为：

```json
{"buttons": [{"text": "正在导出…", "disabled": true}, {"text": "导出 lock", "disabled": true}], "notice": "busy"}
```

即：点击进到了主进程，界面转 busy、整表禁用，主进程停在系统保存框上。

> 截图不可用：本进程没有屏幕录制权限（`screencapture` 报 `could not create image from display`），
> 键盘也不可用（`osascript` 被 TCC 拒：`不允许发送按键 (1002)`）。因此上面的 DOM 状态是本轮入口的证据形态；
> 保存框之后的「写文件」一步是手动路径，本轮未点完，改用同窗口的桥取值（下节）。

## 2. 执行（同一个窗口、同一份代码，真 micromamba）

`window.api.runtime.exportLock({name:'kras-chart', languages:['python']})`：

```json
{"status":"exported","language":"python","prefix":"/tmp/ps-p8-iso/runtime/envs/kras-chart",
 "packageCount":84,"parsedLines":84,
 "firstLine":"https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge/osx-arm64/_openmp_mutex-4.5-7_kmp_llvm.conda#a44032f282e7d2acdeb1c240308052dd"}
```

锁文本是 `@EXPLICIT` + 84 条 `<url>#<md5>`，来自 `micromamba list --prefix … --explicit --md5` 的现读。

反向对照（同一窗口、另一个环境）：`structure-recognition` 导出成功，但预检说

```json
{"total":18,"cached":13,"missing":["libexpat-…","libpython-…","libsqlite-…","openssl-…","python-…"],"offlineRestorable":false}
```

## 3. 数据（断网重建，真跑解释器）

`bash scripts/check-offline-lock-rebuild.sh kras-chart`

```
lock: 84 packages from /Users/totota/.purescience/runtime/envs/kras-chart
cached here: 84 / 84 (missing 0)
--- create with the network denied
create: exit 0
--- run the rebuilt interpreter with the network denied
python 3.12.13 | ssl 3.6.3 | sqlite 3.53.4
offline rebuild of kras-chart: OK
```

断网由 `sandbox-exec -p '(version 1)(allow default)(deny network*)'` 保证：建环境与跑解释器两步都在封锁内。

同一个脚本对 `structure-recognition` 会**拒绝**（`exit 3`），行数与预检完全一致（13 命中 / 5 缺）：
「这台机器现在做不到」是一个答案，不是一个被吞掉的错误。

## 4. 本轮修掉的缺陷（为什么单测绿了还要跑真机）

真窗口第一次调用报：

```
Error invoking remote method 'runtime:export-lock': Error: No handler registered for 'runtime:export-lock'
```

根因：这条命令同时活在两处 —— 应用命令组（喂本地 Web 面、远端拒绝清单、以及那些计数断言）
和 `src/main/notebook/runtime-ipc.ts` 的 `ipcMainHandle` 安装器（renderer 的 invoke 真正打到的地方）。
只加了前者，于是**每一份清单测试都是绿的，而界面根本调不通**：清单数的是「组里有什么」，
没人数「通道挂没挂」。修复见 `runtime-ipc.ts` 与 `runtime-ipc.test.ts` 的精确通道清单。

## 5. 边界（这份证据不说明什么）

- 没有在**另一台机器**上还原。本轮的「另一台」是同一台机器上的空目录 + 断网 + 独立包缓存。
- 保存框那一跳没有点完（TCC 限制）；落盘字节由桥取值代替，未验证 `apps/save-file` 的写盘分支。
- `offlineRestorable` 只回答「本机缓存够不够」，不承诺环境能用；能用与否由第 3 节的重建 + 真跑回答。
- 并行跑全量单测与 Electron 时，`global-search-cjk-bench` / `hermes-certification` / `GlobalSearchDialog`
  会因负载超时；单独重跑全绿，属噪声而非代码。
