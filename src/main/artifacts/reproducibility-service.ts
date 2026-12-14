import type {
  ArtifactVersionProvenance,
  GetArtifactVersionProvenanceRequest
} from '../../shared/artifact-provenance'
import {
  declaredComparisonFromContentType,
  buildSealedReproducibilityRecipe,
  compareReproducedFile,
  evaluateArtifactReproduction,
  REPRODUCIBILITY_MAX_COMPARED_FILES,
  REPRODUCIBILITY_MAX_TEXT_BYTES,
  type ArtifactReproducibilityCheckRequest,
  type ArtifactReproducibilityReport,
  type DeclaredOutputComparison,
  type OutputComparison,
  type RecordedContent,
  type ReproducedFileObservation,
  type ReproducibilityFileComparison,
  type ReproducibilityRecipeFile,
  type SealedReproducibilityRecipe
} from '../../shared/reproducibility'
import {
  planRecipeReexecution,
  summarizeReexecutionPlan,
  type ReproducibilityReexecutionPlan
} from '../../shared/reproducibility-reexecution'
import { buildEnvironmentLock } from '../../shared/environment-lock'
import { compareNumericOutput, compareTextOutput } from '../../shared/reproduction-comparator'
import { gradeFactsFromReport, gradeReproduction } from '../../shared/reproduction-grade'

import type { ReplayInputSource, ReplayRunResult } from './reproducibility-replay-runner'

// Reproduction verification service (main process).
//
// It owns exactly two things the shared engine cannot do on its own: reading the recorded Version
// provenance out of SQLite, and turning caller-supplied reproduction paths into observed bytes. Every
// judgement (sealing, per-file outcome, verdict) belongs to `src/shared/reproducibility.ts`, so the
// agent surface, the panel and tests all grade by the same rules.
//
// The app does not re-execute the recipe yet, so `reexecuted` is carried through from the caller and
// an all-identical run without it is reported as `bytes-match`, never `reproduced`.

/**
 * 把记录侧内容、观测到的内容与声明折成一次比对。任一侧拿不到内容就 `not-comparable` ——
 * 「没读到」与「内容相同」是两件事，不能因为读不到就默认通过。
 */
const contentComparison = (
  recorded: RecordedContent,
  observed: ReproducedFileObservation,
  declared: DeclaredOutputComparison
): OutputComparison => {
  if (recorded.state !== 'read') {
    return { mode: declared.mode, outcome: 'not-comparable', reason: `recorded-${recorded.reason}` }
  }
  const observedText = observed.state === 'observed' ? observed.text : undefined
  if (!observedText || observedText.state !== 'read') {
    const reason = observedText?.state === 'skipped' ? observedText.reason : 'observed-not-read'
    return { mode: declared.mode, outcome: 'not-comparable', reason: `observed-${reason}` }
  }
  return declared.mode === 'numeric'
    ? compareNumericOutput(recorded.content, observedText.content, declared.tolerance)
    : compareTextOutput(recorded.content, observedText.content)
}

export type ArtifactReproducibilityServiceOptions = {
  getVersionProvenance: (
    request: GetArtifactVersionProvenanceRequest,
    // The service asks for the descriptor/evidence/execution sections only, so the caller's read skips
    // the messages, review and readings sections it never grades. Optional so a caller that has no
    // section control still satisfies the port.
    sections?: {
      execution: boolean
      messages: boolean
      review: boolean
      readings?: boolean
      structureObservations?: boolean
      reproduction?: boolean
    }
  ) => Promise<ArtifactVersionProvenance | undefined>
  // Resolves the path (allow-root checked) and returns its size + SHA-256. Never throws for a
  // rejected path: an unreadable file must become a `not-compared` outcome, not a failed check.
  observeFile: (path: string) => Promise<ReproducedFileObservation>
  // Runs a sealed recipe in isolation. Absent in contexts that may not spawn processes (the check
  // then reports that re-execution is unavailable instead of pretending it happened).
  /**
   * 读回**记录侧**的内容（记录时的那个文件），只用于声明了内容比对的那次检查。
   * 配方里没有它：`ArtifactVersionDescriptor` 刻意不含 path，内容必须由 repository 按 versionId 给。
   */
  readRecordedContent?: (
    request: { projectId: string; versionId: string },
    limitBytes: number
  ) => Promise<RecordedContent>
  runReplay?: RecipeReplayPort
  now?: () => Date
}

