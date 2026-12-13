#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Every stable release has to say what is still not done, and say whether this version changed it.
//
// The capability ledger (`docs/capability-ledger.json`) already records which of the 34 capabilities are
// verified, partly done, or missing. What it does not record is the *per-release* answer a reader needs:
// for this version, was each open limitation looked at, and what was found? Until now that answer lived
// in a CHANGELOG sentence written from memory — issue #66's gap: "CHANGELOG 有成熟度块，但没有逐条复核到 commit
// 的机制". Two failures follow from that: a limitation can be carried for versions without anyone checking it
// is still true, and a limitation that has been fixed keeps being printed.
//
// This script is that mechanism, and it checks four things it can actually decide:
//   1. the review ledger covers *exactly* the capabilities the capability ledger calls partial or missing —
//      no orphan row (a row for something that is now verified would keep printing a fixed limitation),
//      no missing row (an open limitation nobody reviewed);
//   2. every row was reviewed for the version being released, on a dated review;
//   3. a `fixed` verdict names a commit that exists and is an ancestor of the released tree, *and* the
//      capability ledger agrees (a fix that leaves the ledger saying `partial` is a contradiction, not a
//      fix);
//   4. the CHANGELOG entry for that version carries the same rows, verdict for verdict — the release body is
//      composed from that entry (`scripts/release-notes.mjs`), so this is what keeps the page and the
//      CHANGELOG from drifting apart.
//
// What it cannot decide is whether a reviewer read the code carefully. It does not pretend to: an
// `unchanged` verdict needs a note naming the reading behind it, and the capability ledger's own `repro`
// commands (34 offline ones, run in CI) are what keep the underlying claims live.
//
// Usage:
//   node scripts/ci/known-limitations.mjs --version 3.1.1
//   node scripts/ci/known-limitations.mjs --version v3.1.1 --json
//   options: --root <dir> (default the repository this script lives in), --changelog <path>
//
// Exit codes: 0 every check passed, 1 named failures, 2 usage error.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(HERE, '..', '..')

/** `v3.1.1` and `3.1.1` are the same release. */
export const normaliseVersion = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^v/i, '')

const VERDICT_LABEL = { unchanged: '未变', narrowed: '收窄', fixed: '已修' }
const LABEL_VERDICT = { 未变: 'unchanged', 收窄: 'narrowed' }
const HEX = /^[0-9a-f]{7,40}$/i
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const REVIEW_HEADING = /^###\s+已知限制复核（v(\d+\.\d+\.\d+) · (\d{4}-\d{2}-\d{2})）\s*$/

/**
 * The review block inside one version's CHANGELOG section, or `null` when it has none.
 * Format (one line per capability, ids from the capability ledger):
 *   ### 已知限制复核（v3.1.1 · 2026-12-08）
 *   - N5：未变 —— 说明这次看到什么
 *   - N28：收窄 —— 说明缺口怎么变小了
 *   - N25：已修 a1b2c3d —— 说明修在哪
 * @param {string} changelog
 * @param {string} version
 * @returns {{ version: string, date: string, rows: Map<string, { verdict: string, commit: string | null }> } | null}
 */
export const parseChangelogReview = (changelog, version) => {
  const wanted = normaliseVersion(version)
  const lines = String(changelog).split('\n')
  const start = lines.findIndex((line) => line.startsWith(`## v${wanted}`))
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## v\d/.test(lines[i])) {
      end = i
      break
    }
  }
  const section = lines.slice(start, end)
  const headingAt = section.findIndex((line) => REVIEW_HEADING.test(line))
  if (headingAt < 0) return null
  const heading = section[headingAt].match(REVIEW_HEADING)
  // A capability added to the ledger after the release was reviewed has no truthful row date inside that
  // release's review. Rather than back-date it, the block may carry one `补记（YYYY-MM-DD）` line naming
  // the ids; rows whose date is that later date are then accepted, and only for the ids that line names.
  const addenda = new Set()
  for (const line of section) {
    if (!/补记/.test(line)) continue
    const date = line.match(/\d{4}-\d{2}-\d{2}/)?.[0]
    if (!date) continue
    for (const id of line.match(/N\d+/g) ?? []) addenda.add(`${id}|${date}`)
  }

  const rows = new Map()
  for (let i = headingAt + 1; i < section.length; i += 1) {
    const line = section[i]
    if (/^#{2,4}\s/.test(line)) break
    const row = line.match(/^-\s+(N\d+)：\s*(未变|收窄|已修\s+([0-9a-f]{7,40}))\s*(?:——\s*(.*))?$/i)
    if (!row) continue
    const label = row[2].startsWith('已修') ? 'fixed' : row[2]
    rows.set(row[1], {
      verdict: label === 'fixed' ? 'fixed' : LABEL_VERDICT[label],
      commit: row[3] ? row[3].toLowerCase() : null
    })
  }
  return { version: heading[1], date: heading[2], rows, addenda }
}

