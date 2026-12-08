// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { LanguageProvider } from '@/i18n'
import type { ToolActivity } from '@/stores/session-store'
import { WorkspaceToolActivityRow } from './WorkspaceToolActivityRow'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const activity = (over: Partial<ToolActivity>): ToolActivity => ({
  id: 'act-1',
  kind: 'tool',
  title: 'Shell',
  status: 'failed',
  eventIds: [],
  sortIndex: 0,
  createdAt: 1,
  updatedAt: 1,
  ...over
})

describe('WorkspaceToolActivityRow failure reason', () => {
  it('says why a failed activity never answered, including the turn detail', () => {
    act(() => {
      root.render(
        <LanguageProvider>
          <WorkspaceToolActivityRow
            activity={activity({
              failureReason: { code: 'turn-failed', detail: 'provider closed the stream' }
            })}
          />
        </LanguageProvider>
      )
    })

    const reason = container.querySelector('[data-testid="tool-chip-failure"]')
    expect(reason?.textContent).toContain('provider closed the stream')
    expect(reason?.textContent?.length ?? 0).toBeGreaterThan('provider closed the stream'.length)
  })

  it('keeps a quiet row when the activity carries no reason', () => {
    act(() => {
      root.render(
        <LanguageProvider>
          <WorkspaceToolActivityRow activity={activity({})} />
        </LanguageProvider>
      )
    })

    expect(container.querySelector('[data-testid="tool-chip-failure"]')).toBeNull()
  })
})
