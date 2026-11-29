#!/usr/bin/env node

/* eslint-disable @typescript-eslint/explicit-function-return-type */

import { createHash } from 'node:crypto'

import { renderAudit, verifyPackage } from '../../scripts/verify-session-package.mjs'
import { closeSync, openSync, realpathSync } from 'node:fs'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { findServiceState, readWebToken, resolveConfigRoot, STATE_FILE } from './config-root.mjs'
import {
  EXIT_APP_NOT_RUNNING,
  EXIT_STATE_UNUSABLE,
  findExternalMcpState,
  linesOf,
  listExternalMcpTools,
  runExternalMcpBridge
} from './external-mcp-bridge.mjs'
import { connectToPureScience } from './index.mjs'
import { locateApp } from './locate-app.mjs'
import { formatDoctor, formatInit, runDoctor, runInit } from './doctor.mjs'

const DEFAULT_PORT = 44100
const START_TIMEOUT_MS = 30_000
const STOP_TIMEOUT_MS = 15_000

const usage = `Usage: purescience <command> [options]

Commands:
  start       Start the headless backend and localhost web UI
  stop        Gracefully stop the backend
  status      Show backend status
  url         Print the authenticated web URL
  project list
  project create <name> [--description <text>]
  run --project <id-or-name> (--prompt <text> | --prompt-file <path>) [--wait]
  run status <run-id>
  session status <session-id>
  package export <session-id> --out <path> [--mode full] [--project <id-or-name>]
                         Write the portable session package (.science) this app would hand you
  package import <path> [--project <id-or-name>]
                         Land a package as a new read-only session on this machine
  package verify <path> [--json | --markdown]
                         Check a package against its own record without the app running.
                         Exit codes: 0 record intact, 1 record broken, 2 not a readable package
  artifacts list <session-id>
  artifacts download <artifact-id> --output <path>
  ready                  Print the environment readiness judgement as it stands
  doctor                 Report locally measured facts (paths, pid, permissions, versions).
                         The readiness judgement itself comes from the ready command.
  init                   Create or confirm the config root (writes no settings, overwrites nothing)
  replay <versionId>     Re-run a recorded artifact version and compare what comes back
                         (needs --project, --session and --artifact)
  runtime list           List the Python/R runtimes the app can see
  connectors list        List connectors and whether each is enabled
  capabilities [--session <session-id>]
                         List capability contracts; with --session, say what each still needs
  mcp                    Serve this app's tools over stdio to an outside MCP client
                         (reads, plus an archive that the app's own approval card gates)
                         (requires the app to be running; --list-tools prints what it exposes)
                         Exit codes: 0 normal end, 3 app not reachable, 4 published state unusable
  rollback-to-0.7.3 --yes [--output <path>]

Options:
  --port <port>          Web service port (default: 44100)
  --app-path <path>      Installed PureScience executable
  --config-root <path>   Config directory override
  --data-root <path>     Current Data Root override (rollback only)
  --project <id-or-name> Project id or exact name
  --session <id>         Resume an existing session
  --prompt <text>        Prompt text (or read stdin when omitted)
  --prompt-file <path>   Read the prompt from a UTF-8 file
  --approval-profile <profile>  ask, auto, or full (default: ask)
  --skill <id>           Force-load a skill for this run (repeatable)
  --wait                 Wait for the run to finish
  --timeout-ms <ms>      Stop waiting after this many milliseconds
  --jsonl                With run --wait, stream one machine-readable event per line
  --output <path>        Artifact download destination
  --yes                  Confirm the offline rollback conversion
  --no-open              Do not open the browser after start
  --no-sandbox           Disable Chromium's process sandbox (security risk; start only)
  --json                 Emit one machine-readable result
  --option <optionId>    Answer a pending permission request with this option (approve)
  --cancel               Deny a pending permission request (approve)
  --list-tools           With mcp: print the tools the running app exposes, then exit
  -h, --help             Show this help`

// Flags that take a value, mapped to their camelCase option key (explicit so new hyphenated flags
// can't collide the way a generic slice/replace would).
const VALUE_OPTIONS = {
  '--port': 'port',
  '--app-path': 'appPath',
  '--config-root': 'configRoot',
  '--data-root': 'dataRoot',
  '--project': 'project',
  '--session': 'session',
  '--prompt': 'prompt',
  '--prompt-file': 'promptFile',
  '--approval-profile': 'approvalProfile',
  '--artifact': 'artifactId',
  '--timeout-ms': 'timeoutMs',
  '--description': 'description',
  '--output': 'output',
  // The package verbs name their destination separately from an artifact `--output`: one is a package
  // this app wrote, the other is a file it received.
  '--out': 'out',
  '--mode': 'mode',
  // Option id to answer a pending permission request with (see `approve`).
  '--option': 'option'
}

