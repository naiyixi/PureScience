/* eslint-disable @typescript-eslint/explicit-function-return-type */

import * as acp from '@agentclientprotocol/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'

const VERSION = '1.0.0'
// Role switch for an app-managed ACP adapter: the E2E wrapper written at
// <storageRoot>/codex-managed/adapter/dist/index.js sets this before importing this module, because
// that adapter is a packaged JS entry rather than a binary on PATH. In the codex role the agent must
// advertise the three mode ids mapCodexPermissionProfile looks for (read-only / agent /
// agent-full-access), or session creation refuses the default permission profile.
const FAKE_AGENT_ROLE = process.env.PURESCIENCE_E2E_FAKE_AGENT_ROLE ?? ''
const CODEX_SESSION_MODES = {
  currentModeId: 'read-only',
  availableModes: [
    { id: 'read-only', name: 'Read only' },
    { id: 'agent', name: 'Agent' },
    { id: 'agent-full-access', name: 'Full access' }
  ]
}
// The repo this fixture ships in: a sample has to come from the checkout, and the kernel cannot see the
// fixture's cwd, so the copy is driven by a path computed here.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PERMISSION_PROMPT = 'Request fixture permission.'
const PROVIDER_BRIDGE_PROMPT = 'Verify the provider bridge.'
const NOTEBOOK_LIFECYCLE_PROMPT = 'Verify the notebook lifecycle.'
// IC14: a PYTHON notebook run — the runtime binding strip only exists for the env-scoped kernels
// (python/r), and the other notebook scenarios all drive bash.
const NOTEBOOK_PYTHON_PROMPT = 'Run a python cell.'
// #80: the figure lane needs a REAL matplotlib bitmap inside the real window — the style contract is
// applied by the executor's MATPLOTLIBRC, so the only way to read it is to let the app's own kernel draw
// one. Two cells, one figure each: the first is the contract as shipped (only its title has ink, so every
// non-background pixel is text), the second is the same drawing with the text colour overridden to
// #777777 (4.48:1) — the lane's own negative control, proving the pixel instrument can tell 4.48 from 17.4.
const NOTEBOOK_FIGURE_PROMPT = 'Draw a figure in the notebook.'
const FIGURE_CONTRACT_CODE = `import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

fig, ax = plt.subplots(figsize=(4.0, 1.4))
ax.axis("off")
ax.set_title("图 表 时 间 数 值")
plt.show()
`
const FIGURE_LOW_CONTRAST_CODE = `import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams["text.color"] = "#777777"
plt.rcParams["axes.titlecolor"] = "#777777"
fig, ax = plt.subplots(figsize=(4.0, 1.4))
ax.axis("off")
ax.set_title("图 表 时 间 数 值")
plt.show()
`
// The reviewer is a second agent in its own session: the app sends it a prompt that opens with
// `You are reviewing turn: <id>` and hands it the reviewer MCP server. Until now this fixture had no
// reviewer behaviour at all — it ended its turn without ever calling `submit_findings`, so every spec that
// audits a review watched a reviewer sit still for its whole budget and then fail on something else.
const REVIEWER_PROMPT_MARKER = 'You are reviewing turn:'
const ARTIFACT_PROVENANCE_PROMPT = 'Create a provenance artifact.'
const PDF_TABLE_PROMPT = 'Create a table PDF fixture.'
// P2 acceptance, the shape the real adapters have: hermes and deepseek-harness never send `messageId`, so
// every streamed chunk became its own transcript message (measured 2026-12-01: 226 messages for one hermes
// turn, median 2 characters; 1257 for deepseek-harness). The fixture sends a `messageId` by default — like
// claude-code — which is exactly why no spec ever caught it. `PURESCIENCE_E2E_OMIT_MESSAGE_ID=1` makes this
// prompt answer the way those two adapters do, and the answer is a paragraph long enough that "median
// message length" distinguishes one message from forty fragments.
const COALESCING_PROMPT = 'Verify the transcript coalescing.'

// Chemistry probe: the agent connects to the MCP server the app routed to this session and calls a tool.
// That is the whole point — "the server is configured" and "the model's agent can see and call it" are two
// different claims, and only the second one is worth reporting as working.
const CHEMISTRY_PROBE_PROMPT = 'Verify the chemistry tools.'
// Answers with the MCP servers the app actually handed this session — the read a settings switch has to
// change, without depending on whether a tool call happens to succeed on the machine running the spec.
const ROUTED_SERVERS_PROMPT = 'List the routed MCP servers.'
// Names how each routed server was handed over (stdio child vs the app's http host). The settings switch
// spec only needs the names; a transport claim ("this session ran over http") needs this line.
const ROUTED_TRANSPORTS_PROMPT = 'List the routed MCP transports.'
const COALESCING_REPLY =
  'One agent turn lands in this transcript as a single message: the summary sentence that states the ' +
  'result, the three findings the result rests on, the caveat that limits it, and the next step the ' +
  'reader is expected to take. The adapter streamed those words in fragments of a few characters each; ' +
  'the transcript is what a reader sees, so it keeps one message.'
const PDF_PROSE_PROMPT = 'Create a prose PDF fixture.'
const FAILED_TOOL_PROMPT = 'Run the failing tool fixture.'
const FAILED_TOOL_REPLY = 'The failing tool fixture has finished.'
const FAILED_TOOL_NAME = 'write_file'
const PDF_ROTATED_TABLE_PROMPT = 'Create a rotated table PDF fixture.'
const PDF_REGION_PROMPT = 'Create a region drawing PDF.'
const PDF_ANNOTATED_PROMPT = 'Create an annotated PDF fixture.'
const DOCX_TABLE_PROMPT = 'Create a table DOCX fixture.'
// A markdown draft in the shape the clinical-document skill leaves behind: `{{cite:key}}` placeholders,
// one of which names a library record the spec seeds (`Chen2024`, the key the app's own
// FirstAuthorYear rule generates) and one that names nothing (`背景-综述` — a topic label an author has
// not replaced yet). Three placeholders, two keys, so the counts in the strip are not all the same number.
const DRAFT_CITATIONS_PROMPT = 'Create a clinical draft fixture.'
// The clinical-document skill's own draft: the artifact is the SHIPPED template file, read here at answer
// time — not a hand-written stand-in. That is what lets a spec compare what the app shows a reader against
// the file the skill actually ships (16 chapters, 11 `{{cite:key}}` placeholders over 6 distinct keys).
const SKILL_DRAFT_PROMPT = 'Draft a protocol from the clinical skill.'
const CLINICAL_PROTOCOL_TEMPLATE = resolve(
  REPO_ROOT,
  'resources',
  'skills',
  'zh-clinical-documents',
  'templates',
  '01-protocol.md'
)
const DRAFT_CITATIONS_MARKDOWN = [
  '# 临床研究方案（草稿）',
  '',
  '## 一、背景',
  '现有证据见 {{cite:Chen2024}}；适应证负担见 {{cite:背景-综述}}。',
  '',
  '## 二、方法',
  '设计参考既往队列 {{cite:Chen2024}}。',
  ''
].join('\n')
// P10-余: the sample that makes the numeric comparison reachable from the window. It carries numbers
// only — the comparator splits on commas/whitespace and refuses the whole file when any token is not a
// finite number, so a header row would turn "within tolerance" into "not comparable".
const NUMERIC_SERIES_PROMPT = 'Write a numeric series.'
const NUMERIC_SERIES_FILENAME = 'numeric-series.csv'
// Fixed width per value, on purpose: a spec that moves one number must keep the file's byte length,
// otherwise the size guard answers before the tolerance is ever consulted.
const NUMERIC_SERIES_VALUES = [
  '12.5000000',
  '3.2500000',
  '0.1250000',
  '48.0000000',
  '7.0625000',
  '99.5000000',
  '2.5000000',
  '16.0000000'
]
const CSV_SMALL_PROMPT = 'Create a small CSV fixture.'
const CSV_LARGE_PROMPT = 'Create a large CSV fixture.'
// The third size point: the first two go in through the MCP channel as inline content, and a 20.5 MiB inline
// `content` is refused by the transport (`MCP error -32000: Connection closed`) before the app ever sees it.
// This one is written to disk first and attached as `source: {kind:'localPath'}` — the same shape a notebook
// kernel produces — so the measurement is about the preview, not about the test fixture's channel.
const CSV_HUGE_PROMPT = 'Create a huge CSV fixture.'
const INTERRUPTED_TURN_PROMPT = 'Continue the interrupted turn fixture.'
// Literature screening: the app asks this agent to screen ONE record per session. The fixture answers in
// the shape the app's guardrails demand (a citation of an inclusion criterion, or an explicit
// counter-evidence passage for an exclusion), so the real prompt assembly, parse and ledger write run.
const SCREENING_PROMPT_MARKER = 'You screen ONE bibliographic record'
const SCREENING_EXCLUDE_MARKER = 'Please exclude me'
const PARTIAL_TURN_REPLY = 'Part of the answer arrived before the app went down.'
const CONTINUED_TURN_REPLY = 'The interrupted turn continued from where it stopped.'
// Nodes-per-row readings taken on a one-sentence reply are a floor for the message body: the reply renders
// as three elements, so 90% of every row is chrome *for that corpus*. A real scientific turn carries
// headings, lists, a fenced block and a table, and the body then dominates. The marker lets a spec ask for
// that corpus explicitly; no other spec sends it, so every existing expectation keeps the short reply.
const RICH_MARKDOWN_PROMPT = 'Rich markdown fixture turn.'
const RICH_MARKDOWN_REPLY = [
  '## Summary of the fitted model',
  '',
  'The residual structure is **not** explained by the covariate we added; the fit below is the one to keep.',
  '',
  '- Inclusion stayed at 18 of 24 records.',
  '- Two studies were excluded for overlapping cohorts (`NCT04280705`, `NCT04605705`).',
  '- Heterogeneity dropped from *I² = 61%* to *I² = 38%*.',
  '',
  '### Reproduction steps',
  '',
  '```python',
  'import pandas as pd',
  'from sklearn.linear_model import LogisticRegression',
  '',
  'frame = pd.read_csv("cohort.csv")',
  'model = LogisticRegression(max_iter=2000)',
  'model.fit(frame[["age", "bmi", "egfr"]], frame["event"])',
  'print(dict(zip(model.feature_names_in_, model.coef_[0].round(3))))',
  '```',
  '',
  '| Field | Before | After |',
  '| ----- | ------ | ----- |',
  '| Events | 412 | 398 |',
  '| Person-years | 2,140 | 2,077 |',
  '| I² | 61% | 38% |',
  '',
  '> The point estimate moved by less than its own standard error, so the direction is stable even though',
  '> the magnitude is not.',
  '',
  'Next: re-run the sensitivity analysis with the two excluded cohorts restored.'
].join('\n')

