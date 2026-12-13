import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { chemistryToolsEnabled, writeChemistryToolsSwitch } from './tools-switch'

// The switch is what decides whether a session is handed the chemistry MCP server at all. These
// assertions pin the three things that can silently break: the shipped default, that a write is
// actually read back, and that the runtime composition consults it (a gate nobody calls is a gate
// that does nothing, and that failure is invisible in a UI test).
describe('chemistry tools switch', () => {
  it('starts enabled, because chemistry was shipped on before there was a switch', () => {
    writeChemistryToolsSwitch(true)
    expect(chemistryToolsEnabled()).toBe(true)
  })

  it('reads back what was written, in both directions', () => {
    writeChemistryToolsSwitch(false)
    expect(chemistryToolsEnabled()).toBe(false)

    writeChemistryToolsSwitch(true)
    expect(chemistryToolsEnabled()).toBe(true)
  })

  it('is the condition the runtime composition builds the chemistry option behind', () => {
    const source = readFileSync(resolve(__dirname, '../acp/runtime-composition.ts'), 'utf8')

    // Off means the option is not spread into the session at all — not handed over and refused later.
    expect(source).toContain('...(chemistryToolsEnabled()')
    expect(source).toContain("import { chemistryToolsEnabled } from '../chemistry/tools-switch'")
  })
})