const TASK_COMMANDS = new Set([
  'project',
  'run',
  'session',
  'package',
  'artifacts',
  // Read-only machine-readable state (P3-8). Each projects what the settings window already shows.
  'ready',
  'runtime',
  'connectors',
  // Re-running a recorded artifact version and comparing what comes back (2.1).
  'replay',
  // Answering the permission cards a headless run cannot click (there is no window in `start --no-open`).
  'permissions',
  'approve',
  // Capability contracts and per-session readiness, projected from the app's own registry.
  'capabilities'
])
const GROUP_COMMANDS = new Set([
  'project',
  'session',
  'package',
  'artifacts',
  'runtime',
  'connectors'
])

export class CliUsageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CliUsageError'
    this.code = 'invalid_cli_usage'
    this.exitCode = 2
  }
}

export const parseCliArgs = (argv) => {
  const args = [...argv]
  const command = args.shift()
  const subcommand =
    GROUP_COMMANDS.has(command) || (command === 'run' && args[0] === 'status')
      ? args.shift()
      : undefined
  const options = {
    open: true,
    json: false,
    ...(TASK_COMMANDS.has(command) ? { jsonl: false } : {}),
    ...(command === 'run' ? { wait: false } : {})
  }
  const positionals = []
  while (args.length > 0) {
    const arg = args.shift()
    if (arg === '--no-open') options.open = false
    else if (arg === '--no-sandbox') options.noSandbox = true
    else if (arg === '--json') options.json = true
    else if (arg === '--markdown') options.markdown = true
    else if (arg === '--yes') options.yes = true
    else if (arg === '--jsonl') options.jsonl = true
    else if (arg === '--wait') options.wait = true
    else if (arg === '--cancel') options.cancel = true
    else if (arg === '--list-tools') options.listTools = true
    else if (arg === '--skill') {
      const value = args.shift()
      if (!value) throw new CliUsageError('--skill requires a value.')
      options.skills = [...(options.skills ?? []), value]
    } else if (arg === '-h' || arg === '--help') options.help = true
    else if (Object.hasOwn(VALUE_OPTIONS, arg)) {
      const value = args.shift()
      if (!value) throw new CliUsageError(`${arg} requires a value.`)
      options[VALUE_OPTIONS[arg]] = value
    } else if (arg.startsWith('-')) {
      throw new CliUsageError(`Unknown option: ${arg}`)
    } else {
      positionals.push(arg)
    }
  }
  if (options.port !== undefined) {
    const port = Number.parseInt(options.port, 10)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CliUsageError(`Invalid port: ${options.port}`)
    }
    options.port = port
  }
  if (options.approvalProfile && !['ask', 'auto', 'full'].includes(options.approvalProfile)) {
    throw new CliUsageError(`Invalid approval profile: ${options.approvalProfile}`)
  }
  if (options.timeoutMs !== undefined) {
    const timeoutMs = Number(options.timeoutMs)
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      throw new CliUsageError(`Invalid timeout: ${options.timeoutMs}`)
    }
    options.timeoutMs = timeoutMs
  }
  if (options.json && options.jsonl) {
    throw new CliUsageError('Use only one of --json or --jsonl.')
  }
  if (options.jsonl && (command !== 'run' || subcommand || !options.wait)) {
    throw new CliUsageError('--jsonl requires run --wait.')
  }
  if (options.timeoutMs !== undefined && (command !== 'run' || subcommand || !options.wait)) {
    throw new CliUsageError('--timeout-ms requires run --wait.')
  }
  if (options.noSandbox && command !== 'start') {
    throw new CliUsageError('--no-sandbox requires start.')
  }
  if (options.yes && command !== 'rollback-to-0.7.3') {
    throw new CliUsageError('--yes requires rollback-to-0.7.3.')
  }
  if (options.dataRoot && command !== 'rollback-to-0.7.3') {
    throw new CliUsageError('--data-root requires rollback-to-0.7.3.')
  }
  if (options.listTools && command !== 'mcp') {
    throw new CliUsageError('--list-tools requires mcp.')
  }
  return {
    command,
    ...(subcommand ? { subcommand } : {}),
    ...(positionals.length ? { positionals } : {}),
    options
  }
}

export const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

const authenticatedUrl = async (state, deps = DEFAULT_DEPS) => {
  const token = await deps.readWebToken(state.configRoot)
  return `http://127.0.0.1:${state.port}/?token=${encodeURIComponent(token)}`
}

const healthCheck = async (state, deps = DEFAULT_DEPS) => {
  if (!state || !deps.isAlive(state.pid)) return false
  try {
    const token = await deps.readWebToken(state.configRoot)
    const response = await deps.fetch(`http://127.0.0.1:${state.port}/api/bootstrap`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1_500)
    })
    return response.ok
  } catch {
    return false
  }
}

const sleep = (milliseconds) =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds))

const waitForState = async (
  configRoot,
  deps = DEFAULT_DEPS,
  timeoutMs = START_TIMEOUT_MS,
  signal
) => {
  const deadline = deps.now() + timeoutMs
  while (deps.now() < deadline && !signal?.aborted) {
    const state = await deps.findServiceState({ override: configRoot })
    if (signal?.aborted) return undefined
    if (await healthCheck(state, deps)) return state
    if (signal?.aborted) return undefined
    await deps.sleep(250)
  }
  return undefined
}

