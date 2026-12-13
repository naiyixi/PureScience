# 下载满字节之后文件不见了：重试预算有，但这一类没花

2026-12-13。对象：`src/main/update/electron-updater-strategy.ts`（原地更新的下载生命周期）。

## 一、读数（装机版 3.1.1，`~/Library/Logs/PureScience/main.log`，现取）

```text
2026-12-10T08:01:56.607Z info main        app starting { version: "3.1.1" … }
2026-12-10T08:02:09.808Z info update      operation started { operation: "update-download" … }
2026-12-10T08:14:09.801Z error update     operation failed { downloadedBytes: 296870891, totalBytes: 296870891,
                                            lastProgressAgoMs: 47, phase: "transfer",
                                            phaseDurations: "transfer=719991ms", outcome: "failed",
                                            durationMs: 719993, errorCategory: "not-found" }
2026-12-10T08:14:09.803Z warn ipc         ipc handler was slow { channel: "update:download", durationMs: 719990.4 … }
2026-12-10T10:04:41.154Z info update      operation started { operation: "update-download" … }   ← 用户自己又点了一次
2026-12-10T10:16:49.504Z info update      operation completed { operation: "update-download", outcome: "ready", durationMs: 728350 }
```

同一份日志里全部 `update-download` 记录（按时间）：

| 时刻（UTC） | 结局 | 用时 | `errorCategory` | 重试额度 |
| --- | --- | --- | --- | --- |
| 11-28 15:49 | ready | 34.3 s | — | — |
| 12-01 02:41 | ready | 718.2 s | — | — |
| 12-02 04:04 | **failed** | 256.7 s | `network` | `attempts=2 / attemptsUsed=2`（重试**花掉了**） |
| 12-02 04:40 | ready | 728.2 s | — | — |
| **12-10 08:02** | **failed** | **720.0 s** | **`not-found`** | **没有这一对字段 ⇒ 第一次尝试就结束** |
| 12-10 10:04 | ready | 728.4 s | — | — |

两条判据把成因钉住：

1. **字节到齐了**：`downloadedBytes == totalBytes == 296,870,891`，且 `lastProgressAgoMs: 47` —— 最后一块是
   47 ms 之前落下的。失败点在传输**之后**（`electron-updater` 校验它刚写下的那份文件时）。
2. **不是网络，也不是 feed**：`errorCategory: "not-found"` 在日志分类器里只来自 `ENOENT` / `ENOTDIR`
   （`src/main/logger.ts` 的 `categoryForSystemCode`），即**本机文件系统**。

⇒ 形状是「12 分钟下满 → 那份文件在当时不存在了」。`electron-updater` 失败即删临时件、没有续传
（`DownloadedUpdateHelper` 的 `createTempUpdateFile` + `AppUpdater.executeDownload` 的 `removeFileIfAny`），
所以唯一出路就是**重新下一次**——用户 2 小时后自己点了一次，728 秒就完成了。

## 二、缺陷：预算在，判据把它排除了

下载生命周期的重试预算早就存在（`DEFAULT_DOWNLOAD_ATTEMPTS = 2`，2026-11-23 落地，同一天 12-02 那趟
`network` 就是靠它花掉的），但可重试集合是 `RETRYABLE_TRANSFER_FAILURES = [connection-reset,
network-changed, network-timeout]` —— 全是「socket 死了」，`not-found` 不在里面，理由是它读起来像
「路径配错了」。

这条理由对**没有字节**的 `ENOENT` 成立，对**满字节之后**的 `ENOENT` 不成立：那次传输证明目录当时是好的
（临时件被写进去了 296 MB），此后文件消失只可能是进程外面动的手（缓存清理器、系统清理、磁盘写满后被清）。
两种情况在日志里同一个 `errorCategory`，区别只有一个：**进度有没有到过 0 以上**。

## 三、改动（`src/main/update/electron-updater-strategy.ts`）

