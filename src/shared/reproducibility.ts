import type { ArtifactVersionProvenance } from './artifact-provenance'
import type { EnvironmentLock } from './environment-lock'
import type { OutputComparison } from './reproduction-comparator'

// 这个类型在别处（服务、报告）都要用；从这一层再导一次，免得各处去猜它住在哪。
export type { OutputComparison }
import type { ReproductionGradeReport } from './reproduction-grade'

// Reproduction verification contract.
//
// The point of this module is the honesty boundary: a Version is only "reproduced" when the
// application itself re-executed the sealed recipe AND every required file compared identical.
// Anything less must say so — a caller-supplied byte match is reported as `bytes-match`, a bound
// (size/count) that stops a comparison is reported as `not-compared`, and an incomplete recipe is
// never partially credited. Deterministic and side-effect free so both the main process and tests
// evaluate the same rules; the surfaces (agent tool, panel) only render what this returns.

export const REPRODUCIBILITY_SCHEMA_VERSION = 1

// A comparison that cannot be performed inside these limits must report `not-compared` — never
// `identical` — so a bound can never silently turn into a pass.
export const REPRODUCIBILITY_MAX_COMPARE_BYTES = 64 * 1024 * 1024

/**
 * 带内容比对（数值/文本）时读回文本的上限。比逐字节比对的上限小得多：这里要把内容整个放进内存，
 * 而 64 MB 的 `--max-chars` 级文本没有比对价值 —— 超出就明说 `too-large`，不当成"内容一样"。
 */
export const REPRODUCIBILITY_MAX_TEXT_BYTES = 2 * 1024 * 1024
export const REPRODUCIBILITY_MAX_COMPARED_FILES = 200

export type ReproducibilityGapReason =
  | 'artifact-content-unavailable'
  | 'execution-evidence-missing'
  | 'execution-script-truncated'
  | 'environment-evidence-missing'
  | 'environment-evidence-incomplete'
  | 'producer-run-unidentified'
  | 'input-content-unavailable'
  | 'no-re-execution-evidence'
  | 'no-reproduced-files'
  | 'no-counterpart-in-recipe'
  | 'comparison-bound-exceeded'
  | 'comparison-limit-reached'
  | 'reproduction-not-hashed'
  | 'reproduction-file-unreadable'
  | 'reproduction-file-ambiguous'
  | 'reproduction-file-missing'

// Caveats do not block a verdict, but every surface must disclose them. They exist for the parts of a
// recipe that are recorded "best effort" — a cached, partially validated package inventory, for example —
// where refusing to check would make the feature useless while silence would overstate the evidence.
export type ReproducibilityCaveat =
  'environment-inventory-best-effort' | 'environment-inventory-cache-reused'

// Reproduction anchor (PB-6): what level of cross-machine reproducibility this recipe actually claims.
// When the run executed inside a container whose image digest was recorded, the digest travels here so a
// receiver can pull the exact image. Without a container the recipe must say — in the record, not only in
// prose — that byte-level reproduction is claimed only for the same interpreter and dependency versions;
// it must never read as a promise of pixel-identical output on another machine.
export type ReproductionAnchor =
  | {
      schemaVersion: 1
      scope: 'container-image'
      container: { image: string; digest: string }
    }
  | {
      schemaVersion: 1
      scope: 'same-interpreter-same-dependencies'
      note: string
    }

export const REPRODUCTION_ANCHOR_SCHEMA_VERSION = 1 as const

export const NO_CONTAINER_REPRODUCTION_NOTE =
  'No container execution was recorded for this run. Byte-level reproduction is only claimed for the same interpreter and the same dependency versions (see the environment lock); cross-machine pixel-identical output is NOT claimed.'

export const buildReproductionAnchor = (input?: {
  container?: { image?: string; digest?: string | null } | null
}): ReproductionAnchor => {
  const container = input?.container
  const digest = container?.digest?.trim() ?? ''
  if (container && digest !== '') {
    return {
      schemaVersion: REPRODUCTION_ANCHOR_SCHEMA_VERSION,
      scope: 'container-image',
      container: { image: container.image?.trim() || 'unspecified', digest }
    }
  }
  if (container && (container.image ?? '').trim() !== '') {
    return {
      schemaVersion: REPRODUCTION_ANCHOR_SCHEMA_VERSION,
      scope: 'same-interpreter-same-dependencies',
      note: `Container image "${container.image}" was configured but no image digest was recorded. Byte-level reproduction is only claimed for the same interpreter and the same dependency versions; cross-machine pixel-identical output is NOT claimed.`
    }
  }
  return {
    schemaVersion: REPRODUCTION_ANCHOR_SCHEMA_VERSION,
    scope: 'same-interpreter-same-dependencies',
    note: NO_CONTAINER_REPRODUCTION_NOTE
  }
}

