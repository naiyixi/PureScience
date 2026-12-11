// Process-argv flags that switch the main entry into a Node stdio MCP server mode instead of the
// Electron UI. Kept in their own dependency-free module so index.ts can detect the mode from argv
// WITHOUT statically importing the MCP server modules (and their heavy SDK graph) — those are imported
// lazily, only once the flag matches, so the UI path acquires the single-instance lock before any
// backend module loads.
export const ARTIFACT_MCP_SERVER_ARG = '--purescience-artifact-mcp'
export const NOTEBOOK_MCP_SERVER_ARG = '--purescience-notebook-mcp'
export const REVIEWER_MCP_PROXY_ARG = '--purescience-reviewer-mcp-proxy'
export const SKILL_IMPORT_MCP_SERVER_ARG = '--purescience-skill-import-mcp'
export const PLAN_MCP_SERVER_ARG = '--purescience-plan-mcp'
export const MEMORY_MCP_SERVER_ARG = '--purescience-memory-mcp'
export const CONTEXT_SUMMARY_MCP_SERVER_ARG = '--purescience-context-summary-mcp'
export const ROUTINE_MCP_SERVER_ARG = '--purescience-routine-mcp'
export const GOAL_MCP_SERVER_ARG = '--purescience-goal-mcp'
export const ENDPOINT_MCP_SERVER_ARG = '--purescience-endpoint-mcp'
export const ANNOTATION_MCP_SERVER_ARG = '--purescience-annotation-mcp'
export const PDF_MCP_SERVER_ARG = '--purescience-pdf-mcp'
export const KNOWLEDGE_MCP_SERVER_ARG = '--purescience-knowledge-mcp'
export const FIGURE_MCP_SERVER_ARG = '--purescience-figure-mcp'
export const HOST_QUERY_MCP_SERVER_ARG = '--purescience-host-query-mcp'
// Chemistry needs only a Python interpreter with RDKit, no app state, so outside clients can spawn it too.
export const CHEMISTRY_MCP_SERVER_ARG = '--purescience-chemistry-mcp'
// The one server meant for OUTSIDE clients (Claude Desktop, Cursor, scripts): public indexes only, no app state.
export const LITERATURE_MCP_SERVER_ARG = '--purescience-literature-mcp'
// Decks are a pure function of an outline, so this one also runs without the app.
export const PPTX_MCP_SERVER_ARG = '--purescience-pptx-mcp'
