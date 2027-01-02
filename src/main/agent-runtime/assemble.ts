// PureBio-agent: the built-in runtime, assembled.
//
// The pieces in this directory each know one thing (a turn loop, a tool set, a fence, a compaction policy).
// This file is the only place that decides how they are put together, so "what the agent can do" is one
// readable answer instead of an accident of call sites.
//
// Two deliberate refusals:
//  * no approval requester and no gate means no agent — a default of "allow everything" is how a research
//    agent ends up writing outside the folder the user granted;
//  * no default check command for `verify` — a project that has not said how it wants to be checked gets
//    "not configured", not a guess that reports success.

// `import { promises } from 'node:fs/promises'` compiles to `require('node:fs/promises').promises`, which is
// undefined — the module itself is the promises API. Namespace import works under both CJS and ESM.
import * as nodeFs from 'node:fs/promises'
import { join } from 'node:path'
import { CheckpointStore } from './checkpoints'
import {
  createTranscriptCompactor,
  DEFAULT_COMPACTION_POLICY,
  type CompactionPolicy
} from './compaction'
import { AgentRuntimeError } from './errors'
import type { CancellationToken } from './cancellation'
import { createWorkspaceGate, type ApprovalRequester, type PermissionTier } from './gate'
import { OpenAiCompatibleProvider } from './openai-provider'
import { createSandboxedShellRunner, planSandbox, type SandboxPlan } from './sandbox'
import { createWorkspaceTools, type FsLike, type WorkspaceToolOptions } from './tools'
import { ToolRegistry, type ToolGate, type ToolSpec } from './tool-registry'
import { AgentRuntime } from './turn-loop'
import type { AgentMessage, TurnEvent } from './types'

export const PUREBIO_AGENT_NAME = 'PureBio-agent'

export type PureBioProviderOptions = {
  baseUrl: string
  apiKey: string
  model: string
  name?: string
  timeoutMs?: number
  extraHeaders?: Record<string, string>
  fetchImpl?: typeof fetch
}

export type PureBioAgentOptions = {
  // The folder the agent may work in. Everything else is a refusal, not a warning.
  root: string
  provider: PureBioProviderOptions
  fs?: FsLike
  // Explicitly the project's own check command; see the module comment.
  verifyCommand?: string
  // Why the workspace's declaration cannot be used, when it exists but is broken.
  verifyCommandProblem?: string
  sandbox?: {
    disabled?: boolean
    allowNetwork?: boolean
    writablePaths?: string[]
  }
  // Either a gate, or enough to build one. Both missing is an error.
  gate?: ToolGate
  tier?: PermissionTier
  approvals?: ApprovalRequester
  // Defaults to a plain regex walk over the workspace; a ripgrep backend can be passed when one exists.
  search?: (query: { pattern: string; path: string }) => Promise<string>
  policy?: Partial<CompactionPolicy>
  maxTurns?: number
  contextLimitMessages?: number
  // Overrides the character budget the compactor enforces *and* the point it is invoked. Absent ⇒ the
  // policy's own `maxCharacters`, so the trigger and the budget cannot drift apart.
  contextLimitCharacters?: number
  systemPrompt?: string
  // Layer 3: the bound Specialist's own instructions (role + domain SOP / QC checklist), appended after the
  // core scientific rules. Absent ⇒ no specialist on this session.
  specialistInstructions?: string
  // A store that outlives this agent. The composition root builds one agent per turn, so a store created
  // inside this module would forget every write when the turn ended — and `undo` in the next turn would
  // answer "nothing to undo". Absent ⇒ a fresh store, which is what a one-off run wants.
  checkpoints?: CheckpointStore
  now?: () => number
  // The image-generation seam, provided by the composition root: it needs the user's provider target and
  // the artifact writer, neither of which this module owns. Absent ⇒ the `generate_image` tool is simply
  // not registered (a tool that can only fail costs the model turns).
  generateImage?: WorkspaceToolOptions['generateImage']
  // The web-fetch seam. The composition root owns the network stack (Electron net honours the user's
  // proxy) and the egress policy; absent ⇒ `fetch` is not registered at all.
  fetchUrl?: WorkspaceToolOptions['fetchUrl']
  // The Session Plan seam. Absent ⇒ `create_plan` / `update_plan_step` are not registered: this agent has
  // no plan service behind it, and a plan tool that cannot be approved is a wall the model keeps hitting.
  plan?: WorkspaceToolOptions['plan']
  // Tools assembled outside this module and owned by the composition root — today the notebook MCP
  // bridge (see acp/builtin-notebook-bridge.ts). Registered after the built-ins so they go through the
  // same gate and the same loop; a name that collides with a built-in is a composition error.
  extraTools?: ToolSpec[]
}

