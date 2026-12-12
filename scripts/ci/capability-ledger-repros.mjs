#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */

// Runs the offline half of the capability ledger's `repro` table.
//
// Why this exists: the ledger's whole claim is "here is the command that proves it". A command that
// errors as written (grep -c returning 1 when it finds nothing, a `gh --json` field that does not
// exist, a placeholder argument) turns that claim into decoration — the reader cannot tell "this
// capability is unverified" from "this command was never run". The 2026-12-03 sweep found three of
// those and four more that would mislead (a "zero hits" search that printed another file's mention),
// so every entry now carries a kind and, where a specific reading is the point, the expected text.
//
// Kinds:
//   offline  runnable here, no network and no window — this script executes these
//   gh       needs an authenticated `gh`; CI has no token, so it is listed, not run
//   network  needs the mirror / GitHub to answer
//   history  needs tags, i.e. a full clone — CI checks out depth 1 and has none
//   window   a Playwright spec that drives the packaged app
//   manual   would recurse (the ledger's own guard) or needs an input the repo cannot carry
//
// Usage: node scripts/ci/capability-ledger-repros.mjs [--json] [--id N13] [--all]

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const REPRO_KINDS = ['offline', 'gh', 'network', 'window', 'history', 'manual']

const readLedger = () => JSON.parse(readFileSync(join(root, 'docs/capability-ledger.json'), 'utf8'))

const runOne = (command, timeoutMs = 120_000) => {
  const shell = process.platform === 'win32' ? undefined : '/bin/bash'
  try {
    const stdout = execSync(command, {
      cwd: root,
      encoding: 'utf8',
      timeout: timeoutMs,
      shell,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { code: 0, output: stdout }
  } catch (error) {
    const stdout = typeof error.stdout === 'string' ? error.stdout : ''
    const stderr = typeof error.stderr === 'string' ? error.stderr : ''
    const code = typeof error.status === 'number' ? error.status : 1
    return { code, output: `${stdout}${stderr}`, timedOut: error.killed === true }
  }
}

const firstLine = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)[0] ?? ''

const lastLine = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1) ?? ''

// A gate that fails with "Command failed" and a truncated JSON blob costs more than the fix: the row id is
// the only thing the reader needs, so name the failing rows and their last output line.
export const summarizeFailures = (rows = []) =>
  rows
    .filter((row) => row.ok === false)
    .map((row) => `${row.id} \`${row.cmd}\` -> ${lastLine(row.output ?? '')}`)
    .join(' | ')

export const verifyRepro = (entry) => {
  const result = runOne(entry.cmd)
  const output = result.output ?? ''
  if (result.timedOut) return { ok: false, reason: 'timed out', output }
  if (result.code !== 0) return { ok: false, reason: `exit ${result.code}`, output }
  if (entry.expect) {
    const pattern = new RegExp(entry.expect, 'm')
    if (!pattern.test(output)) return { ok: false, reason: `expected /${entry.expect}/`, output }
  }
  return { ok: true, reason: 'ok', output }
}

const main = () => {
  const argv = process.argv.slice(2)
  const asJson = argv.includes('--json')
  const onlyIndex = argv.indexOf('--id')
  const onlyId = onlyIndex >= 0 ? argv[onlyIndex + 1] : undefined

  const ledger = readLedger()
  const rows = []
  for (const item of ledger.items) {
    if (onlyId && item.id !== onlyId) continue
    for (const entry of item.repro) {
      if (entry.kind !== 'offline') {
        rows.push({ id: item.id, cmd: entry.cmd, kind: entry.kind, ok: null, reason: 'not run' })
        continue
      }
      if (process.platform === 'win32') {
        rows.push({ id: item.id, cmd: entry.cmd, kind: entry.kind, ok: null, reason: 'posix only' })
        continue
      }
      const result = verifyRepro(entry)
      rows.push({ id: item.id, cmd: entry.cmd, kind: entry.kind, ...result })
    }
  }

  const failed = rows.filter((row) => row.ok === false)
  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, rows }, null, 2)}\n`)
  } else {
    for (const row of rows) {
      const mark = row.ok === true ? 'ok  ' : row.ok === false ? 'FAIL' : 'skip'
      process.stdout.write(`${mark} ${row.id.padEnd(4)} ${row.kind.padEnd(7)} ${row.cmd}\n`)
      if (row.ok === false)
        process.stdout.write(`     -> ${row.reason}: ${firstLine(row.output)}\n`)
    }
    const ran = rows.filter((row) => row.ok !== null).length
    process.stdout.write(
      `\n${ran} offline command(s) run, ${failed.length} failed; ` +
        `${rows.length - ran} skipped (kind / platform)\n`
    )
  }
  process.exit(failed.length === 0 ? 0 : 1)
}

if (process.argv[1] && process.argv[1].endsWith('capability-ledger-repros.mjs')) main()
