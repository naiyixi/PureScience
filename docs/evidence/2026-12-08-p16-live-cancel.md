# P16 作业取消：在真 SSH 主机上跑通（2026-12-08 实机）

上一轮这条 spec 是 **skip**（`no user-mode sshd on 127.0.0.1:2222`）。这一轮把 sshd 起起来后跑通，
两半（送得到 / 送不到）都在真主机上读数。

## 前置（本机搭的，全部用户级、不改系统）

```
D=/tmp/ps-ic39-ssh
ssh-keygen -q -t ed25519 -N '' -f $D/host_ed25519     # sshd 自己的主机键
ssh-keygen -q -t ed25519 -N '' -f $D/id_ed25519       # 应用连它用的身份
cat $D/id_ed25519.pub >> ~/.ssh/authorized_keys       # 允许本人免密登录
cat > $D/sshd_config <<CFG
Port 2222
ListenAddress 127.0.0.1
HostKey $D/host_ed25519
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
StrictModes no
PidFile $D/sshd.pid
LogLevel VERBOSE
CFG
/usr/sbin/sshd -f $D/sshd_config -E $D/sshd.log -D &
ssh-keyscan -p 2222 127.0.0.1 >> ~/.ssh/known_hosts
ssh -p 2222 -i $D/id_ed25519 $(whoami)@127.0.0.1 echo SSH_OK   # → SSH_OK
```

`sshd` 以当前用户身份监听 127.0.0.1:2222（OpenSSH_10.3p1），没有 docker、没有系统配置改动。

## 运行与读数

```
npx playwright test e2e/certification/remote-job-cancel.spec.ts --reporter=list
  ✓  1 … IC39: a window-initiated cancel reaches a live host — and is refused, not written, when it cannot (58.9s)
  1 passed (59.8s)
```

```
[ic39] the app probed the host itself: {"ok":true,"os":"Darwin","cpus":8,"exitCode":0,"errorTail":null,"detectedScheduler":"none"}
[ic39] default-policy submission answer: Remote submit refused: … was refused by the execution-protection policy
       ("Refuse unprotected remote execution" is in force): a remote run cannot be isolated by this machine, so nothing was …
[ic39] job dispatched and running: {"job_id":"8d773dd8-…","status":"running","shape":"direct_ssh", …}
[ic39] host pid file = 80877; that pid is alive; workload processes on the host = 1
[ic39] cancel banner: Stop requested — the job is now cancelled. | row={…,"status":"cancelled","finished_at":…}
[ic39] second job running: {"job_id":"f9885f43-…","status":"running", …}
[ic39] refusal result: The host could not be reached, so the job was not stopped and is still running.
[ic39] leftover workloads on the host after cleanup: 0
```

四条判据逐条对上：

| 判据 | 读数 |
| --- | --- |
| 应用自己连得上这台机 | `ok:true`、`os:Darwin`、`cpus:8`，是应用侧 probe 不是测试代连 |
| 默认策略先拒绝、且**不出审批卡** | `refused by the execution-protection policy`，与 en 词典文案逐字一致 |
| 取消真的到达主机 | 行从 `running` → `cancelled`，主机上那个 pid 的负载消失，收尾后残留作业 **0** |
| 送不到时不许写成"已停止" | 拔掉监听后窗口说的是 `The host could not be reached, so the job was not stopped and is still running.`，行保持 `running` |

## 性质

- 这是 P16 里**作业生命周期**那一半的实机闭环（提交 → 运行 → 取消 → 拒绝诚实），不涉及 K8s / HF Jobs / Ray
  这三个后端；那三个仍要真集群或额度，单独记在台账里。
- sshd 是临时进程（`/tmp/ps-ic39-ssh`），会话结束可以停；不影响系统 sshd，也不占用 22 端口。

## 复跑前提（给下一个人）

1. 上面那段前置跑一遍（幂等：脚本里已存在的键不会重生成）；
2. `PURESCIENCE_IC39_SSH_DIR` 默认就是 `/tmp/ps-ic39-ssh`，要换目录再设；
3. e2e 实例加载的是 e2e bundle，源码改过要先 `npm run build:e2e`。
