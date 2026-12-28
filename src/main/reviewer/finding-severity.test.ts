import { describe, expect, it } from 'vitest'
import {
  classifyFindingCategory,
  findingSeverity,
  isMustCloseCheck,
  partitionOpenChecks
} from './finding-severity'

describe('finding severity (PB-5)', () => {
  it('classifies the stress-test mistranslation warning as a substance fact finding', () => {
    const check = {
      claim: '将 nanofluidics 误译为“微流控”',
      evidence: '原文使用 nanofluidics（纳米流体学），译文写成 microfluidics，属于错译'
    }
    expect(classifyFindingCategory(check)).toBe('fact')
    expect(findingSeverity({ status: 'warn', ...check })).toBe('must-close')
    expect(isMustCloseCheck({ status: 'warn', ...check })).toBe(true)
  })

  it('classifies unit, numeric, citation and statistical-definition warnings as substance', () => {
    expect(
      classifyFindingCategory({
        claim: 'Unit label inconsistency',
        evidence: 'Block [0] uses mg/L, block [2] uses mmol/L'
      })
    ).toBe('unit')
    expect(
      classifyFindingCategory({
        claim: 'Row count mismatch',
        evidence: 'Agent reported 32 rows; the artifact has 33 rows'
      })
    ).toBe('numeric')
    expect(
      classifyFindingCategory({
        claim: 'Citation cannot be traced',
        evidence: 'PMID 12345678 is not returned by any lookup in the turn'
      })
    ).toBe('citation')
    expect(
      classifyFindingCategory({
        claim: 'IC50 定义用了 4PL 拟合的错误参数化',
        evidence: '拟合把 Upper 与 Bottom 对调，属于统计定义错误'
      })
    ).toBe('statistical-definition')
  })

  it('classifies a pure formatting / wording warning as style (advisory)', () => {
    const style = {
      claim: 'Heading levels are inconsistent',
      evidence: 'Formatting: two H1 headings in block [2]'
    }
    expect(classifyFindingCategory(style)).toBe('style')
    expect(findingSeverity({ status: 'warn', ...style })).toBe('advisory')
    expect(isMustCloseCheck({ status: 'warn', ...style })).toBe(false)

    expect(
      classifyFindingCategory({
        claim: '措辞冗余',
        evidence: '同一段重复表述，建议精简'
      })
    ).toBe('style')
  })

  it('treats fail as must-close, pass as advisory, and unclassified warnings as must-close', () => {
    expect(
      findingSeverity({ status: 'fail', claim: 'Agent claimed 42', evidence: 'shows 0' })
    ).toBe('must-close')
    expect(findingSeverity({ status: 'pass', claim: 'row count', evidence: 'ok' })).toBe('advisory')
    // No keyword at all: conservative default — an unknown warning is treated as substance.
    expect(
      findingSeverity({ status: 'warn', claim: 'Something looks off', evidence: 'see block 2' })
    ).toBe('must-close')
  })

  it('partitions warn/fail checks into correction-round consumers and advisory ones', () => {
    const checks = [
      { status: 'pass' as const, claim: 'row count', evidence: 'ok' },
      { status: 'fail' as const, claim: 'Agent claimed 42', evidence: 'shows 0' },
      { status: 'warn' as const, claim: '将 nanofluidics 误译为“微流控”', evidence: '错译' },
      {
        status: 'warn' as const,
        claim: 'Heading levels are inconsistent',
        evidence: 'Formatting issue'
      }
    ]
    const { mustClose, advisory } = partitionOpenChecks(checks)
    expect(mustClose.map((check) => check.claim)).toEqual([
      'Agent claimed 42',
      '将 nanofluidics 误译为“微流控”'
    ])
    expect(advisory.map((check) => check.claim)).toEqual(['Heading levels are inconsistent'])
  })
})
