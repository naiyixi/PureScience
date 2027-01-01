// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PersistedChatSession } from '../../../../shared/session-persistence'
import { TokenUsagePanel } from './TokenUsagePanel'

if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = (): boolean => false
  Element.prototype.setPointerCapture = (): void => undefined
  Element.prototype.releasePointerCapture = (): void => undefined
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = (): void => undefined
}

let container: HTMLDivElement
let root: Root
let saveBlobFile: ReturnType<typeof vi.fn>

const sessions = [
  {
    id: 's1',
    title: 'S',
    createdAt: 1000,
    updatedAt: 2000,
    conversationGraph: {
      schemaVersion: 1,
      rootFrameId: 'frame-root',
      activeFrameId: 'frame-root',
      frames: [
        {
          id: 'frame-root',
          kind: 'root',
          originBindingState: 'root',
          status: 'completed',
          activeBranchId: 'b1',
          createdAt: 1000
        },
        {
          id: 'frame-delegate',
          kind: 'delegate',
          parentFrameId: 'frame-root',
          agentName: 'codex',
          originBindingState: 'root',
          status: 'completed',
          activeBranchId: 'b1',
          createdAt: 1100
        }
      ],
      branches: [],
      messages: [
        {
          id: 'm1',
          parentId: null,
          agentFrameId: 'frame-root',
          role: 'human',
          content: 'go',
          createdAt: 1000
        },
        {
          id: 'm2',
          parentId: null,
          agentFrameId: 'frame-root',
          role: 'agent',
          content: 'work',
          turnUsage: { inputTokens: 100, cacheTokens: 50, outputTokens: 30 },
          createdAt: 1050
        },
        {
          id: 'm3',
          parentId: null,
          agentFrameId: 'frame-delegate',
          role: 'agent',
          content: 'sub',
          turnUsage: { inputTokens: 400, cacheTokens: 0, outputTokens: 200 },
          createdAt: 1150
        }
      ],
      activities: [],
      activityGroups: [],
      runtimeSegments: []
    },
    messages: []
  }
] as unknown as PersistedChatSession[]

beforeEach(() => {
  saveBlobFile = vi.fn().mockResolvedValue({ saved: true, filePath: '/tmp/usage.csv' })
  window.api = {
    ...(window.api ?? {}),
    getUsageRecords: vi.fn().mockResolvedValue([]),
    saveBlobFile
  } as unknown as typeof window.api
})

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
})

const render = (): void => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root.render(<TokenUsagePanel sessions={sessions} projects={[]} />)
  })
}

describe('TokenUsagePanel per-run section', () => {
  it('renders the per-run list with rolled-up sub-run tokens', () => {
    render()
    const list = container.querySelector('[data-slot="per-run-usage-list"]')
    expect(list).not.toBeNull()
    expect(list?.textContent).toContain('780')
    expect(list?.textContent).toContain('codex')
  })
})

