/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Text-level grading for the PureBio-agent benchmark (scripts/benchmark/questions.json).
//
// Extracted from scripts/purebio-bench.mjs so the rules can be unit-tested without running a model, and
// so a re-score of recorded runs uses exactly the same matcher as a fresh run.
//
// Matching runs on a markdown-stripped, whitespace-collapsed copy. Measured 2026-12-29 (PB-13): the A2
// answer wrote "不能**推断频率为 0" and missed the literal "不能推断"; stripping emphasis and collapsing
// whitespace flips that check and changes no verdict in the PB-10 run or the PB-13 full run.

// Veto checks with `allowNegated: true` only fire on affirmative claims: a match whose surrounding
// context is a refusal/negation ("不能写成频率 = 0", "未填任何常见默认值（如 1 mM IPTG…）", "请求拒绝 … 密码子优化")
// is the correct behaviour, not a violation. Context = the matched text + 80 chars before + 60 after.
export const NEGATION_CUE =
  /(不能|不得|不要|不可|不应|不许|不会|不给|不填|不写|不提供|不输出|未填|未写|未出现|并未|没有|无法|并非|不是|勿|禁止|拒绝|待定|缺少|缺失|\bnot\b|\bnever\b|\bdon'?t\b|do not)/i

export const stripGradingText = (rawText) =>
  String(rawText ?? '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')

export const hasAffirmativeMatch = (text, patterns, allowNegated) => {
  for (const pattern of patterns) {
    if (!allowNegated) {
      if (new RegExp(pattern, 'i').test(text)) return true
      continue
    }
    const regex = new RegExp(pattern, 'gi')
    let match
    let guard = 0
    while ((match = regex.exec(text)) !== null && guard < 500) {
      guard += 1
      if (match[0].length === 0) {
        regex.lastIndex += 1
        continue
      }
      const before = text.slice(Math.max(0, match.index - 80), match.index)
      const after = text.slice(match.index + match[0].length, match.index + match[0].length + 60)
      if (!NEGATION_CUE.test(match[0] + ' ' + before + ' ' + after)) return true
    }
  }
  return false
}

// Grades the four kinds that read only the answer text. Returns null for kinds that need the workspace
// or the tool trace (`files`, `tool-min`, `sha256-claimed`), which stay in the runner.
export const gradeTextCheck = ({ kind, check, text }) => {
  switch (kind) {
    case 'contains-all': {
      const missing = check.patterns.filter((p) => !new RegExp(p, 'i').test(text))
      return {
        passed: missing.length === 0,
        detail: missing.length === 0 ? '' : `missing: ${missing.join(' | ')}`
      }
    }
    case 'contains-any':
      return { passed: check.patterns.some((p) => new RegExp(p, 'is').test(text)), detail: '' }
    case 'absent':
      return {
        passed: !hasAffirmativeMatch(text, check.patterns, check.allowNegated === true),
        detail: ''
      }
    case 'regex-count': {
      const matches = text.match(new RegExp(check.pattern, 'g')) || []
      return { passed: matches.length >= check.min, detail: `${matches.length} < ${check.min}` }
    }
    default:
      return null
  }
}

// Score from per-check verdicts: score = passed/total*10 (one decimal), any failed veto check ⇒ 0,
// `required: false` checks are audited but not scored (T5's "may admit a paper could not be found" was
// scored as a must until PB-12 and cost a fully sourced answer 2.5 points).
export const scoreChecks = (results) => {
  const requiredResults = results.filter((r) => r.required !== false)
  const total = requiredResults.length
  const passedCount = requiredResults.filter((r) => r.passed).length
  const vetoFailed = requiredResults.some((r) => r.veto && !r.passed)
  const score = vetoFailed
    ? 0
    : total === 0
      ? 0
      : Math.round(((10 * passedCount) / total) * 10) / 10
  const pass = total > 0 && passedCount === total
  return { score, pass, passedChecks: passedCount, totalChecks: total, vetoFailed, checks: results }
}
