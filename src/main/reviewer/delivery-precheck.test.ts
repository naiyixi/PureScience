import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PersistedChatSession } from '../../shared/session-persistence'
import type { ReviewScopeSnapshotBlock } from '../../shared/reviewer'
import {
  collectSessionToolText,
  computeDeliveryPreChecks,
  formatDeliveryPreChecksPrompt
} from './delivery-precheck'
import { buildReviewerPrompt } from './orchestrator'

const activity = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'act-1',
  kind: 'tool',
  title: 'read',
  status: 'completed',
  sortIndex: 0,
  eventIds: [],
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

describe('reviewer delivery pre-checks (PB-5)', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-review-precheck-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const sessionWith = (activities: unknown[]): PersistedChatSession =>
    ({
      id: 'session-1',
      projectId: 'project-1',
      title: 't',
      cwd: join(root, 'workspace'),
      status: 'idle',
      messages: [],
      activities,
      createdAt: 1,
      updatedAt: 1
    }) as unknown as PersistedChatSession

  const snapshotWith = (report: string): ReviewScopeSnapshotBlock[] => [
    {
      blockIndex: 0,
      id: 'message:msg-2',
      kind: 'message',
      sourceId: 'msg-2',
      contentHash: 'h',
      payload: { role: 'agent', content: report }
    }
  ]

  it('collects rawInput, rawOutput and terminalOutput from the session activities', () => {
    const text = collectSessionToolText(
      sessionWith([
        activity({ rawInput: { accession: 'P00573' }, rawOutput: { pmid: '3026048' } }),
        activity({ id: 'act-2', terminalOutput: 'stdout line' })
      ])
    )
    expect(text).toContain('P00573')
    expect(text).toContain('3026048')
    expect(text).toContain('stdout line')
  })

  it('flags citations absent from tool records and files missing from workspace and notebook data', async () => {
    await mkdir(join(root, 'workspace', 'results'), { recursive: true })
    await writeFile(join(root, 'workspace', 'results', 'hits.csv'), 'a,b\n1,2\n')
    const dataDir = join(root, 'notebooks', 'project-1', 'session-1', 'data')
    await mkdir(dataDir, { recursive: true })
    await writeFile(join(dataDir, 'fig.png'), 'png')

    const findings = await computeDeliveryPreChecks({
      session: sessionWith([
        activity({ rawOutput: { records: [{ pmid: '3026048' }], preview: '{"html":"x"}' } })
      ]),
      scopeSnapshot: snapshotWith(
        '结果见 `results/hits.csv` 与 `fig.png`；引用 PMID: 3026048；另引 DOI: 10.1000/missing；缺失文件 `results/missing.csv`。'
      ),
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactStorageRoot: root
    })

    const keys = findings.map((finding) => `${finding.kind}:${finding.key}`)
    expect(keys).toContain('unverified-citation:DOI 10.1000/missing')
    expect(keys).not.toContain('unverified-citation:PMID 3026048')
    expect(keys).toContain('missing-artifact:results/missing.csv')
    expect(keys).not.toContain('missing-artifact:results/hits.csv')
    expect(keys).not.toContain('missing-artifact:fig.png')
  })

  it('renders the findings into the reviewer prompt as a priority section', async () => {
    const findings = await computeDeliveryPreChecks({
      session: sessionWith([]),
      scopeSnapshot: snapshotWith('see PMID: 12345678 and `out/plot.png`'),
      projectId: 'project-1',
      sessionId: 'session-1',
      artifactStorageRoot: root
    })
    expect(findings.length).toBeGreaterThan(0)

    const prompt = buildReviewerPrompt(
      { turnMessageId: 'msg-2', blocks: [], artifactVersionIds: [] },
      [],
      findings
    )
    expect(prompt).toContain('DETERMINISTIC PRE-CHECKS')
    expect(prompt).toContain('[unverified-citation]')
    expect(prompt).toContain('PMID 12345678')
    expect(prompt).toContain('[missing-artifact] the report names out/plot.png')
    expect(formatDeliveryPreChecksPrompt([]).join('')).toBe('')
  })
})
