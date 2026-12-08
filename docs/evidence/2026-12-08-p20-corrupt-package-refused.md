# P20：坏包被拒 —— 真窗口读数（2026-12-08）

判据（台账）：**断网机器装得上、升得动、坏包被拒**。这一轮把第三项做成了真读数，并把读者看到的话改对。

## 一、坏包被拒（本轮实测，26.7s）

新用例：`e2e/certification/update-manual-install.spec.ts` →「a package that does not match the manifest digest is refused and named」。

做法：清单里钉一个**错的** sha256，网络上发的仍是真字节（这正是镜像同步坏了/上传被截断的样子），
然后走真实 UI：设置 → 通用 → 立即检查 → 更新到 4.0.0 → 下载更新。

```
[update-cert] state=error reason=integrity digest=c7773bcf11f5 served=755682d23142 wrote=none failures=1
✓ 1 passed (26.7s)
```

断言的都是"没有发生"的事，不是提示语自己说的：
- 对话框 `alert` 可见且含新的完整性句子；
- `update-ready-hint` **不存在**、`Open installer` 按钮**不存在**；
- 目标文件**没有落盘**，连 `.part` 都没有（下载器在 checksum 失败时会先清 `.part` 再抛错）；
- 启动日志里有失败记录：`failures=1`。

同文件另外两例一起跑，确认没被我改动碰坏：**3 passed (1.6m)** ——
happy path 24.8s（`state=ready … sha256=755682d23142 installer=yes updateFailures=0`）、
连接重置 50.0s（`reason=reset tokenOnScreen=no`）。

## 二、顺手改对的一句话（这才是本轮的产品改动）

改之前，digest 对不上时 `describeUpdateFailureReason` 会落到 `unknown`，读者看到的是
**「更新失败，本应用无法确定原因」**——而真实情况是应用**非常确定**：文件到了、哈希不对、什么都没装。

改动：

1. `src/shared/update.ts`：`UpdateFailureReason` 增 `'integrity'`，注释写明它不是传输族；
2. `src/main/update/failure-reason.ts`：在 token/egress 分类**之前**先走因果链，命中
   `DownloadChecksumError`（`net/resilient-download.ts:281` 抛的那个）即返回 `integrity`；
3. `src/renderer/src/components/UpdateDialog.tsx`：`FAILURE_KEYS` 补一条（这个 Record 是
   `satisfies Record<UpdateFailureReason, string>`，漏了就是类型错误）；
4. 九种语言补 `update.failure.integrity`（中/繁/英/德/西/法/日/韩/俄）。

单测：`failure-reason.test.ts` 新增一例，直抛与**包一层 cause** 两种形状都必须读成 `integrity`。
`vitest src/main/update + i18n + UpdateDialog.render` = **279 passed**；tsc node/web 双 0。

## 三、这份记录**不**证明的事

- **「断网机器装得上」没有读数**：本机有网；真断网安装要么用一台断网机器，要么至少在一次启动里
  屏蔽网络并把首次运行走完，这一轮都没做。
- **「升得动」没有读数**：需要一个已签名、版本更高的真安装包（4.0.0 只是清单里的版本号，产物是
  64 KiB 的确定性字节）。签名/公证那条链在发版 lane 上有，但不是这条 spec 的读数。
- **签名被篡改的包没测**：本轮拒的是「按清单的哈希不符」。一个签名无效/未公证的 `.dmg` 会被 macOS
  在打开时拒绝，那条路径的真机读数不在本轮范围内（`update.apply` 的 `open-failed` 分支有单测，
  没有实机）。
- 网络层走的是 fixture 的 `net.fetch` 替换（这是既定做法，包级路由拦不到主进程请求），
  但**哈希校验、落盘、状态广播、对话框渲染全是被测代码本身**——断言是"文件不在"，
  不是"应用说它失败了"。
