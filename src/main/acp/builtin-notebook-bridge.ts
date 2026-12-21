// Bridges the app's own notebook MCP server into the built-in PureBio-agent runtime.
//
// Why: the external frameworks (Hermes, DeepSeek Harness, CodeBuddy, Claude Code) reach the notebook
// through the notebook MCP server that `session-capability-owner` hands them over stdio or HTTP. The
// built-in runtime instead builds its tool list in-process (`createWorkspaceTools`), and that list had
// no notebook tool at all — a built-in turn on the same task called three file tools and wrote its
// answer from memory, while the other three called `notebook_execute` twenty to forty times and left a
// notebook behind. This module gives the built-in runtime the same server on the same transport the
// stdio path already uses, as additional `ToolSpec`s for `createPureBioAgent` (`extraTools`).
//
// The child is spawned per turn and closed when the turn ends. That matches the agent's own lifetime
// (one agent per turn), keeps the capability token scoped to one turn, and avoids a process that
// outlives a deleted session. The notebook server keeps the kernel/cells in the app-owned runtime; a
// new child process per turn does not lose them, it is only the stdio front-end.

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { AgentRuntimeError } from '../agent-runtime/errors'
import type { ToolSpec } from '../agent-runtime/tool-registry'
import { NOTEBOOK_MCP_SERVER_ARG } from '../mcp-server-args'

// The tools a research turn needs, and how long each may take before the registry's own timeout
// gives up. Long for anything that runs user code or installs packages; short for state/catalog reads.
// Deliberately not "every tool the server exposes": `bash_execute` duplicates the runtime's own
// sandboxed `shell`, and `notebook_shutdown` would let a turn tear down a kernel the user still has
// open. Everything listed here is still gated by TOOL_CAPABILITIES in gate.ts.
export const BUILTIN_NOTEBOOK_TOOL_ALLOWLIST: Readonly<Record<string, number>> = {
  notebook_execute: 900_000,
  repl_execute: 600_000,
  notebook_state: 120_000,
  list_notebook_runtimes: 120_000,
  notebook_bind_runtime: 120_000,
  notebook_switch_runtime: 120_000,
  notebook_restart: 300_000,
  inspect_packages: 120_000,
  manage_packages: 900_000,
  manage_environments: 600_000
}

export type BuiltinNotebookBridgeOptions = {
  // Entry script that understands NOTEBOOK_MCP_SERVER_ARG (the app's own main bundle).
  entryPath: string
  // Defaults to process.execPath; the env sets ELECTRON_RUN_AS_NODE=1 so Electron behaves as Node.
  command?: string
  endpoint: string
  socketPath?: string
  token: string
  projectName: string
  sessionId: string
  workspaceCwd: string
  // Extra environment for the child (defaults to process.env with string values only).
  env?: NodeJS.ProcessEnv
}

export type BuiltinNotebookBridge = {
  tools: ToolSpec[]
  toolNames: string[]
  close: () => Promise<void>
}

const MAX_RESULT_CHARS = 120_000

const flattenToolResult = (result: unknown): string => {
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
      parts.push(`[${mime}: ${data.length} base64 chars omitted; shown in the notebook preview]`)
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

const buildChildEnv = (options: BuiltinNotebookBridgeOptions): Record<string, string> => {
  const base: Record<string, string> = {}
  for (const [key, value] of Object.entries(options.env ?? process.env)) {
    if (typeof value === 'string') base[key] = value
  }
  base.ELECTRON_RUN_AS_NODE = '1'
  base.PURESCIENCE_NOTEBOOK_RPC_ENDPOINT = options.endpoint
  if (options.socketPath) base.PURESCIENCE_NOTEBOOK_RPC_SOCKET_PATH = options.socketPath
  else delete base.PURESCIENCE_NOTEBOOK_RPC_SOCKET_PATH
  base.PURESCIENCE_NOTEBOOK_RPC_TOKEN = options.token
  base.PURESCIENCE_NOTEBOOK_PROJECT_NAME = options.projectName
  base.PURESCIENCE_NOTEBOOK_SESSION_ID = options.sessionId
  base.PURESCIENCE_NOTEBOOK_WORKSPACE_CWD = options.workspaceCwd
  return base
}

// Connects to the notebook MCP server over stdio and exposes its allowlisted tools as ToolSpecs.
// Throws when the server cannot be reached or lists no allowlisted tools; the caller decides whether
// that disables notebook tools for the turn (logged) rather than failing the whole prompt.
export const openBuiltinNotebookBridge = async (
  options: BuiltinNotebookBridgeOptions
): Promise<BuiltinNotebookBridge> => {
  const transport = new StdioClientTransport({
    command: options.command ?? process.execPath,
    args: [options.entryPath, NOTEBOOK_MCP_SERVER_ARG],
    env: buildChildEnv(options),
    stderr: 'pipe'
  })
  let stderrTail = ''
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-2_000)
  })

  const client = new Client({ name: 'purescience-builtin-notebook-bridge', version: '1.0.0' })
  try {
    await client.connect(transport)
    const listed = await client.listTools()
    const tools: ToolSpec[] = []
    for (const tool of listed.tools ?? []) {
      const timeoutMs = BUILTIN_NOTEBOOK_TOOL_ALLOWLIST[tool.name]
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
        defaultTimeoutMs: timeoutMs,
        run: async (arguments_) => {
          const result = await client.callTool({ name: tool.name, arguments: arguments_ })
          const text = flattenToolResult(result)
          if ((result as { isError?: boolean }).isError === true) {
            throw new AgentRuntimeError('tool', text || `notebook tool "${tool.name}" failed`)
          }
          return { text }
        }
      })
    }
    if (tools.length === 0) {
      throw new Error(
        `notebook MCP server exposed no allowlisted tools (saw: ${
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
    throw new Error(`notebook MCP bridge failed: ${message}${detail ? ` (stderr: ${detail})` : ''}`)
  }
}
