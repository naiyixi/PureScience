# P20b 前两格：已签名包的身份、staple 的真实位置、篡改包被拒（2026-12-08）

P20b 要三样读数：断网装得上、真升级、篡改包被拒。这份记录做掉第三格，并把前两格缺什么量清了。

## 取的包（身份先对齐）

```
gh release download v3.1.1 … zerolink-purescience-3.1.1-mac-arm64.dmg
shasum -a 256 app.dmg → acd9135ca7f71759f4338d75d82533c8de3be487f109bd17857b5e50e6c46c74
SHA256SUMS.txt        → acd9135ca7f71759f4338d75d82533c8de3be487f109bd17857b5e50e6c46c74   ✔ 相等
size 294,694,605      → 与 release 资产一致
```

## 签名身份（`codesign`）

```
PureScience.app: valid on disk
PureScience.app: satisfies its Designated Requirement            exit=0
Identifier=com.zerolink.purescience
Authority=Developer ID Application: kai wang (UGQZPJ74DF)
```

## staple 在 dmg 上，不在 .app 上

```
xcrun stapler validate app.dmg            → The validate action worked!        ← 票据在这里
xcrun stapler validate PureScience.app    → does not have a ticket stapled to it
spctl --assess --type execute PureScience.app → accepted, source=Notarized Developer ID
```

这条要写清楚：**分发的 dmg 带票据**，所以"从 dmg 安装"这条路径在网络不可用时仍可校验；
但**解开后的 .app 本身没有票据**——如果用户把 .app 拷到别的机器（或 dmg 被删）再打开，那时
Gatekeeper 只能联网查在线票据，断网就会拒。

**这不是缺陷判决，是一个实测事实 + 一条建议**：若要覆盖"拷贝 .app 到离线机器"的使用方式，
构建时应对 .app 也做一次 `stapler staple`（electron-builder 的 afterSign 或 mac.staple），
而不是只依赖 dmg。是否要做，属产品决定，记录在此不擅自改构建。

## 篡改包被拒（两层，都带退出码）

**① 应用层**：在 `PureScience.app/Contents/Resources/app.asar` 末尾追加 1 字节

```
codesign --verify --strict PureScience.app   → a sealed resource is missing or invalid   exit=1
spctl --assess --type execute PureScience.app → a sealed resource is missing or invalid   exit=1
```

**② 映像层**：把 dmg 第 5000 字节改成 0x00

```
shasum -a 256 bad.dmg → 05f6b22dd7c877e1…（与 acd9135c… 不同）
hdiutil attach bad.dmg → exit=1（挂载被拒）
```

两层都是**硬拒绝**，不是"提示一下还能装"。

## 还差什么

| 格 | 状态 | 缺的具体那一格 |
| --- | --- | --- |
| 篡改包被拒 | ✅ 应用层 + 映像层，退出码 1 | — |
| 断网安装 | ⚠️ 间接：dmg 带票据（stapler validate 通过） | 真断网首启：需 `sudo pfctl` 封外网或一台干净机器；未做 |
| 真升级 | ⛔ | 需要一个**已签名且版本更高**的包 —— 即 3.2.0 的 tag 产物 |

`/tmp/p20b/` 下留了原始 dmg、解开的 app、以及被篡改的 bad.dmg（复跑用）；这些都在系统临时目录，
不进仓库。
