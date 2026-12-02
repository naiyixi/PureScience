import { describe, expect, it } from 'vitest'
import { projectToolActivity } from './session-store-run-activity-helpers'
import type { ChatSession } from './session-store'

// A tool row's title is what the transcript shows before the card is opened. Adapters that send no title
// used to leave every row reading "Tool activity", which is indistinguishable from a failed look-up — the
// reader could not tell a shell call from a file write. The provider's own tool name is honest and needs no
// translation, so it becomes the fallback when nothing better exists.

const sessionWithPrompt = (): ChatSession =>
  ({
    id: 'sess-a',
    projectId: 'proj-1',
    title: 'bench',
    cwd: '/tmp/proj',
    status: 'running',
    permissionProfile: 'ask',
    messages: [
      {
        id: 'prompt-1',
        role: 'user',
        content: 'run it',
        status: 'complete',
        eventIds: [],
        createdAt: 1,
        updatedAt: 1
      }
    ],
    activities: [],
    activityGroups: [],
    createdAt: 1,
    updatedAt: 1
  }) as unknown as ChatSession

const addTool = (input: Partial<Parameters<typeof projectToolActivity>[1]> = {}): ChatSession => {
  const next = projectToolActivity(sessionWithPrompt(), {
    sessionId: 'sess-a',
    toolCallId: 'call-1',
    eventId: 'event-1',
    promptMessageId: 'prompt-1',
    ...input
  })
  return next
}

const titleOf = (session: ChatSession): string | undefined => session.activities?.[0]?.title

describe('projectToolActivity title fallbacks', () => {
  it('keeps a title the adapter sent', () => {
    expect(
      titleOf(addTool({ title: 'Run GROMACS minimisation', providerToolName: 'terminal' }))
    ).toBe('Run GROMACS minimisation')
  })

  it('names the tool when the adapter sent no title', () => {
    expect(titleOf(addTool({ providerToolName: 'terminal', toolKind: 'execute' }))).toBe('terminal')
    expect(titleOf(addTool({ toolCallId: 'call-2', providerToolName: 'write_file' }))).toBe(
      'write_file'
    )
  })

  it('still hides fetch and search rows that carry no title', () => {
    // These two kinds are summarised by counts elsewhere; a bare name would duplicate that line.
    expect(titleOf(addTool({ toolKind: 'fetch' }))).toBe('')
    expect(titleOf(addTool({ toolCallId: 'call-3', toolKind: 'search' }))).toBe('')
  })

  it('falls back to the generic label only when there is no name at all', () => {
    expect(titleOf(addTool({ toolKind: 'execute' }))).toBe('Tool activity')
  })

  it('ignores a blank tool name instead of showing an empty heading', () => {
    expect(titleOf(addTool({ providerToolName: '   ' }))).toBe('Tool activity')
  })
})
