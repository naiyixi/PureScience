#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// What commit did this stable release ship? The release page records it in `target_commitish`, and
// left unset GitHub fills that field with the default branch's name (`main`).
//
// Measured on the live pages (2026-12-07): `v3.0.0` and `v3.1.1` both answer `target_commitish=main`
// although their tags are two different commits (`c1dade302` / `fbf0d79e9`). A branch moves, so the
// record cannot say what shipped — and it is the field a reader (or `verify-release.mjs`) would use
// to check the page against `RELEASE-CERTIFICATION.json`'s `sourceSha`.
//
// `resolve` runs before the upload action and names the commit explicitly:
//   * the tag already exists  → that tag's own commit (the API resolves annotated tags, so a tag
//     object's sha can never be mistaken for the commit);
//   * the release will create the tag → the commit this run is building (`--head`, i.e. `$GITHUB_SHA`).
// `verify` reads the published release back and fails closed unless the record names exactly the
// commit the tag points at.
//
// Why this is safe (controlled probe, 2026-12-07, three throwaway draft releases in this repository,
// all deleted afterwards): supplying `target_commitish` is stored verbatim both when the tag already
// exists and when the release itself creates the tag (`c1dade302…` read back in both); omitting it
// stores `main`. The same probe is why the gate may fail the job: the value is ours, not a default.
//
// Usage:
//   node scripts/ci/release-record-commit.mjs resolve --tag "$RELEASE_TAG" --head "$GITHUB_SHA"
//   node scripts/ci/release-record-commit.mjs verify  --tag "$RELEASE_TAG"
//   options: --repo <owner/name> (default $GITHUB_REPOSITORY or naiyixi/PureScience)
//
// `resolve` writes `sha=<commit>` to $GITHUB_OUTPUT when set (the workflow reads it as a step output),
// and prints the same line otherwise.
//
// Exit codes: 0 ok, 1 named failure, 2 usage error.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { isNotFound } from './nightly-release.mjs'

const DEFAULT_REPO = 'naiyixi/PureScience'

const firstLine = (error) => {
  if (!(error instanceof Error)) return String(error)
  const detail = error.stderr ? String(error.stderr).trim() : error.message
  return detail.replace(/\s+/g, ' ').trim().slice(0, 400)
}

/**
 * The commit a tag points at, or `null` when the tag does not exist yet.
 * `/commits/{ref}` is the endpoint that dereferences annotated tags; `/git/refs/tags/{tag}` would
 * answer with the tag object's sha.
 * @param {{ tag: string, repo?: string, run?: (command: string, args: string[]) => string }} options
 * @returns {string | null}
 */
export const commitForTag = ({ tag, repo = DEFAULT_REPO, run }) => {
  const call = run ?? ((command, args) => execFileSync(command, args, { encoding: 'utf8' }))
  try {
    const sha = String(call('gh', ['api', `repos/${repo}/commits/${tag}`, '--jq', '.sha'])).trim()
    return sha === '' ? null : sha
  } catch (error) {
    const message = firstLine(error)
    if (isNotFound(message)) return null
    throw new Error(`could not resolve tag ${tag}: ${message}`)
  }
}

/**
 * The commit the release must name. Existing tag ⇒ its commit; otherwise the commit being built.
 * @param {{
 *   tag: string,
 *   headSha: string,
 *   repo?: string,
 *   run?: (command: string, args: string[]) => string,
 *   log?: (line: string) => void
 * }} options
 * @returns {{ sha: string, source: 'tag' | 'built' }}
 */
export const resolveReleaseTarget = ({
  tag,
  headSha,
  repo = DEFAULT_REPO,
  run,
  log = (line) => process.stdout.write(`${line}\n`)
}) => {
  if (!headSha) throw new Error('resolve needs the commit being built (--head)')
  const tagCommit = commitForTag({ tag, repo, run })
  if (tagCommit) {
    log(`release record: ${tag} resolves to ${tagCommit}`)
    return { sha: tagCommit, source: 'tag' }
  }
  log(`release record: ${tag} does not exist yet — the release will create it at ${headSha}`)
  return { sha: headSha, source: 'built' }
}

