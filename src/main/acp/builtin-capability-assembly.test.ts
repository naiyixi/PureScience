import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPureBioAgent } from '../agent-runtime/assemble'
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
    // 9 built-in file/shell tools + 10 notebook + 3 chemistry + 2 knowledge + 1 discovery. The plan's
    // guideline is ≤ 25; this bare assembly is exactly 25 (the production composition adds fetch and the
    // two plan tools, measured 28 — recorded in docs/evidence/2026-12-28-pb1-capability-bridge.md).
    expect(names).toHaveLength(25)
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
})
