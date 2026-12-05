// Builds a long-session profile once, so P15 can be measured on the case it is actually about.
//
// Why: the startup instrument's warm profile has zero sessions, so it measures renderer boot and nothing
// else — 2341 ms on 2026-12-05, of which hydration was already finished before the window answered.
// P15's claims ("first interactive −30%", "long session scroll ≥55 fps") are about a reader who has a
// long conversation open, so the fixture has to have one.
//
// The session is created by the app itself through the fake agent — not by writing a session file by
// hand. A hand-written file would encode this script's guess at the conversation-graph schema, and a perf
// baseline taken on a document the app only tolerates measures the wrong thing.
//
// Usage: node scripts/perf/seed-long-session.mjs --profile <dir> [--turns 40]
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { _electron: electron } = require('playwright')

const APP_ROOT = resolve(process.cwd())
const argv = process.argv.slice(2)
const argOf = (flag, fallback) => {
  const at = argv.indexOf(flag)
  return at >= 0 ? argv[at + 1] : fallback
}
const PROFILE = resolve(argOf('--profile', '/tmp/ps-long-session'))
const TURNS = Number(argOf('--turns', 40))
const PROMPT = 'Say hello for the naming spec'
const REPLY = 'Deterministic reply:'

const roots = {
  config: join(PROFILE, 'config'),
  data: join(PROFILE, 'data'),
  userdata: join(PROFILE, 'userdata'),
  bin: join(PROFILE, 'fake-agent-bin')
}
for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true })

writeFileSync(
  join(roots.config, 'settings.json'),
  JSON.stringify({ version: 2, onboardingCompletedAt: Date.now(), dataRoot: roots.data }, null, 1)
)
// The same launcher the e2e fixture writes: `opencode` on PATH is the fake agent.
const launcher = join(roots.bin, 'opencode')
writeFileSync(
  launcher,
  `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(APP_ROOT, 'e2e/fixtures/fake-opencode.mjs'))} "$@"\n`,
  'utf8'
)
chmodSync(launcher, 0o755)

const application = await electron.launch({
  args: ['--lang=en-US', `--user-data-dir=${roots.userdata}`, APP_ROOT],
  cwd: APP_ROOT,
  env: {
    ...process.env,
    PURESCIENCE_STORAGE_ROOT: roots.config,
    PURESCIENCE_AGENT_FRAMEWORK: 'opencode',
    PURESCIENCE_E2E_AGENT_LOG: join(PROFILE, 'fake-agent.log'),
    PATH: `${roots.bin}:${process.env.PATH ?? ''}`
  }
})

const page = await application.firstWindow()
await page.evaluate(async () => {
  await globalThis.api.settings.markOnboardingComplete()
})
await page.reload({ waitUntil: 'domcontentloaded' })

// The runtime has to be told which agent to run and which provider to show. The provider points at a
// dead port on purpose: the fake agent runs as the `opencode` CLI on PATH, and a reachable endpoint
// would only hide a case where the app went over the wire instead of through the CLI.
await page.evaluate(async () => {
  const snapshot = await globalThis.api.settings.upsertProvider({
    type: 'custom',
    name: 'P15 fixture provider',
    apiEndpoints: ['openai'],
    baseUrl: 'http://127.0.0.1:9/v1',
    model: 'perf-model',
    key: 'perf-key'
  })
  const provider = snapshot.providers.find((item) => item.name === 'P15 fixture provider')
  if (!provider) throw new Error('The fixture provider was not persisted.')
  await globalThis.api.settings.setActiveProvider({ id: provider.id, model: 'perf-model' })
  await globalThis.api.settings.setAgentFramework({ id: 'opencode' })
})
await page.reload({ waitUntil: 'domcontentloaded' })

// The project and every turn go through the app's own UI: this fixture exists to be measured, so it has
// to be the shape the app produces.
await page.getByRole('button', { name: 'New project' }).click()
const dialog = page.getByRole('dialog', { name: 'New project' })
await dialog.getByLabel('Name').fill('Long session for P15')
await dialog.getByRole('button', { name: 'Create project' }).click()
await page.getByRole('heading', { name: 'New conversation' }).waitFor({ timeout: 60_000 })

const composer = page.getByRole('textbox', { name: 'Ask anything' })
for (let turn = 1; turn <= TURNS; turn += 1) {
  // The fake agent matches prompts by exact text, so every turn sends the same one: a suffixed
  // prompt falls through to no reply at all and the fixture never grows.
  await composer.fill(PROMPT)
  await page.getByRole('button', { name: 'Send message' }).click()
  await page.getByText(REPLY, { exact: false }).last().waitFor({ timeout: 120_000 })
  process.stdout.write(`\rturn ${turn}/${TURNS}`)
}
process.stdout.write('\n')

await application.close()

// Count what the app actually persisted, so a later reading can prove it is measuring the long case.
const sessionsDir = join(roots.config, 'sessions')
let files = []
try {
  for (const projectId of readdirSync(sessionsDir)) {
    const dir = join(sessionsDir, projectId)
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.json') && name !== 'manifest.json') files = [...files, join(dir, name)]
    }
  }
} catch {
  /* an empty fixture is reported as zero below, not as a crash */
}

let messageCount = 0
for (const file of files) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const session = parsed.session ?? parsed
    const graph = session.conversationGraph
    if (graph?.messages) messageCount += graph.messages.length
    else if (Array.isArray(session.messages)) messageCount += session.messages.length
  } catch {
    /* a file this script cannot read is a fixture problem worth seeing, not worth crashing on */
  }
}

console.log(
  JSON.stringify({
    profile: PROFILE,
    turns: TURNS,
    sessionFiles: files.length,
    messages: messageCount
  })
)
if (messageCount < TURNS) {
  console.error('FIXTURE TOO SMALL: fewer persisted messages than turns requested')
  process.exitCode = 1
}