export type ReproducibilityRecipeFile = {
  filename: string
  sha256: string
  sizeBytes: number
}

export type ReproducibilityRecipeInput = ReproducibilityRecipeFile & {
  association: string
  contentAvailable: boolean
}

export type ReproducibilityRecipeExecution = {
  kernelKind: string
  environmentName?: string
  runs: Array<{
    runId: string
    runIndex: number
    status: string
    scriptBytes: number
  }>
}

export type ReproducibilityRecipeEnvironment = {
  name: string
  kernelKind: string
  runtimeSource: string
  runtimeVersion?: string
  platform?: string
  architecture?: string
  packageCount: number
  packages: Array<{
    name: string
    version?: string
    versionStatus: string
    /**
     * 哪几个探针看见了这一条（`python-importlib-metadata` 是已安装清单，`python-kernel-modules` 是内核
     * 加载的模块）。旧记录没有这个字段——缺席不等于"没有证据来源"，读侧必须把它当作"不知道"而不是"没有"。
     */
    evidenceSources?: readonly string[]
  }>
  captureStatus: string
  warnings: string[]
}

export type SealedReproducibilityRecipe = {
  schemaVersion: typeof REPRODUCIBILITY_SCHEMA_VERSION
  identity: {
    artifactId: string
    versionId: string
    versionNumber: number
    filename: string
    contentType?: string
  }
  expected: { sha256: string; sizeBytes: number }
  execution: ReproducibilityRecipeExecution | null
  environment: ReproducibilityRecipeEnvironment | null
  inputs: ReproducibilityRecipeInput[]
  sealed: boolean
  unsealedReasons: ReproducibilityGapReason[]
  // Non-blocking disclosures that must travel with every verdict (see ReproducibilityCaveat).
  caveats: ReproducibilityCaveat[]
  // What level of cross-machine reproducibility is claimed (container digest, or same-interpreter only).
  // Optional for recipes sealed before this field existed — absent means "not recorded", never "container".
  reproduction?: ReproductionAnchor
}

export type ReproducedFileObservation =
  | {
      state: 'observed'
      path: string
      filename: string
      sizeBytes: number
      sha256: string
      /**
       * 文件内容（仅在调用方要求做内容比对时才有）。缺席不是「内容为空」，而是「这次没读内容」——
       * 数值/文本比对没有内容就不能下结论，接口留空串会把两种情况混成一种。
       */
      text?:
        | { state: 'read'; content: string }
        | { state: 'skipped'; reason: 'too-large' | 'not-text' | 'read-failed' }
    }
  | {
      state: 'unreadable'
      path: string
      filename: string
      reason: 'not-found' | 'not-allowed' | 'not-a-file' | 'read-failed' | 'ambiguous'
    }

export type ReproducibilityFileOutcome =
  | 'identical'
  /**
   * 内容不同，但差别落在**事先声明**的容差里（数值序列的浮点表示、文本的换行风格）。
   *
   * 它刻意不是 `identical`：前者说「差别小到我们事先同意它不重要」，后者说「没有差别」。
   * 判定口径下一步才会用上它；在那之前它只让报告能区分「差一点」与「差很多」——
   * 而这一点现在做不到，两个都只显示成 content-mismatch。
   */
  | 'within-tolerance'
  | 'content-mismatch'
  | 'size-mismatch'
  | 'not-compared'

export type ReproducibilityFileComparison = {
  path: string
  filename: string
  outcome: ReproducibilityFileOutcome
  reason?: ReproducibilityGapReason
  counterpart?: string
  expectedSha256?: string
  reproducedSha256?: string
  expectedSizeBytes?: number
  reproducedSizeBytes?: number
  /** 声明了内容比对时的结果：模式、结论、最大偏差。逐字节比对不用它。 */
  comparison?: OutputComparison
}

export type ReproducibilityVerdict =
  // Only reachable when the application re-executed the sealed recipe itself.
  | 'reproduced'
  // Every compared file matched the sealed Version, but no app-owned re-execution backs it.
  | 'bytes-match'
  | 'not-reproduced'
  | 'inconclusive'
  | 'not-checkable'

