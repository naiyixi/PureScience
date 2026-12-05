// Startup timeline instrument (P15 baseline).
//
// Measures, on a real Electron launch against isolated roots:
//   spawn → first window                          (Playwright's own view of the window)
//   spawn → tray-created                          (the app's own [startup-step] marker on stdout)
//   spawn → home shell usable                     (app-version chip + "New project"; the composer only
//                                                  exists inside a session, so it cannot be the criterion)
//   resident memory of the whole process tree once idle
//
// Why Playwright's `_electron.launch` instead of CDP-over-port: the debugging port this app opens
// accepts the connection and even listens, but never answers /json/list — every CDP reading (the
// previous version of this script) timed out at 90 s on all three runs while the app itself was fully
// up and hydrating. The e2e suite has always driven the app through `_electron`, and that path works.
//
// The marker lines are written with writeSync to fd 1, so they arrive even when the main thread
// stalls; they are the only startup reads that survive a stuck launch.
//
// Usage: node scripts/perf/startup-timeline.mjs [runs]
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir } from 'node:os'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const { _electron: electron } = require('playwright')

const APP_ROOT = resolve(process.cwd())
const RUNS = Number(process.argv[2] ?? 3)
// A profile built by scripts/perf/seed-long-session.mjs. Without one, every launch has zero sessions and
// the reading says nothing about the case P15 is about.
const profileAt = process.argv.indexOf('--profile')
const PROFILE = profileAt > 0 ? resolve(process.argv[profileAt + 1]) : null

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2
    ? s[(s.length - 1) / 2]
    : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2)
}

// Reads the app's own startup phases for this launch. `early-window` is written immediately after the
// shell exists and `ipc-handlers-registered` after the last handler is in place, so the gap between
// them is the module evaluation the renderer now overlaps instead of waiting on.
const readMainPhases = (spawnAt) => {
  const logPath = join(homedir(), 'Library/Logs/PureScience (DEV)/main.log')
  let lines = []
  try {
    lines = readFileSync(logPath, 'utf8').split('\n')
  } catch {
    return null
  }
  const wanted = new Map()
  for (const line of lines.slice(-500)) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const phase = entry?.data?.phase
    if (!phase || !['early-window', 'ipc-handlers-registered', 'initial-window'].includes(phase))
      continue
    const at = Date.parse(entry.t)
    if (!Number.isFinite(at) || at < spawnAt - 1000) continue
    wanted.set(phase, at - spawnAt)
  }
  if (wanted.size === 0) return null
  return {
    shellMs: wanted.get('early-window') ?? null,
    handlersReadyMs: wanted.get('ipc-handlers-registered') ?? null,
    lifecycleWindowMs: wanted.get('initial-window') ?? null
  }
}

const rssTree = (pid) => {
  // Sum resident size of the main process and every descendant (renderer, GPU, utility).
  try {
    const out = spawnSync('ps', ['-Ao', 'pid,ppid,rss'], { encoding: 'utf8' }).stdout ?? ''
    const rows = out
      .trim()
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((r) => r.length >= 3)
    const children = new Map()
    for (const [p, pp] of rows) {
      if (!children.has(pp)) children.set(pp, [])
      children.get(pp).push(p)
    }
    const byPid = new Map(rows.map(([p, , kb]) => [p, Number(kb)]))
    const stack = [String(pid)]
    let total = 0
    const seen = new Set()
    while (stack.length) {
      const p = stack.pop()
      if (seen.has(p)) continue
      seen.add(p)
      total += byPid.get(p) ?? 0
      for (const c of children.get(p) ?? []) stack.push(c)
    }
    return Math.round(total / 1024)
  } catch {
    return null
  }
}

const makeRoots = (tag) => {
  const root = mkdtempSync(join(tmpdir(), `ps-startup-${tag}-`))
  const configRoot = join(root, 'config')
  const dataRoot = join(root, 'data')
  const userDataRoot = join(root, 'userdata')
  for (const dir of [configRoot, dataRoot, userDataRoot]) mkdirSync(dir, { recursive: true })
  // A returning reader's profile: first run already completed, so the launch lands on the home shell
  // rather than the onboarding wizard — that is the launch P15's "-30% to interactive" is about.
  writeFileSync(
    join(configRoot, 'settings.json'),
    JSON.stringify({ version: 2, onboardingCompletedAt: Date.now(), dataRoot }, null, 1)
  )
  return { root, configRoot, dataRoot, userDataRoot }
}

