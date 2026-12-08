# P13 起步读数：工件版本回退已在真窗口（2026-12-08）

P13 的判据是「图像生成与编辑（落工件版本、可对比回退）→ 两个版本可对比并回退」。
这一轮只把**回退**这一半量了，生成/对比那一半**还没证**，不要当成整项完成。

## 实测

```
npx playwright test e2e/certification/artifact-version-restore.spec.ts --reporter=list
[p13] versions=1,2,3 restored=df4e41af-0a1a-4044-a8c9-96399c08547c checksum=83b8477ef6b1
  ✓  restores the Version the reader is on and publishes it as a new one (20.0s)
  1 passed (20.4s)
```

即：一个工件有 1/2/3 三个版本，把读者所在的那一版**恢复成新的一版**，校验和回到
`83b8477ef6b1` —— 这是"可以回退"的机械证据，但它证明的是**工件版本机制**，与图像生成无关的那部分
同样成立。

## 还没证的（P13 剩下的）

| 半边 | 现状 |
| --- | --- |
| 图像生成的界面面（生成入口、落到工件版本） | 主进程有 `src/main/images/image-generation.ts` 与连接器描述符 `descriptors/image.ts`，但没有认证 spec 走过真窗口；判据未满足 |
| 两个图像版本**并排对比** | 没找到认证 spec；版本回退有了，对比没有读数 |
| 编辑（在图上改再落版本） | 未证 |

## 下一步判据（写成可执行的一句）

真窗口里从一个图像生成连接器出图 → 落成工件版本 v1 → 再生成/编辑一次得 v2 → 打开对比读到两版的差异 →
把 v1 恢复为新版本 v3，且磁盘校验和与 v1 一致。缺任何一段都不算 P13 完成。
