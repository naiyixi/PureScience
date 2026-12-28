// Bridges the app's knowledge store and scientific connectors into the built-in PureBio-agent runtime.
//
// Two seams, both behind `extraTools` (see assemble.ts):
//
//  * Knowledge — the app's own knowledge MCP server (knowledge_search / knowledge_list_sources), the same
//    stdio server the other frameworks get from session-capability-owner. It talks to the local RPC
//    server with a per-turn capability token; the read-only pair is allowlisted so the agent can search
//    the project's indexed corpus without being handed corpus-mutating tools.
//
//  * Connectors — the 30+ scientific data connectors live in the main process behind ConnectorService,
//    not behind an MCP server. Handing every connector method to the model would put hundreds of tool
//    schemas in every request (and blow the context budget before the first question), so only
//    `discover_scientific_tools` is resident. A discovery call matches the connector catalog, mounts the
//    matched connectors' read-only tools into the live ToolRegistry (`connector_<connector>_<method>`)
//    and the turn loop — which reads `registry.list()` every step — offers them from the next step on.
//    State-creating connector tools (`persistsOnService`) are never mounted: discovery mounts what a
//    research turn reads, not what it changes on a remote service.
//
// Gate: `connector_*`, `knowledge_search`, `knowledge_list_sources` and `discover_scientific_tools` are
// mapped to the `read` capability in gate.ts. Connector calls themselves still pass through
// ConnectorService (approval cards, licence gate, rate limits, audit) — this module never calls a
// connector endpoint directly.

import { AgentRuntimeError } from '../agent-runtime/errors'
import type { ToolSpec } from '../agent-runtime/tool-registry'
import { CONNECTOR_CATALOG, type ConnectorMeta } from '../connectors/catalog'
import { getConnectorTools } from '../connectors/registry'
import type { ToolDescriptor } from '../connectors/types'
import { KNOWLEDGE_MCP_SERVER_ARG } from '../mcp-server-args'
import { openBuiltinStdioBridge, type BuiltinToolBridge } from './builtin-notebook-bridge'

// The two read-only knowledge tools. `knowledge_register_source`, `knowledge_remove_source` and
// `knowledge_render_wiki` mutate the corpus/store, so they stay off the bridge (a model that wants a
// new source registered asks the user, or the user adds it in the panel).
export const BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST: Readonly<Record<string, number>> = {
  knowledge_search: 90_000,
  knowledge_list_sources: 30_000
}

export type BuiltinKnowledgeBridgeOptions = {
  entryPath: string
  command?: string
  endpoint: string
  socketPath?: string
  token: string
  sessionId: string
  projectId: string
  env?: NodeJS.ProcessEnv
}

export const openBuiltinKnowledgeBridge = async (
  options: BuiltinKnowledgeBridgeOptions
): Promise<BuiltinToolBridge> =>
  openBuiltinStdioBridge({
    entryPath: options.entryPath,
    ...(options.command === undefined ? {} : { command: options.command }),
    argSuffix: KNOWLEDGE_MCP_SERVER_ARG,
    allowlist: BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST,
    concurrencySafeNames: Object.keys(BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST),
    reobtainableNames: Object.keys(BUILTIN_KNOWLEDGE_TOOL_ALLOWLIST),
    environment: {
      PURESCIENCE_KNOWLEDGE_RPC_ENDPOINT: options.endpoint,
      ...(options.socketPath ? { PURESCIENCE_KNOWLEDGE_RPC_SOCKET_PATH: options.socketPath } : {}),
      PURESCIENCE_KNOWLEDGE_RPC_TOKEN: options.token,
      PURESCIENCE_KNOWLEDGE_SESSION_ID: options.sessionId,
      PURESCIENCE_KNOWLEDGE_PROJECT_ID: options.projectId
    },
    ...(options.env === undefined ? {} : { env: options.env }),
    label: 'knowledge'
  })

export const DISCOVER_SCIENTIFIC_TOOLS_NAME = 'discover_scientific_tools'

// Prefix that names every dynamically mounted connector tool. gate.ts maps the prefix to `read`;
// connectorToolName builds `<prefix><connector>_<method>`.
export const SCIENTIFIC_CONNECTOR_TOOL_PREFIX = 'connector_'

