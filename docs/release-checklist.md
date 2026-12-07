# 发版检查清单

每次 tag 发布都要走完；任一格填不上就是**没发成**，不是"差不多发了"。每条都附可复跑的命令，
不靠记忆，也不靠 Release 页面的存在与否。

## 0. 发版前（本地，全绿才许打 tag）

| # | 检查 | 命令 | 判据 |
|---|---|---|---|
| 1 | 四个发版文件同步 | `bash scripts/pre-push-checks.sh` | 全部 `✓`；README 双语横幅逐字节一致 |
| 2 | 类型检查（两个 project 都跑） | `NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false`（web 换 `tsconfig.web.json`） | **退出码 0**；不要接 `\| grep` / `\| tail`，管道会吞掉 exit 134 |
| 3 | 全量测试 | `npx vitest run` | 0 failed |
| 4 | CHANGELOG / package.json / README 版本号 | 三处同版本 | 少一处 `Release preflight` 会拦 |
| 4b | 已知限制逐条复核到这一版 | `node scripts/ci/known-limitations.mjs --version <版本>` | 退出码 0；CHANGELOG 的「已知限制复核」块与 `docs/known-limitations.json` 逐条一致（`Release preflight` 也会跑，没过不发） |
| 5 | `main` 与 tag 同一次 push | `git push origin HEAD:main` 后 `git tag -f` + `git push -f origin <tag>` | 分两次推会出现 tag 指向没有提交的分支 |

## 1. tag 之后（等 CI）

| # | 检查 | 看什么 | 判据 |
|---|---|---|---|
| 6 | `Verify`（lint + typecheck + test + package） | run 的 job 结论 | `success` |
| 7 | 四平台 build | `Build linux-x64 / macos-x64 / macos-arm64 / windows-x64` | 全 `success` |
| 8 | 公证 | 两条 `Notarize + staple macos-*` job 日志 | 出现 Apple 原话 `The validate action worked!`，且 `macSignature=signed (TeamIdentifier=UGQZPJ74DF)` |
| 9 | `publish` | job 结论 | `completed/success` |

**被 cancel 的公证 job**：若 `started_at` 之后整 10–15 分钟 `steps=0`、结论 `cancelled`，那是 macOS
runner 没抢到机器（零产物），可以 `gh run rerun <run-id> --failed` 只补这一条；其余 job 不许单跑。

## 2. 发布是否成立（三判据，不看 run 状态栏）

```bash
gh api repos/naiyixi/PureScience/releases/tags/v3.1.1 \
  --jq '{draft, prerelease, published_at, assets: (.assets|length)}'
```

| # | 判据 | 值 |
|---|---|---|
| 10 | `draft=false` 且 `published_at` 非空 | 有值才算"发布"，否则只是草稿 |
| 11 | 四平台资产齐 | arm64 dmg+zip、x64 dmg+zip、win setup.exe、linux AppImage+deb（共 17 个资产） |
| 12 | 校验和双源相等 | `SHA256SUMS.txt` 与 `RELEASE-CERTIFICATION.json` 的 `artifacts[].sha256` 逐条相等，0 mismatch |

## 3. 客户端能不能收到（这一步最容易漏）

客户端读的是 `https://purescience.work/download/feed/`，由部署机 cron 每 30 分钟从"已完成的发布目录"
重摊一遍。**发到 GitHub ≠ 发到客户端**：feed 还指着上一版时，客户端只会安静地说"没有更新"。

| # | 检查 | 命令 | 判据 |
|---|---|---|---|
| 13 | 立刻触发镜像（不等下一轮 cron） | `ssh <deploy-host> /usr/local/bin/purescience-sync.sh` | 幂等：已镜像会打 `already mirrored`；未镜像则开始拉 2.2G |
| 13b | 镜像下载完 | `ssh <deploy-host> 'ls /var/www/purescience/downloads/v3.1.1/.complete'` | 文件存在（2.2G 目录拉完的标志，约 20 分钟） |
| 14 | feed 指针已切 | `bash scripts/check-feed-pointer.sh 3.1.1` | 三个 manifest 的 `version:` 都是新版本，且它们指向的归档 HTTP 200 |
| 15 | 版本清单 | `curl -s https://purescience.work/download/feed/versions.json` | `latest` = 新版本、`pending=0` |

> `version.json` 不在 feed 里：客户端的 `manifestUrl` 指向 GitHub 的
> `releases/latest/download/version.json`，只有查询失败时才回退 GitHub。
> 镜像"成功但过期"**不会**回退，所以 14 必须过。

第 14 条之后不用一直盯着：`mirror-feed-check.yml` 在 Release 发布后自动等指针（预算 90 分钟，
实测 38.5 分钟），并且每 6 小时采样一次长期漂移；量不到就在 issue 上留一条 `ci-mirror-feed`，
量到了自己关掉。手工第 14 条仍是发版当天的判据——自动车道是补漏，不是替代。

## 4. 证据归档（每个 3.2.x 都要有）

| # | 检查 | 路径 |
|---|---|---|
| 16 | 本次认证证据 | `docs/evidence/<日期>-<波次>.md`：真入口、真执行、真数据三段，附复跑命令 |
| 17 | 与排期的对应 | `docs/plan-2026-11-28-three-axis-release-train.md` 里对应 P 项的验收判据逐条勾掉 |

## 常见"看起来发了其实没发"

- **Release 是 draft**：`published_at` 为空，客户端和 API 的 `latest` 都不认。
- **feed 还指上一版**：镜像没跑完（2.2G，约 20 分钟）或 cron 那轮被 flock 挡住，下一轮才会切。
- **mac 包没公证/没 staple**：能下载但 Gatekeeper 拒开；只能看公证日志里的 `The validate action worked!`。
- **只重跑了某个 job**：产物重名，`publish` 会因缺件失败；保持"整条 run 绿"。
- **tag 移动后旧 run 被 cancel**：`git tag -f` + `push -f` 会让旧 tag 的 run 自动 `cancelled`，不是新故障。