const sessionRoutes = new Map()

// Reads the criteria the prompt declared, so the fixture cites a criterion id that really exists — an
// invented id would be discarded by the guardrails and the record would come back as uncertain.
const screeningCriteria = (prompt) => {
  const inclusion = []
  const exclusion = []
  let zone = null
  for (const line of prompt.split('\n')) {
    if (line.startsWith('## Inclusion criteria')) {
      zone = inclusion
      continue
    }
    if (line.startsWith('## Exclusion criteria')) {
      zone = exclusion
      continue
    }
    if (line.startsWith('## ')) zone = null
    const match = /^- ([^:]+): (.+)$/.exec(line)
    if (match && zone) zone.push(match[1].trim())
  }
  return { inclusion, exclusion }
}

// One record, one answer. A title carrying the exclusion marker is answered with counter-evidence (the
// only shape an exclusion survives); everything else is included on the first inclusion criterion.
const screeningReply = (prompt) => {
  const { inclusion, exclusion } = screeningCriteria(prompt)
  const title = /^Title: (.+)$/m.exec(prompt)?.[1] ?? 'the record'
  if (prompt.includes(SCREENING_EXCLUDE_MARKER)) {
    return JSON.stringify({
      verdict: 'excluded',
      probabilities: { include: 0.02, exclude: 0.95, uncertain: 0.03 },
      citations: [],
      refutation: {
        criterionId: exclusion[0] ?? 'e-1',
        quote: 'This article is a systematic review and reports no primary data.'
      }
    })
  }
  return JSON.stringify({
    verdict: 'included',
    probabilities: { include: 0.86, exclude: 0.04, uncertain: 0.1 },
    citations: [{ criterionId: inclusion[0] ?? 'i-1', quote: `Title: ${title}` }],
    refutation: null
  })
}

// The interrupted-turn fixture hangs on its first send of the run and answers afterwards. A restart starts a
// fresh agent process, so the fact that the turn was left open has to outlive this process: the marker file
// below is written when the turn is left hanging and read by the process that serves the continuation.
// The app spawns this agent with the configuration's environment rather than its own, so the log cannot be
// keyed by a variable the app sets. It goes to one path in the temp directory instead, cleared per run.
// The fixture's own transcript of what it was asked and what it answered. Written under the test-results
// root by default: that directory is what the CI job uploads on failure, so an agent that never got a
// prompt, got the wrong one, or answered into the void can be told apart from a product that never
// dispatched it — the packaged-app screening stall needed exactly this and it lived in tmpdir, unavailable.
// Two candidate paths, both written: the app spawns this agent with a SANITISED environment (measured
// 2026-10-31: PURESCIENCE_E2E_AGENT_LOG never arrived), so an env-only path is invisible exactly where it
// is needed. `<cwd>/test-results/` is always written because the agent's cwd is the repository root and
// that directory is what the CI job uploads on failure.
const agentLogPaths = () => {
  const paths = [join(process.cwd(), 'test-results', 'fake-agent.log')]
  const fromEnv = process.env.PURESCIENCE_E2E_AGENT_LOG
  if (fromEnv) paths.push(fromEnv)
  paths.push(join(tmpdir(), 'purescience-e2e-agent.log'))
  return paths
}
const agentLog = (line) => {
  const entry = `${new Date().toISOString()} pid=${process.pid} ${line}\n`
  for (const path of agentLogPaths()) {
    try {
      appendFileSync(path, entry)
    } catch {
      /* logging must never break the fixture */
    }
  }
}

// Whether this run has already left an interrupted turn hanging travels through the filesystem, because the
// agent never receives the app's environment: its backend is spawned with the config's environment. The
// session id keys it, so two runs cannot collide, and the process that answers the continuation removes it.
const interruptedTurnMarker = (sessionId) =>
  join(tmpdir(), `purescience-e2e-interrupted-turn-${sessionId}`)

const stringEnvironment = (overrides = []) => {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter((entry) => entry[1] !== undefined)
  )
  for (const entry of overrides) environment[entry.name] = entry.value
  return environment
}

const toolResult = (name, result) => {
  const text = result.content
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n')
  if (result.isError) throw new Error(`${name} failed: ${text}`)
  return JSON.parse(text)
}

const frameworkServerName = (name) => name.replaceAll('-', '_')

// The persisted route for this session, as the app handed it over at spawn time. Sorted so the reply is
// stable; `none` is spelled out because an empty string reads like a fixture that forgot to answer.
const routedServersReply = (sessionId) => {
  const route = sessionRoutes.get(sessionId)
  const names = (route?.mcpServers ?? []).map((candidate) => candidate.name).sort()
  return `Routed servers: ${names.length > 0 ? names.join(',') : 'none'}`
}

const routedTransportsReply = (sessionId) => {
  const route = sessionRoutes.get(sessionId)
  const parts = (route?.mcpServers ?? [])
    .map(
      (candidate) =>
        `${candidate.name}=${candidate.type === 'http' || candidate.url ? 'http' : 'stdio'}`
    )
    .sort()
  return `Routed transports: ${parts.length > 0 ? parts.join(',') : 'none'}`
}

const PROVISION_AWARE_TIMEOUT_MS = 15 * 60_000

