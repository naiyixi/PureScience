# P8 红灯定位（2026-12-08）：删除路径对不对，还没定论

## 事实（本轮实测，不是推断）

`e2e/certification/lock-import.spec.ts` 的主路径跑到最后一步才红：

```
[a7-window] success: Imported "lock-import-env" — 82 packages (82 from cache, 0 downloaded).
[a7-window] missingEntries=0
[a7-window] runtimeCardsForImportedEnv=0
[a7-window] interpreter=[3, 12, 13]
[a7-window] serviceNamedEnvs=["lock-import-env"]
[a7-window] namedEnvRows=1
   ✘ expect(existsSync(envDir)).toBe(false)   ← :181
```

即：导入成功、0 下载、解释器真能跑（`[3,12,13]`）、行在列表里、点删除后行也确实消失了
（`toHaveCount(0)` 通过），但 `runtime/envs/lock-import-env` 目录还在。

## 已排除的解释

- **不是乐观删除造成的假象**：`RuntimesPanel.tsx:809 confirmRemoveNamedEnv` 是
  `await window.api.runtime.manageNamedEnvironments({action:'remove'})`，列表来自返回的
  `result.environments`。行消失 ⇒ IPC 已返回 ⇒ `removeEnvironment` 已执行。
- **不是没删**：`provisioner.ts:1398 removeEnvironment` 就是
  `rmSync(envPrefix(this.deps.root, name), { recursive: true, force: true })`。

## 还没定论的两个候选

1. **路径不是同一个**：spec 算的是 `join(instanceDataRoot(app.storageRoot), 'runtime', 'envs', name)`，
   而 `envPrefix` 用的是 provisioner 自己的 `deps.root`。两者若有 `data/` 一层之差，就会出现
   "删对了地方，查了另一个地方"。
2. **删完又被建出来**：删除后 `listEnvironments()`（`removeEnvironment` 末尾会调用）或某个探测路径
   重新创建了空目录。`force: true` 只影响删除，不阻止别人再建。

## 下一刀（不要靠猜）

在这条 spec 里加三行读数即可定论，属测量而非改产品：删除前后各打印一次
`envPrefix` 实际解析出的目录与 `instanceDataRoot(...)` 算出的目录，看是否同一个字符串；
再看删除后 200 ms 的目录内容（空目录 = 候选 2）。

**在此之前不修产品代码**——现在改任何一处都是把"读到的东西"换成"以为的原因"。
