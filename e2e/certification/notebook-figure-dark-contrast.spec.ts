import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject, sendPrompt } from './helpers'
import {
  PACK_LOCK,
  createManagedEnv,
  hasCuratedPack,
  micromambaSeedEnv,
  seedInstanceCache
} from './managed-runtime-seed'

// #80 — the dark-theme window reading for a figure that contains TEXT, and the instrument that takes it.
//
// Why this lane exists: a notebook figure is a bitmap. The dark-theme sampler in accessibility.spec.ts
// reads `computed colour × first opaque ancestor background` from DOM text nodes, and a figure has none —
// so it would print “0 below AA” for glyphs it never saw. #80 settled the judgment on the capture side
// (`figure-style-contract.ts`: text #1a1a1a on #ffffff, CJK-capable font stack) and left one cell open:
// no REAL-WINDOW reading of a figure in the dark theme.
//
// This spec takes that reading off the bitmap the window actually displays: it runs two python cells
// through the app's own notebook MCP (a real kernel, the app's own managed env built offline from the
// curated pack), draws a title-only figure in each — so every non-background pixel is text — and samples
// the displayed PNG pixel by pixel. The second figure is drawn with `text.color = #777777` (4.48:1 on
// white): it is the lane's negative control, and the assertion that it reads BELOW 4.5 is what proves the
// instrument is not a rubber stamp. The contract figure must read at or above 4.5 and must carry ink —
// which is how “the bitmap really has text, and it was judged” is told apart from “no text, nothing to
// judge”. Both readings are printed as `[figure-80]` lines so a CI run carries them.
//
// The same pack-seeding recipe IC15 uses (./managed-runtime-seed.ts) keeps this lane download-free.

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec(micromambaSeedEnv())
})

test.afterAll(() => {
  restoreEnvironment()
})

test.setTimeout(600_000)

type FigureReading = {
  index: number
  width: number
  height: number
  background: string
  backgroundShare: number
  inkPixels: number
  inkColor: string
  ratio: number
  panelBackground: string
  panelRatio: number
}