const withMcpClient = async (sessionId, serverName, operation) => {
  const route = sessionRoutes.get(sessionId)
  const server = route?.mcpServers?.find(
    (candidate) =>
      candidate.name === serverName || candidate.name === frameworkServerName(serverName)
  )
  if (!route || (!server?.command && !server?.url)) {
    const routed = route?.mcpServers?.map((candidate) => candidate.name).join(', ') || 'none'
    throw new Error(`${serverName} was not routed to ${sessionId}; routed servers: ${routed}.`)
  }

  // Two shapes reach an agent: a stdio child the agent spawns (`command`), or the app's own MCP http
  // host (`url` + auth headers), used by frameworks that accept http MCP.
  const transport = server.command
    ? new StdioClientTransport({
        command: server.command,
        args: server.args ?? [],
        cwd: route.cwd,
        env: stringEnvironment(server.env)
      })
    : new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: {
          headers: Object.fromEntries(
            (server.headers ?? []).map((header) => [header.name, header.value])
          )
        }
      })
  const client = new Client({ name: 'purescience-e2e-agent', version: VERSION })
  // A tool call can legitimately take minutes here: creating the default python environment downloads a
  // ~100 MB runtime pack and extracts it (run 45143965397: `acp:send-prompt` lasted 63.2 s with
  // `attribution: 'no-cpu-in-process'`, i.e. waiting on I/O). The SDK's default request timeout is 60 s,
  // which turned a working install into `MCP error -32001: Request timed out` and made the notebook look
  // broken. The budget is bounded, not absent: a real hang still fails.
  const rawCallTool = client.callTool.bind(client)
  client.callTool = (params, schema, options) =>
    rawCallTool(params, schema, { timeout: PROVISION_AWARE_TIMEOUT_MS, ...options })
  await client.connect(transport)
  try {
    return await operation(client)
  } finally {
    await client.close()
  }
}

const verifyProviderBridge = () => {
  const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? '{}')
  const providers = Object.values(config.provider ?? {})
  const route = providers.find((provider) => provider?.models?.['e2e-model'])
  const credentialName = route?.options?.apiKey?.match(/^\{env:([^}]+)\}$/)?.[1]
  const credential = credentialName ? process.env[credentialName] : undefined
  if (!route?.options?.baseURL || !credential)
    throw new Error('The persisted provider route did not reach the Agent process.')
  const direct = route.options.baseURL === 'http://127.0.0.1:9/v1' && credential === 'e2e-key'
  const url = new URL(route.options.baseURL)
  const bridged = url.hostname === '127.0.0.1' && url.pathname === '/v1' && url.port !== '9'
  if (!direct && !bridged)
    throw new Error(
      `The persisted provider route did not reach the Agent process ` +
        `(base URL: ${route.options.baseURL}, credential: present).`
    )
  return 'Provider bridge verified through the Agent process.'
}

const verifyChemistryTools = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_chemistry', async (client) => {
    const listed = await client.listTools()
    const names = listed.tools
      .map((tool) => tool.name)
      .sort()
      .join(',')
    const descriptors = toolResult(
      'chem_descriptors',
      await client.callTool({ name: 'chem_descriptors', arguments: { smiles: 'c1ccccc1' } })
    )
    // Echo the raw payload when the call came back as an error: "benzene undefined" says nothing about
    // why, and the error text is the whole finding.
    const benzene = descriptors.formula
      ? `${String(descriptors.formula)} ${String(descriptors.molecularWeight)}`
      : JSON.stringify(descriptors)
    return `Chemistry tools: ${names}; benzene ${benzene}`
  })

const verifyNotebookLifecycle = async (sessionId) =>
  withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    const initial = toolResult(
      'notebook_state',
      await client.callTool({ name: 'notebook_state', arguments: {} })
    )
    const execution = toolResult(
      'bash_execute',
      await client.callTool({
        name: 'bash_execute',
        arguments: { command: 'node -e "console.log(\'notebook-lifecycle-e2e\')"' }
      })
    )
    const after = toolResult(
      'notebook_state',
      await client.callTool({ name: 'notebook_state', arguments: {} })
    )
    const shutdown = toolResult(
      'notebook_shutdown',
      await client.callTool({ name: 'notebook_shutdown', arguments: {} })
    )
    if (
      initial.sessionId !== after.sessionId ||
      !execution.stdout?.includes('notebook-lifecycle-e2e') ||
      shutdown.status !== 'shutdown'
    ) {
      throw new Error('The Notebook lifecycle did not preserve its session and output.')
    }
    return `Notebook lifecycle verified for ${initial.sessionId}.`
  })

// IC14: one real python cell through the notebook MCP. The pane promotes itself once the session holds a
// notebook run (same as the other scenarios), and because this run is python the runtime binding strip —
// which only exists for the env-scoped kernels — is on screen for the reading.
const runPythonNotebookCell = async (sessionId, prompt) => {
  const marker = 'ic14-python-cell'
  await withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    const execution = toolResult(
      'notebook_execute',
      await client.callTool({
        name: 'notebook_execute',
        arguments: { language: 'python', code: `print("${marker}")` }
      })
    )
    if (!JSON.stringify(execution).includes(marker)) {
      throw new Error('The Notebook did not run the python cell.')
    }
  })
  // A distinct reply per call, so a spec that runs this cell more than once (IC15 restarts and closes a
  // kernel around it) can tell the runs apart instead of matching two identical bubbles.
  if (prompt.includes('#3')) return 'Python cell ran (#3).'
  if (prompt.includes('#2')) return 'Python cell ran (#2).'
  return 'Python cell ran.'
}

// #80: draws two figures through the app's own notebook MCP — the contract one and the low-contrast
// control — and refuses to report success unless both returned a captured PNG.
const drawNotebookFigures = async (sessionId) => {
  const cells = [
    { label: 'contract', code: FIGURE_CONTRACT_CODE },
    { label: 'low-contrast control', code: FIGURE_LOW_CONTRAST_CODE }
  ]
  await withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    for (const cell of cells) {
      const execution = toolResult(
        'notebook_execute',
        await client.callTool({
          name: 'notebook_execute',
          arguments: { language: 'python', code: cell.code }
        })
      )
      if (!JSON.stringify(execution).includes('image/png')) {
        throw new Error(
          `The Notebook did not capture a PNG for the ${cell.label} figure: ${JSON.stringify(execution).slice(0, 240)}`
        )
      }
    }
  })
  return 'Figures drawn.'
}

// Reads the frozen turn, then submits exactly one explicit pass check — the shape the server demands (an empty
// array is never a pass, and a check without evidence is invalid). The reply says what happened so a spec can
// assert on the reviewer's own action rather than on a timeout.
const submitReviewerFindings = async (sessionId) => {
  await withMcpClient(sessionId, 'reviewer-mcp', async (client) => {
    const turn = toolResult(
      'read_turn',
      await client.callTool({ name: 'read_turn', arguments: {} })
    )
    if (!turn || typeof turn !== 'object') {
      throw new Error('The reviewer read_turn returned nothing to audit.')
    }
    const submitted = toolResult(
      'submit_findings',
      await client.callTool({
        name: 'submit_findings',
        arguments: {
          checks: [
            {
              status: 'pass',
              claim: 'The audited turn carries the evidence its summary cites.',
              evidence:
                'read_turn returned the frozen blocks for this turn; no contradiction was found in them.'
            }
          ]
        }
      })
    )
    if (submitted && submitted.rejected) {
      throw new Error(`The reviewer submission was rejected: ${JSON.stringify(submitted.rejected)}`)
    }
  })
  return 'Review submitted: 1 pass check.'
}

// IC33: the fixture's only outbound request. The app hands every kernel/shell subprocess the egress proxy env
// (`egressProxyEnv()` at `kernel-executor.ts:700` and `shell-process.ts:93`), so a request from this command
// reaches the proxy — and for a host nobody allowed, that is what raises the approval card. `urllib` and NOT
// node's `http`: node's core client ignores `http_proxy`, so it would never reach the proxy at all.
const EGRESS_APPROVAL_PROMPT = 'Request a blocked outbound connection.'
const EGRESS_APPROVAL_REPLY = 'Blocked outbound request attempted.'

const attemptBlockedEgress = async (sessionId) => {
  await withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    toolResult(
      'bash_execute',
      await client.callTool({
        name: 'bash_execute',
        arguments: {
          command:
            'python3 -c "import urllib.request; urllib.request.urlopen(\'http://egress-approval-e2e.invalid\', timeout=30)"'
        }
      })
    )
  })
  return EGRESS_APPROVAL_REPLY
}

