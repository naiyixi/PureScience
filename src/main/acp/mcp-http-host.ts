import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

import type { McpServer as ModelContextProtocolServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'

import { createArtifactMcpServer, type ArtifactMcpEnvironment } from '../artifacts/mcp-server'
import { createChemistryMcpServer } from '../chemistry/mcp-server'
import { ArtifactRepository } from '../artifacts/repository'
import { createNotebookMcpServer, type NotebookMcpEnvironment } from '../notebook/mcp-server'
import {
  callCapabilityPreflightRpc,
  callGitHubSkillImportRpc,
  callSkillCreateRpc,
  callSkillImportRpc,
  createSkillImportMcpServer,
  type SkillImportMcpEnvironment
} from '../skills/mcp-server'
import { evaluateSkillDescription } from '../skills/skill-eval-service'
import {
  createPlanMcpServerForEnvironment,
  type PlanMcpEnvironment
} from '../session-plan/plan-mcp-server'
import {
  createHostQueryMcpServerForEnvironment,
  type HostQueryMcpEnvironment
} from '../settings/host-query-mcp-server'
import {
  createMemoryMcpServerForEnvironment,
  type MemoryMcpEnvironment
} from '../settings/memory-mcp-server'
import {
  createContextSummaryMcpServerForEnvironment,
  type ContextSummaryMcpEnvironment
} from '../settings/context-summary-mcp-server'
import {
  createRoutineMcpServerForEnvironment,
  type RoutineMcpEnvironment
} from '../settings/routine-mcp-server'
import {
  createGoalMcpServerForEnvironment,
  type GoalMcpEnvironment
} from '../goals/goal-mcp-server'
import {
  createEndpointMcpServerForEnvironment,
  type EndpointMcpEnvironment
} from '../settings/endpoint-mcp-server'
import {
  createAnnotationMcpServerForEnvironment,
  type AnnotationMcpEnvironment
} from '../settings/annotation-mcp-server'
import {
  createPdfMcpServerForEnvironment,
  type PdfMcpEnvironment
} from '../settings/pdf-mcp-server'
import {
  createKnowledgeMcpServerForEnvironment,
  type KnowledgeMcpEnvironment
} from '../knowledge/knowledge-mcp-server'
import {
  createFigureMcpServerForEnvironment,
  type FigureMcpEnvironment
} from '../settings/figure-mcp-server'
import { createLogger } from '../logger'

const log = createLogger('mcp-http-host')

type HostConnection = {
  endpoint: string
  token: string
}

// The MCP server kinds this host serves; each maps to a factory + a per-session environment.
const SERVER_KINDS = [
  'artifact',
  'notebook',
  'skill-import',
  'plan',
  'query',
  'memory',
  'context-summary',
  'routine',
  'goal',
  'endpoint',
  'annotation',
  'pdf',
  'knowledge',
  'figure',
  'chemistry'
] as const
type ServerKind = (typeof SERVER_KINDS)[number]

const isServerKind = (value: string): value is ServerKind =>
  (SERVER_KINDS as readonly string[]).includes(value)

// Chemistry is hosted in-process over HTTP as well: the only thing it needs per session is the interpreter
// that carries RDKit, so the "environment" is a path.
export type ChemistryMcpEnvironment = { pythonPath?: string }

// The per-session environment registered for each kind, used to build a fresh MCP server per request.
type SessionEntry = {
  artifact?: ArtifactMcpEnvironment
  notebook?: NotebookMcpEnvironment
  skillImport?: SkillImportMcpEnvironment
  plan?: PlanMcpEnvironment
  query?: HostQueryMcpEnvironment
  memory?: MemoryMcpEnvironment
  contextSummary?: ContextSummaryMcpEnvironment
  routine?: RoutineMcpEnvironment
  goal?: GoalMcpEnvironment
  endpoint?: EndpointMcpEnvironment
  annotation?: AnnotationMcpEnvironment
  pdf?: PdfMcpEnvironment
  knowledge?: KnowledgeMcpEnvironment
  figure?: FigureMcpEnvironment
  // Chemistry needs no RPC back into the app: the environment is just which interpreter carries RDKit.
  chemistry?: ChemistryMcpEnvironment
}

// Reads and JSON-parses a POST body so it can be handed to the transport as a pre-parsed payload.
const readJsonBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []

  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }

  if (chunks.length === 0) return undefined

  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

const writeJson = (response: ServerResponse, statusCode: number, payload: unknown): void => {
  response.writeHead(statusCode, { 'content-type': 'application/json' })
  response.end(`${JSON.stringify(payload)}\n`)
}

