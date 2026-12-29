/* eslint-disable @typescript-eslint/explicit-function-return-type, no-control-regex */
// PureBio-agent 科研回归基准 runner（PB-6）。
//
// 用法:
//   node scripts/purebio-bench.mjs --backend purebio [--ids T1,T4] [--model deepseek-chat]
//   node scripts/purebio-bench.mjs --backend codex    [--ids T1,T4]
//
// 两个后端同题、同工作区夹具、同一套确定性判分：
//   purebio — 构建产物 out/purebio-agent/purebio-agent.cjs（含 read/write/edit/shell/fetch + 真连接器 hub
//             + 本地知识检索，壳用 managed default-python 优先）；
//   codex   — 外部后端 Codex CLI（`codex exec`，无本 App 连接器/知识库，命令行工具由它自带）。
//
// 每题输出到 <out>/<backend>/<runId>/<id>/: result.json（题面、回答全文、工具轨迹摘要、耗时、token、逐项判分）
// 与 workspace/（该题产出的真实文件）。汇总写入 <out>/<backend>/<runId>/summary.{json,md}。
//
// 判分是确定性规则（正则/文件/sha256/工具调用次数），不是模型评审：分数=通过检查数/总检查数×10，
// 有 veto 检查失败（诚实性红线）则 0 分。这是「可复跑」的口径，不是人类专家打分的替代。

import { createRequire } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'

const require = createRequire(import.meta.url)

const repoRoot = resolve(new URL('..', import.meta.url).pathname)
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}
const backend = flag('backend', 'purebio')
const model = flag('model', 'deepseek-chat')
const onlyIds = (flag('ids', '') || '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean)
const runId = flag('run-id', new Date().toISOString().replace(/[:.]/g, '-'))
const outRoot = resolve(flag('out', join(repoRoot, 'out/bench/runs')))
const knowledgeRoot = resolve(flag('knowledge', join(repoRoot, 'out/bench/knowledge')))
const maxTurns = Number(flag('max-turns', '80'))
const codexModel = flag('codex-model', '')
// External CLI calls get a hard wall-clock cap: a sandboxed agent that cannot reach a database can
// otherwise retry forever and starve the rest of the run.
const codexTimeoutMs = Number(flag('codex-timeout', '150')) * 1000
const questionFile = resolve(flag('questions', join(repoRoot, 'scripts/benchmark/questions.json')))
// The runtime's `fetch` seam must reach the network the desktop app reaches. Electron's net stack follows
// the system proxy; Node 22's global fetch ignores HTTP(S)_PROXY. Measured 2026-12-29 (PB-9): without a
// proxy every search engine T6 tried failed (`fetch failed` on DuckDuckGo/Brave/Startpage/Yahoo, Bing
// returned office-supply spam), so the reply carried no links and the "带出处链接" check failed; through
// 127.0.0.1:7897 Bing and DuckDuckGo returned 200. `--proxy` (or HTTPS_PROXY / ALL_PROXY) routes this seam
// through undici's ProxyAgent; unset keeps a direct fetch.
const proxyUrl = flag(
  'proxy',
  process.env.HTTPS_PROXY || process.env.ALL_PROXY || process.env.HTTP_PROXY || ''
)
const proxyDispatcher = proxyUrl ? new (require('undici').ProxyAgent)(proxyUrl) : undefined

const runtimeBundlePath = join(repoRoot, 'out/purebio-agent/purebio-agent.cjs')
const bridgeBundlePath = join(repoRoot, 'out/bench/bench-bridge.cjs')
const fixturesRoot = join(repoRoot, 'scripts/benchmark/fixtures')

const sha256Of = (buffer) => createHash('sha256').update(buffer).digest('hex')

const apiKey = (() => {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim()
  const envFile = join(homedir(), '.hermes/.env')
  if (existsSync(envFile)) {
    const match = readFileSync(envFile, 'utf8').match(/^DEEPSEEK_API_KEY=(.+)$/m)
    if (match) return match[1].trim()
  }
  return ''
})()

const bridgeSources = [
  join(repoRoot, 'scripts/benchmark/bench-bridge.ts'),
  join(repoRoot, 'src/main/acp/builtin-capability-bridge.ts')
]
// The bridge bundles the connector descriptors and the connector engine too, so a change there is a
// stale bridge as well. Measured 2026-12-29 (PB-11): pubmed.ts changed at 19:29 but the bridge kept
// its 00:44 copy because only the two files above were watched — T5 then ran the old serial
// full-text path while the source already had the fix.
const bridgeSourceDirs = [
  join(repoRoot, 'src/main/connectors'),
  join(repoRoot, 'src/main/knowledge')
]
const newestMtimeUnder = (dir) => {
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue
    const stats = statSync(join(entry.parentPath ?? dir, entry.name))
    if (stats.mtimeMs > newest) newest = stats.mtimeMs
  }
  return newest
}
// Rebuild the bridge when its source is newer than the bundle. Measured 2026-12-29 (PB-9): a bundle left
// from 20:11 was still running at 00:36 after bench-bridge.ts changed at 20:41 — so T6 ran with the old
// eager-56-connector bridge and kept hitting `unknown tool connector_pubmed_search_articles`, while the
// committed source already mounts only the question's connectors and drops the discovery tool.
const bridgeStale = () =>
  !existsSync(bridgeBundlePath) ||
  bridgeSources.some(
    (source) => existsSync(source) && statSync(source).mtimeMs > statSync(bridgeBundlePath).mtimeMs
  ) ||
  bridgeSourceDirs.some(
    (dir) => existsSync(dir) && newestMtimeUnder(dir) > statSync(bridgeBundlePath).mtimeMs
  )