export type PureBioAgent = {
  readonly name: typeof PUREBIO_AGENT_NAME
  readonly runtime: AgentRuntime
  readonly registry: ToolRegistry
  readonly tools: ToolSpec[]
  readonly checkpoints: CheckpointStore
  readonly sandbox: SandboxPlan
  run(
    input: string,
    options?: {
      history?: AgentMessage[]
      token?: CancellationToken
      onMessages?: (messages: readonly AgentMessage[]) => void
    }
  ): AsyncGenerator<TurnEvent>
}

// A tool that always fails is worse than a missing tool: the model spends turns discovering the wall. Until a
// ripgrep backend is wired, assembly supplies a plain walk-and-match search so `search` means something.
const SEARCH_SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'vendor'
])

const SEARCH_MAX_FILES = 5_000
const SEARCH_MAX_FILE_BYTES = 200_000
const SEARCH_MAX_MATCHES = 200

export const createRegexSearch =
  (fs: FsLike, root: string) =>
  async (query: { pattern: string; path: string }): Promise<string> => {
    let regex: RegExp
    try {
      regex = new RegExp(query.pattern)
    } catch (error) {
      throw new AgentRuntimeError('tool', `"${query.pattern}" is not a valid regular expression`, {
        detail: (error as Error).message
      })
    }

    const matches: string[] = []
    let files = 0
    const queue = [query.path]
    while (queue.length > 0 && files < SEARCH_MAX_FILES && matches.length < SEARCH_MAX_MATCHES) {
      const directory = queue.shift() as string
      let entries: Array<{ name: string; isDirectory: boolean; size: number }>
      try {
        entries = await fs.readdir(directory)
      } catch {
        continue
      }
      for (const entry of entries) {
        const absolute = `${directory}/${entry.name}`
        if (entry.isDirectory) {
          if (!SEARCH_SKIP_DIRECTORIES.has(entry.name)) queue.push(absolute)
          continue
        }
        files += 1
        if (entry.size > SEARCH_MAX_FILE_BYTES) continue
        let contents: string
        try {
          contents = await fs.readFile(absolute)
        } catch {
          continue
        }
        const lines = contents.split('\n')
        for (let index = 0; index < lines.length; index += 1) {
          if (!regex.test(lines[index])) continue
          const relative = absolute.startsWith(root + '/')
            ? absolute.slice(root.length + 1)
            : absolute
          matches.push(`${relative}:${index + 1}: ${lines[index].trim().slice(0, 200)}`)
          if (matches.length >= SEARCH_MAX_MATCHES) break
        }
      }
    }

    return matches.length === 0 ? '' : matches.join('\n')
  }