// Hosts the app's session-scoped MCP servers over a local, token-authenticated HTTP endpoint, for
// agent frameworks that only accept http/sse MCP. The runtime registers
// each session's per-kind environment and passes the agent an http McpServer config pointing here;
// requests are routed by `/mcp/<kind>/<sessionId>`. Stateless: a fresh MCP server + transport is built
// per request from the registered environment, mirroring the one-server-per-spawn stdio model.
class AgentMcpHttpHost {
  private readonly token: string
  private readonly host: string
  private server: Server | undefined
  private startPromise: Promise<HostConnection> | undefined
  private endpoint: string | undefined
  private readonly sessions = new Map<string, SessionEntry>()

  constructor(options: { token?: string; host?: string } = {}) {
    this.token = options.token ?? randomUUID()
    this.host = options.host ?? '127.0.0.1'
  }

  // Starts the HTTP server once on an ephemeral port and returns its connection details.
  async ensureStarted(): Promise<HostConnection> {
    if (this.startPromise) {
      return this.startPromise
    }

    const server = createServer((request, response) => {
      void this.handleRequest(request, response)
    })
    this.server = server
    this.startPromise = new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, this.host, () => {
        const address = server.address()

        if (typeof address !== 'object' || address === null) {
          reject(new Error('MCP HTTP host did not return a TCP address.'))
          return
        }

        this.endpoint = `http://${address.address}:${address.port}`
        resolve({ endpoint: this.endpoint, token: this.token })
      })
    })

    return this.startPromise
  }

  async close(): Promise<void> {
    const server = this.server

    this.server = undefined
    this.startPromise = undefined
    this.endpoint = undefined
    this.sessions.clear()

    if (!server) return

    const closing = new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
    server.closeAllConnections()
    await closing
  }

  // Registers (or replaces) the artifact environment for one routing id; re-registration on resume
  // simply overwrites, mirroring the stdio path which respawns with fresh env each connect.
  registerArtifact(routingId: string, environment: ArtifactMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.artifact = environment
    this.sessions.set(routingId, entry)
  }

  registerNotebook(routingId: string, environment: NotebookMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.notebook = environment
    this.sessions.set(routingId, entry)
  }

  registerSkillImport(routingId: string, environment: SkillImportMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.skillImport = environment
    this.sessions.set(routingId, entry)
  }

  registerPlan(routingId: string, environment: PlanMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.plan = environment
    this.sessions.set(routingId, entry)
  }

  registerQuery(routingId: string, environment: HostQueryMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.query = environment
    this.sessions.set(routingId, entry)
  }

  registerMemory(routingId: string, environment: MemoryMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.memory = environment
    this.sessions.set(routingId, entry)
  }

  registerContextSummary(routingId: string, environment: ContextSummaryMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.contextSummary = environment
    this.sessions.set(routingId, entry)
  }

  registerRoutine(routingId: string, environment: RoutineMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.routine = environment
    this.sessions.set(routingId, entry)
  }

  registerGoal(routingId: string, environment: GoalMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.goal = environment
    this.sessions.set(routingId, entry)
  }

  registerEndpoint(routingId: string, environment: EndpointMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.endpoint = environment
    this.sessions.set(routingId, entry)
  }

  registerAnnotation(routingId: string, environment: AnnotationMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.annotation = environment
    this.sessions.set(routingId, entry)
  }

  registerPdf(routingId: string, environment: PdfMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.pdf = environment
    this.sessions.set(routingId, entry)
  }

  registerKnowledge(routingId: string, environment: KnowledgeMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.knowledge = environment
    this.sessions.set(routingId, entry)
  }

  registerFigure(routingId: string, environment: FigureMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.figure = environment
    this.sessions.set(routingId, entry)
  }

  registerChemistry(routingId: string, environment: ChemistryMcpEnvironment): void {
    const entry = this.sessions.get(routingId) ?? {}
    entry.chemistry = environment
    this.sessions.set(routingId, entry)
  }

  // Drops a routing id's registered environments once its session is gone.
  unregister(routingId: string): void {
    this.sessions.delete(routingId)
  }

  // Drops every registered environment (e.g. on runtime disconnect); the server keeps running for reuse.
  clear(): void {
    this.sessions.clear()
  }

  // Builds the per-session MCP endpoint URL the agent connects to for one kind.
  urlFor(kind: ServerKind, routingId: string): string {
    if (!this.endpoint) {
      throw new Error('MCP HTTP host is not started.')
    }

    return `${this.endpoint}/mcp/${kind}/${encodeURIComponent(routingId)}`
  }

  // Constructs a fresh MCP server for one request from the registered environment, or undefined when
  // the routing id / kind was never registered.
  private buildServer(kind: ServerKind, routingId: string): ModelContextProtocolServer | undefined {
    const entry = this.sessions.get(routingId)

    if (!entry) return undefined

    if (kind === 'artifact') {
      if (!entry.artifact) return undefined

      return createArtifactMcpServer(
        new ArtifactRepository(entry.artifact.storageRoot),
        entry.artifact
      )
    }

    if (kind === 'notebook') {
      if (!entry.notebook) return undefined

      return createNotebookMcpServer(entry.notebook)
    }

    if (kind === 'plan') {
      if (!entry.plan) return undefined
      return createPlanMcpServerForEnvironment(entry.plan)
    }

    if (kind === 'query') {
      if (!entry.query) return undefined
      return createHostQueryMcpServerForEnvironment(entry.query)
    }

    if (kind === 'memory') {
      if (!entry.memory) return undefined
      return createMemoryMcpServerForEnvironment(entry.memory)
    }

    if (kind === 'context-summary') {
      if (!entry.contextSummary) return undefined
      return createContextSummaryMcpServerForEnvironment(entry.contextSummary)
    }

    if (kind === 'routine') {
      if (!entry.routine) return undefined
      return createRoutineMcpServerForEnvironment(entry.routine)
    }

    if (kind === 'goal') {
      if (!entry.goal) return undefined
      return createGoalMcpServerForEnvironment(entry.goal)
    }

    if (kind === 'endpoint') {
      if (!entry.endpoint) return undefined
      return createEndpointMcpServerForEnvironment(entry.endpoint)
    }

    if (kind === 'annotation') {
      if (!entry.annotation) return undefined
      return createAnnotationMcpServerForEnvironment(entry.annotation)
    }

    if (kind === 'pdf') {
      if (!entry.pdf) return undefined
      return createPdfMcpServerForEnvironment(entry.pdf)
    }

    if (kind === 'knowledge') {
      if (!entry.knowledge) return undefined
      return createKnowledgeMcpServerForEnvironment(entry.knowledge)
    }

    if (kind === 'figure') {
      if (!entry.figure) return undefined
      return createFigureMcpServerForEnvironment(entry.figure)
    }

    if (kind === 'chemistry') {
      if (!entry.chemistry) return undefined
      return createChemistryMcpServer(entry.chemistry)
    }

    if (kind !== 'skill-import') return undefined

    const skillImportEnvironment = entry.skillImport
    if (!skillImportEnvironment) return undefined

    return createSkillImportMcpServer({
      requestImport: (attachmentUri, turnToken) =>
        callSkillImportRpc(skillImportEnvironment, attachmentUri, turnToken),
      requestGitHubImport: (githubUrl) =>
        callGitHubSkillImportRpc(skillImportEnvironment, githubUrl),
      createSkill: (input) => callSkillCreateRpc(skillImportEnvironment, input),
      evalDescription: async (description) => evaluateSkillDescription(description),
      listSkills: async () => ({ skills: [] }),
      readSkill: async (name) => {
        throw new Error(`Skill library reads are unavailable over the HTTP transport: ${name}`)
      },
      // Preflight does NOT need the library in this process: the answer is computed in main from the
      // session's own facts, so this transport can serve it like the stdio one does.
      preflightCapability: (capability) =>
        callCapabilityPreflightRpc(skillImportEnvironment, capability)
    })
  }

  // Authenticates, routes by path, and serves one MCP request from a fresh stateless server+transport.
  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      writeJson(response, 401, { error: 'Invalid MCP host token.' })
      return
    }

    const url = new URL(request.url ?? '', this.endpoint ?? 'http://127.0.0.1')
    const match = /^\/mcp\/([^/]+)\/(.+)$/.exec(url.pathname)

    if (!match || !isServerKind(match[1])) {
      writeJson(response, 404, { error: 'Unknown MCP endpoint.' })
      return
    }

    const kind = match[1]
    const routingId = decodeURIComponent(match[2])
    const server = this.buildServer(kind, routingId)

    if (!server) {
      writeJson(response, 404, { error: `No registered ${kind} MCP session: ${routingId}` })
      return
    }

    // Stateless: JSON responses, no persisted transport session. One server+transport per request,
    // torn down when the response closes.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true
    })
    response.on('close', () => {
      void transport.close()
      void server.close()
    })

    try {
      await server.connect(transport)
      const body = request.method === 'POST' ? await readJsonBody(request) : undefined
      await transport.handleRequest(request, response, body)
    } catch (error) {
      log.error('MCP host request failed', { kind, error })

      if (!response.headersSent) {
        writeJson(response, 500, {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }
}

export { AgentMcpHttpHost }
export type { HostConnection, ServerKind }