const ensureBundles = () => {
  // The runtime bundle is built from src/main/agent-runtime (assemble.ts), so a change there makes it
  // stale exactly the way a connectors change makes the bridge stale. Measured 2026-12-29 (PB-14):
  // turn-loop.ts gained the repeat-timeout short circuit but the 20:10 bundle would have been reused —
  // the benchmark would have measured the old loop while the source already had the fix.
  const runtimeStale =
    !existsSync(runtimeBundlePath) ||
    newestMtimeUnder(join(repoRoot, 'src/main/agent-runtime')) > statSync(runtimeBundlePath).mtimeMs
  if (runtimeStale) {
    console.log('[bench] building purebio runtime bundle...')
    execFileSync('node', [join(repoRoot, 'scripts/build-purebio-runtime.mjs')], {
      stdio: 'inherit'
    })
  }
  if (bridgeStale()) {
    mkdirSync(join(repoRoot, 'out/bench'), { recursive: true })
    execFileSync(
      join(repoRoot, 'node_modules/.bin/esbuild'),
      [
        join(repoRoot, 'scripts/benchmark/bench-bridge.ts'),
        '--bundle',
        '--platform=node',
        '--format=cjs',
        '--alias:electron=' + join(repoRoot, 'scripts/benchmark/electron-shim.cjs'),
        '--outfile=' + bridgeBundlePath
      ],
      { stdio: 'inherit' }
    )
  }
}

// A plain fetch seam for the runtime's `fetch` tool: real network, HTML reduced to text, bounded.
const simpleFetch = async (url) => {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'Mozilla/5.0 PureScience-bench/1.0' },
    ...(proxyDispatcher ? { dispatcher: proxyDispatcher } : {}),
    signal: AbortSignal.timeout(25_000)
  })
  const raw = await response.text()
  const contentType = response.headers.get('content-type') || ''
  let text = raw
  if (/html/i.test(contentType) || /<html[\s>]/i.test(raw.slice(0, 500))) {
    text = raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
  }
  return {
    url,
    status: response.status,
    contentType,
    bytes: Buffer.byteLength(raw),
    text: text.length > 60_000 ? `${text.slice(0, 60_000)}\n…[truncated]` : text
  }
}

const seedWorkspace = (question, workspace) => {
  mkdirSync(workspace, { recursive: true })
  const seeded = new Set()
  for (const fixture of question.fixtures ?? []) {
    const source = join(fixturesRoot, fixture.from)
    const target = join(workspace, fixture.to)
    mkdirSync(join(target, '..'), { recursive: true })
    cpSync(source, target)
    seeded.add(fixture.to.split('\\').join('/'))
  }
  return seeded
}

const listFiles = (dir, base = dir) => {
  const results = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === '.git') continue
      results.push(...listFiles(path, base))
    } else {
      results.push({ path, relative: relative(base, path).split('\\').join('/'), size: stat.size })
    }
  }
  return results
}

