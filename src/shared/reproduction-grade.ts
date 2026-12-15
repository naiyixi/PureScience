import type { ArtifactReproducibilityReport, ReproducibilityVerdict } from './reproducibility'

// 复现分级：给「这份结果能被复现到什么程度」一个固定词汇，而不是让每块界面自己形容。
//
// 四级的分界不是「做得多仔细」，而是「谁做了什么、还差什么」：
//
//   R0 别人能读到这份记录：它说的是哪个工件、当初的摘要是什么
//   R1 换一台机器能按记录把环境重建出来（还没人重跑）
//   R2 本机重跑过，输出一致
//   R3 别人的机器上重跑也一致
//
// 每一级都从**已经发生的事实**推出来，不从声称推出来。达不到就报「未达」并列出缺哪一项 ——
// 这一层存在的意义是把「我们认为它能复现」换成「它被复现到了哪一步」。
export type ReproductionGrade = 'R0' | 'R1' | 'R2' | 'R3'

const REPRODUCTION_GRADES: readonly ReproductionGrade[] = ['R0', 'R1', 'R2', 'R3']

const REPRODUCIBILITY_VERDICTS: readonly ReproducibilityVerdict[] = [
  'reproduced',
  'bytes-match',
  'not-reproduced',
  'inconclusive',
  'not-checkable'
]

const REPRODUCTION_GRADE_GAPS: readonly ReproductionGradeGap[] = [
  'record-not-readable',
  'recipe-not-sealed',
  'environment-capture-incomplete',
  'input-content-unavailable',
  'never-re-executed',
  're-execution-failed',
  're-execution-timed-out',
  're-execution-refused',
  'bytes-match-is-not-a-re-run',
  'no-third-party-attestation',
  'third-party-attestation-not-reproduced'
]

export type ReproductionGradeLevel = {
  grade: ReproductionGrade
  /** 这一级到底证明了什么，一句话。 */
  claim: string
}

export const REPRODUCTION_GRADE_LEVELS: readonly ReproductionGradeLevel[] = [
  { grade: 'R0', claim: '这份记录能被读到：它说的是哪个工件、当初的摘要是什么。' },
  { grade: 'R1', claim: '按记录能重建环境：配方封住、环境清单完整、输入还在。还没人重跑。' },
  { grade: 'R2', claim: '本机按配方重跑过一遍，输出与当初一致。' },
  { grade: 'R3', claim: '另一台机器上重跑过，输出也一致。' }
]

/** 某一级没达到时，具体缺的是什么。代码而不是句子，界面再翻成人话。 */
export type ReproductionGradeGap =
  | 'record-not-readable'
  | 'recipe-not-sealed'
  | 'environment-capture-incomplete'
  | 'input-content-unavailable'
  | 'never-re-executed'
  | 're-execution-failed'
  | 're-execution-timed-out'
  | 're-execution-refused'
  | 'bytes-match-is-not-a-re-run'
  | 'no-third-party-attestation'
  | 'third-party-attestation-not-reproduced'

/** 别处对这一份结果的重跑证词。机器标识与签名身份都用来判断「是不是同一台机器自己说的」。 */
export type ReproductionAttestation = {
  machineId: string
  keyId: string
  verdict: ReproducibilityVerdict
  attestedAt: string
}

export type ReproductionGradeFacts = {
  /**
   * 这份记录本身能不能被读到：认得出工件、拿得到当初的摘要。
   *
   * 注意它**不是**「字节与摘要一致」—— 那是记录完整性的判定（会话包签名与 record-integrity 那条线），
   * 两个问题必须分开问：一条记录可以完整却指向一个已经变了的文件，也可以字节一致却读不出它说的是谁。
   */
  recordPresent: boolean
  /** 配方是否封住（没有 unsealedReasons）。 */
  recipeSealed: boolean
  /**
   * 环境能不能照着重建，**由导出的那份环境 lock 决定**，不由配方里的一句 `captureStatus` 决定。
   *
   * 这两者可以不一致：配方说「捕获完成」，而 lock 里可能仍有版本未知的包、缺平台、或压根没记下环境名。
   * R1 声称的是「换台机器能重建环境」，能证成它的是 lock 自己有没有缺口 —— 所以这里读 lock。
   * 报告没带 lock（旧记录、外部传入的报告）时按 `missing` 处理：没有 lock 就是没有证据。
   */
  environmentCapture: 'complete' | 'partial' | 'missing'
  /** 配方里所有输入的内容是否都还在。 */
  inputsAvailable: boolean
  /** 本应用的隔离重跑结果。`not-attempted` 与各种失败分开记，因为处置不同。 */
  reexecution: 'not-attempted' | 'completed' | 'failed' | 'timed-out' | 'refused'
  /** 重跑（或外部字节比对）给出的判定。 */
  verdict: ReproducibilityVerdict
  /** 本机的机器标识与签名身份：用来把自己发的证词排除在「第三方」之外。 */
  localMachineId: string
  localKeyId: string
  attestations?: readonly ReproductionAttestation[]
}

