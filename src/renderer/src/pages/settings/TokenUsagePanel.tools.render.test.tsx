// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SESSION_MANIFEST_VERSION,
  type PersistedChatSession
} from '../../../../shared/session-persistence'
import { TokenUsagePanel } from './TokenUsagePanel'
import { TokenUsagePanelContainer } from './TokenUsagePanelContainer'

let container: HTMLDivElement
let root: Root
let loadAll: ReturnType<typeof vi.fn>
let saveBlobFile: ReturnType<typeof vi.fn>

const activity = (
  id: string,
  providerToolName: string,
  status: string,
  createdAt: number,
  updatedAt: number
): Record<string, unknown> => ({
  id,
  kind: 'tool',
  title: providerToolName,
  status,
  sortIndex: 0,
  eventIds: [],
  providerToolName,
  createdAt,
  updatedAt,
  agentFrameId: 'frame-root',
  messageBranchId: 'b1',
  promptMessageId: 'm1',
  runtimeSegmentId: 'seg1'
})

const sessionWith = (activities: Record<string, unknown>[]): PersistedChatSession =>
  ({
    id: 'session-tools',
    title: 'Tools',
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now(),
    messages: [],
    conversationGraph: {
      schemaVersion: 1,
      rootFrameId: 'frame-root',
      activeFrameId: 'frame-root',
      frames: [],
      branches: [],
      messages: [],
      activities,
      activityGroups: [],
      runtimeSegments: []
    }
  }) as unknown as PersistedChatSession