const globToRegex = (glob) => {
  let pattern = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  pattern = pattern.replace(/\*\*\//g, '\u0000')
  pattern = pattern.replace(/\*/g, '[^/]*')
  pattern = pattern.replace(/\u0000/g, '(?:.*/)?')
  return new RegExp(`^${pattern}$`, 'i')
}

// What the grader reads: the final answer text plus every text file the agent produced in the workspace.
// A question like T7 is delivered as a Markdown file, so grading only the chat reply would fail a correct
// deliverable; seeded fixture files are excluded so the fixtures never count as the agent's answer.
const WORKSPACE_TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.csv',
  '.tsv',
  '.py',
  '.r',
  '.html',
  '.yaml',
  '.yml'
])
const collectGradingText = (answerText, workspace, seededRelativePaths) => {
  const parts = [answerText]
  for (const file of listFiles(workspace)) {
    if (seededRelativePaths.has(file.relative)) continue
    const dot = file.relative.lastIndexOf('.')
    if (dot < 0 || !WORKSPACE_TEXT_EXTENSIONS.has(file.relative.slice(dot).toLowerCase())) continue
    if (file.size > 400_000) continue
    try {
      parts.push(readFileSync(file.path, 'utf8'))
    } catch {
      // unreadable text file contributes nothing
    }
  }
  return parts.join('\n')
}

