import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FIGURE_AXIS_COLOR,
  FIGURE_BACKGROUND_COLOR,
  FIGURE_CJK_CAPABLE_FACES,
  FIGURE_GRID_COLOR,
  FIGURE_MIN_TEXT_CONTRAST,
  FIGURE_RULE_CJK_FONT,
  FIGURE_RULE_FONT_FLOOR,
  FIGURE_RULE_TEXT_CONTRAST,
  FIGURE_STYLE_RC_FILENAME,
  FIGURE_TEXT_COLOR,
  type FigureStyleParams,
  contrastRatio,
  ensureFigureStyleRc,
  figureStyleViolations,
  relativeLuminance,
  renderFigureStyleRc,
  resolveMatplotlibColour
} from './figure-style-contract'

const dirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-figure-rc-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// The resolved params a kernel reports after reading the shipped rc file (values as rcParams holds
// them: grayscale strings and `white`). Kept next to the real values so a change to the contract has
// to change this expectation too.
const shippedParams = (): Record<string, string | string[]> => ({
  'figure.facecolor': 'white',
  'text.color': '0.1',
  'axes.labelcolor': '0.1',
  'axes.titlecolor': '0.1',
  'xtick.color': '0.1',
  'ytick.color': '0.1',
  'font.sans-serif': ['PingFang SC', 'Hiragino Sans GB', 'DejaVu Sans'],
  'font.size': '10.0'
})

describe('contrast maths', () => {
  it('matches the WCAG anchors: black on white is 21:1, white on white is 1:1', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5)
  })

  it('expands #rgb and rejects non-hex input instead of guessing', () => {
    expect(contrastRatio('#fff', '#000')).toBeCloseTo(21, 5)
    expect(() => relativeLuminance('rebeccapurple')).toThrow(/not a hex colour/)
    expect(() => relativeLuminance('#12345')).toThrow(/not a hex colour/)
  })

  it('puts the shipped text colour well clear of AA on the shipped background', () => {
    const ratio = contrastRatio(FIGURE_TEXT_COLOR, FIGURE_BACKGROUND_COLOR)
    expect(ratio).toBeGreaterThan(FIGURE_MIN_TEXT_CONTRAST)
    // 17.4:1 — recorded in the evidence doc; a different value means the palette moved.
    expect(ratio).toBeCloseTo(17.4, 1)
  })
})

describe('resolving what matplotlib actually resolved', () => {
  it('handles the four shapes rcParams hands back', () => {
    expect(resolveMatplotlibColour('#1a1a1a')).toBe('#1a1a1a')
    expect(resolveMatplotlibColour('white')).toBe('#ffffff')
    expect(resolveMatplotlibColour('0.1')).toBe('#1a1a1a')
    expect(resolveMatplotlibColour('(0.1, 0.1, 0.1, 1.0)')).toBe('#1a1a1a')
  })

  it('refuses to invent a colour for values it does not understand', () => {
    expect(resolveMatplotlibColour('none')).toBeUndefined()
    expect(resolveMatplotlibColour('C1')).toBeUndefined()
    // A bare hex without '#' is exactly what a matplotlibrc cannot express — it must not silently pass.
    expect(resolveMatplotlibColour('1a1a1a')).toBeUndefined()
  })
})

