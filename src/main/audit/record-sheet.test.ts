import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { renderRecordSheet, type RecordSheetLabels } from '../../shared/record-sheet-markdown'
import {
  collectRecordSheet,
  type RecordSheetFile,
  type RecordSheetPorts,
  type RecordSheetSession
} from './record-sheet'

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

const SESSION: RecordSheetSession = {
  id: 'session-1',
  projectId: 'project-1',
  title: 'GPCR 通路',
  createdAt: 1_800_000_000_000,
  updatedAt: 1_800_000_600_000,
  agentFrameworkId: 'builtin',
  agentBackendId: 'claude-code:p_1',
  agentModel: 'deepseek-v4-pro',
  permissionProfile: 'workspace',
  conversationGraph: {
    messages: [
      { role: 'user', createdAt: 1_800_000_001_000 },
      { role: 'assistant', createdAt: 1_800_000_400_000 }
    ],
    runtimeSegments: [
      {
        frameworkId: 'builtin',
        backendId: 'claude-code:p_1',
        model: 'deepseek-v4-pro',
        startedAt: 1_800_000_001_000,
        endedAt: 1_800_000_300_000
      },
      {
        frameworkId: 'claude-code',
        backendId: 'claude-code:p_2',
        model: 'deepseek-v4-flash',
        startedAt: 1_800_000_400_000,
        endedAt: 1_800_000_600_000
      }
    ],
    activities: [
      {
        kind: 'tool',
        status: 'completed',
        providerToolName: 'purebio',
        title: 'read',
        createdAt: 1_800_000_010_000
      },
      {
        kind: 'tool',
        status: 'completed',
        providerToolName: 'shell',
        title: 'wc -c',
        createdAt: 1_800_000_020_000
      },
      {
        kind: 'tool',
        status: 'failed',
        providerToolName: 'purebio',
        title: 'list',
        rawOutput:
          '[permission] "list" was not authorized — "/tmp/ws" is outside the folder this session was opened on'
      },
      { kind: 'message', status: 'completed', title: 'ignored by the work count' }
    ]
  }
}

const ports = (
  overrides: Partial<RecordSheetPorts> = {},
  files: readonly RecordSheetFile[] = []
): RecordSheetPorts => ({
  loadSession: async () => ({ status: 'found', session: SESSION }),
  listFiles: async () => files,
  identity: async () => ({ signerName: 'able', keyId: 'a'.repeat(32) }),
  localUser: () => 'totota',
  ...overrides
})

const labels: RecordSheetLabels = (key) => `L:${key}`

