#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Verifies that a published nightly release actually carries every file its own receipt names.
//
// Why this exists (measured 2026-12-05, run 47551863483): `softprops/action-gh-release` uploads all
// files in parallel and reports ONE error for the whole batch. That run logged `##[error]other side
// closed` while eight of nine uploads finished — the release kept a `SHA256SUMS.txt` naming
// `zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb` that nobody could download. A red job is
// recoverable (re-run, next nightly); a receipt that names a missing file is not — every download page,
// every checksum verification and every mirror sync reads that receipt as truth.
//
// So the publish step is best-effort and THIS is the gate. It compares the release against the receipt
// (name, size, and sha256 where the API reports a digest), re-uploads anything short from the same
// artifacts directory the publish step used, and fails by name only when something is still missing.
//
// Usage:
//   node scripts/ci/verify-nightly-assets.mjs --tag nightly --directory artifacts
//   node scripts/ci/verify-nightly-assets.mjs --tag nightly --directory artifacts --no-repair
//   options: --repo <owner/name> (default $GITHUB_REPOSITORY or naiyixi/PureScience)
//
// Exit codes: 0 every expected asset is present and matches, 1 something is missing/does not match,
// 2 usage error.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_REPO = 'naiyixi/PureScience'
const SUMS_FILE = 'SHA256SUMS.txt'

// The two files the publish step uploads that SHA256SUMS.txt cannot describe (it is generated from the
// installers before either exists). They are always required: without them a release has no receipt.
export const REQUIRED_RECEIPTS = [SUMS_FILE, 'RELEASE-CERTIFICATION.json']

// sha256sum format: `<64 hex>  <name>` (two spaces) or `<64 hex> *<name>` (binary marker).
const SUMS_LINE = /^([0-9a-f]{64}) [ *](.+)$/

/**
 * @param {string} text
 * @returns {Map<string, string>} installers in the receipt, name -> sha256
 */
export const parseSums = (text) => {
  const sums = new Map()
  for (const [index, rawLine] of text.split('\n').entries()) {
    const line = rawLine.replace(/\r$/, '')
    if (line.trim() === '') continue
    const match = SUMS_LINE.exec(line)
    if (!match) {
      // Fail closed and by name: a line this script cannot read is a receipt this script cannot verify.
      throw new Error(
        `${SUMS_FILE} line ${index + 1} is not a sha256sum line: ${JSON.stringify(line)}`
      )
    }
    sums.set(match[2], match[1])
  }
  return sums
}

/**
 * @param {Map<string, string>} sums
 * @returns {string[]}
 */
export const expectedAssets = (sums) => [...new Set([...sums.keys(), ...REQUIRED_RECEIPTS])].sort()

/**
 * Compares the release against the receipt.
 * @param {{
 *   expected: string[],
 *   sums: Map<string, string>,
 *   local: Map<string, { size: number, sha256: string }>,
 *   assets: Map<string, { size: number, digest: string | null }>
 * }} input
 * @returns {{ problems: Array<{ name: string, reason: string }>, unverified: string[] }}
 */
export const planVerification = ({ expected, sums, local, assets }) => {
  const problems = []
  const unverified = []
  for (const name of expected) {
    const asset = assets.get(name)
    if (!asset) {
      problems.push({ name, reason: 'missing from the release' })
      continue
    }
    const file = local.get(name)
    if (file && asset.size !== file.size) {
      problems.push({
        name,
        reason: `size differs from the local artifact (release ${asset.size}, local ${file.size})`
      })
      continue
    }
    // Prefer the bytes we have: the digest is computed by GitHub over what it actually stored, so it
    // catches a truncated upload that kept the right name.
    const expectedSha = file?.sha256 ?? sums.get(name)
    if (!expectedSha) {
      // Two different gaps, named apart so neither reads as a match: the receipt has no digest for this
      // file and we hold no local bytes to hash (only the two receipt files land here in practice).
      unverified.push({ name, reason: 'no local bytes and no receipt entry to hash' })
      continue
    }
    if (!asset.digest) {
      // The API did not report a digest (older GHES, or the field was not populated). Presence and size
      // are still verified; the digest is recorded as not verified instead of being called a match.
      unverified.push({ name, reason: 'the release payload reports no digest' })
      continue
    }
    const assetSha = asset.digest.startsWith('sha256:') ? asset.digest.slice(7) : asset.digest
    if (assetSha !== expectedSha) {
      problems.push({
        name,
        reason: `sha256 differs (release ${assetSha.slice(0, 16)}…, receipt ${expectedSha.slice(0, 16)}…)`
      })
    }
  }
  return { problems, unverified }
}

/**
 * @param {string} directory
 * @returns {Map<string, string>}
 */
export const readReceipt = (directory) => {
  try {
    return parseSums(readFileSync(join(directory, SUMS_FILE), 'utf8'))
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(SUMS_FILE)) throw error
    throw new Error(
      `${SUMS_FILE} is missing from ${directory}: the publish step had nothing to verify against`
    )
  }
}