describe('the shipped rc file', () => {
  it('pins the whole contract, CJK faces first and DejaVu Sans last', () => {
    const rc = renderFigureStyleRc()
    expect(rc).toContain('font.family: sans-serif')
    expect(rc).toContain('font.sans-serif: PingFang SC, Hiragino Sans GB,')
    const families = rc.split('\n').find((line) => line.startsWith('font.sans-serif: ')) ?? ''
    expect(families.trimEnd().endsWith('DejaVu Sans')).toBe(true)
    expect(rc).toContain('text.color: 0.1')
    expect(rc).toContain('figure.facecolor: white')
    expect(rc).toContain('savefig.facecolor: white')
    expect(rc.split('\n')[0]).toContain('#80')
  })

  it('serves the exported palette rather than a copy of it', () => {
    // The first draft hard-coded `0.1` beside the constant. Mutating FIGURE_TEXT_COLOR then changed
    // what the checker expected while the file matplotlib reads stayed at #1a1a1a — the window
    // reading proved it (17.4:1 after a mutation that should have read 4.43:1). Parse the served
    // lines back and compare them with the constants, so that shape cannot return.
    const rc = renderFigureStyleRc()
    const value = (key: string): string => {
      const match = new RegExp(`^${key.replace('.', '\\.')}: (.+)$`, 'm').exec(rc)
      if (!match) throw new Error(`the rc file has no ${key} value line`)
      return match[1]
    }
    expect(resolveMatplotlibColour(value('text.color'))).toBe(FIGURE_TEXT_COLOR)
    expect(resolveMatplotlibColour(value('axes.titlecolor'))).toBe(FIGURE_TEXT_COLOR)
    expect(resolveMatplotlibColour(value('axes.edgecolor'))).toBe(FIGURE_AXIS_COLOR)
    expect(resolveMatplotlibColour(value('grid.color'))).toBe(FIGURE_GRID_COLOR)
    expect(
      contrastRatio(resolveMatplotlibColour(value('text.color')) as string, FIGURE_BACKGROUND_COLOR)
    ).toBeGreaterThanOrEqual(FIGURE_MIN_TEXT_CONTRAST)
  })

  it('never puts a #hex on a value line, because # starts a comment there', () => {
    const valueLines = renderFigureStyleRc()
      .split('\n')
      .filter((line) => line.trim() && !line.startsWith('#'))
    for (const line of valueLines) {
      expect(line.split(':').slice(1).join(':')).not.toContain('#')
    }
  })

  it('is deterministic and compare-and-skip on rewrite', () => {
    expect(renderFigureStyleRc()).toBe(renderFigureStyleRc())
    const dir = tempDir()
    const path = ensureFigureStyleRc(dir)
    expect(path).toBe(join(dir, FIGURE_STYLE_RC_FILENAME))
    const first = readFileSync(path, 'utf8')
    ensureFigureStyleRc(dir)
    expect(readFileSync(path, 'utf8')).toBe(first)
    // A hand-edited file is put back — the contract is not advisory.
    writeFileSync(path, 'font.size: 2\n', 'utf8')
    ensureFigureStyleRc(dir)
    expect(readFileSync(path, 'utf8')).toBe(first)
  })
})

describe('judging a kernel’s resolved rcParams', () => {
  it('passes the params the shipped rc produces', () => {
    expect(figureStyleViolations(shippedParams())).toEqual([])
  })

  it('accepts the raw str(list) form a kernel prints for font.sans-serif', () => {
    expect(
      figureStyleViolations({
        ...shippedParams(),
        'font.sans-serif': "['PingFang SC', 'DejaVu Sans']"
      })
    ).toEqual([])
  })

  it('turns red when a text colour drops below AA (the mutation)', () => {
    // #767676 on white is the classic 4.54:1 edge, #777777 is 4.48:1 — one step under AA. Without
    // this the checker could be passing everything and nobody would know.
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThan(4.5)
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5)
    const violations = figureStyleViolations({ ...shippedParams(), 'xtick.color': '#777777' })
    expect(violations).toHaveLength(1)
    expect(violations[0].rule).toBe(FIGURE_RULE_TEXT_CONTRAST)
    expect(violations[0].severity).toBe('error')
    expect(violations[0].message).toContain('4.48:1')
  })

  it('turns red when the sans-serif list has no CJK-capable face', () => {
    const violations = figureStyleViolations({
      ...shippedParams(),
      'font.sans-serif': 'DejaVu Sans, Bitstream Vera Sans'
    })
    expect(violations.map((v) => v.rule)).toEqual([FIGURE_RULE_CJK_FONT])
  })

  it('follows `auto` to the label colour instead of calling it unjudgeable', () => {
    expect(figureStyleViolations({ ...shippedParams(), 'axes.titlecolor': 'auto' })).toEqual([])
  })

  it('reports an unset text colour rather than assuming matplotlib’s default is fine', () => {
    const params: FigureStyleParams = { ...shippedParams() }
    delete params['axes.titlecolor']
    const violations = figureStyleViolations(params)
    expect(violations[0].rule).toBe(FIGURE_RULE_TEXT_CONTRAST)
    expect(violations[0].message).toContain('axes.titlecolor is unset')
  })

  it('warns — not errors — when the font size is under the app’s own readability floor', () => {
    const violations = figureStyleViolations({ ...shippedParams(), 'font.size': '4' })
    expect(violations).toHaveLength(1)
    expect(violations[0].rule).toBe(FIGURE_RULE_FONT_FLOOR)
    expect(violations[0].severity).toBe('warning')
  })

  it('keeps every CJK face it claims to know about in the shipped stack', () => {
    const rc = renderFigureStyleRc()
    for (const face of FIGURE_CJK_CAPABLE_FACES) {
      // The two alternate spellings of a face already in the stack are allowed to be absent.
      if (face === 'STHeiti' || face === 'WenQuanYi Zen Hei') continue
      expect(rc).toContain(face)
    }
  })
})