export type ReproductionGradeReport = {
  grade: ReproductionGrade
  /** 达到了这一级所满足的每一级（按顺序）。 */
  reached: ReproductionGrade[]
  /** 阻挡更高级别的缺口。空数组即已到 R3（也就是说，没有更高的级别可声称）。 */
  gaps: ReproductionGradeGap[]
  /** 每块界面都必须照抄的标签：级别 + 它证明了什么 + 它没证明什么。 */
  labels: string[]
}

const claimOf = (grade: ReproductionGrade): string =>
  REPRODUCTION_GRADE_LEVELS.find((level) => level.grade === grade)?.claim ?? ''

/**
 * 每块界面必须原样显示的标签。级别名单独看着像奖章，所以它永远和「证明了什么 / 未达的缺口」
 * 一起出现；缺口只给代码，句子由界面翻译，免得两处各写一句。
 */
export const gradeLabels = (grade: ReproductionGrade, gaps: readonly string[]): string[] => [
  `reproduction-grade:${grade}`,
  `claim:${claimOf(grade)}`,
  ...gaps.map((gap) => `not-reached:${gap}`)
]

const r1Gaps = (facts: ReproductionGradeFacts): ReproductionGradeGap[] => {
  const gaps: ReproductionGradeGap[] = []
  if (!facts.recipeSealed) gaps.push('recipe-not-sealed')
  if (facts.environmentCapture !== 'complete') gaps.push('environment-capture-incomplete')
  if (!facts.inputsAvailable) gaps.push('input-content-unavailable')
  return gaps
}

const r2Gaps = (facts: ReproductionGradeFacts): ReproductionGradeGap[] => {
  if (facts.reexecution === 'not-attempted') return ['never-re-executed']
  if (facts.reexecution === 'failed') return ['re-execution-failed']
  if (facts.reexecution === 'timed-out') return ['re-execution-timed-out']
  if (facts.reexecution === 'refused') return ['re-execution-refused']
  // 重跑跑完了但判定不是 reproduced：字节对得上不构成「重跑过一致」。这条就是 R2 的门槛。
  return facts.verdict === 'reproduced' ? [] : ['bytes-match-is-not-a-re-run']
}

const thirdParty = (facts: ReproductionGradeFacts): ReproductionAttestation | undefined =>
  (facts.attestations ?? []).find(
    (attestation) =>
      // 同一台机器、同一把钥匙发的证词不算第三方 —— 否则 R3 可以用自己的话满足自己。
      attestation.machineId !== facts.localMachineId && attestation.keyId !== facts.localKeyId
  )

const r3Gaps = (facts: ReproductionGradeFacts): ReproductionGradeGap[] => {
  const attestation = thirdParty(facts)
  if (!attestation) return ['no-third-party-attestation']
  return attestation.verdict === 'reproduced' ? [] : ['third-party-attestation-not-reproduced']
}

/**
 * 从事实推出级别。**只升不猜**：任何一级只要有一个缺口，就停在前一级，并把缺口原样交出去。
 */
