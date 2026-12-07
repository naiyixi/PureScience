#!/usr/bin/env node
// Measures the static load graph: every byte reachable from the main-process entry and the renderer
// document through written-down edges. Dynamic `import()` is excluded because the build really does defer
// it; a `require()` sitting inside a function body is *included*, which makes this a deliberate upper
// bound rather than a literal cold-start parse count (telling nesting depth apart in minified output is
// not reliable, and a guard that can be satisfied by wrapping a require in a function would be worthless).
// So the rule this enforces is exact: wire something eagerly and the number grows; defer it through
// `import()` and it shrinks. The byte count still cannot see a first-paint dependency moved into a lazy
// chunk, which is why the release checklist keeps one real first-screen run per wave.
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

/** Reads a chunk's static edges; tolerates the file disappearing between readdir and read. */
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

function closure(entry) {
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
    queue.push(...staticEdges(file))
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

const read = {
  main: closure(join(mainDir, 'index.js')),
  renderer: closure(rendererEntry()),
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
    `main graph        ${read.main.chunks} chunks  ${read.main.bytes} B  (${mb(read.main.bytes)})`
  )
  console.log(
    `renderer graph  ${read.renderer.chunks} chunks  ${read.renderer.bytes} B  (${mb(read.renderer.bytes)})`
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