// IC39/IC40: a genuine remote job, submitted the way the product submits one. `repl_execute` is the
// notebook MCP tool that is the app's ONLY submission path (there is no renderer channel for it), and
// the fixture drives it exactly as the notebook's own JS shim does — through `host.compute`, which
// speaks to the main process over the app-local computeCall RPC. The reply carries the tool's own
// answer (accepted, or the structured refusal) so the spec reads which gate answered instead of an
// assumed success.
const IC39_SUBMIT_PROMPT = 'Submit a long remote job.'
const IC39_JOB_COMMAND = 'sleep 300'

const submitRemoteLongJob = async (sessionId) => {
  const alias = process.env.PURESCIENCE_IC39_ALIAS || '127.0.0.1'
  const outcome = await withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    const raw = await client.callTool({
      name: 'repl_execute',
      arguments: {
        code:
          `const c = host.compute.create(${JSON.stringify(`ssh:${alias}`)}); ` +
          `const job = await c.submit_job('ic39 long remote run', ${JSON.stringify(IC39_JOB_COMMAND)}, {}); ` +
          `return job`
      }
    })
    const text = (raw.content ?? [])
      .filter((item) => item.type === 'text')
      .map((item) => item.text)
      .join('\n')
    return { isError: Boolean(raw.isError), text }
  })
  const oneLine = outcome.text.replaceAll(/\s+/g, ' ').slice(0, 520)
  // The notebook REPL reports a refused submission as an ordinary result whose payload carries
  // `"status": "failed"` — the tool result is NOT flagged as an MCP error — so the refusal is read
  // from the payload as well as from `isError`.
  const refused = outcome.isError || /"status"\s*:\s*"failed"/.test(outcome.text)
  agentLog(`ic39 submit -> refused=${refused} ${oneLine}`)
  return refused ? `Remote submit refused: ${oneLine}` : `Remote submit accepted: ${oneLine}`
}

