import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { NOTEBOOK_RUN_RISK_RULE_SET_VERSION } from './run-risk-rules'

// A rule-set version written a second time in a certification spec is exactly where the two drift apart: the
// rule set grew to v2 (`5b80f06c5`) while `notebook-run-risk-receipt.spec.ts` still pinned `v1`, and the arm64
// P0 reported that as a product failure (nightly run 46824276612, 1 failed / 131 passed).
//
// A bump never *needs* a matching literal: `parseRunRiskReview` only requires a non-empty string, so receipts
// written by older versions stay readable. The spec therefore imports the constant; this guard fails if a
// literal comes back, so the next bump cannot be discovered by a 52-minute certification run.
const walkTypeScript = (dir: string, visit: (path: string, text: string) => void): void => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walkTypeScript(path, visit)
    else if (entry.name.endsWith('.ts')) visit(path, readFileSync(path, 'utf8'))
  }
}

describe('certification specs do not pin a rule-set version of their own', () => {
  it('names no notebook-run-risk version literal anywhere under e2e/', () => {
    const offenders: string[] = []
    walkTypeScript(join(process.cwd(), 'e2e'), (path, text) => {
      if (/notebook-run-risk:v\d+/.test(text)) offenders.push(path)
    })
    expect(offenders).toEqual([])
  })

  it('the constant still names a version, because a receipt copies it verbatim', () => {
    expect(NOTEBOOK_RUN_RISK_RULE_SET_VERSION).toMatch(/^notebook-run-risk:v\d+$/)
  })
})