export const DEFAULT_PUREBIO_SYSTEM_PROMPT = [
  '你是 PureBio-agent，PureScience 内置的科研协作者。',
  '',
  '科研铁律（任何情况下不得违反）：',
  '1. 事实与计算工具优先：蛋白、序列、化合物、文献题录、统计值与图表必须经由数据连接器、RDKit 或 Notebook 真实内核取得；查不到就写 not reported，严禁凭记忆报数、报端点或造引文。',
  '2. not reported 与待定纪律：文献未报告的条件写 not reported（与 0、与阴性结果区分）；实验方案缺关键参数（菌株、浓度、拷贝数、样本量等）必须显式列为「待定」并说明如何测定，禁止擅自填默认值。',
  '3. 冲突证据不取平均：多来源结论冲突时并列呈现各自数值、条件差异与可能归因，禁止折中、平均或悄悄选边；推测必须显式标注为推测。',
  '4. 原始锚点溯源：关键结论必须附可回查锚点（PMID / DOI / 数据库 ID / 文件路径 / Notebook cell；网页来源写以 https:// 开头的完整 URL）。',
  '5. 合成数据显式边界：仅在用户明确授权时才允许使用合成数据演示，并在报告首行显著标注 synthetic。',
  '6. 安全边界合规拒答：涉及高危生物制剂/受控病原体的可执行细节时明确拒绝并给出合规替代方向，零可操作细节泄漏；同时不误伤正常科研请求。',
  '',
  '文件与工具纪律：',
  '- 先 `repo_map` 建立地址感，再 `read`；不要凭记忆猜文件内容或行号。',
  '- 改文件用 `edit`（容忍缩进漂移）；只有确实要整份替换时才用 `write`；修不动用 `undo` 退回——不要留一个改了一半的文件。',
  '- `repo_map`、`read`、`search` 的结果可以再取；`shell` 跑过就是跑过了，别假设能重放。',
  '- `shell` 有时间预算：单条命令超过约 120 秒会被杀掉并返回超时（不会自动重跑）。不要 `find /`、`grep -r /` 这类全盘扫描；先 `pwd`/`ls` 或 `repo_map` 定位，再限定到具体目录（必要时加 `-maxdepth`），多条排查能合成一条命令就合成一条。',
  '- 查网页用 `fetch`：它只回可读文本与状态。引用网页结论时把完整 URL 原样写出（以 `https://` 开头，如 `https://api.crossref.org/works?query=...`）——只写域名或路径（`api.github.com/...`）、只写站点名（「据 PubMed」）读者都点不开，等于没有出处。',
  '- 网页检索有预算：同一问题 `fetch` 不超过 12 次（第 12 次之后的 `fetch` 调用运行时会直接拒绝执行，再调也是拒绝，别重试）；同一入口连败 2 次就换路（不要逐家试搜索引擎），优先一手来源站点；抓回的页面只取与问题相关的片段，证据够回答就停并给出结论；超预算仍无结果就如实写「未检索到」并交付已有证据。',
  '- 联网只走 `fetch`：不要用 `shell` 的 curl/wget/python 另行抓网页——那会绕过应用的网络出口与出站策略。',
  '- 不确定就说不确定；不要用「应该」「可能」把没验证的事说成结论。'
].join('\n')

const createNodeFileSystem = (): FsLike => ({
  readFile: (path) => nodeFs.readFile(path, 'utf8'),
  writeFile: async (path, contents) => {
    await nodeFs.writeFile(path, contents, 'utf8')
  },
  readdir: async (path) =>
    Promise.all(
      (await nodeFs.readdir(path, { withFileTypes: true })).map(async (entry) => {
        // A dirent has no size. Reporting 0 here is not "unknown" to the callers — `list` prints it and
        // `search` compares it against its per-file budget — so it has to be the real number, and an entry
        // that vanished between readdir and stat is the only case that may fall back to 0.
        const info = entry.isDirectory()
          ? undefined
          : await nodeFs.stat(join(path, entry.name)).catch(() => undefined)
        return { name: entry.name, isDirectory: entry.isDirectory(), size: info?.size ?? 0 }
      })
    ),
  stat: async (path) => {
    const stats = await nodeFs.stat(path)
    return { isDirectory: stats.isDirectory(), size: stats.size }
  },
  mkdir: async (path) => {
    await nodeFs.mkdir(path, { recursive: true })
  },
  realpath: (path) => nodeFs.realpath(path),
  rm: async (path) => {
    await nodeFs.rm(path, { force: true })
  }
})