/**
 * @param {string} directory
 * @param {string[]} expected
 * @param {(path: string) => string} hashFile
 * @returns {Map<string, { size: number, sha256: string }>}
 */
export const readArtifacts = (directory, expected, hashFile) => {
  const local = new Map()
  for (const name of expected) {
    const path = join(directory, name)
    let size
    try {
      size = statSync(path).size
    } catch {
      // Not every file is local (a --no-repair check may download only the receipt). The receipt's
      // digest is still compared; the size check is simply unavailable for that file.
      continue
    }
    local.set(name, { size, sha256: hashFile(path) })
  }
  return local
}

const sha256OfFile = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

// Synchronous sleep with no busy-wait: the upload retry loop is the only caller.
const sleep = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * @param {string} raw
 * @returns {Map<string, { size: number, digest: string | null }>}
 */
export const parseRelease = (raw) => {
  const release = JSON.parse(raw)
  if (!release || !Array.isArray(release.assets)) {
    throw new Error('the release payload carries no asset list')
  }
  return new Map(
    release.assets.map((asset) => [asset.name, { size: asset.size, digest: asset.digest ?? null }])
  )
}

/**
 * @param {{
 *   tag: string,
 *   directory: string,
 *   repo?: string,
 *   allowRepair?: boolean,
 *   run?: (command: string, args: string[]) => string,
 *   hashFile?: (path: string) => string,
 *   attempts?: number,
 *   onWait?: (ms: number) => void,
 *   log?: (line: string) => void
 * }} options
 */
export const verifyNightlyAssets = (options) => {
  const {
    tag,
    directory,
    repo = DEFAULT_REPO,
    allowRepair = true,
    run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }),
    hashFile = sha256OfFile,
    attempts = 3,
    onWait = sleep,
    log = (line) => process.stdout.write(`${line}\n`)
  } = options

  const fetchAssets = () => parseRelease(run('gh', ['api', `repos/${repo}/releases/tags/${tag}`]))

  const sums = readReceipt(directory)
  const expected = expectedAssets(sums)
  const local = readArtifacts(directory, expected, hashFile)

  let assets = fetchAssets()
  let { problems, unverified } = planVerification({ expected, sums, local, assets })
  log(
    `nightly assets: ${expected.length - problems.length}/${expected.length} verified from ${repo}@${tag}`
  )
  for (const problem of problems) log(`  problem: ${problem.name} — ${problem.reason}`)

  const repaired = []
  if (problems.length > 0 && allowRepair) {
    for (const problem of problems) {
      if (!local.has(problem.name)) {
        log(`  cannot repair ${problem.name}: it is not in ${directory}`)
        continue
      }
      const path = join(directory, problem.name)
      let uploaded = false
      for (let attempt = 1; attempt <= attempts && !uploaded; attempt += 1) {
        try {
          run('gh', ['release', 'upload', tag, path, '--clobber', '--repo', repo])
          uploaded = true
          repaired.push(problem.name)
          log(`  re-uploaded ${problem.name} (attempt ${attempt})`)
        } catch (error) {
          const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
          log(`  re-upload of ${problem.name} failed (attempt ${attempt}/${attempts}): ${message}`)
          if (attempt < attempts) onWait(1000 * attempt)
        }
      }
    }
    if (repaired.length > 0) {
      assets = fetchAssets()
      ;({ problems, unverified } = planVerification({ expected, sums, local, assets }))
    }
  }

  if (unverified.length > 0) {
    // Named, never silently called a match: these assets were checked for presence only.
    for (const item of unverified) log(`  digest not verified: ${item.name} — ${item.reason}`)
  }

  if (problems.length > 0) {
    // Only repeat the list when a repair was attempted — the first pass already printed each problem.
    if (repaired.length > 0) {
      for (const problem of problems) log(`  still wrong: ${problem.name} — ${problem.reason}`)
    }
    return { ok: false, expected, problems, repaired, unverified }
  }
  log(
    `nightly assets: ${expected.length}/${expected.length} present and matching${repaired.length > 0 ? ` (${repaired.length} re-uploaded)` : ''}`
  )
  return { ok: true, expected, problems, repaired, unverified }
}

const parseArgs = (argv) => {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--tag' || arg === '--directory' || arg === '--repo') {
      const value = argv[i + 1]
      if (value === undefined) {
        console.error(`error: ${arg} needs a value`)
        process.exit(2)
      }
      out[arg.slice(2)] = value
      i += 1
    } else if (arg === '--no-repair') {
      out.repair = false
    } else {
      console.error(`error: unknown option ${arg} (see the header of this file)`)
      process.exit(2)
    }
  }
  if (!out.tag || !out.directory) {
    console.error('error: --tag and --directory are required')
    process.exit(2)
  }
  return out
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = parseArgs(process.argv.slice(2))
  try {
    const result = verifyNightlyAssets({
      tag: args.tag,
      directory: args.directory,
      repo: args.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO,
      allowRepair: args.repair !== false
    })
    if (!result.ok) {
      console.error(
        `error: ${result.problems.length} asset(s) of ${result.expected.length} are wrong`
      )
      process.exit(1)
    }
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
