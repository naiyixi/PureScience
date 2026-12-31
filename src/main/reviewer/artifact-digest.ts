import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

import type { TurnScope } from '../../shared/reviewer'
import type { PersistedChatSession } from '../../shared/session-persistence'
import type { ArtifactVersionContentResolver } from './host-sdk'
import { resolveArtifactPath } from './host-sdk'
import { resolveTurnScope } from './scope'

// At most this many artifacts are hashed at once. Scientific artifacts can be large, so an unbounded
// fan-out could hold many whole files in flight and exhaust the Electron main process.
const DIGEST_CONCURRENCY = 4

// Digest of an artifact's CURRENT on-disk bytes. Streams the file through the hash rather than reading
// it whole, so a large artifact never lands in memory in one piece. Preferring a content hash means an
// external edit that preserves size and mtime is still detected; the size+mtime fallback keeps a signal
// when the bytes cannot be streamed, and a fully unreadable/missing artifact stays undefined (hashed as
// null, still distinct from any present digest).
const computeArtifactDigest = async (path: string): Promise<string | undefined> => {
  try {
    const hash = createHash('sha256')
    await pipeline(createReadStream(path), hash)
    return `sha256:${hash.digest('hex')}`
  } catch {
    try {
      const fileStat = await stat(path)
      return `size-mtime:${fileStat.size}:${fileStat.mtimeMs}`
    } catch {
      return undefined
    }
  }
}

// One artifact file the resolved scope was pinned to: where its bytes live and the stat fingerprint
// they had at that moment. A caller that caches the resolved scope re-stats these on every hit, so an
// external edit is still noticed without re-hashing every artifact on every `get-for-session`.
export type ScopeEvidenceFile = {
  path: string
  size: number
  mtimeMs: number
}

export type TurnScopeWithEvidence = {
  scope: TurnScope
  // Absent when some artifact could not be stat'ed after hashing — such a scope is correct for this
  // call but must not be cached, because its bytes can no longer be re-validated cheaply.
  evidenceFiles?: ScopeEvidenceFile[]
}

// Resolves the turn scope with every referenced artifact pinned to a digest of its current bytes, so a
// stored review — and any finding locator anchored to a block that produced an artifact — goes stale
// when that artifact is edited outside the app. The structural pass is cheap (no filesystem access);
// only the turn's own artifacts are read, streamed, and hashed in bounded-concurrency batches — and a
// resolver that already verified the bytes (returns `contentDigest`) is trusted for that hash instead
// of streaming the same file a second time.
export const resolveTurnScopeWithArtifactEvidence = async (
  session: PersistedChatSession,
  turnMessageId: string,
  artifactStorageRoot: string,
  resolveArtifactVersion?: ArtifactVersionContentResolver,
  messageBranchId?: string
): Promise<TurnScopeWithEvidence> => {
  const structural = resolveTurnScope(session, turnMessageId, new Map(), messageBranchId)
  const digests = new Map<string, string>()
  const ids = structural.artifactVersionIds
  const evidenceFiles: ScopeEvidenceFile[] = []
  let evidenceComplete = true

  for (let start = 0; start < ids.length; start += DIGEST_CONCURRENCY) {
    await Promise.all(
      ids.slice(start, start + DIGEST_CONCURRENCY).map(async (id) => {
        let resolved: Awaited<ReturnType<ArtifactVersionContentResolver>> | undefined
        let resolutionError: unknown
        try {
          resolved = resolveArtifactVersion
            ? await resolveArtifactVersion({ projectId: session.projectId, versionId: id })
            : undefined
        } catch (error) {
          resolutionError = error
        }

        const path =
          resolved?.path ?? resolveArtifactPath(artifactStorageRoot, session.projectId, id)
        // `contentDigest` is only set by a resolver that read and verified the bytes itself
        // (provenance `resolveVersionContent` checks sha256 against the stored checksum and throws on
        // mismatch). Re-hashing here doubled the full-file read of every artifact on every review load.
        const digest = resolved?.contentDigest ?? (await computeArtifactDigest(path))
        if (digest === undefined) {
          if (resolutionError) throw resolutionError
          throw new Error(`Artifact content is unavailable while freezing Review scope: ${id}`)
        }
        if (resolved?.checksum && digest !== `sha256:${resolved.checksum}`) {
          throw new Error(`Artifact Version checksum changed while freezing Review scope: ${id}`)
        }
        digests.set(id, digest)
        const fingerprint = await stat(path).then(
          (fileStat) => ({ path, size: fileStat.size, mtimeMs: fileStat.mtimeMs }),
          () => undefined
        )
        if (fingerprint) evidenceFiles.push(fingerprint)
        else evidenceComplete = false
      })
    )
  }

  evidenceFiles.sort((left, right) => left.path.localeCompare(right.path))

  return {
    scope: resolveTurnScope(session, turnMessageId, digests, messageBranchId),
    ...(evidenceComplete ? { evidenceFiles } : {})
  }
}

export const resolveTurnScopeWithArtifactDigests = async (
  session: PersistedChatSession,
  turnMessageId: string,
  artifactStorageRoot: string,
  resolveArtifactVersion?: ArtifactVersionContentResolver,
  messageBranchId?: string
): Promise<TurnScope> =>
  (
    await resolveTurnScopeWithArtifactEvidence(
      session,
      turnMessageId,
      artifactStorageRoot,
      resolveArtifactVersion,
      messageBranchId
    )
  ).scope
