import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPureBioAgent } from '../agent-runtime/assemble'
import { createScopedWorkspaceGate } from './builtin-runtime-routing'
import { CancellationToken } from '../agent-runtime/cancellation'
import type { ToolSpec } from '../agent-runtime/tool-registry'
import {
  BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST,
  DISCOVER_SCIENTIFIC_TOOLS_NAME,
  SCIENTIFIC_CONNECTOR_TOOL_PREFIX,
  createScientificConnectorHub
} from './builtin-capability-bridge'
import {
  BUILTIN_CHEMISTRY_TOOL_ALLOWLIST,
  BUILTIN_NOTEBOOK_TOOL_ALLOWLIST
} from './builtin-notebook-bridge'

const allowAll = { authorize: async () => ({ decision: 'allow' as const }) }

const stubTools = (allowlist: Readonly<Record<string, number>>): ToolSpec[] =>
  Object.keys(allowlist).map((name) => ({
    name,
    description: `stub ${name}`,
    run: async () => ({ text: `${name}: ok` })
  }))

describe('PureBio-agent capability bridge assembly', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-purebio-cap-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const build = (extraTools: ToolSpec[]): ReturnType<typeof createPureBioAgent> =>
    createPureBioAgent({
      root,
      provider: { baseUrl: 'https://vendor.example/v1', apiKey: 'test', model: 'test-model' },
      gate: allowAll,
      sandbox: { disabled: true },
      extraTools
    })

  const extraToolsFor = (hub: ReturnType<typeof createScientificConnectorHub>): ToolSpec[] => [
    ...stubTools(BUILTIN_NOTEBOOK_TOOL_ALLOWLIST),
    ...stubTools(BUILTIN_CHEMISTRY_TOOL_ALLOWLIST),
    ...stubTools(BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST),
    ...hub.tools
  ]

  it('adds exactly three resident tools on top of the pre-existing bridges', () => {
    const hub = createScientificConnectorHub({ call: async () => ({}) })
    expect(hub.tools.map((tool) => tool.name)).toEqual([DISCOVER_SCIENTIFIC_TOOLS_NAME])
    expect(Object.keys(BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST)).toHaveLength(2)
  })

  it('first turn carries discovery + knowledge reads, no connector tool schemas', () => {
    const hub = createScientificConnectorHub({ call: async () => ({}) })
    const agent = build(extraToolsFor(hub))
    hub.bind(agent.registry)

    const names = agent.registry.list().map((tool) => tool.name)
    expect(names).toContain('knowledge_search')
    expect(names).toContain('knowledge_list_sources')
    expect(names).toContain(DISCOVER_SCIENTIFIC_TOOLS_NAME)
    expect(names.some((name) => name.startsWith(SCIENTIFIC_CONNECTOR_TOOL_PREFIX))).toBe(false)
    // H5 (2027-01-02): 8 built-in file/shell tools (no `verify` — this workspace declared no check
    // command) + 7 notebook + 3 chemistry + 2 knowledge + 1 discovery = 21. Production adds fetch (1) and
    // the two plan tools (2) → 24 (and one more when `.purescience/verify.json` declares a check command).
    expect(names).toHaveLength(21)
    expect(names).not.toContain('notebook_bind_runtime')
    expect(names).not.toContain('notebook_switch_runtime')
    expect(names).not.toContain('list_notebook_runtimes')
  })

  it('discovery mounts a connector into the live registry and the mounted tool runs through the gate', async () => {
    const calls: string[] = []
    const hub = createScientificConnectorHub({
      call: async (connector, method) => {
        calls.push(`${connector}.${method}`)
        return { ok: true, pmid: '12345678' }
      }
    })
    const agent = build(extraToolsFor(hub))
    hub.bind(agent.registry)
    const token = new CancellationToken()

    const discovered = await agent.registry.dispatch(
      {
        id: 'd1',
        name: DISCOVER_SCIENTIFIC_TOOLS_NAME,
        arguments: { connector: 'pubmed' }
      },
      { token, turn: 1 }
    )
    expect(discovered.ok).toBe(true)
    expect(agent.registry.has('connector_pubmed_lookup_article_by_citation')).toBe(true)

    const afterDiscovery = agent.registry.list().map((tool) => tool.name)
    expect(afterDiscovery).toContain('connector_pubmed_lookup_article_by_citation')

    const call = await agent.registry.dispatch(
      {
        id: 'c1',
        name: 'connector_pubmed_lookup_article_by_citation',
        arguments: {
          citations: [{ journal: 'Science', year: 1987, volume: '235', first_page: '182' }]
        }
      },
      { token, turn: 1 }
    )
    expect(call.ok).toBe(true)
    expect(JSON.parse(call.text)).toEqual({ ok: true, pmid: '12345678' })
    expect(calls).toEqual(['pubmed.lookup_article_by_citation'])
  })

  it('authorizes and runs discovered connector tools through the production scoped gate', async () => {
    // The gate production builds is createScopedWorkspaceGate, not an allow-all stub: a connector tool
    // mounted by discovery has to pass it (81 hard failures + 52 downstream before the prefix rule was
    // read through capabilityForTool, 2027-01-02). The two connectors named in the plan — pubmed search
    // and PDB structures — both go through the real gate and the real hub.
    const calls: string[] = []
    const hub = createScientificConnectorHub({
      call: async (connector, method) => {
        calls.push(`${connector}.${method}`)
        return { ok: true }
      }
    })
    const agent = createPureBioAgent({
      root,
      provider: { baseUrl: 'https://vendor.example/v1', apiKey: 'test', model: 'test-model' },
      gate: createScopedWorkspaceGate(root, { tier: 'full-access' }),
      sandbox: { disabled: true },
      extraTools: extraToolsFor(hub)
    })
    hub.bind(agent.registry)
    const token = new CancellationToken()

    for (const connector of ['pubmed', 'structures']) {
      const discovered = await agent.registry.dispatch(
        {
          id: `discover-${connector}`,
          name: DISCOVER_SCIENTIFIC_TOOLS_NAME,
          arguments: { connector }
        },
        { token, turn: 1 }
      )
      expect(discovered.ok).toBe(true)
    }
    expect(agent.registry.has('connector_pubmed_search_articles')).toBe(true)
    expect(agent.registry.has('connector_structures_pdb_get_structures')).toBe(true)

    const search = await agent.registry.dispatch(
      {
        id: 'c-pubmed',
        name: 'connector_pubmed_search_articles',
        arguments: { query: 'EGFR inhibitor', max_results: 5 }
      },
      { token, turn: 1 }
    )
    expect(search.ok).toBe(true)

    const pdb = await agent.registry.dispatch(
      {
        id: 'c-pdb',
        name: 'connector_structures_pdb_get_structures',
        arguments: { pdb_ids: ['4HJO'] }
      },
      { token, turn: 1 }
    )
    expect(pdb.ok).toBe(true)
    expect(calls).toEqual(['pubmed.search_articles', 'structures.pdb_get_structures'])
  })

  it('production-shaped assembly (fetch + plan) is exactly 24 tools on the first turn', () => {
    const hub = createScientificConnectorHub({ call: async () => ({}) })
    const plan = {
      propose: async () => ({ text: 'ok', approval: 'approved' as const }),
      decide: async () => ({ text: 'ok', approval: 'approved' as const }),
      updateStep: async () => ({ text: 'ok', approval: 'approved' as const })
    }
    const fetchUrl = async (
      url: string
    ): Promise<{
      url: string
      status: number
      contentType: string
      bytes: number
      text: string
    }> => ({
      url,
      status: 200,
      contentType: 'text/plain',
      bytes: 0,
      text: ''
    })
    const agent = createPureBioAgent({
      root,
      provider: { baseUrl: 'https://vendor.example/v1', apiKey: 'test', model: 'test-model' },
      gate: allowAll,
      sandbox: { disabled: true },
      fetchUrl,
      plan,
      extraTools: extraToolsFor(hub)
    })
    hub.bind(agent.registry)
    const names = agent.registry.list().map((tool) => tool.name)
    expect(names).toHaveLength(24)
    expect(names).toContain('fetch')
    expect(names).toContain('generate_plan')
    expect(names).toContain('update_step_status')
    expect(names).toContain('notebook_execute')
    expect(names).not.toContain('generate_image')
  })
})
