#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Keeps the rolling `nightly` release from destroying itself.
//
// Why this exists (measured 2026-12-06, run 47666194124): the publish job deleted the previous
// nightly release and its tag first (`gh release delete nightly --cleanup-tag --yes || true`), then
// asked softprops/action-gh-release to create a fresh one. GitHub answered the create with
//   403 Resource not accessible by integration — POST /repos/…/releases
// while the very same token had deleted that release seconds earlier in the same job. The page and
// its tag were gone, so testers had no build at all — the delete was destructive before anything
// was known to work. A later push (6c1b66656, 70 minutes later, identical workflow file) succeeded,
// so this is not a code difference: the create call is simply not something the page should bet on.
//
// So the publish job never deletes first any more:
//   `ensure`  runs before the upload. It creates the release only when none exists, retrying the
//             transient failures that produced that 403. An existing page is left exactly as it is.
//   `finalize` runs after the receipt gate has passed. Only then does it move the tag, rewrite the
//             notes for that commit, and drop the previous commit's assets. If any upload or the
//             gate fails, the page keeps the previous commit's tag, notes and installers.
// The upload action keeps its best-effort role; `verify-published-assets.mjs` stays the gate.
//
// Usage:
//   node scripts/ci/nightly-release.mjs ensure --tag nightly --target "$GITHUB_SHA"
//   node scripts/ci/nightly-release.mjs finalize --tag nightly --target "$GITHUB_SHA" --directory artifacts
//   node scripts/ci/nightly-release.mjs finalize --tag nightly --target "$GITHUB_SHA" --directory artifacts --dry-run
//   options: --repo <owner/name> (default $GITHUB_REPOSITORY or naiyixi/PureScience)
//            --attempts <n> (ensure's retry budget, default 5)
//
// Exit codes: 0 done, 1 failed (named), 2 usage error.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

import { expectedAssets, readReceipt } from './verify-published-assets.mjs'

const DEFAULT_REPO = 'naiyixi/PureScience'
const TITLE = 'Nightly (latest main)'

/**
 * The page body. It is the only copy of this text: the workflow no longer passes a body to the
 * upload action, so the commit the page names and the tag it points at cannot drift apart.
 * @param {string} target commit sha
 * @returns {string}
 */
export const nightlyNotes = (target) =>
  [
    `Automated build of the latest \`main\` (${target}).`,
    '',
    '⚠️ Unstable pre-release. macOS builds are ad-hoc signed (not notarized): on first launch',
    'right-click → Open, or run `xattr -dr com.apple.quarantine "<app>"`.'
  ].join('\n')

const sleep = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

const firstLine = (error) => {
  if (!(error instanceof Error)) return String(error)
  // `execFileSync` puts the API's answer on the second line of `message` (`Command failed: gh …`
  // first). The reason is what a reader needs, and a red step is read as one line per event.
  const detail = error.stderr ? String(error.stderr).trim() : error.message
  return detail.replace(/\s+/g, ' ').trim().slice(0, 400)
}

/**
 * `gh` reports a missing release as `gh: Not Found (HTTP 404)`. Kept narrow on purpose: a 403 is a
 * different failure and must not be read as "there is no release yet".
 * @param {string} message
 * @returns {boolean}
 */
export const isNotFound = (message) => /Not Found|HTTP 404/.test(message)

/**
 * @param {{
 *   tag: string,
 *   target: string,
 *   repo?: string,
 *   run?: (command: string, args: string[]) => string,
 *   attempts?: number,
 *   onWait?: (ms: number) => void,
 *   log?: (line: string) => void
 * }} options
 * @returns {{ created: boolean, attempt: number }}
 */
export const ensureNightlyRelease = (options) => {
  const {
    tag,
    target,
    repo = DEFAULT_REPO,
    run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }),
    attempts = 5,
    onWait = sleep,
    log = (line) => process.stdout.write(`${line}\n`)
  } = options

  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      run('gh', ['api', `repos/${repo}/releases/tags/${tag}`])
      log(`nightly release: ${tag} already exists — left untouched`)
      return { created: false, attempt }
    } catch (error) {
      const message = firstLine(error)
      if (!isNotFound(message)) {
        // A 403/5xx on lookup is transient too; retrying it is cheaper than reporting the page gone.
        lastError = error
        log(`nightly release: lookup failed (attempt ${attempt}/${attempts}): ${message}`)
      } else {
        try {
          run('gh', [
            'release',
            'create',
            tag,
            '--repo',
            repo,
            '--target',
            target,
            '--title',
            TITLE,
            '--prerelease',
            '--notes',
            nightlyNotes(target)
          ])
          log(`nightly release: created ${tag} at ${target}`)
          return { created: true, attempt }
        } catch (createError) {
          lastError = createError
          log(
            `nightly release: create failed (attempt ${attempt}/${attempts}): ${firstLine(createError)}`
          )
        }
      }
    }
    if (attempt < attempts) onWait(2000 * 2 ** (attempt - 1))
  }
  throw new Error(
    `could not ensure the ${tag} release after ${attempts} attempt(s): ${firstLine(lastError)}`
  )
}

/**
 * @param {string} raw
 * @returns {{ id: number, assets: Array<{ id: number, name: string }> }}
 */
export const parseTaggedRelease = (raw) => {
  const release = JSON.parse(raw)
  if (!release || !Array.isArray(release.assets)) {
    throw new Error('the release payload carries no asset list')
  }
  return {
    id: release.id,
    assets: release.assets.map((asset) => ({ id: asset.id, name: asset.name }))
  }
}

