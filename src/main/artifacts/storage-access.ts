import {
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ArtifactFile } from '../../shared/artifacts'
import type { ArtifactDurability } from './durability'
import type {
  ArtifactMetadata,
  ArtifactPublicationStorage,
  PendingArtifactVersionRouting
} from './publication-types'
import {
  ARTIFACTS_DIR,
  CURRENT_RUN_FILE,
  METADATA_DIR,
  PENDING_DIR,
  SAFE_SEGMENT_PATTERN
} from './storage-layout'

type ArtifactStorageAccessDurability = ArtifactDurability & {
  readMarkerFile?: (path: string) => Promise<string>
}

const assertSafePathSegment = (segment: string): string => {
  if (typeof segment !== 'string') throw new Error('Invalid artifact path segment')
  if (!SAFE_SEGMENT_PATTERN.test(segment)) {
    throw new Error(`Invalid artifact path segment: ${segment}`)
  }
  return segment
}

const normalizeArtifactVersionIds = (versionIds: readonly string[]): string[] => {
  if (!Array.isArray(versionIds) || versionIds.length === 0) {
    throw new Error('Artifact run marker requires Artifact Version ids.')
  }
  const normalized = versionIds
    .map(assertSafePathSegment)
    .sort((left, right) => left.localeCompare(right))
  if (new Set(normalized).size !== normalized.length) {
    throw new Error('Artifact run marker Artifact Version ids must be unique.')
  }
  return normalized
}

const hasControlCharacter = (value: string): boolean =>
  Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0)
    return codePoint !== undefined && (codePoint <= 31 || codePoint === 127)
  })

// Filesystem component limits. APFS and ext4 cap one path component at 255 UTF-8 bytes; NTFS counts 255
// UTF-16 units, which is never tighter for non-ASCII text, so bytes is the portable bound.
const MAX_FILE_NAME_BYTES = 255
// An artifact write names its temporary and backup files after the payload (`.<epochMs>-<uuid>.backup` is
// 57 bytes), and so does a metadata write (`.<uuid>.tmp` is 41). Accepting a name that only fits at 255
// would move the failure later, into the transaction, as the same ENAMETOOLONG the caller was promised it
// would not hit — so the accepted bound keeps that room up front.
const TRANSACTION_NAME_RESERVE_BYTES = 64
const MAX_ARTIFACT_FILENAME_BYTES = MAX_FILE_NAME_BYTES - TRANSACTION_NAME_RESERVE_BYTES
const METADATA_TEMP_NAME_RESERVE_BYTES = 41
const MAX_METADATA_NAME_BYTES = MAX_FILE_NAME_BYTES - METADATA_TEMP_NAME_RESERVE_BYTES

const assertSafeFilename = (filename: string): string => {
  if (
    filename.length === 0 ||
    filename !== basename(filename) ||
    filename === '.' ||
    filename === '..' ||
    filename === METADATA_DIR ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename.includes(':') ||
    hasControlCharacter(filename)
  ) {
    throw new Error(`Invalid artifact filename: ${filename}`)
  }
  const filenameBytes = Buffer.byteLength(filename, 'utf8')
  if (filenameBytes > MAX_ARTIFACT_FILENAME_BYTES) {
    // Named, actionable, and it quotes the name so the writer knows which one to shorten. A raw
    // ENAMETOOLONG from the filesystem names a temp path nobody recognises and arrives after the copy.
    throw new Error(
      `Artifact filename is too long: ${filenameBytes} bytes, over the ` +
        `${MAX_ARTIFACT_FILENAME_BYTES}-byte limit (a name holds ${MAX_FILE_NAME_BYTES} bytes and the ` +
        `atomic write needs ${TRANSACTION_NAME_RESERVE_BYTES} more): ${filename.slice(0, 40)}` +
        `${filename.length > 40 ? '…' : ''}`
    )
  }
  return filename
}

