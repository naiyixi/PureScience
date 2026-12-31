// Bridges the app's own stdio MCP servers (notebook, chemistry) into the built-in PureBio-agent runtime.
//
// Why: the external frameworks (Hermes, DeepSeek Harness, CodeBuddy, Claude Code) reach the notebook and
// chemistry servers through the MCP configs assembled by `session-capability-owner`. The built-in runtime
// instead builds its tool list in-process (`createWorkspaceTools`), and that list had no notebook or
// chemistry tool at all — a built-in turn on the same task called three file tools and wrote its answer
// from memory, while the other three called `notebook_execute` twenty to forty times and left a notebook
// behind. This module gives the built-in runtime the same servers on the same stdio transport, as extra
// `ToolSpec`s for `createPureBioAgent` (`extraTools`).
//
// The child is spawned per turn and closed when the turn ends. That matches the agent's own lifetime (one
// agent per turn), keeps the notebook capability token scoped to one turn, and avoids a process that
// outlives a deleted session. The notebook server keeps the kernel/cells in the app-owned runtime; a new
// child process per turn does not lose them, it is only the stdio front-end.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { AgentRuntimeError } from '../agent-runtime/errors'
import type { ToolSpec } from '../agent-runtime/tool-registry'
import { CHEMISTRY_MCP_SERVER_ARG, NOTEBOOK_MCP_SERVER_ARG } from '../mcp-server-args'

// The tools a research turn needs, and how long each may take before the registry's own timeout gives
// up. Long for anything that runs user code or installs packages; short for state/catalog reads.
// Deliberately not "every tool the server exposes": `bash_execute` duplicates the runtime's own
// sandboxed `shell`, and `notebook_shutdown` would let a turn tear down a kernel the user still has
// open. Everything listed here is still gated by TOOL_CAPABILITIES in gate.ts.
// PB-7: the runtime-selection trio (list_notebook_runtimes / notebook_bind_runtime /
// notebook_switch_runtime) is deliberately NOT allowlisted for the built-in agent. Which interpreter a
// project's data runs under is the user's choice in the UI; notebook_execute already uses the bound (or
// default) runtime, so a model that wants a different interpreter has to ask rather than switch it
// silently. Dropping them also brings the production first-turn tool list from 28 to 25 (plan guideline).
export const BUILTIN_NOTEBOOK_TOOL_ALLOWLIST: Readonly<Record<string, number>> = {
  notebook_execute: 900_000,
  repl_execute: 600_000,
  notebook_state: 120_000,
  notebook_restart: 300_000,
  inspect_packages: 120_000,
  manage_packages: 900_000,
  manage_environments: 600_000
}

// The chemistry server's three RDKit tools (ChemCrow-style descriptor / substructure / similarity facts).
// Each runs the managed Python interpreter for one computation, so the budget matches a short shell run.
export const BUILTIN_CHEMISTRY_TOOL_ALLOWLIST: Readonly<Record<string, number>> = {
  chem_descriptors: 120_000,
  chem_substructure: 120_000,
  chem_similarity: 120_000
}

export type BuiltinToolBridge = {
  tools: ToolSpec[]
  toolNames: string[]
  close: () => Promise<void>
}

export type BuiltinStdioBridgeOptions = {
  // Entry script that understands `argSuffix` (the app's own main bundle).
  entryPath: string
  // Defaults to process.execPath; the env sets ELECTRON_RUN_AS_NODE=1 so Electron behaves as Node.
  command?: string
  // Which MCP server the entry script should run.
  argSuffix: string
  // Allowlisted tools and their timeout in ms.
  allowlist: Readonly<Record<string, number>>
  // Environment overrides appended to (not replacing) a string-valued copy of process.env.
  environment?: Record<string, string>
  // Env source override for tests.
  env?: NodeJS.ProcessEnv
  // Name used in failure messages ("notebook" / "chemistry").
  label?: string
  // Allowlisted tools that are safe to overlap (read-only: the two knowledge queries). Everything else
  // stays sequential in the turn loop.
  concurrencySafeNames?: readonly string[]
  // Allowlisted tools whose output can be re-obtained by calling them again (compaction may elide it).
  reobtainableNames?: readonly string[]
  // Where rendered tool images are written for the Visual Critic (S6.2). Without it the placeholder
  // names no path, exactly as before.
  imageScratch?: { directory: string; nextIndex: () => number }
}