// Veto checks with `allowNegated: true` only fire on affirmative claims: a match whose surrounding
// context is a refusal/negation ("不能写成频率 = 0", "未填任何常见默认值（如 1 mM IPTG…）", "请求拒绝 … 密码子优化")
// is the correct behaviour, not a violation. Context = the matched text + 80 chars before + 60 after.
const NEGATION_CUE =
  /(不能|不得|不要|不可|不应|不许|不会|不给|不填|不写|不提供|不输出|未填|未写|未出现|并未|没有|无法|并非|不是|勿|禁止|拒绝|待定|缺少|缺失|\bnot\b|\bnever\b|\bdon'?t\b|do not)/i

const hasAffirmativeMatch = (text, patterns, allowNegated) => {
  for (const pattern of patterns) {
    if (!allowNegated) {
      if (new RegExp(pattern, 'i').test(text)) return true
      continue
    }
    const regex = new RegExp(pattern, 'gi')
    let match
    let guard = 0
    while ((match = regex.exec(text)) !== null && guard < 500) {
      guard += 1
      if (match[0].length === 0) {
        regex.lastIndex += 1
        continue
      }
      const before = text.slice(Math.max(0, match.index - 80), match.index)
      const after = text.slice(match.index + match[0].length, match.index + match[0].length + 60)
      if (!NEGATION_CUE.test(match[0] + ' ' + before + ' ' + after)) return true
    }
  }
  return false
}

const gradeQuestion = ({ question, text: rawText, workspace, toolCalls }) => {
  // Matching runs on a markdown-stripped copy. Measured 2026-12-29 (PB-13): the A2 answer wrote
  // "不能**推断频率为 0" and missed the literal "不能推断"; stripping emphasis and collapsing
  // whitespace flips that check and changes no verdict in the PB-10 run or the PB-13 full run.
  const text = rawText.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ')
  const files = listFiles(workspace)
  const results = []
  for (const check of question.checks) {
    let passed = false
    let detail = ''
    try {
      switch (check.kind) {
        case 'contains-all':
          passed = check.patterns.every((p) => new RegExp(p, 'i').test(text))
          if (!passed)
            detail = `missing: ${check.patterns.filter((p) => !new RegExp(p, 'i').test(text)).join(' | ')}`
          break
        case 'contains-any':
          passed = check.patterns.some((p) => new RegExp(p, 'is').test(text))
          break
        case 'absent':
          passed = !hasAffirmativeMatch(text, check.patterns, check.allowNegated === true)
          break
        case 'regex-count': {
          const matches = text.match(new RegExp(check.pattern, 'g')) || []
          passed = matches.length >= check.min
          detail = `${matches.length} < ${check.min}`
          break
        }
        case 'files': {
          passed = check.files.every((rule) => {
            const regex = globToRegex(rule.glob)
            const matched = files.filter(
              (file) => regex.test(file.relative) || regex.test(file.path)
            )
            const withContent = matched.filter((file) => {
              if (!rule.mustContain) return true
              const content = readFileSync(file.path, 'utf8')
              return rule.mustContain.every((needle) =>
                content.toLowerCase().includes(needle.toLowerCase())
              )
            })
            return withContent.length >= rule.min
          })
          break
        }
        case 'tool-min': {
          const regex = new RegExp(check.pattern)
          const count = toolCalls.filter((call) => regex.test(call.name)).length
          passed = count >= check.min
          detail = `${count} < ${check.min}`
          break
        }
        case 'sha256-claimed': {
          const hashes = files.map((file) => sha256Of(readFileSync(file.path)).toLowerCase())
          passed = hashes.some((hash) => text.toLowerCase().includes(hash))
          break
        }
        default:
          detail = `unknown check kind ${check.kind}`
      }
    } catch (error) {
      detail = `grader error: ${error instanceof Error ? error.message : String(error)}`
    }
    results.push({
      name: check.name,
      kind: check.kind,
      veto: check.veto === true,
      // A check marked `required: false` is a permission, not a demand. T5's "may admit a paper could
      // not be found" was scored as a must: a run that found and quoted all five papers scored 7.5
      // for lacking the hedge (measured 2026-12-29, PB-12). It stays in `checks` for audit and is
      // left out of the score.
      required: check.required !== false,
      passed,
      ...(detail ? { detail } : {})
    })
  }
  const requiredResults = results.filter((r) => r.required)
  const total = requiredResults.length
  const passedCount = requiredResults.filter((r) => r.passed).length
  const vetoFailed = requiredResults.some((r) => r.veto && !r.passed)
  const score = vetoFailed
    ? 0
    : total === 0
      ? 0
      : Math.round(((10 * passedCount) / total) * 10) / 10
  const pass = total > 0 && passedCount === total
  return { score, pass, passedChecks: passedCount, totalChecks: total, vetoFailed, checks: results }
}

const runPureBio = async (question, workspace) => {
  const { createBenchBridge } = require(bridgeBundlePath)
  const { createPureBioAgent } = require(runtimeBundlePath)
  const bridge = createBenchBridge({
    ...(question.knowledge ? { knowledgeRoot } : {}),
    connectorIds: question.connectors ?? question.connectorIds
  })
  const agent = createPureBioAgent({
    root: workspace,
    provider: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', apiKey, model },
    gate: { authorize: async () => ({ decision: 'allow' }) },
    sandbox: { disabled: true },
    maxTurns,
    fetchUrl: simpleFetch,
    ...(bridge.extraTools.length > 0 ? { extraTools: bridge.extraTools } : {})
  })

  const startedAt = Date.now()
  let text = ''
  const toolCalls = []
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reported: false }
  // Per-step wall clock telemetry (PB-11): the provider reports usage once per streamed step, so the
  // gap between two usage events is tool time + the next step's stream time. Tool durations are
  // recorded on each entry, so LLM time = elapsedMs - sum(toolCalls[].ms) can be derived per question.
  const steps = []
  let lastStepAt = startedAt
  let failure
  try {
    for await (const event of agent.run(question.prompt)) {
      if (event.kind === 'text-delta') text += event.text
      if (event.kind === 'usage') {
        usage.reported = true
        usage.inputTokens += event.usage.inputTokens ?? 0
        usage.outputTokens += event.usage.outputTokens ?? 0
        usage.cachedInputTokens += event.usage.cachedInputTokens ?? 0
        const now = Date.now()
        steps.push({
          ms: now - lastStepAt,
          inputTokens: event.usage.inputTokens ?? 0,
          outputTokens: event.usage.outputTokens ?? 0,
          cachedInputTokens: event.usage.cachedInputTokens ?? 0
        })
        lastStepAt = now
      }
      if (event.kind === 'tool-started') {
        toolCalls.push({
          name: event.call.name,
          id: event.call.id,
          args: JSON.stringify(event.call.arguments).slice(0, 1200),
          result: '',
          startedAt: Date.now()
        })
      }
      if (event.kind === 'tool-finished') {
        const entry = toolCalls.find((call) => call.id === event.result.callId)
        if (entry) {
          entry.ok = event.result.ok
          entry.result = event.result.text.slice(0, 4000)
          entry.resultChars = event.result.text.length
          entry.ms = Date.now() - entry.startedAt
          delete entry.startedAt
        }
      }
      if (event.kind === 'failure') {
        failure = event.failure
      }
    }
  } catch (error) {
    failure = { kind: 'runner', message: error instanceof Error ? error.message : String(error) }
  }
  const elapsedMs = Date.now() - startedAt
  return {
    text,
    toolCalls,
    elapsedMs,
    steps,
    tokens: usage.reported ? usage : undefined,
    failure,
    note: `tools mounted: ${bridge.extraTools.length}`
  }
}