export type ReproducibilityEvidenceKind =
  // The app re-ran the recipe (the only path that can yield `reproduced`).
  | 'app-reexecution'
  // Bytes were compared against the sealed Version; nobody re-ran anything.
  | 'external-bytes'
  | 'none'

export type ReproducibilityEvaluation = {
  verdict: ReproducibilityVerdict
  evidenceKind: ReproducibilityEvidenceKind
  counts: {
    compared: number
    identical: number
    /** 字节不同、但差别落在事先声明的容差内。单独计数，因为它在判定上仍不算复现成功。 */
    withinTolerance: number
    mismatched: number
    notCompared: number
  }
  reasons: ReproducibilityGapReason[]
  // Machine labels every surface must render alongside the verdict; they exist so a caller cannot
  // present `bytes-match` as "reproduced" or hide a partial comparison.
  requiredLabels: string[]
}

// One reproduction check, as requested over the artifact RPC and reported back to the agent tool.
export type ArtifactReproducibilityCheckRequest = {
  projectId: string
  appSessionId: string
  artifactId: string
  versionId: string
  // Runtime-owned capability envelope fields. The artifact RPC rejects a request whose envelope does
  // not match the turn's capability, so these are filled from the trusted per-turn handoff — never from
  // the model — exactly like an artifact write.
  artifactStorageSessionId: string
  artifactRunId: string
  // Ask the app to re-run the sealed recipe itself, in an isolated directory, and grade that run's
  // own output. This is a request, not a claim: the verdict only becomes `reproduced` when the app
  // really executed the replay, and a replay that cannot run is reported with its refusal.
  reexecute?: boolean
  // Paths of the files a reproduction produced, compared when the app did not re-run the recipe
  // itself. Ignored for a re-execution: the app grades what it produced, not what it was handed.
  reproducedFiles: string[]
  // Roots the app authorized for this turn (artifact MCP environment). A path outside them becomes a
  // `not-compared` outcome instead of a silent read.
  allowedImportRoots: string[]
  relativeBaseDirs?: string[]
  /**
   * 声明后才做内容比对。字节相同永远优先；字节不同时按这里的模式与容忍度再看一次，
   * 结果落成 `within-tolerance`（不是 `identical`），判定仍不复现。
   */
  declaredComparison?: DeclaredOutputComparison
}

/**
 * 记录侧的内容，按 versionId 从仓库读回。做数值/文本比对时才需要 —— 逐字节比对只要摘要。
 * 四种 `skipped` 分开命名：没读到、太大、不是文本、读失败，处理方式各不相同。
 */
export type RecordedContent =
  | { state: 'read'; content: string }
  | { state: 'skipped'; reason: 'unavailable' | 'too-large' | 'not-text' | 'read-failed' }

/**
 * 记录侧自带的内容类型 → 比对声明。导出/封存时就已经知道这份产物是文本还是二进制，把它直接变成
 * 一条声明，比让每个调用方各写一份「要不要比对」更不容易漏：漏了的结果是 `notCompared>0` 恒成立，
 * 报告看起来像「没比对」而不是「没声明」。
 *
 * 只推导**文本**：数值比对的容差是作者意图的一部分，猜一个容差不是宽容，是伪造一次通过。
 */
export const declaredComparisonFromContentType = (
  contentType: string | undefined
): DeclaredOutputComparison | undefined => {
  if (!contentType) return undefined
  const normalized = contentType.toLowerCase()
  const textLike =
    normalized.startsWith('text/') ||
    normalized.includes('json') ||
    normalized.includes('xml') ||
    normalized.includes('yaml') ||
    normalized.includes('csv')
  return textLike ? { mode: 'text' } : undefined
}

export type DeclaredOutputComparison = {
  mode: 'text' | 'numeric'
  /** 数值模式必须给；文本模式忽略。没给就不是「默认宽容」，是「没声明」。 */
  tolerance?: { relative: number; absolute: number }
}

/**
 * The same check, asked from the window rather than from an agent turn.
 *
 * The envelope fields above exist so the agent's per-turn capability handoff can authorize a call. A
 * person looking at their own project is authorized by the project and session they are looking at, and
 * the provenance read is scoped by those four ids anyway — so those two fields are filled by the app.
 */