// Where rendered tool images are written for the Visual Critic (S6.2). Without it the bridge keeps the
// old behaviour: the placeholder names no path.
export type ToolImageScratch = {
  directory: string
  nextIndex: () => number
}

export type BuiltinNotebookBridgeOptions = {
  entryPath: string
  command?: string
  endpoint: string
  socketPath?: string
  token: string
  projectName: string
  sessionId: string
  workspaceCwd: string
  // Extra environment for the child (defaults to process.env with string values only).
  env?: NodeJS.ProcessEnv
  imageScratch?: ToolImageScratch
}

export type BuiltinChemistryBridgeOptions = {
  entryPath: string
  command?: string
  pythonPath?: string
  env?: NodeJS.ProcessEnv
}

const MAX_RESULT_CHARS = 120_000

// S6.2: image tool results (a notebook cell's rendered figure) are MCP `image` items carrying base64
// only. The model's text gets a placeholder — and before this, nothing on disk ever held the bytes, so
// the Visual Critic had no file to look at. Saving each image under the caller's scratch directory and
// naming that path in the placeholder hands downstream (the chart critic in the turn runner) a real
// path without changing the tool's contract: the text the model reads is still one placeholder line.
const saveImageItem = (imagesDir: string, index: number, mime: string, base64: string): string => {
  const extension =
    mime === 'image/jpeg'
      ? '.jpg'
      : `.${mime.replace(/^image\//, '').replace(/[^a-z0-9]/gi, '') || 'png'}`
  const path = join(imagesDir, `tool-image-${index}${extension}`)
  writeFileSync(path, Buffer.from(base64, 'base64'))
  return path
}

