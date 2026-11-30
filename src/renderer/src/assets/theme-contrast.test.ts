import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

// #76: the dark theme is a real choice, and its gray ramp was never measured — `text-300` sat at
// 3.01 against `bg-300` while the light theme's equivalent cleared 4.5. This pins the numbers at the
// source of truth (the token blocks in main.css) so a future palette tweak cannot quietly drop back
// below AA. The e2e spec (e2e/accessibility.spec.ts, "in the dark theme") proves the window paints
// these tokens; this file proves the tokens themselves are the ones the bar names.

const CSS = readFileSync(new URL('./main.css', import.meta.url), 'utf8')

type Hsl = [number, number, number]

const blockOf = (selector: string): string => {
  const start = CSS.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`missing ${selector} block in main.css`)
  const end = CSS.indexOf('\n}', start)
  return CSS.slice(start, end)
}

const tokenOf = (block: string, name: string): Hsl => {
  const match = new RegExp(`--${name}:\\s*hsl\\(([^)]+)\\)`).exec(block)
  if (!match) throw new Error(`missing --${name} in block`)
  const parts = match[1]
    .trim()
    .split(/\s+/)
    .map((part) => Number.parseFloat(part))
  if (parts.length !== 3 || parts.some(Number.isNaN)) throw new Error(`unreadable --${name}`)
  return [parts[0], parts[1], parts[2]]
}

const hslToRgb = ([h, s, l]: Hsl): [number, number, number] => {
  const sat = s / 100
  const light = l / 100
  const c = (1 - Math.abs(2 * light - 1)) * sat
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = light - c / 2
  const raw = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x]
  ][Math.floor(h / 60) % 6]
  return raw.map((value) => value + m) as [number, number, number]
}

const channel = (value: number): number =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4

const luminance = (rgb: [number, number, number]): number =>
  0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])

const contrast = (a: Hsl, b: Hsl): number => {
  const first = luminance(hslToRgb(a))
  const second = luminance(hslToRgb(b))
  const [high, low] = first > second ? [first, second] : [second, first]
  return (high + 0.05) / (low + 0.05)
}

const AA_BODY = 4.5

// bg-300 is the lightest surface small gray text actually sits on: the three places that pair
// `text-300` with `bg-400` (HomePage:93, ProjectFilesView:1779/1791) all switch the text to
// `text-000` in that same state, so bg-300 is the bar, not bg-400.
const SURFACES = ['bg-10', 'bg-000', 'bg-200', 'bg-300'] as const
const RAMP = ['text-100', 'text-200', 'text-300'] as const

describe.each([
  { theme: 'light', selector: ':root' },
  { theme: 'dark', selector: '.dark' }
])('$theme gray ramp meets AA body text on every surface small text sits on', ({ selector }) => {
  const block = blockOf(selector)

  it.each(RAMP)('%s clears 4.5 on all four paper surfaces', (token) => {
    const text = tokenOf(block, token)
    for (const surface of SURFACES) {
      const ratio = contrast(text, tokenOf(block, surface))
      expect(ratio, `${selector} ${token} on ${surface}`).toBeGreaterThanOrEqual(AA_BODY)
    }
  })

  it('keeps the three levels ordered, so hierarchy survives the lift', () => {
    const bg = tokenOf(block, 'bg-300')
    const ratios = RAMP.map((token) => contrast(tokenOf(block, token), bg))
    expect(ratios[0]).toBeGreaterThan(ratios[1])
    expect(ratios[1]).toBeGreaterThan(ratios[2])
    // Primary text has to stay the brightest thing in the ramp.
    expect(contrast(tokenOf(block, 'text-000'), bg)).toBeGreaterThan(ratios[0])
  })
})
