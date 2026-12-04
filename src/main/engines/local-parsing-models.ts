/**
 * Local parsing models, from the app's side: what this build ships, what is on disk, and the one way to
 * fetch one.
 *
 * Three things this module deliberately does not do:
 *   * it does not carry paths. The manifest reading is pathless (`ModelWeightManifestReport`), and the
 *     views below add no location either — the renderer never needs to know where a weight landed, and a
 *     settings panel that leaks folder layout is a settings panel that leaks user names.
 *   * it does not decide what may be downloaded. The refusal rules live in `planWeightDownload`, which the
 *     fetch primitive owns; this module maps a manifest entry onto the primitive's spec and hands it over.
 *   * it does not claim a model is verified because a file exists. `installed` below is the *same verdict a
 *     load gets* — the published digest recomputed over the cached bytes — so a weight that was truncated or
 *     edited after it was downloaded reads as "not on this machine" here rather than as present-but-unusable,
 *     and the download control comes back. Two surfaces disagreeing about the same file is what leaves a
 *     reader with nothing to do: the parse fails, and the panel that could refetch it says it is already
 *     there.
 */

import { stat } from 'node:fs/promises'

import type { ModelWeightEntry } from './model-weight-manifest'
import {
  readShippedModelWeightManifest,
  type ModelWeightManifestReport
} from './model-weight-manifest-file'
import {
  downloadModelWeightsStreaming,
  modelWeightPath,
  sha256OfFile,
  streamUrlToFile,
  type WeightDownloadOutcome,
  type WeightSpec
} from './model-weight-cache'

/** A manifest entry as the renderer may see it: no url, no path. */
export type LocalParsingModelView = Readonly<{
  id: string
  revision: string
  publisher: string
  bytes: number
  license: string
  kind: ModelWeightEntry['kind']
  sha256: string
  publisherMd5?: string
  /**
   * True only when the cached bytes match the published digest — the same question `resolveVerifiedLocalParsingWeight`
   * answers for a load. False for absent, mismatch and unreadable alike: each of those ends with the download
   * control offered, which is the only way out of all three.
   */
  installed: boolean
  /**
   * Which of the five states the cached bytes are in, named rather than collapsed into the boolean: "nothing
   * cached" and "there but not the published bytes" lead to different words and the same next step.
   * `unverifiable` cannot arise here — these rows exist only for entries of a usable manifest, so the published
   * digest is always known.
   */
  state: LocalParsingWeightVerdict['state']
}>

export type LocalParsingModelsView = Readonly<{
  report: ModelWeightManifestReport
  models: readonly LocalParsingModelView[]
}>

/** The fetch outcome, reduced to what a settings panel shows. */
export type LocalParsingDownloadView = Readonly<{
  status: WeightDownloadOutcome['status']
  modelId: string
  /** Present when the weight is now cached: the digest of the file that was verified. */
  verifiedSha256?: string
  message: string
}>

/** Maps a manifest entry onto the fetch primitive's spec. Field names differ; the meaning does not. */
export const weightSpecForEntry = (entry: ModelWeightEntry): WeightSpec => ({
  modelId: entry.id,
  url: entry.url,
  bytes: entry.bytes,
  sha256: entry.sha256,
  license: entry.license
})

/**
 * The digest question about bytes that are already on disk, against a digest that is already known.
 *
 * Split out from the manifest lookup so the two callers that ask it — a load, and the settings reading —
 * do not each re-read the manifest, and so both get the same five states from the same code. A matching
 * byte count is not a matching file: the size is reported, never used as a short-circuit.
 *
 * Never throws: every way it can fail is a state.
 */
export const verifyCachedWeightBytes = async (input: {
  path: string
  expectedSha256: string
}): Promise<LocalParsingWeightVerdict> => {
  const { path, expectedSha256 } = input
  let bytes: number
  try {
    const info = await stat(path)
    if (!info.isFile()) {
      return { state: 'unreadable', path, detail: 'the cached weight is not a regular file' }
    }
    bytes = info.size
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return { state: 'absent', path }
    return { state: 'unreadable', path, detail: describeError(error) }
  }

  let actualSha256: string
  try {
    actualSha256 = await sha256OfFile(path)
  } catch (error) {
    return { state: 'unreadable', path, detail: describeError(error) }
  }
  if (actualSha256 !== expectedSha256) {
    return { state: 'mismatch', path, expectedSha256, actualSha256 }
  }
  return { state: 'verified', path, bytes, sha256: actualSha256 }
}

/**
 * What a *load* may conclude about the bytes it is about to hand an engine.
 *
 * The settings reading asks the same question of the same file (see `readLocalParsingModels`): one verdict,
 * two surfaces, so a cache entry cannot read as installed in one place and unusable in the other.
 *
 * The five outcomes stay distinct because they demand different words on screen:
 *   absent       — nothing cached; a download is the next step.
 *   verified     — recomputed digest equals the published one.
 *   mismatch     — the file is there and is not the published bytes. Refuse; do not load it.
 *   unverifiable — no published digest to compare with (no manifest, or no entry for this id).
 *   unreadable   — the file exists but cannot be hashed (permissions, not a regular file, I/O error).
 */
export type LocalParsingWeightVerdict =
  | { state: 'absent'; path: string }
  | { state: 'verified'; path: string; bytes: number; sha256: string }
  | { state: 'mismatch'; path: string; expectedSha256: string; actualSha256: string }
  | { state: 'unverifiable'; path: string; detail: string }
  | { state: 'unreadable'; path: string; detail: string }

