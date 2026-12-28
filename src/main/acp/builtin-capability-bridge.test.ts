import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolGate } from '../agent-runtime/tool-registry'
import type { ToolResult } from '../agent-runtime/types'

vi.mock('./builtin-notebook-bridge', () => ({
  openBuiltinStdioBridge: vi.fn(async () => ({
    tools: [],
    toolNames: [],
    close: async () => {}
  }))
}))

const { openBuiltinStdioBridge } = await import('./builtin-notebook-bridge')
const {
  BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST,
  DISCOVER_SCIENTIFIC_TOOLS_NAME,
  SCIENTIFIC_CONNECTOR_TOOL_PREFIX,
  connectorToolName,
  createScientificConnectorHub,
  openBuiltinKnowledgeBridge
} = await import('./builtin-capability-bridge')
const { capabilityForTool } = await import('../agent-runtime/gate')
const { ToolRegistry } = await import('../agent-runtime/tool-registry')
const { CancellationToken } = await import('../agent-runtime/cancellation')

const allowAllGate: ToolGate = { authorize: async () => ({ decision: 'allow' }) }

const bridged = (): Record<string, unknown> =>
  (openBuiltinStdioBridge as unknown as { mock: { calls: unknown[][] } }).mock.calls
    .map((call) => call[0])
    .find((value) => (value as { argSuffix?: string }).argSuffix !== undefined) as Record<
    string,
    unknown
  >

describe('builtin knowledge bridge', () => {
  it('allowlists only the two read-only knowledge tools', () => {
    expect(Object.keys(BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST).sort()).toEqual([
      'knowledge_list_sources',
      'knowledge_search'
    ])
  })

  it('spawns the knowledge MCP server with the session RPC capability', async () => {
    const mock = openBuiltinStdioBridge as unknown as { mockClear: () => void }
    mock.mockClear()
    await openBuiltinKnowledgeBridge({
      entryPath: '/app/main.js',
      endpoint: 'http://127.0.0.1:4567/rpc',
      socketPath: '/tmp/rpc.sock',
      token: 'tok-1',
      sessionId: 'session-9',
      projectId: 'project-9'
    })
    const options = bridged()
    expect(options.argSuffix).toBe('--purescience-knowledge-mcp')
    expect(options.label).toBe('knowledge')
    expect(options.allowlist).toEqual(BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST)
    expect(options.environment).toEqual({
      PURESCIENCE_KNOWLEDGE_RPC_ENDPOINT: 'http://127.0.0.1:4567/rpc',
      PURESCIENCE_KNOWLEDGE_RPC_SOCKET_PATH: '/tmp/rpc.sock',
      PURESCIENCE_KNOWLEDGE_RPC_TOKEN: 'tok-1',
      PURESCIENCE_KNOWLEDGE_SESSION_ID: 'session-9',
      PURESCIENCE_KNOWLEDGE_PROJECT_ID: 'project-9'
    })
  })
})

