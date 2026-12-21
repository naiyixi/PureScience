// A stdio MCP server shaped like the app's notebook MCP server, for builtin-notebook-bridge tests.
// It speaks the real protocol through the SDK's StdioServerTransport; only the tool bodies are fake.
// Run from the repo so `@modelcontextprotocol/sdk` resolves out of node_modules.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const TOOLS = [
  {
    name: 'notebook_execute',
    description: 'Execute one Python cell in the persistent notebook kernel.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string' }, cellId: { type: 'string' } },
      required: ['code']
    }
  },
  {
    name: 'notebook_state',
    description: 'Read notebook cells and outputs.',
    inputSchema: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'bash_execute',
    description: 'Not allowlisted for the built-in bridge.',
    inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: [] }
  }
]

const server = new Server(
  { name: 'fake-notebook-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } }
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params
  const record = (args ?? {})
  if (name === 'notebook_execute') {
    const code = String(record.code ?? '')
    if (code.includes('raise_error')) {
      return { isError: true, content: [{ type: 'text', text: 'NameError: name "x" is not defined' }] }
    }
    return {
      content: [
        { type: 'text', text: JSON.stringify({ stdout: '2\n', result: '2', code }) },
        { type: 'image', mimeType: 'image/png', data: 'A'.repeat(2048) }
      ]
    }
  }
  if (name === 'notebook_state') {
    return { content: [{ type: 'text', text: 'cells=1' }] }
  }
  return { isError: true, content: [{ type: 'text', text: `unexpected tool ${String(name)}` }] }
})

await server.connect(new StdioServerTransport())