export const gradeReproduction = (facts: ReproductionGradeFacts): ReproductionGradeReport => {
  const reached: ReproductionGrade[] = []

  if (!facts.recordPresent) {
    const gaps: ReproductionGradeGap[] = ['record-not-readable', ...r1Gaps(facts)]
    return { grade: 'R0', reached, gaps, labels: gradeLabels('R0', gaps) }
  }
  reached.push('R0')

  const level1 = r1Gaps(facts)
  if (level1.length > 0) {
    return { grade: 'R0', reached, gaps: level1, labels: gradeLabels('R0', level1) }
  }
  reached.push('R1')

  const level2 = r2Gaps(facts)
  if (level2.length > 0) {
    return { grade: 'R1', reached, gaps: level2, labels: gradeLabels('R1', level2) }
  }
  reached.push('R2')

  const level3 = r3Gaps(facts)
  if (level3.length > 0) {
    return { grade: 'R2', reached, gaps: level3, labels: gradeLabels('R2', level3) }
  }
  reached.push('R3')

  return { grade: 'R3', reached, gaps: [], labels: gradeLabels('R3', []) }
}

const reexecutionOf = (
  replay: ArtifactReproducibilityReport['replay']
): ReproductionGradeFacts['reexecution'] => {
  const state = replay?.execution?.state
  if (state === 'completed') return 'completed'
  if (state === 'failed') return 'failed'
  if (state === 'timed-out') return 'timed-out'
  if (state === 'refused') return 'refused'
  return 'not-attempted'
}

export const environmentCaptureFromLock = (
  lock: ArtifactReproducibilityReport['environmentLock'] | undefined
): ReproductionGradeFacts['environmentCapture'] => {
  if (!lock) return 'missing'
  // `environment-missing` 是最彻底的一种缺口：连环境名都没记下，等于没捕获。
  if (lock.gaps.includes('environment-missing')) return 'missing'
  return lock.gaps.length === 0 ? 'complete' : 'partial'
}

/**
 * 把一份复现报告折成分级事实。只搬运报告里已经记下的东西：报告没记的（第三方证词、本机身份）
 * 由调用方给，缺席就是没有 —— 不替它补一个看起来合理的值。
 *
 * 环境那一格读的是 **lock**，不是配方的 `captureStatus`。理由：R1 说的是「照这份记录能重建环境」，
 * 能证成它的是 lock 里有没有欠账；只要 lock 自己列了缺口，就不宣布 R1。
 */
export const gradeFactsFromReport = (
  // 只取分级真正用到的四段。要整份报告会把「报告里已有 grade」这件事变成循环 —— 分级不该依赖自己
  // 已经写进去的字段。
  report: Pick<ArtifactReproducibilityReport, 'recipe' | 'verdict' | 'replay' | 'environmentLock'>,
  identity: {
    localMachineId: string
    localKeyId: string
    attestations?: readonly ReproductionAttestation[]
  }
): ReproductionGradeFacts => ({
  recordPresent: Boolean(report.recipe?.identity?.artifactId),
  recipeSealed: (report.recipe?.unsealedReasons ?? []).length === 0,
  environmentCapture: environmentCaptureFromLock(report.environmentLock),
  inputsAvailable: (report.recipe?.inputs ?? []).every((input) => input.contentAvailable),
  reexecution: reexecutionOf(report.replay),
  verdict: report.verdict,
  localMachineId: identity.localMachineId,
  localKeyId: identity.localKeyId,
  attestations: identity.attestations ?? []
})

/**
 * 落盘的复现分级：一次定级检查结束后写在版本旁的 `reproduction-grade.json`，重开面板时读回。
 *
 * 它只保存每次检查**算出来的结论**（级别、缺口、判定、检查时刻）与它自己的 schema 版本，不保存
 * 任何「当时看到了什么」的现场。最新一次在顶层（与 v1 的读者兼容），更早的检查进 `history`
 * （最新在前，最多 `STORED_REPRODUCTION_GRADE_HISTORY_LIMIT` 条）—— 再检查一次不再把上一次抹掉。
 *
 * 读回时逐字段校验：读不出来的记录按「没存过」处理，绝不把一份坏文件当成通过。v1 文件没有
 * `history`，按「只有那一次、没有更早的」读回。
 */
export const STORED_REPRODUCTION_GRADE_SCHEMA_VERSION = 2
export const STORED_REPRODUCTION_GRADE_HISTORY_LIMIT = 20

export type StoredReproductionGradeCheck = {
  checkedAt: string
  verdict: ReproducibilityVerdict
  grade: ReproductionGrade
  gaps: ReproductionGradeGap[]
}

