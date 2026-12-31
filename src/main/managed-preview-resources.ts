import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, extname } from 'node:path'

import { cpuAttributionFields } from './diagnostics/cpu-attribution'
import { heldSplitFields } from './diagnostics/loop-held-windows'
import { readEventLoopLatency, resetEventLoopLatency } from './diagnostics/event-loop-latency'
import {
  beginFsOperation,
  endFsOperation,
  inFlightFsOperationCount,
  startCanaryRead
} from './diagnostics/fs-queue-probe'
import { createLogger } from './logger'
import type { OfficePreviewAdmissionError } from '../shared/office-preview'
import type {
  AcquireManagedPreviewRequest,
  ManagedPreviewRangeResult,
  ManagedPreviewResource,
  ManagedPreviewSource,
  ReadManagedPreviewRangeRequest,
  ReleaseManagedPreviewRequest
} from '../shared/preview-resources'

// The packaged build's worst interaction frame (432 ms, Files panel) lined up with this channel at ~370 ms
// per call, and main can only say that after the fact. acquire is resolvePath + stat, so this says which of
// the two, per source, and only when a call is slow.
const SLOW_ACQUIRE_THRESHOLD_MS = 50
const previewLog = createLogger('preview-resources')

const MAX_PREVIEW_RANGE_BYTES = 1024 * 1024
const MAX_RELEASED_RESOURCE_TOMBSTONES = 1024
const PREVIEW_SCHEME = 'purescience-preview'
const MANAGED_PREVIEW_SCHEME = {
  scheme: PREVIEW_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
} as const

const MIME_TYPES_BY_EXTENSION: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.webp': 'image/webp'
}

// Accept only a valid MIME essence before exposing it as a response header.
const normalizeMimeType = (value: string | undefined): string | undefined => {
  const essence = value?.split(';', 1)[0]?.trim().toLowerCase()
  if (!essence || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(essence)) return undefined

  return essence === 'text/html' ? 'text/html; charset=utf-8' : essence
}

const inferMimeType = (filePath: string, fallback?: string): string =>
  MIME_TYPES_BY_EXTENSION[extname(filePath).toLowerCase()] ??
  normalizeMimeType(fallback) ??
  'application/octet-stream'

type ManagedPreviewResourcesOptions = {
  resolvePath: (
    source: ManagedPreviewSource,
    request: AcquireManagedPreviewRequest
  ) => Promise<string>
  createId?: () => string
}

type ManagedPreviewResourceSnapshot = {
  size: number
  version: number
  dev: bigint
  ino: bigint
  mtimeNs: bigint
}

type AcquireManagedPreviewOptions = {
  snapshot: ManagedPreviewResourceSnapshot
  maxBytes: number
}

type ResourceEntry = ManagedPreviewResource & {
  ownerId: number
  filePath: string
  strictSnapshot?: {
    dev: bigint
    ino: bigint
    mtimeNs: bigint
    maxBytes: number
  }
}

type PreviewProtocolResource =
  | Pick<ResourceEntry, 'filePath' | 'mimeType'>
  | {
      fileHandle: FileHandle
      mimeType: string
      size: number
      verifyUnchanged: () => Promise<void>
    }

type RangeReader = {
  read: (
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number
  ) => Promise<{ bytesRead: number }>
}

const snapshotFileStat = (fileStat: BigIntStats): ManagedPreviewResourceSnapshot => {
  if (fileStat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Managed preview file size cannot be represented safely.')
  }

  return {
    size: Number(fileStat.size),
    version: Number(fileStat.mtimeNs) / 1_000_000,
    dev: fileStat.dev,
    ino: fileStat.ino,
    mtimeNs: fileStat.mtimeNs
  }
}

