import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// `js-flags` for the renderer/utility processes. Measured 2026-12-31 over `--inspect` on the packaged
// app: `app.commandLine.appendSwitch('js-flags', '--max-old-space-size=N')` in this script does NOT
// change the browser (main) process's V8 limit — `v8.getHeapStatistics().heap_size_limit` stayed
// 4,396 MB whatever N was (the same flag passed on the command line does change it: 638 MB at 512).
// So the main process's heap is kept down by `startHeapPressureGuard` (deliberate full GC above a
// threshold) instead of a ceiling, and this switch only sizes the child processes.
// 必须在 app ready 之前设置; Electron 主进程不认 NODE_OPTIONS 的 max-old-space-size,
// 只能通过 js-flags 传递。注意: MCP server 子进程以纯 node 模式运行 (无 electron 模块),
// 必须 try/catch 保护, 否则 artifacts/notebook MCP 启动即崩溃。
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app: electronApp } = require('electron')
  // 8GB 机器: 8192 经 Electron 对齐后实际堆 ~4GB (此前 16384 会撑爆 8GB 物理内存导致 SIGTRAP 崩溃)
  electronApp?.commandLine?.appendSwitch?.('js-flags', '--max-old-space-size=8192')
} catch {
  // MCP server 子进程 (纯 node) 无 electron 模块, 跳过
}

// Only lightweight, Electron-free diagnostics and argv flags are imported statically here. The MCP
// server modules (and their heavy SDK graph) remain lazy inside the matching execution branch.
import {
  ARTIFACT_MCP_SERVER_ARG,
  CONTEXT_SUMMARY_MCP_SERVER_ARG,
  MEMORY_MCP_SERVER_ARG,
  NOTEBOOK_MCP_SERVER_ARG,
  PLAN_MCP_SERVER_ARG,
  REVIEWER_MCP_PROXY_ARG,
  ROUTINE_MCP_SERVER_ARG,
  GOAL_MCP_SERVER_ARG,
  ENDPOINT_MCP_SERVER_ARG,
  ANNOTATION_MCP_SERVER_ARG,
  PDF_MCP_SERVER_ARG,
  KNOWLEDGE_MCP_SERVER_ARG,
  FIGURE_MCP_SERVER_ARG,
  HOST_QUERY_MCP_SERVER_ARG,
  CHEMISTRY_MCP_SERVER_ARG,
  SKILL_IMPORT_MCP_SERVER_ARG,
  LITERATURE_MCP_SERVER_ARG,
  PPTX_MCP_SERVER_ARG
} from './mcp-server-args'
import { trayLabelsForLocale } from '../shared/tray-labels'
import { withApplicationRuntimeShutdown } from './application-runtime'
import { installChildProcessGoneLogging, startLocalCrashReporting } from './crash-diagnostics'
import type { DiagnosticOperation } from './diagnostics/operation'
import {
  initializeApplicationDiagnostics,
  reportApplicationStartupFailure
} from './diagnostics/startup'
import { startEventLoopStallWatchdog } from './diagnostics/event-loop-stall-watchdog'
import { startHeapPressureGuard } from './diagnostics/heap-pressure-guard'
import { createLogger, diagnosticErrorFields, flushLogs, suppressConsoleMirror } from './logger'
import { createProcessFailureCapture } from './crash-diagnostics'
import { createConsolePipeGuard } from './console-pipe-guard'
import { classifyPreviousShutdown, createShutdownBreadcrumbWriter } from './shutdown-breadcrumb'
import { createStartupStepRecorder, writeStartupStepToStdout } from './diagnostics/startup-step'
import { randomUUID } from 'node:crypto'
import { measureSpace, pruneUnreferencedContent } from './storage/content-store'
import { measurePackageCacheRedundancy } from './storage/usage'
import { sweepDuplicateContent } from './storage/dedupe-sweep'
import {
  createRendererFailureReporter,
  registerRendererDiagnosticsIpc
} from './renderer-diagnostics'

const APP_NAME = 'PureScience'
const APP_USER_MODEL_ID = 'com.zerolink.purescience'
const shouldRunArtifactMcpServer = process.argv.includes(ARTIFACT_MCP_SERVER_ARG)
const shouldRunNotebookMcpServer = process.argv.includes(NOTEBOOK_MCP_SERVER_ARG)
const shouldRunReviewerMcpProxy = process.argv.includes(REVIEWER_MCP_PROXY_ARG)
const shouldRunSkillImportMcpServer = process.argv.includes(SKILL_IMPORT_MCP_SERVER_ARG)
const shouldRunPlanMcpServer = process.argv.includes(PLAN_MCP_SERVER_ARG)
const shouldRunMemoryMcpServer = process.argv.includes(MEMORY_MCP_SERVER_ARG)
const shouldRunContextSummaryMcpServer = process.argv.includes(CONTEXT_SUMMARY_MCP_SERVER_ARG)
const shouldRunRoutineMcpServer = process.argv.includes(ROUTINE_MCP_SERVER_ARG)
const shouldRunGoalMcpServer = process.argv.includes(GOAL_MCP_SERVER_ARG)
const shouldRunEndpointMcpServer = process.argv.includes(ENDPOINT_MCP_SERVER_ARG)
const shouldRunAnnotationMcpServer = process.argv.includes(ANNOTATION_MCP_SERVER_ARG)
const shouldRunPdfMcpServer = process.argv.includes(PDF_MCP_SERVER_ARG)
// External clients launch this one directly; it talks to the public indexes and needs no app state.
const shouldRunLiteratureMcpServer = process.argv.includes(LITERATURE_MCP_SERVER_ARG)
// Deck writing is a pure function over the outline too, so it also runs without the app.
const shouldRunPptxMcpServer = process.argv.includes(PPTX_MCP_SERVER_ARG)
const shouldRunKnowledgeMcpServer = process.argv.includes(KNOWLEDGE_MCP_SERVER_ARG)
const shouldRunFigureMcpServer = process.argv.includes(FIGURE_MCP_SERVER_ARG)
const shouldRunHostQueryMcpServer = process.argv.includes(HOST_QUERY_MCP_SERVER_ARG)
// Chemistry needs a Python interpreter with RDKit but no app state, so it also runs standalone.
const shouldRunChemistryMcpServer = process.argv.includes(CHEMISTRY_MCP_SERVER_ARG)
let startupDiagnostics: DiagnosticOperation | undefined
let startupFlush = flushLogs

