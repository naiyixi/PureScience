import type { SetChemistryToolsEnabledRequest } from '../../../shared/settings'
import type { SettingsService } from '../service'

type ToolSettingsWorkflowStore = Pick<SettingsService, 'setChemistryToolsEnabled'>

type ToolSettingsWorkflowEffects = {
  // Writes the in-memory switch the capability builder reads, then retires the active runtime
  // generation so the next session is assembled with the new tool surface. A running session keeps
  // the server it was handed for the turn it is in the middle of.
  applyChemistryToolsSwitch: (enabled: boolean) => void
}

type WorkflowResult<Method extends keyof ToolSettingsWorkflowStore> = Promise<
  Awaited<ReturnType<ToolSettingsWorkflowStore[Method]>>
>

// Owns the app-owned tool servers that ride a session's MCP surface. Right now that is only the
// chemistry server; the store/effect split is here so the next one (figure, knowledge lookup) is an
// added method rather than a new workflow domain.
class ToolSettingsWorkflows {
  constructor(
    private readonly settings: ToolSettingsWorkflowStore,
    private readonly effects: ToolSettingsWorkflowEffects
  ) {}

  async setChemistryToolsEnabled(
    request: SetChemistryToolsEnabledRequest
  ): WorkflowResult<'setChemistryToolsEnabled'> {
    const snapshot = await this.settings.setChemistryToolsEnabled(request.enabled)
    this.effects.applyChemistryToolsSwitch(request.enabled)
    return snapshot
  }
}

export { ToolSettingsWorkflows }
export type { ToolSettingsWorkflowEffects, ToolSettingsWorkflowStore }
