// CSV parse cost instrument (W0/N2, the "open a big table" question).
//
// The product parses CSV in exactly two places, and they do different amounts of work:
//   artifact-preview.tsx  (the chat chip)   → parses the whole preview content, no row cap
//   previews/renderers/CsvPreview.tsx       → parses header + VISIBLE_ROWS + 1 probe (preview: 102)
// Both are fed by the same byte ceiling (PREVIEW_TEXT_MAX_BYTES = 1 MiB), so the question
// "should the chip get a row bound?" is a question about milliseconds, not about safety.
// This instrument answers it with a number.
//
// It is a Node micro-benchmark of papaparse (the same version the renderer bundles), NOT a
// real-window reading: no DOM, no React, no IPC. It says what the parse itself costs; the
// window-level reading (click → interactive, peak process-tree memory) lives in
// docs/evidence/2026-12-04-baseline.md §四 and is taken separately on a real instance.
//
// Usage: node scripts/perf/csv-parse-cost.mjs [kilobytes] [runs]
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse } = require('papaparse')

const kilobytes = Number(process.argv[2] ?? 1024)
const runs = Number(process.argv[3] ?? 5)
if (!Number.isFinite(kilobytes) || kilobytes <= 0 || !Number.isFinite(runs) || runs < 1) {
  console.error('usage: node scripts/perf/csv-parse-cost.mjs [kilobytes] [runs]')
  process.exit(2)
}

const header = 'label,accession,entry_name,organism,genus'
const row = (index) =>
  `NIF${index},Q${100000 + index},NIF3_TEST_${index},Example species ${index},Example`
const target = kilobytes * 1024

const lines = []
let size = header.length + 1
while (size < target) {
  const line = row(lines.length + 1)
  lines.push(line)
  size += line.length + 1
}
const content = [header, ...lines].join('\n')

console.log(
  `content: ${(content.length / 1024).toFixed(0)} KiB, data rows: ${lines.length}, runs: ${runs}`
)

const time = (label, options) => {
  parse(content, { ...options }) // warm-up, not sampled
  const samples = []
  let parsedRows = 0
  for (let index = 0; index < runs; index += 1) {
    const startedAt = process.hrtime.bigint()
    const out = parse(content, { ...options })
    const milliseconds = Number(process.hrtime.bigint() - startedAt) / 1e6
    parsedRows = out.data.length
    samples.push(milliseconds)
  }
  samples.sort((left, right) => left - right)
  const median = samples[Math.floor(samples.length / 2)]
  console.log(
    `${label}: median ${median.toFixed(1)} ms (min ${samples[0].toFixed(1)}, max ${samples.at(-1).toFixed(1)}), parsed rows ${parsedRows}`
  )
}

// The chat chip today: the whole preview content, no row cap.
time('chip (full parse, no row cap)', { delimiter: undefined, skipEmptyLines: true })
// The preview workbench: header + VISIBLE_ROWS + 1 existence probe.
time('workbench (preview: 102)', { delimiter: undefined, skipEmptyLines: true, preview: 102 })