// Keep the health poll and child-process lifecycle coupled: a fatal Electron startup error must not
// look like a slow service startup and consume the full CLI timeout.
export const waitForStartup = async (
  configRoot,
  child,
  deps = DEFAULT_DEPS,
  timeoutMs = START_TIMEOUT_MS
) => {
  const abortController = new AbortController()
  let cleanup = () => {}
  const childFailure = new Promise((resolveFailure) => {
    const onExit = (code, signal) => {
      // An already-running desktop app receives --serve through Electron's second-instance relay.
      // The relay exits successfully before the primary app has necessarily written service state.
      if (code === 0 && signal === null) return
      abortController.abort()
      resolveFailure({ kind: 'exit', code, signal })
    }
    const onError = (error) => {
      abortController.abort()
      resolveFailure({ kind: 'error', error })
    }
    child.once('exit', onExit)
    child.once('error', onError)
    cleanup = () => {
      child.off('exit', onExit)
      child.off('error', onError)
    }
  })
  const healthy = waitForState(configRoot, deps, timeoutMs, abortController.signal).then((state) =>
    state ? { kind: 'ready', state } : { kind: 'timeout' }
  )
  try {
    return await Promise.race([healthy, childFailure])
  } finally {
    abortController.abort()
    cleanup()
  }
}

const openBrowser = (url) => {
  const [command, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()
}

const removeStateFiles = async (configRoot) => {
  await rm(join(configRoot, STATE_FILE), { force: true })
}

// Force-kills the daemon's entire process tree after graceful shutdown failed. The daemon is spawned
// detached, so on POSIX it leads its own process group: negating the PID signals the whole group
// (agent/Notebook children included), and SIGKILL is required because the graceful SIGTERM was ignored.
const forceKillTree = (pid) => {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // Group already gone or never formed: fall back to the lone leader.
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already dead.
    }
  }
}

// The real I/O the commands use, bundled so tests can substitute fakes. Declared after the helpers it
// references so its initializer sees them; commands take `deps = DEFAULT_DEPS`, so production callers
// pass nothing and get these.
const DEFAULT_DEPS = {
  findServiceState: (options) => findServiceState(options),
  readWebToken: (configRoot) => readWebToken(configRoot),
  isAlive: isProcessAlive,
  forceKill: forceKillTree,
  removeState: (configRoot) => removeStateFiles(configRoot),
  fetch: (input, init) => fetch(input, init),
  sleep,
  now: () => Date.now(),
  log: (...args) => console.log(...args),
  warn: (...args) => console.warn(...args)
}

// Waits for the daemon to exit gracefully, then force-kills its process tree and verifies the process
// is actually gone. Returns true iff it stopped. The caller sends the graceful shutdown request first;
// all timing/kill primitives are injected so the escalation path is testable without real processes.
export const terminateDaemon = async (pid, opts) => {
  const {
    isAlive,
    forceKill,
    sleep: sleepFn,
    now,
    gracefulTimeoutMs,
    killTimeoutMs,
    onForceKill
  } = opts
  const deadline = now() + gracefulTimeoutMs
  while (now() < deadline && isAlive(pid)) await sleepFn(250)
  if (!isAlive(pid)) return true

  onForceKill?.()
  forceKill(pid)
  const killDeadline = now() + killTimeoutMs
  while (now() < killDeadline && isAlive(pid)) await sleepFn(250)
  return !isAlive(pid)
}

// Waits for an attached web service (one riding on the desktop app) to stop responding after a graceful
// shutdown request. Returns true once it is no longer healthy. Never kills the pid — that process is the
// user's app, not a daemon this CLI owns, so if it refuses to stop we fail loudly rather than force it.
const waitForWebServiceStopped = async (state, deps, timeoutMs) => {
  const deadline = deps.now() + timeoutMs
  while (deps.now() < deadline) {
    if (!(await healthCheck(state, deps))) return true
    await deps.sleep(250)
  }
  return false
}

const readLogTail = async (logPath) => {
  try {
    const text = await readFile(logPath, 'utf8')
    return text.split(/\r?\n/).slice(-30).join('\n')
  } catch {
    return ''
  }
}

export const openLaunchLog = (logPath) => openSync(logPath, 'w')

export const buildAppLaunchArgs = (appArgs, options, port) => [
  ...(options.noSandbox ? ['--no-sandbox'] : []),
  ...appArgs,
  // `--purescience-headless` instead of `--headless`: Chromium consumes `--headless` and renders
  // native menus (like the tray context menu) invisibly on Windows (electron/electron#48982).
  '--purescience-headless',
  `--serve=${port}`
]

const sandboxFailurePattern =
  /SUID sandbox helper binary.*not configured correctly|No usable sandbox|The setuid sandbox is not running/i

