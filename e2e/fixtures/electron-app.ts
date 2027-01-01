import { test as base } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { terminateProcessTree } from '../../src/main/process-tree'
import {
  appProcessLogPath,
  launchHeader,
  openWindowOrNameFailure,
  readTailLines,
  type LaunchLogIdentity
} from './app-process-log'
import { RendererFailureGate } from './renderer-failure-gate'
import { resolveWindowBudgetMs } from './launch-budget'
import { seedPureBioRuntime } from './purebio-runtime-seed'

const APP_ROOT = resolve(process.cwd())
const FAKE_AGENT_PATH = resolve(APP_ROOT, 'e2e', 'fixtures', 'fake-opencode.mjs')
const FAKE_CLAUDE_ACP_PATH = resolve(APP_ROOT, 'e2e', 'fixtures', 'fake-claude-agent-acp.mjs')
const FAKE_REMOTEIT_PATH = resolve(APP_ROOT, 'e2e', 'fixtures', 'fake-remoteit.cjs')
// The app's own stdout/stderr, kept OUTSIDE the per-test root: a start-up death used to leave nothing but
// a "Starting PureScience…" snapshot, because this output was dropped and the isolated root is removed
// during teardown. It is written twice: to a per-launch file (the authoritative evidence — a relaunch can no
// longer truncate the log of the launch that failed) and to the single stable path this run's logs used to
// live at, so the familiar file keeps meaning "the newest launch".
const TEST_RESULTS_ROOT = resolve(APP_ROOT, 'test-results')
const APP_PROCESS_LOG_PATH = resolve(TEST_RESULTS_ROOT, 'app-process.log')

const FAKE_PROVIDER_NAME = 'Electron E2E provider'

