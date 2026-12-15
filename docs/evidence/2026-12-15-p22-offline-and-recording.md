# P22 收尾两项：OS 级封网（真断网等效）+ 界面录像归档（2026-12-15 读数）

沙箱仍是那份打包版 v3.2.0；`/Applications/PureScience.app` 未动，系统网络未动。

## 一 真断网等效：进程树在内核层面被禁网（不是代理封端口）

用的是 macOS `sandbox-exec` 的 profile `/tmp/ps-p22/deny-net.sb`：
`(deny network*)` + 只放行 `localhost:*` 回环、unix socket 与 network-inbound。
先用 curl 证伪/证真这个 profile：

```
sandbox-exec -f deny-net.sb /usr/bin/curl https://purescience.work/...  →  curl: (7) Failed to connect ...  in-sandbox=000
同一命令在沙箱外                                                          →  curl-outside=200
sandbox-exec -f deny-net.sb curl http://127.0.0.1:9337/json/version       →  200（回环仍通，CDP 能用）
```

起应用（新数据根 `/tmp/ps-p22/storage-off2`，新 `--user-data-dir=udd6`）：

```
sandbox-exec -f deny-net.sb env PURESCIENCE_E2E_STORAGE_ROOT=/tmp/ps-p22/storage-off2 \
  Applications/PureScience.app/Contents/MacOS/PureScience --no-sandbox --disable-gpu \
  --user-data-dir=/tmp/ps-p22/udd6 --remote-debugging-port=9338
```

**套壳踩的三下（留给后面做同款验收的人）**：

1. 直接套 `sandbox-exec` 起 Electron → `Failed to initialize sandbox`（Chromium 自己的沙箱和 OS 沙箱撞），
   加 `--no-sandbox --disable-gpu` 才起得来（只影响这个验收实例）。
2. 起不来第二种：`Failed to bind() …/SingletonSocket: Operation not permitted`，profile 里要加
   `(allow network-bind (local unix-socket))`。
3. 第一次写 `(allow network* (local ip "*:*"))` 会把外网也放进来（curl 仍 200）——`local ip` 匹配的是
   连接的本地端，等于全放行；改 `network-inbound` 才真封外网。

### 断网下的读数

| 步骤 | 读数 |
| --- | --- |
| 首启 | 进 FIRST-TIME SETUP，第 1 步 Environment 三项 READY |
| 第 2 步 Agent runtime | `INSTALLED · 3`：Claude Agent v2.1.212（Active，`/opt/homebrew/bin/claude`）、OpenCode v1.19.3（`/opt/homebrew/bin/opencode`）、CodeBuddy v2.179.2（`~/.local/bin/codebuddy`）；`AVAILABLE · 4`：PureBio-agent(built-in, 关) / Codex 未装 / Hermes 未装 / DeepSeek Harness 未装 |
| 断网下点 Install（Codex） | 弹出安装源菜单 `Install source: App-managed download (recommended) / npm (global install)`；选 App-managed 后 IPC `settings:install-codex` **66.6 ms** 返回，之后 **48 s 内界面没有任何变化**：没有错误文案、没有「进行中」、没有 toast |

最后一条是**真缺口**：断网时安装源走不通，界面既不报错也不显示进度，用户只会觉得按钮没反应。
记到 `known-limitations` 待办里（未改台账计数，只在本档与排期 §6 立案）。

另：这个全新 profile 的界面是**英文**（向导全程英文），上一轮用过的 profile 是中文；
界面语言由 profile/设置决定，不在数据根里。

## 二 录像归档

三段 mp4 落在 `docs/evidence/media/`（1280×830，h264 crf 30，逐帧截屏 1.8 fps 合成）：

| 文件 | 时长 | 帧 | 大小 | 内容 |
| --- | --- | --- | --- | --- |
| `01-offline-wizard.mp4` | 12.8 s | 23 | 87,690 B | 断网首启：Environment READY → 第 2 步运行时列表（INSTALLED · 3） |
| `02-offline-install-attempt.mp4` | 47.2 s | 85 | 69,363 B | 断网下点 Install → 安装源菜单 → 选 App-managed → 无反馈（48 s） |
| `03-ui-replay-r1.mp4` | 39.4 s | 71 | 43,590 B | 在线实例：`重放` 页签 → `运行重放` → 判词出现 |

录制方式：Playwright 连 CDP，每 ~450 ms 截一帧 app 画面（`page.screenshot`），
ffmpeg `-framerate 1.8` 合成 —— **CDP `Page.startScreencast` 在被遮挡窗口不出帧**（第一次只拿到 1 帧），
所以改用定时截屏。没有录整机屏幕（不碰用户桌面），只有应用窗口。

### 这一段的重放读数（第二次跑）

```
复现：所有可比对的产物逐字节一致。 / 重跑：现算一遍 / 记录自一次真实执行 /
本次重放与这个版本记录的环境一致（环境指纹相同）。· 清单 ecdad4b82546d034ba97a89a765a4ed233232d3e1b7fb9d6cc48965dd905a328
经 notebook:python · 退出码 0 · 21165 ms / 比对的文件 km.png 一致
```

对照上一趟：判词相同，但**「清单」哈希不同**（2f0d9664… vs ecdad4b8…）、耗时 40727 ms vs 21165 ms。
界面判的是产物比对（km.png 一致）；「清单」这一串是什么口径（每次重放自己的清单？）**没查清**，先记为待查，
不当成缺陷也不当成通过。

## 三 仍没做的

- **整机真断网**（拔网/关 Wi-Fi）：没做，只做了进程树内核级禁网（已比代理法强一档，但不是整机）。
- 录像只有画面，没有时间戳叠加/旁白；断网那两段界面是英文。
- 断网下模型调用那一路没单独测（模型本来就要网，断网必然是失败路径）。
