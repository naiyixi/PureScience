// Comparing reproduced output (shared).
//
// 「重跑了一遍，两边一样吗」这个问题不能只有一个答案。默认的答案是逐字节相等 —— 它对图片、压缩包、
// 序列化的浮点数都成立，但它也是唯一一个**不需要任何人做决定**的答案。分析产出的表格和数字不是这样：
// 同一份配方在另一台机器上跑出 0.30000000000000004 和 0.3，逐字节不同，结论却相同。
//
// 所以这里把「一样」拆成三种，并且要求调用方**先声明容忍度**再看结果：
//
//   1. `bytes`   —— 逐字节相等。没有容差这回事。
//   2. `text`    —— 规范化之后相等（换行符、行尾空白、BOM）。改的是表示，不是内容。
//   3. `numeric` —— 逐个数在**声明过的**容差内相等，并报出最大偏差在哪、差多少。
//
// 三条规矩：
//
//   a. **没有声明容忍度就不能说「一样」。** 缺容忍度时给 `not-comparable`，绝不给一个宽厚的默认值 ——
//      默认值会悄悄变成结论。
//   b. **`within-tolerance` 不是 `identical`。** 它们是两个词，界面与报告都不许混用：前者说的是
//      「差别小到我们事先同意它不重要」，后者说的是「没有差别」。
//   c. **解析不出来就说解析不出来。** 数字模式遇到非数字 token 给 `not-comparable` 并指出位置，
//      而不是跳过它、把剩下的比完再宣布一致。

export type ReproductionComparisonMode = 'bytes' | 'text' | 'numeric'

/** 容忍度必须由调用方声明。两个都为 0 就等于要求相等，这是允许的，但得明说。 */
export type NumericTolerance = {
  /** 相对偏差：|observed - expected| / max(|expected|, 1e-12) <= relative。 */
  relative: number
  /** 绝对偏差：|observed - expected| <= absolute。任一条件成立即算在容忍度内。 */
  absolute: number
}

export type NumericDeviation = {
  index: number
  expected: number
  observed: number
  /** |observed - expected|。 */
  delta: number
}

export type OutputComparison = {
  mode: ReproductionComparisonMode
  outcome: 'identical' | 'within-tolerance' | 'different' | 'not-comparable'
  /** 给人看的一句话原因（缺口代码之外的那个「为什么」）。 */
  reason: string
  /** 数字模式里最大的那处偏差；其他模式没有。 */
  maxDeviation?: NumericDeviation
  /** 两边各自解析出多少个数：长度不一致时用它说话。 */
  counts?: { expected: number; observed: number }
}

const notComparable = (mode: ReproductionComparisonMode, reason: string): OutputComparison => ({
  mode,
  outcome: 'not-comparable',
  reason
})

/**
 * 规范化文本：统一换行、去掉 BOM、削掉每行行尾空白。
 * 只动表示，不动内容 —— 中间的空格、缩进、大小写一律保留，那些是内容。
 */
export const normalizeText = (text: string): string =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '\n')

export const compareTextOutput = (expected: string, observed: string): OutputComparison => {
  const mode: ReproductionComparisonMode = 'text'
  const left = normalizeText(expected)
  const right = normalizeText(observed)
  if (left === right) {
    return { mode, outcome: 'identical', reason: 'normalized-text-equal' }
  }
  // 差在哪一行比「不相等」有用得多；行号从 1 数，跟编辑器和报错一致。
  const leftLines = left.split('\n')
  const rightLines = right.split('\n')
  const limit = Math.max(leftLines.length, rightLines.length)
  for (let index = 0; index < limit; index += 1) {
    if (leftLines[index] !== rightLines[index]) {
      return { mode, outcome: 'different', reason: `line-${index + 1}-differs` }
    }
  }
  return { mode, outcome: 'different', reason: 'text-differs' }
}

/**
 * 从文本里读出数。接受逗号、分号、制表符、空白分隔；任何一段不是有限数的 token 都让整份解析失败 ——
 * 跳过坏 token 会把「表里有一列是文字」读成「比完了，都一样」。
 */
export const parseNumericSeries = (text: string): { values: number[] } | { failedAt: string } => {
  const tokens = normalizeText(text)
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
  if (tokens.length === 0) return { failedAt: '(empty)' }
  const values: number[] = []
  for (const token of tokens) {
    const value = Number(token)
    // Number('') === 0、Number('Infinity') === Infinity：两者都不是测量值。
    if (!Number.isFinite(value)) return { failedAt: token }
    values.push(value)
  }
  return { values }
}

const withinTolerance = (delta: number, expected: number, tolerance: NumericTolerance): boolean => {
  const allowed = Math.max(tolerance.absolute, Math.abs(expected) * tolerance.relative)
  // 用 <= 而不是 <：声明「绝对不超过 1」时，差正好 1 应该算在里头。
  return delta <= allowed
}

export const compareNumericOutput = (
  expectedText: string,
  observedText: string,
  tolerance: NumericTolerance | undefined
): OutputComparison => {
  const mode: ReproductionComparisonMode = 'numeric'
  // 先看有没有资格比：没声明容忍度的比较不是比较，是猜。
  if (!tolerance) return notComparable(mode, 'tolerance-not-declared')
  if (!Number.isFinite(tolerance.relative) || !Number.isFinite(tolerance.absolute)) {
    return notComparable(mode, 'tolerance-not-finite')
  }
  if (tolerance.relative < 0 || tolerance.absolute < 0) {
    return notComparable(mode, 'tolerance-negative')
  }

  const expected = parseNumericSeries(expectedText)
  if ('failedAt' in expected)
    return notComparable(mode, `expected-not-numeric:${expected.failedAt}`)
  const observed = parseNumericSeries(observedText)
  if ('failedAt' in observed)
    return notComparable(mode, `observed-not-numeric:${observed.failedAt}`)

  const counts = { expected: expected.values.length, observed: observed.values.length }
  if (counts.expected !== counts.observed) {
    return { mode, outcome: 'different', reason: 'length-mismatch', counts }
  }

  let worst: NumericDeviation | undefined
  for (let index = 0; index < expected.values.length; index += 1) {
    const left = expected.values[index] as number
    const right = observed.values[index] as number
    const delta = Math.abs(right - left)
    if (worst === undefined || delta > worst.delta) {
      worst = { index, expected: left, observed: right, delta }
    }
  }
  if (worst === undefined) {
    // 两边都是空序列 —— parseNumericSeries 已经挡掉空输入，这里只是类型收窄。
    return { mode, outcome: 'identical', reason: 'empty-series', counts }
  }
  if (worst.delta === 0) {
    return { mode, outcome: 'identical', reason: 'numeric-equal', counts, maxDeviation: worst }
  }
  if (withinTolerance(worst.delta, worst.expected, tolerance)) {
    return {
      mode,
      outcome: 'within-tolerance',
      reason: 'within-declared-tolerance',
      counts,
      maxDeviation: worst
    }
  }
  return {
    mode,
    outcome: 'different',
    reason: 'outside-declared-tolerance',
    counts,
    maxDeviation: worst
  }
}