export type RunnableRecipeReexecutionPlan = Extract<
  ReproducibilityReexecutionPlan,
  { runnable: true }
>

export type RecipeReplayRequest = {
  plan: RunnableRecipeReexecutionPlan
  inputs: ReplayInputSource[]
  /** 声明了内容比对才要产出内容：工作目录跑完即删，事后读不到。 */
  captureContent?: boolean
}

export type RecipeReplayPort = (request: RecipeReplayRequest) => Promise<ReplayRunResult>

export type ArtifactReproducibilityService = {
  check(request: ArtifactReproducibilityCheckRequest): Promise<ArtifactReproducibilityReport>
}

const baseName = (value: string): string => value.split(/[\\/]/u).filter(Boolean).at(-1) ?? value

export const createArtifactReproducibilityService = (
  options: ArtifactReproducibilityServiceOptions
): ArtifactReproducibilityService => {
  const now = options.now ?? ((): Date => new Date())

  // The Version's own file is the primary counterpart; a declared recipe input is the fallback.
  const findCounterpart = (
    recipe: SealedReproducibilityRecipe,
    filename: string
  ): ReproducibilityRecipeFile | undefined => {
    if (filename === recipe.identity.filename) {
      return {
        filename: recipe.identity.filename,
        sha256: recipe.expected.sha256,
        sizeBytes: recipe.expected.sizeBytes
      }
    }

    const input = recipe.inputs.find((entry) => entry.filename === filename)

    return input
      ? { filename: input.filename, sha256: input.sha256, sizeBytes: input.sizeBytes }
      : undefined
  }

  return {
    async check(request) {
      if (request.reproducedFiles.length > REPRODUCIBILITY_MAX_COMPARED_FILES) {
        throw new Error(
          `At most ${REPRODUCIBILITY_MAX_COMPARED_FILES} reproduced files may be compared in one check.`
        )
      }

      const provenance = await options.getVersionProvenance(
        {
          projectId: request.projectId,
          appSessionId: request.appSessionId,
          artifactId: request.artifactId,
          versionId: request.versionId
        },
        // The check reads the descriptor, evidence and execution sections only (see
        // buildSealedReproducibilityRecipe); messages, review and the readings journal are not part of
        // a reproducibility verdict, so this read does not pay for them.
        {
          execution: true,
          messages: false,
          review: false,
          readings: false,
          structureObservations: false,
          // 定级不看上一次存下的分级（它只读本版的事实），所以这份衍生文件也不必读。
          reproduction: false
        }
      )
      if (!provenance) {
        throw new Error('Artifact Version not found in this Project and Session.')
      }

      const recipe = buildSealedReproducibilityRecipe(provenance)
      // 调用方没声明时，用记录自带的内容类型推一条：导出时就知道这是文本，却让每次检查都报「未比对」，
      // 是把「没声明」伪装成「比对不了」。数值比对不推——容差属于作者意图。
      const declaredComparison =
        request.declaredComparison ?? declaredComparisonFromContentType(recipe.identity.contentType)
      // The recorded scripts come from the persisted execution snapshot (main process only); the plan
      // decides whether the app could replay them, and says what is missing when it could not.
      const replayPlan = planRecipeReexecution({
        recipe,
        runs: (provenance.execution?.runs ?? []).map((run) => ({
          script: run.script,
          ...(run.scriptTruncated ? { truncated: true as const } : {})
        }))
      })
      let replay = summarizeReexecutionPlan(replayPlan)
      const comparisons: ReproducibilityFileComparison[] = []
      let reexecuted = false

      if (request.reexecute === true && replayPlan.runnable) {
        // The app re-runs the recipe and grades its OWN output: caller-supplied paths are ignored here
        // on purpose, otherwise a caller could hand back the sealed file and claim a reproduction.
        const run: ReplayRunResult = options.runReplay
          ? await options.runReplay({
              plan: replayPlan,
              captureContent: declaredComparison !== undefined,
              inputs: provenance.evidence.inputs.map((input) => ({
                filename: input.filename,
                sha256: input.checksum,
                sizeBytes: input.size_bytes,
                path: input.storage_key
              }))
            })
          : {
              state: 'refused',
              refusal: 'replay-not-configured',
              detail: 'Re-execution is not available in this context.',
              outputs: [],
              missingOutputs: [],
              stdoutTail: '',
              stderrTail: ''
            }
        replay = {
          ...replay,
          execution: {
            state: run.state,
            ...(run.refusal ? { refusal: run.refusal } : {}),
            detail: run.detail,
            producedOutputCount: run.outputs.length,
            missingOutputCount: run.missingOutputs.length
          }
        }

        if (run.state !== 'refused') {
          reexecuted = true
          // 内容比对（声明了才做）：记录侧由 repository 给，产出侧就是刚跑出来的文件内容。
          const recordedForReplay = declaredComparison
            ? ((await options.readRecordedContent?.(
                { projectId: request.projectId, versionId: request.versionId },
                REPRODUCIBILITY_MAX_TEXT_BYTES
              )) ?? { state: 'skipped' as const, reason: 'unavailable' as const })
            : undefined
          for (const expected of replayPlan.expectedOutputs) {
            const produced = run.outputs.find((output) => output.filename === expected.filename)
            const producedObservation = produced
              ? {
                  state: 'observed' as const,
                  // Where the replay actually found it. A nested `outputs/descriptive.json` must not be
                  // reported as a top-level file: a reader comparing two records needs the same path the
                  // run produced, not a flattened guess.
                  path: produced.relativePath ?? produced.filename,
                  filename: produced.filename,
                  sizeBytes: produced.sizeBytes,
                  sha256: produced.sha256,
                  ...(produced.text ? { text: produced.text } : {})
                }
              : undefined
            const ambiguous = run.ambiguousOutputs?.find(
              (entry) => entry.filename === expected.filename
            )
            comparisons.push(
              compareReproducedFile({
                observed: producedObservation ?? {
                  state: 'unreadable',
                  path: expected.filename,
                  filename: expected.filename,
                  reason: ambiguous ? 'ambiguous' : 'not-found'
                },
                counterpart: expected,
                alreadyCompared: comparisons.length,
                ...(declaredComparison && recordedForReplay && producedObservation?.text
                  ? {
                      comparison: contentComparison(
                        recordedForReplay,
                        producedObservation,
                        declaredComparison
                      )
                    }
                  : {})
              })
            )
          }
        }
      } else if (request.reexecute !== true) {
        // 内容比对（声明了才做）：记录侧的内容由 repository 按 versionId 给，配方里没有它。
        const recorded = declaredComparison
          ? ((await options.readRecordedContent?.(
              { projectId: request.projectId, versionId: request.versionId },
              REPRODUCIBILITY_MAX_TEXT_BYTES
            )) ?? { state: 'skipped' as const, reason: 'unavailable' as const })
          : undefined

        for (const path of request.reproducedFiles) {
          const observed = await options.observeFile(path)
          const filename = observed.filename || baseName(path)
          comparisons.push(
            compareReproducedFile({
              observed: { ...observed, filename },
              counterpart: findCounterpart(recipe, filename),
              alreadyCompared: comparisons.length,
              ...(declaredComparison && recorded
                ? { comparison: contentComparison(recorded, observed, declaredComparison) }
                : {})
            })
          )
        }
      }

      const evaluation = evaluateArtifactReproduction({
        recipe,
        reexecuted,
        comparisons
      })

      // 先建 lock 再定级：R1 由 lock 的缺口决定，所以顺序不能反 —— 反过来只能拿配方的一句话凑数。
      const environmentLock = buildEnvironmentLock(
        { environment: recipe.environment },
        now().toISOString()
      )

      // 分级用的是刚刚算出来的那份报告的同一批事实；第三方证词通道还没接，所以 R3 现在不可达 ——
      // 这一点由缺口 `no-third-party-attestation` 自己说出来，不靠注释提醒读者。
      const grade = gradeReproduction(
        gradeFactsFromReport(
          { recipe, verdict: evaluation.verdict, replay, environmentLock },
          { localMachineId: '', localKeyId: '', attestations: [] }
        )
      )

      return {
        checkedAt: now().toISOString(),
        recipe,
        comparisons,
        verdict: evaluation.verdict,
        evidenceKind: evaluation.evidenceKind,
        counts: evaluation.counts,
        reasons: evaluation.reasons,
        requiredLabels: evaluation.requiredLabels,
        grade,
        environmentLock,
        replay
      }
    }
  }
}
