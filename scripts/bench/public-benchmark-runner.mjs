#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- a plain node script: there are no
   types to annotate, and forcing JSDoc return types on every arrow would only add noise. */
// Public-benchmark runner: one item in, one model answer out, every byte of the exchange kept.
//
// Why this exists as a repo script rather than a notebook: an acceptance claim of the shape "we ran N
// items of benchmark X and scored Y" is only worth what its raw log is worth. So the log is the primary
// artifact — one JSONL line per item carrying the exact request body and the exact response body — and
// the score is derived from those lines afterwards, by `--score-from` as well, so anyone can recompute it
// without re-spending tokens.
//
// Honest labelling is enforced in the output: every summary carries `self_run: true` and a `provenance`
// block (endpoint host, model string, runner version, item file digest, date). Nothing in this script
// knows how to produce a "ranking"; it produces one number on one subset, with its log.
//
// Usage:
//   node scripts/bench/public-benchmark-runner.mjs \
//     --items /tmp/cmb-probe/items.jsonl --bench cmb-exam-test-choice --limit 25 \
//     --out docs/bench-runs/2026-12-08-cmb-25.jsonl \
//     --summary docs/bench-runs/2026-12-08-cmb-25.summary.json
//
//   # Recompute the score from an existing log (no network, no tokens):
//   node scripts/bench/public-benchmark-runner.mjs --score-from docs/bench-runs/2026-12-08-cmb-25.jsonl
//
// Item shape (JSONL, one per line):
//   { "id": "cmb-0001", "question": "...", "options": {"A": "...", "B": "..."}, "answer": "B" }
//
// Environment:
//   PS_BENCH_BASE_URL   OpenAI-compatible base, e.g. https://api.deepseek.com/v1   (required to run)
//   PS_BENCH_API_KEY    key for that base                                            (required to run)
//   PS_BENCH_MODEL      model string, e.g. deepseek-chat                            (required to run)

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const RUNNER_VERSION = 'public-benchmark-runner/1'

// One fixed instruction for every item: the log is only comparable across items if the prompt shape is.
const SYSTEM_PROMPT = [
  'You are answering a multiple-choice exam item.',
  'Reply with exactly one line in the form: ANSWER: <letter>',
  'No explanation, no restating the question.'
].join(' ')

const argOf = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  return process.argv[index + 1] ?? fallback
}

const hasFlag = (name) => process.argv.includes(`--${name}`)

const sha256 = (text) => createHash('sha256').update(text).digest('hex')

const readItems = (path) => {
  const raw = readFileSync(path, 'utf8')
  const items = raw
    .split('\n')
    .filter((line) => line.trim())
    .map((line, index) => {
      try {
        return JSON.parse(line)
      } catch (error) {
        throw new Error(`items line ${index + 1} is not JSON: ${error.message}`)
      }
    })
  return { items, digest: sha256(raw) }
}

const buildUserPrompt = (item) => {
  const options = Object.entries(item.options ?? {})
    .map(([letter, text]) => `${letter}. ${text}`)
    .join('\n')
  return `${item.question}\n\n${options}`
}

// The answer is read from the model's text with a rule that is stated up front and applied uniformly:
// the LAST `ANSWER:` token wins (a model that thinks out loud sometimes repeats itself), and only the
// first capital letter of that token counts. A response with no such token is `unparseable`, never
// guessed — a guess here would be the benchmark lying about its own score.
const parseAnswer = (text) => {
  const matches = [...String(text ?? '').matchAll(/ANSWER\s*[:：]\s*([A-Z])/g)]
  return matches.length ? matches[matches.length - 1][1] : null
}

const callModel = async ({ baseUrl, apiKey, model, item, timeoutMs }) => {
  const body = {
    model,
    temperature: 0,
    max_tokens: 64,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(item) }
    ]
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = Date.now()
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const text = await response.text()
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    return {
      status: response.status,
      ms: Date.now() - startedAt,
      body,
      responseText: text,
      content: parsed?.choices?.[0]?.message?.content ?? null,
      usage: parsed?.usage ?? null,
      modelReported: parsed?.model ?? null
    }
  } finally {
    clearTimeout(timer)
  }
}