// A sidecar is addressed by the artifact name, and the shipped scheme percent-encoded that whole name.
// Each CJK byte becomes three characters there, so a 30-character Chinese title produced a 270-byte
// sidecar — over the component limit, and the artifact write died with ENAMETOOLONG (field log,
// 2026-09). Names whose encoded form fits keep that exact name (sidecars already on disk must resolve);
// the rest get a bounded, content-addressed name. `@` cannot start an encoded name — encodeURIComponent
// escapes it as `%40` — so the two schemes can never collide on different artifact names.
const encodedMetadataName = (filename: string): string => `${encodeURIComponent(filename)}.json`
const hashedMetadataName = (filename: string): string =>
  `@long-${createHash('sha256').update(filename, 'utf8').digest('hex').slice(0, 32)}.json`

const metadataNameCandidates = (filename: string): readonly string[] => {
  const encoded = encodedMetadataName(filename)
  const hashed = hashedMetadataName(filename)
  const encodedFits = Buffer.byteLength(encoded, 'utf8') <= MAX_METADATA_NAME_BYTES
  return encodedFits && encoded !== hashed ? [encoded, hashed] : [hashed, encoded]
}

const getArtifactMetadataPath = (directory: string, filename: string): string =>
  join(directory, METADATA_DIR, metadataNameCandidates(filename)[0])

const getProjectArtifactDir = (storageRoot: string, projectName: string): string =>
  join(storageRoot, ARTIFACTS_DIR, assertSafePathSegment(projectName))

const getArtifactCurrentRunFilePath = (
  storageRoot: string,
  projectName: string,
  sessionId: string
): string =>
  join(
    getProjectArtifactDir(storageRoot, projectName),
    assertSafePathSegment(sessionId),
    PENDING_DIR,
    CURRENT_RUN_FILE
  )

const assertPathInsideArtifactRoot = (artifactRoot: string, filePath: string): void => {
  const relativePath = relative(artifactRoot, filePath)
  if (relativePath === '' || relativePath === '..' || relativePath.startsWith(`..${sep}`)) {
    throw new Error('Artifact file is outside artifact storage.')
  }
  if (isAbsolute(relativePath)) throw new Error('Artifact file is outside artifact storage.')
}

const isPathInsideRoot = (root: string, filePath: string): boolean => {
  const relativePath = relative(root, filePath)
  return relativePath !== '' && relativePath !== '..' && !relativePath.startsWith(`..${sep}`)
    ? !isAbsolute(relativePath)
    : false
}