const runOnce = async (index, roots) => {
  const { configRoot, userDataRoot } = roots

  const startedAt = Date.now()
  const marks = {}
  let application = null
  // Machine weather, recorded with every run. Three optimization attempts in a row read as noise
  // because this machine was running Hermes, Finder and a second PureScience instance while measuring;
  // a reading without its load average cannot be defended later.
  const loadPerCore = Number((loadavg()[0] / cpus().length).toFixed(2))
  const otherPureScience = (
    spawnSync('pgrep', ['-f', 'PureScience.app/Contents/MacOS/PureScience'], { encoding: 'utf8' })
      .stdout ?? ''
  )
    .split('\n')
    .filter(Boolean).length

  const result = {
    run: index,
    spawnToWindowMs: null,
    spawnToTrayMs: null,
    spawnToInteractiveMs: null
  }
  try {
    application = await electron.launch({
      args: ['--lang=en-US', `--user-data-dir=${userDataRoot}`, APP_ROOT],
      cwd: APP_ROOT,
      env: {
        ...process.env,
        PURESCIENCE_STORAGE_ROOT: configRoot,
        ELECTRON_ENABLE_LOGGING: '0'
      }
    })
    const stream = application.process()
    let buffer = ''
    const onData = (chunk) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const m = line.match(/\[startup-step\] ([a-z-]+) at (\S+)/)
        if (m && marks[m[1]] === undefined) {
          const at = Date.parse(m[2])
          marks[m[1]] = Number.isFinite(at) ? at - startedAt : Date.now() - startedAt
        }
        // The hydration diagnostic is a pretty-printed object, so its fields arrive on separate lines.
        // `operation` opens the block and `outcome` closes it; the time the closing line lands is when
        // the shell stops waiting on the database — which is what this instrument needs to know.
        if (line.includes("operation: 'session-hydration'")) marks.hydrationBlockSeen = true
        const duration = line.match(/^\s*durationMs: (\d+)/)
        if (marks.hydrationBlockSeen && duration) marks.hydrationDurationMs = Number(duration[1])
        if (marks.hydrationBlockSeen && line.includes("outcome: 'completed'")) {
          marks.hydrated = Date.now() - startedAt
          marks.hydrationBlockSeen = false
        }
      }
    }
    stream.stdout?.on('data', onData)
    stream.stderr?.on('data', onData)

    marks.mainPid = stream.pid
    const page = await application.firstWindow()
    result.spawnToWindowMs = Date.now() - startedAt

    await page.waitForSelector('[data-slot="app-version"]', { timeout: 120_000 })
    await page
      .getByRole('button', { name: 'New project' })
      .waitFor({ state: 'visible', timeout: 120_000 })
    result.spawnToInteractiveMs = Date.now() - startedAt
    result.spawnToTrayMs = marks['tray-created'] ?? null
    // Main-process phases, timed off the log's own timestamps. The window is now built before the ipc
    // chunk is evaluated, so "window-created" (the lifecycle step) no longer means what it used to;
    // these two phases say when the shell really existed and when the handler registry was complete.
    result.mainPhases = readMainPhases(startedAt)

    result.hydratedMs = marks.hydrated ?? null
    result.hydrationDurationMs = marks.hydrationDurationMs ?? null

    if (PROFILE) {
      // What a reader actually waits for on a long conversation: open it, then scroll it. Frames are
      // counted from requestAnimationFrame deltas during a real programmatic scroll — a "smooth" claim
      // without this number is an opinion.
      // An occluded Electron window has its animation frames throttled by the compositor: the first
      // reading of this loop measured idle at 43 fps, i.e. the ceiling was the environment, not the app.
      await page.bringToFront()
      const recent = page.getByRole('region', { name: 'Recent sessions' })
      await recent.getByRole('button').first().click()
      const scroller = page.locator('[data-slot="message-scroller"]').first()
      await scroller.waitFor({ state: 'visible', timeout: 60_000 })
      result.sessionOpenMs = Date.now() - startedAt
      result.scroll = await page.evaluate(async () => {
        const root = document.querySelector('[data-slot="message-scroller"]')
        if (!root) return null
        // The scrollable element is not necessarily the message-scroller itself: the scroller can be a
        // frame around an inner viewport. Pick the descendant that actually overflows the most, so the
        // reading is of the conversation and not of a 660 px sidebar that never moves.
        const candidates = [root, ...root.querySelectorAll('*')]
        let element = null
        for (const candidate of candidates) {
          const overflow = candidate.scrollHeight - candidate.clientHeight
          if (overflow > 200 && (!element || candidate.scrollHeight > element.scrollHeight)) {
            element = candidate
          }
        }
        if (!element) return { error: 'no scrollable element inside the message scroller' }

        // Frame cadence is not usable as a smoothness measure in this harness: an idle loop reads 43 fps
        // here, so ">20 ms frames" mostly counts the compositor's own ceiling. Main-thread blocking is:
        // a long task delays input no matter how fast frames are being produced.
        const longTasks = []
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) longTasks.push(entry.duration)
        })
        try {
          observer.observe({ entryTypes: ['longtask'] })
        } catch {
          /* no longtask support: the counts below stay empty rather than wrong */
        }

        const deltas = []
        let previous = performance.now()
        let running = true
        const tick = (now) => {
          deltas.push(now - previous)
          previous = now
          if (running) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)

        // Scroll from the top down, at a speed a reader could produce, for two seconds.
        element.scrollTop = 0
        const start = performance.now()
        while (performance.now() - start < 2000) {
          element.scrollTop = Math.min(element.scrollTop + 160, element.scrollHeight)
          await new Promise((resolve) => requestAnimationFrame(resolve))
        }
        running = false

        observer.disconnect()
        const measured = deltas.slice(2)
        const total = measured.reduce((sum, value) => sum + value, 0)
        const replies = document.querySelectorAll('.agent-markdown-root').length
        return {
          blockingMs: Math.round(longTasks.reduce((sum, value) => sum + value, 0)),
          longTaskCount: longTasks.length,
          frames: measured.length,
          fps: total > 0 ? Math.round((measured.length / total) * 1000) : null,
          longFrames: measured.filter((value) => value > 20).length,
          renderedMarkdownRoots: replies,
          scrolledTo: element.scrollTop,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight
        }
      })
      result.scrollFps = result.scroll?.fps ?? null
      // What the same loop reads with nothing moving. Without this, a machine- or compositor-imposed
      // ceiling is indistinguishable from an app that cannot keep up while scrolling.
      result.idleFps = await page.evaluate(async () => {
        const deltas = []
        let previous = performance.now()
        const start = performance.now()
        while (performance.now() - start < 2000) {
          await new Promise((resolve) => requestAnimationFrame(resolve))
          const now = performance.now()
          deltas.push(now - previous)
          previous = now
        }
        const measured = deltas.slice(2)
        const total = measured.reduce((sum, value) => sum + value, 0)
        return total > 0 ? Math.round((measured.length / total) * 1000) : null
      })
    }

    await page.waitForTimeout(1200)
    result.memoryMb = rssTree(stream.pid)
    result.loadPerCore = loadPerCore
    result.otherPureScience = otherPureScience
  } catch (error) {
    result.error = String(error && error.message ? error.message : error)
    result.spawnToTrayMs = marks['tray-created'] ?? null
  } finally {
    try {
      if (application) await application.close()
    } catch {
      /* closing a crashed application is not a measurement */
    }
    // Playwright's close() leaves the renderer/GPU helpers behind often enough that a few runs in a
    // row measure an app competing with its own corpses: the first reading after a leak read 10635 ms
    // while the same build read 2610 ms with a clean machine. Kill the tree, then wait for it to die.
    const pid = marks.mainPid
    await new Promise((r) => setTimeout(r, 400))
    if (pid) {
      try {
        spawnSync('pkill', ['-P', String(pid)])
        spawnSync('kill', ['-9', String(pid)])
      } catch {
        /* already gone is the desired state */
      }
    }
  }

  return result
}

