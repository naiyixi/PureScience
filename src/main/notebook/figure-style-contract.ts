// Capture-side figure style contract (#80). A notebook figure is a bitmap: its axis labels, ticks
// and legend live in pixels, so the a11y sampler that reads `computed colour × opaque ancestor
// background` structurally cannot judge them — running it there would print "0 below AA" for text it
// never saw. The contract therefore sits where the figure is generated: the kernel's matplotlib
// rcParams. Two properties are guaranteed, and both are measurable rather than asserted:
//
//   1. legibility — text colour against the figure background clears WCAG AA (>= 4.5:1);
//   2. script coverage — the sans-serif list starts with CJK-capable faces, so a Chinese axis label
//      renders as glyphs instead of tofu boxes. Measured on 2026-12-02 in the app's own managed env
//      (matplotlib 3.11.0): a Chinese title plus two Chinese axis labels produced 11
//      `Glyph … missing from font(s) DejaVu Sans` warnings and a figure of empty rectangles.
//
// Shipping it as a `matplotlibrc` file (MATPLOTLIBRC) instead of a startup snippet keeps matplotlib
// out of the import path until a cell actually plots, and keeps a pure-compute cell free of the
// ~0.3 s import. An explicit user MATPLOTLIBRC wins — the executor only fills in the default.
//
// Colour format note: in matplotlibrc `#` starts a comment, so `text.color: #1a1a1a` is parsed as an
// empty value and matplotlib silently keeps its own default (verified on 2026-12-02: three "Bad
// value in file" warnings and rcParams['text.color'] still 'black'). The file therefore spells the
// palette the way matplotlib can read it — grayscale levels and `white` — and the hex equivalents
// below are what the WCAG maths runs on.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FIGURE_MIN_FONT_PT } from '../../shared/figure'

/** Contract file name inside the kernel figures dir. */
export const FIGURE_STYLE_RC_FILENAME = 'matplotlibrc'

/** 0…1 grayscale, as #rrggbb. Rounds like matplotlib's own 8-bit conversion. */
const gray = (level: number): string => {
  const channel = Math.round(level * 255)
    .toString(16)
    .padStart(2, '0')
  return `#${channel}${channel}${channel}`
}

export const FIGURE_TEXT_COLOR = gray(0.1) // #1a1a1a, 17.4:1 on white
export const FIGURE_BACKGROUND_COLOR = '#ffffff'
export const FIGURE_AXIS_COLOR = gray(0.35) // #595959, chrome only — not judged for AA
export const FIGURE_GRID_COLOR = gray(0.85) // #d9d9d9
export const FIGURE_BASE_FONT_PT = 10

/**
 * Sans-serif candidates in priority order, CJK faces first. matplotlib walks the list per glyph, so
 * a name that is absent on this platform is skipped instead of failing — the list has to cover
 * macOS (PingFang/Hiragino/Heiti), Windows (YaHei/SimHei) and Linux (Noto/Source Han/WenQuanYi),
 * with DejaVu Sans last so Latin-only hosts keep working.
 */
export const FIGURE_SANS_SERIF: readonly string[] = [
  'PingFang SC',
  'Hiragino Sans GB',
  'Heiti SC',
  'Microsoft YaHei',
  'SimHei',
  'Noto Sans CJK SC',
  'Source Han Sans SC',
  'WenQuanYi Micro Hei',
  'Arial Unicode MS',
  'DejaVu Sans'
]

/** Faces whose presence means "a Chinese label will render as glyphs". */
export const FIGURE_CJK_CAPABLE_FACES: readonly string[] = [
  'PingFang SC',
  'Hiragino Sans GB',
  'Heiti SC',
  'STHeiti',
  'Microsoft YaHei',
  'SimHei',
  'Noto Sans CJK SC',
  'Source Han Sans SC',
  'WenQuanYi Micro Hei',
  'WenQuanYi Zen Hei',
  'Arial Unicode MS'
]

/** WCAG AA for normal-size text. */
export const FIGURE_MIN_TEXT_CONTRAST = 4.5

export const FIGURE_RULE_TEXT_CONTRAST = 'figure_text_contrast'
export const FIGURE_RULE_CJK_FONT = 'figure_cjk_font'
export const FIGURE_RULE_FONT_FLOOR = 'figure_font_floor'

export type FigureStyleViolation = {
  rule: string
  severity: 'error' | 'warning'
  message: string
}