/**
 * Does the recorded value identify the commit the tag points at? A branch name never does.
 * @param {{ recorded: string, tagCommit: string }} input
 * @returns {{ ok: boolean, reason: string }}
 */
export const judgeReleaseRecord = ({ recorded, tagCommit }) => {
  const value = String(recorded ?? '').trim()
  if (value === tagCommit)
    return { ok: true, reason: `the record names the tag's commit ${tagCommit}` }
  if (value === '') {
    return { ok: false, reason: 'the release records no target_commitish at all' }
  }
  // Anything that is not a 40-hex sha is a ref name. Name it as such: "main" is the default the
  // release API fills in, and it is exactly the reading this gate exists to catch.
  if (!/^[0-9a-f]{40}$/i.test(value)) {
    return {
      ok: false,
      reason: `the release records the ref "${value}", not a commit — a branch moves and cannot say what shipped (the tag points at ${tagCommit})`
    }
  }
  return {
    ok: false,
    reason: `the release records ${value}, but the tag points at ${tagCommit}`
  }
}

/**
 * Read the published release back and judge its `target_commitish`.
 * @param {{
 *   tag: string,
 *   repo?: string,
 *   run?: (command: string, args: string[]) => string,
 *   log?: (line: string) => void
 * }} options
 * @returns {{ recorded: string, tagCommit: string }}
 */
export const verifyReleaseRecord = ({
  tag,
  repo = DEFAULT_REPO,
  run,
  log = (line) => process.stdout.write(`${line}\n`)
}) => {
  const call = run ?? ((command, args) => execFileSync(command, args, { encoding: 'utf8' }))
  const tagCommit = commitForTag({ tag, repo, run: call })
  if (!tagCommit) throw new Error(`the release's tag ${tag} does not exist`)
  let recorded
  try {
    recorded = String(
      call('gh', ['api', `repos/${repo}/releases/tags/${tag}`, '--jq', '.target_commitish'])
    ).trim()
  } catch (error) {
    throw new Error(`could not read the release for ${tag}: ${firstLine(error)}`)
  }
  log(`release record: target_commitish=${recorded} tag commit=${tagCommit}`)
  const verdict = judgeReleaseRecord({ recorded, tagCommit })
  if (!verdict.ok) throw new Error(verdict.reason)
  log(`release record: ${verdict.reason}`)
  return { recorded, tagCommit }
}

const parseArgs = (argv) => {
  const out = { command: argv[0] }
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--tag' || arg === '--head' || arg === '--repo') {
      const value = argv[i + 1]
      if (value === undefined) {
        console.error(`error: ${arg} needs a value`)
        process.exit(2)
      }
      out[arg.slice(2)] = value
      i += 1
    } else {
      console.error(`error: unknown option ${arg} (see the header of this file)`)
      process.exit(2)
    }
  }
  if (out.command !== 'resolve' && out.command !== 'verify') {
    console.error('error: the first argument must be `resolve` or `verify`')
    process.exit(2)
  }
  if (!out.tag) {
    console.error('error: --tag is required')
    process.exit(2)
  }
  if (out.command === 'resolve' && !out.head) {
    console.error('error: resolve needs --head (the commit being built)')
    process.exit(2)
  }
  return out
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = parseArgs(process.argv.slice(2))
  const repo = args.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO
  try {
    if (args.command === 'resolve') {
      const { sha, source } = resolveReleaseTarget({ tag: args.tag, headSha: args.head, repo })
      const line = `sha=${sha}`
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`)
      process.stdout.write(`${line} (${source})\n`)
    } else {
      verifyReleaseRecord({ tag: args.tag, repo })
    }
  } catch (error) {
    console.error(`::error::${firstLine(error)}`)
    process.exit(1)
  }
}
