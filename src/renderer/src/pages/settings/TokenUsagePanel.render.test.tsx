// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PersistedChatSession } from '../../../../shared/session-persistence'
import { TokenUsagePanel } from './TokenUsagePanel'

let container: HTMLDivElement
let root: Root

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
  window.api = {
    ...(window.api ?? {}),
    getUsageRecords: vi.fn().mockResolvedValue([])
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

  it('says no turn recorded a model rather than showing an empty table', () => {
    renderAt([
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
    ] as unknown as PersistedChatSession[])

    expect(container.querySelector('[data-slot="token-usage-model-table"]')).toBeNull()
    expect(container.querySelector('[data-slot="token-usage-model-empty"]')).not.toBeNull()
  })
})