/** rcParams as a kernel reports them: mostly strings, `font.sans-serif` a list. */
export type FigureStyleParams = Record<string, string | string[]>

// sRGB relative luminance per WCAG 2.2. Accepts #rgb/#rrggbb.
export const relativeLuminance = (hex: string): number => {
  const normalised = hex.trim().replace(/^#/, '')
  const expanded =
    normalised.length === 3
      ? normalised
          .split('')
          .map((char) => `${char}${char}`)
          .join('')
      : normalised
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`not a hex colour: ${hex}`)
  }
  const channels = [0, 2, 4].map((offset) => parseInt(expanded.slice(offset, offset + 2), 16) / 255)
  const linear = channels.map((value) =>
    value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
  )
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

/** WCAG contrast ratio between two opaque colours (1…21), order-independent. */
export const contrastRatio = (a: string, b: string): number => {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

const NAMED_COLOURS: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  gray: '#808080',
  grey: '#808080',
  dimgray: '#696969',
  darkgray: '#a9a9a9',
  lightgray: '#d3d3d3',
  silver: '#c0c0c0'
}

/**
 * Turns a value matplotlib resolved into #rrggbb. Handles what rcParams actually holds after a
 * matplotlibrc read: hex, a 0…1 grayscale string, an (r, g, b, a) tuple repr, or a name. Returns
 * undefined when the value is not a colour, so the caller reports "cannot be judged" instead of
 * inventing a verdict.
 */