// The three connectors the first real runs exercise (UniProt records live under `genes`, citation lookup
// under `pubmed`, compound records under `chembl`). Kept as data for tests and docs; nothing is mounted
// eagerly — they are reached through discover_scientific_tools like every other connector.
export const CORE_SCIENTIFIC_CONNECTORS = ['genes', 'pubmed', 'chembl'] as const

export const CATALOG_DOMAINS = [
  'genomics',
  'structures',
  'omics',
  'clinical',
  'literature',
  'tools'
] as const

export const connectorToolName = (connector: string, method: string): string =>
  `${SCIENTIFIC_CONNECTOR_TOOL_PREFIX}${connector}_${method}`

const MAX_CONNECTOR_RESULT_CHARS = 80_000

export type ConnectorToolRegistry = {
  has(name: string): boolean
  register(spec: ToolSpec): void
}

export type ScientificConnectorHubOptions = {
  // How a connector tool reaches ConnectorService.call. The composition root binds the turn's session
  // context so approval cards, rate limits and audit rows match a REPL host.mcp call.
  call: (connector: string, method: string, args: Record<string, unknown>) => Promise<unknown>
  // Catalog / descriptor overrides for tests; defaults are the app's real registry.
  catalog?: readonly ConnectorMeta[]
  toolsFor?: (connector: string) => readonly ToolDescriptor[]
}

export type ScientificConnectorHub = {
  // The always-resident discovery tool (`extraTools` entry).
  tools: ToolSpec[]
  // Set once the agent exists, so a discovery call can register into the live registry.
  bind: (registry: ConnectorToolRegistry) => void
  // Mounts the read-only tools of the named connectors into the bound registry; returns their names.
  mount: (connectorIds: readonly string[]) => string[]
}

const matchesQuery = (meta: ConnectorMeta, query: string): boolean => {
  const haystack = [
    meta.id,
    meta.displayName,
    meta.description,
    meta.useWhen ?? '',
    ...(meta.aliases ?? []),
    ...(meta.sources ?? [])
  ]
    .join(' ')
    .toLowerCase()
  return query
    .split(/\s+/)
    .filter((term) => term.length > 0)
    .every((term) => haystack.includes(term))
}

