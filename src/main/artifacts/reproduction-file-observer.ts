import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'

import {
  REPRODUCIBILITY_MAX_COMPARE_BYTES,
  REPRODUCIBILITY_MAX_TEXT_BYTES,
  type ReproducedFileObservation
} from '../../shared/reproducibility'
import { resolveAllowedImportFilePath } from './storage-access'

// Turns a caller-supplied reproduction path into observed bytes.
//
// Two rules matter here. A path outside the turn's authorized roots is never read — it becomes a
// `not-allowed` observation, which the shared engine reports as `not-compared` rather than a pass.
// And a file past the comparison bound is never hashed: its size is reported and the engine withholds
// the verdict, so a bound cannot be mistaken for an equality.

// 二进制文件不该被当成文本去比：一段 NUL 就足以判定，不必把 2 MB 当 UTF-8 解一遍。
const looksBinary = (bytes: Buffer): boolean => bytes.subarray(0, 8192).includes(0)

const readText = async (
  path: string,
  sizeBytes: number
): Promise<NonNullable<Extract<ReproducedFileObservation, { state: 'observed' }>['text']>> => {
  if (sizeBytes > REPRODUCIBILITY_MAX_TEXT_BYTES) return { state: 'skipped', reason: 'too-large' }
  try {
    const bytes = await readFile(path)
    if (looksBinary(bytes)) return { state: 'skipped', reason: 'not-text' }
    return { state: 'read', content: bytes.toString('utf8') }
  } catch {
    return { state: 'skipped', reason: 'read-failed' }
  }
}

const hashFile = async (path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })

const classifyResolutionError = (
  error: unknown
): ReproducedFileObservation & { state: 'unreadable' } => {
  const message = error instanceof Error ? error.message : String(error)
  const reason = message.includes('outside allowed artifact import roots')
    ? 'not-allowed'
    : message.includes('is not a file')
      ? 'not-a-file'
      : message.includes('does not exist')
        ? 'not-found'
        : 'read-failed'

  return { state: 'unreadable', path: '', filename: '', reason }
}

export const createReproductionFileObserver = ({
  allowedImportRoots,
  relativeBaseDirs = [],
  readContent = false
}: {
  allowedImportRoots: string[]
  relativeBaseDirs?: string[]
  /** 只有要做数值/文本比对时才读内容：逐字节比对不需要，读了只是多一份内存。 */
  readContent?: boolean
}): ((path: string) => Promise<ReproducedFileObservation>) => {
  return async (path) => {
    const filename = basename(path)
    let report: Awaited<ReturnType<typeof resolveAllowedImportFilePath>>
    try {
      report = await resolveAllowedImportFilePath(path, allowedImportRoots, relativeBaseDirs)
    } catch (error) {
      return { ...classifyResolutionError(error), path, filename }
    }

    const resolved = report.path
    try {
      const info = await stat(resolved)
      if (info.size > REPRODUCIBILITY_MAX_COMPARE_BYTES) {
        return { state: 'observed', path, filename, sizeBytes: info.size, sha256: '' }
      }

      const observation: Extract<ReproducedFileObservation, { state: 'observed' }> = {
        state: 'observed',
        path,
        filename,
        sizeBytes: info.size,
        sha256: await hashFile(resolved)
      }
      if (readContent) observation.text = await readText(resolved, info.size)
      return observation
    } catch {
      return { state: 'unreadable', path, filename, reason: 'read-failed' }
    }
  }
}