if (shouldRunArtifactMcpServer) {
  // Reuse the packaged entry point as a Node stdio MCP server; import it only in this mode.
  void import('./artifacts/mcp-server')
    .then(({ runArtifactMcpServer }) => runArtifactMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunNotebookMcpServer) {
  // Keep notebook MCP mode as a Node stdio process that proxies to the app-owned runtime.
  void import('./notebook/mcp-server')
    .then(({ runNotebookMcpServer }) => runNotebookMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunReviewerMcpProxy) {
  void import('./reviewer/mcp-stdio-proxy')
    .then(({ runReviewerMcpStdioProxy }) => runReviewerMcpStdioProxy())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunSkillImportMcpServer) {
  void import('./skills/mcp-server')
    .then(({ runSkillImportMcpServer }) => runSkillImportMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunPlanMcpServer) {
  void import('./session-plan/plan-mcp-server')
    .then(({ runPlanMcpServer }) => runPlanMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunMemoryMcpServer) {
  void import('./settings/memory-mcp-server')
    .then(({ runMemoryMcpServer }) => runMemoryMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunContextSummaryMcpServer) {
  void import('./settings/context-summary-mcp-server')
    .then(({ runContextSummaryMcpServer }) => runContextSummaryMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunRoutineMcpServer) {
  void import('./settings/routine-mcp-server')
    .then(({ runRoutineMcpServer }) => runRoutineMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunGoalMcpServer) {
  void import('./goals/goal-mcp-server')
    .then(({ runGoalMcpServer }) => runGoalMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunEndpointMcpServer) {
  void import('./settings/endpoint-mcp-server')
    .then(({ runEndpointMcpServer }) => runEndpointMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunAnnotationMcpServer) {
  void import('./settings/annotation-mcp-server')
    .then(({ runAnnotationMcpServer }) => runAnnotationMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunLiteratureMcpServer) {
  void import('./literature/mcp-server')
    .then(({ runLiteratureMcpServer }) => runLiteratureMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunPptxMcpServer) {
  void import('./slides/mcp-server')
    .then(({ runPptxMcpServer }) => runPptxMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunPdfMcpServer) {
  void import('./settings/pdf-mcp-server')
    .then(({ runPdfMcpServer }) => runPdfMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunKnowledgeMcpServer) {
  void import('./knowledge/knowledge-mcp-server')
    .then(({ runKnowledgeMcpServer }) => runKnowledgeMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunFigureMcpServer) {
  void import('./settings/figure-mcp-server')
    .then(({ runFigureMcpServer }) => runFigureMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunHostQueryMcpServer) {
  void import('./settings/host-query-mcp-server')
    .then(({ runHostQueryMcpServer }) => runHostQueryMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else if (shouldRunChemistryMcpServer) {
  void import('./chemistry/mcp-server')
    .then(({ runChemistryMcpServer }) => runChemistryMcpServer())
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
} else {
  void startElectronApp(fileURLToPath(import.meta.url)).catch(async (error: unknown) => {
    await reportApplicationStartupFailure({
      operation: startupDiagnostics,
      error,
      flush: startupFlush
    })
    console.error(error)
    process.exitCode = 1
  })
}

// Boots the Electron app only in normal UI mode, keeping artifact MCP mode free of Electron imports.
async function startElectronApp(mainEntryPath: string): Promise<void> {
  const { app, BrowserWindow, crashReporter, ipcMain, nativeImage, nativeTheme, protocol } =
    await import('electron')

  // The main process evaluates a ~5 MB bundle on every launch, and most of that cost is V8 compiling
  // the same bytecode again. The compile cache makes repeat launches skip it: measured on this machine
  // as a paired A/B over the ipc chunk alone, warm reads ran ~300–600 ms faster than cold ones.
  // Keyed by app version so an upgrade never reads stale bytecode, and failure-guarded — a read-only
  // or full disk must not stop the app from starting.
  // PURESCIENCE_DISABLE_V8_CACHE=1 runs the app with the cache off, which is how the optimization is
  // A/B measured and how a suspected stale-bytecode problem is triaged without deleting files.
  // Dev must be named BEFORE the compile cache below reads `userData`: once read, Electron pins the
  // path to the default app name (the packaged app's directory), so an installed PureScience that is
  // running would hold the single-instance lock and the dev launch would exit as a secondary instance.
  if (!app.isPackaged) app.setName(`${APP_NAME} (DEV)`)
  if (process.env.PURESCIENCE_DISABLE_V8_CACHE === '1') {
    createLogger('main').info('v8 compile cache disabled by environment')
  } else {
    try {
      const { enableCompileCache } = await import('node:module')
      const cacheDir = join(app.getPath('userData'), 'v8-compile-cache', app.getVersion())
      // Status is a numeric enum in Electron's bundled Node typings: ENABLED and ALREADY_ENABLED are
      // the two healthy values; anything else is reported so a disabled cache is not silent.
      const { status, message } = enableCompileCache(cacheDir)
      if (status !== 1 && status !== 2) {
        createLogger('main').info('v8 compile cache unavailable', { status, message })
      }
    } catch (error) {
      createLogger('main').warn('v8 compile cache skipped', error)
    }
  }

  // Establish identity and single-writer ownership before opening main.log. A secondary launch must
  // never rotate or append to the primary process's file sink. These two modules are lightweight; all
  // backend imports remain behind the lock.
  if (app.isPackaged) app.setName(APP_NAME)
  const [{ acquireSingleInstanceLock }, { createSecondInstanceRelay, orchestrateAppStartup }] =
    await Promise.all([import('./single-instance'), import('./app-startup')])
  const preStartupSecondInstanceRelay = createSecondInstanceRelay()
  if (
    !acquireSingleInstanceLock({
      onSecondInstance: (argv) => preStartupSecondInstanceRelay.signal(argv)
    })
  ) {
    // The log sink is deliberately not open yet — a secondary launch must never rotate or append to the
    // primary's file — so this branch has no other place to be named. Without this line its launch log is
    // empty, which reads exactly like a launch that died before writing anything.
    try {
      console.error(
        '[startup] single-instance lock not acquired — argv forwarded to the running instance; this launch exits'
      )
    } catch {
      // A closed stderr pipe must not change how a secondary launch exits.
    }
    app.quit()
    return
  }

  // Initialize the file sink after the primary lock but before assets, the backend graph, and
  // app.whenReady so packaged startup failures remain locally diagnosable.
  const diagnostics = initializeApplicationDiagnostics({
    logDir: app.getPath('logs'),
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node
  })
  const { log } = diagnostics
  startupDiagnostics = diagnostics.operation
  startupFlush = diagnostics.flush

  // A 113.9 s save and a 7.2 s `SELECT 1` inside the same 150 s window say the whole process stopped, not
  // that the save path is slow; wall-clock timers cannot separate our own synchronous block from the
  // machine not scheduling us. This watchdog adds the CPU/main-thread and sampled-stack readings that can
  // (see the module header). Armed only after a stall, so a healthy process never pays for a profiler.
  const stallWatchdog = startEventLoopStallWatchdog({ log: createLogger('diagnostics') })
  // Main-process heap guard (see heap-pressure-guard.ts): collects above 512 MB instead of letting V8 float
  // to its 4.4 GB ceiling on an 8.5 GB machine, which swapped the whole app out (782/908 stalls).
  const heapGuard = startHeapPressureGuard({ log: createLogger('diagnostics') })

  // Register process-level failure capture before loading the application modules. Keep renderer
  // diagnostics on a separate, one-way channel while the central IPC registry is being refactored.
  installChildProcessGoneLogging((listener) => app.on('child-process-gone', listener), log)
  // P0-2: the old handlers recorded `errorCategory` alone, so 1,481 real failures (1,344 of them network,
  // 604 inside a single hour) were undiagnosable and unfolder. The capture keeps the same message names
  // and the same category vocabulary, and adds a redacted message + first stack frame + occurrence count
  // with windowed folding so a burst converges instead of evicting the rest of the log.
  const captureProcessFailure = createProcessFailureCapture({ log: createLogger('main') })
  process.on('uncaughtException', (error) => captureProcessFailure(error, 'uncaughtException'))
  process.on('unhandledRejection', (reason) => captureProcessFailure(reason, 'unhandledRejection'))

  // Console output is a pipe, and its reader can disappear (the terminal that launched the app closes, a
  // supervisor goes away). Node's process-level streams carry no `error` listener by default, so the next
  // `console.*` write raises `EPIPE` and lands in the handler above as a "system" failure — measured: 54
  // such records in ten minutes, ~one per mirrored log line (see the module header). Suppress the mirror
  // FIRST so the record about the dead pipe is not itself written to it.
  createConsolePipeGuard({
    stdout: process.stdout,
    stderr: process.stderr,
    onPipeClosed: (failure) => {
      suppressConsoleMirror()
      log.warn('console output pipe closed', {
        stream: failure.stream,
        code: failure.code,
        message: failure.message,
        consequence: 'console-mirroring-disabled'
      })
    }
  }).install()
  // A quitting process must not lose the failures it folded: flush the open windows before the logger's
  // write queue is drained for the last time.
  process.on('exit', () => {
    stallWatchdog.stop()
    heapGuard.stop()
    captureProcessFailure.flush()
  })

  // P0-1: name the phase the PREVIOUS process died in. The breadcrumb is written synchronously at every
  // quit phase, so "completed" and "never recorded completion" stay different facts instead of being
  // guessed from an async log whose tail may simply be missing.
  const shutdownBreadcrumb = createShutdownBreadcrumbWriter({
    logDir: app.getPath('logs'),
    runId: randomUUID()
  })
  // The startup log is mirrored to stdout, which is a stream: when the main thread stops returning inside a
  // native call, whatever was queued behind the stall never reaches the reader, so the tail names where the
  // LOG got to rather than where the process did. Measured on four packaged certification launches across
  // three runs (2026-11-25/26): the process was still alive and the tail ended at `main window created`,
  // twice after that line was added to explain exactly this. These markers are written straight to the descriptor, so the
  // last one a stuck launch leaves behind names the step it was in.
  const recordStartupStep = createStartupStepRecorder({ write: writeStartupStepToStdout })
  const previousShutdown = classifyPreviousShutdown(app.getPath('logs'))
  if (previousShutdown.kind === 'incomplete') {
    log.warn('previous shutdown did not record completion', {
      lastPhase: previousShutdown.phase,
      phaseAt: previousShutdown.phaseAt,
      startedAt: previousShutdown.startedAt,
      trigger: previousShutdown.trigger
    })
  } else if (previousShutdown.kind === 'unreadable') {
    log.warn('previous shutdown record is unreadable', { reason: previousShutdown.reason })
  }
  registerRendererDiagnosticsIpc(
    ipcMain,
    createRendererFailureReporter({ log: createLogger('renderer') })
  )

  startupDiagnostics.phase('load-bootstrap-modules')
  const [
    { electronApp },
    { default: icon },
    { default: iconDark },
    { default: iconWindows },
    { default: iconDarkWindows },
    { default: trayMacTemplate },
    { default: trayLightWindows },
    { default: trayDarkWindows },
    { default: trayLinux }
  ] = await Promise.all([
    import('@electron-toolkit/utils'),
    import('../../resources/icon.png?asset'),
    import('../../resources/icon-dark.png?asset'),
    import('../../resources/icon-light.ico?asset'),
    import('../../resources/icon-dark.ico?asset'),
    import('../../resources/trayTemplate.png?asset'),
    import('../../resources/tray-light.ico?asset'),
    import('../../resources/tray-dark.ico?asset'),
    import('../../resources/tray.png?asset')
  ])

  // Windows gets multi-resolution ICOs for title-bar and Alt-Tab fidelity; the macOS runtime Dock
  // Theme override and Linux use matching lossless 1024px PNGs. The installed macOS icon itself is
  // build/icon.icon (electron-builder.yml), not either runtime PNG.
  const iconVariantPaths =
    process.platform === 'win32'
      ? { light: iconWindows, dark: iconDarkWindows }
      : { light: icon, dark: iconDark }
  // The static fallback on Windows stays the dark tile: it is byte-identical to the legacy tray.ico,
  // so a missing/unreadable variant asset degrades to the pre-change appearance.
  const trayIconPath =
    process.platform === 'win32' ? trayDarkWindows : process.platform === 'linux' ? trayLinux : icon
  // Windows keeps one tray tile per app-icon variant so the tray glyph can follow the variant the
  // user picks in settings (setTrayIconVariant); other platforms use a single static tray icon.
  const trayVariantIconPaths =
    process.platform === 'win32' ? { light: trayLightWindows, dark: trayDarkWindows } : undefined

  // Ordered startup: the single-instance lock is acquired FIRST (UI path only — the MCP stdio server
  // modes never reach startElectronApp), so a secondary launch quits before prepare() imports any
  // backend module or spawns a duplicate process tree. prepare() then does the heavy post-lock work and
  // returns the handles the migration guard and lifecycle need; the guard is installed before the
  // lifecycle so its before-quit runs first. A second launch that arrives mid-startup is recorded by the
  // relay and surfaced once the window exists.
  await orchestrateAppStartup({
    diagnostics: startupDiagnostics,
    // The OS lock is already held. Bind the orchestrator's relay to the pre-logger relay so any
    // second-instance signal received during bootstrap is preserved until the lifecycle is ready.
    acquireSingleInstanceLock: ({ onSecondInstance }) => {
      preStartupSecondInstanceRelay.bind(onSecondInstance)
      return true
    },
    quit: () => app.quit(),
    prepare: async () => {
      // Start Windows Crashpad after the single-instance lock but before any BrowserWindow can create
      // a renderer. Upload stays disabled: dumps remain local for explicit support collection. Without
      // this initialization the affected Windows renderer failures surface only as
      // Crashpad_NotConnectedToHandler, which masks the native crash that caused the white window.
      const crashReporting = startLocalCrashReporting({
        platform: process.platform,
        productName: APP_NAME,
        companyName: 'zerolink',
        appVersion: app.getVersion(),
        start: (options) => crashReporter.start(options)
      })
      startupDiagnostics?.phase('crash-reporting', { enabled: crashReporting.enabled })

      startupDiagnostics?.phase('load-application-modules')
      const [
        { registerIpcHandlers },
        { createMainWindow },
        { MANAGED_PREVIEW_SCHEME },
        { OFFICE_PREVIEW_RUNTIME_SCHEME_CONFIG },
        { installMigrationQuitGuard, isMigrationInProgress },
        { createAppTray, setTrayIconVariant },
        { installAppLifecycle },
        { disposeIpcHandlerRegistry },
        { parseWebModeOptions, createWebServiceController, buildAuthenticatedWebUrl },
        { routeSecondInstance },
        { createElectronCloseConfirm },
        { createElectronSessionPersistenceFlush },
        { installWindowShortcuts },
        { createAppIconController, buildAppIconPreviews },
        { RemoteAccessService, registerRemoteAccessIpcHandlers },
        { createDesktopAttentionController, wireDesktopAttention },
        { createDesktopBadgeAdapter, createWindowsBadgeBitmap },
        { UnreadTaskDbRepository },
        { createUnreadTaskController, wireUnreadTaskController },
        { bindUnreadTaskDeletionRuntime },
        { registerUnreadTaskIpc },
        { getProjectDbClient },
        { resolveStorageRoot, resolveDataRoot, resolveConfigRoot },
        { startExternalMcpServer }
      ] = await Promise.all([
        import('./ipc'),
        import('./windows'),
        import('./managed-preview-resources'),
        import('./office-preview/office-preview-runtime-protocol'),
        import('./storage/migration-state'),
        import('./tray'),
        import('./app-lifecycle'),
        import('./ipc-handler-registry'),
        import('./web-service'),
        import('./second-instance-router'),
        import('./window-close-confirm'),
        import('./session-persistence/renderer-flush'),
        import('./window-shortcuts'),
        import('./app-icon'),
        import('./remote-access'),
        import('./notifications/desktop-attention'),
        import('./notifications/desktop-badge'),
        import('./notifications/unread-task-repository'),
        import('./notifications/unread-task-controller'),
        import('./notifications/task-notification-runtime'),
        import('./notifications/unread-task-ipc'),
        import('./projects/prisma-client'),
        import('./storage-root'),
        import('./external-mcp')
      ])

      protocol.registerSchemesAsPrivileged([
        MANAGED_PREVIEW_SCHEME,
        OFFICE_PREVIEW_RUNTIME_SCHEME_CONFIG
      ])

      startupDiagnostics?.phase('electron-ready')
      await app.whenReady()

      // 3.3 升级回滚：结算上一次更新。同一个新版本连续起不来时，这里会把它退回上一版并重启；
      // 能正常走到「窗口加载完成」则把这次更新记成功（见下面的 browser-window-created 钩子）。
      // 一切包在 try 里：回滚是保险，保险自己不能变成新的启动故障源。
      try {
        const { settleUpdateOnStartup, packagedRollbackTargets, confirmUpdateHealthy } =
          await import('./update/rollback-wiring')
        const targets = packagedRollbackTargets()
        if (targets) {
          const outcome = settleUpdateOnStartup({
            configRoot: resolveConfigRoot(),
            version: app.getVersion(),
            installDir: targets.installDir,
            log: createLogger('update-rollback')
          })
          if (outcome === 'roll-back') {
            app.relaunch()
            app.exit(0)
          }
          // 「可用」的判据是主窗口把页面加载完了，不是进程起来了。
          app.on('browser-window-created', (_event, window) => {
            window.webContents.once('did-finish-load', () => {
              try {
                confirmUpdateHealthy(resolveConfigRoot(), app.getVersion())
              } catch (error) {
                createLogger('update-rollback').warn('failed to confirm update health', error)
              }
            })
          })
        }
      } catch (error) {
        createLogger('update-rollback').warn('update rollback settlement skipped', error)
      }
      startupDiagnostics?.phase('compose-runtime')

      // Replace Electron's default English menu with the locale-following application menu (roles
      // preserve native accelerators; labels follow the OS language). Skipped under the packaged
      // e2e harness (its English selectors must see the default menu) and failure-guarded so a
      // menu problem can never abort app startup. The menu module imports 'electron' statically,
      // so it MUST be loaded here dynamically: the same out/main/index.js bundle runs the MCP
      // server children as plain node (ELECTRON_RUN_AS_NODE, no electron module) and a static
      // top-level import would crash every child before any guard could run.
      if (!process.env.PURESCIENCE_E2E_STORAGE_ROOT) {
        try {
          const { installLocalizedApplicationMenu } = await import('./app-menu')
          installLocalizedApplicationMenu()
        } catch (error) {
          createLogger('app-menu').error(
            'failed to install localized application menu; keeping default',
            error
          )
        }
      }

      // Set app user model id for windows
      electronApp.setAppUserModelId(APP_USER_MODEL_ID)

      // Forward F12 / Cmd-R blocking from `@electron-toolkit/utils`' `optimizer.watchWindowShortcuts`
      // to every window (main + future preview windows). The helper is invoked with `zoom: true` so
      // Cmd/Ctrl+=, Cmd/Ctrl+-, and Cmd/Ctrl+0 reach Electron's built-in zoomIn / zoomOut /
      // resetZoom menu accelerators — without that, its before-input-event listener calls
      // preventDefault() on Cmd+- and Cmd+= and silently disables zoom out / reset (issue #336).
      installWindowShortcuts(app)

      // Held in a box (not a bare let) so the settings IPC callback registered below can reach the icon
      // controller, which itself needs the persisted variant that only exists once settingsService is
      // constructed. The change callback only fires on a user action (well after startup), so the
      // controller is always set by then. Mirrors the trayBox late-binding pattern in app-lifecycle.ts.
      const appIconControllerBox: {
        current: ReturnType<typeof createAppIconController> | undefined
      } = { current: undefined }
      // Late-bound tray handle so the settings IPC below can restyle the tray when the user switches
      // the app icon variant — the tray only exists once the lifecycle is installed (assigned in the
      // createTray callback). Mirrors the trayBox late-binding pattern in app-lifecycle.ts.
      const appTrayBox: { current: ReturnType<typeof createAppTray> } = { current: undefined }
      // Unread state restores before the main-window lifecycle is installed. Late-bind its getter so
      // restoration remains window-independent while later badge/probe calls always target the live window.
      const mainWindowGetterBox: {
        current: (() => InstanceType<typeof BrowserWindow> | undefined) | undefined
      } = { current: undefined }

      const webMode = parseWebModeOptions(process.argv)
      // Pass the concrete main entry path so ACP can launch the artifact MCP server from the same bundle.
      const {
        applicationCommands,
        applicationEvents,
        bindRemoteAccess,
        taskNotifications,
        settingsService,
        taskAgent,
        sessionDeletionCapability,
        archiveCapability,
        detectActiveSessions,
        prepareForQuit,
        dispose: disposeApplicationRuntime
      } = await registerIpcHandlers({
        mainEntryPath,
        handoffRuntime: 'production',
        headless: webMode.headless,
        onAppIconVariantChanged: (variant) => {
          appIconControllerBox.current?.setVariant(variant)
          // Keep the tray glyph on the same variant as the window icon. No-op before the lifecycle
          // installs the tray, or off Windows (single static tray asset there).
          if (appTrayBox.current && trayVariantIconPaths) {
            setTrayIconVariant(appTrayBox.current, trayVariantIconPaths, variant)
          }
        },
        listAppIconPreviews: () => buildAppIconPreviews(nativeImage, iconVariantPaths)
      })
      // Everything between compose-runtime and web-service-started used to be one 1.27 s silence on the
      // packaged build: `compose-runtime` is the last phase before this call, and the next one is the web
      // service. Naming each awaited boundary is what turns that back into an answer — the phases below
      // cost nothing when nothing is slow, and `startup timeline` already prints them in one line.
      startupDiagnostics?.phase('ipc-handlers-registered')

      // The controller must exist before its IPC responder, while the responder calls back into the
      // controller. This box breaks that startup cycle without exposing unread ownership to renderer.
      const visibilityProbeBox: {
        current: ReturnType<typeof registerUnreadTaskIpc> | undefined
      } = { current: undefined }
      const unreadTaskRepository = new UnreadTaskDbRepository(() =>
        getProjectDbClient(resolveStorageRoot())
      )

      // Content storage maintenance, detached so it never delays the window: content that no name points at
      // any more is unreachable and is dropped, then the space numbers are MEASURED off the filesystem and
      // logged — a report that can be checked against `du` rather than believed.
      void (async () => {
        const log = createLogger('storage')
        try {
          const storageRoot = resolveDataRoot()
          const pruned = await pruneUnreferencedContent({ storageRoot })
          const space = await measureSpace({ storageRoot })
          log.info('content storage', {
            prunedFiles: pruned.removed,
            prunedBytes: pruned.bytes,
            uniqueBytes: space.uniqueBytes,
            totalBytes: space.totalBytes,
            files: space.files,
            linkedFiles: space.linkedFiles
          })

          // P0-10: the shared package cache only grows (nothing reclaims it), and reclaiming it blind is not
          // safe — micromamba hard-links package files into the envs, so a cache path may be the second name
          // for an inode an environment still uses. Report what is provably redundant (another link exists)
          // and what exists once (last link, deleting would destroy data) BEFORE anything is removed.
          const cache = await measurePackageCacheRedundancy(storageRoot)
          log.info('package cache redundancy', {
            redundantBytes: cache.redundantBytes,
            redundantFiles: cache.redundantFiles,
            soleLinkBytes: cache.soleLinkBytes,
            soleLinkFiles: cache.soleLinkFiles,
            maxLinkCount: cache.maxLinkCount
          })

          // Content stored twice before the content store existed is only reclaimed by walking what is
          // already on disk. Deferred so it never competes with the window for I/O, and safe to interrupt:
          // each replacement is one atomic link-then-rename, and a re-run simply finds less to do.
          await new Promise((resolve) => setTimeout(resolve, 60_000))
          const swept = await sweepDuplicateContent({ storageRoot })
          if (swept.linked > 0 || swept.unlinked > 0) {
            log.info('content sweep', swept)
          }
        } catch (error) {
          log.warn('content storage maintenance failed', diagnosticErrorFields(error))
        }
      })()
      const unreadTaskController = createUnreadTaskController({
        headless: webMode.headless,
        // Only the main conversation window can acknowledge a visible session. A focused preview
        // window must not clear unread state for the conversation underneath it.
        isAppFocused: () => mainWindowGetterBox.current?.()?.isFocused() ?? false,
        repository: unreadTaskRepository,
        confirmSessionVisible: (sessionId) =>
          visibilityProbeBox.current?.confirmSessionVisible(sessionId) ?? Promise.resolve(false),
        canMarkUnread: (sessionId) => archiveCapability.isSessionAvailableById(sessionId),
        badge: createDesktopBadgeAdapter({
          platform: process.platform,
          setBadgeCount: (count) => app.setBadgeCount(count),
          isUnityRunning: () => app.isUnityRunning(),
          getMainWindow: () => mainWindowGetterBox.current?.(),
          createWindowsOverlay: (label) =>
            nativeImage.createFromBitmap(createWindowsBadgeBitmap(label), {
              width: 16,
              height: 16,
              scaleFactor: 1
            }),
          onError: (error) => log.warn('desktop unread badge failed', error)
        }),
        onError: (error) => log.warn('unread task state failed', error)
      })
      await unreadTaskController.restore()
      archiveCapability.setMarkReadSessions((sessionIds) =>
        unreadTaskController.markReadSessions(sessionIds)
      )
      // Bind deletion recovery before a window can load Sessions. A complete main-process scan is
      // the sole authority for pruning unread rows; renderer hydration never projects its catalog.
      bindUnreadTaskDeletionRuntime({
        headless: webMode.headless,
        unreadController: unreadTaskController,
        unreadTaskRepository,
        sessionPersistenceCoordinator: sessionDeletionCapability
      })
      startupDiagnostics?.phase('unread-task-runtime-bound')
      visibilityProbeBox.current = registerUnreadTaskIpc({
        getMainWindow: () => mainWindowGetterBox.current?.(),
        controller: unreadTaskController,
        onError: (error) => log.warn('unread task IPC failed', error)
      })
      // Restore the independent icon variant off macOS and create the macOS Theme/Dock controller.
      // macOS deliberately leaves the packaged Icon Composer icon untouched until a renderer announces
      // its Theme; after that, nativeTheme keeps System mode live even with no BrowserWindow open.
      const initialVariant = await settingsService.getAppIconVariant()
      startupDiagnostics?.phase('icon-variant-ready')
      appIconControllerBox.current = createAppIconController({
        electron: {
          app,
          getAllWindows: () => BrowserWindow.getAllWindows(),
          nativeImage,
          nativeTheme
        },
        variantPaths: iconVariantPaths,
        initialVariant
      })
      const remoteAccess = await RemoteAccessService.create()
      startupDiagnostics?.phase('remote-access-ready')
      bindRemoteAccess(remoteAccess)
      const webController = createWebServiceController({
        applicationCommands,
        requestQuit: () => app.quit(),
        externalAccess: remoteAccess.webAccess,
        applicationEvents,
        taskAgent
      })
      startupDiagnostics?.phase('web-controller-created')
      remoteAccess.attachWebController(webController)
      registerRemoteAccessIpcHandlers(remoteAccess)
      // F1: the outside MCP surface (`purescience mcp`). Bound to the narrow external-MCP command view, so an
      // outside client reads what the app already holds and nothing else. Failure-tolerant on purpose: a
      // listener that cannot bind must not abort startup — `purescience mcp` then reports the app as not
      // reachable instead of the user losing the app.
      const externalMcp = await startExternalMcpServer({
        commands: applicationCommands.externalMcp,
        // A write tool crosses the app's approval card before it acts; without this port the listener would
        // only be able to refuse them, so it is passed here rather than resolved inside the listener.
        requestApproval: applicationCommands.externalApproval,
        configRoot: resolveConfigRoot()
      })
      startupDiagnostics?.phase('external-mcp-started', {
        endpoint: externalMcp?.endpoint ?? 'not-offered'
      })
      // A launch that itself requested serving (a dedicated headless daemon, or an explicit --serve) is
      // not attached: stopping it quits the process. On-demand starts for a running instance are attached.
      if (webMode.enabled) await webController.ensureStarted(webMode.port, { attached: false })
      // First moment an HTTP client can get a 200 from this process, which is the number the cold-start
      // probe measures. Logged as one line with every phase before it, because "4 s to ready" is not
      // actionable but "db 280 ms, skill catalog 811 ms, rest in the run up to Electron ready" is.
      startupDiagnostics?.phase('web-service-started')
      createLogger('startup').info('startup timeline', {
        phaseDurations: startupDiagnostics?.snapshotPhases?.() ?? ''
      })
      // Restore a persisted remote-access preference only after the normal IPC/web surfaces exist.
      // A missing or signed-out third-party remote-access installation must never delay the desktop window.
      void remoteAccess.restore()

      return {
        installMigrationQuitGuard,
        isMigrationInProgress,
        createMainWindow,
        createAppTray,
        buildAuthenticatedWebUrl,
        routeSecondInstance,
        taskNotifications,
        unreadTaskController,
        mainWindowGetterBox,
        settingsService,
        appIconControllerBox,
        appTrayBox,
        // Read through the controller (not a snapshot) so a tray created after a settings change —
        // e.g. a headless web client flipping the variant mid-startup — starts on the live value.
        getAppIconVariant: () => appIconControllerBox.current?.getVariant() ?? initialVariant,
        disposeApplicationRuntime,
        detectActiveSessions,
        prepareForQuit,
        createSessionPersistenceFlush: (
          getWindow: () => InstanceType<typeof BrowserWindow> | undefined
        ) => createElectronSessionPersistenceFlush(getWindow),
        createConfirmClose: (getWindow: () => InstanceType<typeof BrowserWindow> | undefined) =>
          createElectronCloseConfirm(getWindow, {
            get: () => settingsService.getClosePreference(),
            set: async (preference) => {
              await settingsService.setClosePreference(preference)
            }
          }),
        installAppLifecycle,
        createDesktopAttentionController,
        wireDesktopAttention,
        wireUnreadTaskController,
        log,
        webMode,
        webController,
        remoteAccess,
        externalMcp,
        disposeIpcHandlerRegistry
      }
    },
    // Warn (rather than silently tear down) if the user tries to quit mid data-root migration. Installed
    // BEFORE the lifecycle so its before-quit runs first: a migration it cancels leaves
    // event.defaultPrevented set, which the lifecycle's quit cleanup honors.
    installMigrationQuitGuard: (ctx) => ctx.installMigrationQuitGuard(app),
    // Install the tray, first window, and the quit/activate/window-all-closed handlers. shutdownBackends
    // is bound with the live backend handles; the agent teardown latches shutting-down and awaits the
    // process tree so a Windows taskkill /T completes before app.exit.
    installAppLifecycle: (ctx) => {
      // The window decision, named before it is acted on. A launch that legitimately serves without a
      // desktop window and one whose window creation never returned both used to leave the launch log
      // ending at `install-lifecycle`, so "no window ever appeared" could not be read as either fact.
      startupDiagnostics?.phase('initial-window', {
        headless: ctx.webMode.headless,
        createInitialWindow: !ctx.webMode.headless
      })
      const { showMainWindow, getMainWindow, isMainWindowHidden } = ctx.installAppLifecycle(
        withApplicationRuntimeShutdown(
          {
            app,
            createMainWindow: ctx.createMainWindow,
            createTray: (handlers) => {
              const webPort = ctx.webController.runningPort()
              const headlessWeb = ctx.webMode.headless && webPort !== undefined
              const tray = ctx.createAppTray({
                iconPath: trayIconPath,
                variantIconPaths: trayVariantIconPaths,
                initialVariant: ctx.getAppIconVariant(),
                templateIconPath: process.platform === 'darwin' ? trayMacTemplate : undefined,
                labels: trayLabelsForLocale(app.getLocale()),
                ...handlers,
                ...(headlessWeb
                  ? {
                      headless: true,
                      onOpenWeb: async () => {
                        const { shell } = await import('electron')
                        await shell.openExternal(await ctx.buildAuthenticatedWebUrl(webPort))
                      },
                      onCopyWebUrl: async () => {
                        const { clipboard } = await import('electron')
                        clipboard.writeText(await ctx.buildAuthenticatedWebUrl(webPort))
                      }
                    }
                  : {})
              })
              // Publish the tray so a later settings change can restyle it (onAppIconVariantChanged).
              ctx.appTrayBox.current = tray
              return tray
            },
            isMigrationInProgress: ctx.isMigrationInProgress,
            quit: () => app.quit(),
            countWindows: () => BrowserWindow.getAllWindows().length,
            createInitialWindow: !ctx.webMode.headless,
            detectActiveSessions: ctx.detectActiveSessions,
            prepareForQuit: ctx.prepareForQuit,
            flushSessionPersistence: ctx.createSessionPersistenceFlush(() =>
              ctx.mainWindowGetterBox.current?.()
            ),
            createConfirmClose: ctx.createConfirmClose,
            onAppearanceChanged: (appearance) =>
              ctx.appIconControllerBox.current?.setAppearance(appearance),
            log: ctx.log,
            flushLogs,
            // P0-1: after the backends are gone, close the project database's native query engine before
            // the process tears down. Loaded lazily so the Prisma client keeps its existing startup
            // ordering (it is deliberately not part of the eager main-process import graph).
            releaseDatabaseHandles: async () => {
              const { releaseProjectDbForShutdown } = await import('./projects/prisma-client')
              const outcome = await releaseProjectDbForShutdown()
              createLogger('shutdown').info('project database release', {
                released: outcome.released,
                reason: outcome.reason
              })
              return outcome.released ? 'completed' : 'failed'
            },
            // P0-1: durable, synchronous per-phase record so the next launch can name this run's last
            // phase even if the process aborts inside native teardown.
            onShutdownPhase: (phase, fields) => shutdownBreadcrumb(phase, fields),
            // Same reason on the way in: the last startup step reached has to survive a main thread that
            // never returns (see the marker's header for how a stuck launch is read).
            onStartupStep: recordStartupStep
          },
          {
            // Application composition owns the one bounded ACP/Notebook shutdown. Remaining surfaces
            // close afterward in their established order, even when an earlier disposer rejects.
            disposeApplicationRuntime: ctx.disposeApplicationRuntime,
            remoteAccess: ctx.remoteAccess,
            webController: ctx.webController,
            externalMcp: ctx.externalMcp,
            disposeIpcHandlers: ctx.disposeIpcHandlerRegistry,
            log: ctx.log
          }
        )
      )

      // Window lifecycle now exists: expose it to the restored controller, reapply any Windows
      // overlay to the first window, then attach completion/focus/window-recreation events.
      ctx.mainWindowGetterBox.current = getMainWindow
      ctx.unreadTaskController.refreshBadge()

      const desktopAttention = ctx.createDesktopAttentionController({
        platform: process.platform,
        headless: ctx.webMode.headless,
        isAppFocused: () => BrowserWindow.getAllWindows().some((window) => window.isFocused()),
        isMainWindowHidden,
        getMainWindow,
        ...(process.platform === 'darwin' ? { dock: app.dock } : {}),
        onError: (error) => ctx.log.warn('desktop attention failed', error)
      })
      ctx.wireUnreadTaskController({
        app,
        taskNotifications: ctx.taskNotifications,
        controller: ctx.unreadTaskController
      })
      ctx.wireDesktopAttention({
        app,
        taskNotifications: ctx.taskNotifications,
        controller: desktopAttention
      })

      // Clicking a task notification surfaces the app and records which conversation to open. The
      // renderer pulls the target once its sessions are hydrated (take-pending-open-session), so a
      // click that recreates the window cannot lose the navigation — the send below is only a
      // nudge for an already-running renderer and may safely be lost otherwise.
      ctx.taskNotifications.setActivationHandler((sessionId) => {
        const window = showMainWindow()
        if (!sessionId) return

        // The renderer pulls the click target once its sessions are hydrated.
        ctx.taskNotifications.setPendingOpenSession(sessionId)
        window.webContents.send('notifications:open-session')
      })

      // Route each second launch by its forwarded argv (see second-instance-router): a CLI
      // `purescience start` forwards --serve/--purescience-headless → start the web service on demand
      // here (attached); a plain re-launch (double-click) → surface the existing window as before.
      const onSecondInstance = (argv: string[]): void =>
        ctx.routeSecondInstance(argv, {
          ensureWebService: ctx.webController.ensureStarted,
          showMainWindow,
          onError: (error) => ctx.log.error('on-demand web service start failed', error)
        })
      return { onSecondInstance }
    }
  })

  // 通道挂没挂上, 类型系统证明不了。放到启动收尾之后再看: 早一步读, 只看到一半的注册(实测 53 条),
  // 会把"还没轮到"报成"缺失", 这样的日志比没有更糟。
  setTimeout(() => {
    import('./ipc-handler-registry')
      .then(({ listRegisteredIpcChannels }) => {
        const installed = new Set(listRegisteredIpcChannels())
        const installerChannels = [
          'settings:install-claude',
          'settings:install-opencode',
          'settings:install-codex',
          'settings:install-codebuddy',
          'settings:install-hermes',
          'settings:install-deepseek-harness'
        ]
        createLogger('ipc').info('ipc handler inventory', {
          registeredChannels: installed.size,
          missingInstallerChannels: installerChannels.filter((channel) => !installed.has(channel))
        })
      })
      .catch(() => undefined)
  }, 5_000)
}

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