const createProvenanceArtifact = async (sessionId) => {
  const producerRunId = await withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    const execution = toolResult(
      'bash_execute',
      await client.callTool({
        name: 'bash_execute',
        arguments: { command: 'node -e "console.log(\'artifact-provenance-e2e\')"' }
      })
    )
    const state = toolResult(
      'notebook_state',
      await client.callTool({ name: 'notebook_state', arguments: {} })
    )
    const run = state.recentRuns
      ?.toReversed()
      .find(
        (candidate) =>
          candidate.kernelKind === 'bash' &&
          candidate.status === 'completed' &&
          candidate.outputPreview?.includes('artifact-provenance-e2e')
      )
    if (!execution.stdout?.includes('artifact-provenance-e2e') || !run?.runId) {
      throw new Error('The Notebook did not persist the Bash producer run.')
    }
    return run.runId
  })
  const stored = await withMcpClient(sessionId, 'purescience_artifacts', async (client) =>
    toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'provenance-evidence.txt',
          mimeType: 'text/plain',
          content: 'artifact provenance e2e',
          encoding: 'utf8',
          producerRunId
        }
      })
    )
  )
  if (!stored.artifact?.version_id || stored.artifact.producer_run_id !== producerRunId) {
    throw new Error('The artifact Version did not retain its Notebook producer run.')
  }
  return `Artifact provenance verified for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
}

// P11-余: the analysis sample driven through the app's own notebook channel, then graded as an Artifact
// Version. The cell copies the sample from this checkout into the kernel's own cwd (its data root — the
// only tree the working-file observer watches), runs it on the staged sample environment, and the JSON the
// script wrote is attached with the producing run, so the Version carries a recipe and `checkReproduction`
// can be asked about it.
//
// The output path is not guessed: the kernel prints the absolute path it wrote, and that is the file
// handed to the artifact tool. A path derived from `notebook_state` would be a guess — its compact
// reply drops cwd/dataRoot when the history makes it exceed the tool budget (measured this round), and
// the kernel's cwd is wherever the last cell left it, not necessarily the data root.
const ANALYSIS_SAMPLE_PROMPT = 'Run the analysis sample through the notebook.'
const ANALYSIS_SAMPLE_OUTPUT = join('outputs', 'descriptive.json')

const runAnalysisSampleForArtifact = async (sessionId) => {
  const route = sessionRoutes.get(sessionId)
  if (!route?.cwd) {
    throw new Error(`The fixture has no workspace cwd for ${sessionId}.`)
  }
  const outcome = await withMcpClient(sessionId, 'purescience-notebook', async (client) => {
    const execution = toolResult(
      'notebook_execute',
      await client.callTool({
        name: 'notebook_execute',
        arguments: {
          language: 'python',
          code: [
            'import os, runpy, shutil, sys',
            `src = ${JSON.stringify(join(REPO_ROOT, 'samples', 'descriptive-stats'))}`,
            `base = os.path.join(os.getcwd(), ${JSON.stringify('p11-descriptive-stats')})`,
            'shutil.copytree(src, base, dirs_exist_ok=True)',
            'os.chdir(base)',
            "sys.argv = ['analysis.py']",
            "runpy.run_path(os.path.join(base, 'analysis.py'), run_name='__main__')",
            'os.chdir(os.path.dirname(base))',
            `print(os.path.join(base, ${JSON.stringify(ANALYSIS_SAMPLE_OUTPUT)}))`
          ].join('\n')
        }
      })
    )
    const state = toolResult(
      'notebook_state',
      await client.callTool({ name: 'notebook_state', arguments: {} })
    )
    const written = (execution.stdout ?? '').trim().split('\n').pop() ?? ''
    return { execution, recent: state.recentRuns ?? [], written }
  })
  const runId =
    outcome.execution?.runId ??
    outcome.recent
      .toReversed()
      .find((candidate) => candidate.kernelKind === 'python' && candidate.status === 'completed')
      ?.runId
  if (!runId) {
    throw new Error(
      `The Notebook did not persist the analysis sample run (runs: ${JSON.stringify(
        outcome.recent.map((entry) => [entry.kernelKind, entry.status])
      )}).`
    )
  }
  if (!outcome.written) {
    throw new Error('The kernel did not report the output path, so the artifact cannot be named.')
  }
  const stored = await withMcpClient(sessionId, 'purescience_artifacts', async (client) =>
    toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'descriptive.json',
          mimeType: 'application/json',
          source: {
            kind: 'localPath',
            path: outcome.written
          },
          producerRunId: runId
        }
      })
    )
  )
  if (!stored.artifact?.version_id) {
    throw new Error('The analysis sample output was stored without an Artifact Version.')
  }
  return (
    `Analysis sample ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, ` +
    `version ${stored.artifact.version_id}, run ${runId}.`
  )
}

// A one-page PDF, built by hand so the fixture depends on no generator: pdf.js needs a catalog, one page
// with a font and a content stream, and an xref table whose offsets are correct — which is exactly what
// computing the offsets here guarantees. The page carries a picture and a caption under it, so the figure
// extraction has something real to find: a 2x2 image painted at 200x150 points and "Figure 1." below it.
// One page whose content is given: the object layout is shared so every PDF this fixture writes can be read
// the same way. The image is still referenced by the page whether or not the content paints it.
// `annotationObjects` are appended as objects 7..N and referenced from the page's own /Annots, so a PDF
// this fixture writes can carry markup inside itself — which is what the annotation import reads.
const pdfFromContent = (content, annotationObjects = [], mediaBox = '[0 0 400 600]') => {
  const imageData = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 0])
  const imageBytes = [...imageData].map((byte) => String.fromCharCode(byte)).join('')
  const annots =
    annotationObjects.length > 0
      ? `/Annots[${annotationObjects.map((_, index) => `${7 + index} 0 R`).join(' ')}]`
      : ''
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    `<</Type/Page/Parent 2 0 R/MediaBox${mediaBox}${annots}/Resources<</Font<</F1 4 0 R>>/XObject<</Im1 6 0 R>>>>/Contents 5 0 R>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
    `<</Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceRGB/BitsPerComponent 8/Length ${imageData.length}>>stream\n${imageBytes}\nendstream`,
    ...annotationObjects
  ]
  let body = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((object, index) => {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1').toString('base64')
}

// Paint the image, then write the caption under it.
const minimalPdfContent = (text) =>
  `q 200 0 0 150 100 500 cm /Im1 Do Q\n` +
  `BT /F1 18 Tf 40 320 Td (${text}) Tj ET\n` +
  'BT /F1 12 Tf 100 470 Td (Figure 1. Measured response) Tj ET'

const minimalPdf = (text) => pdfFromContent(minimalPdfContent(text))

// One page whose caption carries two annotations the file itself wrote: a highlight over the caption
// (which the app imports, quoting the passage) and an ink stroke (a kind this build does not place, so
// the import report has to name it with its reason and count rather than quietly dropping it).
const annotatedPdf = () =>
  pdfFromContent(minimalPdfContent('Annotated evidence'), [
    '<</Type/Annot/Subtype/Highlight/F 4/C[1 1 0]/Rect[100 468 250 482]/QuadPoints[100 482 250 482 100 470 250 470]/Contents(Keep this: the effect is large)>>',
    '<</Type/Annot/Subtype/Ink/F 4/Rect[300 300 340 340]/InkList[[300 300 340 340]]/Contents(drawn stroke)>>'
  ])

// A table that is really a table: four columns and four rows, each cell placed by its own text matrix, so
// the columns are the reader's to find by position rather than by guessing from spacing.
const FIXTURE_TABLE_ROWS = [
  ['Sample', 'Value', 'sd', 'n'],
  ['control', '12.4', '1.1', '6'],
  ['treated', '31.8', '2.4', '6'],
  ['vehicle', '9.7', '0.8', '6']
]
const FIXTURE_TABLE_COLUMN_X = [40, 150, 250, 330]
// Inside the page's own box (400x600): text placed outside the media box is not read at all, so a table
// written above the page would look like a document with no text in it.
const FIXTURE_TABLE_ROW_Y = [520, 500, 480, 460]

const tablePdf = () => {
  const lines = ['BT /F1 12 Tf']
  FIXTURE_TABLE_ROWS.forEach((row, rowIndex) => {
    row.forEach((cell, columnIndex) => {
      lines.push(
        `1 0 0 1 ${FIXTURE_TABLE_COLUMN_X[columnIndex]} ${FIXTURE_TABLE_ROW_Y[rowIndex]} Tm (${cell}) Tj`
      )
    })
  })
  lines.push('ET')
  return pdfFromContent(lines.join('\n'))
}

// A page of prose: one column of plain sentences and nothing else. Its rows are above the row floor, so
// the only gate it can fail is the column floor — which is what makes it the fixture for the panel's
// "why no table was reported" line: the reason has to arrive with the counts the decision used, not as an
// unexplained empty result.
const FIXTURE_PROSE_LINES = [
  'Samples were collected from three sites over two seasons.',
  'Every sample was processed with the same protocol and the same reagents.',
  'Reads were trimmed, aligned and counted against the reference assembly.',
  'Counts were normalised before any comparison was made between groups.',
  'No grid of values appears anywhere on this page.'
]

const prosePdf = () => {
  const lines = ['BT /F1 12 Tf']
  FIXTURE_PROSE_LINES.forEach((text, index) => {
    lines.push(`1 0 0 1 40 ${700 - index * 16} Tm (${text}) Tj`)
  })
  lines.push('ET')
  return pdfFromContent(lines.join('\n'), [], '[0 0 612 792]')
}

// The same six-by-four grid as the unit-level fixture, but every cell placed through a 90-degree text
// matrix. "Left edge / baseline / width" are false on such a page until the parser turns it back to
// upright — so this is the fixture for the panel's rotated-page line, and it must still yield a real
// candidate (six rows by four columns), not a page wrongly reported as having no table.
const FIXTURE_ROTATED_ROWS = [
  ['Gene', 'log2FC', 'p-value', 'adjP'],
  ['geneA', '2.31', '0.004', '0.011'],
  ['geneB', '-1.05', '0.021', '0.038'],
  ['geneC', '0.87', '0.130', '0.170'],
  ['geneD', '3.42', '0.001', '0.003'],
  ['geneE', '-2.10', '0.008', '0.019']
]
// The grid rotates about the origin, so the content it is drawn from necessarily sits at negative x: that
// is what a rotated content stream looks like in user space, and the media box is widened to contain it
// (the same reason the reading is rotated at all).
const FIXTURE_ROTATED_MEDIA_BOX = '[-760 -40 612 792]'

const rotatedTablePdf = () => {
  const lines = ['BT /F1 12 Tf']
  FIXTURE_ROTATED_ROWS.forEach((row, rowIndex) => {
    row.forEach((cell, columnIndex) => {
      const x = 40 + columnIndex * 80
      const y = 700 - rowIndex * 14
      // [0 1 -1 0 -y x]: a 90-degree matrix whose origin is the item's own position, so the parser reads
      // the rotation AND the coordinates the same way it reads a real rotated page.
      lines.push(`0 1 -1 0 ${-y} ${x} Tm (${cell}) Tj`)
    })
  })
  lines.push('ET')
  return pdfFromContent(lines.join('\n'), [], FIXTURE_ROTATED_MEDIA_BOX)
}

const createPdfTableArtifact = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'table-evidence.pdf',
          mimeType: 'application/pdf',
          encoding: 'base64',
          content: tablePdf()
        }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error('The table PDF artifact was not stored with a Version.')
    }
    return `Table PDF ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
  })

// CSV fixtures for the preview cost bound. The workbench parses only the first 102 lines of a 1 MiB
// window, so a 120,000-row file is supposed to cost the same as a 5-row one — a paired reading needs both
// ends of that claim, hence two prompts. Rows are wide enough that the byte cap is reached long before the
// row cap, so the label a reader sees has to be a floor ("100+"), not the file's real size.
const CSV_COLUMNS = ['gene', 'log2FC', 'p_value', 'adj_p', 'group', 'sample']
const SMALL_CSV_ROWS = 5
const LARGE_CSV_ROWS = 120_000
// 20.5 MiB at the same row width (the large point is 6.8 MiB / 120,000 rows) — ~3× the largest inline
// payload the transport carries, and ~20× the 1 MiB window the preview reads.
const HUGE_CSV_ROWS = 360_000

const csvFixture = (dataRows) => {
  const rows = [CSV_COLUMNS.join(',')]
  for (let index = 0; index < dataRows; index += 1) {
    rows.push(
      [
        `gene${String(index).padStart(6, '0')}`,
        (Math.round((index % 700) - 350) / 100).toFixed(2),
        ((index % 97) / 10000 + 0.0001).toFixed(4),
        ((index % 89) / 10000 + 0.0002).toFixed(4),
        index % 2 === 0 ? 'control' : 'treated',
        `sample-${index % 12}-replicate-${index % 3}`
      ].join(',')
    )
  }
  return rows.join('\n')
}

const createCsvArtifact = async (sessionId, filename, dataRows, label) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const content = csvFixture(dataRows)
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: { filename, mimeType: 'text/csv', encoding: 'utf8', content }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error(`The ${label} CSV artifact was not stored with a Version.`)
    }
    const bytes = Buffer.byteLength(content, 'utf8')
    return `${label} CSV ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}, ${bytes} bytes.`
  })

const createNumericSeriesArtifact = async (sessionId) => {
  const content = `${NUMERIC_SERIES_VALUES.join('\n')}\n`
  const stored = await withMcpClient(sessionId, 'purescience_artifacts', async (client) =>
    toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: NUMERIC_SERIES_FILENAME,
          mimeType: 'text/csv',
          encoding: 'utf8',
          content
        }
      })
    )
  )
  if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
    throw new Error('The numeric series artifact was stored without a Version.')
  }
  const bytes = Buffer.byteLength(content, 'utf8')
  return (
    `Numeric series ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, ` +
    `version ${stored.artifact.version_id}, ${bytes} bytes.`
  )
}

const createDraftCitationsArtifact = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'clinical-draft.md',
          mimeType: 'text/markdown',
          encoding: 'utf8',
          content: DRAFT_CITATIONS_MARKDOWN
        }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error('The clinical draft artifact was not stored with a Version.')
    }
    return `Clinical draft ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
  })

const createSkillTemplateArtifact = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const content = readFileSync(CLINICAL_PROTOCOL_TEMPLATE, 'utf8')
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'protocol-draft.md',
          mimeType: 'text/markdown',
          encoding: 'utf8',
          content
        }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error('The skill draft artifact was not stored with a Version.')
    }
    return `Skill draft ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}, ${Buffer.byteLength(content, 'utf8')} bytes.`
  })