// Every identity field the snapshot admitted must still hold. On Windows `fileHandle.stat()` (uv_fs_fstat)
// returns the timestamps the file object cached when the handle was opened, so an in-place rewrite through
// another handle is invisible to it (measured 2026-12-31: the Windows shard failed `managed-preview-protocol`
// "fails a strict stream when the admitted inode changes during the read" — the 192 KiB file rewritten with
// the same size mid-stream resolved instead of rejecting). The end-of-stream check therefore also stats the
// path, whose metadata is read fresh on every platform; a replaced path is rejected too (fail-closed).
export const statMatchesSnapshot = (
  fileStat: BigIntStats,
  snapshot: { size: number; dev: bigint; ino: bigint; mtimeNs: bigint; maxBytes: number }
): boolean =>
  fileStat.isFile() &&
  fileStat.size === BigInt(snapshot.size) &&
  fileStat.size <= BigInt(snapshot.maxBytes) &&
  fileStat.mtimeNs === snapshot.mtimeNs &&
  fileStat.dev === snapshot.dev &&
  fileStat.ino === snapshot.ino

// End-of-stream identity check: the pinned handle AND the path must both still match the admitted snapshot.
// Both are required because Windows `fileHandle.stat()` returns metadata cached when the handle was opened
// (measured 2026-12-31, Windows shard 4/8: rewriting the 192 KiB file in place mid-stream was not observed
// through the handle), while the path stat is read fresh everywhere.
export const previewResourceStillMatches = async (
  resource: {
    filePath: string
    size: number
    strictSnapshot?: { dev: bigint; ino: bigint; mtimeNs: bigint; maxBytes: number }
  },
  fileHandle: { stat: (options: { bigint: true }) => Promise<BigIntStats> }
): Promise<boolean> => {
  const snapshot = { ...resource.strictSnapshot!, size: resource.size }
  const handleUnchanged = statMatchesSnapshot(await fileHandle.stat({ bigint: true }), snapshot)
  const pathStat = await stat(resource.filePath, { bigint: true }).catch(() => undefined)
  const pathUnchanged = pathStat !== undefined && statMatchesSnapshot(pathStat, snapshot)
  return handleUnchanged && pathUnchanged
}

const readExactRange = async (
  reader: RangeReader,
  buffer: Uint8Array,
  position: number
): Promise<void> => {
  let totalBytesRead = 0

  // FileHandle.read may return a short read; EOF before the buffer is full means the file changed.
  while (totalBytesRead < buffer.byteLength) {
    const { bytesRead } = await reader.read(
      buffer,
      totalBytesRead,
      buffer.byteLength - totalBytesRead,
      position + totalBytesRead
    )
    if (bytesRead <= 0) throw new Error('Managed preview file changed during the range read.')
    totalBytesRead += bytesRead
  }
}

// Stores capability metadata only; file bytes remain on disk until a protocol or range read occurs.
class ManagedPreviewResources {
  private readonly resources = new Map<string, ResourceEntry>()
  private readonly releasedOwners = new Map<string, number>()
  private readonly createId: () => string

  constructor(private readonly options: ManagedPreviewResourcesOptions) {
    this.createId = options.createId ?? randomUUID
  }

  async inspect(request: AcquireManagedPreviewRequest): Promise<ManagedPreviewResourceSnapshot> {
    // Resolve through the managed repository so metadata checks never accept an arbitrary path.
    const filePath = await this.options.resolvePath(request.source, request)
    const fileStat = await stat(filePath, { bigint: true })
    if (!fileStat.isFile()) throw new Error('Managed preview path is not a file.')

    return snapshotFileStat(fileStat)
  }

