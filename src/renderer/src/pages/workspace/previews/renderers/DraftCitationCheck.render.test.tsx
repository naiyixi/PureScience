// @vitest-environment jsdom
// The strip over a markdown draft: what it says before a check, what it says after one, and the two
// failures that must not read as "nothing to verify" — a library that could not be read, and a file that
// is outside a project (no library to compare with). The press is the only thing that reads the library,
// so opening a draft costs no IPC.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let container: HTMLDivElement
let root: Root
let list: ReturnType<typeof vi.fn>

const render = async (content: string, projectId?: string): Promise<void> => {
  const { DraftCitationCheck } = await import('./DraftCitationCheck')
  act(() => {
    root.render(<DraftCitationCheck content={content} projectId={projectId} />)
  })
}

const testId = (id: string): HTMLElement | null =>
  container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  list = vi.fn().mockResolvedValue([])
  window.api = { references: { list } } as unknown as Window['api']
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('DraftCitationCheck', () => {
  it('renders nothing when the document has no placeholders', async () => {
    await render('# 没有引文占位\n\n正文。', 'project-1')

    expect(testId('draft-citation-strip')).toBeNull()
  })

  it('counts placeholders without reading the library, then reports linked and unlinked keys', async () => {
    list.mockResolvedValue([
      {
        citationKey: 'Zhang2024',
        id: 'ref-1',
        title: 'A trial of something',
        year: 2024,
        venue: 'Lancet'
      }
    ])
    await render('{{cite:Zhang2024}} 与 {{cite:背景-综述}} 与 {{cite:Zhang2024}}', 'project-1')

    expect(list).not.toHaveBeenCalled()
    expect(testId('draft-citation-summary')?.textContent).toBe('3 citation placeholders · 2 keys')

    await act(async () => {
      testId('draft-citation-check')?.click()
    })

    expect(list).toHaveBeenCalledWith('project-1')
    expect(testId('draft-citation-summary')?.textContent).toBe('1 linked · 1 not linked')

    const rows = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid="draft-citation-row"]')
    )
    expect(rows.map((row) => row.dataset.linked)).toEqual(['true', 'false'])
    expect(rows[0].textContent).toContain('Zhang2024')
    expect(testId('draft-citation-record')?.textContent).toBe(
      'A trial of something · 2024 · Lancet'
    )
  })

  it('shows a library read failure as a failure, not as zero unlinked citations', async () => {
    list.mockRejectedValue(new Error('database is locked'))
    await render('{{cite:Zhang2024}}', 'project-1')

    await act(async () => {
      testId('draft-citation-check')?.click()
    })

    expect(testId('draft-citation-error')?.textContent).toBe(
      'The library could not be read: database is locked'
    )
    expect(testId('draft-citation-summary')?.textContent).toBe('1 citation placeholders · 1 keys')
    expect(container.querySelectorAll('[data-testid="draft-citation-row"]')).toHaveLength(0)
  })

  it('offers no check when the file is outside a project, and says why', async () => {
    await render('{{cite:Zhang2024}}')

    const button = testId('draft-citation-check') as HTMLButtonElement | null
    expect(button?.disabled).toBe(true)
    expect(button?.title).toBe(
      'This file is outside a project, so there is no library to check against.'
    )
  })

  it('names a malformed placeholder by line instead of counting it as a citation', async () => {
    await render('第一行\n{{cite: }}', 'project-1')

    expect(testId('draft-citation-summary')?.textContent).toBe('0 citation placeholders · 0 keys')

    await act(async () => {
      testId('draft-citation-toggle')?.click()
    })

    expect(testId('draft-citation-malformed')?.textContent).toBe(
      'Malformed placeholder on line 2{{cite: }}'
    )
  })
})
