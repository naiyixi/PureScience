import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  commitIsAncestor,
  normaliseVersion,
  parseChangelogReview,
  reviewLimitations
} from './known-limitations.mjs'

const root = join(import.meta.dirname, '..', '..')
const read = (relative: string): string => readFileSync(join(root, relative), 'utf8')
type Ledger = {
  items: {
    id: string
    limitation: string
    verdict: string
    reviewedAt: string
    reviewedOn: string
    note: string
    evidence: string[]
    fixedBy?: { commit: string }
  }[]
}
type Capabilities = { items: { id: string; status: string }[] }
const limitations = (): Ledger => JSON.parse(read('docs/known-limitations.json')) as Ledger
const capabilities = (): Capabilities =>
  JSON.parse(read('docs/capability-ledger.json')) as Capabilities
const changelog = (): string => read('CHANGELOG.md')
// 版本从 package.json 取：写死版本会让每次发版都变成"改测试"，而不是"改台账"。
const releaseVersion = (): string =>
  (JSON.parse(read('package.json')) as { version: string }).version

const judge = (
  overrides: Record<string, unknown> = {}
): { ok: boolean; errors: string[]; counts: Record<string, number> } =>
  reviewLimitations({
    limitations: limitations(),
    capabilities: capabilities(),
    version: releaseVersion(),
    changelog: changelog(),
    exists: () => true,
    isAncestor: () => true,
    ...overrides
  } as never)

// The review ledger exists because a released CHANGELOG sentence written from memory let a fixed
// limitation keep printing and an unreviewed one keep shipping. These cases pin each way that can
// happen — and the one thing the checker must not do: pass a release whose limitations were never
// looked at.
describe('the shipped review ledger', () => {
  it('covers exactly the capabilities the capability ledger calls partial or missing', () => {
    const open = capabilities()
      .items.filter((item: { status: string }) => item.status !== 'verified')
      .map((item: { id: string }) => item.id)
      .sort()
    const reviewed = limitations()
      .items.map((item: { id: string }) => item.id)
      .sort()
    expect(reviewed).toEqual(open)
    expect(reviewed.length).toBe(limitations().items.length)
  })

  it('passes for the version it was written for, with real commits resolved from this repository', () => {
    const result = reviewLimitations({
      limitations: limitations(),
      capabilities: capabilities(),
      version: releaseVersion(),
      changelog: changelog(),
      exists: (relative: string): boolean => {
        try {
          read(relative)
          return true
        } catch {
          return false
        }
      },
      isAncestor: (commit: string): boolean => commitIsAncestor(commit, root)
    } as never)
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
    const expected = { unchanged: 0, narrowed: 0, fixed: 0 } as Record<string, number>
    for (const item of limitations().items) expected[(item as { verdict: string }).verdict] += 1
    expect(result.counts).toEqual({
      unchanged: expected.unchanged,
      narrowed: expected.narrowed,
      fixed: expected.fixed
    })
  })

  it('matches the human-readable table row for row', () => {
    const markdown = read('docs/known-limitations.md')
    const rows = new Map<string, string>()
    for (const line of markdown.split('\n')) {
      // Cells are hand-aligned (prettier pads them), so match the cell, not the spacing around it.
      const row = line.match(/^\|\s*(N\d+)\s*\|\s*[^|]+\s*\|\s*(未变|收窄|已修)\s*\|/)
      if (row) rows.set(row[1], row[2])
    }
    const ledger = limitations().items as { id: string; verdict: string }[]
    const label: Record<string, string> = { unchanged: '未变', narrowed: '收窄', fixed: '已修' }
    expect([...rows.keys()].sort()).toEqual(ledger.map((item) => item.id).sort())
    for (const item of ledger) expect(rows.get(item.id), item.id).toBe(label[item.verdict])
    const tally = { 未变: 0, 收窄: 0, 已修: 0 } as Record<string, number>
    for (const item of ledger) tally[label[item.verdict]] += 1
    expect(markdown).toContain(
      `${tally['未变']} 未变 · ${tally['收窄']} 收窄 · ${tally['已修']} 已修`
    )
  })

  it('agrees with the CHANGELOG block the release page is composed from', () => {
    const block = parseChangelogReview(changelog(), releaseVersion())
    expect(block).not.toBeNull()
    expect(block?.date).toBe(String((limitations().items[0] as { reviewedOn: string }).reviewedOn))
    expect(block?.rows.size).toBe(limitations().items.length)
    expect([...block!.rows.values()].filter((row) => row.verdict === 'narrowed')).toHaveLength(
      limitations().items.filter((item) => (item as { verdict: string }).verdict === 'narrowed')
        .length
    )
  })
})