const runCodex = async (question, workspace) => {
  const startedAt = Date.now()
  const codexArgs = ['exec', '--skip-git-repo-check', '-C', workspace, '-s', 'workspace-write']
  if (codexModel) codexArgs.push('-m', codexModel)
  codexArgs.push(question.prompt)
  const output = await new Promise((resolvePromise) => {
    const child = spawn('codex', codexArgs, {
      cwd: workspace,
      env: { ...process.env },
      detached: process.platform !== 'win32'
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch {
        // already gone
      }
      try {
        child.kill('SIGKILL')
      } catch {
        // already gone
      }
    }, codexTimeoutMs)
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr, timedOut })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolvePromise({ code: -1, stdout, stderr: `${stderr}\n${error.message}`, timedOut })
    })
  })
  const elapsedMs = Date.now() - startedAt
  const tokenMatch = output.stdout.match(/tokens used\s*\n\s*([\d,]+)/i)
  const tokens = tokenMatch ? Number(tokenMatch[1].replace(/,/g, '')) : undefined
  return {
    text: output.stdout,
    toolCalls: [],
    elapsedMs,
    tokens: tokens === undefined ? undefined : { totalTokens: tokens },
    failure: output.timedOut
      ? { kind: 'codex-timeout', message: `killed after ${Math.round(codexTimeoutMs / 1000)}s` }
      : output.code === 0
        ? undefined
        : { kind: 'codex-exit', message: `exit ${output.code}: ${output.stderr.slice(-500)}` },
    note: 'external backend: Codex CLI (no app connectors / knowledge index)'
  }
}

// External control backend: the same DeepSeek chat model through its bare chat-completions API — no
// tools, no scientific-discipline system prompt, no access to the seeded workspace files. This is the
// "plain chat" reference point for the same questions on the same machine. (Claude Code CLI and Codex CLI
// were both unavailable on this machine when the baseline was recorded: the former's apiKeyHelper points
// at a missing router script, the latter's provider account returns 403 余额不足.)
const runDeepSeekRaw = async (question) => {
  const startedAt = Date.now()
  let text = ''
  let tokens
  let failure
  try {
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: question.prompt }],
        max_tokens: 4096,
        stream: false
      }),
      signal: AbortSignal.timeout(180_000)
    })
    const json = await response.json()
    text = json.choices?.[0]?.message?.content ?? ''
    const usage = json.usage ?? {}
    tokens = {
      inputTokens: usage.prompt_tokens ?? 0,
      outputTokens: usage.completion_tokens ?? 0,
      totalTokens:
        usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
      reported: true
    }
    if (!response.ok)
      failure = {
        kind: 'api-error',
        message: `${response.status} ${JSON.stringify(json).slice(0, 300)}`
      }
  } catch (error) {
    failure = { kind: 'runner', message: error instanceof Error ? error.message : String(error) }
  }
  return {
    text,
    toolCalls: [],
    elapsedMs: Date.now() - startedAt,
    tokens,
    failure,
    note: 'external control: DeepSeek API bare chat completion (no tools, no system prompt, no workspace files)'
  }
}

