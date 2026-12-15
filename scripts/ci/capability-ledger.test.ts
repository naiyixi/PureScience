import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { summarizeFailures } from './capability-ledger-repros.mjs'

// The capability ledger is the one place that says "this ability is verified, and here is the file / command
// that proves it". Prose drifts silently, so the doc and its machine-readable twin are pinned to each other:
// the manifest owns the data, the markdown owns the reading, and this test fails when either side moves alone.

type Status = 'verified' | 'partial' | 'missing'

// `kind` says who can run the command: the offline half is executed by
// scripts/ci/capability-ledger-repros.mjs (and by the last case below); `gh` needs a token CI does not have,
// `network` needs the mirror to answer, `window` drives the packaged app, `manual` would recurse into this
// very file or needs an input the repo cannot carry.
type ReproKind = 'offline' | 'gh' | 'network' | 'window' | 'history' | 'manual'

type ReproEntry = {
  cmd: string
  kind: ReproKind
  /** Matched against the command's combined output; the point of the repro is often one number. */
  expect?: string
}

type LedgerItem = {
  id: string
  title: string
  status: Status
  plan: string | null
  /** `path:<repo-relative>` / `tag:vX.Y.Z` / `release:vX.Y.Z` */
  evidence: string[]
  gap: string | null
  repro: ReproEntry[]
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
  it('covers N1–N36 exactly once', () => {
    const ids = ledger.items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toHaveLength(36)
    for (let index = 1; index <= 36; index += 1) expect(ids).toContain(`N${index}`)
    expect(ledger.schemaVersion).toBe(2)
    expect(ledger.basis.length).toBeGreaterThan(0)
    for (const path of ledger.basis) expect(existsSync(join(root, path)), path).toBe(true)
  })

  it('counts match the items and add up to 36', () => {
    const tally: Record<Status, number> = { verified: 0, partial: 0, missing: 0 }
    for (const item of ledger.items) tally[item.status] += 1
    expect(tally).toEqual(ledger.counts)
    expect(tally.verified + tally.partial + tally.missing).toBe(36)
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
      for (const entry of item.repro) expect(entry.cmd.trim().length).toBeGreaterThan(0)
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

  // A Map keyed by id hides duplicates (the last row wins) and never asked which section a row sat in,
  // so the markdown drifted: verified rows reappeared under 部分, partial rows sat under 未做, and that
  // section's heading said 4 while three rows were 未做. Pin each row's section and the headings too.
  it('(markdown) lists every id once, in the section that matches its status', () => {
    const headingFor: Record<Status, string> = {
      verified: '## 2. 已验收',
      partial: '## 3. 部分',
      missing: '## 4. 未做'
    }
    let section: Status | null = null
    const rows = new Map<string, { symbol: string; section: Status | null }>()
    const duplicates: string[] = []
    for (const line of markdown.split('\n')) {
      if (line.startsWith('## ')) {
        section = STATUSES.find((status) => line.startsWith(headingFor[status])) ?? null
        continue
      }
      // Padded cells are still rows: the table is hand-aligned, so match the cell rather than its spacing.
      const match = line.match(/^\|\s*(N\d+)\s*\|\s*(✅|⚠️|❌)\s*\|/)
      if (!match) continue
      if (rows.has(match[1])) duplicates.push(match[1])
      rows.set(match[1], { symbol: match[2], section })
    }
    expect(duplicates, 'each id may appear in exactly one table row').toEqual([])
    for (const item of ledger.items) {
      const row = rows.get(item.id)
      expect(row, `${item.id} row in docs/capability-ledger.md`).toBeDefined()
      expect(row?.symbol, `${item.id} status symbol`).toBe(SYMBOL[item.status])
      expect(row?.section, `${item.id} sits under the wrong section heading`).toBe(item.status)
    }
    const headingCounts: Partial<Record<Status, number>> = {}
    for (const line of markdown.split('\n')) {
      for (const status of STATUSES) {
        if (!line.startsWith(`${headingFor[status]}（`)) continue
        const match = line.match(/（(\d+)）/)
        if (match) headingCounts[status] = Number(match[1])
      }
    }
    for (const status of STATUSES) {
      expect(headingCounts[status], `section heading count for ${status}`).toBe(
        ledger.counts[status]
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

  // The §1 table is the first thing a reader sees, and it drifted from the manifest once already: two rows
  // said 8 / 8 while the item rows below summed to 9 / 7 and the sentence above them said 9 / 7. Pinning only
  // the sentence left the table free to lie, so each row's own number is checked against the manifest too.
  it('(markdown) §1 totals table rows agree with the manifest, row by row', () => {
    const labels: Array<[string, Status]> = [
      ['✅ 已验收', 'verified'],
      ['⚠️ 部分', 'partial'],
      ['❌ 未做', 'missing']
    ]
    const read = new Map<Status, number>()
    let total: number | null = null
    for (const line of markdown.split('\n')) {
      for (const [label, status] of labels) {
        // Same reason as the item rows: this table is hand-aligned, so match cells, not spacing.
        const match = line.match(
          new RegExp(`^\\|\\s*${label}\\s*\\|\\s*\\*\\*(\\d+)\\*\\*\\s*\\|\\s*(\\d+)\\s*\\|`)
        )
        if (match) read.set(status, Number(match[1]))
      }
      const sum = line.match(/^\|\s*合计\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/)
      if (sum) total = Number(sum[1])
    }
    expect(read.get('verified'), '§1 verified row').toBe(ledger.counts.verified)
    expect(read.get('partial'), '§1 partial row').toBe(ledger.counts.partial)
    expect(read.get('missing'), '§1 missing row').toBe(ledger.counts.missing)
    expect(total, '§1 total row').toBe(ledger.items.length)
    expect(ledger.counts.verified + ledger.counts.partial + ledger.counts.missing).toBe(
      ledger.items.length
    )
  })

  // The repro table is the part a reader actually trusts: "run this and you will see it". A command that
  // cannot be run as written (or that exits non-zero when it means "zero hits") makes an unverified cell
  // and a mistyped command look the same. So each entry declares who can run it, and the offline half is
  // executed here rather than described here.
  it('every repro command declares who can run it, and its expectation parses', () => {
    const allowed: ReproKind[] = ['offline', 'gh', 'network', 'window', 'history', 'manual']
    const offenders: string[] = []
    for (const item of ledger.items) {
      for (const entry of item.repro) {
        if (!allowed.includes(entry.kind)) offenders.push(`${item.id}: kind=${entry.kind}`)
        if (entry.expect !== undefined) {
          try {
            new RegExp(entry.expect)
          } catch {
            offenders.push(`${item.id}: expect=/${entry.expect}/`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  // Every offline repro runs a real subprocess here, so the 60 s default is a coin flip on a loaded machine
  // (measured 52.9 s alone, 73–157 s beside the settings suites). The budget is for the gate's own runtime,
  // not for the product: a repro that exits non-zero still fails immediately.
  it('names the failing row in one line instead of a serialized blob', () => {
    expect(
      summarizeFailures([{ id: 'N1', cmd: 'true', ok: true, output: 'ok' }]),
      'a clean table has nothing to summarize'
    ).toBe('')
    expect(
      summarizeFailures([
        {
          id: 'N35',
          cmd: 'node scripts/chem-mcp-roundtrip.mjs',
          ok: false,
          output: 'starting\n[chem-roundtrip] python not found: /nope'
        }
      ])
    ).toBe('N35 `node scripts/chem-mcp-roundtrip.mjs` -> [chem-roundtrip] python not found: /nope')
  })

  it('the offline half of the repro table runs clean', () => {
    if (process.platform === 'win32') return // PowerShell/cmd has no find/grep; kind=offline is POSIX here.
    // The runner reports every row as JSON even when some fail, so a non-zero exit is not "no output":
    // read stdout off the error, or the failure message degrades into a truncated blob with no row ids.
    let raw = ''
    try {
      raw = execFileSync('node', ['scripts/ci/capability-ledger-repros.mjs', '--json'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 300_000
      })
    } catch (error) {
      const failure = error as { stdout?: string; status?: number }
      raw = failure.stdout ?? ''
      const parsed = (() => {
        try {
          return JSON.parse(raw) as {
            rows: { id: string; cmd: string; ok: boolean | null; output?: string }[]
          }
        } catch {
          return null
        }
      })()
      const summary = summarizeFailures(parsed?.rows ?? [])
      throw new Error(
        `capability-ledger-repros exited ${String(failure.status)}: ${
          summary || 'no row parsed; the runner printed no JSON'
        }`
      )
    }
    const result = JSON.parse(raw) as {
      ok: boolean
      rows: { id: string; cmd: string; kind: string; ok: boolean | null; reason: string }[]
    }
    const ran = result.rows.filter((row) => row.ok !== null)
    expect(
      ran.length,
      'the offline half is empty — every command would go unexecuted'
    ).toBeGreaterThan(20)
    expect(
      result.rows
        .filter((row) => row.ok === false)
        .map((row) => `${row.id}: ${row.reason} — ${row.cmd}`)
    ).toEqual([])
    expect(result.ok).toBe(true)
  }, 240_000)
})