export type RendererReproductionCheckRequest = Pick<
  ArtifactReproducibilityCheckRequest,
  'projectId' | 'appSessionId' | 'artifactId' | 'versionId'
> & {
  /** Ask the app to re-run the sealed recipe and grade that run's own output. */
  reexecute?: boolean
  /** Only used when the app did not re-run: compares files the caller produced. */
  reproducedFiles?: string[]
  /**
   * A folder the person picked in the window, holding files a run elsewhere produced. The main process
   * lists it into `reproducedFiles` and authorizes it for this one check — the window has no directory
   * listing of its own, and a list of guesses would be a list of paths the user never confirmed.
   */
  reproducedDirectory?: string
  allowedImportRoots?: string[]
  relativeBaseDirs?: string[]
  /**
   * 声明后才做内容比对（与 agent 那一侧同一份语义）。窗口是人做这个决定的地方，所以声明必须
   * 从这里进得来 —— 在此之前 `numeric` 在生产里不可达。
   */
  declaredComparison?: DeclaredOutputComparison
}

/**
 * 窗口送进来的声明要先过一遍形状：模式只有两个，容忍度必须是有限非负数。
 * 形状不对时**拒绝这次检查**并说出原因，而不是悄悄降级成「没声明」—— 后者会把一个打错的小数
 * 变成一次「未比对」，读起来像没关系。
 */
export const sanitizeDeclaredComparison = (
  input: unknown
):
  | { ok: true; value?: DeclaredOutputComparison }
  | {
      ok: false
      reason: 'not-an-object' | 'mode-unknown' | 'tolerance-not-finite' | 'tolerance-negative'
    } => {
  if (input === undefined || input === null) return { ok: true }
  if (typeof input !== 'object' || Array.isArray(input))
    return { ok: false, reason: 'not-an-object' }
  const record = input as { mode?: unknown; tolerance?: unknown }
  if (record.mode !== 'text' && record.mode !== 'numeric')
    return { ok: false, reason: 'mode-unknown' }
  if (record.mode === 'text') {
    // 文本模式不带容忍度：带了也不该被读，否则同一份声明在两条实现里会有两种意思。
    return { ok: true, value: { mode: 'text' } }
  }
  if (record.tolerance === undefined) return { ok: true, value: { mode: 'numeric' } }
  const tolerance = record.tolerance as { relative?: unknown; absolute?: unknown }
  if (
    typeof tolerance !== 'object' ||
    tolerance === null ||
    typeof tolerance.relative !== 'number' ||
    typeof tolerance.absolute !== 'number'
  ) {
    return { ok: false, reason: 'tolerance-not-finite' }
  }
  if (!Number.isFinite(tolerance.relative) || !Number.isFinite(tolerance.absolute)) {
    return { ok: false, reason: 'tolerance-not-finite' }
  }
  if (tolerance.relative < 0 || tolerance.absolute < 0) {
    return { ok: false, reason: 'tolerance-negative' }
  }
  return {
    ok: true,
    value: {
      mode: 'numeric',
      tolerance: { relative: tolerance.relative, absolute: tolerance.absolute }
    }
  }
}

export type ArtifactReproducibilityReport = {
  checkedAt: string
  recipe: SealedReproducibilityRecipe
  comparisons: ReproducibilityFileComparison[]
  verdict: ReproducibilityVerdict
  evidenceKind: ReproducibilityEvidenceKind
  counts: ReproducibilityEvaluation['counts']
  reasons: ReproducibilityGapReason[]
  requiredLabels: string[]
  /**
   * 复现分级与它的缺口。级别是从上面这些事实推出来的，不额外声称任何东西：
   * 一份没重跑过的结果就是 R1，哪怕它的字节全都对得上。
   */
  grade: ReproductionGradeReport
  /**
   * 这份结果所属环境的 lock：换一台机器重建环境所需的那一份事实。永远有内容 —— 环境没被捕获时
   * 导出的是一份"什么都没记下"的 lock，而不是没有 lock。
   */
  environmentLock: EnvironmentLock
  // Whether the app could replay this recipe, and what is missing when it could not. Producing a plan
  // is not executing it: a runnable plan still yields no `reproduced` verdict until the isolated
  // re-execution runner is wired, and the summary says so.
  replay: ReproducibilityReplaySummary | null
}