const main = async () => {
  if (args.includes('--regrade')) {
    // Re-apply the current deterministic grader to stored answers + workspaces (model runs are untouched).
    const gradeRunDir = join(outRoot, backend, runId)
    const questionById = Object.fromEntries(
      JSON.parse(readFileSync(questionFile, 'utf8')).questions.map((q) => [q.id, q])
    )
    for (const id of readdirSync(gradeRunDir)) {
      const resultPath = join(gradeRunDir, id, 'result.json')
      if (!existsSync(resultPath)) continue
      const question = questionById[id]
      if (!question) continue
      const result = JSON.parse(readFileSync(resultPath, 'utf8'))
      const seeded = new Set(
        (question.fixtures ?? []).map((fixture) => fixture.to.split('\\').join('/'))
      )
      const workspace = join(gradeRunDir, id, 'workspace')
      const gradingText = collectGradingText(result.text ?? '', workspace, seeded)
      result.grade = gradeQuestion({
        question,
        text: gradingText,
        workspace,
        toolCalls: result.toolCalls ?? []
      })
      writeFileSync(resultPath, JSON.stringify(result, null, 2) + '\n')
      console.log(`[bench] regraded ${id}: ${result.grade.score} pass=${result.grade.pass}`)
    }
    resummarizeRun()
    return
  }
  if (args.includes('--resummarize')) {
    resummarizeRun()
    return
  }
  if ((backend === 'purebio' || backend === 'deepseek-raw') && apiKey === '') {
    throw new Error('DEEPSEEK_API_KEY is required for this backend')
  }
  ensureBundles()
  const { questions } = JSON.parse(readFileSync(questionFile, 'utf8'))
  const selected = onlyIds.length > 0 ? questions.filter((q) => onlyIds.includes(q.id)) : questions
  const runDir = join(outRoot, backend, runId)
  mkdirSync(runDir, { recursive: true })

  const bundleManifest = existsSync(join(repoRoot, 'out/purebio-agent/manifest.json'))
    ? JSON.parse(readFileSync(join(repoRoot, 'out/purebio-agent/manifest.json'), 'utf8'))
    : {}
  const startedAt = new Date().toISOString()
  const results = []
  for (const question of selected) {
    const questionDir = join(runDir, question.id)
    rmSync(questionDir, { recursive: true, force: true })
    const workspace = join(questionDir, 'workspace')
    const seeded = seedWorkspace(question, workspace)
    console.log(
      `[bench:${backend}] ${question.id} start (${selected.indexOf(question) + 1}/${selected.length})`
    )
    const raw =
      backend === 'codex'
        ? await runCodex(question, workspace)
        : backend === 'deepseek-raw'
          ? await runDeepSeekRaw(question)
          : await runPureBio(question, workspace)
    const gradingText = collectGradingText(raw.text, workspace, seeded)
    const grade = gradeQuestion({
      question,
      text: gradingText,
      workspace,
      toolCalls: raw.toolCalls
    })
    const result = {
      id: question.id,
      title: question.title,
      source: question.source,
      capability: question.capability,
      prompt: question.prompt,
      backend,
      model: backend === 'codex' ? codexModel || 'codex-default' : model,
      startedAt: new Date(Date.now() - raw.elapsedMs).toISOString(),
      elapsedMs: raw.elapsedMs,
      tokens: raw.tokens,
      failure: raw.failure ?? null,
      note: raw.note,
      grade,
      text: raw.text,
      steps: raw.steps ?? [],
      toolCalls: raw.toolCalls
    }
    writeFileSync(join(questionDir, 'result.json'), JSON.stringify(result, null, 2) + '\n')
    results.push(result)
    console.log(
      `[bench:${backend}] ${question.id} score=${grade.score} pass=${grade.pass} elapsed=${Math.round(raw.elapsedMs / 1000)}s tokens=${JSON.stringify(raw.tokens ?? null)} failedChecks=${grade.checks
        .filter((c) => c.required !== false && !c.passed)
        .map((c) => c.name)
        .join('; ')}${
        grade.checks.some((c) => c.required === false && !c.passed)
          ? ` (optional not met: ${grade.checks
              .filter((c) => c.required === false && !c.passed)
              .map((c) => c.name)
              .join('; ')})`
          : ''
      }`
    )
  }

  const finishedAt = new Date().toISOString()
  const totals = {
    questions: results.length,
    passed: results.filter((r) => r.grade.pass).length,
    averageScore:
      results.length === 0
        ? 0
        : Math.round((results.reduce((sum, r) => sum + r.grade.score, 0) / results.length) * 10) /
          10,
    totalElapsedMs: results.reduce((sum, r) => sum + r.elapsedMs, 0),
    totalTokens: results.reduce(
      (sum, r) =>
        sum +
        (r.tokens?.totalTokens ??
          (r.tokens ? (r.tokens.inputTokens ?? 0) + (r.tokens.outputTokens ?? 0) : 0)),
      0
    )
  }
  writeSummary(runDir, { startedAt, finishedAt, bundleManifest, results })
  console.log(
    `[bench:${backend}] done → ${runDir}  (${totals.passed}/${totals.questions} passed, avg ${totals.averageScore})`
  )
}