export const formatStartupFailure = (outcome, logTail, options) => {
  if (!options.noSandbox && sandboxFailurePattern.test(logTail)) {
    return [
      'PureScience could not start because Chromium sandboxing is unavailable on this host.',
      logTail,
      'This can occur when an AppImage mount cannot provide the SUID permissions required by Chromium; some Linux hosts also restrict unprivileged user namespaces.',
      'For an explicit rootless fallback, run "purescience start --no-sandbox".',
      "Warning: --no-sandbox disables Chromium's process sandbox and reduces security. Prefer the Debian package or a host configuration that supports sandboxed startup."
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  if (outcome.kind === 'error') return `Could not start PureScience: ${outcome.error.message}`

  const exitStatus = outcome.signal
    ? ` after receiving ${outcome.signal}`
    : ` with exit code ${outcome.code ?? 'unknown'}`
  return `PureScience exited before becoming healthy${exitStatus}.${logTail ? `\n\n${logTail}` : ''}`
}

const startCommand = async (options, deps = DEFAULT_DEPS) => {
  const existing = await deps.findServiceState({ override: options.configRoot })
  if (await healthCheck(existing, deps)) {
    const url = await authenticatedUrl(existing, deps)
    deps.log(`PureScience is already running (PID ${existing.pid}).`)
    if (options.open) openBrowser(url)
    else deps.log('Run "purescience url" to print a browser login URL.')
    return
  }

  const app = await locateApp({ appPath: options.appPath })
  if (app.packaged && options.configRoot) {
    throw new Error('--config-root is only supported for development builds.')
  }
  const configRoot = resolveConfigRoot({
    packaged: app.packaged,
    override: options.configRoot,
    env: app.packaged ? {} : process.env
  })
  await mkdir(configRoot, { recursive: true })
  await deps.removeState(configRoot)

  const logPath = join(configRoot, 'cli-daemon.log')
  const logFd = openLaunchLog(logPath)
  const port = options.port ?? DEFAULT_PORT
  const childEnv = {
    ...process.env,
    ...(app.packaged ? {} : { PURESCIENCE_STORAGE_ROOT: configRoot }),
    PURESCIENCE_WEB_PORT: String(port)
  }
  // The installed launcher runs this CLI via the app's Electron in Node mode (ELECTRON_RUN_AS_NODE=1).
  // Drop it here so the daemon we spawn starts as the normal Electron app, not another Node process.
  delete childEnv.ELECTRON_RUN_AS_NODE
  if (options.noSandbox) {
    deps.warn("Warning: --no-sandbox disables Chromium's process sandbox and reduces security.")
  }
  const child = spawn(app.command, buildAppLaunchArgs(app.args, options, port), {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: childEnv
  })
  const startupPromise = waitForStartup(configRoot, child, deps)
  child.unref()
  closeSync(logFd)

  const startup = await startupPromise
  if (startup.kind !== 'ready') {
    const logTail = await readLogTail(logPath)
    if (startup.kind !== 'timeout') {
      throw new Error(formatStartupFailure(startup, logTail, options))
    }
    throw new Error(
      `PureScience did not become healthy within ${START_TIMEOUT_MS / 1000}s.${logTail ? `\n\n${logTail}` : ''}`
    )
  }
  const state = startup.state
  const url = await authenticatedUrl(state, deps)
  deps.log(`PureScience started (PID ${state.pid}).`)
  if (options.open) openBrowser(url)
  else deps.log('Run "purescience url" to print a browser login URL.')
}

const findCurrentState = async (options, deps = DEFAULT_DEPS) => {
  const state = await deps.findServiceState({ override: options.configRoot })
  if (!state) return undefined
  if (!deps.isAlive(state.pid)) {
    await deps.removeState(state.configRoot)
    return undefined
  }
  return state
}

export const stopCommand = async (options, deps = DEFAULT_DEPS) => {
  const state = await findCurrentState(options, deps)
  if (!state) {
    deps.log('PureScience is not running.')
    return
  }
  const token = await deps.readWebToken(state.configRoot)
  try {
    const response = await deps.fetch(`http://127.0.0.1:${state.port}/api/shutdown`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3_000)
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    await response.arrayBuffer()
  } catch (error) {
    deps.warn(`Graceful shutdown failed: ${error.message}`)
  }

  // Attached: the web service rides on the running desktop app. A graceful request stops only the web
  // service; the app stays up. Never fall through to force-killing — that pid is the user's app.
  if (state.attached) {
    const stopped = await waitForWebServiceStopped(state, deps, STOP_TIMEOUT_MS)
    if (!stopped) {
      throw new Error(
        `Could not stop the PureScience web service (PID ${state.pid}); the app is still serving.`
      )
    }
    await deps.removeState(state.configRoot)
    deps.log('PureScience web service stopped; the app is still running.')
    return
  }

  const stopped = await terminateDaemon(state.pid, {
    isAlive: deps.isAlive,
    forceKill: deps.forceKill,
    sleep: deps.sleep,
    now: deps.now,
    gracefulTimeoutMs: STOP_TIMEOUT_MS,
    killTimeoutMs: 2_000,
    onForceKill: () => deps.warn('Graceful shutdown timed out; force-killing the process tree.')
  })
  // Only claim success (and drop the state file) once the process is confirmed gone; otherwise leave
  // the state in place and fail loudly so the user isn't told it stopped when it didn't.
  if (!stopped) {
    throw new Error(`Could not stop PureScience (PID ${state.pid}); it is still running.`)
  }
  await deps.removeState(state.configRoot)
  deps.log('PureScience stopped.')
}

export const statusCommand = async (options, deps = DEFAULT_DEPS) => {
  const state = await findCurrentState(options, deps)
  const running = await healthCheck(state, deps)
  if (options.json) {
    deps.log(JSON.stringify(running ? { running: true, ...state } : { running: false }, null, 2))
  } else if (running) {
    deps.log(`PureScience is running (PID ${state.pid}, port ${state.port}).`)
  } else {
    deps.log('PureScience is not running.')
  }
  if (!running) process.exitCode = 1
}

export const urlCommand = async (options, deps = DEFAULT_DEPS) => {
  const state = await findCurrentState(options, deps)
  if (!(await healthCheck(state, deps))) throw new Error('PureScience is not running.')
  deps.log(await authenticatedUrl(state, deps))
}

const writeDownload = async (response, output) => {
  if (!response.body) throw new Error('Artifact download returned no data.')
  await pipeline(Readable.fromWeb(response.body), createWriteStream(output))
}

// The package verbs' two named reasons for failing differently from everything else: a server that
// answered and refused is a verdict on the request (exit 2), while a service that could not be reached is a
// transport failure (exit 3). Collapsing them into one code makes a script unable to tell "this package is
// not a package" from "the app is not running".
const packageMode = (raw) => {
  if (raw === undefined) return 'essential'
  // `lean` is what the plan called the essentials-only mode; the wire contract calls it `essential`.
  if (raw === 'lean') return 'essential'
  if (raw !== 'essential' && raw !== 'full') {
    throw new CliUsageError(`Invalid package mode: ${raw} (expected essential or full)`)
  }
  return raw
}

const packageRequest = async (operation) => {
  try {
    return await operation()
  } catch (error) {
    const refused = error?.status !== undefined
    const wrapped = new Error(error instanceof Error ? error.message : String(error))
    wrapped.code = refused ? (error.code ?? 'package_refused') : 'package_transport_failed'
    wrapped.exitCode = refused ? 2 : 3
    throw wrapped
  }
}

const TASK_DEPS = {
  connect: (options) => connectToPureScience(options),
  readFile: (path) => readFile(path, 'utf8'),
  readStdin: () => readFile(0, 'utf8'),
  writeDownload,
  log: (...args) => console.log(...args),
  warn: (...args) => console.warn(...args),
  stdinIsTTY: process.stdin.isTTY,
  setExitCode: (code) => {
    process.exitCode = code
  }
}

// The re-run verdict, as three separate facts plus the reasons. Merging them into one sentence is how a
// reader ends up believing a re-run reproduced a result in an environment that was never rebuilt.
const describeReplayResult = (result) => {
  const report = result?.report
  if (!report) return 'No verdict was returned.'
  const lines = [
    `verdict:    ${report.verdict}`,
    `mode:       ${report.mode}`,
    `origin:     ${report.origin}`,
    `environment: ${result.environment ?? 'unknown'}`
  ]
  if (result.stopped) lines.push(`stopped:    ${result.stopped}`)
  if (result.execution && 'via' in result.execution) {
    lines.push(
      `ran:        ${result.execution.via} in ${result.execution.durationMs}ms (exit ${String(result.execution.exitCode)})`
    )
  }
  for (const file of report.files ?? []) {
    const offset = file.status === 'differs' ? ` at byte ${file.firstDifferingByte}` : ''
    lines.push(`file:       ${file.path} ${file.status}${offset}`)
  }
  for (const reason of report.reasons ?? []) lines.push(`reason:     ${reason}`)
  return lines.join('\n')
}

const outputValue = (value, options, deps) => {
  if (options.json || options.jsonl) deps.log(JSON.stringify(value))
  else if (Array.isArray(value)) {
    for (const item of value) {
      deps.log(`${item.id}\t${item.name ?? item.title ?? item.path ?? ''}`.trimEnd())
    }
  } else {
    deps.log(
      typeof value === 'string'
        ? value
        : [value.id, value.name ?? value.title ?? value.status ?? value.path]
            .filter(Boolean)
            .join('\t') || JSON.stringify(value)
    )
  }
}

export const rollbackCommand = async (options, dependencies = {}) => {
  const defaultRunRollback = async (rollbackOptions) => {
    const { runRollbackToV073 } = await import('./rollback-to-0.7.3.mjs')
    return runRollbackToV073(rollbackOptions)
  }
  const deps = {
    runRollback: defaultRunRollback,
    log: (...args) => console.log(...args),
    ...dependencies
  }
  if (!options.json) {
    deps.log('Validating and copying rollback data. Keep this terminal open until it completes...')
  }
  const manifest = await deps.runRollback({
    configRoot: options.configRoot,
    dataRoot: options.dataRoot,
    output: options.output,
    confirm: options.yes === true
  })
  if (options.json) {
    deps.log(JSON.stringify(manifest))
    return
  }
  deps.log(`Prepared an isolated PureScience ${manifest.targetVersion} rollback.`)
  deps.log(`Rollback Data Root: ${manifest.rollbackDataRoot}`)
  deps.log(`Preserved newer Config Root: ${manifest.preservedConfigRoot}`)
  deps.log(`Preserved newer Data Root: ${manifest.preservedDataRoot}`)
  deps.log(`Converted Sessions: ${manifest.sessionsConverted}`)
  deps.log(`You can now install and start PureScience ${manifest.targetVersion}.`)
}

const readPrompt = async (options, deps) => {
  const sources = [options.prompt !== undefined, options.promptFile !== undefined].filter(Boolean)
  if (sources.length > 1) throw new CliUsageError('Use only one of --prompt or --prompt-file.')
  if (options.prompt !== undefined) return options.prompt.trim()
  if (options.promptFile !== undefined) return (await deps.readFile(options.promptFile)).trim()
  if (deps.stdinIsTTY) {
    throw new CliUsageError('Provide --prompt, --prompt-file, or pipe a prompt on stdin.')
  }
  return (await deps.readStdin()).trim()
}

const emitRunEvent = (event, options, deps) => {
  if (options.jsonl) {
    deps.log(JSON.stringify(event))
  } else if (event.type === 'permission.requested') {
    deps.warn(
      'Run is waiting for approval. Approve the request in PureScience Desktop or the Web UI.'
    )
  } else if (
    event.type === 'run.event' &&
    event.data?.kind !== 'message' &&
    (event.data?.title || event.data?.text)
  ) {
    deps.log(event.data.title ?? event.data.text)
  }
}

const streamRunEvents = async (eventStream, sessionIdRef, options, deps, signal) => {
  try {
    for await (const event of eventStream) {
      const eventSessionId = event?.data?.sessionId
      if (!sessionIdRef.current) {
        sessionIdRef.pending.push(event)
        continue
      }
      if (eventSessionId && eventSessionId !== sessionIdRef.current) continue
      emitRunEvent(event, options, deps)
    }
  } catch (error) {
    if (!signal.aborted) throw error
  }
}

export const runTaskCommand = async (parsed, dependencies = {}) => {
  const deps = { ...TASK_DEPS, ...dependencies }
  const { command, subcommand, positionals = [], options } = parsed

  // Offline by design, so it runs before the connect below: a reviewer checking a package must not need the
  // app running, and "could not verify because the app is closed" is the one failure this command cannot have.
  if (command === 'package' && subcommand === 'verify') {
    const packagePath = positionals[0]
    if (!packagePath) throw new CliUsageError('Package path is required.')
    const bytes = await readFile(packagePath)
    let report
    try {
      report = verifyPackage(bytes)
    } catch (error) {
      // A file that is not a package is a usage problem, not a broken record: exit 2 either way, but the
      // message has to say which of the two happened.
      throw new CliUsageError(error instanceof Error ? error.message : 'package could not be read')
    }
    // 一份可以贴在引用旁边的审计页。判定与 --json 完全同源，只是排版不同 —— 两套输出两套判断
    // 就会长出"页面说没问题、机器说有问题"这种最坏的差异。
    if (options.markdown) deps.log(renderAudit(report, { path: packagePath }))
    else outputValue(report, options, deps)
    if (!report.ok) process.exitCode = 1
    return
  }

  const client = await deps.connect({ configRoot: options.configRoot })

  if (command === 'project' && subcommand === 'list') {
    outputValue(await client.listProjects(), options, deps)
    return
  }
  if (command === 'project' && subcommand === 'create') {
    const name = positionals.join(' ').trim()
    if (!name) throw new CliUsageError('Project name is required.')
    outputValue(
      await client.createProject({ name, description: options.description }),
      options,
      deps
    )
    return
  }
  if (command === 'session' && subcommand === 'status') {
    const sessionId = positionals[0]
    if (!sessionId) throw new CliUsageError('Session id is required.')
    outputValue(await client.getSession(sessionId), options, deps)
    return
  }
  // D1: the portable-session package, scripted. Both verbs ride the same HTTP endpoints the Web
  // download/upload routes expose, so the CLI has no transport of its own to get wrong.
  if (command === 'package' && subcommand === 'export') {
    const sessionId = positionals[0]
    if (!sessionId) throw new CliUsageError('Session id is required.')
    if (!options.out) throw new CliUsageError('--out is required.')
    const mode = packageMode(options.mode)
    const response = await packageRequest(() =>
      client.downloadSessionPackage(sessionId, { mode, projectId: options.project })
    )
    await deps.writeDownload(response, options.out)
    const output = resolve(options.out)
    // Bytes and digest, read from the file that was just written: a caller comparing three surfaces
    // needs the numbers, not a claim that the copy worked.
    const written = await readFile(output)
    outputValue(
      {
        sessionId,
        output,
        mode,
        bytes: written.byteLength,
        sha256: createHash('sha256').update(written).digest('hex')
      },
      options,
      deps
    )
    return
  }
  if (command === 'package' && subcommand === 'import') {
    const packagePath = positionals[0]
    if (!packagePath) throw new CliUsageError('Package path is required.')
    const bytes = await readFile(packagePath)
    const result = await packageRequest(() =>
      client.importSessionPackage(bytes, { projectId: options.project })
    )
    outputValue(result, options, deps)
    return
  }
  if (command === 'artifacts' && subcommand === 'list') {
    const sessionId = positionals[0]
    if (!sessionId) throw new CliUsageError('Session id is required.')
    outputValue(await client.listArtifacts(sessionId), options, deps)
    return
  }
  if (command === 'artifacts' && subcommand === 'download') {
    const artifactId = positionals[0]
    if (!artifactId) throw new CliUsageError('Artifact id is required.')
    if (!options.output) throw new CliUsageError('--output is required.')
    const response = await client.downloadArtifact(artifactId)
    await deps.writeDownload(response, options.output)
    outputValue({ artifactId, output: resolve(options.output) }, options, deps)
    return
  }
  if (command === 'run' && subcommand === 'status') {
    const runId = positionals[0]
    if (!runId) throw new CliUsageError('Run id is required.')
    outputValue(await client.getRun(runId), options, deps)
    return
  }
  // P3-8: the same readiness judgement, runtime survey and connector list the settings window renders.
  // Nothing is re-decided here — a second implementation of "is this machine ready" is the failure mode
  // this command exists to avoid, so it prints exactly what the app decided.
  if (command === 'ready') {
    outputValue(await client.getReadiness(), options, deps)
    return
  }
  if (command === 'runtime' && subcommand === 'list') {
    outputValue(await client.listRuntimes(), options, deps)
    return
  }
  if (command === 'connectors' && subcommand === 'list') {
    outputValue(await client.listConnectors(), options, deps)
    return
  }
  // What each capability needs and leaves behind; with --session, the app also says whether that
  // session satisfies it. Nothing is re-decided here — the registry lives in the app.
  if (command === 'capabilities') {
    outputValue(await client.getCapabilities(options.session), options, deps)
    return
  }
  // A headless service has no window, so a run that asks for permission used to wait forever with no
  // way to see what it was waiting for. `permissions` lists the cards; `approve` answers one by id.
  if (command === 'permissions') {
    outputValue(await client.pendingPermissions(), options, deps)
    return
  }
  if (command === 'approve') {
    const requestId = positionals[0]
    if (!requestId) throw new CliUsageError('Request id is required.')
    if (!options.option && !options.cancel) {
      throw new CliUsageError('Pass --option <optionId> to allow/choose, or --cancel to deny.')
    }
    const result = await client.respondPermission(requestId, {
      ...(options.option === undefined ? {} : { optionId: options.option }),
      ...(options.cancel ? { cancelled: true } : {})
    })
    outputValue(result, options, deps)
    return
  }
  // Re-running a recorded artifact version. The verdict, where the recipe came from and whether the
  // environment came back are printed as three separate facts: a summary that merges them cannot be
  // audited, and this is the surface where someone checks whether a result still reproduces.
  if (command === 'replay') {
    const versionId = positionals[0]
    if (!versionId) throw new CliUsageError('Version id is required.')
    if (!options.project) throw new CliUsageError('--project is required.')
    if (!options.session) throw new CliUsageError('--session is required.')
    if (!options.artifactId) throw new CliUsageError('--artifact is required.')
    const result = await client.replayVersion({
      projectId: options.project,
      appSessionId: options.session,
      artifactId: options.artifactId,
      versionId,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs })
    })
    if (options.json) outputValue(result, options, deps)
    else deps.log(describeReplayResult(result))
    return
  }
  if (command === 'run') {
    if (!options.project) throw new CliUsageError('--project is required.')
    const prompt = await readPrompt(options, deps)
    if (!prompt) throw new CliUsageError('Prompt is required.')
    const sessionIdRef = { current: options.session, pending: [] }
    const abortController = new AbortController()
    const eventStream =
      options.wait && !options.json && typeof client.events === 'function'
        ? client.events({ signal: abortController.signal })
        : undefined
    await eventStream?.ready
    const eventTask = eventStream
      ? streamRunEvents(eventStream, sessionIdRef, options, deps, abortController.signal)
      : undefined
    let result
    try {
      const started = await client.startRun({
        project: options.project,
        prompt,
        ...(options.session ? { sessionId: options.session } : {}),
        ...(options.approvalProfile ? { permissionProfile: options.approvalProfile } : {}),
        ...(options.skills?.length ? { skillIds: options.skills } : {})
      })
      sessionIdRef.current = started.sessionId
      for (const event of sessionIdRef.pending.splice(0)) {
        const eventSessionId = event?.data?.sessionId
        if (!eventSessionId || eventSessionId === sessionIdRef.current) {
          emitRunEvent(event, options, deps)
        }
      }
      result = options.wait
        ? options.timeoutMs === undefined
          ? await client.waitForRun(started.id)
          : await client.waitForRun(started.id, { timeoutMs: options.timeoutMs })
        : started
    } finally {
      abortController.abort()
      await eventTask
    }
    if (options.json || options.jsonl) outputValue(result, options, deps)
    else if (result.status === 'completed') deps.log(result.output || `Run completed: ${result.id}`)
    else if (result.status === 'failed') deps.log(`Run failed: ${result.error ?? result.id}`)
    else deps.log(`Run started: ${result.id} (session ${result.sessionId})`)
    if (result.status === 'failed') deps.setExitCode(1)
    return
  }

  throw new CliUsageError(`Unknown command: ${[command, subcommand].filter(Boolean).join(' ')}`)
}