const scoreFromRecords = (records) => {
  const scored = records.map((record) => {
    const predicted = record.predicted ?? parseAnswer(record.content)
    return {
      id: record.id,
      expected: record.expected,
      predicted,
      correct: predicted !== null && predicted === record.expected,
      unparseable: predicted === null,
      ms: record.ms
    }
  })
  const total = scored.length
  const correct = scored.filter((row) => row.correct).length
  const unparseable = scored.filter((row) => row.unparseable).length
  return {
    total,
    correct,
    accuracy: total ? correct / total : 0,
    unparseable,
    // Reported by option letter, because a benchmark with a lopsided subject mix can look balanced in
    // aggregate while being carried by one option.
    perOption: scored.reduce((accumulator, row) => {
      const key = row.expected
      accumulator[key] = accumulator[key] ?? { total: 0, correct: 0 }
      accumulator[key].total += 1
      if (row.correct) accumulator[key].correct += 1
      return accumulator
    }, {}),
    wrong: scored.filter((row) => !row.correct).map((row) => row.id)
  }
}

const main = async () => {
  const scoreFrom = argOf('score-from')
  if (scoreFrom) {
    const records = readFileSync(scoreFrom, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
    const summary = scoreFromRecords(records)
    console.log(JSON.stringify({ source: scoreFrom, ...summary }, null, 2))
    return
  }

  const itemsPath = argOf('items')
  if (!itemsPath) throw new Error('--items is required (or pass --score-from <log.jsonl>)')
  const bench = argOf('bench', 'unnamed-bench')
  const limit = Number(argOf('limit', '25'))
  const timeoutMs = Number(argOf('timeout-ms', '120000'))
  const outPath = argOf(
    'out',
    `docs/bench-runs/${new Date().toISOString().replace(/[:.]/g, '-')}-${bench}.jsonl`
  )
  const summaryPath = argOf('summary', `${outPath.replace(/\.jsonl$/, '')}.summary.json`)

  const baseUrl = process.env.PS_BENCH_BASE_URL
  const apiKey = process.env.PS_BENCH_API_KEY
  const model = process.env.PS_BENCH_MODEL
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      'PS_BENCH_BASE_URL, PS_BENCH_API_KEY and PS_BENCH_MODEL must be set to run items'
    )
  }

  const { items, digest } = readItems(itemsPath)
  const selected = items.slice(0, limit)
  mkdirSync(dirname(outPath), { recursive: true })
  if (existsSync(outPath) && !hasFlag('append')) writeFileSync(outPath, '')

  const provenance = {
    bench,
    runner: RUNNER_VERSION,
    itemsFile: { path: itemsPath, sha256: digest, available: items.length },
    subset: selected.length,
    endpointHost: new URL(baseUrl).host,
    model,
    startedAt: new Date().toISOString(),
    selfRun: true,
    note: 'Self-run subset for acceptance. Not an official benchmark result and not a ranking.'
  }

  const records = []
  for (const [index, item] of selected.entries()) {
    const result = await callModel({ baseUrl, apiKey, model, item, timeoutMs })
    const predicted = parseAnswer(result.content)
    const record = {
      index,
      id: item.id,
      expected: item.answer,
      predicted,
      content: result.content,
      status: result.status,
      ms: result.ms,
      usage: result.usage,
      modelReported: result.modelReported,
      // Both bodies, verbatim: the request the model saw and the response it gave.
      request: result.body,
      responseText: result.responseText
    }
    records.push(record)
    appendFileSync(outPath, `${JSON.stringify(record)}\n`)
    process.stderr.write(
      `[bench] ${index + 1}/${selected.length} ${item.id} expected=${item.answer} predicted=${predicted ?? 'unparseable'} ${result.status} ${result.ms}ms\n`
    )
  }

  const summary = {
    ...provenance,
    finishedAt: new Date().toISOString(),
    ...scoreFromRecords(records)
  }
  writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`)
  console.log(
    `[bench] ${bench}: ${summary.correct}/${summary.total} correct (accuracy ${(summary.accuracy * 100).toFixed(1)}%), unparseable=${summary.unparseable}\n[bench] log=${outPath}\n[bench] summary=${summaryPath}`
  )
}

main().catch((error) => {
  console.error(`[bench] failed: ${error.message}`)
  process.exit(1)
})