test('reads the AA of a dark-theme figure off the bitmap the window paints', async ({ app }) => {
  test.skip(!hasCuratedPack(), 'no curated pack on this machine')

  let page = await app.completeOnboarding()
  const seeded = seedInstanceCache(app.storageRoot, readFileSync(PACK_LOCK, 'utf8'))
  createManagedEnv(app.storageRoot, PACK_LOCK)
  console.log(`[figure-80] instanceRoot=${app.storageRoot} seeded=${seeded}`)

  page = await app.configureFakeAgent()

  // The dark theme through the control a reader uses — the assertion is about the window this app
  // paints, so the switch has to be the app's own (same shape as accessibility.spec.ts).
  await page.getByRole('button', { name: /^Theme:/ }).click()
  await page.getByRole('menuitem', { name: /Dark/ }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('button', { name: /^Theme: Dark/ })).toBeVisible()

  await createProject(page, 'Figure contrast reading')
  await sendPrompt(page, 'Draw a figure in the notebook.', 'Figures drawn.', 300_000)

  await expect(page.getByTestId('kernel-notebook-pane')).toBeAttached({ timeout: 60_000 })
  await page.getByTestId('workspace-preview-toggle').click()
  const pane = page.getByTestId('kernel-notebook-pane')
  await expect(pane).toBeVisible({ timeout: 30_000 })

  // Two cells, two runs, two bitmaps — in the order the fixture ran them.
  const figures = pane.getByTestId('notebook-output-image')
  await expect(figures).toHaveCount(2, { timeout: 120_000 })

  const readings = (await page.evaluate(() => {
    type Reading = Record<string, unknown>
    const luminance = (r: number, g: number, b: number): number => {
      const channel = (value: number): number => {
        const v = value / 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }
    const ratio = (a: number, b: number): number => {
      const [high, low] = [a, b].sort((x, y) => y - x)
      return (high + 0.05) / (low + 0.05)
    }
    const hex = (r: number, g: number, b: number): string =>
      `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`

    // Computed colours arrive as `oklab(…)` under Tailwind v4, so paint the value on a 1×1 canvas and
    // read it back — the browser does the conversion (same guard accessibility.spec.ts uses).
    const probe = document.createElement('canvas')
    probe.width = 1
    probe.height = 1
    const probeContext = probe.getContext('2d', { willReadFrequently: true })
    const parseColor = (value: string): [number, number, number, number] | null => {
      const match = /rgba?\(([^)]+)\)/.exec(value)
      if (match) {
        const parts = match[1]
          .split(/[,\s/]+/)
          .filter((part) => part.length > 0)
          .map((part) => Number.parseFloat(part))
        if (parts.length >= 3 && !parts.some(Number.isNaN)) {
          return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1]
        }
      }
      if (!probeContext || !globalThis.CSS?.supports?.('color', value)) return null
      probeContext.clearRect(0, 0, 1, 1)
      probeContext.fillStyle = value
      probeContext.fillRect(0, 0, 1, 1)
      const data = probeContext.getImageData(0, 0, 1, 1).data
      return [data[0], data[1], data[2], data[3] / 255]
    }

    const panelOf = (element: Element): [number, number, number, number] | null => {
      let node: Element | null = element.parentElement
      while (node) {
        const parsed = parseColor(getComputedStyle(node).backgroundColor)
        if (parsed && parsed[3] > 0.5) return parsed
        node = node.parentElement
      }
      return null
    }

    const out: Reading[] = []
    const images = Array.from(
      document.querySelectorAll<HTMLImageElement>('[data-testid="notebook-output-image"]')
    )
    images.forEach((image, index) => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) throw new Error(`figure ${index}: no 2d context`)
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height)

      const counts = new Map<string, number>()
      let darkestLum = Number.POSITIVE_INFINITY
      let darkestColor: [number, number, number] = [0, 0, 0]
      for (let offset = 0; offset < data.length; offset += 4) {
        const r = data[offset]
        const g = data[offset + 1]
        const b = data[offset + 2]
        const key = `${r},${g},${b}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
        const lum = luminance(r, g, b)
        if (lum < darkestLum) {
          darkestLum = lum
          darkestColor = [r, g, b]
        }
      }
      const total = data.length / 4
      const [backgroundKey, backgroundCount] = Array.from(counts.entries()).sort(
        (a, b) => b[1] - a[1]
      )[0]
      const [br, bg, bb] = backgroundKey.split(',').map(Number)
      const backgroundLum = luminance(br, bg, bb)

      // Ink = pixels at least 0.1 luminance away from the dominant colour. With `axis("off")` and only
      // a title drawn, this is the glyph coverage: zero means the bitmap has no text to judge.
      let inkPixels = 0
      for (let offset = 0; offset < data.length; offset += 4) {
        const lum = luminance(data[offset], data[offset + 1], data[offset + 2])
        if (Math.abs(lum - backgroundLum) >= 0.1) inkPixels += 1
      }

      const [ir, ig, ib] = darkestColor
      const panel = panelOf(image)
      const panelLum = panel ? luminance(panel[0], panel[1], panel[2]) : Number.NaN

      out.push({
        index,
        width: canvas.width,
        height: canvas.height,
        background: hex(br, bg, bb),
        backgroundShare: backgroundCount / total,
        inkPixels,
        inkColor: hex(ir, ig, ib),
        ratio: ratio(backgroundLum, darkestLum),
        panelBackground: panel ? `rgba(${panel.join(', ')})` : 'transparent',
        panelRatio: panel ? ratio(backgroundLum, panelLum) : Number.NaN
      })
    })
    return out
  })) as FigureReading[]

  for (const reading of readings) console.log(`[figure-80] ${JSON.stringify(reading)}`)

  const [contract, control] = readings
  // The premise of the whole reading: the bitmap really carries text, so “no offenders” cannot mean
  // “nothing was drawn”. A title-only figure makes every non-background pixel a glyph pixel.
  expect(contract.inkPixels, 'the contract figure carries no text to judge').toBeGreaterThan(200)
  expect(contract.background).toBe('#ffffff')
  expect(contract.ratio).toBeGreaterThanOrEqual(4.5)

  // The control is the instrument's proof of life: the same drawing with #777777 text must read below
  // AA. If this ever passes at >= 4.5, the sampler is measuring the background twice, not the text.
  expect(control.inkPixels, 'the control figure carries no text to judge').toBeGreaterThan(200)
  expect(
    control.ratio,
    'the pixel sampler could not tell #777777 from the contract colour'
  ).toBeLessThan(4.5)

  // The figure sits on the dark pane; both numbers are reported, and the boundary is real (a bitmap
  // whose edge colour matched the pane would read 1:1 here).
  expect(contract.panelRatio).toBeGreaterThan(3)
})