  async acquire(
    ownerId: number,
    request: AcquireManagedPreviewRequest,
    options?: AcquireManagedPreviewOptions
  ): Promise<ManagedPreviewResource> {
    // Resolve through the managed repository before minting an owner-scoped capability URL.
    const startedAt = Date.now()
    // Nine slow acquires split 212 ms of blocking against 220 ms of call, and two of them were awaiting
    // rather than working. The CPU sample says which without a profiler: same window as `startedAt`.
    const cpuStartedAt = process.cpuUsage()
    resetEventLoopLatency()
    // Started alongside the work and awaited after it, so the canary covers the same window as the acquire.
    const canary = startCanaryRead()
    beginFsOperation()
    const filePath = await this.options.resolvePath(request.source, request)
    const resolveMs = Date.now() - startedAt
    const fileStat = await stat(filePath, { bigint: true })
    endFsOperation()
    const statMs = Date.now() - startedAt - resolveMs
    const acquireMs = resolveMs + statMs
    // Sampled at the same instant as the total, before the canary below is awaited.
    const cpuEndedAt = process.cpuUsage()
    if (acquireMs >= SLOW_ACQUIRE_THRESHOLD_MS) {
      try {
        // The path itself is user data; only its segment costs, the source and the queue readings are reported.
        // The canary answers a value now: a failed read is a named reason, not a missing field that reads as
        // "the pool was fine" (see `fs-queue-probe`).
        const canaryReading = await canary
        previewLog.warn('managed preview acquire was slow', {
          source: request.source,
          resolveMs,
          statMs,
          ...(canaryReading.ok
            ? { canaryMs: canaryReading.canaryMs }
            : { canaryFailure: canaryReading.reason }),
          inFlightFsOperations: inFlightFsOperationCount(),
          ...readEventLoopLatency(),
          ...cpuAttributionFields(cpuStartedAt, cpuEndedAt, acquireMs),
          ...heldSplitFields(startedAt, acquireMs)
        })
      } catch {
        // Best-effort: a diagnostic must never replace the acquire result.
      }
    }

    if (!fileStat.isFile()) {
      throw new Error('Managed preview path is not a file.')
    }
    const fileSnapshot = snapshotFileStat(fileStat)
    if (options && fileSnapshot.size > options.maxBytes) {
      const error: OfficePreviewAdmissionError = Object.assign(
        new Error('Managed preview file is too large.'),
        {
          code: 'FILE_TOO_LARGE' as const,
          size: fileSnapshot.size,
          limit: options.maxBytes
        }
      )
      throw error
    }
    if (
      options &&
      (fileSnapshot.size !== options.snapshot.size ||
        fileSnapshot.mtimeNs !== options.snapshot.mtimeNs ||
        fileSnapshot.dev !== options.snapshot.dev ||
        fileSnapshot.ino !== options.snapshot.ino)
    ) {
      throw new Error('Managed preview file changed after admission.')
    }

    const id = this.createId()
    const resource: ManagedPreviewResource = {
      id,
      url: `${PREVIEW_SCHEME}://${id}/${encodeURIComponent(basename(filePath))}`,
      size: fileSnapshot.size,
      mimeType: inferMimeType(filePath, request.mimeType),
      version: fileSnapshot.version
    }

    this.releasedOwners.delete(id)
    this.resources.set(id, {
      ...resource,
      ownerId,
      filePath,
      ...(options
        ? {
            strictSnapshot: {
              dev: options.snapshot.dev,
              ino: options.snapshot.ino,
              mtimeNs: options.snapshot.mtimeNs,
              maxBytes: options.maxBytes
            }
          }
        : {})
    })
    return resource
  }

  async readRange(
    ownerId: number,
    request: ReadManagedPreviewRangeRequest
  ): Promise<ManagedPreviewRangeResult> {
    // IPC reads are intentionally bounded so PDF.js cannot transfer an entire large file at once.
    const resource = this.getOwnedResource(ownerId, request.resourceId)
    const { begin, end } = request

    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin) {
      throw new Error('Invalid managed preview range.')
    }
    if (end > resource.size) {
      throw new Error('Managed preview range is outside the file.')
    }
    if (end - begin > MAX_PREVIEW_RANGE_BYTES) {
      throw new Error('Managed preview range exceeds the maximum size.')
    }

    const buffer = Buffer.allocUnsafe(end - begin)
    const fileHandle = await open(resource.filePath, 'r')

