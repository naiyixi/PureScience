import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

// The capability ledger is the one place that says "this ability is verified, and here is the file / command
// that proves it". Prose drifts silently, so the doc and its machine-readable twin are pinned to each other:
// the manifest owns the data, the markdown owns the reading, and this test fails when either side moves alone.

type Status = 'verified' | 'partial' | 'missing'

type LedgerItem = {
  id: string
  title: string
  status: Status
  plan: string | null
  /** `path:<repo-relative>` / `tag:vX.Y.Z` / `release:vX.Y.Z` */
  evidence: string[]
  gap: string | null
  repro: string[]
}

type Ledger = {
  schemaVersion: number
  title: string
  basis: string[]
  criteria: string
  counts: Record<Status, number>
  items: LedgerItem[]
}

const root = join(__dirname, '..', '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

const ledger = JSON.parse(read('docs/capability-ledger.json')) as Ledger
const markdown = read('docs/capability-ledger.md')

const SYMBOL: Record<Status, string> = { verified: '✅', partial: '⚠️', missing: '❌' }
const STATUSES: Status[] = ['verified', 'partial', 'missing']

describe('capability ledger', () => {
  it('covers N1–N34 exactly once', () => {
    const ids = ledger.items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(34)
    for (let index = 1; index <= 34; index += 1) expect(ids).toContain(`N${index}`)
    expect(ledger.schemaVersion).toBe(1)
    expect(ledger.basis.length).toBeGreaterThan(0)
    for (const path of ledger.basis) expect(existsSync(join(root, path)), path).toBe(true)
  })

  it('counts match the items and add up to 34', () => {
    const tally: Record<Status, number> = { verified: 0, partial: 0, missing: 0 }
    for (const item of ledger.items) tally[item.status] += 1
    expect(tally).toEqual(ledger.counts)
    expect(tally.verified + tally.partial + tally.missing).toBe(34)
    for (const status of STATUSES) expect(Object.keys(ledger.counts)).toContain(status)
  })

  it('every path: evidence exists in the repository', () => {
    const missing: string[] = []
    for (const item of ledger.items) {
      for (const ref of item.evidence) {
        const separator = ref.indexOf(':')
        const kind = ref.slice(0, separator)
        const value = ref.slice(separator + 1)
        if (kind !== 'path') continue
        if (!existsSync(join(root, value))) missing.push(`${item.id} → ${value}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('non-path evidence is a tag or release pointer, never free text', () => {
    const kinds = new Set<string>()
    for (const item of ledger.items) {
      for (const ref of item.evidence) {
        const separator = ref.indexOf(':')
        const kind = ref.slice(0, separator)
        const value = ref.slice(separator + 1)
        kinds.add(kind)
        expect(value.length, `${item.id} has an empty ${kind} pointer`).toBeGreaterThan(0)
        if (kind === 'tag' || kind === 'release') {
          expect(ref, `${item.id}: ${ref} is not a version pointer`).toMatch(
            /^(tag|release):v\d+\.\d+\.\d+$/
          )
        }
      }
    }
    expect([...kinds].sort()).toEqual(['path', 'release', 'tag'])
  })

  it('verified rows carry evidence and no gap; partial/missing rows name the gap', () => {
    for (const item of ledger.items) {
      expect(item.title.trim().length, `${item.id} needs a title`).toBeGreaterThan(0)
      expect(item.repro.length, `${item.id} needs a reproducible command`).toBeGreaterThan(0)
      for (const command of item.repro) expect(command.trim().length).toBeGreaterThan(0)
      if (item.status === 'verified') {
        expect(item.evidence.length, `${item.id} is verified without evidence`).toBeGreaterThan(0)
        expect(item.gap, `${item.id} is verified but still carries a gap`).toBeNull()
      } else {
        expect(item.gap?.trim().length ?? 0, `${item.id} must say what is missing`).toBeGreaterThan(
          0
        )
      }
    }
  })

  it('partial rows are the only ones allowed to name a 3.2 plan item', () => {
    for (const item of ledger.items) {
      if (item.plan !== null) expect(item.plan).toMatch(/^P\d{1,2}$/)
      if (item.status === 'missing')
        expect(item.plan, `${item.id} should be scheduled`).not.toBeNull()
    }
    // Every wave-A item that is still open has to be visible here, not only inside the plan doc.
    const plans = new Set(ledger.items.map((item) => item.plan).filter(Boolean))
    for (const plan of [
      'P1',
      'P5',
      'P6',
      'P7',
      'P8',
      'P9',
      'P10',
      'P11',
      'P12',
      'P13',
      'P14',
      'P15',
      'P16',
      'P17',
      'P18',
      'P19',
      'P20',
      'P21',
      'P22',
      'P23'
    ]) {
      expect(plans, `${plan} is missing from the ledger`).toContain(plan)
    }
  })

  it('(markdown) lists every id with the same status symbol', () => {
    const rows = new Map<string, string>()
    for (const line of markdown.split('\n')) {
      const match = line.match(/^\| (N\d+) \| (✅|⚠️|❌) \|/)
      if (match) rows.set(match[1], match[2])
    }
    for (const item of ledger.items) {
      expect(rows.get(item.id), `${item.id} row in docs/capability-ledger.md`).toBe(
        SYMBOL[item.status]
      )
    }
  })

  it('(markdown) states the same three totals as the manifest', () => {
    const line = markdown.split('\n').find((candidate) => candidate.includes('对外口径：')) ?? ''
    expect(line, 'the reading line is missing from §1').not.toBe('')
    expect(line).toContain(`${ledger.counts.verified} 项已验收`)
    expect(line).toContain(`${ledger.counts.partial} 项部分`)
    expect(line).toContain(`${ledger.counts.missing} 项未做`)
  })
})
