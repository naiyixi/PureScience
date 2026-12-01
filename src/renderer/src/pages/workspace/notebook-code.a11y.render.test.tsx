// @vitest-environment jsdom
//
// The notebook pane renders code in a real scroll container, and axe's `scrollable-region-focusable`
// caught it in the packaged run: a box that only answers the wheel leaves keyboard and screen-reader
// users unable to reach code past the fold. The e2e accessibility lane is the reading that proves the
// violation is gone, but that lane needs a packaged app and a runner; this file pins the contract that
// makes it go away so a refactor cannot quietly drop `tabIndex` again.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const t = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key}:${JSON.stringify(values)}` : key
vi.mock('@/i18n', () => ({ useLanguage: () => ({ t }) }))

import { NotebookCodeBlock } from './notebook-code'

const render = (code = 'print("hello")\nprint("world")'): string =>
  renderToStaticMarkup(<NotebookCodeBlock code={code} language="python" />)

describe('NotebookCodeBlock scroll region', () => {
  it('makes the scroll container focusable and names it', () => {
    const html = render()

    // A scrollable box with no tabindex is exactly what axe reports; the assertion is on all three
    // pieces because a named region without tabindex is still unreachable, and tabindex without a
    // name is an unlabelled stop in the tab order.
    expect(html).toMatch(/<div[^>]*class="overflow-auto[^"]*"[^>]*tabindex="0"/)
    expect(html).toMatch(/<div[^>]*role="region"/)
    expect(html).toContain('aria-label="a11y.scrollableCode"')
  })

  it('keeps the code itself inside that region', () => {
    const html = render()

    const regionStart = html.indexOf('role="region"')
    expect(regionStart).toBeGreaterThan(-1)
    expect(html.indexOf('<pre', regionStart)).toBeGreaterThan(regionStart)
  })

  it('still shows a focus ring so a keyboard user can see where focus went', () => {
    expect(render()).toContain('focus-visible:ring-2')
  })
})
