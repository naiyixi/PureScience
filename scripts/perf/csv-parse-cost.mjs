// CSV parse cost instrument (W0/N2, the "open a big table" question).
//
// The product parses CSV in exactly two places, and they are fed different byte ceilings:
//   artifact-preview.tsx  (the chat chip)  → ARTIFACT_PREVIEW_BYTES = 32 KiB of text, then a FULL parse (no row cap)
//   previews/renderers/CsvPreview.tsx      → PREVIEW_TEXT_MAX_BYTES = 1 MiB of text, then `preview: 102`
//
// So "should the chip get a row bound?" is a question about milliseconds at a 32 KiB ceiling,
// not about safety. This instrument answers it with a number, at each surface's own ceiling.
//
// It is a Node micro-benchmark of papaparse (the same version the renderer bundles), NOT a
// real-window reading: no DOM, no React, no IPC. It says what the parse itself costs; the
// window-level reading (click → interactive, peak process-tree memory) lives in
// docs/evidence/2026-12-04-baseline.md §四 and is taken separately on a real instance.
//
// Usage: node scripts/perf/csv-parse-cost.mjs [runs]
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { parse } = require('papaparse')

const runs = Number(process.argv[2] ?? 7)
if (!Number.isFinite(runs) || runs < 1) {
  console.error('usage: node scripts/perf/csv-parse-cost.mjs [runs]')
  process.exit(2)
}

// Kept in step with the renderer by the two constants named in the header.
const CHIP_BYTES = 32768
const WORKBENCH_BYTES = 1024 * 1024

const header = 'label,accession,entry_name,organism,genus'
const row = (index) =>
  `NIF${index},Q${100000 + index},NIF3_TEST_${index},Example species ${index},Example`

const buildContent = (targetBytes) => {
  const lines = []
  let size = header.length + 1
  while (size < targetBytes) {
    const line = row(lines.length + 1)
    lines.push(line)
    size += line.length + 1
  }
  return { content: [header, ...lines].join('\n'), dataRows: lines.length }
}

const time = (label, content, dataRows, options) => {
  parse(content, { ...options }) // warm-up, not sampled
  const samples = []
  let parsedRows = 0
  for (let index = 0; index < runs; index += 1) {
    const startedAt = process.hrtime.bigint()
    const out = parse(content, { ...options })
    samples.push(Number(process.hrtime.bigint() - startedAt) / 1e6)
    parsedRows = out.data.length
  }
  samples.sort((left, right) => left - right)
  const median = samples[Math.floor(samples.length / 2)]
  console.log(
    `${label}: ${(content.length / 1024).toFixed(0)} KiB / ${dataRows} data rows → median ${median.toFixed(2)} ms ` +
      `(min ${samples[0].toFixed(2)}, max ${samples.at(-1).toFixed(2)}), parsed rows ${parsedRows}`
  )
}

const chip = buildContent(CHIP_BYTES)
time('chip (full parse, no row cap, 32 KiB ceiling)', chip.content, chip.dataRows, {
  delimiter: undefined,
  skipEmptyLines: true
})

const workbench = buildContent(WORKBENCH_BYTES)
time('workbench (preview: 102, 1 MiB ceiling)', workbench.content, workbench.dataRows, {
  delimiter: undefined,
  skipEmptyLines: true,
  preview: 102
})
