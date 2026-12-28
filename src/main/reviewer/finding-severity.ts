// Finding severity for the reviewer fix loop (PB-5).
//
// A `warn` used to be one thing: the fix loop spent a correction round on every warn, whether it was
// "this transcript says biofluidics where the source says nanofluidics" (a factual error the user would
// deliver as-is) or "the heading levels are inconsistent" (formatting). The first must close — fixed and
// re-verified, or explicitly rebutted with the original source. The second is advisory and must not burn a
// correction round.
//
// Classification is deterministic and keyword-based on the claim + evidence the reviewer wrote; no schema
// change and no model call. Unknown warns default to `must-close`: in a scientific report, an unclassified
// warning is treated as substance until proven cosmetic — the conservative direction for correctness.

import type { FindingCategory, ReviewCheck } from '../../shared/reviewer'

export type FindingSeverity = 'must-close' | 'advisory'

// Ordered most-specific first: a sentence that mentions both a statistic and layout nouns is a statistic.
const SUBSTANCE_RULES: ReadonlyArray<{ category: FindingCategory; pattern: RegExp }> = [
  {
    category: 'citation',
    pattern:
      /(引文|引用|文献|出处|参考文献|citation|reference|pmid|pmc\d|doi\b|published|preprint|quote|引述)/i
  },
  {
    category: 'statistical-definition',
    pattern:
      /(统计|定义|statistic|definition|ic50|ec50|p-?value|拟合|curve fit|regression|confidence interval|置信区间|显著性|significan|normalis|normaliz|criteria for)/i
  },
  {
    category: 'unit',
    pattern:
      /(单位|量纲|unit\b|units\b|mg\s*\/\s*l|mmol|µg|μg|ug\s*\/\s*ml|μm|µM|nM\b|molarity|浓度换算|换算)/i
  },
  {
    category: 'numeric',
    pattern:
      /(数值|数字|读数|计算|算错|行数|count|row count|number|percentage|percent|比例|不一致|mismatch|contradict|incorrect value|wrong value|off[ -]by|算术|合计|total)/i
  },
  {
    category: 'fact',
    pattern:
      /(事实|误译|错译|漏译|翻译|术语|概念|不实|错误说法|false|fabricat|misstat|incorrect|actually|does not|isn't|is not|claim|声称|报告了|报告|states? that)/i
  }
]

const STYLE_PATTERN =
  /(排版|格式|风格|措辞|语气|可读性|冗余|重复表述|错别字|标点|标题层级|段落结构|版式|空行|列表格式|\bstyle\b|\bformat(ting)?\b|\bwording\b|\btone\b|\breadability\b|\bredundan(t|cy)\b|\bverbose\b|\btypo\b|\bmarkdown\b|\bheadings?\b|\bpunctuation\b|\blayout\b|\blist format\b)/i

export const classifyFindingCategory = (check: {
  claim: string
  evidence: string
}): FindingCategory => {
  const text = `${check.claim}\n${check.evidence}`
  for (const rule of SUBSTANCE_RULES) {
    if (rule.pattern.test(text)) return rule.category
  }
  if (STYLE_PATTERN.test(text)) return 'style'
  // Unknown warn: treat as substance (conservative for scientific correctness).
  return 'fact'
}

export const findingSeverity = (check: {
  status: ReviewCheck['status']
  claim: string
  evidence: string
}): FindingSeverity => {
  if (check.status === 'fail') return 'must-close'
  if (check.status === 'pass') return 'advisory'
  return classifyFindingCategory(check) === 'style' ? 'advisory' : 'must-close'
}

export const isMustCloseCheck = (check: {
  status: ReviewCheck['status']
  claim: string
  evidence: string
}): boolean => check.status !== 'pass' && findingSeverity(check) === 'must-close'

// Splits the warn/fail checks of a review into the ones that must consume a correction round and the
// advisory style warnings that must not.
export const partitionOpenChecks = <T extends Pick<ReviewCheck, 'status' | 'claim' | 'evidence'>>(
  checks: readonly T[]
): { mustClose: T[]; advisory: T[] } => {
  const mustClose: T[] = []
  const advisory: T[] = []
  for (const check of checks) {
    if (check.status === 'pass') continue
    if (isMustCloseCheck(check)) mustClose.push(check)
    else advisory.push(check)
  }
  return { mustClose, advisory }
}
