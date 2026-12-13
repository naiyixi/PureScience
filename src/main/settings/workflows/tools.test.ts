import { describe, expect, it, vi } from 'vitest'

import type { SettingsSnapshot } from '../../../shared/settings'
import { ToolSettingsWorkflows } from './tools'

const snapshot = (chemistryToolsEnabled: boolean): SettingsSnapshot =>
  ({ chemistryToolsEnabled }) as SettingsSnapshot

describe('ToolSettingsWorkflows', () => {
  it('persists first and only then flips the switch the runtime reads', async () => {
    const calls: string[] = []
    const workflows = new ToolSettingsWorkflows(
      {
        setChemistryToolsEnabled: async (enabled) => {
          calls.push(`store:${enabled}`)
          return snapshot(enabled)
        }
      },
      {
        applyChemistryToolsSwitch: (enabled) => {
          calls.push(`switch:${enabled}`)
        }
      }
    )

    const result = await workflows.setChemistryToolsEnabled({ enabled: false })

    // Order matters: an effect that runs before the write would leave the switch describing a state
    // that failed to persist.
    expect(calls).toEqual(['store:false', 'switch:false'])
    expect(result.chemistryToolsEnabled).toBe(false)
  })

  it('does not touch the switch when the write throws', async () => {
    const applyChemistryToolsSwitch = vi.fn()
    const workflows = new ToolSettingsWorkflows(
      {
        setChemistryToolsEnabled: async () => {
          throw new Error('disk is read-only')
        }
      },
      { applyChemistryToolsSwitch }
    )

    await expect(workflows.setChemistryToolsEnabled({ enabled: false })).rejects.toThrow(
      'disk is read-only'
    )
    expect(applyChemistryToolsSwitch).not.toHaveBeenCalled()
  })
})