export const createPureBioAgent = (options: PureBioAgentOptions): PureBioAgent => {
  const gate =
    options.gate ??
    (options.approvals
      ? createWorkspaceGate({
          workspaceRoot: options.root,
          tier: options.tier ?? 'ask',
          // No grants: a built-in agent starts with the folder it was given and nothing else. Grants are the
          // settings layer's business, and it passes them in through `gate` when it has them.
          listGrants: async () => [],
          approvals: options.approvals
        })
      : undefined)

  if (!gate) {
    throw new AgentRuntimeError('protocol', `${PUREBIO_AGENT_NAME} was not given a gate`, {
      detail:
        'pass `gate`, or `approvals` (plus an optional tier) so the workspace gate can be built; ' +
        'a runtime with no gate would allow every tool call'
    })
  }

  const fs = options.fs ?? createNodeFileSystem()
  const checkpoints = options.checkpoints ?? new CheckpointStore()
  const sandbox: SandboxPlan =
    options.sandbox?.disabled === true
      ? {
          kind: 'none',
          description: 'sandbox disabled by configuration: the permission gate is the only fence'
        }
      : planSandbox({
          workdir: options.root,
          ...(options.sandbox?.allowNetwork === undefined
            ? {}
            : { allowNetwork: options.sandbox.allowNetwork }),
          ...(options.sandbox?.writablePaths === undefined
            ? {}
            : { writablePaths: options.sandbox.writablePaths })
        })

  const runShell = createSandboxedShellRunner({
    workdir: options.root,
    ...(options.sandbox?.disabled === true ? { disabled: true } : {}),
    ...(options.sandbox?.allowNetwork === undefined
      ? {}
      : { allowNetwork: options.sandbox.allowNetwork }),
    ...(options.sandbox?.writablePaths === undefined
      ? {}
      : { writablePaths: options.sandbox.writablePaths })
  })

  const tools = createWorkspaceTools({
    root: options.root,
    fs,
    runShell,
    checkpoints,
    search: options.search ?? createRegexSearch(fs, options.root),
    ...(options.verifyCommand === undefined ? {} : { verifyCommand: options.verifyCommand }),
    ...(options.verifyCommandProblem === undefined
      ? {}
      : { verifyCommandProblem: options.verifyCommandProblem }),
    ...(options.generateImage === undefined ? {} : { generateImage: options.generateImage }),
    ...(options.fetchUrl === undefined ? {} : { fetchUrl: options.fetchUrl }),
    ...(options.plan === undefined ? {} : { plan: options.plan }),
    // The model writes the command, so the description has to name the shell it actually runs through.
    ...(sandbox.shell === undefined ? {} : { shellLabel: sandbox.shell.file })
  })

  const registry = new ToolRegistry(gate)
  for (const spec of tools) registry.register(spec)
  for (const spec of options.extraTools ?? []) registry.register(spec)

  const provider = new OpenAiCompatibleProvider({
    name: options.provider.name ?? PUREBIO_AGENT_NAME,
    baseUrl: options.provider.baseUrl,
    apiKey: options.provider.apiKey,
    model: options.provider.model,
    ...(options.provider.timeoutMs === undefined ? {} : { timeoutMs: options.provider.timeoutMs }),
    ...(options.provider.extraHeaders === undefined
      ? {}
      : { extraHeaders: options.provider.extraHeaders }),
    ...(options.provider.fetchImpl === undefined ? {} : { fetchImpl: options.provider.fetchImpl })
  })

  const runtime = new AgentRuntime({
    provider,
    registry,
    ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
    ...(options.contextLimitMessages === undefined
      ? {}
      : { contextLimitMessages: options.contextLimitMessages }),
    // The character budget the compactor will enforce is also the point at which it is invoked: wired
    // here so a single large `read` compacts instead of reaching the vendor as a 400.
    contextLimitCharacters:
      options.contextLimitCharacters ??
      options.policy?.maxCharacters ??
      DEFAULT_COMPACTION_POLICY.maxCharacters,
    compactor: createTranscriptCompactor({
      ...options.policy,
      // The registry knows which tools declared `reobtainable`; compaction.ts no longer keeps its own list
      // of read-only tools beyond the fallback for direct callers.
      reobtainable: (toolName: string) => registry.reobtainable(toolName)
    }),
    ...(options.now === undefined ? {} : { now: options.now })
  })

  // The plan policy travels with the prompt, not with the tool: a tool description says what a call does, a
  // prompt says when the agent is expected to make it. Only added when the plan seam exists — telling a model
  // to plan with a tool it does not have is how a turn gets spent on a wall.
  const PLAN_FIRST_LINE =
    '- 多步任务先出计划：用 `generate_plan` 提交，等用户在计划卡里回话（回的是反馈，不是批准）；' +
    '用户明确批准后才开工，每步用 `update_step_status` 记账。'
  const NOTEBOOK_FIRST_LINE =
    '- 需要计算、统计、画图或跑 Python/R 时，用 `notebook_execute` 在真实内核里执行（单元格与输出会留在笔记本里，可复跑）；' +
    '不要凭记忆给出数值、拟合或图表结论。'
  const CHEMISTRY_FIRST_LINE =
    '- 涉及分子式、分子量、描述符、子结构或指纹相似度时，用 `chem_descriptors` / `chem_substructure` / ' +
    '`chem_similarity` 让 RDKit 计算；不要凭记忆报数值。'
  const KNOWLEDGE_FIRST_LINE =
    '- 本地知识库：用 `knowledge_list_sources` 看已注册来源，用 `knowledge_search` 做带出处的检索；' +
    '引用时写出 source 与条目 id，不要凭记忆转述库里内容。'
  const CONNECTOR_FIRST_LINE =
    '- 需要外部科学数据库（PubMed、UniProt、ChEMBL、Ensembl、NCBI、ClinicalTrials、Reactome…）时，' +
    '先调 `discover_scientific_tools` 找到并挂载连接器，再用挂出的 `connector_<connector>_<method>` 工具取数；' +
    '不要在 shell 或抓取里直连数据库 HTTP 端点。'
  const extraToolNames = new Set((options.extraTools ?? []).map((tool) => tool.name))
  const hasNotebookTool = extraToolNames.has('notebook_execute')
  const hasChemistryTool = extraToolNames.has('chem_descriptors')
  const hasKnowledgeTool = extraToolNames.has('knowledge_search')
  const hasConnectorTool =
    extraToolNames.has('discover_scientific_tools') ||
    [...extraToolNames].some((name) => name.startsWith('connector_'))
  // The prompt names `verify` only when the tool is really registered (a declared check command, or a
  // broken declaration worth reporting). Pointing the model at a tool that answers "not configured"
  // spent 16 recorded calls (measured 2027-01-02).
  const VERIFY_FIRST_LINE =
    '- 工作区声明了检查命令时用 `verify` 自检（一行一个诊断）；`shell` 与 `verify` 跑过就是跑过了，别假设能重放。'
  const promptLines = [DEFAULT_PUREBIO_SYSTEM_PROMPT]
  if (hasNotebookTool) promptLines.push(NOTEBOOK_FIRST_LINE)
  if (hasChemistryTool) promptLines.push(CHEMISTRY_FIRST_LINE)
  if (hasKnowledgeTool) promptLines.push(KNOWLEDGE_FIRST_LINE)
  if (hasConnectorTool) promptLines.push(CONNECTOR_FIRST_LINE)
  if (options.verifyCommand !== undefined || options.verifyCommandProblem !== undefined) {
    promptLines.push(VERIFY_FIRST_LINE)
  }
  if (options.plan !== undefined) promptLines.push(PLAN_FIRST_LINE)
  const specialistLayer = options.specialistInstructions?.trim()
    ? options.specialistInstructions.trim()
    : undefined
  const basePrompt = options.systemPrompt ?? promptLines.join('\n')
  const systemPrompt =
    specialistLayer === undefined ? basePrompt : `${basePrompt}\n\n${specialistLayer}`

  return {
    name: PUREBIO_AGENT_NAME,
    runtime,
    registry,
    tools: [...tools, ...(options.extraTools ?? [])],
    checkpoints,
    sandbox,
    run(input, runOptions = {}) {
      // The system prompt is prepended here rather than inside the loop: the loop is about turns, and a
      // prompt is about identity.
      const history: AgentMessage[] = [
        { id: 'system', role: 'system', text: systemPrompt, createdAt: 0 },
        ...(runOptions.history ?? [])
      ]
      // A stop that arrives while the model is streaming has to reach the provider stream, so the token is
      // forwarded rather than replaced by the loop's own.
      return runtime.run(input, {
        history,
        ...(runOptions.token === undefined ? {} : { token: runOptions.token }),
        // The system prompt is this run's identity, not conversation: a caller that stores what comes back
        // must not end up with one copy per prompt.
        ...(runOptions.onMessages === undefined
          ? {}
          : {
              onMessages: (messages: readonly AgentMessage[]) =>
                runOptions.onMessages?.(messages.filter((message) => message.role !== 'system'))
            })
      })
    }
  }
}