export type StoredReproductionGrade = StoredReproductionGradeCheck & {
  schemaVersion: typeof STORED_REPRODUCTION_GRADE_SCHEMA_VERSION
  /** 更早的检查，最新在前。每条都自带缺口 —— 级别不能单独出现。 */
  history: StoredReproductionGradeCheck[]
}

const checkFromReport = (
  report: Pick<ArtifactReproducibilityReport, 'checkedAt' | 'verdict' | 'grade'>
): StoredReproductionGradeCheck => ({
  checkedAt: report.checkedAt,
  verdict: report.verdict,
  grade: report.grade.grade,
  gaps: [...report.grade.gaps]
})

const checkFromStored = (check: StoredReproductionGradeCheck): StoredReproductionGradeCheck => ({
  checkedAt: check.checkedAt,
  verdict: check.verdict,
  grade: check.grade,
  gaps: [...check.gaps]
})

export const storedReproductionGradeFromReport = (
  report: Pick<ArtifactReproducibilityReport, 'checkedAt' | 'verdict' | 'grade'>,
  previous?: StoredReproductionGrade
): StoredReproductionGrade => ({
  schemaVersion: STORED_REPRODUCTION_GRADE_SCHEMA_VERSION,
  ...checkFromReport(report),
  history:
    previous === undefined
      ? []
      : [checkFromStored(previous), ...previous.history.map(checkFromStored)].slice(
          0,
          STORED_REPRODUCTION_GRADE_HISTORY_LIMIT
        )
})

export const serializeStoredReproductionGrade = (value: StoredReproductionGrade): string =>
  `${JSON.stringify(value, null, 2)}\n`

const parseStoredGradeCheck = (raw: unknown): StoredReproductionGradeCheck | undefined => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.checkedAt !== 'string' ||
    candidate.checkedAt.length === 0 ||
    !Number.isFinite(Date.parse(candidate.checkedAt))
  ) {
    return undefined
  }
  if (!REPRODUCIBILITY_VERDICTS.includes(candidate.verdict as ReproducibilityVerdict)) {
    return undefined
  }
  if (!REPRODUCTION_GRADES.includes(candidate.grade as ReproductionGrade)) return undefined
  if (!Array.isArray(candidate.gaps)) return undefined
  const gaps: ReproductionGradeGap[] = []
  for (const gap of candidate.gaps as unknown[]) {
    if (typeof gap !== 'string') return undefined
    if (!REPRODUCTION_GRADE_GAPS.includes(gap as ReproductionGradeGap)) return undefined
    gaps.push(gap as ReproductionGradeGap)
  }
  return {
    checkedAt: candidate.checkedAt,
    verdict: candidate.verdict as ReproducibilityVerdict,
    grade: candidate.grade as ReproductionGrade,
    gaps
  }
}

export const parseStoredReproductionGrade = (
  serialized: string
): StoredReproductionGrade | undefined => {
  let raw: unknown
  try {
    raw = JSON.parse(serialized) as unknown
  } catch {
    return undefined
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const candidate = raw as Record<string, unknown>
  // v1 是只有最近一次的旧形状：读得回来，但没有更早的检查（不假装有历史）。
  if (
    candidate.schemaVersion !== 1 &&
    candidate.schemaVersion !== STORED_REPRODUCTION_GRADE_SCHEMA_VERSION
  ) {
    return undefined
  }
  const latest = parseStoredGradeCheck(candidate)
  if (latest === undefined) return undefined
  if (candidate.schemaVersion === 1) {
    return { schemaVersion: STORED_REPRODUCTION_GRADE_SCHEMA_VERSION, ...latest, history: [] }
  }
  if (!Array.isArray(candidate.history)) return undefined
  const history: StoredReproductionGradeCheck[] = []
  for (const entry of candidate.history as unknown[]) {
    const parsed = parseStoredGradeCheck(entry)
    // 一条历史读不出来就整份按读不出处理：半份历史比没有历史更容易被当真。
    if (parsed === undefined) return undefined
    history.push(parsed)
  }
  return {
    schemaVersion: STORED_REPRODUCTION_GRADE_SCHEMA_VERSION,
    ...latest,
    history: history.slice(0, STORED_REPRODUCTION_GRADE_HISTORY_LIMIT)
  }
}
