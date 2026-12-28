// Benchmark bridge (PB-6): exposes the app's real read-only connector hub and the real local knowledge
// module to the standalone benchmark runner (which loads this file through esbuild as a CJS bundle and
// hands `extraTools` to the built PureBio-agent runtime bundle).
//
// Nothing here re-implements retrieval: connectors go through ParserEngine + the same descriptors the
// app mounts, and knowledge goes through the same createKnowledgeModule the app uses. The only thing
// this file adds is the boundary the app's Electron composition would otherwise provide.

import {
  DISCOVER_SCIENTIFIC_TOOLS_NAME,
  createScientificConnectorHub
} from '../../src/main/acp/builtin-capability-bridge'
import { getDescriptor } from '../../src/main/connectors/registry'
import { ParserEngine } from '../../src/main/connectors/engine'
import { createKnowledgeModule } from '../../src/main/knowledge/knowledge-module'
import type { ToolSpec } from '../../src/main/agent-runtime/tool-registry'

export { createKnowledgeModule } from '../../src/main/knowledge/knowledge-module'

export type BenchBridgeOptions = {
  // Root of a knowledge store already populated by scripts/benchmark/build-knowledge-corpus.mjs.
  knowledgeRoot?: string
  // Connector ids to mount up-front; default: every read-only connector the app registers.
  connectorIds?: readonly string[]
}

export type BenchBridge = {
  extraTools: ToolSpec[]
  mountedConnectors: string[]
  mountedToolNames: string[]
}

// The read-only connectors a scientific answer most often needs (also the default the runner mounts when
// a question does not override `connectors`).
const DEFAULT_CONNECTORS = ['genes', 'pubmed', 'literature', 'chembl', 'clinical', 'variants']

export const createBenchBridge = (options: BenchBridgeOptions = {}): BenchBridge => {
  const extraTools: ToolSpec[] = []
  const mountedToolNames = new Set<string>()
  let mountedConnectors: string[] = []
  // Connectors are optional per question: an honesty probe (missing params, refusal) should not carry 60
  // unrelated tool schemas it will never call. `undefined` mounts the default read-only set; `[]` mounts none.
  const requestedConnectors = options.connectorIds ?? DEFAULT_CONNECTORS
  if (requestedConnectors.length > 0) {
    const engine = new ParserEngine()
    const hub = createScientificConnectorHub({
      call: async (connector, method, args) => {
        const descriptor = getDescriptor(connector, method)
        if (!descriptor) throw new Error(`unknown connector tool ${connector}.${method}`)
        // Empty credentials: the connectors mounted for the benchmark are the unauthenticated public APIs
        // (UniProt, PubMed, Europe PMC, OpenAlex, Ensembl, ChEMBL, ClinicalTrials, Reactome...). A connector
        // that needs a key fails through the same path the app uses and the failure text says why.
        return await engine.call(descriptor, args, {})
      }
    })
    const stubRegistry = {
      has: (name: string) => mountedToolNames.has(name),
      register: (spec: ToolSpec) => {
        mountedToolNames.add(spec.name)
        extraTools.push(spec)
      }
    }
    // `bind` expects a ToolRegistry-shaped object; the minimal shape above is all mount() touches. The
    // discovery tool is dropped: every connector this question needs is already mounted below, so a
    // discovery call would only add turns (and its live-registry mount would target the stub, not the agent).
    hub.bind(stubRegistry as unknown as Parameters<typeof hub.bind>[0])
    for (const spec of hub.tools)
      if (spec.name !== DISCOVER_SCIENTIFIC_TOOLS_NAME) extraTools.push(spec)
    mountedConnectors = [...requestedConnectors]
    hub.mount(mountedConnectors)
  }

  if (options.knowledgeRoot !== undefined && options.knowledgeRoot !== '') {
    const knowledge = createKnowledgeModule({
      root: options.knowledgeRoot,
      roots: [options.knowledgeRoot]
    })
    extraTools.push(
      {
        name: 'knowledge_list_sources',
        description:
          'List the local knowledge index sources (id, label, kind). Read-only; the index is a local set ' +
          'of documents the user registered.',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        concurrencySafe: true,
        reobtainable: true,
        run: async () => {
          const sources = await knowledge.list()
          if (sources.length === 0) return 'the local knowledge index has no sources'
          return sources
            .map((source) => `${source.id} | ${source.label} | ${source.kind}`)
            .join('\n')
        }
      },
      {
        name: 'knowledge_search',
        description:
          'Full-text search the local knowledge index. Returns citation hits (source id, label, line ' +
          'range) with excerpts. Read-only.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search text' },
            limit: { type: 'number', description: 'Maximum hits (default 8)' }
          },
          required: ['query'],
          additionalProperties: true
        },
        concurrencySafe: true,
        reobtainable: true,
        run: async (arguments_) => {
          const query = typeof arguments_.query === 'string' ? arguments_.query : ''
          const limit =
            typeof arguments_.limit === 'number' && Number.isFinite(arguments_.limit)
              ? Math.min(Math.max(1, Math.trunc(arguments_.limit)), 20)
              : 8
          const response = await knowledge.search(query, limit)
          const text = JSON.stringify(response)
          return text.length > 24_000 ? `${text.slice(0, 24_000)}\n…[truncated]` : text
        }
      }
    )
  }

  return { extraTools, mountedConnectors, mountedToolNames: [...mountedToolNames] }
}
