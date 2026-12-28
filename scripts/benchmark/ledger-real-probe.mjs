/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain Node ESM probe run by hand */
// PB-7 real-model probe for the Evidence Ledger compaction path.
//
// Exercises `compactTranscriptAsync` + `createEvidenceLedgerSummarizer` (the exact functions the built-in
// runtime composition wires) against the real DeepSeek API, with a synthetic 14-turn transcript whose early
// turns carry an identifier (PMID), a corrected number (IC50), a p value and a negative finding. Prints
// whether the folded turns were replaced by a model-written Evidence Ledger (status / ledgerFallback /
// preserved facts) so PB-4's mock-only coverage is backed by a real reading.
//
//   node scripts/benchmark/ledger-real-probe.mjs

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const repoRoot = resolve(new URL('../..', import.meta.url).pathname)
const outDir = join(repoRoot, 'out/bench')
const bundlePath = join(outDir, 'ledger-probe.cjs')

const apiKey = (() => {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY.trim()
  const envFile = join(homedir(), '.hermes/.env')
  if (existsSync(envFile)) {
    const match = readFileSync(envFile, 'utf8').match(/^DEEPSEEK_API_KEY=(.+)$/m)
    if (match) return match[1].trim()
  }
  return ''
})()

const entryPath = join(outDir, 'ledger-probe-entry.ts')
mkdirSync(outDir, { recursive: true })
writeFileSync(
  entryPath,
  [
    "export { compactTranscriptAsync } from '../../src/main/agent-runtime/compaction'",
    "export { createEvidenceLedgerSummarizer } from '../../src/main/acp/builtin-evidence-ledger'",
    ''
  ].join('\n'),
  'utf8'
)
execFileSync(
  join(repoRoot, 'node_modules/.bin/esbuild'),
  [
    entryPath,
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--target=node22',
    '--outfile=' + bundlePath
  ],
  { stdio: 'inherit' }
)
const { createRequire } = await import('node:module')
const require = createRequire(import.meta.url)
const { compactTranscriptAsync, createEvidenceLedgerSummarizer } = require(bundlePath)

const filler = (tag) =>
  `${tag}：本段为长会话填充记录，用于把早期轮次挤出上下文窗口。` + '数据行 '.repeat(220)

const entries = [
  { role: 'user', turn: 1, text: '查 T7 RNA 聚合酶 P00573 的读数，并整理成方案。' },
  {
    role: 'tool',
    turn: 1,
    toolName: 'connector_genes_get_uniprot_entries',
    text: '{"accession":"P00573","length":883,"mass":98855,"ec":"2.7.7.6","endpoint":"rest.uniprot.org"}'
  },
  {
    role: 'assistant',
    turn: 1,
    text: 'P00573：长度 883 aa、分子量 98,855 Da、EC 2.7.7.6；取数端点 rest.uniprot.org。文献核实：PMID: 3026048 给出 T7 RNAP 的启动子特异性。'
  },
  { role: 'user', turn: 2, text: '拟合 IC50，注意 4PL 的 midpoint 不是 50% 存活点。' },
  {
    role: 'assistant',
    turn: 2,
    text: '修正：4PL 的 midpoint 是渐近线中点（对应 61.4% 存活率），IC50 由 117.2 mM 修正为 147.34 mM；两个定义已同步改掉。质控阈值：R² ≥ 0.98，残余标准误 < 0.05。'
  },
  {
    role: 'tool',
    turn: 2,
    toolName: 'notebook_execute',
    text: 'p = 0.003（双尾 Welch t 检验，n=12 vs n=12）。阴性发现：未观察到脱靶切割（GUIDE-seq 背景内，检出 0 个 off-target 位点）。'
  },
  { role: 'user', turn: 3, text: filler('T3') },
  { role: 'assistant', turn: 3, text: filler('T3') },
  { role: 'user', turn: 4, text: filler('T4') },
  { role: 'assistant', turn: 4, text: filler('T4') },
  { role: 'user', turn: 5, text: filler('T5') },
  { role: 'assistant', turn: 5, text: filler('T5') },
  { role: 'user', turn: 6, text: '总结现在的进展。' },
  {
    role: 'assistant',
    turn: 6,
    text: '已完成 P00573 读数、IC50 修正与脱靶阴性结论，下一步写方案。'
  }
]

const target = {
  providerName: 'deepseek',
  url: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-chat',
  key: apiKey
}

const started = Date.now()
const result = await compactTranscriptAsync(entries, {
  maxCharacters: 4000,
  keepTailTurns: 2,
  elideToolOutputCharacters: 0,
  summarizeFolded: createEvidenceLedgerSummarizer(target),
  // Production deadline is 20 s (EVIDENCE_LEDGER_SUMMARIZE_TIMEOUT_MS); kept as-is to measure the real path.
  summarizeTimeoutMs: 20_000
})
const elapsedMs = Date.now() - started

const ledgerEntry = result.entries.find((entry) => entry.ledger === true)
const ledgerText = ledgerEntry?.text ?? ''
const facts = ['3026048', '147.34', 'p = 0.003', '脱靶', '未观察到']
const report = {
  at: new Date().toISOString(),
  model: target.model,
  elapsedMs,
  status: result.status,
  ledgerFallback: result.ledgerFallback ?? null,
  foldedTurns: result.folded.map((folded) => folded.turn),
  entryCountBefore: entries.length,
  entryCountAfter: result.entries.length,
  ledgerChars: ledgerText.length,
  ledgerHead: ledgerText.slice(0, 900),
  preservedFacts: Object.fromEntries(facts.map((fact) => [fact, ledgerText.includes(fact)])),
  entriesAfter: result.entries.map((entry) => ({
    role: entry.role,
    turn: entry.turn,
    ledger: entry.ledger === true,
    chars: entry.text.length
  }))
}
writeFileSync(join(outDir, 'ledger-real.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report, null, 2))