export const resolveMatplotlibColour = (value: string): string | undefined => {
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed) || /^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed
  if (NAMED_COLOURS[trimmed.toLowerCase()]) return NAMED_COLOURS[trimmed.toLowerCase()]
  if (/^\d*\.?\d+$/.test(trimmed)) {
    const level = Number.parseFloat(trimmed)
    if (level >= 0 && level <= 1) return gray(level)
  }
  const tuple = trimmed.match(/^\(?\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (tuple) {
    const [r, g, b] = tuple.slice(1, 4).map((channel) => Number.parseFloat(channel))
    if ([r, g, b].every((channel) => channel >= 0 && channel <= 1)) {
      const toHex = (channel: number): string =>
        Math.round(channel * 255)
          .toString(16)
          .padStart(2, '0')
      return `#${toHex(r)}${toHex(g)}${toHex(b)}`
    }
  }
  return undefined
}

const asList = (value: string | string[] | undefined): string[] => {
  if (!value) return []
  if (Array.isArray(value)) return value.map((entry) => entry.trim()).filter(Boolean)
  // A raw `str(list)` from a kernel that printed rcParams: "['PingFang SC', 'DejaVu Sans']".
  return value
    .replace(/^[[(]|[)\]]$/g, '')
    .split(',')
    .map((entry) => entry.replace(/^['"]|['"]$/g, '').trim())
    .filter(Boolean)
}

/**
 * 0…1 grayscale for a hex colour, spelled the way matplotlib's rc writes it (two decimals). The
 * level the executor serves and the level the checker expects come from one constant, so they cannot
 * drift apart.
 */
const grayLevel = (hex: string): string =>
  String(Number((parseInt(hex.slice(1, 3), 16) / 255).toFixed(2)))

/**
 * The rc file, as text. Deterministic (no timestamps) so the executor can compare-and-skip and a
 * test can pin the whole contract by reading this string. Every colour line is derived from the
 * exported constants — the first draft hard-coded the levels next to them, so changing a constant
 * changed the checker's expectation while the file matplotlib actually read stayed at the old
 * colour (found by mutating the text colour to 4.43:1 and watching the window reading stay 17.4).
 */
export const renderFigureStyleRc = (): string => {
  const lines = [
    `# Generated by PureScience — capture-side figure style contract (issue #80).`,
    `# Palette: text ${FIGURE_TEXT_COLOR}, background ${FIGURE_BACKGROUND_COLOR},`,
    `# axis ${FIGURE_AXIS_COLOR}, grid ${FIGURE_GRID_COLOR} — spelled as matplotlib reads them`,
    `# (a '#' here starts a comment, which would silently void a colour).`,
    '# Rewritten on kernel start; set MATPLOTLIBRC yourself to opt out.',
    'font.family: sans-serif',
    `font.sans-serif: ${FIGURE_SANS_SERIF.join(', ')}`,
    `font.size: ${FIGURE_BASE_FONT_PT}`,
    `text.color: ${grayLevel(FIGURE_TEXT_COLOR)}`,
    'figure.facecolor: white',
    'savefig.facecolor: white',
    'savefig.edgecolor: white',
    'axes.facecolor: white',
    `axes.labelcolor: ${grayLevel(FIGURE_TEXT_COLOR)}`,
    `axes.titlecolor: ${grayLevel(FIGURE_TEXT_COLOR)}`,
    `axes.edgecolor: ${grayLevel(FIGURE_AXIS_COLOR)}`,
    `xtick.color: ${grayLevel(FIGURE_TEXT_COLOR)}`,
    `ytick.color: ${grayLevel(FIGURE_TEXT_COLOR)}`,
    `grid.color: ${grayLevel(FIGURE_GRID_COLOR)}`,
    `legend.edgecolor: ${grayLevel(FIGURE_AXIS_COLOR)}`
  ]
  return `${lines.join('\n')}\n`
}

/**
 * Writes the contract into `dir` and returns its path. Compare-and-skip keeps the mtime stable, so
 * a second kernel in the same executor does not churn the file.
 */
export const ensureFigureStyleRc = (dir: string): string => {
  const path = join(dir, FIGURE_STYLE_RC_FILENAME)
  const want = renderFigureStyleRc()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  if (!existsSync(path) || readFileSync(path, 'utf8') !== want) writeFileSync(path, want, 'utf8')
  return path
}

/**
 * Judges the rcParams a kernel actually resolved. Keeping this pure means the integration test can
 * feed it a live kernel's dict and a mutation (one colour below AA) can prove the checker is not
 * idle.
 */
export const figureStyleViolations = (params: FigureStyleParams): FigureStyleViolation[] => {
  const violations: FigureStyleViolation[] = []
  const backgroundValue = params['figure.facecolor']
  const background = resolveMatplotlibColour(
    Array.isArray(backgroundValue) ? backgroundValue.join(',') : (backgroundValue ?? '')
  )
  const textKeys = [
    'text.color',
    'axes.labelcolor',
    'axes.titlecolor',
    'xtick.color',
    'ytick.color'
  ]
  for (const key of textKeys) {
    const raw = params[key]
    const value = Array.isArray(raw) ? raw.join(',') : raw
    if (!value) {
      violations.push({
        rule: FIGURE_RULE_TEXT_CONTRAST,
        severity: 'error',
        message: `${key} is unset — the figure's text colour is whatever matplotlib's default happens to be.`
      })
      continue
    }
    // `auto` (matplotlib's default for axes.titlecolor) means "follow the label colour".
    const effective = value === 'auto' ? (params['axes.labelcolor'] ?? params['text.color']) : value
    const foreground = resolveMatplotlibColour(
      Array.isArray(effective) ? effective.join(',') : effective
    )
    if (!foreground || !background) {
      violations.push({
        rule: FIGURE_RULE_TEXT_CONTRAST,
        severity: 'error',
        message: `${key} = ${value} cannot be resolved to a colour, so its contrast cannot be judged.`
      })
      continue
    }
    const ratio = contrastRatio(foreground, background)
    if (ratio < FIGURE_MIN_TEXT_CONTRAST) {
      violations.push({
        rule: FIGURE_RULE_TEXT_CONTRAST,
        severity: 'error',
        message: `${key} = ${value} (${foreground}) on figure.facecolor = ${background} is ${ratio.toFixed(2)}:1, below AA ${FIGURE_MIN_TEXT_CONTRAST}:1.`
      })
    }
  }

  const families = asList(params['font.sans-serif'])
  const cjkFamily = families.find((family) =>
    FIGURE_CJK_CAPABLE_FACES.some((face) => face.toLowerCase() === family.toLowerCase())
  )
  if (!cjkFamily) {
    violations.push({
      rule: FIGURE_RULE_CJK_FONT,
      severity: 'error',
      message: `font.sans-serif lists no CJK-capable face (${families.join(', ') || 'empty'}) — Chinese labels would render as missing-glyph boxes.`
    })
  }

  const sizeRaw = params['font.size']
  const size = Number.parseFloat(Array.isArray(sizeRaw) ? sizeRaw.join(',') : (sizeRaw ?? ''))
  if (Number.isFinite(size) && size < FIGURE_MIN_FONT_PT) {
    violations.push({
      rule: FIGURE_RULE_FONT_FLOOR,
      severity: 'warning',
      message: `font.size = ${size}pt is below the ${FIGURE_MIN_FONT_PT}pt readability floor this app already states in figure_review.`
    })
  }
  return violations
}