const electronLaunchTarget = (
  userDataRoot: string,
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): { args: string[]; executablePath?: string } => {
  const executablePath = environment.PURESCIENCE_E2E_EXECUTABLE
  // Preload modules the specs opt into for the MAIN process (a `-r` on Electron's own argv, the same
  // mechanism Playwright uses for its loader). NODE_OPTIONS cannot be used for this: Playwright deletes
  // NODE_OPTIONS from the child environment before spawning Electron (coreBundle: `delete
  // env.NODE_OPTIONS`), measured 2026-12-27 — PS_OFFLINE_SIM_LOG reached the main process while
  // NODE_OPTIONS was gone and the preload never ran. Delimiter-separated so one spec can load several.
  const mainRequires = (environment.PURESCIENCE_E2E_MAIN_REQUIRE ?? '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((target) => ['-r', target])
  return {
    args: [
      // Force English so selectors stay deterministic regardless of the host OS locale
      // (the app's "follow system" language default would otherwise localize the UI on
      // zh-CN developers' machines and every non-English CI runner).
      '--lang=en-US',
      `--user-data-dir=${userDataRoot}`,
      ...(platform === 'linux' ? ['--password-store=basic'] : []),
      ...mainRequires,
      ...(executablePath ? [] : [APP_ROOT])
    ],
    ...(executablePath ? { executablePath } : {})
  }
}

type LaunchRoots = {
  fakeAgentBinRoot: string
  fakeRemoteItRoot: string
  fakeRemoteItState: string
  storageRoot: string
  userDataRoot: string
}

type ShortcutModifier = 'alt' | 'control' | 'meta' | 'shift'

type ElectronCleanupTarget = {
  close: () => Promise<void>
  forceClose: () => Promise<void>
}

type ElectronCleanupOptions = {
  forcedTimeoutMs: number
  gracefulTimeoutMs: number
}

const settlesWithin = async (promise: Promise<void>, timeoutMs: number): Promise<boolean> =>
  new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    promise.then(
      () => {
        clearTimeout(timer)
        resolve(true)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })

// The app's process handle sits behind Playwright's in-process dispatcher. Once the application's dispatcher
// is disposed (the window is closed) asking for it again throws `Cannot read properties of undefined
// (reading '_object')` deep inside Playwright — seen as an intermittent fixture teardown failure under load.
// A handle that cannot be read means there is no tree left to reap (a graceful close took it down); a handle
// that can be read must still be reaped for real.
const reapElectronTree = async (application: ElectronApplication): Promise<void> => {
  let child: ReturnType<ElectronApplication['process']> | undefined
  try {
    child = application.process()
  } catch {
    return
  }
  if (!child) return
  const result = await terminateProcessTree(child)
  if (!result.reaped) throw new Error('Electron E2E forced close did not reap the process tree.')
}

const closeElectronApplicationForCleanup = async (
  target: ElectronCleanupTarget,
  { gracefulTimeoutMs, forcedTimeoutMs }: ElectronCleanupOptions
): Promise<void> => {
  const forceCloseWithinBudget = async (): Promise<void> => {
    if (await settlesWithin(target.forceClose(), forcedTimeoutMs)) return
    throw new Error(`Electron E2E forced close did not finish within ${forcedTimeoutMs}ms.`)
  }

  let closeError: unknown
  const closing = target.close().catch((error: unknown) => {
    closeError = error
  })
  if (await settlesWithin(closing, gracefulTimeoutMs)) {
    if (closeError === undefined) return
    await forceCloseWithinBudget()
    throw closeError
  }

  await forceCloseWithinBudget()
  if (closeError !== undefined) throw closeError
}

type ElectronApp = {
  readonly page: Page
  /**
   * The storage root the launched app was given. A spec that has to hash a MANAGED file on disk (the
   * annotation export's byte-level assertion is exactly that) reads it here rather than guessing at a
   * container path.
   */
  readonly storageRoot: string
  /**
   * The captured stdout/stderr file of this harness's most recent launch — the only place a spec can read
   * a log line that belongs to *this* instance. `~/Library/Logs/…/main.log` is shared with whatever else is
   * running on the machine, so an assertion made against it can be satisfied by another process's line.
   * Undefined only before the first launch.
   */
  readonly currentLaunchLogPath: string | undefined
  /**
   * Removes OS focus from every window and reads the result back. Only the main process can change native
   * focus, and the task-notification service suppresses delivery while a window is focused, so a spec
   * observing a banner has to ask for this explicitly — and reads `true` only when the blur really took.
   */
  blurMainWindow: () => Promise<boolean>
  completeOnboarding: () => Promise<Page>
  configureFakeAgent: () => Promise<Page>
  createTestDirectory: (name: string) => Promise<string>
  enableFakeRemoteIt: () => Promise<Page>
  findOverlayIsVisible: () => Promise<boolean>
  launchSecondInstance: () => Promise<Page>
  mainWindowState: () => Promise<{ minimized: boolean; visible: boolean }>
  /**
   * Resizes the main window. The pane widths every preview is laid out from follow the window, and no
   * renderer surface can resize its own window, so a spec that has to reproduce a narrow preview pane
   * (the app's own minimum width is 1100) asks the window directly. Sizes below the window's minimum are
   * clamped by the OS, which is the point: the requested size is what a reader can actually reach.
   *
   * `belowMinimum` lowers the window's own minimum first, so a spec can lay the window out narrower than
   * any size a reader can drag it to — a size the app itself never produces — and prove its geometry is
   * read back from the pane instead of assumed from the window this machine happens to give. Every size a
   * reader can reach is at or above the app's minimum.
   */
  setMainWindowSize: (
    size: { width: number; height: number },
    options?: { belowMinimum?: boolean }
  ) => Promise<void>
  pressMainWindowShortcut: (key: string, modifiers: ShortcutModifier[]) => Promise<void>
  /** Reads the OS clipboard from the main process: the window denies Chromium clipboard access. */
  readClipboardText: () => Promise<string>
  /**
   * Replaces the native save dialog in the main process. No test can operate a native dialog, so this is the
   * one seam a save-to-file flow needs; everything downstream (IPC, the work itself, the write) stays real.
   * Pass null to simulate the user cancelling.
   */
  stubSaveDialog: (filePath: string | null) => Promise<void>
  /**
   * Replaces the native folder picker (`storage:pick-directory`). Same seam as ``stubSaveDialog``: the
   * window's button, the IPC channel, the main-process listing and the check all stay real. Pass null to
   * simulate the person cancelling.
   */
  stubOpenDirectory: (directoryPath: string | null) => Promise<void>
  /**
   * The options the stubbed dialog was last handed — `defaultPath` is the file name the APP itself asked
   * for, which the stub would otherwise swallow.
   */
  lastSaveDialogOptions: () => Promise<{ defaultPath?: string } | null>
  /**
   * Serves a release manifest for the app's own `version.json` request. The update check runs in the MAIN
   * process through Electron's `net.fetch`, so no page-level route can intercept it; replacing that one
   * call is the smallest seam that keeps everything downstream real (real UpdateService, real status
   * broadcast, real update store, real dialog). Every other request is passed through untouched.
   *
   * `artifacts` additionally serves installer bytes for a request whose pathname ends with `fileName`, so
   * a spec can drive the real download → digest check → ready transition with no network round trip. The
   * app still hashes what it received against the manifest's sha256: a wrong digest here is a failed
   * download in the product, which is what makes a `ready` assertion mean something.
   */
  stubUpdateManifest: (
    manifest: unknown,
    artifacts?: ReadonlyArray<{ fileName: string; base64: string }>,
    /**
     * A transport failure for the artifact request, in the shape Chromium produces (`net::ERR_*` inside
     * the message). The manifest is still served, so the app reaches `available` and the download is the
     * thing that fails — which is the state whose copy a spec needs on screen.
     */
    failure?: { artifactError?: string }
  ) => Promise<void>
  requestMainWindowClose: () => Promise<void>
  /**
   * Quits the app the way its own tray/menu Quit does (`app.quit()`). Deliberately NOT
   * `requestMainWindowClose`: on macOS a window close classifies as 'hide' (minimize to tray) — see
   * windows.ts — so it never reaches the quit path a spec asserting quit behavior needs.
   */
  requestQuit: () => Promise<void>
  restart: () => Promise<Page>
}

const launchEnvironment = (
  storageRoot: string,
  fakeAgentBinRoot?: string,
  inheritedEnvironment: NodeJS.ProcessEnv = process.env,
  fakeRemoteItRoot?: string
): Record<string, string> => {
  const environment: Record<string, string> = {}

  for (const [key, value] of Object.entries(inheritedEnvironment)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') environment[key] = value
  }

  environment.PURESCIENCE_STORAGE_ROOT = storageRoot
  // The notebook's memory admission reads the host, so a lane must not turn red — or green — because the
  // runner happens to be short of memory: the P0 lane's own user runs (the pane's terminal, a cell
  // rerun) would meet a confirmation dialog instead of the surface they assert, and Windows runners do
  // report low free memory under load. Pinned with the product's own named seam; the spec that reads
  // the refusal sets `warn` itself (it is inherited and wins over this default), and the platform
  // readers are covered by injected readings in `src/main/notebook/memory-pressure.test.ts`.
  if (environment.PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE === undefined) {
    environment.PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE = 'normal'
  }
  // The data root is derived from the E2E root, not from the config root: without this a development run
  // derives its data root from HOME, so a certification spec reads and writes the developer's real
  // ~/PureScience-DEV and can fail on one machine while passing on CI. Set it for every run.
  environment.PURESCIENCE_E2E_STORAGE_ROOT = storageRoot
  // Claude Code's ACP entry lives inside node_modules rather than on PATH or under the storage root.
  // Opt-in (PURESCIENCE_E2E_FAKE_CLAUDE=1): the app is pointed at the fixture server instead (the
  // launcher writes a `claude` stub for detection too), so the window still drives the real backend
  // resolution and ACP runtime against a real ACP server.
  if (environment.PURESCIENCE_E2E_FAKE_CLAUDE === '1') {
    environment.PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY = FAKE_CLAUDE_ACP_PATH
  }
  // Where the fake agent writes its own transcript (what it was asked, what it answered). Inside the run's
  // test-results directory so CI's failure artifact carries it: a packaged-app stall is currently
  // indistinguishable between "the prompt never arrived" and "the answer never came back".
  environment.PURESCIENCE_E2E_AGENT_LOG = join(TEST_RESULTS_ROOT, 'fake-agent.log')
  if (fakeRemoteItRoot) {
    environment.PURESCIENCE_FAKE_REMOTEIT_STATE = join(storageRoot, 'fake-remoteit-state.json')
    environment.PURESCIENCE_REMOTEIT_BIN = process.execPath
  }
  if (fakeAgentBinRoot) {
    const inheritedPath = Object.entries(environment).find(
      ([key]) => key.toLowerCase() === 'path'
    )?.[1]
    for (const key of Object.keys(environment)) {
      if (key.toLowerCase() === 'path') delete environment[key]
    }
    // The suite-wide opencode override exists so a spec never depends on which runtime the machine
    // happens to have installed. Specs that switch frameworks through Settings need the stored
    // selection to win instead — they opt out with PURESCIENCE_E2E_FRAMEWORK_OVERRIDE=0.
    if (environment.PURESCIENCE_E2E_FRAMEWORK_OVERRIDE !== '0') {
      environment.PURESCIENCE_AGENT_FRAMEWORK = 'opencode'
    }
    environment.PATH = `${fakeAgentBinRoot}${delimiter}${inheritedPath ?? ''}`
  }
  return environment
}

const launchPureScience = async (
  { storageRoot, userDataRoot, fakeAgentBinRoot }: LaunchRoots,
  fakeAgentEnabled: boolean,
  fakeRemoteItEnabled: boolean,
  fakeRemoteItRoot: string,
  log: { path: string; identity: LaunchLogIdentity }
): Promise<ElectronApplication> => {
  const application = await electron.launch({
    ...electronLaunchTarget(userDataRoot),
    cwd: fakeRemoteItEnabled ? fakeRemoteItRoot : APP_ROOT,
    env: launchEnvironment(
      storageRoot,
      fakeAgentEnabled ? fakeAgentBinRoot : undefined,
      process.env,
      fakeRemoteItEnabled ? fakeRemoteItRoot : undefined
    )
  })

  try {
    await mkdir(dirname(log.path), { recursive: true })
    const stream = application.process()
    // The header goes in first so a log self-identifies: which launch, which roots, which pid. Two files
    // per launch (see the constants above) — the per-launch one is the evidence, the stable one is the habit.
    const header = launchHeader({
      identity: log.identity,
      pid: stream.pid,
      startedAt: new Date(),
      userDataRoot,
      storageRoot
    })
    const perLaunch = createWriteStream(log.path, { flags: 'w' })
    const latest = createWriteStream(APP_PROCESS_LOG_PATH, { flags: 'w' })
    perLaunch.write(header)
    latest.write(header)
    const forward = (chunk: Buffer): void => {
      perLaunch.write(chunk)
      latest.write(chunk)
    }
    stream.stdout?.on('data', forward)
    stream.stderr?.on('data', forward)
    stream.on('exit', () => {
      perLaunch.end()
      latest.end()
    })
  } catch {
    // Losing the log must never break a launch; the run's own assertions are the contract here.
  }

  if (process.platform === 'linux') {
    await application.evaluate(({ safeStorage }) => {
      safeStorage.setUsePlainTextEncryption(true)
    })
  }

  return application
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

const writeFakeAgentLauncher = async (binRoot: string): Promise<void> => {
  await mkdir(binRoot, { recursive: true })
  // A spec that switches between external backends needs more than one fake binary to exist on PATH.
  // Opt-in (default stays opencode-only) so every existing spec sees the same environment it did
  // before and codebuddy detection never changes an unrelated run's settings snapshot.
  const commands = [
    'opencode',
    ...(process.env.PURESCIENCE_E2E_FAKE_CODEBUDDY === '1' ? ['codebuddy'] : [])
  ]

  if (process.platform === 'win32') {
    for (const command of commands) {
      await writeFile(
        join(binRoot, `${command}.cmd`),
        `@echo off\r\n"${process.execPath}" "${FAKE_AGENT_PATH}" %*\r\n`,
        'utf8'
      )
    }
    return
  }

  for (const command of commands) {
    const launcher = join(binRoot, command)
    await writeFile(
      launcher,
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(FAKE_AGENT_PATH)} "$@"\n`,
      'utf8'
    )
    await chmod(launcher, 0o755)
  }

  // Claude Code's ACP entry is a packaged module, not a PATH binary: the seam in agent-process.ts
  // swaps the entry for the fixture server (see FAKE_CLAUDE_ACP_PATH). Detection still probes a
  // `claude` binary on PATH for its version, so opt-in (PURESCIENCE_E2E_FAKE_CLAUDE=1) writes a stub
  // that answers `--version` and nothing else.
  if (process.env.PURESCIENCE_E2E_FAKE_CLAUDE === '1') {
    const claude = join(binRoot, 'claude')
    await writeFile(
      claude,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.0 (Claude Code)"; exit 0; fi\nexit 1\n',
      'utf8'
    )
    await chmod(claude, 0o755)
  }
}

// The app-managed Codex runtime is a pair under <storageRoot>/codex-managed: a JS adapter entry the
// app spawns itself and a native Codex binary it pins through CODEX_PATH. Neither is a binary on
// PATH, so a fake binary elsewhere cannot stand in. Opt-in (PURESCIENCE_E2E_FAKE_CODEX=1): both
// halves are written into the spec's own storage root, and the adapter entry hands over to the same
// ACP fixture in its codex role (see fake-opencode.mjs) so the app talks to a real ACP server.
const CODEX_PLATFORM_TARGETS: Record<string, string> = {
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc'
}

const writeFakeManagedCodexPair = async (storageRoot: string): Promise<void> => {
  const root = join(storageRoot, 'codex-managed')
  const adapterEntry = join(root, 'adapter', 'dist', 'index.js')
  await mkdir(dirname(adapterEntry), { recursive: true })
  // A package.json one level up makes the adapter entry an ES module, which is what the real
  // managed adapter is: the app's pinned patches rewrite the two stand-in functions below, and the
  // model-catalog replacement is only valid module syntax in ESM (`import.meta.url`).
  await writeFile(join(root, 'package.json'), '{"type":"module"}\n', 'utf8')
  // The app re-applies four pinned source patches to every managed adapter before spawning and
  // throws when the anchors are absent (managed-codex.ts). The two anchors that do not tolerate a
  // tiny stand-in adapter are carried here, inert until patched — the same shape
  // managed-codex.test.ts uses for its stand-in adapter. After patching they parse and are never
  // called: the wrapper below hands over to the shared ACP fixture in its codex role.
  const pinnedStandIns = [
    'function buildPromptItems(prompt) {',
    '  return prompt.map((block) => {',
    '    switch (block.type) {',
    '      case "text":',
    '        return { type: "text", text: block.text, text_elements: [] };',
    '      default:',
    '        return null;',
    '    }',
    '  }).filter((block) => block !== null);',
    '}',
    '',
    'function startCodexConnection(codexPath, env) {',
    '  const spawnEnv = env ?? process.env;',
    '  let codex;',
    '  if (codexPath) {',
    '    codex = process.platform === "win32" ? spawn(`"${codexPath}" app-server`, { shell: true, env: spawnEnv }) : spawn(codexPath, ["app-server"], { env: spawnEnv });',
    '  } else {',
    '    const bundledCodexPath = createRequire(import.meta.url).resolve("@openai/codex/bin/codex.js");',
    '    codex = spawn(process.execPath, [bundledCodexPath, "app-server"], { env: spawnEnv });',
    '  }',
    '  return codex;',
    '}'
  ].join('\n')
  await writeFile(
    adapterEntry,
    [
      "process.env['PURESCIENCE_E2E_FAKE_AGENT_ROLE'] = 'codex'",
      `await import(${JSON.stringify(pathToFileURL(FAKE_AGENT_PATH).href)})`,
      '',
      pinnedStandIns,
      ''
    ].join('\n'),
    'utf8'
  )
  if (process.platform !== 'win32') await chmod(adapterEntry, 0o755)

  const target = CODEX_PLATFORM_TARGETS[`${process.platform}-${process.arch}`]
  if (!target) throw new Error(`No fake Codex target for ${process.platform}-${process.arch}.`)
  const nativePath = join(
    root,
    'codex',
    'vendor',
    target,
    'bin',
    process.platform === 'win32' ? 'codex.exe' : 'codex'
  )
  await mkdir(dirname(nativePath), { recursive: true })
  if (process.platform === 'win32') {
    await writeFile(nativePath, '@echo off\r\necho codex-cli 0.144.6\r\n', 'utf8')
  } else {
    await writeFile(nativePath, '#!/bin/sh\necho "codex-cli 0.144.6"\n', 'utf8')
    await chmod(nativePath, 0o755)
  }
}

const writeFakeRemoteItCommands = async (root: string): Promise<void> => {
  await mkdir(root, { recursive: true })
  const source = `require(${JSON.stringify(FAKE_REMOTEIT_PATH)})\n`
  await Promise.all(
    ['exec-gql', 'service', 'status', 'version'].map((command) =>
      writeFile(join(root, command), source, 'utf8')
    )
  )
}

const makeTreeWritable = async (root: string): Promise<void> => {
  await chmod(root, 0o700).catch(() => undefined)
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])

  await Promise.all(
    entries.map(async (entry) => {
      const path = join(root, entry.name)
      if (entry.isDirectory()) await makeTreeWritable(path)
      else if (!entry.isSymbolicLink()) await chmod(path, 0o600).catch(() => undefined)
    })
  )
}

const openMainWindow = async (
  application: ElectronApplication,
  rendererFailures: RendererFailureGate,
  logPath: string,
  remainingBudgetMs: () => number
): Promise<Page> => {
  const ready = async (window: unknown): Promise<Page> => {
    const page = window as Page
    await rendererFailures.observe(page)
    await page.waitForLoadState('domcontentloaded')
    return page
  }

  const child = application.process()
  const exited: Promise<{ code: number | null; signal: string | null }> = new Promise((resolve) => {
    // `exit` may already have fired between the launch resolving and this listener attaching, hence the
    // immediate check. A dead process is a fact to report, never a rejection of its own.
    if (child.exitCode !== null || child.signalCode !== null)
      resolve({ code: child.exitCode, signal: child.signalCode })
    else child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  // A packaged bundle that macOS has never seen is scanned before its first window paints; on this machine
  // that took 51.8 s (`install-lifecycle` totalPhaseMs) and Playwright's 30 s default expired first, which
  // reports "never opened a window" for an app that is merely cold. The default stays 30 s so a real hang
  // is still a hang; a reproduction can raise it with PURESCIENCE_E2E_WINDOW_TIMEOUT_MS.
  // The packaged lane gets 180 s by default: a bundle macOS has never scanned takes ~50 s to paint its first
  // window on a cold machine (`install-lifecycle totalPhaseMs=51790`), and on a loaded CI runner the gallery
  // spec measured `firstWindow: Timeout 90000ms exceeded` — 90 s was not enough while 125 specs shared the
  // host. A 30 s wait reported "the app never opened a window" for a bundle that was merely being scanned. The dev lane keeps 30 s, so a real
  // hang is still a hang; both can be overridden.
  //
  // Whatever that number is, it is only a request: Playwright's per-test timeout (120 s) kills the worker
  // first, so a longer request could never reach the named failure below. v2.33.9's P0 showed exactly that
  // shape (`Test timeout of 120000ms exceeded while setting up "app"`, references-page-selection on its
  // first attempt, retry passed) — the report had no launch log and no process state. The request is
  // therefore clamped to what is left of the test's budget, and a clamp is printed: a reader must be able
  // to tell "we waited our budget" from "the runner cut us off".
  const packagedLane = Boolean(process.env.PURESCIENCE_E2E_EXECUTABLE)
  const configuredWindowTimeoutMs = Number(
    process.env.PURESCIENCE_E2E_WINDOW_TIMEOUT_MS ?? (packagedLane ? 180_000 : 30_000)
  )
  const windowTimeoutMs = resolveWindowBudgetMs({
    configuredMs: configuredWindowTimeoutMs,
    remainingMs: remainingBudgetMs()
  })
  if (windowTimeoutMs < configuredWindowTimeoutMs) {
    console.log(
      `[e2e] first-window budget: ${String(configuredWindowTimeoutMs)}ms requested, ` +
        `${String(windowTimeoutMs)}ms left before the test's own deadline — waiting the smaller one`
    )
  }
  const page = await openWindowOrNameFailure({
    firstWindow: () => application.firstWindow({ timeout: windowTimeoutMs }),
    // The reading that says whether a timeout meant "the app opened a window nobody heard about" or "no
    // window at all": Playwright's own view, which `firstWindow()` consults before it starts waiting.
    windows: () => application.windows(),
    exited,
    logPath,
    readTail: () => readTailLines(logPath, 20),
    open: ready
  })
  return page as Page
}

class ElectronAppHarness implements ElectronApp {
  private application: ElectronApplication | undefined
  private currentPage: Page | undefined
  private fakeAgentEnabled = false
  private fakeRemoteItEnabled = false
  private readonly rendererFailures = new RendererFailureGate()
  /** 1-based launch ordinal for this harness: a restart is launch #2, and its log keeps its own file. */
  private launchCount = 0
  private lastLaunchLogPath: string | undefined

  private constructor(
    private readonly testRoot: string,
    private readonly roots: LaunchRoots,
    private readonly evidence: {
      testTitle: string
      retry: number
      /** Milliseconds left before the test's own Playwright timeout; `Infinity` when there is none. */
      remainingBudgetMs: () => number
    }
  ) {}

  static async create(evidence?: {
    testTitle: string
    retry: number
    remainingBudgetMs: () => number
  }): Promise<ElectronAppHarness> {
    // Windows keeps two budgets in view here: MAX_PATH for every nested file the app creates, and the app's
    // own up-front refusal to move data to a root that leaves no room under it. The runner's TEMP is
    // `C:\Users\RUNNER~1\AppData\Local\Temp`, so a long instance name plus `\storage\PureScience` plus a
    // target folder name is enough to make a legal move dialog render "path is too long for Windows" and a
    // disabled Continue (measured on run 44891067647: storage-migration's stale-evidence case). Keep the
    // instance root short on Windows so the specs measure the product, not the runner's temp path.
    const testRoot = await mkdtemp(
      join(tmpdir(), process.platform === 'win32' ? 'ps-e2e-' : 'purescience-electron-e2e-')
    )
    const harness = new ElectronAppHarness(
      testRoot,
      {
        fakeAgentBinRoot: join(testRoot, 'fake-agent-bin'),
        fakeRemoteItRoot: join(testRoot, 'fake-remoteit'),
        fakeRemoteItState: join(testRoot, 'storage', 'fake-remoteit-state.json'),
        storageRoot: join(testRoot, 'storage'),
        userDataRoot: join(testRoot, 'electron-profile')
      },
      evidence ?? { testTitle: '', retry: 0, remainingBudgetMs: () => Number.POSITIVE_INFINITY }
    )
    try {
      await mkdir(harness.roots.storageRoot, { recursive: true })
      await writeFile(harness.roots.fakeRemoteItState, JSON.stringify({ services: [] }), 'utf8')
      await writeFakeAgentLauncher(harness.roots.fakeAgentBinRoot)
      if (process.env.PURESCIENCE_E2E_FAKE_CODEX === '1') {
        await writeFakeManagedCodexPair(harness.roots.storageRoot)
      }
      await writeFakeRemoteItCommands(harness.roots.fakeRemoteItRoot)
      // The PureBio-agent runtime is a downloaded component; seed the bundle built for this run so the
      // app starts from the "runtime installed" state (opt out with PURESCIENCE_E2E_NO_PUREBIO_RUNTIME=1).
      await seedPureBioRuntime(
        harness.roots.storageRoot,
        Boolean(process.env.PURESCIENCE_E2E_EXECUTABLE)
      )
      await harness.launch()
      return harness
    } catch (error) {
      await harness.dispose().catch(() => undefined)
      throw error
    }
  }

  get page(): Page {
    if (!this.currentPage) throw new Error('Electron application is not running.')
    return this.currentPage
  }

  get storageRoot(): string {
    return this.roots.storageRoot
  }

  async completeOnboarding(): Promise<Page> {
    await this.page.evaluate(async () => {
      const bridge = globalThis as unknown as {
        api: { settings: { markOnboardingComplete: () => Promise<unknown> } }
      }
      await bridge.api.settings.markOnboardingComplete()
    })
    await this.page.reload({ waitUntil: 'domcontentloaded' })
    return this.page
  }

  async configureFakeAgent(): Promise<Page> {
    await this.page.evaluate(async (providerName) => {
      const bridge = globalThis as unknown as {
        api: {
          settings: {
            setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
            setAgentFramework: (request: { id: 'opencode' }) => Promise<unknown>
            upsertProvider: (request: {
              apiEndpoints: ['openai']
              baseUrl: string
              key: string
              model: string
              name: string
              type: 'custom'
            }) => Promise<{ providers: Array<{ id: string; name: string }> }>
          }
        }
      }
      const snapshot = await bridge.api.settings.upsertProvider({
        type: 'custom',
        name: providerName,
        apiEndpoints: ['openai'],
        baseUrl: 'http://127.0.0.1:9/v1',
        model: 'e2e-model',
        key: 'e2e-key'
      })
      const provider = snapshot.providers.find((item) => item.name === providerName)
      if (!provider) throw new Error('The E2E provider was not persisted.')

      await bridge.api.settings.setActiveProvider({ id: provider.id, model: 'e2e-model' })
      await bridge.api.settings.setAgentFramework({ id: 'opencode' })
    }, FAKE_PROVIDER_NAME)

    this.fakeAgentEnabled = true
    return this.restart()
  }

  async createTestDirectory(name: string): Promise<string> {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error(`Invalid E2E directory name: ${name}`)
    const path = join(this.testRoot, name)
    await mkdir(path, { recursive: true })
    return path
  }

  async enableFakeRemoteIt(): Promise<Page> {
    this.fakeRemoteItEnabled = true
    return this.restart()
  }

  async findOverlayIsVisible(): Promise<boolean> {
    return this.runningApplication.evaluate(({ BrowserWindow }) => {
      const mainWindow = BrowserWindow.getAllWindows()[0]
      if (!mainWindow) return false

      return mainWindow.contentView.children.some((view) => {
        const bounds = view.getBounds()
        return bounds.width > 0 && bounds.height > 0
      })
    })
  }

  async mainWindowState(): Promise<{ minimized: boolean; visible: boolean }> {
    return this.runningApplication.evaluate(({ BrowserWindow }) => {
      const mainWindow = BrowserWindow.getAllWindows()[0]
      if (!mainWindow) throw new Error('PureScience main window was not found.')

      return { minimized: mainWindow.isMinimized(), visible: mainWindow.isVisible() }
    })
  }

  async setMainWindowSize(
    size: { width: number; height: number },
    options: { belowMinimum?: boolean } = {}
  ): Promise<void> {
    await this.runningApplication.evaluate(
      async ({ BrowserWindow }, next) => {
        const mainWindow = BrowserWindow.getAllWindows()[0]
        if (!mainWindow) throw new Error('PureScience main window was not found.')

        // A window narrower than the app's own minimum is a size no reader can reach; it is only ever
        // asked for to prove a spec reads the layout back instead of assuming one, so the minimum is
        // lowered for the lifetime of this window (disposed with the app) and nothing else changes.
        if (next.belowMinimum) mainWindow.setMinimumSize(400, 400)

        // Read the width back before anything measures the layout: a width below the window's own minimum
        // is clamped by the OS, and a spec that laid out a size it did not get would assert on nothing.
        // The height is the display's to clamp (a taller request is cut to the work area), and no pane
        // width depends on it. Measured on the macOS runner (v3.2.8 release run 53074345721 and nightly
        // 53088271966): with the app's minimum at 1100px, setSize(1024) still reported 1100 after three
        // seconds even though setMinimumSize(0, 0) had been called first, so Electron did not honour the
        // lowering — windows.ts now admits 1024 itself and the read-back below stays as the guard, polled
        // because the window server applies a resize asynchronously.
        mainWindow.setSize(next.width, next.height)
        let width = mainWindow.getSize()[0]
        const deadline = Date.now() + 3000
        while (width !== next.width && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50))
          width = mainWindow.getSize()[0]
        }
        if (width !== next.width) {
          throw new Error(
            `The main window is ${width}px wide instead of the requested ${next.width}px.`
          )
        }
      },
      { width: size.width, height: size.height, belowMinimum: options.belowMinimum === true }
    )
  }

  /**
   * Takes OS focus away from every app window and reads the result back.
   *
   * The task-notification service suppresses a banner while any window is focused (the reader is
   * already looking at the app), so a spec that wants to observe delivery has to make the window
   * unfocused first. It cannot be done from the renderer: Electron reports *native* window focus, which
   * only the main process can change. Returning whether it actually took effect keeps the seam from
   * becoming a no-op a spec would read as "the banner was suppressed for another reason".
   */
  async blurMainWindow(): Promise<boolean> {
    return this.runningApplication.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.blur()

      return BrowserWindow.getAllWindows().every((window) => !window.isFocused())
    })
  }

  async launchSecondInstance(): Promise<Page> {
    const { appPath, executable } = await this.runningApplication.evaluate(({ app }) => ({
      appPath: app.getAppPath(),
      executable: process.execPath
    }))
    await new Promise<void>((resolveLaunch, rejectLaunch) => {
      const child = spawn(
        executable,
        [
          `--user-data-dir=${this.roots.userDataRoot}`,
          ...(process.env.PURESCIENCE_E2E_EXECUTABLE ? [] : [appPath])
        ],
        {
          cwd: APP_ROOT,
          env: launchEnvironment(
            this.roots.storageRoot,
            this.fakeAgentEnabled ? this.roots.fakeAgentBinRoot : undefined,
            process.env,
            this.fakeRemoteItEnabled ? this.roots.fakeRemoteItRoot : undefined
          ),
          stdio: 'ignore'
        }
      )
      child.once('error', rejectLaunch)
      child.once('exit', (code, signal) => {
        if (code === 0) resolveLaunch()
        else rejectLaunch(new Error(`Second Electron instance exited with ${code ?? signal}.`))
      })
    })
    return this.page
  }

  async pressMainWindowShortcut(key: string, modifiers: ShortcutModifier[]): Promise<void> {
    await this.runningApplication.evaluate(
      ({ BrowserWindow }, input) => {
        const mainWindow = BrowserWindow.getAllWindows()[0]
        if (!mainWindow) throw new Error('PureScience main window was not found.')

        mainWindow.webContents.focus()
        mainWindow.webContents.sendInputEvent({
          type: 'keyDown',
          keyCode: input.key,
          modifiers: input.modifiers
        })
        mainWindow.webContents.sendInputEvent({
          type: 'keyUp',
          keyCode: input.key,
          modifiers: input.modifiers
        })
      },
      { key, modifiers }
    )
  }

  async readClipboardText(): Promise<string> {
    return this.runningApplication.evaluate(({ clipboard }) => clipboard.readText())
  }

  async stubSaveDialog(filePath: string | null): Promise<void> {
    await this.runningApplication.evaluate(({ dialog }, path) => {
      // The two call shapes the app uses (with and without a parent window) both land here, and the
      // options are kept so a test can read the file name the APP proposed (`defaultPath`).
      dialog.showSaveDialog = async (
        windowOrOptions: unknown,
        maybeOptions?: unknown
      ): Promise<{ canceled: boolean; filePath: string }> => {
        const options = (maybeOptions ?? windowOrOptions) as { defaultPath?: string } | undefined
        ;(globalThis as { __psLastSaveDialogOptions?: unknown }).__psLastSaveDialogOptions = options
        return { canceled: path === null, filePath: path ?? '' }
      }
    }, filePath)
  }

  async stubOpenDirectory(directoryPath: string | null): Promise<void> {
    await this.runningApplication.evaluate(({ dialog }, path) => {
      // Both call shapes the app uses (options only, or parent window + options) land here.
      dialog.showOpenDialog = async (
        windowOrOptions: unknown,
        maybeOptions?: unknown
      ): Promise<{ canceled: boolean; filePaths: string[] }> => {
        const options = (maybeOptions ?? windowOrOptions) as { properties?: string[] } | undefined
        ;(globalThis as { __psLastOpenDialogOptions?: unknown }).__psLastOpenDialogOptions = options
        return { canceled: path === null, filePaths: path === null ? [] : [path] }
      }
    }, directoryPath)
  }

  async lastSaveDialogOptions(): Promise<{ defaultPath?: string } | null> {
    return this.runningApplication.evaluate(
      () =>
        (globalThis as { __psLastSaveDialogOptions?: { defaultPath?: string } })
          .__psLastSaveDialogOptions ?? null
    )
  }

  async stubUpdateManifest(
    manifest: unknown,
    artifacts: ReadonlyArray<{ fileName: string; base64: string }> = [],
    // A transport failure for the artifact request, in the shape Chromium produces (`net::ERR_*` inside
    // the message). The manifest is still served, so the app reaches `available` and the download is the
    // thing that fails — which is the state whose copy this fixture exists to put on screen.
    failure: { artifactError?: string } = {}
  ): Promise<void> {
    await this.runningApplication.evaluate(
      ({ net }, payload) => {
        const originalFetch = net.fetch.bind(net)
        const body = JSON.stringify(payload.manifest)
        const files = new Map<string, ArrayBuffer>(
          payload.artifacts.map((artifact) => [
            artifact.fileName,
            Uint8Array.from(Buffer.from(artifact.base64, 'base64')).buffer as ArrayBuffer
          ])
        )
        const artifactError = payload.failure.artifactError
        // Read at call time by the app's fetch wrapper, so replacing the property is enough — no module
        // is reloaded and every other request keeps going to the real network stack.
        net.fetch = ((input: unknown, init?: unknown) => {
          const url =
            typeof input === 'string'
              ? input
              : String((input as { url?: unknown } | null)?.url ?? '')
          const path = url.split('?')[0]
          if (path.endsWith('/version.json')) {
            return Promise.resolve(
              new Response(body, {
                status: 200,
                headers: { 'content-type': 'application/json' }
              })
            )
          }
          const bytes = files.get(path.slice(path.lastIndexOf('/') + 1))
          if (bytes && artifactError) {
            return Promise.reject(new Error(artifactError))
          }
          if (bytes) {
            return Promise.resolve(
              new Response(bytes, {
                status: 200,
                headers: {
                  'content-type': 'application/octet-stream',
                  'content-length': String(bytes.byteLength)
                }
              })
            )
          }
          return originalFetch(input as never, init as never)
        }) as unknown as typeof net.fetch
      },
      { manifest, artifacts, failure }
    )
  }

  async requestMainWindowClose(): Promise<void> {
    await this.runningApplication.evaluate(({ BrowserWindow }) => {
      const mainWindow = BrowserWindow.getAllWindows()[0]
      if (!mainWindow) throw new Error('PureScience main window was not found.')
      mainWindow.close()
    })
  }

  /** Quits the app the way its own tray/menu Quit does. See the interface comment for why not `close()`. */
  async requestQuit(): Promise<void> {
    await this.runningApplication.evaluate(({ app }) => {
      app.quit()
    })
  }

  async restart(): Promise<Page> {
    await this.close()
    await this.launch()
    return this.page
  }

  async dispose(): Promise<void> {
    await this.closeForCleanup().catch(() => undefined)
    // A self-relaunched instance outlives the handle Playwright knew about; stop it before touching the tree.
    await terminateStraysForRoot(this.testRoot)
    await makeTreeWritable(this.testRoot)
    // Windows keeps Chromium's own files (`electron-profile\DIPS` is written by the network service) locked
    // for a moment after the process is gone: measured on run 44902338624 the teardown threw
    // `EBUSY … unlink 'DIPS'` and the test was reported as a product failure. The fix has to bound the WHOLE
    // tree, not each file — `maxRetries` retries per entry, so a generous value let a locked profile eat the
    // 5-minute test timeout instead (run 44909343155: `Tearing down "app" exceeded the test timeout`).
    await removeTreeWithDeadline(this.testRoot)
    this.rendererFailures.assertNoFailures()
  }

  private async launch(): Promise<void> {
    const identity: LaunchLogIdentity = {
      index: ++this.launchCount,
      testTitle: this.evidence.testTitle,
      retry: this.evidence.retry
    }
    const logPath = appProcessLogPath(TEST_RESULTS_ROOT, identity)
    this.lastLaunchLogPath = logPath
    this.application = await launchPureScience(
      this.roots,
      this.fakeAgentEnabled,
      this.fakeRemoteItEnabled,
      this.roots.fakeRemoteItRoot,
      { path: logPath, identity }
    )
    this.currentPage = await openMainWindow(
      this.application,
      this.rendererFailures,
      logPath,
      this.evidence.remainingBudgetMs
    )
  }

  /** The file the fixture's closing evidence line points at: this harness's most recent launch. */
  get currentLaunchLogPath(): string | undefined {
    return this.lastLaunchLogPath
  }

  private get runningApplication(): ElectronApplication {
    if (!this.application) throw new Error('Electron application is not running.')
    return this.application
  }

  private async close(): Promise<void> {
    if (!this.application) return

    const application = this.application
    this.application = undefined
    this.currentPage = undefined
    // Bounded like the teardown path, and for a measured reason: an unbounded close hangs when a turn is
    // still in flight (284s observed, then the test timed out), because the app holds its shutdown until
    // that turn settles — and the acceptance for an interrupted turn restarts on purpose while one is open.
    // Graceful if the app can manage it, forced otherwise.
    await closeElectronApplicationForCleanup(
      {
        close: () => application.close(),
        forceClose: async () => {
          await reapElectronTree(application)
        }
      },
      { gracefulTimeoutMs: 10_000, forcedTimeoutMs: 10_000 }
    )
  }

  private async closeForCleanup(): Promise<void> {
    if (!this.application) return

    const application = this.application
    this.application = undefined
    this.currentPage = undefined
    await closeElectronApplicationForCleanup(
      {
        close: () => application.close(),
        forceClose: async () => {
          await reapElectronTree(application)
        }
      },
      { gracefulTimeoutMs: 10_000, forcedTimeoutMs: 10_000 }
    )
  }
}

