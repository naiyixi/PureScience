import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the built-in runtime's tool round (N5/N6, #28/#29).
//
// What earlier readings did not show: a built-in turn had only been observed answering with text. The tool
// loop — the model proposes a call, the app's own tool executes it against a real directory, the result goes
// back to the model as a `tool` message, and a failed call names why — had unit coverage but no reading from
// a packaged-style window. This spec produces that reading.
//
// The provider is a stub because no real vendor will emit a fixed tool call on demand; everything between
// the request and the rendered row is the app's own code. Eleven calls, each in its own prompt:

//   1. `write agent-note.csv` succeeds. The bytes are then read from the session's own workspace directory
//      in the test process and compared with what the tool claimed to write — the "real data" half.
//   2. `read missing-note.csv` fails. The reason the model receives, and the row the reader opens, must name
//      the path and the errno — not just a category.
//   3–6. `edit`, `search`, `list` and `shell` act on that same file; `shell` is the platform's own shell.
//   7–9. `write prepare.py`, `repo_map`, then `undo` in a *later* turn. The last one is not a formality: an
//      agent is built per turn, so an undo store that lives inside the agent forgets the write and answers
//      "nothing to undo". The assertion is on the file the undo removed.
//   10. `fetch` reads a page served by a loopback HTTP server in this test process. The assertion is on the
//      text the model received: it must carry the page's own numbers and none of its markup. A real server
//      instead of a stubbed fetcher is deliberate — it proves the Electron network stack and the wired
//      egress policy for the loopback address, which a unit stub cannot.
//   11. `verify` runs the check command the workspace declares in `.purescience/verify.json`. Until this
//      unit the production turn never passed one, so the tool answered "not configured" every time; the
//      assertion is that the declared command really ran (its exit code) and that its diagnostic line was
//      reduced to `path:line message`.
//
// The workspace is the app's own per-session folder (`…/workspaces/<sessionId>`); this spec reads it from
// the runtime's own state and never writes into the user's home.

const CSV = 'condition,value\ncontrol,1\ntreated,2\n'
const EDITED = CSV.replace('treated,2', 'treated,3')
const FILE_NAME = 'agent-note.csv'
const FINAL_WROTE = 'The write tool put the CSV in the workspace.'
const FINAL_FAILURE = 'The read failed, and the tool said why.'
const FINAL_EDITED = 'The edit tool changed the row.'
const FINAL_SEARCHED = 'The search tool found the edited line.'
const FINAL_LISTED = 'The list tool showed the files.'
const FINAL_SHELLED = 'The shell tool reported the byte count.'
const FINAL_PREPARED = 'The second file is in the workspace.'
const FINAL_MAPPED = 'The repo map outlines the new file.'
const FINAL_UNDONE = 'The undo removed the file the earlier turn wrote.'
const FINAL_FETCHED = 'The fetch tool brought the page text back.'
const FINAL_VERIFIED = 'The verify tool ran the workspace check and reported its problem.'
const PROMPT_WRITE = 'Write the table into this workspace.'
const PROMPT_READ = 'Read missing-note.csv for me.'
const PROMPT_EDIT = 'Change treated 2 to 3 in the table.'
const PROMPT_SEARCH = 'Search the workspace for "treated".'
const PROMPT_LIST = 'List the workspace files.'
const PROMPT_SHELL = 'Count the bytes of agent-note.csv with the shell.'
const PROMPT_PREPARE = 'Write a small analysis script next to the table.'
const PROMPT_MAP = 'Outline the workspace so I can find the function.'
const PROMPT_UNDO = 'Undo that last file, I did not want it.'
const PROMPT_FETCH = 'Fetch the abstract at the URL I put in the tool call.'
const PROMPT_VERIFY = 'Run the workspace check and tell me what it says.'

// The page the fetch turn reads. The number and the sentence are the page's own: if the tool result carries
// them, the bytes really came over HTTP; if it carries markup, the reduction did not happen.
const PAGE_SENTINEL = 'hazard ratio 1.84 (95% CI 1.21-2.79)'
const PAGE_HTML =
  '<html><head><title>Trial abstract</title><script>window.stolen = true</script></head>' +
  `<body><h1>Abstract</h1><p>${PAGE_SENTINEL}</p><p>n = 240</p></body></html>`
const FETCH_BANNER = 'Abstract'

// A file with a declaration, so `repo_map` has something to outline. The bytes are compared on disk.
const SCRIPT = 'def prepare(table):\n    return table\n'

