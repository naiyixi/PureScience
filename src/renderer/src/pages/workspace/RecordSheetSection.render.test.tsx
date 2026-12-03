// @vitest-environment jsdom
// The record sheet beside the package export. What this pins is the part a happy-path run cannot reach:
// the six sections have to be there, a mismatch has to be shown as a mismatch rather than as a hash, and a
// sheet that could not be built must say why instead of producing an empty page.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RecordSheetFacts } from '../../../../shared/record-sheet'

let container: HTMLDivElement
let root: Root

const FACTS: RecordSheetFacts = {
  session: {
    id: 'session-1',
    projectId: 'project-1',
    title: 'GPCR 通路',
    createdAt: 1,
    updatedAt: 2
  },
  who: { localUser: 'totota', signerName: 'able', keyId: 'a'.repeat(32), frameworkId: 'builtin' },
  when: { sessionCreatedAt: 1, sessionUpdatedAt: 2, messageCount: 2 },
  models: [{ frameworkId: 'builtin', backendId: 'claude-code:p_1', model: 'deepseek-v4-pro' }],
  work: {
    toolCalls: 2,
    byTool: [{ tool: 'shell', completed: 1, failed: 1, names: ['wc -c'] }],
    failures: [{ tool: 'purebio · list', reason: '[permission] refused' }]
  },
  files: [
    { name: 'notes.txt', source: 'artifact', size: 6, actual: 'f'.repeat(64), state: 'confirmed' },
    {
      name: 'stale.csv',
      source: 'artifact',
      size: 5,
      recorded: 'd'.repeat(64),
      actual: 'e'.repeat(64),
      state: 'mismatch'
    }
  ],
  approvals: [{ kind: 'refusal', detail: 'purebio · list: [permission] refused' }],
  notClaimed: ['the-analysis-is-correct']
}

const installBridge = (
  outcome: Awaited<ReturnType<Window['api']['sessions']['recordSheet']>>
): { recordSheet: ReturnType<typeof vi.fn>; saveBlobFile: ReturnType<typeof vi.fn> } => {
  const recordSheet = vi.fn(async () => outcome)
  const saveBlobFile = vi.fn(async () => ({ saved: true as const }))
  ;(globalThis as unknown as { window: { api: unknown } }).window.api = {
    sessions: { recordSheet },
    saveBlobFile
  }
  return { recordSheet, saveBlobFile }
}

const render = async (): Promise<void> => {
  const { RecordSheetSection } = await import('./RecordSheetSection')
  act(() => {
    root.render(
      <RecordSheetSection projectId="project-1" sessionId="session-1" sessionTitle="GPCR 通路" />
    )
  })
}

const click = async (testId: string): Promise<void> => {
  const button = container.querySelector(`[data-testid="${testId}"]`)
  expect(button, `${testId} is not rendered`).not.toBeNull()
  await act(async () => {
    ;(button as HTMLButtonElement).click()
  })
}

const preview = (): string =>
  container.querySelector('[data-testid="record-sheet-preview"]')?.textContent ?? ''

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('RecordSheetSection', () => {
  it('writes a page with all six questions when the session is readable', async () => {
    const bridge = installBridge({ status: 'ok', facts: FACTS })
    await render()

    await click('record-sheet-save')

    expect(bridge.recordSheet).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1'
    })
    const saved = bridge.saveBlobFile.mock.calls[0]?.[0] as {
      suggestedName: string
      data: ArrayBuffer
    }
    expect(saved.suggestedName).toContain('记录一页纸')
    const text = new TextDecoder().decode(saved.data)
    // The window's language decides the page's wording; the test host has no provider, so the English
    // dictionary answers. The nine dictionaries are held to each other by languages.test.ts.
    for (const heading of [
      'Who',
      'When',
      'Which model',
      'What ran',
      'Artifact hashes',
      'Approvals',
      'What this page does not claim'
    ]) {
      expect(text).toContain(heading)
    }
    expect(text).toContain('deepseek-v4-pro')
    expect(text).toContain('[permission] refused')
  })

  it('shows a mismatched hash as both digests, and says it does not match', async () => {
    installBridge({ status: 'ok', facts: FACTS })
    await render()

    await click('record-sheet-save')

    expect(preview()).toContain(`sha256 ${'d'.repeat(64)} → ${'e'.repeat(64)}`)
    expect(preview()).toContain('recomputed, does NOT match the store')
  })

  it('names the reason when the session cannot be read, and writes nothing', async () => {
    const bridge = installBridge({ status: 'session-unreadable' })
    await render()

    await click('record-sheet-save')

    expect(container.querySelector('[data-testid="record-sheet-failure"]')?.textContent).toContain(
      'cannot be read'
    )
    expect(bridge.saveBlobFile).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="record-sheet-preview"]')).toBeNull()
  })
})
