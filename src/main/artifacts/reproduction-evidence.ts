import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type {
  ReproducibilityFileComparison,
  ReproducibilityVerdict
} from '../../shared/reproducibility'
import { REPRODUCIBILITY_MAX_COMPARE_BYTES } from '../../shared/reproducibility'
import type { SessionPackageFile } from '../session-package/export'
import { SAFE_SEGMENT_PATTERN } from './storage-layout'

// What a reproduction check leaves behind, so a session package can carry the re-run's own outputs.
//
// Until now the exporter had a `reproductionOutputs` input and a `reproduction-outputs-unavailable`
// note, but nobody on the production path ever supplied the files: every full package said the outputs
// were unavailable while a check right next to it had just read them. The note was honest about the gap
// and useless about the evidence.
//
// The rule here is narrow on purpose: **only files a check actually observed** (bytes read and hashed)
// are kept. A file the observer could not read is recorded as skipped with its reason; nothing is
// invented, and an empty result leaves the note in place rather than writing an empty folder and calling
// it evidence. The record beside the files names the verdict and the time, so a receiver can tell which
// check produced them — a mismatch is still evidence, and is carried as such.

const EVIDENCE_DIR = 'reproduction'
const RECORD_FILE = 'check.json'
const RECORD_SCHEMA_VERSION = 1
// One check may compare 200 files of up to 64 MB; carrying all of that into a mail-able package would
// turn a record into a blob. The budget stops the copy and names what it left out, so a truncated set is
// never mistaken for the whole run.
const EVIDENCE_MAX_TOTAL_BYTES = 256 * 1024 * 1024

export type ReproductionEvidenceFile = {
  filename: string
  bytes: number
  sha256: string
  outcome: ReproducibilityFileComparison['outcome']
}

export type ReproductionEvidenceSkip = {
  filename: string
  reason: 'unsafe-name' | 'too-large' | 'unreadable' | 'over-budget'
}

export type ReproductionEvidenceInput = {
  dataRoot: string
  projectId: string
  sessionId: string
  versionId: string
  checkedAt: string
  verdict: ReproducibilityVerdict
  /** The folder the person picked; only files it listed are candates. */
  directory: string
  comparisons: readonly ReproducibilityFileComparison[]
  /** Test seam for the carry budget; production callers never pass it. */
  maxTotalBytes?: number
}

export type ReproductionEvidenceResult = {
  stored: ReproductionEvidenceFile[]
  skipped: ReproductionEvidenceSkip[]
}

// A package entry name is a zip path: `..`, separators and control characters must never arrive from a
// filename the person's disk happened to hold.
const safeFilename = (name: string): string | undefined => {
  if (name.length === 0 || name === '.' || name === '..') return undefined
  if (name.startsWith('.')) return undefined
  if (name.includes('/') || name.includes('\\') || name.includes('\u0000')) return undefined
  if (Array.from(name).some((character) => character.charCodeAt(0) < 32)) return undefined
  return name
}

const assertSafeSegment = (segment: string, label: string): string => {
  if (!SAFE_SEGMENT_PATTERN.test(segment)) {
    throw new Error(`Invalid ${label} for reproduction evidence: ${segment}`)
  }
  return segment
}

const versionDirectory = (input: {
  dataRoot: string
  projectId: string
  sessionId: string
  versionId: string
}): string =>
  join(
    input.dataRoot,
    EVIDENCE_DIR,
    assertSafeSegment(input.projectId, 'project id'),
    assertSafeSegment(input.sessionId, 'session id'),
    assertSafeSegment(input.versionId, 'version id')
  )

/**
 * Copies the files a check observed into the app's data root, keyed by session and version.
 *
 * A repeat check of the same version replaces the previous set: the folder describes the latest check,
 * and keeping two generations would make "which run are these outputs from" unanswerable. The record is
 * written after the copies so a half-written folder is never described as complete.
 */
