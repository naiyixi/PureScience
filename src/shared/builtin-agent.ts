// The built-in runtime preference, shared by main, preload and the renderer.
//
// One module so the switch, the stored value and the decision cannot disagree about what "on" means. The
// default is off: a runtime that takes over sessions because it was shipped is not a choice the user made.

export type BuiltinAgentPreference = {
  enabled: boolean
  // 0–100. Sessions are bucketed by a stable hash of their key, never by arrival order, so a conversation
  // keeps the runtime it started with across restarts.
  percent: number
}

export const DEFAULT_BUILTIN_AGENT: BuiltinAgentPreference = { enabled: false, percent: 100 }

export const clampBuiltinAgentPercent = (value: number): number =>
  Math.min(100, Math.max(0, Math.round(value)))

export const normalizeBuiltinAgent = (value: unknown): BuiltinAgentPreference => {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_BUILTIN_AGENT }
  const record = value as Record<string, unknown>
  const enabled =
    typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_BUILTIN_AGENT.enabled
  const percent =
    typeof record.percent === 'number' && Number.isFinite(record.percent)
      ? clampBuiltinAgentPercent(record.percent)
      : DEFAULT_BUILTIN_AGENT.percent
  return { enabled, percent }
}

export type SetBuiltinAgentRequest = { enabled: boolean; percent?: number }

export const readBuiltinAgentRequest = (value: unknown): SetBuiltinAgentRequest => {
  if (typeof value !== 'object' || value === null) {
    throw new Error('set-builtin-agent expects an object')
  }
  const record = value as Record<string, unknown>
  if (typeof record.enabled !== 'boolean') {
    throw new Error('set-builtin-agent expects `enabled` to be a boolean')
  }
  if (
    record.percent !== undefined &&
    (typeof record.percent !== 'number' || !Number.isFinite(record.percent))
  ) {
    throw new Error('set-builtin-agent expects `percent` to be a number between 0 and 100')
  }
  const percent =
    typeof record.percent === 'number' ? clampBuiltinAgentPercent(record.percent) : undefined
  return { enabled: record.enabled, ...(percent === undefined ? {} : { percent }) }
}

export const describeBuiltinAgent = (preference: BuiltinAgentPreference): string => {
  if (!preference.enabled) return 'PureBio-agent: off (sessions use the ACP backend)'
  if (preference.percent >= 100) return 'PureBio-agent: on for every session'
  if (preference.percent <= 0) return 'PureBio-agent: on, but 0% of sessions are routed to it'
  return `PureBio-agent: on for ${preference.percent}% of sessions`
}
