# 内置 agent 两处缺陷修复：历史裁剪落点、内置 fetch 重定向（2026-12-28）

来源：2026-12-28 从 3.2.6 实机日志（`~/Library/Logs/PureScience/main.log` + `~/.purescience/sessions`）读出的两个缺陷。

## 1) `Messages with role 'tool' must be a response to a preceding message with 'tool_calls'`（HTTP 400）

- 现场：会话 `efe09996`（builtin，2D/3D 同源画板）：单 prompt 107 轮工具、119 次工具调用，运行内消息 ≈ 229 条；reviewer 04:50:22 注入 `[Auditor]` 后，修正轮 1.5 s 就结束，随后 04:50:33 `correction turn did not reach durable session storage`，会话 status=error。
- 根因：`src/main/acp/builtin-conversations.ts` 的 `trimToAnswerableTail` 在超过 200 条时**只向前找 `user` 消息**；单 prompt 长回合尾部没有第二条 user，于是走尽头，回落到 `slice(len-200)` —— 落点恰好是一条 `tool` 消息 → 下轮请求第一条就被拒。
- 修法：裁剪改为走到下一个回合边界（`user` 或开启工具轮的 `assistant`；assistant 打头的历史 provider 接受——compaction 路径已如此发送并在 3bcd559a 实测通过）；找不到边界返回空历史。
- 测试：`builtin-conversations.test.ts` 新增 `keeps the tail of one long prompt on a turn boundary, never on a tool result`。变异验证：换回 HEAD 旧码，该用例 fail（`expected 'tool' to be 'assistant'`）；修后 6 passed。

## 2) 内置 agent `fetch` 打不开任何重定向链接：`Redirect was cancelled`

- 现场：会话 `3bcd559a`、`ses_d56f5a6b` 对 `https://doi.org/10.64898/2026.07.07.737131` 的 `fetch` 均报 `tool "fetch" failed: Error — Redirect was cancelled`；main.log 同址 `Redirect was cancelled`。
- 根因：Electron 43 的 `net.fetch` 在 `redirect: 'manual'` 遇到 3xx 直接 reject（electron/electron#43715；较新 Electron 才修）。`builtin-web-fetch.ts` 依赖它做逐跳 allowlist 校验。
- 修法：`src/main/skills/net-fetch.ts` 新增 `createManualRedirectFetch` / `netFetchManual`：走 `net.request`，在 `redirect` 事件里同步 `abort()` 并把 3xx + `Location` 作为 Response 交回；响应体经 `ReadableStream` 透传；支持 `AbortSignal`。`builtin-web-fetch.ts` 默认 fetch 改用它（逐跳校验逻辑未动）。
- 测试：新增 `src/main/skills/net-fetch-manual.test.ts`（5 条：3xx→Response+Location 且同步 abort、200 流式 body、header/end、abort→AbortError、error 事件）。

## 读数

| 检查 | 结果 |
|---|---|
| `npx vitest run src/main/acp src/main/agent-runtime src/main/skills` | 153 files / 2171 passed / 3 skipped（0 failed） |
| `npx eslint`（5 个改动文件） | 0 errors / 0 warnings |
| `npm run typecheck:node` | 通过 |

## 已知边界

- 「assistant 打头」的历史依赖供应商接受（DeepSeek 实测可，3bcd559a compaction 后继续 40 次工具调用）；如遇其他供应商不接受需另测。
- `netFetchManual` 的 Electron 真机行为（`net.request` 的 redirect 事件）单测只覆盖了事件契约，**未在真窗口对真实 doi.org 重定向再做一次实读取**；需下一次真窗口巡检补一条读数。
- `egress-proxy` 对 `api.deepseek.com` 的 `ECONNRESET`（04:49:31）属网络层，未在本单处理。
