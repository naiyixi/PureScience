// @vitest-environment jsdom
// The delivery self-check notice: findings from the deterministic pre-delivery check must be visible, and
// the notice must stay out of the way when the check found nothing.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { DeliverySelfCheckFinding } from '../../../../shared/delivery-self-check'

let container: HTMLDivElement
let root: Root

const render = async (findings: readonly DeliverySelfCheckFinding[] | undefined): Promise<void> => {
  const { DeliverySelfCheckNotice } = await import('./DeliverySelfCheckNotice')
  act(() => {
    root.render(<DeliverySelfCheckNotice findings={findings} />)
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

describe('DeliverySelfCheckNotice', () => {
  it('lists each unverified citation and missing artifact with its key', async () => {
    await render([
      { kind: 'unverified-citation', key: 'PMID 3026048', detail: 'not found in tool records' },
      { kind: 'missing-artifact', key: 'results/hits.csv', detail: 'file missing' }
    ])

    const notice = container.querySelector('[data-testid="delivery-self-check-notice"]')
    expect(notice).not.toBeNull()
    const text = notice?.textContent ?? ''
    expect(text).toContain('2')
    expect(text).toContain('PMID 3026048')
    expect(text).toContain('results/hits.csv')
    const rows = [...(notice?.querySelectorAll('[data-finding-kind]') ?? [])]
    expect(rows.map((row) => row.getAttribute('data-finding-kind'))).toEqual([
      'unverified-citation',
      'missing-artifact'
    ])
  })

  it('renders nothing when the check found nothing or did not run', async () => {
    await render([])
    expect(container.querySelector('[data-testid="delivery-self-check-notice"]')).toBeNull()
    await render(undefined)
    expect(container.querySelector('[data-testid="delivery-self-check-notice"]')).toBeNull()
  })
})