export type ReproducibilityReplaySummary = {
  runnable: boolean
  refusals: string[]
  notes: string[]
  kernelKind?: string
  stagedInputCount: number
  expectedOutputCount: number
  // Filled in when the app actually ran the replay: what came back, in the same vocabulary the
  // isolated runner uses. Absent means nothing was executed.
  execution?: {
    state: 'completed' | 'failed' | 'timed-out' | 'refused'
    refusal?: string
    detail: string
    producedOutputCount: number
    missingOutputCount: number
  }
}

const uniqueReasons = (reasons: ReproducibilityGapReason[]): ReproducibilityGapReason[] => [
  ...new Set(reasons)
]

// Derives the sealed recipe from the recorded Version provenance. Everything the app captured is
// used as-is; anything missing becomes an explicit `unsealedReasons` entry instead of a guess.
export const buildSealedReproducibilityRecipe = (
  provenance: ArtifactVersionProvenance,
  options?: { container?: { image?: string; digest?: string | null } | null }
): SealedReproducibilityRecipe => {
  const { descriptor, evidence, execution } = provenance
  const unsealedReasons: ReproducibilityGapReason[] = []

  const expectedSha256 = descriptor.checksum?.trim() ?? ''
  if (!expectedSha256) unsealedReasons.push('artifact-content-unavailable')
  if (provenance.contentStatus.state === 'unavailable') {
    unsealedReasons.push('artifact-content-unavailable')
  }

  if (evidence.producer.state === 'unavailable') unsealedReasons.push('producer-run-unidentified')

  let recipeExecution: ReproducibilityRecipeExecution | null = null
  const runs = execution?.runs ?? []
  if (runs.length === 0) {
    unsealedReasons.push('execution-evidence-missing')
  } else {
    if (runs.some((run) => run.scriptTruncated)) unsealedReasons.push('execution-script-truncated')
    if (runs.some((run) => run.script.trim().length === 0)) {
      unsealedReasons.push('execution-evidence-missing')
    }
    recipeExecution = {
      kernelKind: runs[0].kernelKind,
      ...(runs[0].environmentName ? { environmentName: runs[0].environmentName } : {}),
      runs: runs.map((run) => ({
        runId: run.runId,
        runIndex: run.runIndex,
        status: run.status,
        scriptBytes: run.script.length
      }))
    }
  }

  const environmentEvidence = evidence.environment
  const caveats: ReproducibilityCaveat[] = []
  let recipeEnvironment: ReproducibilityRecipeEnvironment | null = null
  if (!environmentEvidence || evidence.environment_status.state === 'unavailable') {
    unsealedReasons.push('environment-evidence-missing')
  } else {
    // A best-effort (cached, partially validated) inventory does NOT unseal the recipe: the replay
    // reuses the same managed environment by name instead of recreating it, so an incomplete inventory
    // cannot make the byte comparison lie — a drifted environment shows up as a mismatch, never as a
    // pass. It is disclosed as a caveat instead. Claims about the environment (which packages, which
    // versions) still require a complete capture, which is why the caveat travels with the verdict.
    if (
      environmentEvidence.installed_inventory.validation !== 'full-scan' ||
      environmentEvidence.capture_status !== 'complete' ||
      !environmentEvidence.complete
    ) {
      caveats.push('environment-inventory-best-effort')
    }
    if (environmentEvidence.installed_inventory.source === 'cache-reused') {
      caveats.push('environment-inventory-cache-reused')
    }
    recipeEnvironment = {
      name: environmentEvidence.environment_name,
      kernelKind: environmentEvidence.kernel_kind,
      runtimeSource: environmentEvidence.runtime_source,
      ...(environmentEvidence.runtime_version
        ? { runtimeVersion: environmentEvidence.runtime_version }
        : {}),
      ...(environmentEvidence.platform ? { platform: environmentEvidence.platform } : {}),
      ...(environmentEvidence.architecture
        ? { architecture: environmentEvidence.architecture }
        : {}),
      packageCount: environmentEvidence.packages.length,
      packages: environmentEvidence.packages.map((entry) => ({
        name: entry.name,
        ...(entry.version ? { version: entry.version } : {}),
        versionStatus: entry.version_status,
        // Carried through so the lock can tell an installed distribution apart from a module the kernel
        // happened to import (2026-12-08). Dropping it here is what made every capture look like it had
        // "packages with unknown versions".
        ...(entry.evidence_sources.length > 0 ? { evidenceSources: entry.evidence_sources } : {})
      })),
      captureStatus: environmentEvidence.capture_status,
      warnings: environmentEvidence.warnings ?? []
    }
  }

  const unavailableInputIds = new Set(
    (execution?.inputFiles ?? [])
      .filter((file) => file.availability.state === 'unavailable')
      .map((file) => file.inputFileVersionId)
  )
  const inputs: ReproducibilityRecipeInput[] = evidence.inputs.map((input) => ({
    filename: input.filename,
    sha256: input.checksum,
    sizeBytes: input.size_bytes,
    association: input.strongest_association,
    contentAvailable: !unavailableInputIds.has(input.input_file_version_id)
  }))
  if (inputs.some((input) => !input.contentAvailable)) {
    unsealedReasons.push('input-content-unavailable')
  }

  const sealedReasons = uniqueReasons(unsealedReasons)

  return {
    schemaVersion: REPRODUCIBILITY_SCHEMA_VERSION,
    identity: {
      artifactId: evidence.artifact_id,
      versionId: evidence.version_id,
      versionNumber: evidence.version_number,
      filename: evidence.filename,
      ...(evidence.content_type ? { contentType: evidence.content_type } : {})
    },
    expected: { sha256: expectedSha256, sizeBytes: descriptor.size },
    execution: recipeExecution,
    environment: recipeEnvironment,
    inputs,
    reproduction: buildReproductionAnchor(options),
    sealed: sealedReasons.length === 0,
    unsealedReasons: sealedReasons,
    caveats: [...new Set(caveats)]
  }
}