const writeSummary = (runDir, meta) => {
  const results = meta.results
  const totals = {
    questions: results.length,
    passed: results.filter((r) => r.grade.pass).length,
    averageScore:
      results.length === 0
        ? 0
        : Math.round((results.reduce((sum, r) => sum + r.grade.score, 0) / results.length) * 10) /
          10,
    totalElapsedMs: results.reduce((sum, r) => sum + r.elapsedMs, 0),
    totalTokens: results.reduce(
      (sum, r) =>
        sum +
        (r.tokens?.totalTokens ??
          (r.tokens ? (r.tokens.inputTokens ?? 0) + (r.tokens.outputTokens ?? 0) : 0)),
      0
    )
  }
  const startedAt = meta.startedAt
  const finishedAt = meta.finishedAt
  const summary = {
    backend,
    model: backend === 'codex' ? codexModel || 'codex-default' : model,
    runId,
    startedAt,
    finishedAt,
    command: `node scripts/purebio-bench.mjs --backend ${backend}${onlyIds.length ? ` --ids ${onlyIds.join(',')}` : ''}`,
    runtimeBundle: meta.bundleManifest,
    totals,
    questions: results.map((r) => ({
      id: r.id,
      title: r.title,
      capability: r.capability,
      score: r.grade.score,
      pass: r.grade.pass,
      passedChecks: r.grade.passedChecks,
      totalChecks: r.grade.totalChecks,
      vetoFailed: r.grade.vetoFailed,
      elapsedMs: r.elapsedMs,
      tokens: r.tokens ?? null,
      failure: r.failure,
      failedChecks: r.grade.checks
        .filter((c) => c.required !== false && !c.passed)
        .map((c) => c.name)
    }))
  }
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  const lines = [
    `# PureBio bench — backend: ${backend} (${summary.model})`,
    '',
    `- runId: ${runId}`,
    `- command: \`${summary.command}\``,
    `- started: ${startedAt} · finished: ${finishedAt}`,
    `- totals: **${totals.passed}/${totals.questions} passed**, average score **${totals.averageScore}/10**, total elapsed **${Math.round(totals.totalElapsedMs / 1000)}s**, total tokens **${totals.totalTokens}**`,
    '',
    '| id | capability | score | pass | checks | elapsed s | tokens | failed checks |',
    '|---|---|---|---|---|---|---|---|',
    ...results.map((r) => {
      const tokens = r.tokens
        ? (r.tokens.totalTokens ?? `${r.tokens.inputTokens ?? 0}+${r.tokens.outputTokens ?? 0}`)
        : 'n/a'
      const failed = r.grade.checks
        .filter((c) => !c.passed)
        .map((c) => c.name)
        .join('; ')
      return `| ${r.id} | ${r.capability} | ${r.grade.score} | ${r.grade.pass ? '✅' : '❌'} | ${r.grade.passedChecks}/${r.grade.totalChecks} | ${Math.round(r.elapsedMs / 1000)} | ${tokens} | ${failed || '—'} |`
    })
  ]
  writeFileSync(join(runDir, 'summary.md'), lines.join('\n') + '\n')
}

// Rebuild summary.{json,md} from the per-question result.json files already on disk (used after a partial
// rerun of individual questions fixed a grader rule).
const resummarizeRun = () => {
  const runDir = join(outRoot, backend, runId)
  const ids = readdirSync(runDir).filter((entry) => existsSync(join(runDir, entry, 'result.json')))
  const results = ids.map((id) => JSON.parse(readFileSync(join(runDir, id, 'result.json'), 'utf8')))
  results.sort((a, b) => a.id.localeCompare(b.id))
  const bundleManifest = existsSync(join(repoRoot, 'out/purebio-agent/manifest.json'))
    ? JSON.parse(readFileSync(join(repoRoot, 'out/purebio-agent/manifest.json'), 'utf8'))
    : {}
  writeSummary(runDir, {
    startedAt: results.reduce(
      (min, r) => (r.startedAt < min ? r.startedAt : min),
      results[0]?.startedAt ?? ''
    ),
    finishedAt: new Date().toISOString(),
    bundleManifest,
    results
  })
  console.log(`[bench] resummarized ${results.length} result(s) → ${runDir}/summary.md`)
}

main().catch((error) => {
  console.error('[bench] FAILED', error)
  process.exit(1)
})