/**
 * Assets left over from a previous commit. Names are unique per commit (`…g<sha>…`), so anything
 * the new receipt does not name is stale — a rolling page that never pruned would grow by nine
 * installers per push.
 * @param {string[]} expected
 * @param {Array<{ id: number, name: string }>} assets
 * @returns {Array<{ id: number, name: string }>}
 */
export const planPrune = (expected, assets) => {
  const keep = new Set(expected)
  return assets.filter((asset) => !keep.has(asset.name))
}

/**
 * @param {{
 *   tag: string,
 *   target: string,
 *   directory: string,
 *   repo?: string,
 *   dryRun?: boolean,
 *   run?: (command: string, args: string[]) => string,
 *   log?: (line: string) => void
 * }} options
 * @returns {{ stale: string[], tagMoved: boolean, notesWritten: boolean, dryRun: boolean }}
 */
export const finalizeNightlyRelease = (options) => {
  const {
    tag,
    target,
    directory,
    repo = DEFAULT_REPO,
    dryRun = false,
    run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }),
    log = (line) => process.stdout.write(`${line}\n`)
  } = options

  const sums = readReceipt(directory)
  const expected = expectedAssets(sums)
  const release = parseTaggedRelease(run('gh', ['api', `repos/${repo}/releases/tags/${tag}`]))
  const stale = planPrune(expected, release.assets)
  log(`nightly release: ${expected.length} expected asset(s), ${stale.length} stale to drop`)
  for (const asset of stale) log(`  stale: ${asset.name}`)

  if (dryRun) {
    log(`dry run: would move ${tag} → ${target} and drop ${stale.length} asset(s)`)
    return { stale: stale.map((asset) => asset.name), tagMoved: false, notesWritten: false, dryRun }
  }

  // Order is deliberate: the tag and the page body move to the new commit before the previous
  // commit's files disappear. A failed prune leaves duplicates (harmless); a failed move after a
  // prune would leave a page naming a commit it is no longer built from.
  try {
    run('gh', [
      'api',
      '--method',
      'PATCH',
      `repos/${repo}/git/refs/tags/${tag}`,
      '-f',
      `sha=${target}`,
      '-F',
      'force=true'
    ])
  } catch (error) {
    const message = firstLine(error)
    if (!isNotFound(message)) {
      throw new Error(`could not move the ${tag} tag to ${target}: ${message}`)
    }
    // The tag is gone while the release survived (the old delete-first path could leave exactly
    // this shape) — recreate it instead of failing the page that is otherwise complete.
    run('gh', [
      'api',
      '--method',
      'POST',
      `repos/${repo}/git/refs`,
      '-f',
      `ref=refs/tags/${tag}`,
      '-f',
      `sha=${target}`
    ])
  }
  log(`nightly release: ${tag} → ${target}`)

  // One update for the two fields the page is read by: the body names the commit, and
  // `target_commitish` is what the API reports as that release's commit. The tag ref and that field
  // are separate writes, so `finalize` writes both — the page and the API agree whichever of the two
  // the ref move happens to follow.
  run('gh', [
    'api',
    '--method',
    'PATCH',
    `repos/${repo}/releases/${release.id}`,
    '-f',
    `target_commitish=${target}`,
    '-f',
    `body=${nightlyNotes(target)}`
  ])
  log('nightly release: notes and target_commitish name the commit the tag now points at')

  for (const asset of stale) {
    run('gh', ['api', '--method', 'DELETE', `repos/${repo}/releases/assets/${asset.id}`])
    log(`  dropped ${asset.name}`)
  }

  return { stale: stale.map((asset) => asset.name), tagMoved: true, notesWritten: true, dryRun }
}

const parseArgs = (argv) => {
  const out = { command: argv[0], dryRun: false }
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--tag' || arg === '--target' || arg === '--directory' || arg === '--repo') {
      const value = argv[i + 1]
      if (value === undefined) {
        console.error(`error: ${arg} needs a value`)
        process.exit(2)
      }
      out[arg.slice(2)] = value
      i += 1
    } else if (arg === '--attempts') {
      out.attempts = Number(argv[i + 1])
      i += 1
    } else if (arg === '--dry-run') {
      out.dryRun = true
    } else {
      console.error(`error: unknown option ${arg} (see the header of this file)`)
      process.exit(2)
    }
  }
  if (out.command !== 'ensure' && out.command !== 'finalize') {
    console.error('error: the first argument must be `ensure` or `finalize`')
    process.exit(2)
  }
  if (!out.tag || !out.target) {
    console.error('error: --tag and --target are required')
    process.exit(2)
  }
  if (out.command === 'finalize' && !out.directory) {
    console.error('error: finalize needs --directory')
    process.exit(2)
  }
  return out
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = parseArgs(process.argv.slice(2))
  const repo = args.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO
  try {
    if (args.command === 'ensure') {
      ensureNightlyRelease({ tag: args.tag, target: args.target, repo, attempts: args.attempts })
    } else {
      finalizeNightlyRelease({
        tag: args.tag,
        target: args.target,
        directory: args.directory,
        repo,
        dryRun: args.dryRun
      })
    }
  } catch (error) {
    console.error(`error: ${firstLine(error)}`)
    process.exit(1)
  }
}