export const storeReproductionEvidence = async (
  input: ReproductionEvidenceInput
): Promise<ReproductionEvidenceResult> => {
  const candidates = new Map<string, ReproducibilityFileComparison>()
  for (const comparison of input.comparisons) {
    // Only files the observer really read: `reproducedSha256` exists exactly when bytes were hashed.
    if (!comparison.reproducedSha256) continue
    const name = safeFilename(comparison.filename)
    if (!name) continue
    candidates.set(name, comparison)
  }

  const result: ReproductionEvidenceResult = { stored: [], skipped: [] }
  if (candidates.size === 0) return result

  const directory = versionDirectory(input)
  await rm(directory, { recursive: true, force: true })
  await mkdir(directory, { recursive: true })

  const write: Record<string, Uint8Array> = {}
  const budget = input.maxTotalBytes ?? EVIDENCE_MAX_TOTAL_BYTES
  let carriedBytes = 0
  for (const [name, comparison] of [...candidates].sort(([a], [b]) => a.localeCompare(b))) {
    if (
      comparison.reproducedSizeBytes !== undefined &&
      comparison.reproducedSizeBytes > REPRODUCIBILITY_MAX_COMPARE_BYTES
    ) {
      result.skipped.push({ filename: name, reason: 'too-large' })
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await readFile(join(input.directory, name)))
    } catch {
      result.skipped.push({ filename: name, reason: 'unreadable' })
      continue
    }
    // The hash is recomputed from the bytes actually copied; a stale comparison hash would describe a
    // different file than the one in the package.
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (comparison.reproducedSha256 && comparison.reproducedSha256 !== sha256) {
      result.skipped.push({ filename: name, reason: 'unreadable' })
      continue
    }
    if (carriedBytes + bytes.byteLength > budget) {
      result.skipped.push({ filename: name, reason: 'over-budget' })
      continue
    }
    carriedBytes += bytes.byteLength
    write[name] = bytes
    result.stored.push({
      filename: name,
      bytes: bytes.byteLength,
      sha256,
      outcome: comparison.outcome
    })
  }

  if (result.stored.length === 0) {
    await rm(directory, { recursive: true, force: true })
    return result
  }

  for (const [name, bytes] of Object.entries(write)) {
    await writeFile(join(directory, name), bytes)
  }
  await writeFile(
    join(directory, RECORD_FILE),
    `${JSON.stringify(
      {
        schemaVersion: RECORD_SCHEMA_VERSION,
        versionId: input.versionId,
        checkedAt: input.checkedAt,
        verdict: input.verdict,
        files: result.stored,
        skipped: result.skipped
      },
      null,
      2
    )}\n`,
    'utf8'
  )
  return result
}

/**
 * The outputs a full package carries, under `reproduction/<versionId>/…`.
 *
 * Sorted and read-only: an export must not depend on directory order, and an unreadable file is left
 * out rather than failing the whole export (the manifest then simply does not claim it).
 */
export const readReproductionEvidenceOutputs = async (input: {
  dataRoot: string
  projectId: string
  sessionId: string
}): Promise<SessionPackageFile[]> => {
  let versionIds: string[]
  try {
    versionIds = (
      await readdir(join(input.dataRoot, EVIDENCE_DIR, input.projectId, input.sessionId), {
        withFileTypes: true
      })
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }

  const outputs: SessionPackageFile[] = []
  for (const versionId of versionIds) {
    let names: string[]
    try {
      names = (
        await readdir(
          join(input.dataRoot, EVIDENCE_DIR, input.projectId, input.sessionId, versionId),
          {
            withFileTypes: true
          }
        )
      )
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
    } catch {
      continue
    }
    for (const name of names) {
      try {
        const contents = new Uint8Array(
          await readFile(
            join(input.dataRoot, EVIDENCE_DIR, input.projectId, input.sessionId, versionId, name)
          )
        )
        outputs.push({ path: `${EVIDENCE_DIR}/${versionId}/${name}`, contents })
      } catch {
        // Left out by name is impossible here (the package has no note vocabulary for a single file);
        // dropping it means the manifest does not claim it, which is the honest half.
        continue
      }
    }
  }
  return outputs
}