// The app only imports localPath sources from the roots it advertises to its own artifact server
// (`PURESCIENCE_ARTIFACT_ALLOWED_IMPORT_ROOTS`, the session workspace and the notebook data dir). Reading that
// list from the routing table is the honest way for a fixture to place a file: guessing a path outside them
// gets `outside allowed artifact import roots` back, which measures the guard, not the preview.
const artifactImportRoots = (sessionId) => {
  const route = sessionRoutes.get(sessionId)
  const server = route?.mcpServers?.find((candidate) =>
    /^purescience[-_]artifacts$/.test(candidate.name)
  )
  const entry = (server?.env ?? []).find(
    (candidate) => candidate.name === 'PURESCIENCE_ARTIFACT_ALLOWED_IMPORT_ROOTS'
  )
  try {
    const parsed = JSON.parse(entry?.value ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((root) => typeof root === 'string') : []
  } catch {
    return []
  }
}

// The third size point's source is a real file on disk: ~21 MB of inline `content` closes the MCP channel
// before the app can copy anything, which is a fact about this transport's payload ceiling, not about the
// preview. The app copies the file into the artifact store, so removing the source afterwards is the same
// shape a notebook kernel leaves behind (and keeps the fixture from filling the temp dir across runs).
const createHugeCsvArtifact = async (sessionId, filename, dataRows, label) => {
  const roots = artifactImportRoots(sessionId)
  if (roots.length === 0) {
    throw new Error(
      'The app advertised no allowed artifact import root for this session, so a localPath fixture cannot be placed.'
    )
  }
  const sourcePath = join(roots[0], filename)
  const content = csvFixture(dataRows)
  writeFileSync(sourcePath, content, 'utf8')
  try {
    return await withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
      const stored = toolResult(
        'write_artifact_file',
        await client.callTool({
          name: 'write_artifact_file',
          arguments: {
            filename,
            mimeType: 'text/csv',
            source: { kind: 'localPath', path: sourcePath }
          }
        })
      )
      if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
        throw new Error(`The ${label} CSV artifact was not stored with a Version.`)
      }
      const bytes = Buffer.byteLength(content, 'utf8')
      return `${label} CSV ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}, ${bytes} bytes (localPath source).`
    })
  } finally {
    rmSync(sourcePath, { force: true })
  }
}

// Stores one hand-built PDF for the session and returns the receipt line the spec waits for.
const writePdfArtifact = async (sessionId, filename, content, label) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: { filename, mimeType: 'application/pdf', encoding: 'base64', content }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error(`The ${label} PDF artifact was not stored with a Version.`)
    }
    return `${label} PDF ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
  })

const createPdfProseArtifact = async (sessionId) =>
  writePdfArtifact(sessionId, 'prose-evidence.pdf', prosePdf(), 'Prose')

const createPdfRotatedTableArtifact = async (sessionId) =>
  writePdfArtifact(sessionId, 'rotated-table-evidence.pdf', rotatedTablePdf(), 'Rotated table')

const createPdfAnnotatedArtifact = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'annotated-evidence.pdf',
          mimeType: 'application/pdf',
          encoding: 'base64',
          content: annotatedPdf()
        }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error('The annotated PDF artifact was not stored with a Version.')
    }
    return `Annotated PDF ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
  })

const createPdfRegionArtifact = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'region-evidence.pdf',
          mimeType: 'application/pdf',
          encoding: 'base64',
          content: minimalPdf('Region evidence')
        }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error('The PDF artifact was not stored with a Version.')
    }
    return `Region PDF ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
  })

// DOCX fixture bytes, built by hand for the same reason the PDFs above are: the fixture depends on no
// generator. Entries are STORED rather than deflated, which the app's package validation accepts and
// which keeps this file free of a compression dependency.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

const crc32 = (bytes) => {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

const zipStored = (entries) => {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, text] of entries) {
    const nameBytes = Buffer.from(name, 'utf8')
    const data = Buffer.from(text, 'utf8')
    const checksum = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBytes, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)

    offset += local.length + nameBytes.length + data.length
  }

  const centralBytes = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, centralBytes, end]).toString('base64')
}

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

// Two tables, each wrong in a different way under a renderer that folds a table's frame into its inner
// rules: one keeps a heavy frame and a hairline grid apart, the other declares rules only between cells.
const docxTableReport = () => {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${WORD_NS}"><w:body>
<w:p><w:r><w:t>Table fidelity evidence</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblBorders>
<w:top w:val="double" w:sz="24" w:space="0" w:color="00AA00"/>
<w:left w:val="double" w:sz="24" w:space="0" w:color="00AA00"/>
<w:bottom w:val="double" w:sz="24" w:space="0" w:color="00AA00"/>
<w:right w:val="double" w:sz="24" w:space="0" w:color="00AA00"/>
<w:insideH w:val="single" w:sz="4" w:space="0" w:color="999999"/>
<w:insideV w:val="single" w:sz="4" w:space="0" w:color="999999"/>
</w:tblBorders></w:tblPr>
<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
<w:tr><w:tc><w:p><w:r><w:t>Frame A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Frame B</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Frame C</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Frame D</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:t>Inner rules only</w:t></w:r></w:p>
<w:tbl><w:tblPr><w:tblBorders>
<w:insideH w:val="dotted" w:sz="8" w:space="0" w:color="FF00FF"/>
<w:insideV w:val="dotted" w:sz="8" w:space="0" w:color="FF00FF"/>
</w:tblBorders></w:tblPr>
<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
<w:tr><w:tc><w:p><w:r><w:t>Inner A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Inner B</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Inner C</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Inner D</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>
</w:body></w:document>`

  return zipStored([
    [
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
    ],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
    ],
    [
      'word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
    ],
    [
      'word/styles.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${WORD_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
    ],
    ['word/document.xml', document]
  ])
}

const createDocxTableArtifact = async (sessionId) =>
  withMcpClient(sessionId, 'purescience_artifacts', async (client) => {
    const stored = toolResult(
      'write_artifact_file',
      await client.callTool({
        name: 'write_artifact_file',
        arguments: {
          filename: 'table-fidelity.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          encoding: 'base64',
          content: docxTableReport()
        }
      })
    )
    if (!stored.artifact?.artifact_id || !stored.artifact.version_id) {
      throw new Error('The table DOCX artifact was not stored with a Version.')
    }
    return `Table DOCX ready for session ${sessionId}, artifact ${stored.artifact.artifact_id}, version ${stored.artifact.version_id}.`
  })