// The shell is whatever the machine actually has: cmd.exe on Windows, /bin/sh elsewhere. Asking for `wc`
// on a Windows runner would be testing a command that is not there; `%~zI` is cmd's builtin byte count.
const SHELL_COMMAND =
  process.platform === 'win32' ? `for %I in (${FILE_NAME}) do @echo %~zI` : `wc -c < ${FILE_NAME}`

// The check this spec declares for the workspace, in the shape `verify` promises to reduce
// (`path:line message`). It exits non-zero on purpose: the reading is a failure report the model can act
// on, not a green light that a stub could have produced just as well.
const VERIFY_DIAGNOSTIC = 'src/a.ts:12:5 - error TS2322: Type x is not assignable'
const VERIFY_COMMAND =
  process.platform === 'win32'
    ? `echo ${VERIFY_DIAGNOSTIC} & exit /b 1`
    : `printf "${VERIFY_DIAGNOSTIC}\\n"; exit 1`

// One call per fresh prompt, in order. The first two were the original reading; the rest close the gap the
// earlier evidence named — `list`, `search`, `edit` and `shell` had unit coverage but no reading from a
// real window, so "the minimal tool set works" was an inference rather than an observation. The fetch call
// is appended in the test, because its URL depends on the port the page server binds.
const TOOL_CALLS: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [
  { id: 'call-write-1', name: 'write', arguments: { path: FILE_NAME, content: CSV } },
  { id: 'call-read-1', name: 'read', arguments: { path: 'missing-note.csv' } },
  {
    id: 'call-edit-1',
    name: 'edit',
    arguments: { path: FILE_NAME, oldText: 'treated,2', newText: 'treated,3' }
  },
  { id: 'call-search-1', name: 'search', arguments: { pattern: 'treated', path: '.' } },
  { id: 'call-list-1', name: 'list', arguments: { path: '.' } },
  { id: 'call-shell-1', name: 'shell', arguments: { command: SHELL_COMMAND } },
  { id: 'call-write-2', name: 'write', arguments: { path: 'prepare.py', content: SCRIPT } },
  { id: 'call-map-1', name: 'repo_map', arguments: { query: 'prepare' } },
  { id: 'call-undo-1', name: 'undo', arguments: { steps: 1 } }
]

const ANSWERS = [
  FINAL_WROTE,
  FINAL_FAILURE,
  FINAL_EDITED,
  FINAL_SEARCHED,
  FINAL_LISTED,
  FINAL_SHELLED,
  FINAL_PREPARED,
  FINAL_MAPPED,
  FINAL_UNDONE,
  FINAL_FETCHED,
  FINAL_VERIFIED
]

type ProbeServer = {
  server: Server
  port: number
  requests: () => Array<{ body: string }>
}

type ProbeBody = {
  stream?: boolean
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
}

const startToolProvider = async (
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
): Promise<ProbeServer> => {
  const requests: Array<{ body: string }> = []
  let freshPrompts = 0

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ body })
      let parsed: ProbeBody
      try {
        parsed = JSON.parse(body) as ProbeBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      const messages = parsed.messages ?? []
      const tools = parsed.tools ?? []
      const last = messages[messages.length - 1]

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      const answer = (text: string): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }
      const callTool = (id: string, name: string, args: Record<string, unknown>): void => {
        frame({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args) }
                  }
                ]
              }
            }
          ]
        })
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }

      // Only an agent turn carries a tool list. A title or summary request is answered with plain text so
      // this probe cannot be mistaken for a turn — the app may issue such requests on the same provider.
      if (tools.length === 0) {
        answer('ok')
        return
      }

      // A tool result is the turn's second request: answer it instead of asking for another tool.
      if (last?.role === 'tool') {
        const failed = typeof last.content === 'string' && last.content.startsWith('[tool]')
        answer(failed ? FINAL_FAILURE : (ANSWERS[freshPrompts - 1] ?? 'ok'))
        return
      }

      freshPrompts += 1
      const call = calls[freshPrompts - 1]
      if (!call) {
        answer('ok')
        return
      }
      callTool(call.id, call.name, call.arguments)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The tool probe did not bind.')
  return { server, port: address.port, requests: () => requests }
}

// A page server for the fetch turn. Loopback only, one route, no external network: the reading is that the
// app's own network stack carried the bytes and the fetcher reduced them, not that the internet was up.
const startLocalPage = async (): Promise<{ server: Server; url: string }> => {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (request.url === '/abstract') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(PAGE_HTML)
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The page server did not bind.')
  return { server, url: `http://127.0.0.1:${address.port}/abstract` }
}

