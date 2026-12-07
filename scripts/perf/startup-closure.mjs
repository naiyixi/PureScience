#!/usr/bin/env node
// Two different measurements, because the two processes are wired differently and one number would lie:
//
//   main      REACHABLE bytes — every module the process can load, lazy or not. Its entry is a launcher
//             whose 55 requires all sit inside dynamic-import wrappers, so nothing syntactic can tell what
//             a cold start really pulls in; this is a code-size ceiling (nothing may be added without
//             either deleting something or raising the ceiling in a reviewable diff), not a startup figure.
//   renderer  CLOSURE bytes — entry chunk plus static ESM edges. The renderer bundle keeps `import()`
//             dynamic, so this one does measure what a cold start parses, and deferring a library through
//             `import()` genuinely lowers it.
//
// Neither can see a first-paint dependency moved into a lazy chunk. That is what the release checklist's
// real first-screen run per wave is for.
//
// Usage:
//   node scripts/perf/startup-closure.mjs                # print the reading
//   node scripts/perf/startup-closure.mjs --json         # machine-readable
//   node scripts/perf/startup-closure.mjs --check        # compare against the budget, exit 1 on regression
//   node scripts/perf/startup-closure.mjs --write-budget # lower the budget to today's reading
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain Node ESM script run by hand and
   by CI, not part of the TS source tree; the shapes are documented in the JSDoc above each function. */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const mainDir = join(root, 'out/main')
const rendererDir = join(root, 'out/renderer')
const budgetPath = join(root, 'scripts/perf/startup-closure-budget.json')

// `require("./x.js")` in the CJS main bundle, `from "./x.js"` in the ESM renderer bundle. The negative
// lookahead keeps `import("./x.js")` (deferred) out of the closure.
const STATIC_EDGE = /(?:require\(\s*|(?<!\w)from\s*|(?<!\w)import\s*)["'](\.\/[^"']+?\.js)["']/g
// The CJS main bundle compiles `await import("./x.js")` into `Promise.resolve().then(() => require("..."))`.
// Those are lazy at runtime, so they must not be counted — the whole point of the guard is that deferring
// a module lowers the number. Strip the wrapper before looking for edges.
const REACHABLE_EDGE = /require\(\s*["'](\.\/[^"']+?\.js)["']/g

/** Reads a chunk's ESM static edges (`import("./x.js")` excluded); tolerates a file vanishing mid-run. */
function staticEdges(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const edges = new Set()
  for (const match of text.matchAll(STATIC_EDGE)) edges.add(resolve(dirname(file), match[1]))
  return [...edges]
}

/** Reads every edge, lazy or not, for the reachable-bytes reading. */
function allEdges(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const edges = new Set()
  for (const match of text.matchAll(REACHABLE_EDGE)) edges.add(resolve(dirname(file), match[1]))
  return [...edges]
}

/**
 * Walks the graph from `entry`.
 * @param {(file: string) => string[]} edges
 */
function walk(entry, edges) {
  if (!entry || !existsSync(entry)) return { chunks: 0, bytes: 0, missing: entry }
  const seen = new Set()
  const queue = [entry]
  let bytes = 0
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    try {
      bytes += statSync(file).size
    } catch {
      continue
    }
    queue.push(...edges(file))
  }
  return { chunks: seen.size, bytes }
}

/** The renderer entry is the first <script type="module" src> in the built document. */
function rendererEntry() {
  const html = join(rendererDir, 'index.html')
  if (!existsSync(html)) return undefined
  const match = readFileSync(html, 'utf8').match(/<script[^>]+src="\.?\/?(assets\/[^"]+\.js)"/)
  return match ? join(rendererDir, match[1]) : undefined
}

/** The launcher's own dynamic imports: the two modules it awaits before the app exists. */
function startupRoots() {
  return ['app-startup-', 'single-instance-']
    .map((prefix) =>
      readdirSync(mainDir).find((name) => name.startsWith(prefix) && name.endsWith('.js'))
    )
    .filter((name) => name !== undefined)
    .map((name) => join(mainDir, name))
}

/** Walks from several roots at once, deduplicating what they share. */
function walkAll(entries, edges) {
  const seen = new Set()
  const queue = entries.filter((entry) => existsSync(entry))
  let bytes = 0
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    try {
      bytes += statSync(file).size
    } catch {
      continue
    }
    queue.push(...edges(file))
  }
  return { chunks: seen.size, bytes }
}

const read = {
  main: walk(join(mainDir, 'index.js'), allEdges),
  mainStartup: walkAll(startupRoots(), allEdges),
  renderer: walk(rendererEntry(), staticEdges),
  // Assets the document itself pulls in (CSS, fonts, wasm) count toward a cold start too.
  rendererAssetsBytes: existsSync(join(rendererDir, 'assets'))
    ? readdirSync(join(rendererDir, 'assets'))
        .filter((name) => /\.(css|wasm|woff2?)$/.test(name))
        .reduce((sum, name) => sum + statSync(join(rendererDir, 'assets', name)).size, 0)
    : 0
}
read.total = read.main.bytes + read.renderer.bytes + read.rendererAssetsBytes

const args = new Set(process.argv.slice(2))
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`

if (args.has('--json')) {
  process.stdout.write(`${JSON.stringify(read, null, 2)}\n`)
} else {
  console.log(
    `main reachable     ${read.main.chunks} chunks  ${read.main.bytes} B  (${mb(read.main.bytes)})`
  )
  console.log(
    `  \u2514 launcher     ${read.mainStartup.chunks} chunks  ${read.mainStartup.bytes} B  (${mb(read.mainStartup.bytes)})  <- the two modules index.js awaits; the weight arrives through their injected deps, not here`
  )
  console.log(
    `renderer closure ${read.renderer.chunks} chunks  ${read.renderer.bytes} B  (${mb(read.renderer.bytes)})`
  )
  console.log(`assets         ${read.rendererAssetsBytes} B  (${mb(read.rendererAssetsBytes)})`)
  console.log(`TOTAL         ${read.total} B  (${mb(read.total)})`)
}

if (args.has('--write-budget')) {
  writeFileSync(
    budgetPath,
    `${JSON.stringify({ note: 'Cold-start closure budget. Regenerate only by lowering it — see --write-budget.', total: read.total, main: read.main.bytes, renderer: read.renderer.bytes, assets: read.rendererAssetsBytes }, null, 2)}\n`
  )
  console.log(`budget lowered to ${read.total} B`)
}

if (args.has('--check')) {
  if (!existsSync(budgetPath)) {
    console.error(`no budget at ${budgetPath}; run --write-budget once and commit it`)
    process.exit(1)
  }
  const budget = JSON.parse(readFileSync(budgetPath, 'utf8'))
  // The ceiling only ratchets down; the tolerance exists so ordinary feature work does not have to
  // negotiate with a guard on every commit. A wave end runs --write-budget to tighten it again.
  const ceiling = Math.floor(budget.total * (1 + (budget.tolerance ?? 0)))
  if (read.total > ceiling) {
    console.error(
      `startup closure grew: ${read.total} B > ceiling ${ceiling} B (+${read.total - ceiling} B over, ` +
        `budget ${budget.total} B + ${Math.round((budget.tolerance ?? 0) * 100)}% tolerance).\n` +
        'Either load the new module lazily or, if the growth is intended, raise the budget in the same\n' +
        'commit and say why in the message — a silent ceiling bump is what this guard exists to stop.'
    )
    process.exit(1)
  }
  console.log(
    `startup closure ${read.total} B <= ceiling ${ceiling} B (headroom ${ceiling - read.total} B)`
  )
}