| # | 改动 | 为什么 |
| --- | --- | --- |
| 1 | 新增 `lostArtifactAfterProgress(category, sample)`：`not-found` 且已收字节 > 0 | 把「路径不存在」与「文件在传输中消失」分开，判据是进度而不是类别 |
| 2 | 重试分支改成 `isRetryableTransferFailure(...) \|\| lostArtifact`，并给这一支单独的日志句：`update download lost its artifact after the transfer finished; restarting it` | 读日志的人不该去猜「mid-transfer」里到底传了没有；这一句直接说满字节之后丢件 |
| 3 | 新增 `vanishedArtifactFields(error)`，把 `errorCode`（`ENOENT`/`ENOTDIR`）与 `missingFile`（**只有 basename**）写进诊断行 | 上一次读数只有类别，无法回答「哪个文件没了」。basename 足够定位，且不把家目录带进日志 |
| 4 | 失败行（重试用尽/不重试时）也带这两个字段 | 下一条 `not-found` 不必再猜 |

`missingFile` 只取 `path.basename(error.path)`；出错时（getter 抛、非对象）返回 `{}`，行为与改动前一致。
没有新增用户可见文案 ⇒ 不涉及九语。

## 四、本机读数

| 环 | 读数 |
| --- | --- |
| 定向：`vitest run src/main/update/electron-updater-strategy.test.ts` | **59 passed**（57 旧 + 2 新） |
| 定向：`vitest run src/main/update src/main/net` | **21 files / 300 passed** |
| 新用例 1 | 满字节后 `ENOENT`（带 `path`）⇒ **真实起第二次**（`starts=2`）、状态回 `ready`、日志出现一次 `lost its artifact … restarting`，字段 `attempt=1 / attempts=2 / downloadedBytes=100000 / totalBytes=100000 / errorCode=ENOENT / missingFile=temp-PureScience-0.3.0.zip`，且整条记录**不含 `/Users/`** |
| 新用例 2 | 零字节 `ENOENT` ⇒ **不重试**（`starts=1`）、状态 `error`、没有 restart 行；失败行仍带 `errorCode` 与 `missingFile` |
| 变异 ①（`lostArtifactAfterProgress` 恒 `false`） | **1 failed**（正是用例 1），还原后 59 passed |
| 变异 ②（去掉失败行的 `vanishedArtifactFields`） | **1 failed**（用例 2 的最后一条断言），还原后 59 passed |
| `tsc --noEmit -p tsconfig.node.json` | **EXIT=0**（0 行输出） |
| `tsc --noEmit -p tsconfig.web.json` | **EXIT=0**（0 行输出） |
| `eslint --no-cache` 两个改动文件 | **0 error / 0 warning**（首轮两条 prettier 折行警告已就地修掉） |
| `bash scripts/pre-push-checks.sh` | **EXIT=0**（八段全过，本次新增/改动 4 个文件 lint 0 problems） |

## 五、边界（不许读成更强）

1. **没有打包版读数**：本机造不出「满字节之后文件被外部删掉」这一幕，判据是下一次真机日志里出现
   `update download lost its artifact after the transfer finished; restarting it` 且随后同一次下载
   `outcome: "ready"`；或失败行带 `errorCode` / `missingFile`。
2. **仍然回答不了「谁删的」**：本轮只把「哪个文件、什么错误码」写进日志，删除者（缓存清理器/系统清理/磁盘）
   不在应用可观测范围内。这条边界写在读数旁边，不推断。
3. **重试是从 0 开始**：`electron-updater` 失败即删临时件，所以第二次仍是完整下载（真机上约 12 分钟）。
   本改动省掉的是「用户发现并手动点一次」，不是那 12 分钟。
4. **`EPERM` / `EACCES` 不进这一支**：Windows 上 rename 的瞬时锁已有自己的重试（settings 那条线），下载路径
   遇到 `permission` 仍是直接失败 —— 那类故障重下一次不会变好。
5. **日志里那些「慢」不能用**：同一批日志里 `sessions:save-session` 最长 785,020 ms、`notifications:get-snapshot`
   最长 76,985 ms，但同一时段的 `loadAvg1m` 是 74–86（会话在并行跑构建）⇒ 该窗口的性能读数是**被污染的仪器**，
   本轮不拿它当证据、也不据它立项。
6. `not-found` 只在装机的 3.1.1 上出现过一次（上表），本改动上线后第一次真实复现才算闭环。
