import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { isAbsolute } from 'node:path'

import { createLogger } from '../logger'
import { allowImplicitEgressHost, applyEgressToChildEnv } from '../net/egress-runtime'
import { augmentedPathEnv } from '../settings/shell-path'
import { resolveClaudeExecutableForSpawn } from './claude-executable'

const nodeRequire = createRequire(import.meta.url)
const log = createLogger('agent')

// Resolves the packaged Claude ACP agent entry through Node's module resolver. This is a JS entry
// executed by Electron-as-Node, not the native claude binary, so it stays bundled with the app.
// The isolated E2E root can point the entry at a local ACP server instead (the same kind of seam as
// PURESCIENCE_E2E_STORAGE_ROOT): unset in every normal launch, and the value must be absolute so a
// relative path can never silently resolve against the process cwd.
const resolveClaudeAgentAcpEntry = (): string => {
  const override = process.env.PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY?.trim()
  if (override) {
    if (!isAbsolute(override)) {
      throw new Error('PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY must be an absolute path.')
    }
    return override
  }
  return nodeRequire.resolve('@agentclientprotocol/claude-agent-acp/dist/index.js')
}

// Converts Electron's asar virtual path to the real unpacked location for executable files.
const toUnpackedAsarPath = (filePath: string): string =>
  filePath.replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2')

// Env vars carrying an Anthropic endpoint/credentials/model that an isolated provider must not inherit.
const ANTHROPIC_ENV_PREFIX = 'ANTHROPIC_'

// Claude Code's setup-token-based subscription auth. A custom/official provider that does not set
// this var must not inherit the user's Anthropic subscription token from the parent shell.
const CLAUDE_CODE_OAUTH_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN'

// Builds the environment for the ACP agent child process. Credential variables from the parent
// process are dropped unconditionally before the per-provider overrides are applied. The previous
// `if (isolated && ...)` gate relied on every provider always setting CLAUDE_CONFIG_DIR; that
// assumption is load-bearing — a future provider that forgets to set it would silently inherit
// credentials from the host shell and undo the isolation guarantee. Failing closed here keeps
// the agent process honest even if a provider misses the override. CLAUDE_CONFIG_DIR is then
// overwritten by `envOverrides` (set by every provider that spawns the agent) so the app-owned
// config dir wins regardless of what was in the parent env.
const buildAgentSpawnEnv = (
  sourceEnv: NodeJS.ProcessEnv,
  envOverrides: Record<string, string>,
  executablePath: string
): NodeJS.ProcessEnv => {
  if (!envOverrides.CLAUDE_CONFIG_DIR?.trim()) {
    throw new Error(
      'Claude config directory is not configured. Refusing to start outside app-owned isolation.'
    )
  }

  const base: NodeJS.ProcessEnv = {}

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (
      key.startsWith(ANTHROPIC_ENV_PREFIX) ||
      key === CLAUDE_CODE_OAUTH_TOKEN ||
      key === 'CLAUDE_CONFIG_DIR'
    ) {
      continue
    }
    base[key] = value
  }

  return {
    ...base,
    ...envOverrides,
    CLAUDE_CODE_EXECUTABLE: executablePath,
    ELECTRON_RUN_AS_NODE: '1'
  }
}

// Spawn configuration for the ACP agent. `executablePath` is the system-installed claude resolved by
// detection; `envOverrides` carries the active provider's credentials/model. The app no longer ships
// a bundled claude binary, so a missing executablePath is a hard, actionable error.
export type SpawnClaudeAgentAcpOptions = {
  envOverrides?: Record<string, string>
  executablePath?: string
}