const renderWith = async (sessions: PersistedChatSession[]): Promise<void> => {
  loadAll.mockResolvedValueOnce({
    sessions,
    manifest: { version: SESSION_MANIFEST_VERSION }
  })
  await act(async () => root.render(<TokenUsagePanelContainer projects={[]} />))
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  loadAll = vi.fn()
  saveBlobFile = vi.fn().mockResolvedValue({ saved: true, filePath: '/tmp/tool-usage.csv' })
  window.api = {
    sessions: {
      loadAll,
      saveSession: vi.fn(),
      deleteSession: vi.fn(),
      saveManifest: vi.fn()
    },
    saveBlobFile
  } as unknown as typeof window.api
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('the usage panel tool section', () => {
  it('renders one row per tool with its failure count, ranked by calls', async () => {
    const now = Date.now()
    await renderWith([
      sessionWith([
        activity('a1', 'shell', 'completed', now - 30_000, now - 29_800),
        activity('a2', 'shell', 'completed', now - 20_000, now - 19_900),
        activity('a3', 'shell', 'failed', now - 10_000, now - 9_900),
        activity('a4', 'chem_descriptors', 'completed', now - 5_000, now - 4_700)
      ])
    ])

    const rows = container.querySelectorAll('[data-slot="tool-usage-row"]')
    expect(rows.length).toBe(2)
    // Ranked by call count, so the heavily used tool leads instead of the most recent one.
    expect(rows[0].textContent).toContain('shell')
    expect(rows[0].textContent).not.toContain('chem_descriptors')
    // The failure is visible as a number, not folded into the total.
    expect(rows[0].textContent).toContain('3')
    expect(rows[0].textContent).toContain('1')
    expect(rows[0].textContent).toContain('100ms')
  })

  it('labels an app-owned MCP tool so it is not read as a built-in one', async () => {
    const now = Date.now()
    await renderWith([
      sessionWith([
        activity(
          'a1',
          'purescience_chemistry__chem_similarity',
          'completed',
          now - 3_000,
          now - 2_800
        )
      ])
    ])

    const row = container.querySelector('[data-slot="tool-usage-row"]')
    expect(row?.textContent).toContain('purescience_chemistry__chem_similarity')
    expect(row?.textContent).toContain('MCP')
  })

  it('draws a 30-day daily series per tool and summarises it in the accessible label', async () => {
    const now = Date.now()
    const today = new Date(now)
    const middayYesterday = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - 1,
      12
    ).getTime()
    await renderWith([
      sessionWith([
        activity('a1', 'shell', 'completed', now - 30_000, now - 29_800),
        activity('a2', 'shell', 'completed', now - 20_000, now - 19_900),
        activity('a3', 'shell', 'completed', middayYesterday, middayYesterday + 100)
      ])
    ])

    const trend = container.querySelector('[data-slot="tool-usage-trend"]')
    expect(trend).not.toBeNull()
    expect(trend?.getAttribute('aria-label')).toContain('3 calls in this 30-day range')
    expect(trend?.getAttribute('aria-label')).toContain('peak 2')
    const bars = container.querySelectorAll('[data-slot="tool-usage-trend-bar"]')
    expect(bars.length).toBe(30)
    // Today's bar is the last one; yesterday's sits right before it.
    expect(bars[29].getAttribute('data-count')).toBe('2')
    expect(bars[28].getAttribute('data-count')).toBe('1')
  })

  it('says why the table is empty instead of showing a bare zero', async () => {
    await renderWith([sessionWith([])])

    const empty = container.querySelector('[data-slot="tool-usage-empty"]')
    expect(empty).not.toBeNull()
    expect(empty?.textContent).toContain('No tool calls recorded yet.')
    expect(container.querySelector('[data-slot="tool-usage-row"]')).toBeNull()
  })

  it('exports the table as CSV through the save bridge and reports where it went', async () => {
    const now = Date.now()
    await renderWith([
      sessionWith([
        activity('a1', 'shell', 'completed', now - 30_000, now - 29_800),
        activity('a2', 'read', 'failed', now - 20_000, now - 19_900)
      ])
    ])

    const exportButton = container.querySelector(
      '[data-slot="tool-usage-export"]'
    ) as HTMLButtonElement | null
    expect(exportButton).not.toBeNull()
    expect(exportButton?.textContent).toContain('Export CSV')
    await act(async () => {
      exportButton?.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(saveBlobFile).toHaveBeenCalledTimes(1)
    const request = saveBlobFile.mock.calls[0][0]
    expect(request.mimeType).toBe('text/csv')
    expect(request.suggestedName).toMatch(/^tool-usage-30-days-\d{4}-\d{2}-\d{2}\.csv$/)
    const text = new TextDecoder().decode(request.data)
    expect(text).toContain('tool,surface,server,calls,input_tokens,output_tokens,failed,unfinished')
    expect(text).toContain('\nshell,builtin,,1,,,0,0,')
    expect(text).toContain('\nread,builtin,,1,,,1,0,')
    const status = container.querySelector('[data-slot="tool-usage-export-status"]')
    expect(status?.getAttribute('role')).toBe('status')
    expect(status?.textContent).toBe(`Saved 2 rows to ${request.suggestedName}`)
  })

  it('says the table is a top-20 cut and exports every ranked tool, not just the shown rows', async () => {
    const now = Date.now()
    const activities = Array.from({ length: 22 }, (_, index) =>
      activity(
        `a${String(index).padStart(2, '0')}`,
        `tool_${String(index).padStart(2, '0')}`,
        'completed',
        now - 60_000 + index * 1_000,
        now - 59_000 + index * 1_000
      )
    )
    await renderWith([sessionWith(activities)])

    expect(container.querySelectorAll('[data-slot="tool-usage-row"]').length).toBe(20)
    const hint = container.querySelector('[data-slot="tool-usage-truncated"]')
    expect(hint?.textContent).toBe('Showing the top 20 of 22 tools — Export CSV writes all 22.')

    const exportButton = container.querySelector(
      '[data-slot="tool-usage-export"]'
    ) as HTMLButtonElement
    await act(async () => {
      exportButton.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const request = saveBlobFile.mock.calls[0][0]
    const text = new TextDecoder().decode(request.data)
    const lines = text.trim().split('\n')
    expect(lines).toHaveLength(23)
    expect(text).toContain('\ntool_21,builtin,')
    expect(text).toContain('\ntool_00,builtin,')
    const status = container.querySelector('[data-slot="tool-usage-export-status"]')
    expect(status?.textContent).toBe(`Saved 22 rows to ${request.suggestedName}`)
  })

  it('does not claim an export when the save dialog was cancelled', async () => {
    saveBlobFile.mockResolvedValueOnce({ saved: false })
    const now = Date.now()
    await renderWith([
      sessionWith([activity('a1', 'shell', 'completed', now - 30_000, now - 29_800)])
    ])

    const exportButton = container.querySelector(
      '[data-slot="tool-usage-export"]'
    ) as HTMLButtonElement
    await act(async () => {
      exportButton.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    const status = container.querySelector('[data-slot="tool-usage-export-status"]')
    expect(status?.textContent).toContain('Export cancelled')
    expect(status?.textContent).not.toContain('Saved')
  })

  it('cuts the sparkline and its CSV columns to the selected period', async () => {
    const now = new Date(2026, 11, 17, 12, 0, 0).getTime() // Thursday
    const at = (dayOffset: number, hour = 9): number =>
      new Date(2026, 11, 17 + dayOffset, hour, 0, 0).getTime()
    await act(async () => {
      root.render(
        <TokenUsagePanel
          sessions={[
            sessionWith([
              activity('a1', 'shell', 'completed', at(0, 10), at(0, 10) + 100),
              activity('a2', 'shell', 'completed', at(0, 11), at(0, 11) + 100),
              activity('a3', 'shell', 'completed', at(-1), at(-1) + 100),
              activity('a4', 'shell', 'completed', at(-3), at(-3) + 100),
              activity('a5', 'shell', 'completed', at(-4), at(-4) + 100)
            ])
          ]}
          projects={[]}
          now={now}
        />
      )
    })

    const trendCell = (): HTMLElement | null =>
      container.querySelector('[data-slot="tool-usage-trend"]')
    const periodButton = (label: string): HTMLButtonElement =>
      container.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement

    // Default 30-day period: the whole axis, and the header says so.
    expect(container.querySelectorAll('[data-slot="tool-usage-trend-bar"]')).toHaveLength(30)
    expect(container.textContent).toContain('30-day trend')

    await act(async () => periodButton('This week').click())
    let bars = container.querySelectorAll('[data-slot="tool-usage-trend-bar"]')
    // Monday 12-14 … Thursday 12-17: four bars, the Sunday call outside the week in neither.
    expect(bars).toHaveLength(4)
    expect(Array.from(bars).map((bar) => bar.getAttribute('data-count'))).toEqual([
      '1',
      '0',
      '1',
      '2'
    ])
    expect(container.textContent).toContain('4-day trend')
    expect(trendCell()?.getAttribute('aria-label')).toContain('4 calls in this 4-day range')
    const weekRow = container.querySelector('[data-slot="tool-usage-row"]')
    expect(weekRow?.textContent).toContain('4')

    await act(async () =>
      (container.querySelector('[data-slot="tool-usage-export"]') as HTMLButtonElement).click()
    )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    const request = saveBlobFile.mock.calls.at(-1)?.[0]
    expect(request.suggestedName).toMatch(/^tool-usage-week-\d{4}-\d{2}-\d{2}\.csv$/)
    const weekCsv = new TextDecoder().decode(request.data).trim().split('\n')
    // 12 fixed columns + one calls_<date> column per day of the week window.
    expect(weekCsv[0].split(',')).toHaveLength(16)
    expect(weekCsv[0]).toContain('calls_2026-12-14')
    expect(weekCsv[0]).toContain('calls_2026-12-17')
    expect(weekCsv[0]).not.toContain('calls_2026-12-13')

    await act(async () => periodButton('Today').click())
    bars = container.querySelectorAll('[data-slot="tool-usage-trend-bar"]')
    expect(bars).toHaveLength(1)
    expect(bars[0].getAttribute('data-count')).toBe('2')
    expect(container.textContent).toContain('1-day trend')
    expect(trendCell()?.getAttribute('aria-label')).toContain('2 calls in this 1-day range')
  })

  it('shows each tool’s attributed tokens, a dash for a tool no step reported on, and says how they are split', async () => {
    const now = new Date(2026, 11, 17, 12, 0, 0).getTime()
    const at = (offset: number): number => now - offset
    await act(async () => {
      root.render(
        <TokenUsagePanel
          sessions={[
            sessionWith([
              {
                ...activity('a1', 'read', 'completed', at(4_000), at(3_500)),
                toolStepTokens: { inputTokens: 120, outputTokens: 30, stepCalls: 2 }
              },
              {
                ...activity('a2', 'list', 'completed', at(3_000), at(2_500)),
                toolStepTokens: { inputTokens: 120, outputTokens: 30, stepCalls: 2 }
              },
              // No step report — the row must print a dash, not a zero.
              activity('a3', 'shell', 'completed', at(2_000), at(1_500))
            ])
          ]}
          projects={[]}
          now={now}
        />
      )
    })

    const rowOf = (tool: string): HTMLElement =>
      Array.from(container.querySelectorAll('[data-slot="tool-usage-row"]')).find((row) =>
        row.textContent?.includes(tool)
      ) as HTMLElement
    const cellOf = (tool: string, slot: string): string =>
      rowOf(tool).querySelector(`[data-slot="${slot}"]`)?.textContent?.trim() ?? ''

    // 120 / 2 = 60 input, 30 / 2 = 15 output for each call of the shared step.
    expect(cellOf('read', 'tool-usage-input-tokens')).toBe('60')
    expect(cellOf('read', 'tool-usage-output-tokens')).toBe('15')
    expect(cellOf('list', 'tool-usage-input-tokens')).toBe('60')
    expect(cellOf('shell', 'tool-usage-input-tokens')).toBe('—')
    expect(cellOf('shell', 'tool-usage-output-tokens')).toBe('—')
    const note = container.querySelector('[data-slot="tool-usage-token-note"]')
    expect(note?.textContent).toContain('divided by the calls that step proposed')
    expect(container.querySelectorAll('th').length).toBeGreaterThanOrEqual(9)
  })
})
