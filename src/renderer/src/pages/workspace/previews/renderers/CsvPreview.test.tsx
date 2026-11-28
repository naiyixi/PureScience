// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LanguageProvider } from '@/i18n'
import type { PreviewFileItem } from '@/stores/preview-workbench-store'

const mocks = vi.hoisted(() => ({
  state: { current: undefined as unknown }
}))

vi.mock('../usePreviewFileContent', () => ({
  usePreviewFileContent: (): unknown => mocks.state.current
}))

import { CsvPreviewRenderer } from './CsvPreview'

const item = (name = 'measurements.csv'): PreviewFileItem => ({
  id: `artifact:${name}`,
  sessionId: 'session-1',
  title: name,
  type: 'file',
  path: `/workspace/${name}`,
  name,
  format: 'csv'
})

const readyState = (content: string, overrides: Record<string, unknown> = {}): unknown => ({
  status: 'ready',
  preview: { content, encoding: 'utf8', truncated: false, ...overrides },
  pagination: {
    pageNumber: 1,
    hasPrevious: false,
    hasNext: false,
    previousPage: vi.fn(),
    nextPage: vi.fn()
  }
})

const csvWithDataRows = (rowCount: number, columnCount = 3): string => {
  const header = Array.from({ length: columnCount }, (_, i) => `c${i + 1}`).join(',')
  const rows = Array.from({ length: rowCount }, (_, r) =>
    Array.from({ length: columnCount }, (_, c) => `r${r + 1}v${c + 1}`).join(',')
  )
  return [header, ...rows].join('\n')
}

describe('CsvPreviewRenderer', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(async () => {
    await act(async () => root?.unmount())
    container.remove()
    window.localStorage.removeItem('purescience-language')
  })

  const render = async (inProvider = false): Promise<void> => {
    root = createRoot(container)
    await act(async () => {
      root.render(
        inProvider ? (
          <LanguageProvider>
            <CsvPreviewRenderer item={item()} />
          </LanguageProvider>
        ) : (
          <CsvPreviewRenderer item={item()} />
        )
      )
      await Promise.resolve()
    })
  }

  it('shows the visible window and marks the count as a floor when rows continue past it', async () => {
    mocks.state.current = readyState(csvWithDataRows(500))

    await render()

    const text = container.textContent ?? ''
    expect(text).toContain('100+ rows · 3 columns')
    expect(text).toContain('Showing 100 rows · 3 columns')
    // Only the visible window is in the DOM — the other 400 rows are never rendered.
    expect(container.querySelectorAll('tbody tr')).toHaveLength(100)
  })

  it('does not add a floor marker when the file holds exactly the visible window', async () => {
    mocks.state.current = readyState(csvWithDataRows(100))

    await render()

    const text = container.textContent ?? ''
    expect(text).toContain('100 rows · 3 columns')
    expect(text).not.toContain('100+ rows')
  })

  it('marks the count as a floor when the reader stopped at its byte cap', async () => {
    mocks.state.current = readyState(csvWithDataRows(10), { truncated: true })

    await render()

    // 10 parsed rows is all the preview holds, but the file continues — saying "10 rows" would
    // report the preview's size as the file's.
    expect(container.textContent ?? '').toContain('10+ rows · 3 columns')
  })

  it('names the columns it hides rather than dropping them silently', async () => {
    mocks.state.current = readyState(csvWithDataRows(2, 30))

    await render()

    const text = container.textContent ?? ''
    expect(text).toContain('24 columns')
    expect(text).toContain('6 more columns hidden in this preview')
  })

  it('labels a headerless column instead of printing an empty header', async () => {
    mocks.state.current = readyState(',b\n1,2')

    await render()

    expect(container.querySelector('thead')?.textContent ?? '').toContain('Column 1')
  })

  it('prints its chrome in the interface language, not hardcoded English', async () => {
    mocks.state.current = readyState(csvWithDataRows(500))
    window.localStorage.setItem('purescience-language', 'zh')

    await render(true)

    const text = container.textContent ?? ''
    expect(text).toContain('100+ 行 · 3 列')
    expect(text).toContain('正在显示 100 行 · 3 列')
    expect(text).not.toContain('Showing 100 rows')
  })
})
