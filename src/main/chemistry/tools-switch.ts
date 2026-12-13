// The chemistry MCP server is opt-out, but the switch has to be readable from a synchronous path:
// a session's capability set is assembled synchronously when the runtime generation is created, long
// after the settings document was read. This keeps the last known value in memory so both sides agree
// without threading a promise through the capability builder.
//
// Default is "enabled" — the shipped behaviour. A settings row that has never been written therefore
// keeps chemistry on, which is what an upgrade from an older build must do.
let enabled = true

export const writeChemistryToolsSwitch = (value: boolean): void => {
  enabled = value
}

export const chemistryToolsEnabled = (): boolean => enabled