    try {
      await readExactRange(fileHandle, buffer, begin)

      return {
        begin,
        end,
        total: resource.size,
        data: new Uint8Array(buffer)
      }
    } finally {
      await fileHandle.close()
    }
  }

  release(ownerId: number, request: ReleaseManagedPreviewRequest): void {
    const resource = this.resources.get(request.resourceId)
    if (!resource) {
      if (this.releasedOwners.get(request.resourceId) === ownerId) return
      throw new Error('Managed preview resource is not available.')
    }
    if (resource.ownerId !== ownerId) {
      throw new Error('Managed preview resource is not available.')
    }
    this.revokeResource(request.resourceId, resource.ownerId)
  }

  releaseOwner(ownerId: number): void {
    // Renderer teardown is the final backstop for resources not released by React cleanup.
    for (const [resourceId, resource] of this.resources) {
      if (resource.ownerId === ownerId) this.revokeResource(resourceId, ownerId)
    }
    for (const [resourceId, releasedOwnerId] of this.releasedOwners) {
      if (releasedOwnerId === ownerId) this.releasedOwners.delete(resourceId)
    }
  }

  async resolveProtocolResource(resourceId: string): Promise<PreviewProtocolResource> {
    // Protocol access uses the unguessable resource id and never accepts a renderer-supplied path.
    const resource = this.resources.get(resourceId)

    if (!resource) {
      throw new Error('Managed preview resource is not available.')
    }

    if (!resource.strictSnapshot) {
      return { filePath: resource.filePath, mimeType: resource.mimeType }
    }

    // Open first and fstat the same handle that will be streamed. Holding the handle pins the
    // admitted inode while the protocol caps the response to the approved byte count.
    const fileHandle = await open(resource.filePath, 'r')
    try {
      const fileStat = await fileHandle.stat({ bigint: true })
      if (
        !fileStat.isFile() ||
        fileStat.size !== BigInt(resource.size) ||
        fileStat.size > BigInt(resource.strictSnapshot.maxBytes) ||
        fileStat.mtimeNs !== resource.strictSnapshot.mtimeNs ||
        fileStat.dev !== resource.strictSnapshot.dev ||
        fileStat.ino !== resource.strictSnapshot.ino
      ) {
        this.revokeResource(resourceId, resource.ownerId)
        throw new Error('Managed preview file changed after capability creation.')
      }

      const verifyUnchanged = async (): Promise<void> => {
        if (!(await previewResourceStillMatches(resource, fileHandle))) {
          this.revokeResource(resourceId, resource.ownerId)
          throw new Error('Managed preview file changed during protocol streaming.')
        }
      }

      return {
        fileHandle,
        mimeType: resource.mimeType,
        size: resource.size,
        verifyUnchanged
      }
    } catch (error) {
      await fileHandle.close()
      throw error
    }
  }

  private revokeResource(resourceId: string, ownerId: number): void {
    this.resources.delete(resourceId)
    this.releasedOwners.set(resourceId, ownerId)
    while (this.releasedOwners.size > MAX_RELEASED_RESOURCE_TOMBSTONES) {
      const oldestResourceId = this.releasedOwners.keys().next().value
      if (oldestResourceId === undefined) break
      this.releasedOwners.delete(oldestResourceId)
    }
  }

  private getOwnedResource(ownerId: number, resourceId: string): ResourceEntry {
    const resource = this.resources.get(resourceId)

    if (!resource || resource.ownerId !== ownerId) {
      throw new Error('Managed preview resource is not available.')
    }

    return resource
  }
}

export {
  MANAGED_PREVIEW_SCHEME,
  ManagedPreviewResources,
  MAX_PREVIEW_RANGE_BYTES,
  PREVIEW_SCHEME,
  readExactRange
}
export type {
  AcquireManagedPreviewOptions,
  ManagedPreviewResourceSnapshot,
  ManagedPreviewResourcesOptions,
  PreviewProtocolResource
}
