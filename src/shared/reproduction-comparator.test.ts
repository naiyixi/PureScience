import { describe, expect, it } from 'vitest'

import {
  compareNumericOutput,
  compareTextOutput,
  normalizeText,
  parseNumericSeries
} from './reproduction-comparator'

describe('normalizing text before comparing it', () => {
  it('treats CRLF, a BOM and trailing spaces as representation, not content', () => {
    expect(normalizeText('\uFEFFa  \r\nb\t\r\n')).toBe('a\nb\n')
    // 行首缩进是内容，不能一起削掉。
    expect(normalizeText('  a\nb')).toBe('  a\nb')
  })

  it('points at the first differing line instead of only saying "different"', () => {
    const result = compareTextOutput('a\nb\nc\n', 'a\nB\nc\n')
    expect(result.outcome).toBe('different')
    expect(result.reason).toBe('line-2-differs')
  })

  it('counts a difference that is only in line endings as identical', () => {
    expect(compareTextOutput('a\r\nb\r\n', 'a\nb\n').outcome).toBe('identical')
  })
})

describe('reading numbers out of an analysis output', () => {
  it('accepts comma, semicolon, tab and space separated values', () => {
    expect(parseNumericSeries('1, 2;3\t4 5')).toEqual({ values: [1, 2, 3, 4, 5] })
  })

  it('refuses the whole series when one token is not a finite number', () => {
    // 跳过坏 token 会把「表里有一列是文字」读成「比完了，都一样」。
    expect(parseNumericSeries('1 2 total 4')).toEqual({ failedAt: 'total' })
    expect(parseNumericSeries('1 Infinity')).toEqual({ failedAt: 'Infinity' })
    expect(parseNumericSeries('   ')).toEqual({ failedAt: '(empty)' })
  })
})

describe('comparing numeric output under a declared tolerance', () => {
  const tolerance = { relative: 1e-9, absolute: 1e-12 }

  it('calls equal numbers identical and still reports the deviation it looked at', () => {
    const result = compareNumericOutput('1 2 3', '1 2 3', tolerance)
    expect(result.outcome).toBe('identical')
    expect(result.maxDeviation).toEqual({ index: 0, expected: 1, observed: 1, delta: 0 })
  })

  it('calls a float-representation difference within-tolerance, never identical', () => {
    const result = compareNumericOutput('0.3 1', '0.30000000000000004 1', tolerance)
    expect(result.outcome).toBe('within-tolerance')
    // 它说的是「差不重要」，不是「没有差别」—— 两个词，不许混用。
    expect(result.outcome).not.toBe('identical')
    expect(result.maxDeviation?.index).toBe(0)
  })

  it('refuses to call anything the same when nobody declared a tolerance', () => {
    const result = compareNumericOutput('1 2 3', '1 2 3', undefined)
    expect(result.outcome).toBe('not-comparable')
    expect(result.reason).toBe('tolerance-not-declared')
  })

  it('rejects a negative or non-finite tolerance instead of quietly using it', () => {
    expect(compareNumericOutput('1', '1', { relative: -1, absolute: 0 }).reason).toBe(
      'tolerance-negative'
    )
    expect(compareNumericOutput('1', '1', { relative: Number.NaN, absolute: 0 }).reason).toBe(
      'tolerance-not-finite'
    )
  })

  it('says why it cannot compare when one side is not numeric, and names the token', () => {
    const result = compareNumericOutput('1 2 3', '1 2 NaN-ish', tolerance)
    expect(result.outcome).toBe('not-comparable')
    expect(result.reason).toBe('observed-not-numeric:NaN-ish')
  })

  it('reports a length mismatch as different rather than padding the short side', () => {
    const result = compareNumericOutput('1 2 3', '1 2', tolerance)
    expect(result.outcome).toBe('different')
    expect(result.reason).toBe('length-mismatch')
    expect(result.counts).toEqual({ expected: 3, observed: 2 })
  })

  it('names the worst deviation and where it is, not just "outside tolerance"', () => {
    const result = compareNumericOutput('1 2 3', '1 2 5', { relative: 0, absolute: 0.5 })
    expect(result.outcome).toBe('different')
    expect(result.reason).toBe('outside-declared-tolerance')
    expect(result.maxDeviation).toEqual({ index: 2, expected: 3, observed: 5, delta: 2 })
  })

  it('treats the declared absolute bound as inclusive', () => {
    expect(compareNumericOutput('1', '1.5', { relative: 0, absolute: 0.5 }).outcome).toBe(
      'within-tolerance'
    )
  })
})
