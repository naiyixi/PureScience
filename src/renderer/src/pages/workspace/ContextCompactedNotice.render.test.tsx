// @vitest-environment jsdom
// The compaction notice: a conversation whose context was shortened must say so, and stay quiet otherwise.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let container: HTMLDivElement
let root: Root

const render = async (compaction: { count: number; lastAt: number } | undefined): Promise<void> => {
  const { ContextCompactedNotice } = await import('./ContextCompactedNotice')
  act(() => {
    root.render(<ContextCompactedNotice compaction={compaction} />)
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('ContextCompactedNotice', () => {
  it('states how many times context was compacted and when the last one was', async () => {
    await render({ count: 2, lastAt: Date.UTC(2026, 11, 15, 3, 4) })

    const notice = container.querySelector('[data-testid="context-compacted-notice"]')
    expect(notice).not.toBeNull()
    const text = notice?.textContent ?? ''
    expect(text).toContain('Context compacted 2×')
    expect(text).toMatch(/Last compacted at/)
  })

  it('renders nothing for a conversation that never compacted', async () => {
    await render(undefined)

    expect(container.querySelector('[data-testid="context-compacted-notice"]')).toBeNull()
  })
})
