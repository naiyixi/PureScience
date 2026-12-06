#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Verifies that a published release actually carries every file the publish step promised.
//
// Why this exists (measured 2026-12-05, run 47551863483): `softprops/action-gh-release` uploads all
// files in parallel and reports ONE error for the whole batch. That run logged `##[error]other side
// closed` while eight of nine uploads finished — the release kept a `SHA256SUMS.txt` naming
// `zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb` that nobody could download. A red job is
// recoverable (re-run, next nightly); a receipt that names a missing file is not — every download page,
// every checksum verification and every mirror sync reads that receipt as truth.
//
// The stable `Release` lane uploads through the same action (`.github/workflows/release.yml`), so it has
// the same hole and the same consequence. It also uploads files no receipt can describe — `version.json`
// and the update feeds (`latest*.yml`, `*-mac.yml`) — and those are what a client polls to discover an
// update at all. In release mode (`--require-published`) those literals are demanded by name: the publish
// step writes them into the upload list, so a missing one is the pipeline failing to produce what it
// promises, not an over-eager gate. `*.blockmap` is conditional (the notarized mac path drops them) and is
// demanded only when it is in the artifacts directory.
//
// So the publish step is best-effort and THIS is the gate. It compares the release against the receipt
// (name, size, and sha256 where the API reports a digest), re-uploads anything short from the same
// artifacts directory the publish step used, and fails by name only when something is still missing.
//
// Usage:
//   node scripts/ci/verify-published-assets.mjs --tag nightly --directory artifacts
//   node scripts/ci/verify-published-assets.mjs --tag v3.2.0 --directory artifacts --require-published
//   node scripts/ci/verify-published-assets.mjs --tag nightly --directory artifacts --no-repair
//   options: --repo <owner/name> (default $GITHUB_REPOSITORY or naiyixi/PureScience)
//
// Exit codes: 0 every expected asset is present and matches, 1 something is missing/does not match,
// 2 usage error.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_REPO = 'naiyixi/PureScience'
const SUMS_FILE = 'SHA256SUMS.txt'

// The two files the publish step uploads that SHA256SUMS.txt cannot describe (it is generated from the
// installers before either exists). They are always required: without them a release has no receipt.
export const REQUIRED_RECEIPTS = [SUMS_FILE, 'RELEASE-CERTIFICATION.json']

// In release mode these literals are what `.github/workflows/release.yml` writes into the upload list
// besides the installer globs. `version.json` is the manifest the public download page reads, and the
// five feeds are what electron-updater polls; a release missing one of them is a release that cannot
// announce itself. They are demanded even when the artifacts directory does not have them — "the build
// never produced it" and "the upload dropped it" are both publish failures.
export const REQUIRED_PUBLISHED = [
  'version.json',
  'latest.yml',
  'latest-linux.yml',
  'latest-mac.yml',
  'arm64-mac.yml',
  'x64-mac.yml'
]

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
 * @param {string[]} extra names demanded beyond the receipt (release mode)
 * @returns {string[]}
 */
export const expectedAssets = (sums, extra = []) =>
  [...new Set([...sums.keys(), ...REQUIRED_RECEIPTS, ...extra])].sort()

/**
 * The blockmaps present in the artifacts directory. Conditional by design: the notarized mac path
 * re-emits the stapled dmg/zip and drops the pre-staple mac blockmaps, so demanding them everywhere
 * would make a correctly published page read as incomplete. A blockmap that IS in the directory is one
 * the publish glob (`artifacts/*.blockmap`) promised, so it is demanded.
 * @param {string} directory
 * @returns {string[]}
 */
export const conditionalBlockmaps = (directory) => {
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith('.blockmap'))
      .sort()
  } catch {
    return []
  }
}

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
 *   requirePublished?: boolean,
 *   run?: (command: string, args: string[]) => string,
 *   hashFile?: (path: string) => string,
 *   attempts?: number,
 *   onWait?: (ms: number) => void,
 *   log?: (line: string) => void
 * }} options
 */
export const verifyPublishedAssets = (options) => {
  const {
    tag,
    directory,
    repo = DEFAULT_REPO,
    allowRepair = true,
    requirePublished = false,
    run = (command, args) => execFileSync(command, args, { encoding: 'utf8' }),
    hashFile = sha256OfFile,
    attempts = 3,
    onWait = sleep,
    log = (line) => process.stdout.write(`${line}\n`)
  } = options

  const fetchAssets = () => parseRelease(run('gh', ['api', `repos/${repo}/releases/tags/${tag}`]))

  const label = tag === 'nightly' ? 'nightly assets' : 'release assets'
  const sums = readReceipt(directory)
  // Release mode also demands what the publish step writes into its upload list: the version manifest
  // and the five update feeds. They have no receipt entry, so a silently dropped `latest.yml` would
  // otherwise read as "nothing to verify" while every client polls a feed that is not there.
  const extra = requirePublished ? [...REQUIRED_PUBLISHED, ...conditionalBlockmaps(directory)] : []
  const expected = expectedAssets(sums, extra)
  const local = readArtifacts(directory, expected, hashFile)

  let assets = fetchAssets()
  let { problems, unverified } = planVerification({ expected, sums, local, assets })
  // A promised file that is neither in the artifacts directory nor on the release was never produced:
  // publishing cannot upload bytes that do not exist, so this is a named pipeline failure, not a repair.
  // (If the release does have it and only the local directory does not, planVerification reports the
  // digest as unverified — presence is still a reading, absence of local bytes is not a defect.)
  const missingPromised = () =>
    requirePublished
      ? REQUIRED_PUBLISHED.filter((name) => !local.has(name) && !assets.has(name)).map((name) => ({
          name,
          reason: `the publish step uploads ${name}, but neither the artifacts directory nor the release has it`
        }))
      : []
  problems = [...problems, ...missingPromised()].sort((a, b) => a.name.localeCompare(b.name))
  log(
    `${label}: ${expected.length - problems.length}/${expected.length} verified from ${repo}@${tag}`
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
      problems = [...problems, ...missingPromised()].sort((a, b) => a.name.localeCompare(b.name))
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
    `${label}: ${expected.length}/${expected.length} present and matching${repaired.length > 0 ? ` (${repaired.length} re-uploaded)` : ''}`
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
    } else if (arg === '--require-published') {
      out.requirePublished = true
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
    const result = verifyPublishedAssets({
      tag: args.tag,
      directory: args.directory,
      repo: args.repo ?? process.env.GITHUB_REPOSITORY ?? DEFAULT_REPO,
      allowRepair: args.repair !== false,
      requirePublished: args.requirePublished === true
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