/**
 * Judge the review ledger for one release. Pure: filesystem and git are injected so a test can drive
 * every branch without a repository.
 * @param {{
 *   limitations: { schemaVersion?: number, items?: unknown[] },
 *   capabilities: { items?: { id: string, status: string }[] },
 *   version: string,
 *   changelog: string,
 *   exists: (path: string) => boolean,
 *   isAncestor: (commit: string) => boolean
 * }} input
 * @returns {{ ok: boolean, version: string, errors: string[], counts: { unchanged: number, narrowed: number, fixed: number } }}
 */
export const reviewLimitations = ({
  limitations,
  capabilities,
  version,
  changelog,
  exists,
  isAncestor
}) => {
  const wanted = normaliseVersion(version)
  const errors = []
  const counts = { unchanged: 0, narrowed: 0, fixed: 0 }
  if (wanted === '') errors.push('no version was given — a review is always for one release')

  const capabilityItems = Array.isArray(capabilities?.items) ? capabilities.items : []
  if (capabilityItems.length === 0) errors.push('the capability ledger has no items')
  const statusById = new Map(capabilityItems.map((item) => [item.id, item.status]))
  const openIds = capabilityItems
    .filter((item) => item.status !== 'verified')
    .map((item) => item.id)

  const items = Array.isArray(limitations?.items) ? limitations.items : []
  if (items.length === 0) errors.push('the review ledger has no items')

  const seen = new Set()
  for (const item of items) {
    const id = String(item?.id ?? '')
    const label = id === '' ? 'a row without an id' : id
    if (id === '' || !/^N\d+$/.test(id)) {
      errors.push(`${label} is not a capability id`)
      continue
    }
    if (seen.has(id)) errors.push(`${id} has two review rows`)
    seen.add(id)
    if (!statusById.has(id)) {
      errors.push(`${id} is reviewed but the capability ledger does not have it`)
      continue
    }
    const status = statusById.get(id)
    if (status === 'verified') {
      // The two files are locked to the *same* release on purpose (`the shipped review ledger` tests compare
      // this list with the CHANGELOG block for `package.json`'s version), so a row cannot be dropped on its
      // own: flipping a capability to `verified` between releases leaves the released block saying it was
      // reviewed. Drop the row in the release that records the fix — bump `package.json`, add that version's
      // CHANGELOG block, and drop the row in the same change.
      errors.push(
        `${id} is reviewed as a limitation, but the capability ledger calls it verified — a fixed limitation must not keep printing (drop this row in the release that records the fix: the CHANGELOG block for package.json's version must drop it too)`
      )
    }
    if (normaliseVersion(item.reviewedAt) !== wanted) {
      errors.push(
        `${id} was reviewed at v${normaliseVersion(item.reviewedAt) || '?'}, not v${wanted} — re-review it for this release`
      )
    }
    if (!ISO_DATE.test(String(item.reviewedOn ?? ''))) {
      errors.push(`${id} needs a review date (YYYY-MM-DD), got ${JSON.stringify(item.reviewedOn)}`)
    }
    if (String(item.limitation ?? '').trim().length < 8) {
      errors.push(`${id} does not say what the limitation is`)
    }
    if (String(item.note ?? '').trim().length < 8) {
      errors.push(`${id} does not say what the review found`)
    }
    const evidence = Array.isArray(item.evidence) ? item.evidence : []
    if (evidence.length === 0) errors.push(`${id} names no evidence`)
    for (const entry of evidence) {
      const text = String(entry)
      if (!text.startsWith('path:')) {
        errors.push(`${id} evidence ${text} is not a path: entry`)
      } else if (!exists(text.slice('path:'.length))) {
        errors.push(`${id} evidence ${text.slice('path:'.length)} does not exist`)
      }
    }
    const verdict = String(item.verdict ?? '')
    if (!(verdict in VERDICT_LABEL)) {
      errors.push(
        `${id} verdict ${JSON.stringify(item.verdict)} is not one of ${Object.keys(VERDICT_LABEL).join(' / ')}`
      )
      continue
    }
    counts[verdict] += 1
    if (verdict === 'fixed') {
      const commit = String(item.fixedBy?.commit ?? '')
      if (!HEX.test(commit)) {
        errors.push(`${id} is fixed without naming the commit that fixed it`)
      } else if (!isAncestor(commit.toLowerCase())) {
        errors.push(`${id} names ${commit} as the fix, but it is not an ancestor of this tree`)
      }
      if (status !== 'verified') {
        errors.push(
          `${id} is fixed, but the capability ledger still says ${status} — move it to verified in the same change`
        )
      }
    }
  }

  for (const id of openIds) {
    if (!seen.has(id)) {
      errors.push(
        `${id} is ${statusById.get(id)} in the capability ledger, but this release did not review it`
      )
    }
  }

  const review = parseChangelogReview(changelog, wanted)
  if (!review) {
    errors.push(`CHANGELOG.md has no 已知限制复核 block for v${wanted}`)
  } else {
    const blockIds = [...review.rows.keys()].sort()
    const ledgerIds = [...seen].sort()
    if (blockIds.join(',') !== ledgerIds.join(',')) {
      const missing = ledgerIds.filter((id) => !review.rows.has(id))
      const extra = blockIds.filter((id) => !seen.has(id))
      errors.push(
        `CHANGELOG v${wanted} and the review ledger list different limitations` +
          (missing.length ? ` — missing from CHANGELOG: ${missing.join(', ')}` : '') +
          (extra.length ? ` — not in the ledger: ${extra.join(', ')}` : '')
      )
    }
    for (const item of items) {
      const id = String(item?.id ?? '')
      const row = review.rows.get(id)
      if (!row) continue
      if (row.verdict !== item.verdict) {
        errors.push(
          `CHANGELOG says ${id} is ${row.verdict}, the ledger says ${String(item.verdict)}`
        )
      }
      if (row.verdict === 'fixed') {
        const ledgerCommit = String(item.fixedBy?.commit ?? '').toLowerCase()
        if (!row.commit || !ledgerCommit.startsWith(row.commit.slice(0, 7))) {
          errors.push(
            `CHANGELOG's fix commit for ${id} (${row.commit ?? 'none'}) does not match the ledger's (${ledgerCommit || 'none'})`
          )
        }
      }
      if (
        ISO_DATE.test(String(item.reviewedOn ?? '')) &&
        item.reviewedOn !== review.date &&
        !review.addenda.has(`${id}|${String(item.reviewedOn)}`)
      ) {
        errors.push(
          `CHANGELOG dates the review ${review.date}, ${id} says ${String(item.reviewedOn)} — add a 补记（${String(item.reviewedOn)}） line naming it if it was added after the review`
        )
      }
    }
    if (review.version !== wanted && wanted !== '') {
      errors.push(`CHANGELOG's review block is for v${review.version}, not v${wanted}`)
    }
  }

  return { ok: errors.length === 0, version: wanted, errors, counts }
}