describe('collectRecordSheet', () => {
  it('answers the six questions from the stored session, not from the request', async () => {
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports()
    )
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    const { facts } = result

    expect(facts.who.localUser).toBe('totota')
    expect(facts.who.keyId).toBe('a'.repeat(32))
    expect(facts.when.sessionCreatedAt).toBe(1_800_000_000_000)
    // Both models are kept: a session resumed elsewhere did NOT run entirely on one model.
    expect(facts.models.map((model) => model.model)).toEqual([
      'deepseek-v4-pro',
      'deepseek-v4-flash'
    ])
    expect(facts.work.toolCalls).toBe(3)
    expect(facts.work.byTool).toEqual([
      { tool: 'purebio', completed: 1, failed: 1, names: ['list', 'read'] },
      { tool: 'shell', completed: 1, failed: 0, names: ['wc -c'] }
    ])
    expect(facts.work.failures[0]?.reason).toContain('was not authorized')
    expect(facts.approvals).toEqual([
      { kind: 'profile', detail: 'workspace' },
      {
        kind: 'refusal',
        detail:
          'purebio · list: [permission] "list" was not authorized — "/tmp/ws" is outside the folder this session was opened on'
      }
    ])
    expect(facts.notClaimed).toContain('the-analysis-is-correct')
  })

  it('lists one row per built-in tool when the activity carries the tool name, without repeating it', async () => {
    // A built-in activity names its tool in `providerToolName`/`title` alike. The sheet must report
    // `read` and `list` as two tools — not one family label — and must not print `read · read`.
    const session: RecordSheetSession = {
      ...SESSION,
      conversationGraph: {
        ...SESSION.conversationGraph,
        activities: [
          {
            kind: 'tool',
            status: 'completed',
            providerToolName: 'read',
            title: 'read',
            createdAt: 1_800_000_010_000
          },
          {
            kind: 'tool',
            status: 'failed',
            providerToolName: 'list',
            title: 'list',
            rawOutput:
              '[permission] "list" was not authorized — "/tmp/ws" is outside the folder this session was opened on',
            createdAt: 1_800_000_020_000
          }
        ]
      }
    }
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports({ loadSession: async () => ({ status: 'found', session }) })
    )
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.facts.work.byTool).toEqual([
      { tool: 'read', completed: 1, failed: 0, names: ['read'] },
      { tool: 'list', completed: 0, failed: 1, names: ['list'] }
    ])
    const refusal = result.facts.approvals.find((approval) => approval.kind === 'refusal')
    expect(refusal?.detail.startsWith('list: ')).toBe(true)
    expect(refusal?.detail).not.toContain('list · list')
  })

  it('names the runtime that owns the session, not the provider it reports as', async () => {
    // Real reading that forced this: a builtin session whose segments all report `claude-code`, because
    // that is the provider the built-in runtime calls. The sheet said `claude-code` and the session
    // document said `builtin`; both are now visible, in that order.
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports()
    )
    if (result.status !== 'ok') throw new Error('expected facts')
    const [firstRow, resumedRow] = result.facts.models
    // Both segments belong to the built-in session, even the one whose provider called itself claude-code.
    expect(firstRow).toMatchObject({ frameworkId: 'builtin', model: 'deepseek-v4-pro' })
    expect(firstRow?.reportedFrameworkId).toBeUndefined()
    expect(resumedRow).toMatchObject({
      frameworkId: 'builtin',
      reportedFrameworkId: 'claude-code',
      model: 'deepseek-v4-flash'
    })
    expect(renderRecordSheet(result.facts, labels)).toContain('(provider: claude-code)')
  })

  it('reports a missing session as missing rather than as an empty sheet', async () => {
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'nope' },
      ports({ loadSession: async () => ({ status: 'missing' }) })
    )
    expect(result).toEqual({ status: 'session-missing' })
  })

  it('says a hash is confirmed only when it was recomputed and matched', async () => {
    const body = 'alpha\n'
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports({}, [
        {
          name: 'notes.txt',
          source: 'artifact',
          size: body.length,
          checksum: `sha256:${sha256(body)}`,
          readBytes: async () => new TextEncoder().encode(body)
        },
        {
          name: 'stale.csv',
          source: 'artifact',
          size: 6,
          checksum: `sha256:${sha256('other')}`,
          readBytes: async () => new TextEncoder().encode('rows\n')
        },
        {
          name: 'huge.bin',
          source: 'upload',
          size: 1024,
          checksum: `sha256:${'c'.repeat(64)}`
        }
      ])
    )
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    const [confirmed, mismatch, recordedOnly] = result.facts.files
    expect(confirmed).toMatchObject({ name: 'notes.txt', state: 'confirmed' })
    expect(confirmed?.actual).toBe(sha256(body))
    expect(mismatch).toMatchObject({ name: 'stale.csv', state: 'mismatch' })
    expect(mismatch?.actual).toBe(sha256('rows\n'))
    // No bytes were offered for the third file: the store's claim is printed as a claim, never as a check.
    expect(recordedOnly).toMatchObject({ name: 'huge.bin', state: 'recorded-only' })
    expect(recordedOnly?.actual).toBeUndefined()
  })

  it('refuses to re-hash a file over the bound and names it instead of skipping it', async () => {
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports({ maxHashBytes: 4 }, [
        { name: 'big.bin', source: 'upload', size: 5, readBytes: async () => new Uint8Array(5) }
      ])
    )
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.facts.files[0]).toMatchObject({ name: 'big.bin', state: 'too-large' })
  })
})

describe('renderRecordSheet', () => {
  it('prints all six sections and the closing section, in the order the plan names them', async () => {
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports()
    )
    if (result.status !== 'ok') throw new Error('expected facts')
    const markdown = renderRecordSheet(result.facts, labels)
    const order = ['L:who', 'L:when', 'L:model', 'L:work', 'L:files', 'L:approvals', 'L:notClaimed']
    const positions = order.map((heading) => markdown.indexOf(`## ${heading}`))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    // The measured values are in the page, not paraphrased.
    expect(markdown).toContain('deepseek-v4-flash')
    expect(markdown).toContain('was not authorized')
    expect(markdown).toContain('L:notClaimed.analysis')
  })

  it('shows a mismatch as both digests, so the reader sees which value changed', async () => {
    const result = await collectRecordSheet(
      { projectId: 'project-1', sessionId: 'session-1' },
      ports({}, [
        {
          name: 'stale.csv',
          source: 'artifact',
          size: 5,
          checksum: `sha256:${'d'.repeat(64)}`,
          readBytes: async () => new TextEncoder().encode('rows\n')
        }
      ])
    )
    if (result.status !== 'ok') throw new Error('expected facts')
    const markdown = renderRecordSheet(result.facts, labels)
    expect(markdown).toContain(`sha256 ${'d'.repeat(64)} → ${sha256('rows\n')}`)
    expect(markdown).toContain('L:hashMismatch')
  })
})