// Starts the Claude ACP agent as a child process with pipe-based IO, injecting the active provider's
// environment and pointing CLAUDE_CODE_EXECUTABLE at the detected system claude.
const spawnClaudeAgentAcp = ({
  envOverrides = {},
  executablePath
}: SpawnClaudeAgentAcpOptions = {}): ChildProcessWithoutNullStreams => {
  if (!executablePath) {
    throw new Error(
      'Claude executable path is not configured. Complete Claude detection in settings first.'
    )
  }

  // Electron is the Node runtime available after packaging; this keeps dev and packaged paths aligned.
  // PATH is augmented with common CLI locations so a Finder-launched (packaged) app — whose PATH omits
  // Homebrew/user bins — can still run claude and the tools it shells out to, instead of hanging.
  const entryPath = resolveClaudeAgentAcpEntry()
  // On Windows, a `claude.cmd` shim can't be spawned by the SDK without a shell (spawn EINVAL); resolve
  // it to the underlying cli.js so the SDK runs it via node. Native/Unix executables pass through.
  const resolvedExecutablePath = resolveClaudeExecutableForSpawn(executablePath)

  // A win32 path still ending in .cmd/.bat here could not be resolved to the cli.js/.exe it wraps, so
  // the SDK's shell-less spawn below will fail with `spawn EINVAL` (surfacing as an opaque
  // acp:create-session "internal error"). Warn with the paths (no secrets) so the cause is actionable.
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedExecutablePath)) {
    log.warn('claude executable is an unresolved .cmd/.bat shim; spawn will likely fail (EINVAL)', {
      executablePath: resolvedExecutablePath,
      hint: 'Re-run Claude detection, or install the app-managed native binary in settings.'
    })
  }

  const env = buildAgentSpawnEnv(
    augmentedPathEnv(process.env),
    envOverrides,
    resolvedExecutablePath
  )

  // Opt-in deep diagnostics: launch the app with PURESCIENCE_DEBUG_AGENT=1 to make the Claude Agent
  // SDK emit its internals to stderr (captured into the log). Off by default so verbose turn detail is
  // never written to disk without the user explicitly asking for it.
  const debugAgent = process.env.PURESCIENCE_DEBUG_AGENT === '1'

  if (debugAgent) {
    env.DEBUG_CLAUDE_AGENT_SDK = '1'
  }

  // The agent's own network traffic now goes through the app's egress proxy: without this the allowlist
  // and the in-conversation approval card never saw the agent's shell/tool requests at all. The provider
  // endpoint is registered as an implicit allowed host first, because suspending the request that runs
  // the turn behind an approval card would stall every conversation.
  for (const key of ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'XAI_BASE_URL', 'GEMINI_BASE_URL']) {
    allowImplicitEgressHost(env[key])
  }
  const childEnv = applyEgressToChildEnv(env)

  log.info('spawning ACP agent', {
    executablePath: resolvedExecutablePath,
    rawExecutablePath: executablePath,
    entryPath,
    isolated: 'CLAUDE_CONFIG_DIR' in envOverrides,
    debug: debugAgent,
    // Endpoint/model are not secret and pinpoint routing bugs; the token is never logged.
    baseUrl: childEnv.ANTHROPIC_BASE_URL,
    model: childEnv.ANTHROPIC_MODEL,
    configDir: childEnv.CLAUDE_CONFIG_DIR,
    // Proxy presence only (never the values): a Finder-launched packaged app inherits no login shell,
    // so no proxy being set is the usual cause of in-app network failures while the terminal works.
    // Collapsed to one flag to keep the line readable; PATH stays out of the routine line.
    proxied: Boolean(
      childEnv.http_proxy ||
      childEnv.HTTP_PROXY ||
      childEnv.https_proxy ||
      childEnv.HTTPS_PROXY ||
      childEnv.all_proxy ||
      childEnv.ALL_PROXY
    )
  })

  const child = spawn(process.execPath, [entryPath], {
    env: childEnv,
    stdio: 'pipe',
    windowsHide: true
  })

  child.on('error', (error) => log.error('ACP agent process error', error))
  child.on('exit', (code, signal) => log.info('ACP agent process exited', { code, signal }))

  return child
}

export { buildAgentSpawnEnv, resolveClaudeAgentAcpEntry, spawnClaudeAgentAcp, toUnpackedAsarPath }