const unreadableReason = (
  reason: Extract<ReproducedFileObservation, { state: 'unreadable' }>['reason']
): ReproducibilityGapReason => {
  if (reason === 'not-found') return 'reproduction-file-missing'
  if (reason === 'ambiguous') return 'reproduction-file-ambiguous'
  return 'reproduction-file-unreadable'
}

// Compares one reproduced file against its counterpart in the sealed recipe. Returned outcomes are
// ordered from "cannot judge" to "judged": any reason to withhold a verdict wins over an equality.
export const compareReproducedFile = ({
  observed,
  counterpart,
  alreadyCompared,
  comparison
}: {
  observed: ReproducedFileObservation
  counterpart?: ReproducibilityRecipeFile
  alreadyCompared: number
  /**
   * 声明了内容比对时由调用方算好传进来（它需要记录侧的内容，那不在这一层手里）。
   * 只影响「字节不同」时的说法：`within-tolerance` 不会被说成 `content-mismatch`，
   * 但它也**不会**被说成 `identical` —— 字节不同就是不同。
   */
  comparison?: OutputComparison
}): ReproducibilityFileComparison => {
  const base = { path: observed.path, filename: observed.filename }

  if (observed.state === 'unreadable') {
    return {
      ...base,
      outcome: 'not-compared',
      reason: unreadableReason(observed.reason),
      ...(counterpart
        ? { counterpart: counterpart.filename, expectedSizeBytes: counterpart.sizeBytes }
        : {})
    }
  }

  if (!counterpart) {
    return {
      ...base,
      outcome: 'not-compared',
      reason: 'no-counterpart-in-recipe',
      reproducedSizeBytes: observed.sizeBytes,
      reproducedSha256: observed.sha256
    }
  }

  const withCounterpart = {
    ...base,
    counterpart: counterpart.filename,
    expectedSha256: counterpart.sha256,
    expectedSizeBytes: counterpart.sizeBytes,
    reproducedSha256: observed.sha256,
    reproducedSizeBytes: observed.sizeBytes
  }

  if (alreadyCompared >= REPRODUCIBILITY_MAX_COMPARED_FILES) {
    return { ...withCounterpart, outcome: 'not-compared', reason: 'comparison-limit-reached' }
  }
  if (
    observed.sizeBytes > REPRODUCIBILITY_MAX_COMPARE_BYTES ||
    counterpart.sizeBytes > REPRODUCIBILITY_MAX_COMPARE_BYTES
  ) {
    return { ...withCounterpart, outcome: 'not-compared', reason: 'comparison-bound-exceeded' }
  }
  if (!observed.sha256) {
    return { ...withCounterpart, outcome: 'not-compared', reason: 'reproduction-not-hashed' }
  }
  if (observed.sizeBytes !== counterpart.sizeBytes) {
    return { ...withCounterpart, outcome: 'size-mismatch' }
  }

  if (observed.sha256 === counterpart.sha256) {
    // 字节一样就是一样，容差插不上话 —— 声明了容差也不会把 identical 降级。
    return { ...withCounterpart, outcome: 'identical', ...(comparison ? { comparison } : {}) }
  }
  if (comparison?.outcome === 'within-tolerance') {
    return { ...withCounterpart, outcome: 'within-tolerance', comparison }
  }
  return {
    ...withCounterpart,
    outcome: 'content-mismatch',
    ...(comparison ? { comparison } : {})
  }
}

