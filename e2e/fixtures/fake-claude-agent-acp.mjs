// The app launches Claude Code's ACP server from the packaged module
// `@agentclientprotocol/claude-agent-acp/dist/index.js` — a JS entry run by Electron-as-Node, not a PATH
// binary and not an app-managed pair. A certification spec (PURESCIENCE_E2E_FAKE_CLAUDE=1) points the
// app's E2E entry seam (PURESCIENCE_E2E_CLAUDE_AGENT_ACP_ENTRY) at this file instead. It only marks
// the shared ACP fixture's role and imports it, so initialize / session/new / prompt travel the same
// protocol code path the real adapter is driven through.
process.env.PURESCIENCE_E2E_FAKE_AGENT_ROLE = 'claude-code'
await import('./fake-opencode.mjs')