export const createScientificConnectorHub = (
  options: ScientificConnectorHubOptions
): ScientificConnectorHub => {
  const catalog = options.catalog ?? CONNECTOR_CATALOG
  const toolsFor = options.toolsFor ?? ((connector: string) => getConnectorTools(connector))
  const mountedNames = new Set<string>()
  let registry: ConnectorToolRegistry | undefined

  const specFor = (meta: ConnectorMeta, descriptor: ToolDescriptor): ToolSpec => {
    const schema = (descriptor.input ?? { type: 'object', properties: {} }) as Record<
      string,
      unknown
    >
    const required = descriptor.required ?? []
    return {
      name: connectorToolName(meta.id, descriptor.id),
      description: `${descriptor.description}\nArguments (JSON schema): ${JSON.stringify(schema)}`,
      // Mounted tools are read-only by construction: state-creating descriptors (persistsOnService) are
      // never mounted (see mount()). Two queries against UniProt/PubMed in one step may overlap.
      concurrencySafe: true,
      reobtainable: true,
      ...(required.length > 0 ? { requiredArguments: [...required] } : {}),
      parameters: schema,
      defaultTimeoutMs: 90_000,
      run: async (arguments_) => {
        try {
          const result = await options.call(meta.id, descriptor.id, arguments_)
          const text = typeof result === 'string' ? result : JSON.stringify(result)
          return {
            text:
              text.length > MAX_CONNECTOR_RESULT_CHARS
                ? `${text.slice(0, MAX_CONNECTOR_RESULT_CHARS)}\n…[${
                    text.length - MAX_CONNECTOR_RESULT_CHARS
                  } chars omitted]`
                : text
          }
        } catch (error) {
          throw new AgentRuntimeError('tool', `connector ${meta.id}.${descriptor.id} failed`, {
            detail: error instanceof Error ? error.message : String(error),
            cause: error
          })
        }
      }
    }
  }

  const mount = (connectorIds: readonly string[]): string[] => {
    const names: string[] = []
    for (const id of connectorIds) {
      const meta = catalog.find((entry) => entry.id === id)
      if (!meta) continue
      for (const descriptor of toolsFor(id)) {
        if (descriptor.persistsOnService === true) continue
        const name = connectorToolName(id, descriptor.id)
        if (!mountedNames.has(name)) {
          mountedNames.add(name)
          const spec = specFor(meta, descriptor)
          if (registry && !registry.has(spec.name)) registry.register(spec)
        }
        names.push(name)
      }
    }
    return names
  }

  const discover: ToolSpec = {
    name: DISCOVER_SCIENTIFIC_TOOLS_NAME,
    description:
      "Find the app's scientific data connectors (PubMed, UniProt via genes, ChEMBL, Ensembl, NCBI, " +
      'ClinicalTrials, Reactome, bioRxiv, CellxGene, structures, variants…) and make their tools callable ' +
      'in this session. Call this before answering a question that needs an external scientific database: ' +
      'matched connectors mount as `connector_<connector>_<method>` tools whose arguments follow the JSON ' +
      'schema printed here. Passing `connector` mounts that exact connector id; `query` searches by ' +
      'topic/name; `domain` narrows to one scientific area. Never call database endpoints with raw shell ' +
      "HTTP — these tools carry the app's approval, credentials, rate limits and policy.",
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'What you need, in words (e.g. "UniProt protein record", "PubMed citation lookup")'
        },
        domain: {
          type: 'string',
          enum: [...CATALOG_DOMAINS],
          description: 'Narrow the search to one scientific area.'
        },
        connector: {
          type: 'string',
          description: 'Exact connector id (e.g. "pubmed", "genes", "chembl") to mount.'
        }
      },
      additionalProperties: false
    },
    defaultTimeoutMs: 30_000,
    // Discovery only reads the connector catalog and registers tools; safe to overlap with other reads.
    concurrencySafe: true,
    reobtainable: true,
    run: async (arguments_) => {
      const connectorId =
        typeof arguments_.connector === 'string' ? arguments_.connector.trim() : ''
      const domain = typeof arguments_.domain === 'string' ? arguments_.domain : ''
      const query =
        typeof arguments_.query === 'string' ? arguments_.query.trim().toLowerCase() : ''

      const matches = connectorId
        ? catalog.filter((meta) => meta.id === connectorId)
        : catalog.filter(
            (meta) =>
              (domain === '' || meta.domain === domain) &&
              (query === '' || matchesQuery(meta, query))
          )

      if (connectorId !== '' && matches.length === 0) {
        return {
          text: `No scientific connector has id "${connectorId}". Known ids: ${catalog
            .map((meta) => meta.id)
            .sort()
            .join(', ')}`
        }
      }
      if (matches.length === 0) {
        return {
          text:
            'No scientific connector matched that query/domain. Retry with other words, or pass `connector` from this list: ' +
            catalog
              .map((meta) => meta.id)
              .sort()
              .join(', ')
        }
      }

      // Mount at most four connectors per discovery call: enough for a multi-database question without
      // turning one call into a hundred new tool schemas.
      const chosen = matches.slice(0, 4).map((meta) => meta.id)
      const mounted = mount(chosen)
      const lines = matches.slice(0, 8).map((meta) => {
        const tools = toolsFor(meta.id).filter((tool) => tool.persistsOnService !== true)
        const toolLines = tools
          .map((tool) => {
            const required = (tool.required ?? []).join(', ')
            const summary = tool.description.split('\n')[0].slice(0, 110)
            return `${connectorToolName(meta.id, tool.id)}${required ? `(${required})` : ''} — ${summary}`
          })
          .join('\n    ')
        return `- ${meta.id} — ${meta.displayName}${
          meta.domain ? ` [${meta.domain}]` : ''
        }: ${meta.description.slice(0, 220)}\n    ${toolLines}`
      })
      return {
        text:
          `Matched ${matches.length} connector(s); mounted now: ${mounted.join(', ') || '(none)'}.\n` +
          `Their tools are callable in this session as connector_<connector>_<method> with the arguments shown:\n` +
          `${lines.join('\n')}${
            matches.length > 8
              ? `\n…and ${matches.length - 8} more (narrow with query/domain).`
              : ''
          }`
      }
    }
  }

  return {
    tools: [discover],
    bind: (target) => {
      registry = target
    },
    mount
  }
}