export const reportCliError = (error, argv = process.argv.slice(2), dependencies = {}) => {
  const deps = {
    error: (...args) => console.error(...args),
    setExitCode: (code) => {
      process.exitCode = code
    },
    ...dependencies
  }
  const code = error?.code ?? 'command_failed'
  const message = error instanceof Error ? error.message : String(error)
  const exitCode =
    error?.exitCode ??
    (code === 'daemon_unavailable'
      ? 3
      : ['project_not_found', 'session_not_found', 'run_not_found', 'artifact_not_found'].includes(
            code
          )
        ? 4
        : 1)
  if (argv.includes('--json') || argv.includes('--jsonl')) {
    deps.error(JSON.stringify({ error: { code, message }, exitCode }))
  } else {
    deps.error(message)
  }
  deps.setExitCode(exitCode)
  return exitCode
}

const initCommand = async (options) => {
  const result = await runInit({ configRoot: options.configRoot, appPath: options.appPath })
  console.log(options.json ? JSON.stringify(result, null, 2) : formatInit(result))
}

const doctorCommand = async (options) => {
  const report = await runDoctor({ configRoot: options.configRoot, appPath: options.appPath })
  console.log(options.json ? JSON.stringify(report, null, 2) : formatDoctor(report))
  // A failed check is a real failure (exit 1) so a script can branch on it; warnings are not.
  if (report.summary.fail > 0) process.exitCode = 1
}