// Exported for the unit test of the image-placeholder path (S6.2).
export const flattenToolResult = (
  result: unknown,
  images?: { directory: string; nextIndex: () => number }
): string => {
  const record = result as {
    content?: Array<Record<string, unknown>>
    structuredContent?: unknown
    isError?: boolean
  }
  const parts: string[] = []
  for (const item of record.content ?? []) {
    const type = typeof item.type === 'string' ? item.type : ''
    if (type === 'text' && typeof item.text === 'string') {
      parts.push(item.text)
    } else if (type === 'image') {
      const data = typeof item.data === 'string' ? item.data : ''
      const mime = typeof item.mimeType === 'string' ? item.mimeType : 'image'
      const saved =
        images && data.length > 0
          ? saveImageItem(images.directory, images.nextIndex(), mime, data)
          : undefined
      parts.push(
        saved
          ? `[${mime}: ${data.length} base64 chars omitted; shown in the notebook preview; saved at ${saved}]`
          : `[${mime}: ${data.length} base64 chars omitted; shown in the notebook preview]`
      )
    } else if (type === 'resource') {
      const resource = item.resource as Record<string, unknown> | undefined
      if (resource && typeof resource.text === 'string') parts.push(resource.text)
      else parts.push(JSON.stringify(item))
    } else {
      parts.push(JSON.stringify(item))
    }
  }
  if (parts.length === 0 && record.structuredContent !== undefined) {
    parts.push(JSON.stringify(record.structuredContent))
  }
  const text = parts.join('\n')
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n…[${text.length - MAX_RESULT_CHARS} chars omitted]`
    : text
}

const stringEnvironment = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const base: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') base[key] = value
  }
  return base
}

// Connects to one stdio MCP server and exposes its allowlisted tools as ToolSpecs. Throws when the
// server cannot be reached or lists no allowlisted tools; the caller decides whether that disables these
// tools for the turn (logged) rather than failing the whole prompt.
export const openBuiltinStdioBridge = async (
  options: BuiltinStdioBridgeOptions
): Promise<BuiltinToolBridge> => {
  const env: Record<string, string> = {
    ...stringEnvironment(options.env ?? process.env),
    ...(options.environment ?? {})
  }
  env.ELECTRON_RUN_AS_NODE = '1'
  const transport = new StdioClientTransport({
    command: options.command ?? process.execPath,
    args: [options.entryPath, options.argSuffix],
    env,
    stderr: 'pipe'
  })
  let stderrTail = ''
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2_000)
  })

  const client = new Client({ name: 'purescience-builtin-mcp-bridge', version: '1.0.0' })
  try {
    await client.connect(transport)
    const listed = await client.listTools()
    const tools: ToolSpec[] = []
    for (const tool of listed.tools ?? []) {
      const timeoutMs = options.allowlist[tool.name]
      if (timeoutMs === undefined) continue
      const schema =
        tool.inputSchema && typeof tool.inputSchema === 'object'
          ? (tool.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} }
      const required = Array.isArray(schema.required)
        ? schema.required.filter((value): value is string => typeof value === 'string')
        : []
      const schemaText = JSON.stringify(schema)
      tools.push({
        name: tool.name,
        description: `${tool.description ?? tool.name}\nArguments (JSON schema): ${schemaText}`,
        ...(required.length > 0 ? { requiredArguments: required } : {}),
        // The same schema also goes out structurally: a description is prose to a model, `parameters` is
        // the contract every OpenAI-compatible vendor actually validates tool calls against.
        parameters: schema,
        defaultTimeoutMs: timeoutMs,
        ...(options.concurrencySafeNames?.includes(tool.name) ? { concurrencySafe: true } : {}),
        ...(options.reobtainableNames?.includes(tool.name) ? { reobtainable: true } : {}),
        run: async (arguments_) => {
          const result = await client.callTool({ name: tool.name, arguments: arguments_ })
          const text = flattenToolResult(result, options.imageScratch)
          if ((result as { isError?: boolean }).isError === true) {
            throw new AgentRuntimeError('tool', text || `tool "${tool.name}" failed`)
          }
          return { text }
        }
      })
    }
    if (tools.length === 0) {
      throw new Error(
        `MCP server exposed no allowlisted tools (saw: ${
          (listed.tools ?? []).map((tool) => tool.name).join(', ') || 'none'
        })`
      )
    }
    let closed = false
    const close = async (): Promise<void> => {
      if (closed) return
      closed = true
      try {
        await client.close()
      } catch {
        // The child may already be gone; closing the transport below is the backstop.
      }
      try {
        await transport.close()
      } catch {
        // Already closed.
      }
    }
    return { tools, toolNames: tools.map((tool) => tool.name), close }
  } catch (error) {
    try {
      await client.close()
    } catch {
      // Nothing to close.
    }
    const detail = stderrTail.trim()
    const message = error instanceof Error ? error.message : String(error)
    const label = options.label ?? 'MCP'
    throw new Error(`${label} MCP bridge failed: ${message}${detail ? ` (stderr: ${detail})` : ''}`)
  }
}

export const openBuiltinNotebookBridge = async (
  options: BuiltinNotebookBridgeOptions
): Promise<BuiltinToolBridge> => {
  const environment: Record<string, string> = {
    PURESCIENCE_NOTEBOOK_RPC_ENDPOINT: options.endpoint,
    PURESCIENCE_NOTEBOOK_RPC_TOKEN: options.token,
    PURESCIENCE_NOTEBOOK_PROJECT_NAME: options.projectName,
    PURESCIENCE_NOTEBOOK_SESSION_ID: options.sessionId,
    PURESCIENCE_NOTEBOOK_WORKSPACE_CWD: options.workspaceCwd
  }
  if (options.socketPath) environment.PURESCIENCE_NOTEBOOK_RPC_SOCKET_PATH = options.socketPath
  return openBuiltinStdioBridge({
    entryPath: options.entryPath,
    ...(options.command === undefined ? {} : { command: options.command }),
    argSuffix: NOTEBOOK_MCP_SERVER_ARG,
    allowlist: BUILTIN_NOTEBOOK_TOOL_ALLOWLIST,
    environment,
    ...(options.env === undefined ? {} : { env: options.env }),
    label: 'notebook'
  })
}

export const openBuiltinChemistryBridge = async (
  options: BuiltinChemistryBridgeOptions
): Promise<BuiltinToolBridge> =>
  openBuiltinStdioBridge({
    entryPath: options.entryPath,
    ...(options.command === undefined ? {} : { command: options.command }),
    argSuffix: CHEMISTRY_MCP_SERVER_ARG,
    allowlist: BUILTIN_CHEMISTRY_TOOL_ALLOWLIST,
    ...(options.pythonPath === undefined
      ? {}
      : { environment: { PURESCIENCE_CHEM_PYTHON: options.pythonPath } }),
    ...(options.env === undefined ? {} : { env: options.env }),
    label: 'chemistry'
  })