const readFilePrefix = async (path: string, maxBytes = 512): Promise<Buffer> => {
  const handle = await open(path, 'r')
  try {
    const sample = Buffer.alloc(maxBytes)
    const { bytesRead } = await handle.read(sample, 0, sample.length, 0)
    return sample.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

const importRootsError = (filePath: string, allowedImportRoots: string[]): Error => {
  const guidance =
    allowedImportRoots.length > 0
      ? ` Write the file under one of these directories and pass that path, or use inline content instead: ${allowedImportRoots.join(', ')}`
      : ' No import roots are configured; use inline content instead.'
  return new Error(
    `Artifact local source path is outside allowed artifact import roots (got "${filePath}").${guidance}`
  )
}

/**
 * Where a local source path was resolved, and what else carries the same name.
 *
 * The relative-resolution rule is deliberate: during a Notebook turn a bare name resolves against the kernel
 * directory, and the session root is only probed for a Notebook `data/...` path, because probing the wider
 * workspace could silently import a stale same-named file from outside the session. What was missing is the
 * signal: the caller could not tell which directory answered, nor that the same name existed elsewhere. A
 * writer that saved its file into the workspace and passed the bare name got the kernel directory's file —
 * or nothing — with no way to see why.
 */
export type ResolvedImportFilePath = {
  path: string
  /** The base directory a relative path was resolved against; absent for an absolute path. */
  resolvedFrom?: string
  /** Other probed roots that also hold a file of that name. Reported, never silently preferred. */
  alsoPresentIn: string[]
}

const resolveAllowedImportFilePath = async (
  filePath: string,
  allowedImportRoots: string[],
  relativeBaseDirs: string[] = []
): Promise<ResolvedImportFilePath> => {
  if (allowedImportRoots.length === 0) throw importRootsError(filePath, allowedImportRoots)
  if (relativeBaseDirs.length === 0 && !isAbsolute(filePath)) {
    throw new Error(
      `Artifact local source path does not exist: "${filePath}". A relative path resolves against the notebook session data dir or the session workspace, but this turn carries neither — pass an absolute path to the already-saved file instead.`
    )
  }
  const candidates = isAbsolute(filePath)
    ? [{ candidatePath: resolve(filePath), baseDir: undefined as string | undefined }]
    : relativeBaseDirs.map((baseDir) => ({ candidatePath: resolve(baseDir, filePath), baseDir }))
  let resolvedFilePath: string | undefined
  let resolvedFrom: string | undefined
  // Every candidate is probed, not just until the first hit, so the ones that also carry the name can be
  // reported instead of staying invisible.
  const alsoPresentIn: string[] = []
  for (const { candidatePath, baseDir } of candidates) {
    try {
      const real = await realpath(candidatePath)
      if (resolvedFilePath === undefined) {
        resolvedFilePath = real
        resolvedFrom = baseDir
      } else {
        alsoPresentIn.push(baseDir ?? candidatePath)
      }
    } catch (error) {
      if (!isMissingFileError(error)) throw error
    }
  }
  if (!resolvedFilePath) {
    const probed = candidates.map(({ baseDir }) => baseDir ?? filePath).join(', ')
    throw new Error(
      `Artifact local source path does not exist: "${filePath}". Looked in: ${probed || 'no base directory this turn'}. Save the file there, or pass an absolute path to the already-saved file, or use inline content instead.`
    )
  }
  const resolvedRoots = (
    await Promise.all(
      allowedImportRoots.map(async (root) => {
        try {
          return await realpath(resolve(root))
        } catch (error) {
          if (isMissingFileError(error)) return undefined
          throw error
        }
      })
    )
  ).filter((root): root is string => typeof root === 'string')
  if (!resolvedRoots.some((root) => isPathInsideRoot(root, resolvedFilePath))) {
    throw importRootsError(filePath, allowedImportRoots)
  }
  if (!(await stat(resolvedFilePath)).isFile()) {
    throw new Error('Artifact local source path is not a file.')
  }
  return {
    path: resolvedFilePath,
    ...(resolvedFrom === undefined ? {} : { resolvedFrom }),
    alsoPresentIn
  }
}

class ArtifactStorageAccess {
  constructor(
    readonly storageRoot: string,
    readonly durability: ArtifactStorageAccessDurability
  ) {}

  getProjectArtifactDir(projectName: string): string {
    return getProjectArtifactDir(this.storageRoot, projectName)
  }

  getPendingRunDir(projectName: string, sessionId: string, runId: string): string {
    return join(this.getProjectArtifactDir(projectName), sessionId, PENDING_DIR, runId)
  }

  getMessageDir(projectName: string, sessionId: string, messageId: string): string {
    return join(this.getProjectArtifactDir(projectName), sessionId, messageId)
  }

  async renameIfPresent(sourcePath: string, targetPath: string): Promise<boolean> {
    try {
      await rename(sourcePath, targetPath)
      return true
    } catch (error) {
      if (isMissingFileError(error)) return false
      throw error
    }
  }

  async readSubdirectoryNames(directory: string): Promise<string[]> {
    try {
      const entries = await readdir(directory, { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch (error) {
      if (isMissingFileError(error)) return []
      throw error
    }
  }

  async readFileEntries(directory: string): Promise<Array<{ name: string }>> {
    try {
      const entries = await readdir(directory, { withFileTypes: true })
      return entries
        .filter((entry) => entry.isFile())
        .map((entry) => ({ name: entry.name }))
        .sort((left, right) => left.name.localeCompare(right.name))
    } catch (error) {
      if (isMissingFileError(error)) return []
      throw error
    }
  }

  async writeArtifactMetadata(
    directory: string,
    filename: string,
    metadata: ArtifactMetadata
  ): Promise<void> {
    if (Object.values(metadata).every((value) => value === undefined)) return
    const metadataDirectory = join(directory, METADATA_DIR)
    await mkdir(metadataDirectory, { recursive: true })
    await this.durability.syncDirectory(directory)
    const path = getArtifactMetadataPath(directory, filename)
    const temporaryPath = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8')
      await this.durability.syncFile(temporaryPath)
      await rename(temporaryPath, path)
      await this.durability.syncDirectory(metadataDirectory)
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
    }
  }

  async readArtifactMetadata(directory: string, filename: string): Promise<ArtifactMetadata> {
    // Two names can legitimately carry one artifact's metadata: the encoded one the shipped scheme wrote,
    // and the bounded one written when encoding does not fit. Read them in the same order the writer
    // prefers, and let a missing candidate fall through instead of ending the read.
    for (const name of metadataNameCandidates(filename)) {
      try {
        const metadata = JSON.parse(
          await readFile(join(directory, METADATA_DIR, name), 'utf8')
        ) as unknown
        if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) return {}
        const value = metadata as Record<string, unknown>
        return {
          ...(typeof value.mimeType === 'string' ? { mimeType: value.mimeType } : {}),
          ...(typeof value.artifactId === 'string' ? { artifactId: value.artifactId } : {}),
          ...(typeof value.versionId === 'string' ? { versionId: value.versionId } : {}),
          ...(Number.isSafeInteger(value.versionNumber)
            ? { versionNumber: value.versionNumber as number }
            : {}),
          ...(typeof value.artifactRunId === 'string'
            ? { artifactRunId: value.artifactRunId }
            : {}),
          ...(typeof value.checksum === 'string' ? { checksum: value.checksum } : {}),
          ...(value.kind === 'plan' || value.kind === 'workspace-adopted'
            ? { kind: value.kind }
            : {})
        }
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
    }
    return {}
  }

  toPendingRouting(metadata: ArtifactMetadata): PendingArtifactVersionRouting | undefined {
    if (
      !metadata.artifactId ||
      !SAFE_SEGMENT_PATTERN.test(metadata.artifactId) ||
      !metadata.versionId ||
      !SAFE_SEGMENT_PATTERN.test(metadata.versionId) ||
      !metadata.artifactRunId ||
      !SAFE_SEGMENT_PATTERN.test(metadata.artifactRunId) ||
      !Number.isSafeInteger(metadata.versionNumber) ||
      metadata.versionNumber! < 1 ||
      !metadata.checksum ||
      !/^[a-f0-9]{64}$/.test(metadata.checksum)
    ) {
      return undefined
    }
    return {
      artifactId: metadata.artifactId,
      versionId: metadata.versionId,
      versionNumber: metadata.versionNumber!,
      artifactRunId: metadata.artifactRunId,
      checksum: metadata.checksum,
      ...(metadata.mimeType ? { mimeType: metadata.mimeType } : {})
    }
  }

  async moveArtifactMetadata(
    sourceDirectory: string,
    targetDirectory: string,
    filename: string
  ): Promise<void> {
    try {
      await mkdir(join(targetDirectory, METADATA_DIR), { recursive: true })
      await rename(
        getArtifactMetadataPath(sourceDirectory, filename),
        getArtifactMetadataPath(targetDirectory, filename)
      )
    } catch (error) {
      if (isMissingFileError(error)) return
      throw error
    }
  }

  async recoverMovedArtifactMetadata(
    sourceDirectory: string,
    targetDirectory: string
  ): Promise<void> {
    const entries = await this.readFileEntries(targetDirectory)
    await Promise.all(
      entries.map((entry) =>
        this.moveArtifactMetadata(sourceDirectory, targetDirectory, entry.name)
      )
    )
  }

  async createArtifactFile(request: {
    projectName: string
    sessionId: string
    filename: string
    filePath: string
    mimeType?: string
    metadata?: ArtifactMetadata
    messageId?: string
    runId?: string
  }): Promise<ArtifactFile> {
    const fileStat = await stat(request.filePath)
    const ownerId = request.messageId ?? request.runId ?? 'artifact'
    return {
      id: `${request.sessionId}:${ownerId}:${request.filename}`,
      projectName: request.projectName,
      sessionId: request.sessionId,
      messageId: request.messageId,
      runId: request.runId,
      name: request.filename,
      path: request.filePath,
      fileUrl: pathToFileURL(request.filePath).href,
      mimeType: request.metadata?.mimeType ?? request.mimeType,
      artifactId: request.metadata?.artifactId,
      versionId: request.metadata?.versionId,
      versionNumber: request.metadata?.versionNumber,
      // The sidecar already carried this; it was dropped here, which is why the renderer could not tell a
      // reconciled workspace file from a tool write.
      ...(request.metadata?.kind ? { writeKind: request.metadata.kind } : {}),
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs
    }
  }
}

const createArtifactPublicationStorage = (
  access: ArtifactStorageAccess,
  listMessageFiles: ArtifactPublicationStorage['listMessageFiles']
): ArtifactPublicationStorage => ({
  durability: access.durability,
  assertSafePathSegment,
  assertSafeFilename,
  normalizeArtifactVersionIds,
  getProjectArtifactDir: (projectName) => access.getProjectArtifactDir(projectName),
  getPendingRunDir: (projectName, sessionId, runId) =>
    access.getPendingRunDir(projectName, sessionId, runId),
  getMessageDir: (projectName, sessionId, messageId) =>
    access.getMessageDir(projectName, sessionId, messageId),
  getArtifactMetadataPath,
  resolveAllowedImportFilePath,
  readFilePrefix,
  renameIfPresent: (sourcePath, targetPath) => access.renameIfPresent(sourcePath, targetPath),
  readSubdirectoryNames: (directory) => access.readSubdirectoryNames(directory),
  readFileEntries: (directory) => access.readFileEntries(directory),
  readArtifactMetadata: (directory, filename) => access.readArtifactMetadata(directory, filename),
  writeArtifactMetadata: (directory, filename, metadata) =>
    access.writeArtifactMetadata(directory, filename, metadata),
  toPendingRouting: (metadata) => access.toPendingRouting(metadata),
  moveArtifactMetadata: (sourceDirectory, targetDirectory, filename) =>
    access.moveArtifactMetadata(sourceDirectory, targetDirectory, filename),
  recoverMovedArtifactMetadata: (sourceDirectory, targetDirectory) =>
    access.recoverMovedArtifactMetadata(sourceDirectory, targetDirectory),
  createArtifactFile: (request) => access.createArtifactFile(request),
  listMessageFiles,
  sha256,
  isMissingFileError
})

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === 'ENOENT'

const sha256 = (value: Buffer): string => createHash('sha256').update(value).digest('hex')

export {
  ArtifactStorageAccess,
  assertPathInsideArtifactRoot,
  assertSafeFilename,
  assertSafePathSegment,
  createArtifactPublicationStorage,
  getArtifactCurrentRunFilePath,
  getArtifactMetadataPath,
  getProjectArtifactDir,
  isMissingFileError,
  isPathInsideRoot,
  resolveAllowedImportFilePath
}
export type { ArtifactStorageAccessDurability }