// `purescience mcp`: the process an outside MCP client launches. stdout carries protocol bytes only — every
// diagnostic goes to stderr, because one stray `console.log` would corrupt the stream for the client.
const mcpCommand = async (options) => {
  const state = await findExternalMcpState({ override: options.configRoot })
  if (!state) {
    console.error(
      'PureScience is not running: no external MCP endpoint is published for this config root. ' +
        'Start the app (purescience start) and try again.'
    )
    process.exitCode = EXIT_APP_NOT_RUNNING
    return
  }

  if (options.listTools) {
    const listed = await listExternalMcpTools(state)
    if (!listed.ok) {
      console.error(
        `PureScience is running but its external MCP endpoint did not answer (${listed.detail}). ` +
          'Restart the app so it republishes the endpoint.'
      )
      process.exitCode = listed.exitCode ?? EXIT_STATE_UNUSABLE
      return
    }
    if (options.json) {
      console.log(JSON.stringify({ endpoint: state.endpoint, tools: listed.tools }, null, 2))
      return
    }
    for (const tool of listed.tools) {
      console.log(`${tool.name}\t${tool.title ?? ''}\t${tool.description ?? ''}`)
    }
    return
  }

  process.exitCode = await runExternalMcpBridge({
    state,
    input: linesOf(process.stdin),
    write: (line) => process.stdout.write(line)
  })
}