/**
 * Recomputes the published digest over the cached weight before a caller loads it.
 *
 * Never throws: every way it can fail is a state. `fromDir` exists so tests can point the manifest
 * lookup at a fixture; production callers leave it out and the module's own directory is used.
 */
export const resolveVerifiedLocalParsingWeight = async (input: {
  cacheDir: string
  modelId: string
  override?: string
  resourcesPath?: string
  fromDir?: string
}): Promise<LocalParsingWeightVerdict> => {
  const path = modelWeightPath(input.cacheDir, input.modelId)
  const reading = readShippedModelWeightManifest({
    override: input.override,
    resourcesPath: input.resourcesPath,
    fromDir: input.fromDir ?? __dirname
  })
  const entries = reading.state?.state === 'usable' ? reading.state.manifest.entries : []
  const entry = entries.find((candidate) => candidate.id === input.modelId)
  if (!entry) {
    return {
      state: 'unverifiable',
      path,
      detail:
        reading.state?.state === 'usable'
          ? `the shipped manifest has no entry for ${input.modelId}`
          : `the shipped manifest is not usable (${reading.report.state}${
              reading.report.reason === undefined ? '' : `: ${reading.report.reason}`
            })`
    }
  }

  return verifyCachedWeightBytes({ path, expectedSha256: entry.sha256 })
}

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * What the settings section shows: the reading of the shipped manifest (including the two ways it can be
 * unusable) plus, for every entry, the verdict on the bytes it would hand an engine.
 *
 * The verdict is the load's, not a byte count: `installed` is true only when the published digest matches the
 * cached file, and `state` names which of the five outcomes it was. That is more work than `stat` (one hash per
 * cached model, ~0.36 s for the 298 MB asset on this machine) and it is the only reading that cannot tell a
 * reader "it is on this machine" while the parse path refuses the same file.
 */
export const readLocalParsingModels = async (input: {
  cacheDir: string
  override?: string
  resourcesPath?: string
  fromDir: string
}): Promise<LocalParsingModelsView> => {
  const reading = readShippedModelWeightManifest({
    override: input.override,
    resourcesPath: input.resourcesPath,
    fromDir: input.fromDir
  })
  const entries = reading.state?.state === 'usable' ? reading.state.manifest.entries : []
  const models = await Promise.all(
    entries.map(async (entry) => {
      // The manifest was just read: ask the digest question directly rather than looking the entry up again.
      const verdict = await verifyCachedWeightBytes({
        path: modelWeightPath(input.cacheDir, entry.id),
        expectedSha256: entry.sha256
      })
      return {
        id: entry.id,
        revision: entry.revision,
        publisher: entry.publisher,
        bytes: entry.bytes,
        license: entry.license,
        kind: entry.kind,
        sha256: entry.sha256,
        ...(entry.publisherMd5 ? { publisherMd5: entry.publisherMd5 } : {}),
        installed: verdict.state === 'verified',
        state: verdict.state
      }
    })
  )
  return { report: reading.report, models }
}

/**
 * Fetches one model, streaming to disk and verifying as it arrives. The refusal rules are the primitive's,
 * so a model with an unpublishable digest, or a fetch without consent, is refused here for the same reason
 * it is refused there — and nothing is left on disk when a transfer fails or a digest does not match.
 */
export const downloadLocalParsingModel = async (input: {
  id: string
  consent: boolean
  cacheDir: string
  override?: string
  resourcesPath?: string
  fromDir: string
  /** Test seam: the byte source. Defaults to the real network. */
  streamWeights?: typeof streamUrlToFile
}): Promise<LocalParsingDownloadView> => {
  const reading = readShippedModelWeightManifest({
    override: input.override,
    resourcesPath: input.resourcesPath,
    fromDir: input.fromDir
  })
  const entries = reading.state?.state === 'usable' ? reading.state.manifest.entries : []
  const specs = entries.map(weightSpecForEntry)
  const outcome = await downloadModelWeightsStreaming({
    modelId: input.id,
    cacheDir: input.cacheDir,
    specs,
    consent: input.consent,
    streamWeights: input.streamWeights ?? streamUrlToFile
  })
  return {
    status: outcome.status,
    modelId: input.id,
    ...('verifiedSha256' in outcome ? { verifiedSha256: outcome.verifiedSha256 } : {}),
    message: describeDownloadOutcome(outcome)
  }
}

/**
 * The message a user reads. The refusal states are the interesting ones: each says which rule stopped it,
 * because "could not verify" and "you have not agreed yet" are different answers to "why did nothing
 * happen".
 */
const describeDownloadOutcome = (outcome: WeightDownloadOutcome): string => {
  switch (outcome.status) {
    case 'cached':
      return '已在本地缓存，且校验值与本清单一致。'
    case 'downloaded':
      // The reader is told when the bytes did not come from the published location: a mirror was used, and
      // "downloaded" alone would hide that. Same sentence either way, one clause added when it is not origin.
      return outcome.via && outcome.via !== 'origin'
        ? `已下载并校验通过（经镜像 ${outcome.via}），可在本机离线使用。`
        : '已下载并校验通过，可在本机离线使用。'
    case 'needs-consent':
      return outcome.message
    case 'unresolved':
      return outcome.message
    case 'checksum-mismatch':
      return outcome.message
    case 'failed':
      return outcome.message
  }
}
