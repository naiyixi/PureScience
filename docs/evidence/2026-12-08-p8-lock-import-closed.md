# P8 收口：红灯在断言，不在产品（2026-12-08）

承接 `2026-12-08-p8-red-diagnosis.md`。那份记录停在"两个候选、未定论"，这一轮把它读到定论，
结论是**产品行为正确，是 spec 读点错了**。

## 判定依据（三次实机跑，读数照抄）

### 第 1 次：原样跑 —— 红在 `:181`

```
[a7-window] success: Imported “lock-import-env” — 82 packages (82 from cache, 0 downloaded).
[a7-window] interpreter=[3, 12, 13]
[a7-window] namedEnvRows=1
✘ expect(existsSync(envDir)).toBe(false)
```

### 第 2 次：只加读数，不猜 —— 删完 24,575 个目录项要 ~12 s

点完删除后每 500 ms 读一次行数/目录：

```
t=300ms   before-click rows=1 dirExists=true topLevel=9
t=883ms   after-remove-click rows=0 dirExists=true topLevel=9      ← 行已消失，文件还在
t=1559ms  poll rows=1 dirExists=true topLevel=9                    ← 行又回来了
t=11933ms poll rows=0 dirExists=false                              ← 到这里才真删干净
dirGoneAfter=11933ms gone=true
afterRemoveList=[] freedBytes=undefined
```

同一条运行里，`readdirSync(envDir, {recursive:true})` 在 t≈1.2 s 时抛 `ENOENT`（走到
`numpy…/libdivide` 那一层目录被删掉了），与上表一致：删除是**在 12 s 里逐步完成的**。

### 第 3 次：读面板自己的两句话 —— 行消失发生在确认框还开着的时候

```
t=209ms    before-click rows=1 notice="Imported “lock-import-env” — …" section="lock-import-env python Ready …"
t=60596ms  after-remove-click rows=0 dirExists=true notice=null section="<no section>"
t=62866ms  poll rows=0 dirExists=false notice="Removed “lock-import-env” — freed 322.8 MB." section="lock-import-env …"
```

`section=<no section>` 是关键：**确认弹窗开着时，`settings` 范围内的内容不可寻址**，所以
`expect(namedRow).toHaveCount(0)` 在这一刻是因为"根本没这棵子树"而通过，不是因为行被删掉了。
面板自己的完成信号是 `runtimes-notice` 里那句 `Removed “{name}” — freed {size}.`。

同一轮主进程日志（`test-results/app-process/*.log`）里，`runtime:manage-named-environments`
的真实耗时是 **621 ms / 682 ms / 1923 ms**，不是几十秒——删除本身不慢，慢的是这块机器
（`loadAvg1m` 14–30）上 322 MB 前缀的尺寸探测：同轮 `runtime:list-package-counts` 出现
10.5 s / 16.3 s / 20.2 s 的三次 slow-handler 记录。这一条记为观察，不在本项修。

## 已排除的两个候选

| 候选 | 结论 | 依据 |
| --- | --- | --- |
| 删的路径与查的路径不是同一个 | **不成立** | spec 侧 `envPrefix(runtimeRoot(instanceDataRoot(root)), name)` 与断言的 `join(…,'runtime','envs',name)` 是同一个字符串；且删除后该路径确实消失 |
| 删完又被建出来 | **不成立** | 12 s 后才消失，且消失后 service 自己的 `list` 返回 `[]`，之后的 1.2 s 观察里没有回来 |

## 修的是什么（只改 spec，不改产品）

`e2e/certification/lock-import.spec.ts` 的收尾从"点确认 → 行数变 0 → 立刻查磁盘"改成：

1. 确认框可见后点确认；
2. 等**面板自己的**完成句 `Removed “lock-import-env”`（上限 120 s）；
3. 再断言行数为 0；
4. 先断言 spec 计算的目录 == `envPrefix(runtimeRoot(...))`（把"两个根"这一类失败按构造关掉），
   再断言目录不存在；
5. 最后问 service 自己的 `list`，断言它不再点名该环境（防"行只是变旧"）。

## 实机复跑（本轮）

```
npx playwright test e2e/certification/lock-import.spec.ts --reporter=list
[a7-window] removeNotice=Removed “lock-import-env” — freed 322.8 MB.
[a7-window] afterRemoveList=[]
[a7-window] namedEnvRemoved=true dirGone=true
[a7-window] refusal: nomkl-1.0-h5ca1d4c_0.tar.bz2 — The cached copy does not match the md5 in the lock (discarded) and downloads are disabled for this import
  2 passed (1.7m)
```

主路径（导入 82 包、0 下载、解释器 `[3,12,13]`、可删且文件真没了）与失败路径（逐条列出未满足项、
什么都不建）**两条都绿**。

## 留给下一项的东西

- 面板在 322 MB 前缀上的尺寸探测会串行拖住别的读（10–20 s 级），首次打开 Runtimes 时会显得卡；
  与 `plan-2026-11-05-transcript-render-architecture.md` 的性能线同一类问题，归到性能账，不并入 P8。