/** Does `commit` exist and is it an ancestor of HEAD? Run inside the repository. */
export const commitIsAncestor = (commit, root) => {
  try {
    execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: root, stdio: 'ignore' })
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], {
      cwd: root,
      stdio: 'ignore'
    })
    return true
  } catch {
    return false
  }
}

const readJson = (root, relative) => JSON.parse(readFileSync(join(root, relative), 'utf8'))

const main = (argv) => {
  const options = { version: '', root: DEFAULT_ROOT, changelog: '', json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--version') options.version = argv[++i] ?? ''
    else if (arg === '--root') options.root = resolve(argv[++i] ?? '.')
    else if (arg === '--changelog') options.changelog = argv[++i] ?? ''
    else if (arg === '--json') options.json = true
    else {
      process.stderr.write(`known-limitations: unknown argument ${arg}\n`)
      return 2
    }
  }
  if (options.version === '') {
    process.stderr.write(
      'known-limitations: --version is required, e.g. --version 3.1.1 (the release being checked)\n'
    )
    return 2
  }
  const limitations = readJson(options.root, 'docs/known-limitations.json')
  const capabilities = readJson(options.root, 'docs/capability-ledger.json')
  const changelog = readFileSync(
    options.changelog ? resolve(options.changelog) : join(options.root, 'CHANGELOG.md'),
    'utf8'
  )
  const result = reviewLimitations({
    limitations,
    capabilities,
    version: options.version,
    changelog,
    exists: (relative) => existsSync(join(options.root, relative)),
    isAncestor: (commit) => commitIsAncestor(commit, options.root)
  })
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else if (result.ok) {
    process.stdout.write(
      `known limitations: ${result.counts.unchanged} 未变 · ${result.counts.narrowed} 收窄 · ` +
        `${result.counts.fixed} 已修 — v${result.version} reviewed and stated in CHANGELOG\n`
    )
  } else {
    for (const error of result.errors) process.stdout.write(`::error::${error}\n`)
    process.stdout.write(
      `known limitations: ${result.errors.length} problem(s) for v${result.version}\n`
    )
  }
  return result.ok ? 0 : 1
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2))
}