export const runCli = async (argv = process.argv.slice(2)) => {
  const parsed = parseCliArgs(argv)
  const { command, options } = parsed
  if (options.help || !command || command === '-h' || command === '--help') {
    console.log(usage)
    return
  }
  // Which build am I? Anyone filing a bug needs this to be one flag away, and the answer is the published version,
  // read from the package itself rather than duplicated in a constant that drifts.
  if (options.version || command === '-v' || command === '--version') {
    const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
    console.log(manifest.version)
    return
  }
  if (command === 'init') await initCommand(options)
  else if (command === 'doctor') await doctorCommand(options)
  else if (command === 'start') await startCommand(options)
  else if (command === 'stop') await stopCommand(options)
  else if (command === 'status') await statusCommand(options)
  else if (command === 'url') await urlCommand(options)
  else if (command === 'rollback-to-0.7.3') await rollbackCommand(options)
  else if (command === 'mcp') await mcpCommand(options)
  else if (TASK_COMMANDS.has(command)) await runTaskCommand(parsed)
  else throw new CliUsageError(`Unknown command: ${command}\n\n${usage}`)
}

// npm installs a bin as a symlink (node_modules/.bin/purescience -> ../purescience/cli.mjs), so argv[1] and this
// module's path are the same file under two names. Comparing the raw paths made the installed CLI a silent no-op:
// it exited 0 having printed nothing. Resolve both sides before comparing.
const isEntryPoint = (() => {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()
if (isEntryPoint) {
  runCli().catch((error) => reportCliError(error))
}