describe('scientific connector discovery hub', () => {
  let registry: InstanceType<typeof ToolRegistry>
  const calls: Array<{ connector: string; method: string; args: Record<string, unknown> }> = []

  beforeEach(() => {
    calls.length = 0
    registry = new ToolRegistry(allowAllGate)
  })

  const dispatch = (name: string, args: Record<string, unknown>): Promise<ToolResult> =>
    registry.dispatch(
      { id: 'call-1', name, arguments: args },
      { token: new CancellationToken(), turn: 1 }
    )

  it('starts with one resident discovery tool and nothing else', () => {
    const hub = createScientificConnectorHub({
      call: async () => ({})
    })
    expect(hub.tools.map((tool) => tool.name)).toEqual([DISCOVER_SCIENTIFIC_TOOLS_NAME])
    expect(hub.tools).toHaveLength(1)
  })

  it('mounts UniProt (genes), PubMed and ChEMBL tools through discovery and calls them', async () => {
    const hub = createScientificConnectorHub({
      call: async (connector, method, args) => {
        calls.push({ connector, method, args })
        return { connector, method, echoed: args }
      }
    })
    hub.bind(registry)
    for (const tool of hub.tools) registry.register(tool)

    const uniprot = await dispatch(DISCOVER_SCIENTIFIC_TOOLS_NAME, { query: 'uniprot' })
    expect(uniprot.ok).toBe(true)
    expect(uniprot.text).toContain('genes')
    expect(registry.has(connectorToolName('genes', 'get_uniprot_entries'))).toBe(true)

    const pubmed = await dispatch(DISCOVER_SCIENTIFIC_TOOLS_NAME, { connector: 'pubmed' })
    expect(pubmed.text).toContain('connector_pubmed_lookup_article_by_citation')
    expect(registry.has('connector_pubmed_lookup_article_by_citation')).toBe(true)

    const chembl = await dispatch(DISCOVER_SCIENTIFIC_TOOLS_NAME, { connector: 'chembl' })
    expect(chembl.text).toContain('connector_chembl_')
    expect(hub.mount(['chembl']).length).toBeGreaterThan(0)

    const uniCall = await dispatch('connector_genes_get_uniprot_entries', {
      accessions: ['P00573']
    })
    expect(uniCall.ok).toBe(true)
    expect(JSON.parse(uniCall.text)).toEqual({
      connector: 'genes',
      method: 'get_uniprot_entries',
      echoed: { accessions: ['P00573'] }
    })

    await dispatch('connector_pubmed_lookup_article_by_citation', {
      citations: [{ journal: 'Science', year: 1987, volume: '235', first_page: '182' }]
    })
    const chemblNames = hub.mount(['chembl'])
    await dispatch(chemblNames[0], {})
    expect(calls.map((call) => `${call.connector}.${call.method}`)).toContain(
      'genes.get_uniprot_entries'
    )
    expect(calls.map((call) => `${call.connector}.${call.method}`)).toContain(
      'pubmed.lookup_article_by_citation'
    )
  })

  it('every mounted tool carries the connector_ prefix so the gate maps it to read', async () => {
    const hub = createScientificConnectorHub({ call: async () => ({}) })
    hub.bind(registry)
    const names = hub.mount(['pubmed', 'chembl'])
    expect(names.length).toBeGreaterThan(0)
    expect(names.every((name) => name.startsWith(SCIENTIFIC_CONNECTOR_TOOL_PREFIX))).toBe(true)
    for (const name of names) expect(capabilityForTool(name)).toBe('read')
    expect(capabilityForTool('knowledge_search')).toBe('read')
    expect(capabilityForTool('knowledge_list_sources')).toBe('read')
    expect(capabilityForTool(DISCOVER_SCIENTIFIC_TOOLS_NAME)).toBe('read')
    expect(capabilityForTool('something_else')).toBeUndefined()
  })

  it('never mounts state-creating connector tools', () => {
    const hub = createScientificConnectorHub({
      call: async () => ({}),
      catalog: [
        {
          id: 'demo',
          displayName: 'Demo',
          description: 'demo connector',
          useWhen: 'demo',
          sources: [],
          requiresNcbi: false,
          domain: 'tools'
        }
      ] as never,
      toolsFor: () =>
        [
          { id: 'read_it', connector: 'demo', description: 'reads', input: { type: 'object' } },
          {
            id: 'write_it',
            connector: 'demo',
            description: 'creates state',
            input: { type: 'object' },
            persistsOnService: true
          }
        ] as never
    })
    hub.bind(registry)
    const names = hub.mount(['demo'])
    expect(names).toEqual(['connector_demo_read_it'])
    expect(registry.has('connector_demo_write_it')).toBe(false)
  })

  it('names the known connectors when a discovery query matches nothing', async () => {
    const hub = createScientificConnectorHub({ call: async () => ({}) })
    hub.bind(registry)
    for (const tool of hub.tools) registry.register(tool)
    const result = await dispatch(DISCOVER_SCIENTIFIC_TOOLS_NAME, { query: 'zzzznomatchzzzz' })
    expect(result.ok).toBe(true)
    expect(result.text).toContain('pubmed')
  })
})