// One profile, several launches. A profile created per run would measure database creation and
// migrations — a first-launch cost no reader pays twice — and would swamp the renderer difference
// P15 is about. The warm-up launch builds that state and is not counted.
const roots = PROFILE
  ? {
      root: PROFILE,
      configRoot: join(PROFILE, 'config'),
      dataRoot: join(PROFILE, 'data'),
      userDataRoot: join(PROFILE, 'userdata')
    }
  : makeRoots('profile')
const warmup = await runOnce(0, roots)
if (warmup.error) {
  console.error(`WARMUP FAILED: ${warmup.error}`)
  process.exitCode = 1
}
const results = []
for (let i = 1; i <= RUNS; i += 1) {
  const r = await runOnce(i, roots)
  results.push(r)
  console.log(JSON.stringify(r))
}
if (!PROFILE) rmSync(roots.root, { recursive: true, force: true })

const pick = (k) => results.map((r) => r[k]).filter((v) => typeof v === 'number')
const summary = {}
for (const k of [
  'spawnToWindowMs',
  'spawnToTrayMs',
  'spawnToInteractiveMs',
  'hydratedMs',
  'hydrationDurationMs',
  'sessionOpenMs',
  'scrollFps',
  'idleFps',
  'memoryMb'
]) {
  const v = pick(k)
  summary[k] = v.length
    ? { median: median(v), runs: v }
    : { median: null, runs: [], note: 'no reading' }
}
summary.failures = results.filter((r) => r.error).length
// A run measured while another PureScience instance was resident, or at high load, is not comparable
// with a quiet one: the same build read 1446 ms quiet and 3039 ms busy on 2026-12-05.
const suspect = results.filter((r) => (r.loadPerCore ?? 0) > 0.5 || (r.otherPureScience ?? 0) > 0)
summary.environment = {
  suspectRuns: suspect.length,
  note:
    suspect.length > 0
      ? 'measured beside other PureScience instances or at load > 0.5/core — do not compare across sessions'
      : 'clean'
}
console.log('\nSUMMARY ' + JSON.stringify(summary))
writeFileSync(
  join(tmpdir(), 'ps-startup-timeline-last.json'),
  JSON.stringify({ at: new Date().toISOString(), cwd: APP_ROOT, results, summary }, null, 2)
)
// A median over nothing is not a reading: refuse to report a number the launch never gave.
if (pick('spawnToInteractiveMs').length !== RUNS) {
  console.error(`\nNO READING: ${results.find((r) => r.error)?.error ?? 'no successful run'}`)
  process.exitCode = 1
}
