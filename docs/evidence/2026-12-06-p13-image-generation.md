# P13 · 图像生成落工件版本，二进制可回退（2026-12-06）

## 做了什么

两笔提交，能力从「不能写二进制」到「图像是工件版本、且能以这一版为准回退」：

1. **`10dee7fa9` 工件写入支持二进制** —— `writePendingFile` 的 `source` 早就接受
   `encoding: 'utf8' | 'base64'`，但 app 侧生成链路（`writeArtifactForCurrentRun` →
   `writeForActiveTurn` → `writeAppGeneratedVersion`）把它硬编码成 utf8。现在这条标志贯通；
   文本生产者不传该字段，语义不变。
2. **`ee5ce4d93` 图像生成工具 + 二进制回退** —— 新增 connector `image` 与
   `image/generate_image`：按文字提示调当前 provider 的 OpenAI 兼容 `/images/generations`，
   把结果作为工件写入当前回合；同名复用即 Version N+1。同时把「以这一版为准」的回退从
   只支持文本扩展到二进制：`readVersionContentForRestore` 读字节并给出编码，
   `writeUserEditedVersion` 按该编码写回。

## 读数（本机，2026-12-06）

| 检查 | 读数 |
| --- | --- |
| node typecheck | `npx tsc --noEmit -p tsconfig.node.json --composite false` → **exit 0** |
| 生成服务单测 | `src/main/images` → **6 passed**（b64_json 与 url 两种返回、魔数嗅探 mime、count 夹到 1–4、429 带 provider 原话、超时与不可达分开报、空提示/空载荷拒绝） |
| 处理器单测 | `image-generation-preview.test.ts` → **4 passed**（base64 标志、多图不撞名、文件名消毒、无会话/无 provider 时零写入） |
| 端到端（真 HTTP + 真写入） | `image-generation-e2e.test.ts` → **2 passed**：本地 `http.createServer` 收到 `Bearer` 与请求体（prompt/n/size/response_format），工件文件里是那 92 个 PNG 字节；429 时零写入 |
| 二进制落盘 | `artifact-turn-owner.test.ts` → 写入后文件首四字节为 `89 PNG`，长度等于 PNG 字节数（旧路径会写成 92 字节 base64 文本） |
| 二进制回退 | `provenance-repository.test.ts`（真 sqlite + 真文件）→ 生成 v1 → `readVersionContentForRestore` 得 `encoding: 'base64'`、`contentType: 'image/png'` → `writeUserEditedVersion` 写 v2 → **v2 的文件字节与 v1 逐字节相同** |
| 回退 IPC | `restore-version.test.ts` → **4 passed**，其中新增一例：图像版本以 base64 回退并保留 `contentType` |
| 目录与文档守卫 | `readme-connector-count` / `registry.test` → 8 passed（36 connectors · 291 tools） |

## 没有验证的（连同原因一起记）

- **没有向真实图像服务发过请求。** 本机配置的 provider 是对话服务（DeepSeek），不提供
  `/images/generations`；因此端到端用的是本地 HTTP 桩，验证的是「请求真的发出去了、字节真的落盘了」，
  不是「某个厂商的图像模型能用」。第一次真机调用在任何配了图像模型的机器上会走到同一条代码路径。
- **界面还没有图像入口，也没有图像版本对比。** 这一版是 agent 工具（`image/generate_image`），
  不是按钮；预览面板对 `image/*` 的渲染未做，因此「两版并排看」目前只能靠文件本身。
- **`too-large` 仍是 8 MB 上限**（`RESTORE_MAX_BYTES`），大图回退会按名拒绝而不是截断。

## 复跑

```bash
npx vitest run src/main/images src/main/connectors/image-generation-e2e.test.ts \
  src/main/connectors/image-generation-preview.test.ts \
  src/main/artifacts/restore-version.test.ts src/main/artifacts/provenance-repository.test.ts
NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p tsconfig.node.json --composite false
```
