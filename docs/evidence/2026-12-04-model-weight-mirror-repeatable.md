# 模型权重的镜像发布变得可重复：一个 tag 家族，一份清单当摘要来源

> 2026-12-04（执行器轮）。接 §三百七十八 §六②：镜像里那份 298 MB 权重不是本仓库任何 workflow 放上去的
> （`.github/` 里 `download/models` 零命中，11-23 手工上传），下一次换权重版本仍要人工。本单元把「推权重」做成
> 一条有判据的命令，**不改变应用行为**、不碰发布通道。

## 一 缺口：脚本只认识运行时包，权重只能手工 scp

`scripts/push-runtime-mirror.sh` 原来把三样东西写死：目标 `/var/www/purescience/downloads/runtime`、公开前缀
`/download/runtime`、本地副本 `/tmp/rt-bundle`。「已经在远端」按**字节长度**判（`wc -c` 相等即跳过），
因为运行时归档没有随包发布的摘要可对。

模型权重不一样：`resources/model-weights/manifest.json` 里每条都有 `sha256`（本轮现取
`8ebc7db1…3b431d2b`）与 `bytes`（298,662,033），而且是**应用自己离线读的那一份**。同样的字节长度、
不同的字节内容，正是长度判据放过去的那类失败。

## 二 交付：一个 tag 家族 + 清单当唯一摘要源（`scripts/push-runtime-mirror.sh`）

| 家族 | 触发 | 目标 / 公开前缀 | 本地副本默认 | 「已经在远端」的判据 |
| --- | --- | --- | --- | --- |
| runtime | 默认 / 不以 `models-` 开头 | `…/downloads/runtime` / `/download/runtime` | `/tmp/rt-bundle` | 字节长度（与改动前逐字一致） |
| models | tag 形如 `models-*` | `…/downloads/models/<tag>` / `/download/models/<tag>` | `/tmp/model-assets` | **远端重算 sha256** 等于清单 |

**tag 为什么留在路径里**：模型换版本时文件名往往不变（`structure-recognition-primary.zip`）。扁平目录
（`…/models/<file>`）会让新版本覆盖旧字节，而装着旧版本的客户端手里握着旧摘要 —— 它下一次下载就会摘要不符、
整条路失败。改成 `<tag>/<file>` 之后新版本只是多一个目录；旧版本字节原地不动。客户端的重写规则同批改成
`models-<tag>` 通用（原来写死 `models-v1`），否则「可重复」只对 v1 成立：

| 改动 | 原来 | 现在 |
| --- | --- | --- |
| `src/main/net/source-mirrors.ts` | 只重写 `/releases/download/models-v1/<file>` → `/download/models/<file>` | 重写 `/releases/download/models-<tag>/<file>` → `/download/models/models-<tag>/<file>`（tag 必须是单段 `[A-Za-z0-9._-]+`，否则不猜） |
| 部署机 | `/downloads/models/<file>`（11-23 手工放的扁平文件） | 新增 `/downloads/models/models-v1/<file>`（硬链接，同一 inode；扁平那份保留给已装的 3.1.1 客户端） |

四条纪律写进脚本而不是写进文档：

1. **摘要只有一个来源**：`manifest_digest()` 读 `resources/model-weights/manifest.json`（可用
   `PURESCIENCE_MODEL_MANIFEST` 指向别处），按「资产名的 basename 等于 entry.url 的 basename」匹配。
   脚本里不存任何 64 位十六进制常量（用例钉住这一点）。
2. **没有清单条目的资产直接拒绝**：`no entry in … names a digest for it` ⇒ 不同步。镜像不放「没人发布过摘要」的
   字节，与应用侧「无 64 位摘要不下载」是同一条判据的两端。
3. **拒绝发生在联网之前**：清单文件不在 ⇒ 在 `gh api` 与 ssh 之前退出（用例钉住 stdout 里没有
   `== listing assets`）。
4. **发布通道不在这个脚本里**：不写 `version.json`、不写任何 update feed（用例逐名钉住这些字符串不出现）。
   模型 tag 走 `mirror-to-website.yml` 会把应用的更新指针指到模型版本 —— 那是这条纪律要防的事。

另加 `--plan`：打印这个 tag 解析出的家族 / 目标 / 公开前缀 / 本地目录 / 清单路径后退出。它既是运维时的
「这条命令会往哪写」，也是用例真正**执行**脚本（而不是复述源码）的入口。

## 三 读数（本机现取，2026-12-04 08:24–08:30 CST / 00:24–00:30 UTC）