// The product can relaunch itself (finishing an unfinished data move restarts the app through its own
// launcher), and that new process is not the one Playwright holds. It keeps `storage/purescience.db` open, so
// the teardown used to fail with `EBUSY … purescience.db` even though everything the harness knew about was
// closed (run 44918012666). Kill only processes that mention THIS test's root and look like our app: the
// runner's own command line never carries a test root, so nothing else is touched.
const execFileAsync = promisify(execFile)

const terminateStraysForRoot = async (root: string): Promise<number> => {
  if (process.platform === 'win32') {
    const script =
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${root}*' -and ` +
      `$_.CommandLine -match 'purescience|Electron' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`
    await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script
    ]).catch(() => undefined)
    return 0
  }
  const listing = await execFileAsync('ps', ['-eo', 'pid=,args=']).catch(() => undefined)
  const killed: number[] = []
  for (const line of listing?.stdout.split('\n') ?? []) {
    if (!line.includes(root) || !/purescience|Electron/i.test(line)) continue
    const pid = Number(line.trim().split(/\s+/, 1)[0])
    if (!Number.isInteger(pid) || pid === process.pid) continue
    await execFileAsync('kill', ['-9', String(pid)]).catch(() => undefined)
    killed.push(pid)
  }
  return killed.length
}

// Deleting a Windows temp tree races Chromium's own file handles. Retry the whole tree for a bounded time and
// then say which path is still held, so a teardown red names a lock instead of a 300-second timeout.
const removeTreeWithDeadline = async (root: string, budgetMs = 20_000): Promise<void> => {
  const deadline = Date.now() + budgetMs
  for (;;) {
    try {
      await rm(root, { force: true, recursive: true })
      return
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOTEMPTY')
        throw error
      if (Date.now() >= deadline) {
        const held = (error as { path?: string }).path ?? root
        throw new Error(
          `E2E teardown could not delete ${held} within ${budgetMs}ms (${code}). ` +
            'A process still holds this file; the runtime tree is left in place for inspection.'
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
}

const test = base.extend<{ app: ElectronApp }>({
  // Playwright fixture callbacks require an object pattern even when no base fixture is needed.
  // eslint-disable-next-line no-empty-pattern
  app: async ({}, install, testInfo) => {
    // The launch logs are named after the spec and the attempt, so a log left behind by a failed run says
    // which test produced it (and a retry does not overwrite the first attempt's evidence).
    //
    // The first-window wait is bounded by what is left of THIS test's Playwright budget, not just by the
    // lane default: a request longer than the budget can never be honoured, and the runner's own
    // `Test timeout … while setting up "app"` carries none of the launch evidence (see launch-budget.ts).
    const startedAt = Date.now()
    const app = await ElectronAppHarness.create({
      testTitle: testInfo.titlePath.join(' / '),
      retry: testInfo.retry,
      remainingBudgetMs: () =>
        testInfo.timeout > 0
          ? testInfo.timeout - (Date.now() - startedAt)
          : Number.POSITIVE_INFINITY
    })

    try {
      await install(app)
    } finally {
      // Name the evidence on the way out: whether the test passed or died at start-up, this launch's own
      // output is on disk at a path the failure message points at.
      const logPath = app.currentLaunchLogPath
      if (logPath) {
        try {
          const { size } = await stat(logPath)
          console.log(`[e2e] app process output (${size} bytes): ${logPath}`)
        } catch {
          console.log(`[e2e] app process output was not captured: ${logPath}`)
        }
      }
      await app.dispose()
    }
  }
})

export { closeElectronApplicationForCleanup, electronLaunchTarget, launchEnvironment, test }
export type { ElectronApp }