// Turns per-file outcomes into one verdict. The order below is the whole guarantee: an unsealed
// recipe cannot be checked, missing re-execution cannot be `reproduced`, one mismatch is enough to
// fail, and any file left uncompared can only ever yield `inconclusive`.
export const evaluateArtifactReproduction = ({
  recipe,
  reexecuted,
  comparisons
}: {
  recipe: SealedReproducibilityRecipe
  reexecuted: boolean
  comparisons: ReproducibilityFileComparison[]
}): ReproducibilityEvaluation => {
  const counted = (outcome: ReproducibilityFileOutcome): number =>
    comparisons.filter((comparison) => comparison.outcome === outcome).length
  const counts = {
    compared: comparisons.length - counted('not-compared'),
    identical: counted('identical'),
    /**
     * 只在声明容差时才会出现的中间态：字节不同、差别在容差内。它**不计入** `identical`，
     * 也**不计入** `mismatched` 之外的成功 —— 判定口径在下一步决定，这里只如实分开计数。
     */
    withinTolerance: counted('within-tolerance'),
    mismatched: counted('content-mismatch') + counted('size-mismatch'),
    notCompared: counted('not-compared')
  }
  const requiredLabels: string[] = [
    // Caveats travel with every verdict, including a refusal, so no surface can quote the outcome
    // without the disclosure that came with it.
    ...recipe.caveats
  ]
  const reasons = comparisons
    .map((comparison) => comparison.reason)
    .filter((reason): reason is ReproducibilityGapReason => reason !== undefined)

  if (!recipe.sealed) {
    requiredLabels.push('recipe-not-sealed', 'per-file-outcomes')
    return {
      verdict: 'not-checkable',
      evidenceKind: 'none',
      counts,
      reasons: uniqueReasons([...recipe.unsealedReasons, ...reasons]),
      requiredLabels
    }
  }

  if (comparisons.length === 0) {
    requiredLabels.push('no-reproduced-files', 'per-file-outcomes')
    return {
      verdict: 'not-checkable',
      evidenceKind: reexecuted ? 'app-reexecution' : 'none',
      counts,
      reasons: uniqueReasons(['no-reproduced-files', ...reasons]),
      requiredLabels
    }
  }

  const evidenceKind: ReproducibilityEvidenceKind = reexecuted
    ? 'app-reexecution'
    : 'external-bytes'
  if (!reexecuted) requiredLabels.push('external-bytes-no-reexecution')
  if (counts.notCompared > 0) requiredLabels.push('partial-comparison')
  requiredLabels.push('per-file-outcomes')

  if (counts.mismatched > 0) {
    return {
      verdict: 'not-reproduced',
      evidenceKind,
      counts,
      reasons: uniqueReasons(reasons),
      requiredLabels
    }
  }

  if (counts.notCompared > 0) {
    return {
      verdict: 'inconclusive',
      evidenceKind,
      counts,
      reasons: uniqueReasons(['no-re-execution-evidence', ...reasons]),
      requiredLabels
    }
  }

  if (counts.withinTolerance > 0) {
    // 容差内的差别**不是**「没有差别」。判定不放水：仍是不复现，但把「差在声明容差内」单独说清，
    // 否则读者只能从 content-mismatch 里猜这次到底是差 1e-17 还是差一个数量级。
    requiredLabels.push('within-declared-tolerance')
    return {
      verdict: 'not-reproduced',
      evidenceKind,
      counts,
      reasons: uniqueReasons(reasons),
      requiredLabels
    }
  }

  if (!reexecuted) {
    return {
      verdict: 'bytes-match',
      evidenceKind,
      counts,
      reasons: uniqueReasons(['no-re-execution-evidence', ...reasons]),
      requiredLabels
    }
  }

  return {
    verdict: 'reproduced',
    evidenceKind,
    counts,
    reasons: uniqueReasons(reasons),
    requiredLabels
  }
}