const toolTurns = (posted: Array<{ body: string }>): ProbeBody[] =>
  posted
    .map((entry) => {
      try {
        return JSON.parse(entry.body) as ProbeBody
      } catch {
        return undefined
      }
    })
    .filter((body): body is ProbeBody => (body?.tools?.length ?? 0) > 0)

// Read the result the app sent back for one call id. Looking it up by id keeps the assertion on the call it
// is about, instead of counting requests — a title request or a retry would otherwise shift the index.
const toolResultText = (turns: ProbeBody[], callId: string): string => {
  for (const turn of turns) {
    const last = turn.messages?.[turn.messages.length - 1]
    if (last?.role === 'tool' && last.tool_call_id === callId) {
      return typeof last.content === 'string' ? last.content : ''
    }
  }
  return ''
}

const revealToolRows = async (page: import('playwright').Page): Promise<void> => {
  if ((await page.locator('[data-testid="tool-chip"]').count()) > 0) return
  const header = page.locator('[data-testid="tool-group-header"]').first()
  if ((await header.count()) === 0) return
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
}

// The detail panel belongs to one row. Reading the last visible panel keeps the assertion on the tool that
// just ran, without depending on how many earlier rows the transcript keeps.
const readLastToolDetails = async (page: import('playwright').Page): Promise<string> => {
  const panels = page.locator('[data-testid="tool-details"]')
  const count = await panels.count()
  if (count === 0) return ''
  return ((await panels.nth(count - 1).textContent()) ?? '').replace(/\s+/g, ' ').trim()
}

const openLastToolRow = async (
  page: import('playwright').Page
): Promise<{ row: string; details: string }> => {
  await revealToolRows(page)
  const chips = page.locator('[data-testid="tool-chip"]')
  await expect(chips.first()).toBeVisible({ timeout: 30_000 })
  const last = chips.nth((await chips.count()) - 1)
  if ((await last.getAttribute('aria-expanded')) === 'false') await last.click()
  const row = ((await last.innerText()) ?? '').replace(/\s+/g, ' ').trim()
  return { row, details: await readLastToolDetails(page) }
}

// Ten turns instead of two: each turn is a real request/stream/tool round trip, so the budget has to fit
// the whole set. The undo turn is what makes the cross-turn checkpoint store observable; the fetch turn is
// what makes the network path observable.
test.setTimeout(540_000)