```
$ bash scripts/push-runtime-mirror.sh models-v1 --plan
family=models
tag=models-v1
dest=/var/www/purescience/downloads/models/models-v1
public=https://purescience.work/download/models/models-v1
src=/tmp/model-assets
manifest=<repo>/resources/model-weights/manifest.json

$ bash scripts/push-runtime-mirror.sh models-v1
== listing assets for models-v1 (models -> https://purescience.work/download/models/models-v1)
== uploading (skipping assets the far side already serves byte-for-byte)
have structure-recognition-primary.zip (sha256 matches the manifest)
== verifying bytes and what the public URL actually serves
ok   structure-recognition-primary.zip (298662033 bytes, sha256 matches the manifest, http 200)
EXIT=0
```

- 这条 `have` 是**远端重算**出来的：ssh 到部署机对 `…/downloads/models/models-v1/…zip` 跑
  `sha256sum`，与清单相等 ⇒ 没有重传 298 MB。部署机的 mtime 仍是 `2026-11-23 22:37:16 +0800`。
- 部署机上的新路径是**硬链接**（`ls -li` 两行同为 inode `2485506`、链接数 2）⇒ 不额外占 298 MB；
  扁平的老路径同时还在（`HTTP/2 200`），装着 3.1.1 的客户端不受影响。
- 公网侧：新路径 `HEAD` = `200` / `content-length: 298662033` / `last-modified 2026-11-23 14:37:16 GMT`；
  同一路径 `Range: bytes=0-1048575` = **`206` + 1,048,576 字节**落盘（前 1 MiB 的 sha256 `b2ac4c04…`）。
- 客户端侧：`src/main/net/source-mirrors.test.ts` **8 files / 104 passed** —— 含「`models-v2` 资产现在也重写到
  自己的目录」「带 `%2F` 的 tag 不被猜」；`streamWithMirrorFallback` 那条的期望 URL 同批更新。
- runtime 家族没有被改写：`--plan` 三条（默认 / `runtime-v1` / `runtime-v1 --only python-3.12`）都解析到
  `runtime` / `…/downloads/runtime` / `/tmp/rt-bundle`；真跑一次 `runtime-v1 --only __definitely-absent__`
  走完三个段落、无上传、`EXIT=0`。
- 门禁：`scripts/push-runtime-mirror.test.ts` **8 passed**（`bash -n`、两条家族解析、非法 tag 拒绝、清单缺件拒绝、
  摘要判据、禁写通道、无内置摘要）；`typecheck:node` / `typecheck:web` 均 EXIT=0；改动文件 eslint 0 problem。

## 四 边界（没有证明的事）

1. **没有真上传过一次新版本**：本轮只证明「远端已是这份字节时，命令判定并核对正确」。带新字节的路径
   （scp 三试、上传后重哈希）由同一段代码覆盖，但没有一份新权重可传 —— 下一次换权重版本是第一份真样本，判据是
   输出里出现 `ok … sha256 matches the manifest` 且部署机出现新目录、mtime 是当天。
2. **客户端这次改动要有一次真下载才算数**：本机取到的是「清单 200 + Range 206 + 摘要相等」，没有让一个打包版应用
   走这条路径下一次权重（那要 298 MB / ~12 分钟）。判据：装机版日志里 `via: purescience.work` 且请求路径含
   `/download/models/models-v1/`。
3. **扁平老路径是一份冻结副本**：它只服务已装 3.1.1 客户端；新版本只写 `<tag>/` 目录。如果哪天有人手工改了扁平那份，
   两个路径的字节就会分叉 —— 脚本不碰它，也不核对它（本档写明，不假装它被管着）。
4. **本地副本目录 `/tmp/model-assets` 是约定，不是仓库产物**：`publish-model-weights.mjs --upload` 发布的是 GitHub
   资产，`scripts/fetch-runtime-bundle.sh` 只取运行时。下一次需要先 `gh release download models-vN -D /tmp/model-assets`，
   这条命令写在本档 §五，没有写成自动拉取（部署机到不了 GitHub，拉取必须在能到的机器上做，与运行时那条同一个理由）。
5. **没有改 `mirror-to-website.yml`**：S3/feed 那条通道与权重无关，动它只会多一条能写错更新指针的路径。
6. **S2（接入解析）仍是零**：本轮只让「取得到」变成「可重复地放得到」，没有证明「解析得出」。

## 五 下一次换权重版本的完整命令（写给下一轮/用户）

```bash
# 在能到 GitHub 的机器上（部署机到不了，见脚本头注）
gh release download models-v2 --repo naiyixi/PureScience --dir /tmp/model-assets
# 清单已经指向新 tag 之后（publish-model-weights.mjs 生成并随包发布）
bash scripts/push-runtime-mirror.sh models-v2
```

第二条命令的失败形态都是具名的：清单没有这一条 / 字节数不符 / 本地摘要不符 / 三试失败 / 公网不是 200 或长度不符。