if (process.argv.includes('--version')) {
  process.stdout.write(`${VERSION}\n`)
} else {
  let nextMessageId = 1
  let nextSessionId = 1
  // One app run can spawn several fake-agent processes (one per backend binary, and again after a
  // restart). Each process restarts the counter at 1, so a second process would hand out the same
  // session id the app already persisted and overwrite that session document. Specs that want
  // per-process ids opt in; every spec reading the literal `e2e-session-1` keeps the old shape.
  const sessionIdPrefix =
    process.env.PURESCIENCE_E2E_UNIQUE_SESSION_IDS === '1'
      ? `e2e-session-${process.pid}-`
      : 'e2e-session-'

  const app = acp
    .agent({ name: 'purescience-e2e-agent' })
    .onRequest(acp.methods.agent.initialize, () => {
      agentLog('initialize')
      if (FAKE_AGENT_ROLE) agentLog(`framework role: ${FAKE_AGENT_ROLE}`)
      return {
        protocolVersion: acp.PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: false,
          sessionCapabilities: { close: {}, resume: {} }
        },
        authMethods: []
      }
    })
    .onRequest(acp.methods.agent.authenticate, () => ({}))
    // Codex generations hand the app-owned loopback provider configuration over ACP after
    // initialize (providers/set). The fixture provider never calls a model, so acknowledging is the
    // whole contract.
    .onRequest(acp.methods.agent.providers.set, () => ({}))
    .onRequest(acp.methods.agent.session.new, (context) => {
      const sessionId = `${sessionIdPrefix}${nextSessionId++}`
      sessionRoutes.set(sessionId, {
        cwd: context.params.cwd,
        mcpServers: context.params.mcpServers ?? []
      })
      agentLog(`session.new -> ${sessionId}`)
      return {
        sessionId,
        ...(FAKE_AGENT_ROLE === 'codex' ? { modes: CODEX_SESSION_MODES } : {})
      }
    })
    // The runtime applies the selected permission profile through session/set_mode once a framework's
    // modes match; ignoring it would leave that request pending and the session half-configured.
    .onRequest(acp.methods.agent.session.setMode, () => ({}))
    .onRequest(acp.methods.agent.session.resume, (context) => {
      agentLog(`session.resume ${context.params.sessionId}`)
      sessionRoutes.set(context.params.sessionId, {
        cwd: context.params.cwd,
        mcpServers: context.params.mcpServers ?? []
      })
      return {}
    })
    // Loading a stored session is deliberately unsupported (loadSession: false above), but the request is
    // logged so a run that needs it says so instead of failing silently.
    .onRequest(acp.methods.agent.session.load, (context) => {
      agentLog(`session.load ${String(context.params.sessionId)} (unsupported)`)
      throw new Error('session/load is not supported by the fixture agent.')
    })
    .onRequest(acp.methods.agent.session.prompt, async (context) => {
      const prompt = context.params.prompt
        .map((content) => (content.type === 'text' ? content.text : ''))
        .join('')

      let reply = 'Deterministic reply: Summarize the deterministic fixture.'
      // The coalescing fixture answers with a paragraph: the assertion is about how many messages one
      // turn becomes, and a one-line answer cannot tell "one message" from "one fragment".
      if (prompt.includes(COALESCING_PROMPT)) reply = COALESCING_REPLY
      if (prompt.includes(CHEMISTRY_PROBE_PROMPT))
        reply = await verifyChemistryTools(context.params.sessionId)
      if (prompt.includes(ROUTED_SERVERS_PROMPT))
        reply = routedServersReply(context.params.sessionId)
      if (prompt.includes(ROUTED_TRANSPORTS_PROMPT))
        reply = routedTransportsReply(context.params.sessionId)
      // P3 acceptance: a failed call that carries no title and no output — the shape hermes produced 22
      // times on this machine (2026-12-01). The row has to name the tool and say why it failed; before the
      // runtime filled the gap it was a red row with an empty reason.
      if (prompt.includes(FAILED_TOOL_PROMPT)) reply = FAILED_TOOL_REPLY
      // The interrupted-turn fixture: the first send is never answered, so the spec can restart the
      // app while the turn is genuinely in flight. The continuation that arrives after the restart is
      // answered, and that answer is what the spec looks for.
      if (prompt.includes(INTERRUPTED_TURN_PROMPT)) {
        const marker = interruptedTurnMarker(context.params.sessionId)
        agentLog(`interrupted prompt pid=${process.pid} marker=${existsSync(marker)} at ${marker}`)
        if (!existsSync(marker)) {
          // Say something first, so this turn is visibly in flight, then write the marker and never finish:
          // the app is restarted while the turn is open, which is the interruption under test. The next
          // process to see this prompt is serving the continuation, and answers it.
          await context.client.notify(acp.methods.client.session.update, {
            sessionId: context.params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'e2e-interrupted-turn',
              content: { type: 'text', text: PARTIAL_TURN_REPLY }
            }
          })
          writeFileSync(marker, PARTIAL_TURN_REPLY)
          return new Promise(() => {})
        }
        // The continuation is being served: the run is over as far as this marker is concerned.
        rmSync(marker, { force: true })
        reply = CONTINUED_TURN_REPLY
      }
      agentLog(`session.prompt ${context.params.sessionId}: ${prompt.slice(0, 90)}`)
      // What the app handed this agent for THIS turn, as one structured line: which skills travelled with it,
      // and the tail of the request text. The prompt itself opens with the app's answer-language requirement,
      // so a 90-character prefix can never show whether a picked skill came along. `skills=(none)` is logged
      // too — "no line at all" and "no skill" must not look alike.
      const requestTail = (
        prompt
          .split('\n')
          .filter((line) => line.trim())
          .pop() ?? ''
      ).slice(-60)
      const skillsForTurn = /Use the following skill\(s\) for this task: ([^\n.]*)/.exec(prompt)
      agentLog(
        `turn -> ${context.params.sessionId}: skills=${skillsForTurn ? skillsForTurn[1] : '(none)'} tail=${requestTail}`
      )
      try {
        if (prompt.includes(RICH_MARKDOWN_PROMPT)) {
          reply = RICH_MARKDOWN_REPLY
        } else if (prompt.includes(SCREENING_PROMPT_MARKER)) {
          reply = screeningReply(prompt)
        } else if (prompt.includes(PROVIDER_BRIDGE_PROMPT)) {
          reply = verifyProviderBridge()
        } else if (prompt.includes(NOTEBOOK_LIFECYCLE_PROMPT)) {
          reply = await verifyNotebookLifecycle(context.params.sessionId)
        } else if (prompt.includes(REVIEWER_PROMPT_MARKER)) {
          reply = await submitReviewerFindings(context.params.sessionId)
        } else if (prompt.includes(NOTEBOOK_PYTHON_PROMPT)) {
          reply = await runPythonNotebookCell(context.params.sessionId, prompt)
        } else if (prompt.includes(NOTEBOOK_FIGURE_PROMPT)) {
          reply = await drawNotebookFigures(context.params.sessionId)
        } else if (prompt.includes(ARTIFACT_PROVENANCE_PROMPT)) {
          reply = await createProvenanceArtifact(context.params.sessionId)
        } else if (prompt.includes(ANALYSIS_SAMPLE_PROMPT)) {
          reply = await runAnalysisSampleForArtifact(context.params.sessionId)
        } else if (prompt.includes(PDF_PROSE_PROMPT)) {
          reply = await createPdfProseArtifact(context.params.sessionId)
        } else if (prompt.includes(PDF_ROTATED_TABLE_PROMPT)) {
          reply = await createPdfRotatedTableArtifact(context.params.sessionId)
        } else if (prompt.includes(PDF_TABLE_PROMPT)) {
          reply = await createPdfTableArtifact(context.params.sessionId)
        } else if (prompt.includes(PDF_REGION_PROMPT)) {
          reply = await createPdfRegionArtifact(context.params.sessionId)
        } else if (prompt.includes(PDF_ANNOTATED_PROMPT)) {
          reply = await createPdfAnnotatedArtifact(context.params.sessionId)
        } else if (prompt.includes(DOCX_TABLE_PROMPT)) {
          reply = await createDocxTableArtifact(context.params.sessionId)
        } else if (prompt.includes(DRAFT_CITATIONS_PROMPT)) {
          reply = await createDraftCitationsArtifact(context.params.sessionId)
        } else if (prompt.includes(SKILL_DRAFT_PROMPT)) {
          reply = await createSkillTemplateArtifact(context.params.sessionId)
        } else if (prompt.includes(NUMERIC_SERIES_PROMPT)) {
          reply = await createNumericSeriesArtifact(context.params.sessionId)
        } else if (prompt.includes(CSV_HUGE_PROMPT)) {
          reply = await createHugeCsvArtifact(
            context.params.sessionId,
            'huge-cohort.csv',
            HUGE_CSV_ROWS,
            'Huge'
          )
        } else if (prompt.includes(CSV_LARGE_PROMPT)) {
          reply = await createCsvArtifact(
            context.params.sessionId,
            'large-cohort.csv',
            LARGE_CSV_ROWS,
            'Large'
          )
        } else if (prompt.includes(CSV_SMALL_PROMPT)) {
          reply = await createCsvArtifact(
            context.params.sessionId,
            'small-cohort.csv',
            SMALL_CSV_ROWS,
            'Small'
          )
        } else if (prompt.includes(PERMISSION_PROMPT)) {
          const permission = await context.client.request(
            acp.methods.client.session.requestPermission,
            {
              sessionId: context.params.sessionId,
              toolCall: {
                toolCallId: 'e2e-permission-tool',
                title: 'Write fixture output'
              },
              options: [
                { kind: 'allow_once', name: 'Allow once', optionId: 'allow-once' },
                { kind: 'reject_once', name: 'Deny', optionId: 'deny-once' }
              ]
            }
          )
          reply =
            permission.outcome.outcome === 'selected' &&
            permission.outcome.optionId === 'allow-once'
              ? 'Fixture permission allowed.'
              : 'Fixture permission denied.'
        } else if (prompt.includes(EGRESS_APPROVAL_PROMPT)) {
          reply = await attemptBlockedEgress(context.params.sessionId)
        } else if (prompt.includes(IC39_SUBMIT_PROMPT)) {
          reply = await submitRemoteLongJob(context.params.sessionId)
        }
      } catch (error) {
        reply = `E2E fixture failure: ${error instanceof Error ? error.message : String(error)}`
      }

      const replyMessageId = `e2e-${process.pid}-message-${nextMessageId++}`
      // A real agent streams a reply in many chunks; delivering the whole answer in one notification (the
      // default) hides every per-chunk cost from the perf specs — the transcript then commits once per turn
      // instead of once per few characters. `PURESCIENCE_E2E_STREAM_CHUNKS=<n>` splits the reply into n
      // notifications with a small gap, so the smoothness numbers describe streaming rather than delivery.
      const streamChunks = Math.max(1, Number(process.env.PURESCIENCE_E2E_STREAM_CHUNKS ?? 1) || 1)
      const chunkSize = Math.ceil(reply.length / streamChunks)
      // Tool activity is the transcript's *other* per-event channel: an agent emits a tool call, then
      // several status updates for it, and each one used to re-render the whole workspace because the
      // activity arrays travelled inside the session props. The default (0) emits none, exactly as before;
      // `PURESCIENCE_E2E_TOOL_EVENTS=<n>` interleaves n tool-call lifecycles with the text chunks so that
      // channel can be measured on a real machine instead of only in a render-count harness.
      const toolEvents = Math.max(0, Number(process.env.PURESCIENCE_E2E_TOOL_EVENTS ?? 0) || 0)
      const failedTool =
        process.env.PURESCIENCE_E2E_FAILED_TOOL === '1' && prompt.includes(FAILED_TOOL_PROMPT)
      const steps = []
      if (failedTool) steps.push({ kind: 'failed-tool' })
      const toolEvery = toolEvents > 0 ? Math.max(1, Math.floor(streamChunks / toolEvents)) : 0
      let emittedTools = 0
      for (let offset = 0, index = 0; offset < reply.length; offset += chunkSize, index += 1) {
        if (toolEvery > 0 && index > 0 && index % toolEvery === 0 && emittedTools < toolEvents) {
          emittedTools += 1
          steps.push({ kind: 'tool', index: emittedTools })
        }
        steps.push({ kind: 'text', text: reply.slice(offset, offset + chunkSize) })
      }
      // A short reply offers fewer interleaving points than requested activities, so the rest follow the
      // text: the switch promises *n* lifecycles, not "n if the answer happens to be long enough".
      while (emittedTools < toolEvents) {
        emittedTools += 1
        steps.push({ kind: 'tool', index: emittedTools })
      }
      // `PURESCIENCE_E2E_DIFF_TOOL = '1'` appends one edit-kind tool call that reports a structured diff
      // in its completed update — the shape an Edit/Write tool sends, and the only way a style/overflow
      // survey can reach the diff viewer inside an expanded tool card (the fetch cards carry no diff).
      if (process.env.PURESCIENCE_E2E_DIFF_TOOL === '1') steps.push({ kind: 'diff' })
      for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
        const step = steps[stepIndex]
        const isLastStep = stepIndex === steps.length - 1
        if (step.kind === 'diff') {
          const toolCallId = `e2e-${process.pid}-${replyMessageId}-diff`
          const notifyDiff = async (update) =>
            context.client.notify(acp.methods.client.session.update, {
              sessionId: context.params.sessionId,
              update
            })
          await notifyDiff({
            sessionUpdate: 'tool_call',
            toolCallId,
            title: 'Edit notes.md',
            kind: 'edit',
            status: 'in_progress'
          })
          await notifyDiff({
            sessionUpdate: 'tool_call_update',
            toolCallId,
            title: 'Edit notes.md',
            kind: 'edit',
            status: 'completed',
            content: [
              {
                type: 'diff',
                path: 'notes.md',
                oldText: '# Notes\n\nalpha\nbeta\ngamma\n',
                newText: '# Notes\n\nalpha\nbeta changed\ngamma\ndelta\n'
              }
            ]
          })
          agentLog(`diff -> ${context.params.sessionId} ${toolCallId}: completed`)
          continue
        }
        if (step.kind === 'failed-tool') {
          // No output, and an empty title: exactly what the two adapters send when a call fails before
          // producing anything. `title` cannot be omitted — the protocol's own schema requires the field,
          // and the app answered an earlier version of this fixture with "Invalid params" — so "no title"
          // is the empty string. `_meta.toolName` is the only identity the protocol carries.
          const toolCallId = `e2e-${process.pid}-${replyMessageId}-failed-tool`
          await context.client.notify(acp.methods.client.session.update, {
            sessionId: context.params.sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId,
              title: '',
              kind: 'edit',
              status: 'failed',
              _meta: { toolName: FAILED_TOOL_NAME }
            }
          })
          agentLog(`tool -> ${context.params.sessionId} ${toolCallId}: failed without output`)
          continue
        }
        if (step.kind === 'tool') {
          // The turn has to be part of the id. Two turns used to emit the SAME ids (pid + index are both
          // stable across turns), so the app treated turn 2's tool calls as updates to turn 1's rows: the
          // transcript kept one turn of activity no matter how many turns ran. A real agent's ids are unique
          // per call, which is what makes "each finished turn keeps its own rows" observable at all.
          const toolCallId = `e2e-${process.pid}-${replyMessageId}-tool-${step.index}`
          const notify = async (update) =>
            context.client.notify(acp.methods.client.session.update, {
              sessionId: context.params.sessionId,
              update
            })
          // One lifecycle, the shape a real agent sends: announced, running, done.
          await notify({
            sessionUpdate: 'tool_call',
            toolCallId,
            title: `Search repositories ${step.index}`,
            kind: 'fetch',
            status: 'in_progress'
          })
          await notify({
            sessionUpdate: 'tool_call_update',
            toolCallId,
            title: `Search repositories ${step.index}`,
            kind: 'fetch',
            status: 'completed'
          })
          agentLog(`tool -> ${context.params.sessionId} ${toolCallId}: completed`)
          continue
        }
        await context.client.notify(acp.methods.client.session.update, {
          sessionId: context.params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            // hermes and deepseek-harness omit this field entirely; the opt-in lets a spec run the app
            // against that shape instead of only against the adapters that send one.
            ...(process.env.PURESCIENCE_E2E_OMIT_MESSAGE_ID === '1'
              ? {}
              : { messageId: replyMessageId }),
            content: { type: 'text', text: step.text }
          }
        })
        if (!isLastStep) await new Promise((resolve) => setTimeout(resolve, 5))
      }
      // The request log says what the app asked for; this says what it was told back. Without it a reply the
      // app failed to render looks identical to an agent that never answered.
      agentLog(
        `reply -> ${context.params.sessionId} ${replyMessageId}: ${reply.slice(0, 70).replaceAll('\n', ' ')}`
      )

      // ACP's PromptResponse carries optional per-turn `usage` (the shape claude-code reports; opencode
      // reports through its own storage instead). Nothing in the default suite sets it, so behaviour is
      // unchanged unless a spec asks: `PURESCIENCE_E2E_PROMPT_USAGE="1200,340"` → input,output tokens.
      // Used to take the model-span reading (telemetry): the app emits `gen_ai.chat` only when a backend
      // reports usage, and a reading with no usage would silently measure nothing.
      const usageEnv = (process.env.PURESCIENCE_E2E_PROMPT_USAGE ?? '').split(',')
      const inputTokens = Number(usageEnv[0])
      const outputTokens = Number(usageEnv[1])
      const usage =
        Number.isSafeInteger(inputTokens) &&
        Number.isSafeInteger(outputTokens) &&
        usageEnv.length === 2
          ? { totalTokens: inputTokens + outputTokens, inputTokens, outputTokens }
          : undefined

      return { stopReason: 'end_turn', ...(usage ? { usage } : {}) }
    })
    .onNotification(acp.methods.agent.session.cancel, () => undefined)
    .onRequest(acp.methods.agent.session.close, () => ({}))

  const connection = app.connect(
    acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin))
  )
  await connection.closed
}
