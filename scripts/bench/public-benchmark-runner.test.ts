import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

// The scoring half of the benchmark runner is the part a reader will recompute against a committed log,
// so it is pinned here: same log in, same numbers out, no network and no model.
const run = promisify(execFile)
const runner = resolve(process.cwd(), 'scripts/bench/public-benchmark-runner.mjs')

const record = (id: string, expected: string, content: string): string =>
  JSON.stringify({
    index: 0,
    id,
    expected,
    predicted: null,
    content,
    status: 200,
    ms: 100,
    request: { model: 'test' },
    responseText: '{}'
  })

describe('public-benchmark-runner scoring', () => {
  it('derives the score and the per-option breakdown from a log alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-bench-'))
    const log = join(dir, 'run.jsonl')
    writeFileSync(
      log,
      [
        record('q1', 'A', 'ANSWER: A'),
        record('q2', 'B', 'ANSWER: C'),
        // A model that thinks out loud twice: the LAST ANSWER token is the answer, by rule.
        record('q3', 'C', 'Considering B… no. ANSWER: B\nANSWER: C'),
        // No token at all: unparseable, never guessed.
        record('q4', 'D', 'The correct option depends on the patient.')
      ].join('\n'),
      'utf8'
    )

    const { stdout } = await run(process.execPath, [runner, '--score-from', log])

    const summary = JSON.parse(stdout) as {
      total: number
      correct: number
      accuracy: number
      unparseable: number
      perOption: Record<string, { total: number; correct: number }>
      wrong: string[]
    }
    expect(summary.total).toBe(4)
    expect(summary.correct).toBe(2)
    expect(summary.accuracy).toBe(0.5)
    expect(summary.unparseable).toBe(1)
    expect(summary.wrong).toEqual(['q2', 'q4'])
    expect(summary.perOption.C).toEqual({ total: 1, correct: 1 })
    expect(summary.perOption.D).toEqual({ total: 1, correct: 0 })
  })

  it('refuses to run items without a provider configured, instead of producing a zero score', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-bench-'))
    const items = join(dir, 'items.jsonl')
    writeFileSync(
      items,
      `${JSON.stringify({ id: 'q1', question: 'x', options: { A: 'a' }, answer: 'A' })}\n`,
      'utf8'
    )

    const env = { ...process.env }
    delete env.PS_BENCH_BASE_URL
    delete env.PS_BENCH_API_KEY
    delete env.PS_BENCH_MODEL

    await expect(
      run(process.execPath, [runner, '--items', items, '--out', join(dir, 'x.jsonl')], { env })
    ).rejects.toThrow(/PS_BENCH_BASE_URL, PS_BENCH_API_KEY and PS_BENCH_MODEL/)
  })
})
