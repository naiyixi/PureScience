# P20b 断网首启：断网确实发生了，但读数被系统缓存吃掉了（2026-12-08）

用户在自己机器上跑 `offline-gatekeeper.sh`（sudo 要密码，脚本由他执行），原始输出在
`/tmp/p20b/offline-readings.txt`。这份记录把「量到了什么」和「这一格能不能算数」分开写。

## 真跑到的部分

```
net_before=200                                          ← 断网前网络通
pfctl: pf enabled                                       ← 全出站 drop 生效
net_during=000                                          ← 断网期间确实不通（这一条是硬的）
[restore] pf 已关闭、规则已清空
net now = 200                                           ← 恢复后网络通（trap 生效，未留后遗症）
```

## 读数 A：无票据的 .app，断网下被判 accepted

```
/tmp/p20b/fresh-copy/PureScience.app: accepted
source=Notarized Developer ID
spctl_A_exit=0
```

这份 app 是**从 dmg 解开、`stapler validate` 明确说没有票据**的那一份。断网状态下它仍然被判
`accepted / Notarized Developer ID`——**这不是"票据生效"，是 syspolicyd 复用了之前联网判定留下的
缓存**（同一份 cdhash 在这台机器上已经联网评估过）。

所以：**这一格不成立，不能拿来说"断网装得上"**。缓存让我分不清"票据挡住了"还是"记忆挡住了"。

## 读数 B：没跑成

```
mounted=
读数 B 跳过：dmg 没挂上
```

`hdiutil attach -quiet` 在这个脚本里没吐出可解析的挂载点（`-quiet` 抑制了那行）。脚本自身的 bug，
下一次要改成 `hdiutil attach -nobrowse` + 解析 `Apple_HFS/Apple_APFS` 行。

## 结论

| 格 | 判定 | 理由 |
| --- | --- | --- |
| 断网本身能复现、能恢复 | ✅ | `net_during=000` → `net now=200`，trap 与看门狗都在 |
| 断网首启（从 dmg 装） | ⚠️ **未能证明** | 判定来自缓存，不能归因于票据；B 格因脚本 bug 未跑 |
| 票据在 dmg、不在 .app | ✅ 已证 | 前一份证据 `stapler validate` 两处输出 |

## 要让它变成可证明，只有两条路

1. **给 .app 也 staple**（构建期 afterSign 里对 `PureScience.app` 跑一次 `xcrun stapler staple`）。
   这样"拷贝 .app 到离线机器"和"从 dmg 装"两条路径都有票据，判定不再依赖缓存。
2. **在干净机器上测**：新虚拟机或新用户 + 清空 `syspolicyd` 策略库。本机做不到（`/var/db/SystemPolicy*`
   受 SIP 保护，且我无法在你这台机器上证伪缓存）。

两条我都**没有擅自做**：①是构建行为改动，会在 3.2.0 的签名产物上才有读数；②需要另一台机器。
在做到之前，P20b 的「断网安装」保持 ⚠️，不写成 ✅。