describe('reviewLimitations refuses a release that has not reviewed its limitations', () => {
  // Fixtures patch a row by id, never by position: the ledger drops a row as soon as that capability
  // is verified, and a positional fixture would then quietly start patching a different limitation.
  // Pick whatever the ledger still lists as partial/missing: a hard-coded id goes stale the day that
  // capability is verified and then every fixture here throws instead of testing the rule.
  const fixtureId = (): string => limitations().items[0]?.id ?? ''
  const withItem = (patch: Record<string, unknown>, id = fixtureId()): Ledger => {
    const ledger = limitations()
    const index = ledger.items.findIndex((item) => item.id === id)
    if (index < 0) throw new Error(`the review ledger no longer has ${id} — pick a partial one`)
    ledger.items[index] = { ...ledger.items[index], ...patch }
    return ledger
  }
  const firstError = (result: { errors: string[] }): string => result.errors[0] ?? ''

  it('names a row reviewed for a different version', () => {
    const result = judge({ limitations: withItem({ reviewedAt: '3.1.0' }) })
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toContain(
      `${fixtureId()} was reviewed at v3.1.0, not v${releaseVersion()}`
    )
  })

  it('refuses an `已修` with no commit, and one whose commit is not on this tree', () => {
    const missing = judge({ limitations: withItem({ verdict: 'fixed', verified: true }) })
    expect(missing.errors.join('\n')).toContain(
      `${fixtureId()} is fixed without naming the commit that fixed it`
    )
    const offTree = judge({
      limitations: withItem({ verdict: 'fixed', fixedBy: { commit: 'deadbee' } }),
      isAncestor: () => false
    })
    expect(offTree.errors.join('\n')).toContain('not an ancestor of this tree')
  })

  it('refuses a fix the capability ledger still calls partial', () => {
    const result = judge({
      limitations: withItem({ verdict: 'fixed', fixedBy: { commit: 'b8b768b' } })
    })
    expect(result.errors.join('\n')).toContain('the capability ledger still says partial')
  })

  it('refuses a row for a capability that is already verified', () => {
    const ledger = limitations()
    ledger.items.push({
      id: 'N1',
      limitation: '已经验收的能力不该继续以限制出现',
      verdict: 'unchanged',
      reviewedAt: releaseVersion(),
      reviewedOn: '2026-12-08',
      note: 'a row that must be rejected',
      evidence: ['path:docs/capability-ledger.json']
    })
    const result = judge({ limitations: ledger })
    expect(result.errors.join('\n')).toContain('the capability ledger calls it verified')
  })

  it('refuses to leave an open capability unreviewed', () => {
    const ledger = limitations()
    ledger.items = ledger.items.filter((item: { id: string }) => item.id !== 'N32')
    const result = judge({ limitations: ledger })
    // The wording names the capability ledger's own status word, so read it instead of hard-coding
    // one — an item promoted from missing to partial must not turn this fixture into a false red.
    const status = capabilities().items.find((item: { id: string }) => item.id === 'N32')?.status
    expect(status).toBeDefined()
    expect(status).not.toBe('verified')
    expect(result.errors.join('\n')).toContain(
      `N32 is ${status} in the capability ledger, but this release did not review it`
    )
  })

  it('refuses a duplicate id', () => {
    const ledger = limitations()
    ledger.items.push({ ...ledger.items[0] })
    expect(firstError(judge({ limitations: ledger }))).toMatch(/^N\d+ has two review rows$/)
  })

  it('refuses evidence paths that are not in the tree', () => {
    const result = judge({ exists: () => false })
    expect(result.errors.join('\n')).toContain('does not exist')
  })

  it('refuses a CHANGELOG without the review block, and one that disagrees', () => {
    const without = changelog().replace(/### 已知限制复核[\s\S]*?\n## v3\.1\.0/, '\n## v3.1.0')
    expect(judge({ changelog: without }).errors.join('\n')).toContain(
      `CHANGELOG.md has no 已知限制复核 block for v${releaseVersion()}`
    )
    // 上面那行「未变」的条目随版本变化，所以这里按台账现况挑一个，而不是写死 N6。
    const unchanged = limitations().items.find(
      (item) => (item as { verdict: string }).verdict === 'unchanged'
    ) as { id: string } | undefined
    expect(unchanged, '台账里至少要有另一条「未变」才测得出分歧').toBeTruthy()
    const id = unchanged!.id
    const disagreeing = changelog().replace(`- ${id}：未变`, `- ${id}：收窄`)
    expect(disagreeing).not.toBe(changelog())
    expect(judge({ changelog: disagreeing }).errors.join('\n')).toContain(
      `CHANGELOG says ${id} is narrowed, the ledger says unchanged`
    )
    const heading = `（v${releaseVersion()} · ${(limitations().items[0] as { reviewedOn: string }).reviewedOn}）`
    const redated = changelog().replace(heading, `（v${releaseVersion()} · 2026-12-10）`)
    expect(redated).not.toBe(changelog())
    expect(judge({ changelog: redated }).errors.join('\n')).toContain(
      'CHANGELOG dates the review 2026-12-10'
    )
  })

  it('accepts a row dated after the review only when the block names it in a 补记 line', () => {
    const ledger = limitations()
    const target = ledger.items.find(
      (item) => (item as { verdict: string }).verdict === 'unchanged'
    ) as { id: string; reviewedOn: string } | undefined
    expect(target, '台账里至少要有「未变」的一条').toBeTruthy()
    const late = { ...ledger.items.find((item) => item.id === target!.id)! } as Record<
      string,
      unknown
    >
    late.reviewedOn = '2026-12-12'
    const withLateRow = {
      ...ledger,
      items: ledger.items.map((item) => (item.id === late.id ? late : item))
    }

    // Without a 补记 line the later date is a contradiction, not a review.
    expect(judge({ limitations: withLateRow }).errors.join('\n')).toContain(
      `CHANGELOG dates the review`
    )

    // With one naming the id and that date, the row is accepted for what it is: added afterwards.
    const addendum = `\n> 补记（2026-12-12）：${String(late.id)} 是发版之后才立的能力项。`
    expect(
      judge({
        limitations: withLateRow,
        changelog: changelog().replace(
          /### 已知限制复核[^\n]*\n/,
          (heading) => `${heading}${addendum}\n`
        )
      })
        .errors.map((error) => error)
        .filter((error) => error.includes('dates the review'))
    ).toEqual([])
  })
})

describe('parseChangelogReview', () => {
  it('reads a fix commit and stops at the next heading', () => {
    const text = [
      '## v9.9.9',
      '',
      '### 已知限制复核（v9.9.9 · 2026-01-02）',
      '',
      '- N5：已修 abc1234 —— fixed somewhere',
      '- N6：未变 —— still there',
      '',
      '### 读数',
      '- N7：未变 —— outside the block'
    ].join('\n')
    const block = parseChangelogReview(text, 'v9.9.9')
    expect(block?.rows.get('N5')).toEqual({ verdict: 'fixed', commit: 'abc1234' })
    expect(block?.rows.has('N7')).toBe(false)
  })

  it('does not treat a version prefix as a match', () => {
    expect(parseChangelogReview('## v3.1.10\n', '3.1.1')).toBeNull()
  })

  it('normalises the v prefix', () => {
    expect(normaliseVersion('v3.1.1')).toBe('3.1.1')
    expect(normaliseVersion(' 3.1.1 ')).toBe('3.1.1')
  })
})
