// Drives the DeepSeek Harness ACP server (`deepseek-harness-acp`) over real stdio and prints every
// protocol line with the elapsed time, so a missing `session/prompt` response can be told apart from a
// slow one. The app waits for that response to settle a turn; when the server records `turn/end` in its
// own transcript and never answers the request, the app only has its silence watchdog left to notice
// (2026-12-25 field session c24d818c: turn/end at 13:05:00, no response, watchdog at 13:15:07).
//
//   DEEPSEEK_API_KEY=... node scripts/probe-deepseek-harness-acp.mjs [--prompt <text>] [--timeout <s>]
//
// Exit codes: 0 = the prompt was answered, 3 = the prompt never got a response, 2 = no key.
//
// Reading (2026-12-26, deepseek-harness-acp 0.1.27, node v22.22.3):
//   - "请只回复一个数字：2。" -> answered in 3.8 s, stopReason end_turn.
//   - "请依次用 shell 工具执行 8 条命令 …" -> 9 steps, answered in 19.6 s.
// So a plain multi-step turn does answer; the 2026-12-25 stall happened with the app's 15 stdio MCP
// servers attached and the app's main process stalled, and has not been reproduced here.
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain Node ESM script run by hand,
   not part of the TS source tree. */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const key = process.env.DEEPSEEK_API_KEY
if (!key) {
  console.error('DEEPSEEK_API_KEY is required (never printed).')
  process.exit(2)
}

const promptText = arg('prompt', '请只回复一个数字：2。')
const timeoutSeconds = Number(arg('timeout', '300'))
const root = arg('root', join('/tmp', 'dsh-acp-probe'))
const binary = arg(
  'bin',
  ['/opt/homebrew/bin/deepseek-harness-acp', '/usr/local/bin/deepseek-harness-acp'].find(
    (candidate) => existsSync(candidate)
  ) ?? 'deepseek-harness-acp'
)
const node = arg('node', join(homedir(), '.local', 'bin', 'node'))

mkdirSync(join(root, 'sessions'), { recursive: true })
mkdirSync(join(root, 'cwd'), { recursive: true })

const started = Date.now()
const stamp = () => `${((Date.now() - started) / 1000).toFixed(1)}s`

const child = spawn(node, [binary], {
  cwd: join(root, 'cwd'),
  env: {
    ...process.env,
    DEEPSEEK_API_KEY: key,
    DEEPSEEK_BASE_URL: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com/v1',
    DSH_SESSIONS_ROOT: join(root, 'sessions'),
    DSH_PERMISSION_MODE: 'workspace-write'
  },
  stdio: ['pipe', 'pipe', 'pipe']
})

let nextId = 1
const pending = new Map()
let stage = 'initialize'
let buffer = ''

const send = (method, params, tag) => {
  const id = nextId++
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  pending.set(id, tag)
  console.log(`[${stamp()}] --> ${method} (id ${id})`)
}

const answer = (id, result) => {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

const finish = (code, note) => {
  console.log(`[${stamp()}] END stage=${stage} ${note}`)
  child.kill('SIGKILL')
  setTimeout(() => process.exit(code), 300)
}

setTimeout(() => finish(3, `TIMEOUT ${timeoutSeconds}s`), timeoutSeconds * 1000)

const handle = (message) => {
  if (message.id !== undefined && message.method) {
    // Server-initiated request; the option id the harness advertises is `allow-once`.
    if (String(message.method).includes('permission')) {
      answer(message.id, { outcome: { outcome: 'selected', optionId: 'allow-once' } })
    } else {
      answer(message.id, {})
    }
    return
  }
  if (message.id !== undefined && pending.has(message.id)) {
    const tag = pending.get(message.id)
    pending.delete(message.id)
    console.log(
      `[${stamp()}] RESPONSE ${tag} ${JSON.stringify(message.result ?? message.error).slice(0, 400)}`
    )
    if (tag === 'initialize') {
      stage = 'session/new'
      send('session/new', { cwd: join(root, 'cwd'), mcpServers: [] }, 'session/new')
    } else if (tag === 'session/new') {
      stage = 'session/prompt'
      send(
        'session/prompt',
        { sessionId: message.result?.sessionId, prompt: [{ type: 'text', text: promptText }] },
        'session/prompt'
      )
    } else if (tag === 'session/prompt') {
      finish(0, 'prompt answered')
    }
  }
}

child.stdout.on('data', (chunk) => {
  buffer += String(chunk)
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      console.log(`[${stamp()}] NON-JSON ${line.slice(0, 200)}`)
      continue
    }
    if (message.method === 'session/update') {
      const update = message.params?.update?.sessionUpdate
      if (update !== 'agent_message_chunk') console.log(`[${stamp()}] update ${update}`)
      continue
    }
    console.log(`[${stamp()}] <<< ${JSON.stringify(message).slice(0, 300)}`)
    handle(message)
  }
})

child.on('exit', (code, signal) => {
  console.log(
    `[${stamp()}] child exited code=${code} signal=${signal} pending=${[...pending.values()].join(',')}`
  )
})

send(
  'initialize',
  {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
    clientInfo: { name: 'purescience-probe', version: '0.0.0' }
  },
  'initialize'
)