test('a built-in turn writes a real file through its own tool, and the minimal tool set acts on it', async ({
  app
}) => {
  const pageServer = await startLocalPage()
  const calls = [
    ...TOOL_CALLS,
    {
      id: 'call-fetch-1',
      name: 'fetch',
      arguments: { url: pageServer.url }
    },
    // Last, because the workspace has to declare its check command first (written below, before the turn).
    { id: 'call-verify-1', name: 'verify', arguments: {} }
  ]
  const probe = await startToolProvider(calls)
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // Point the active provider at the probe and switch new sessions onto the built-in runtime. Both go
    // through the app's own settings channel — nothing is written to settings.json by hand.
    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (request: unknown) => Promise<{
                providers: Array<{ id: string; name: string }>
              }>
              setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
              setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
              setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
            }
          }
        }
        const settings = await bridge.api.settings.getSettings()
        const existing = (settings.providers ?? []).find((item) => item.name === providerName)
        if (!existing) throw new Error('The E2E provider is not in the settings view.')
        await bridge.api.settings.upsertProvider({
          id: existing.id,
          type: 'custom',
          name: providerName,
          apiEndpoints: ['openai'],
          baseUrl,
          model: 'probe-model',
          key: 'probe-key'
        })
        await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'probe-model' })
        await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
        // This spec is about the tools themselves, not about the approval tier: it runs on the profile a
        // reader grants when they have already decided, so a write or a command is not a card. The card
        // path has its own spec (`builtin-agent-permission.spec.ts`), on the app's default `ask`.
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Built-in tool turn')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const send = async (prompt: string, expected: string, index: number): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
      await expect(bodies.nth(index)).toContainText(expected, { timeout: 120_000 })
      // Activities arrive per event, not per turn; let the transcript settle before reading it.
      await page.waitForTimeout(1_500)
    }

    // --- turn 1: the app asks the model with its tool set, the tool writes, the result goes back ---------
    await send(PROMPT_WRITE, FINAL_WROTE, 0)

    const turns = toolTurns(probe.requests())
    expect(turns.length).toBeGreaterThanOrEqual(2)

    const first = turns[0]!
    expect(first.stream).toBe(true)
    const toolNames = (first.tools ?? []).map((tool) => tool.function?.name)
    expect(toolNames).toEqual(
      expect.arrayContaining(['read', 'write', 'edit', 'list', 'search', 'shell', 'fetch'])
    )

    const second = turns[1]!
    const toolMessage = second.messages?.[second.messages.length - 1]
    expect(toolMessage?.role).toBe('tool')
    expect(toolMessage?.tool_call_id).toBe('call-write-1')
    const toolText = typeof toolMessage?.content === 'string' ? toolMessage.content : ''
    console.log(`[builtin-tool] write result to the model: ${toolText}`)
    expect(toolText).toBe(`wrote ${Buffer.byteLength(CSV)} bytes to ${FILE_NAME}`)

    // The file is real: read it from the session's own workspace, in this process, and compare the bytes.
    const sessionCwd = await page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { acp: { getState: () => Promise<{ cwd: string }> } }
      }
      const state = await bridge.api.acp.getState()
      return state.cwd
    })
    const onDisk = await readFile(join(sessionCwd, FILE_NAME), 'utf8')
    console.log(
      `[builtin-tool] cwd=${sessionCwd} bytes=${Buffer.byteLength(onDisk)} equals="${String(onDisk === CSV)}"`
    )
    expect(onDisk).toBe(CSV)
    expect(Buffer.byteLength(onDisk)).toBe(Buffer.byteLength(CSV))

    const wrote = await openLastToolRow(page)
    console.log(`[builtin-tool] first row: ${wrote.row}`)
    console.log(`[builtin-tool] first row detail: ${wrote.details.slice(0, 160)}`)
    expect(wrote.details).toContain(FILE_NAME)
    expect(wrote.details).toMatch(/wrote/i)
    // A successful call must not wear the failure badge — otherwise the word would say nothing.
    expect(wrote.row).not.toContain('Failed')

    // --- turn 2: a failing tool call names the path and the reason --------------------------------------
    await send(PROMPT_READ, FINAL_FAILURE, 1)

    const turnsAfter = toolTurns(probe.requests())
    expect(turnsAfter.length).toBeGreaterThanOrEqual(4)
    const afterRead = turnsAfter[3]!
    const failure = afterRead.messages?.[afterRead.messages.length - 1]
    expect(failure?.role).toBe('tool')
    const failureText = typeof failure?.content === 'string' ? failure.content : ''
    console.log(`[builtin-tool] failure to the model: ${failureText.slice(0, 200)}`)
    expect(failureText).toMatch(/^\[tool\]/)
    expect(failureText).toContain('missing-note.csv')
    expect(failureText).toMatch(/ENOENT|no such file/i)

    const failed = await openLastToolRow(page)
    console.log(`[builtin-tool] failed row: ${failed.row}`)
    console.log(`[builtin-tool] failed row detail: ${failed.details.slice(0, 200)}`)
    // The row names the tool that failed (the subtitle), its panel carries the same named reason the model
    // received, and the row itself carries the word "failed" — for a built-in activity the label is the
    // provider (`purebio`), so before this assertion existed the status was conveyed by the icon alone and a
    // reader who did not open the row could not tell a failed call from a successful one.
    expect(failed.row).toContain('read')
    expect(failed.row).toContain('Failed')
    expect(failed.details).toContain('missing-note.csv')
    expect(failed.details).toMatch(/ENOENT|no such file/i)

    // --- turn 3: edit changes the same file on disk, and the change is readable afterwards ------------
    await send(PROMPT_EDIT, FINAL_EDITED, 2)
    const afterEdit = toolTurns(probe.requests())
    const editText = toolResultText(afterEdit, 'call-edit-1')
    console.log(`[builtin-tool] edit result to the model: ${editText}`)
    expect(editText).toBe(`edited ${FILE_NAME}`)
    const editedOnDisk = await readFile(join(sessionCwd, FILE_NAME), 'utf8')
    console.log(
      `[builtin-tool] edited bytes=${Buffer.byteLength(editedOnDisk)} equals="${String(editedOnDisk === EDITED)}"`
    )
    expect(editedOnDisk).toBe(EDITED)
    const editRow = await openLastToolRow(page)
    console.log(`[builtin-tool] edit row: ${editRow.row} / ${editRow.details.slice(0, 160)}`)
    expect(editRow.row).toContain('edit')
    expect(editRow.row).not.toContain('Failed')
    expect(editRow.details).toContain('edited')

    // --- turn 4: search reads the edited bytes back out of the workspace -------------------------------
    await send(PROMPT_SEARCH, FINAL_SEARCHED, 3)
    const afterSearch = toolTurns(probe.requests())
    const searchText = toolResultText(afterSearch, 'call-search-1')
    console.log(`[builtin-tool] search result to the model: ${searchText.slice(0, 200)}`)
    expect(searchText).toContain('treated,3')
    expect(searchText).toContain(FILE_NAME)
    const searchRow = await openLastToolRow(page)
    console.log(`[builtin-tool] search row: ${searchRow.row}`)
    expect(searchRow.row).toContain('search')
    expect(searchRow.row).not.toContain('Failed')

    // --- turn 5: list names the file the earlier turns created ----------------------------------------
    await send(PROMPT_LIST, FINAL_LISTED, 4)
    const afterList = toolTurns(probe.requests())
    const listText = toolResultText(afterList, 'call-list-1')
    console.log(`[builtin-tool] list result to the model: ${listText.slice(0, 200)}`)
    expect(listText).toContain(FILE_NAME)
    // The listing must carry the file's real byte count. A hardcoded 0 in the default adapter is exactly
    // what this reading caught: the file was 36 bytes and the row said 0.
    expect(listText).toContain(`${FILE_NAME}\t${Buffer.byteLength(EDITED, 'utf8')}`)
    const listRow = await openLastToolRow(page)
    console.log(`[builtin-tool] list row: ${listRow.row}`)
    expect(listRow.row).toContain('list')
    expect(listRow.row).not.toContain('Failed')

    // --- turn 6: shell runs in the workspace and its stdout must agree with the file on disk ----------
    await send(PROMPT_SHELL, FINAL_SHELLED, 5)
    const afterShell = toolTurns(probe.requests())
    const shellText = toolResultText(afterShell, 'call-shell-1')
    console.log(`[builtin-tool] shell result to the model: ${JSON.stringify(shellText)}`)
    const shellRow = await openLastToolRow(page)
    console.log(`[builtin-tool] shell row: ${shellRow.row}`)
    expect(shellRow.row).toContain('shell')
    // Same assertion on both platforms now: the runner picks cmd.exe on Windows and /bin/sh elsewhere, so
    // "the shell tool reports the byte count" is a claim about the tool, not about POSIX being present.
    expect(shellText).toContain('exit 0')
    expect(shellText).toContain(String(Buffer.byteLength(EDITED, 'utf8')))
    expect(shellRow.row).not.toContain('Failed')

    // --- turn 7: a second file with a declaration, so the map has something to outline ----------------
    await send(PROMPT_PREPARE, FINAL_PREPARED, 6)
    const afterPrepare = toolTurns(probe.requests())
    const preparedText = toolResultText(afterPrepare, 'call-write-2')
    console.log(`[builtin-tool] second write to the model: ${preparedText}`)
    expect(preparedText).toBe(`wrote ${Buffer.byteLength(SCRIPT)} bytes to prepare.py`)
    expect(await readFile(join(sessionCwd, 'prepare.py'), 'utf8')).toBe(SCRIPT)
    const prepareRow = await openLastToolRow(page)
    console.log(`[builtin-tool] second write row: ${prepareRow.row}`)
    expect(prepareRow.row).toContain('write')
    expect(prepareRow.row).not.toContain('Failed')

    // --- turn 8: repo_map names the declaration it just wrote, with its line --------------------------
    await send(PROMPT_MAP, FINAL_MAPPED, 7)
    const afterMap = toolTurns(probe.requests())
    const mapText = toolResultText(afterMap, 'call-map-1')
    console.log(`[builtin-tool] map result to the model: ${mapText.slice(0, 300)}`)
    expect(mapText).toContain('repo_map:')
    expect(mapText).toContain('prepare.py:1 prepare')
    const mapRow = await openLastToolRow(page)
    console.log(`[builtin-tool] map row: ${mapRow.row}`)
    expect(mapRow.row).toContain('repo_map')
    expect(mapRow.row).not.toContain('Failed')

    // --- turn 9: undo runs in a later turn than the write, and removes the file that turn created -----
    //
    // This is the reading that matters: an agent is built per turn, so a checkpoint store created inside
    // the agent forgot the write as soon as turn 7 ended and this turn answered "nothing to undo". The
    // assertion is on the file, not only on the sentence.
    await send(PROMPT_UNDO, FINAL_UNDONE, 8)
    const afterUndo = toolTurns(probe.requests())
    const undoText = toolResultText(afterUndo, 'call-undo-1')
    console.log(`[builtin-tool] undo result to the model: ${JSON.stringify(undoText)}`)
    expect(undoText).toContain('undid 1 change(s)')
    expect(undoText).toContain('prepare.py — removed')
    await expect(readFile(join(sessionCwd, 'prepare.py'), 'utf8')).rejects.toThrow(/ENOENT/)
    // The earlier file is untouched: one step means one change, not "revert the session".
    expect(await readFile(join(sessionCwd, FILE_NAME), 'utf8')).toBe(EDITED)
    const undoRow = await openLastToolRow(page)
    console.log(`[builtin-tool] undo row: ${undoRow.row}`)
    expect(undoRow.row).toContain('undo')
    expect(undoRow.row).not.toContain('Failed')

    // --- turn 10: fetch reads a real page over HTTP and the model receives its text, not its markup ------
    //
    // The server is this process; the request goes through the app's Electron network stack and the wired
    // egress policy. The assertion is on content that exists nowhere else: a sentinel sentence and a
    // number from the served page. A stub returning text would prove neither.
    await send(PROMPT_FETCH, FINAL_FETCHED, 9)
    const afterFetch = toolTurns(probe.requests())
    const fetchText = toolResultText(afterFetch, 'call-fetch-1')
    console.log(`[builtin-tool] fetch result to the model: ${fetchText.slice(0, 300)}`)
    expect(fetchText).toContain('HTTP 200')
    expect(fetchText).toContain('text/html')
    expect(fetchText).toContain(PAGE_SENTINEL)
    expect(fetchText).toContain('n = 240')
    // Paragraphs keep their lines: the first run of this tool printed "Abstracthazard ratio …" because
    // `textContent` has no layout. The reading pinned the fix, not only the presence of the words.
    expect(fetchText).toContain('Abstract\nhazard ratio 1.84')
    // Reduced, not raw: the markup and the script body must not be what the model reads.
    expect(fetchText).not.toContain('<html')
    expect(fetchText).not.toContain('<script')
    expect(fetchText).not.toContain('window.stolen')
    const fetchRow = await openLastToolRow(page)
    console.log(`[builtin-tool] fetch row: ${fetchRow.row} / ${fetchRow.details.slice(0, 200)}`)
    expect(fetchRow.row).toContain('fetch')
    expect(fetchRow.row).not.toContain('Failed')
    expect(fetchRow.details).toContain(FETCH_BANNER)

    // --- turn 11: verify runs the check the workspace declares ----------------------------------------
    //
    // Before this unit the production turn never passed a check command, so `verify` always answered
    // "not configured" — the tool existed but could not run. The declaration below is the workspace's own
    // (`.purescience/verify.json`), and the diagnostic line it prints exists nowhere else in the run.
    await mkdir(join(sessionCwd, '.purescience'), { recursive: true })
    await writeFile(
      join(sessionCwd, '.purescience', 'verify.json'),
      `${JSON.stringify({ command: VERIFY_COMMAND }, null, 2)}\n`,
      'utf8'
    )
    await send(PROMPT_VERIFY, FINAL_VERIFIED, 10)
    const afterVerify = toolTurns(probe.requests())
    const verifyText = toolResultText(afterVerify, 'call-verify-1')
    console.log(`[builtin-tool] verify result to the model: ${JSON.stringify(verifyText)}`)
    expect(verifyText).toContain(`verify: ${VERIFY_COMMAND} — exit 1`)
    // Real execution, not a canned sentence: the checker's own line was parsed into `path:line message`.
    expect(verifyText).toContain('src/a.ts:12 Type x is not assignable')
    const verifyRow = await openLastToolRow(page)
    console.log(`[builtin-tool] verify row: ${verifyRow.row} / ${verifyRow.details.slice(0, 200)}`)
    expect(verifyRow.row).toContain('verify')
    expect(verifyRow.row).not.toContain('Failed')
    expect(verifyRow.details).toContain('src/a.ts:12')
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
    await new Promise<void>((resolve) => pageServer.server.close(() => resolve()))
  }
})