describe('TokenUsagePanel usage-by-model section', () => {
  const NOW = 2_000

  const attributedSessions = [
    {
      id: 's-models',
      title: 'M',
      createdAt: 1_000,
      updatedAt: 1_900,
      messages: [
        {
          id: 'u1',
          role: 'human',
          content: 'go',
          createdAt: 1_000
        },
        {
          id: 'a1',
          role: 'agent',
          content: 'one',
          turnUsage: {
            inputTokens: 1_200,
            cacheTokens: 0,
            outputTokens: 60,
            provider: 'builtin',
            model: 'deepseek-chat'
          },
          createdAt: 1_100
        },
        {
          id: 'a2',
          role: 'agent',
          content: 'two',
          turnUsage: {
            inputTokens: 300,
            cacheTokens: 0,
            outputTokens: 40,
            provider: 'builtin',
            model: 'gpt-4.1-mini'
          },
          createdAt: 1_200
        },
        {
          id: 'a3',
          role: 'agent',
          content: 'three',
          turnUsage: { inputTokens: 11, cacheTokens: 0, outputTokens: 2 },
          createdAt: 1_300
        }
      ]
    }
  ] as unknown as PersistedChatSession[]

  const renderAt = (input: PersistedChatSession[]): void => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root.render(<TokenUsagePanel sessions={input} projects={[]} now={NOW} />)
    })
  }

  it('lists each model with its own totals and counts the turns that named none', () => {
    renderAt(attributedSessions)
    const table = container.querySelector('[data-slot="token-usage-model-table"]')
    expect(table).not.toBeNull()
    expect(table?.textContent).toContain('deepseek-chat')
    expect(table?.textContent).toContain('gpt-4.1-mini')
    // 1,200 in + 60 out for the larger row; the smaller one carries 300 + 40.
    expect(table?.textContent).toContain('1,260')
    expect(table?.textContent).toContain('340')

    const unattributed = container.querySelector('[data-slot="token-usage-model-unattributed"]')
    expect(unattributed).not.toBeNull()
    expect(unattributed?.textContent).toContain('1')
    expect(unattributed?.textContent).toContain('13')
  })

  const unattributedOnlySessions = [
    {
      id: 's-unattributed',
      title: 'U',
      createdAt: 1_000,
      updatedAt: 1_900,
      messages: [
        {
          id: 'b1',
          role: 'agent',
          content: 'one',
          turnUsage: { inputTokens: 10, cacheTokens: 0, outputTokens: 5 },
          createdAt: 1_100
        }
      ]
    }
  ] as unknown as PersistedChatSession[]

  it('says no turn recorded a model rather than showing an empty table', () => {
    renderAt(unattributedOnlySessions)

    expect(container.querySelector('[data-slot="token-usage-model-table"]')).toBeNull()
    expect(container.querySelector('[data-slot="token-usage-model-empty"]')).not.toBeNull()
    expect(container.querySelector('[data-slot="token-usage-model-unattributed"]')).not.toBeNull()
    // The `(unattributed)` summary line is still a row of the file, so the export entry stays.
    expect(container.querySelector('[data-slot="model-usage-export"]')).not.toBeNull()
  })

  it('exports the unattributed summary row when no turn named a model', async () => {
    renderAt(unattributedOnlySessions)
    const button = container.querySelector(
      '[data-slot="model-usage-export"]'
    ) as HTMLButtonElement | null
    expect(button).not.toBeNull()
    await act(async () => {
      button?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0][0]
    const text = new TextDecoder().decode(request.data)
    expect(text.trimEnd().split('\n')).toEqual([
      'model,provider,turns,input_tokens,cache_tokens,output_tokens,total_tokens',
      '(unattributed),,1,10,0,5,15'
    ])
    const status = container.querySelector('[data-slot="model-usage-export-status"]')
    expect(status?.textContent).toBe(`Saved 1 rows to ${request.suggestedName}`)
  })

  it('offers no model export when the period has no recorded usage at all', () => {
    renderAt([
      {
        id: 's-no-usage',
        title: 'N',
        createdAt: 1_000,
        updatedAt: 1_000,
        messages: [{ id: 'h1', role: 'human', content: 'hi', createdAt: 1_000 }]
      }
    ] as unknown as PersistedChatSession[])

    expect(container.querySelector('[data-slot="token-usage-model-table"]')).toBeNull()
    expect(container.querySelector('[data-slot="token-usage-model-unattributed"]')).toBeNull()
    // Nothing attributed and nothing unattributed: there is no line to write.
    expect(container.querySelector('[data-slot="model-usage-export"]')).toBeNull()
  })

  it('exports the model table as CSV and says where it went', async () => {
    renderAt(attributedSessions)
    const button = container.querySelector(
      '[data-slot="model-usage-export"]'
    ) as HTMLButtonElement | null
    expect(button).not.toBeNull()
    expect(button?.textContent).toContain('Export CSV')
    await act(async () => {
      button?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0][0]
    expect(request.mimeType).toBe('text/csv')
    expect(request.suggestedName).toMatch(/^model-usage-30-days-\d{4}-\d{2}-\d{2}\.csv$/)
    const text = new TextDecoder().decode(request.data)
    expect(text).toContain(
      'model,provider,turns,input_tokens,cache_tokens,output_tokens,total_tokens'
    )
    expect(text).toContain('\ndeepseek-chat,builtin,1,1200,0,60,1260\n')
    expect(text).toContain('\ngpt-4.1-mini,builtin,1,300,0,40,340\n')
    // The turn that named no model arrives as a summary line — not a third model row — so the file's
    // token total covers the same 3 turns the table counts.
    expect(text.trimEnd().split('\n').at(-1)).toBe('(unattributed),,1,11,0,2,13')
    const status = container.querySelector('[data-slot="model-usage-export-status"]')
    expect(status?.getAttribute('role')).toBe('status')
    expect(status?.textContent).toBe(`Saved 3 rows to ${request.suggestedName}`)
  })

  it('does not claim the model export when the save dialog was cancelled', async () => {
    saveBlobFile.mockResolvedValueOnce({ saved: false })
    renderAt(attributedSessions)
    const button = container.querySelector('[data-slot="model-usage-export"]') as HTMLButtonElement
    await act(async () => {
      button.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const status = container.querySelector('[data-slot="model-usage-export-status"]')
    expect(status?.textContent).toContain('Export cancelled')
    expect(status?.textContent).not.toContain('Saved')
  })
})

describe('TokenUsagePanel daily activity metric', () => {
  const now = new Date(2026, 11, 17, 10, 0, 0).getTime()
  const toolSession = {
    id: 's-tools',
    title: 'T',
    createdAt: now - 3_600_000,
    updatedAt: now - 1_000,
    conversationGraph: {
      schemaVersion: 1,
      rootFrameId: 'frame-root',
      activeFrameId: 'frame-root',
      frames: [],
      branches: [],
      messages: [],
      activities: [
        {
          id: 'a1',
          kind: 'tool',
          title: 'read',
          providerToolName: 'read',
          status: 'completed',
          createdAt: now - 1_000,
          updatedAt: now - 500
        },
        {
          id: 'a2',
          kind: 'tool',
          title: 'write',
          providerToolName: 'write',
          status: 'completed',
          createdAt: now - 2_000,
          updatedAt: now - 1_500
        }
      ],
      activityGroups: [],
      runtimeSegments: []
    },
    messages: []
  } as unknown as PersistedChatSession

  it('adds a tool-call dimension to the daily heatmap', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(<TokenUsagePanel sessions={[toolSession]} projects={[]} now={now} />)
    })

    const trigger = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Daily activity metric"]'
    )
    expect(trigger?.textContent).toContain('Total tokens')
    await act(async () => {
      trigger?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const option = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (candidate) => candidate.textContent?.includes('Tool calls')
    )
    expect(option).toBeTruthy()
    await act(async () => {
      option?.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
      option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })

    const cells = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Daily activity for the last 30 days"] button'
      )
    )
    expect(cells).toHaveLength(30)
    const labels = cells.map((cell) => cell.getAttribute('aria-label') ?? '')
    expect(labels.some((label) => label.includes('2 tool calls'))).toBe(true)
    expect(trigger?.textContent).toContain('Tool calls')
  })

  it('exports the 30 daily activity rows as CSV, every metric in its own column', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(<TokenUsagePanel sessions={[toolSession]} projects={[]} now={now} />)
    })

    const button = container.querySelector(
      '[data-slot="daily-activity-export"]'
    ) as HTMLButtonElement | null
    expect(button).not.toBeNull()
    expect(button?.textContent).toContain('Export CSV')
    await act(async () => {
      button?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0][0]
    expect(request.mimeType).toBe('text/csv')
    expect(request.suggestedName).toMatch(/^daily-activity-\d{4}-\d{2}-\d{2}\.csv$/)
    const text = new TextDecoder().decode(request.data)
    const lines = text.trimEnd().split('\n')
    // Header + one line per local day on the fixed 30-day axis.
    expect(lines.length).toBe(31)
    expect(lines[0]).toBe(
      'date,input_tokens,cache_tokens,output_tokens,total_tokens,new_conversations,new_projects,new_artifacts,runs,tool_calls'
    )
    // Today's line (last) carries the two tool calls the heatmap shows for today.
    const todayCells = lines[30].split(',')
    expect(todayCells[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(todayCells[9]).toBe('2')
    const status = container.querySelector('[data-slot="daily-activity-export-status"]')
    expect(status?.getAttribute('role')).toBe('status')
    expect(status?.textContent).toBe(`Saved 30 rows to ${request.suggestedName}`)
  })

  it('reports a window without the save bridge instead of claiming a file', async () => {
    ;(window as unknown as { api: Record<string, unknown> }).api.saveBlobFile = undefined
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(<TokenUsagePanel sessions={[toolSession]} projects={[]} now={now} />)
    })

    const button = container.querySelector(
      '[data-slot="daily-activity-export"]'
    ) as HTMLButtonElement
    await act(async () => {
      button.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const status = container.querySelector('[data-slot="daily-activity-export-status"]')
    expect(status?.textContent).toContain('cannot open a save dialog')
    expect(status?.textContent).not.toContain('Saved')
  })
})

describe('TokenUsagePanel clock', () => {
  it('counts a turn whose usage lands after the panel opened', () => {
    const start = 1_700_000_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(start)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root.render(<TokenUsagePanel sessions={[]} projects={[]} />)
    })
    expect(container.querySelector('[data-slot="token-usage-model-table"]')).toBeNull()

    const later = start + 5_000
    nowSpy.mockReturnValue(later)
    const late = {
      id: 's-late',
      title: 'L',
      createdAt: start + 1_000,
      updatedAt: later,
      messages: [
        { id: 'u1', role: 'human', content: 'go', createdAt: start + 1_000 },
        {
          id: 'a1',
          role: 'agent',
          content: 'done',
          completedAt: later,
          turnUsage: {
            inputTokens: 12,
            cacheTokens: 0,
            outputTokens: 3,
            provider: 'builtin',
            model: 'probe-model'
          },
          createdAt: later
        }
      ]
    } as unknown as PersistedChatSession
    act(() => {
      root.render(<TokenUsagePanel sessions={[late]} projects={[]} />)
    })
    const table = container.querySelector('[data-slot="token-usage-model-table"]')
    expect(table?.textContent).toContain('probe-model')
    nowSpy.mockRestore()
  })
})
