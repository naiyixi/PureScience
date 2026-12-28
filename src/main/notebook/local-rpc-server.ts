import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

import type { NotebookRunProvenanceContext } from '../../shared/notebook'
import type { NotebookRpcConnection } from './mcp-server'
import { NotebookControlCompletionCapturedError } from './execution-owner'
import {
  opensNotebookInputRun,
  resolveNotebookLocalRpcHandler,
  type NotebookLocalRpcCapability
} from './local-rpc-notebook-adapter'
import type {
  NotebookInputRegistry,
  NotebookInputRunLease,
  RegisterNotebookTurnInputsRequest
} from './input-registry'
import type {
  ConversationSkillImporter,
  ConversationSkillImportRequest
} from '../skills/conversation-import'
import type { SkillCreator } from '../skills/skill-creator'
import type { MethodSkillCompiler } from '../skills/method-skill-compiler'
import type { SkillCreateInput, SkillCreateResult } from '../../shared/skill-create'
import { SKILL_KNOWLEDGE_KINDS, type SkillKnowledgeKind } from '../../shared/skill-provenance'
import type {
  ArtifactRpcCapabilityBinding,
  ArtifactRpcMethod,
  ArtifactVersionFile,
  CreateArtifactVersionRequest,
  ReplayArtifactVersionRequest
} from '../../shared/artifact-provenance'
import type {
  ArtifactReproducibilityCheckRequest,
  ArtifactReproducibilityReport
} from '../../shared/reproducibility'
import { ARTIFACT_RPC_METHODS } from '../artifacts/rpc-methods'
import {
  stripAgentsReservedParams,
  type TrustedCallingSession,
  type TrustedControlInvocationIdentity
} from '../../shared/agents-contract'
import {
  listenForLocalRpc,
  localRpcServerLogFields,
  type LocalRpcListenOptions
} from '../local-rpc-transport'
import { createLogger, errorLogFields } from '../logger'
import { PlanCommandError } from '../../shared/session-plan/contract'
import type { RoutineConfigureRequest } from '../../shared/routine'
import type { GoalAdvanceRequest, GoalConfigureRequest } from '../../shared/goal'
import type { EndpointRegisterRequest } from '../../shared/endpoint'
import type { AnnotationSetRequest } from '../../shared/annotation'
import type { KnowledgeRegistration } from '../../shared/knowledge'
import type { KnowledgeSearchRequest } from '../knowledge/knowledge-search-service'

const log = createLogger('notebook:local-rpc')

type NotebookLocalRpcServerOptions = {
  token?: string
  host?: string
  now?: () => number
  onSessionReleased?: (sessionId: string) => void
  transport?: LocalRpcListenOptions['transport']
  connectorService?: {
    call(
      server: string,
      method: string,
      args: Record<string, unknown>,
      context?: {
        sessionId?: string
        projectId?: string
        origin?: 'agent' | 'internal'
        specialistId?: string
      }
    ): Promise<unknown>
  }
  computeService?: {
    callCommand(
      providerId: string,
      cmd: string,
      intent: string,
      loginShell?: boolean,
      timeoutSeconds?: number,
      context?: { sessionId: string; projectId: string }
    ): Promise<unknown>
    list(): Promise<unknown>
    getDetails(providerId: string): Promise<unknown>
    appendDetails(providerId: string, args: { text: string; author: string }): Promise<void>
    replaceDetails(
      providerId: string,
      args: { text: string; oldText: string; author: string }
    ): Promise<void>
    download(
      providerId: string,
      remotePath: string,
      dest: { kind: 'session-cache' },
      context?: { sessionId: string; projectId: string }
    ): Promise<unknown>
    submitJob(
      providerId: string,
      intent: string,
      command: string,
      options: {
        environment?: string
        resourceRequest?: string
        inputs?: unknown[]
        outputManifest?: string
        harvestConfig?: string
        timeoutSeconds?: number
        workspaceCwd?: string
      },
      context: { sessionId: string; projectId: string }
    ): Promise<unknown>
    getJobStatus(jobId: string): Promise<unknown>
    getJobResult(jobId: string): Promise<unknown>
    // Returns the provider ids of compute hosts enabled for the given session (issue 06).
    getEnabledComputeHosts(sessionId: string): string[]
    // Session-level concurrency control (Phase 3c, issue 05).
    setSessionConcurrencyLimit(sessionId: string, limit: number): Promise<void>
    getSessionConcurrencyStatus(sessionId: string): Promise<{
      session_limit: number | null
      active_count: number
      queued_count: number
      provider_ceilings: Record<string, number>
    }>
  }
  skillImporter?: Pick<ConversationSkillImporter, 'request'>
  // App-owned conversational skill creation (create_skill MCP tool): the skill-import MCP child
  // routes createSkill calls back here so validation + filesystem writes stay in the main process.
  skillCreator?: Pick<SkillCreator, 'create'>
  // Agent-facing preflight: "can this capability run in this session, and if not, what is missing".
  // Injected rather than computed here so the facts source (session store + notebook dir) stays a
  // caller concern; absent means the tool reports that it is unavailable instead of guessing.
  capabilityPreflight?: (input: { sessionId: string; capability: string }) => Promise<unknown>
  // 「方法即产物」: create_skill with from_run_id compiles a skill from a recorded notebook run. The
  // compile needs the run records and the creator, both of which live here — so it is wired as one
  // collaborator rather than handing the RPC server a data root and a second way to write skills.
  skillMethodCompiler?: MethodSkillCompiler
  // Agent memory writes (memory_save_note MCP): main-process-owned persistence.
  taskCheckpoint?: {
    save: (projectId: string, patch: Record<string, unknown>) => Promise<unknown>
    load: (projectId: string, currentFingerprint: string) => Promise<unknown>
  }
  memoryWriter?: {
    saveNote(
      categoryName: string,
      text: string,
      evidence?: string
    ): Promise<{
      saved: boolean
      categoryId?: string
      noteId?: string
      reason?: string
    }>
  }
  // Folded-context queries (summary_query / boundary MCP): main-process-owned chunk persistence.
  contextSummary?: {
    queryChunk(sessionId: string, summaryId: string, question: string): Promise<unknown>
    recordBoundary(sessionId: string, label: string): Promise<unknown>
  }
  // Recurring scheduled tasks (routine_* MCP): main-process-owned schedule persistence + dispatch.
  routine?: {
    configure(sessionId: string, request: RoutineConfigureRequest): Promise<unknown>
    status(sessionId: string): Promise<unknown>
    cancel(sessionId: string, routineId: string): Promise<unknown>
  }
  // Persistent goals (goal_* MCP): one objective plus the criteria that decide it is finished. Progress is
  // advanced only through the reading-checked path (F2) — this surface registers and reads back.
  goal?: {
    configure(sessionId: string, request: GoalConfigureRequest): Promise<unknown>
    status(sessionId: string): Promise<unknown>
    // 推进必须带读数：解析器在主进程里（它知道去哪查真运行记录），工具进程只能点名。
    advance(sessionId: string, request: GoalAdvanceRequest): Promise<unknown>
  } // Managed local model services (endpoint_* MCP): main-process-owned lifecycle.
  endpoints?: {
    register(sessionId: string, request: EndpointRegisterRequest): Promise<unknown>
    unregister(sessionId: string, name: string): Promise<unknown>
    start(sessionId: string, name: string): Promise<unknown>
    stop(sessionId: string, name: string): Promise<unknown>
    status(sessionId: string, name: string): Promise<unknown>
    list(): Promise<unknown>
    freePort(): Promise<unknown>
  }
  // File annotations (annotation_* MCP): main-process-owned, project-scoped persistence.
  annotations?: {
    set(sessionId: string, projectId: string, request: AnnotationSetRequest): Promise<unknown>
    list(sessionId: string, projectId: string, target: string | null): Promise<unknown>
    remove(sessionId: string, projectId: string, annotationId: string): Promise<unknown>
  }
  // Agent self-awareness (host_query MCP): read-only DB introspection.
  hostQuery?: {
    query(sessionId: string, projectId: string, sql: string): Promise<unknown>
  }
  // Publication-grade figure correctness (figure_* MCP): pure-rule review engine.
  figure?: {
    review(sessionId: string, projectId: string, request: unknown): Promise<unknown>
  }
  // Layered PDF reading (pdf_* MCP): main-process-owned parsing + persistence.
  pdf?: {
    open(sessionId: string, projectId: string, path: string): Promise<unknown>
    pages(
      sessionId: string,
      projectId: string,
      docId: string,
      start: number,
      end?: number
    ): Promise<unknown>
    outline(sessionId: string, projectId: string, docId: string): Promise<unknown>
    scan(sessionId: string, projectId: string, docId: string, query: string): Promise<unknown>
    tables(sessionId: string, projectId: string, docId: string, page?: number): Promise<unknown>
    figures(sessionId: string, projectId: string, docId: string, page?: number): Promise<unknown>
    translate(
      sessionId: string,
      projectId: string,
      docId: string,
      request: { targetLanguage?: string }
    ): Promise<unknown>
  }
  // Knowledge store (knowledge_* MCP): the source registry plus lexical search over what it registered.
  // Main-process-owned like the PDF surface: one writer for `knowledge/sources.json`, and the MCP process
  // only names what it wants.
  knowledge?: {
    search(sessionId: string, request: KnowledgeSearchRequest): Promise<unknown>
    registerSource(sessionId: string, request: KnowledgeRegistration): Promise<unknown>
    listSources(sessionId: string): Promise<unknown>
    renderWiki(sessionId: string, folder: string): Promise<unknown>
    removeSource(sessionId: string, sourceId: string): Promise<unknown>
    /** Optional on purpose: the window exposes batch removal, the model does not. */
    removeSources?(sessionId: string, sourceIds: string[]): Promise<unknown>
  }
  planService?: {
    call(input: {
      projectId: string
      sessionId: string
      operation: 'generate' | 'approve' | 'reject' | 'updateStepStatus'
      input?: unknown
    }): Promise<unknown>
  }
  artifactProvenance?: {
    createVersion(request: CreateArtifactVersionRequest): Promise<ArtifactVersionFile>
    replayVersion?(request: ReplayArtifactVersionRequest): Promise<ArtifactVersionFile | undefined>
    checkReproduction?(
      request: ArtifactReproducibilityCheckRequest
    ): Promise<ArtifactReproducibilityReport>
  }
  inputRegistry?: Pick<NotebookInputRegistry, 'registerTurn' | 'getTurnInputs' | 'clearSession'> &
    Partial<Pick<NotebookInputRegistry, 'openRun'>>
  // host.agents control-plane SDK (issue 02): exposes the Specialist/catalog surface to the
  // JavaScript control-plane REPL via the extensible dispatcher. Never routed through host.mcp();
  // carries the trusted calling session identity captured outside the sandbox so switch()
  // (added later) cannot be forged. `read` is kept for backward compatibility and delegates to the
  // same dispatcher; the route calls it so existing wiring and tests stay green.
  agentsService?: {
    read(op: unknown, context: TrustedCallingSession): Promise<unknown>
    dispatch?(op: unknown, context: TrustedCallingSession): Promise<unknown>
  }
}

type NotebookRpcPayload = {
  method?: unknown
  params?: unknown
}

type ArtifactRpcCapabilityTurnScope = {
  artifactRunId: string
  /** Stable for the session, but recorded per turn so a scope is a complete identity. */
  rootFrameId: string
  /** The active Agent Frame, which changes with every turn of the session. */
  agentFrameId: string
  runtimeSegmentId: string
  promptMessageId: string
  messageBranchId: string
}

type ArtifactRpcCapability = Omit<ArtifactRpcCapabilityBinding, 'allowedMethods'> & {
  /** Every turn this capability may write for; the first is the one it was issued for. */
  turnScopes: ArtifactRpcCapabilityTurnScope[]
  allowedMethods: Set<ArtifactRpcMethod>
  expiresAt: number
  inFlightRequests: number
  drainWaiters: Set<() => void>
}

type NotebookRpcSessionBinding = {
  sessionId: string
  projectId?: string
  allowedMethods?: ReadonlySet<string>
  activeControlInvocation?: TrustedControlInvocationIdentity
}

class RpcHttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string
  ) {
    super(message)
  }
}

// Capabilities are revoked when the turn ends. This upper bound only limits abandoned tokens, so
// it must comfortably exceed long notebook executions that remain inside one active turn.
const DEFAULT_ARTIFACT_RPC_CAPABILITY_TTL_MS = 2 * 60 * 60 * 1_000
const CONTROL_RPC_METHODS = new Set(['mcpCall', 'computeCall', 'agentsCall'])
// create_skill rides the SAME session-bound capability as request_skill_import, because both are tools
// of one MCP server and arrive on one connection. Leaving it out made the creation tool answer 403
// ("capability does not allow skillCreate") on every hosted call while the tool list still advertised
// it. No widening: this capability is already bound to one session and already allows the import, which
// installs skill files; creating an app-validated draft from that session's own record is strictly less.
const SKILL_IMPORT_RPC_METHODS = new Set(['skillImport', 'skillCreate', 'capabilityPreflight'])
const PLAN_RPC_METHODS = new Set(['planCall'])
import { fingerprintInputs } from '../../shared/task-checkpoint'

const MEMORY_RPC_METHODS = new Set(['memorySaveNote', 'taskCheckpointSave', 'taskCheckpointLoad'])
const CONTEXT_SUMMARY_RPC_METHODS = new Set(['summaryQueryChunk', 'recordBoundary'])
const ROUTINE_RPC_METHODS = new Set(['routineConfigure', 'routineStatus', 'routineCancel'])
const GOAL_RPC_METHODS = new Set(['goalConfigure', 'goalStatus', 'goalAdvance'])
const ANNOTATION_RPC_METHODS = new Set(['annotationSet', 'annotationList', 'annotationRemove'])
const PDF_RPC_METHODS = new Set([
  'pdfOpen',
  'pdfPages',
  'pdfOutline',
  'pdfScan',
  'pdfTables',
  'pdfFigures',
  'pdfTranslate'
])
const KNOWLEDGE_RPC_METHODS = new Set([
  'knowledgeSearch',
  'knowledgeRegisterSource',
  'knowledgeListSources',
  'knowledgeRenderWiki',
  'knowledgeRemoveSource',
  'knowledgeRemoveSources'
])
const FIGURE_RPC_METHODS = new Set(['figureReview'])
const HOST_QUERY_RPC_METHODS = new Set(['hostQuery'])
const ENDPOINT_RPC_METHODS = new Set([
  'endpointRegister',
  'endpointUnregister',
  'endpointStart',
  'endpointStop',
  'endpointStatus',
  'endpointList',
  'endpointFreePort'
])

const isArtifactRpcMethod = (method: string): method is ArtifactRpcMethod =>
  ARTIFACT_RPC_METHODS.has(method as ArtifactRpcMethod)

// Narrows parsed JSON into a plain object before dispatching RPC params.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Reads the full HTTP request body and parses it as the notebook RPC payload.
const readJsonBody = async (request: IncomingMessage): Promise<NotebookRpcPayload> => {
  const chunks: Buffer[] = []

  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }

  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as NotebookRpcPayload
}

// Writes one JSON response with an explicit HTTP status code.
const writeJson = (response: ServerResponse, statusCode: number, payload: unknown): void => {
  response.writeHead(statusCode, { 'content-type': 'application/json' })
  response.end(`${JSON.stringify(payload)}\n`)
}

// Hosts an authenticated app-local bridge between MCP stdio tools and the runtime service. The wire
// protocol is HTTP/JSON; Windows carries it over a named pipe instead of loopback TCP.
class NotebookLocalRpcServer {
  private readonly token: string
  private readonly host: string
  private readonly now: () => number
  private readonly onSessionReleased: NotebookLocalRpcServerOptions['onSessionReleased']
  private readonly transport: NotebookLocalRpcServerOptions['transport']
  private readonly connectorService: NotebookLocalRpcServerOptions['connectorService']
  private readonly computeService: NotebookLocalRpcServerOptions['computeService']
  private readonly skillImporter: NotebookLocalRpcServerOptions['skillImporter']
  private readonly capabilityPreflight: NotebookLocalRpcServerOptions['capabilityPreflight']
  private readonly skillCreator: NotebookLocalRpcServerOptions['skillCreator']
  private readonly skillMethodCompiler: NotebookLocalRpcServerOptions['skillMethodCompiler']
  private readonly memoryWriter: NotebookLocalRpcServerOptions['memoryWriter']
  private readonly taskCheckpoint: NotebookLocalRpcServerOptions['taskCheckpoint']
  private readonly planService: NotebookLocalRpcServerOptions['planService']
  private readonly artifactProvenance: NotebookLocalRpcServerOptions['artifactProvenance']
  private readonly inputRegistry: NotebookLocalRpcServerOptions['inputRegistry']
  private readonly agentsService: NotebookLocalRpcServerOptions['agentsService']
  private server: Server | undefined
  private startPromise: Promise<NotebookRpcConnection> | undefined
  private readonly sessionAliases = new Map<string, string>()
  private readonly sessionRpcCapabilities = new Map<string, NotebookRpcSessionBinding>()
  private readonly sessionRpcTokens = new Map<string, string>()
  private readonly skillImportRpcTokens = new Map<string, string>()
  private readonly planRpcTokens = new Map<string, string>()
  private readonly memoryRpcTokens = new Map<string, string>()
  private readonly contextSummaryRpcTokens = new Map<string, string>()
  private readonly routineRpcTokens = new Map<string, string>()
  private readonly goalRpcTokens = new Map<string, string>()
  private readonly endpointRpcTokens = new Map<string, string>()
  private readonly annotationRpcTokens = new Map<string, string>()
  private readonly pdfRpcTokens = new Map<string, string>()
  private readonly knowledgeRpcTokens = new Map<string, string>()
  private readonly figureRpcTokens = new Map<string, string>()
  private readonly hostQueryRpcTokens = new Map<string, string>()
  private readonly contextSummary?: NotebookLocalRpcServerOptions['contextSummary']
  private readonly routine?: NotebookLocalRpcServerOptions['routine']
  private readonly goal?: NotebookLocalRpcServerOptions['goal']
  private readonly endpoints?: NotebookLocalRpcServerOptions['endpoints']
  private readonly annotations?: NotebookLocalRpcServerOptions['annotations']
  private readonly pdf?: NotebookLocalRpcServerOptions['pdf']
  private readonly knowledge?: NotebookLocalRpcServerOptions['knowledge']
  private readonly figure?: NotebookLocalRpcServerOptions['figure']
  private readonly hostQuery?: NotebookLocalRpcServerOptions['hostQuery']
  // The session → Specialist relationship is established by the ACP runtime, not supplied by the
  // notebook process. Keeping it here prevents an agent from selecting another Specialist's scope
  // by forging an RPC parameter.
  private readonly sessionSpecialists = new Map<string, string>()
  private readonly artifactProvenanceContexts = new Map<string, NotebookRunProvenanceContext>()
  private readonly activeTurnProjectIds = new Map<string, string>()
  private readonly activeInputRunLeases = new Map<string, Set<NotebookInputRunLease>>()
  private readonly inputRunLeaseIds = new WeakMap<NotebookInputRunLease, string>()
  private readonly artifactRpcCapabilities = new Map<string, ArtifactRpcCapability>()
  // One capability can now serve a whole session, so it carries the turn identities it was extended with
  // instead of a single turn's. A request still has to belong to one of those turns: the capability says
  // "this session", the recorded scopes say which of its turns may write.
  private readonly drainingArtifactRpcCapabilities = new Map<string, Promise<void>>()

  constructor(
    private readonly service: NotebookLocalRpcCapability,
    options: NotebookLocalRpcServerOptions = {}
  ) {
    this.token = options.token ?? randomUUID()
    this.host = options.host ?? '127.0.0.1'
    this.now = options.now ?? Date.now
    this.onSessionReleased = options.onSessionReleased
    this.transport = options.transport
    this.connectorService = options.connectorService
    this.computeService = options.computeService
    this.skillImporter = options.skillImporter
    this.capabilityPreflight = options.capabilityPreflight
    this.skillCreator = options.skillCreator
    this.skillMethodCompiler = options.skillMethodCompiler
    this.memoryWriter = options.memoryWriter
    this.taskCheckpoint = options.taskCheckpoint
    this.contextSummary = options.contextSummary
    this.routine = options.routine
    this.goal = options.goal
    this.endpoints = options.endpoints
    this.annotations = options.annotations
    this.pdf = options.pdf
    this.knowledge = options.knowledge
    this.figure = options.figure
    this.hostQuery = options.hostQuery
    this.planService = options.planService
    this.artifactProvenance = options.artifactProvenance
    this.inputRegistry = options.inputRegistry
    this.agentsService = options.agentsService
  }

  issueArtifactRunCapability(
    binding: ArtifactRpcCapabilityBinding,
    ttlMs = DEFAULT_ARTIFACT_RPC_CAPABILITY_TTL_MS
  ): string {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error('Artifact RPC capability lifetime must be positive.')
    }
    const token = randomUUID()
    this.artifactRpcCapabilities.set(token, {
      ...binding,
      messageBranchAncestry: binding.messageBranchAncestry
        ? [...binding.messageBranchAncestry]
        : undefined,
      messageAncestry: binding.messageAncestry ? [...binding.messageAncestry] : undefined,
      allowedMethods: new Set(binding.allowedMethods ?? ARTIFACT_RPC_METHODS),
      turnScopes: [
        {
          artifactRunId: binding.artifactRunId,
          rootFrameId: binding.rootFrameId,
          agentFrameId: binding.agentFrameId,
          runtimeSegmentId: binding.runtimeSegmentId,
          promptMessageId: binding.promptMessageId,
          messageBranchId: binding.messageBranchId
        }
      ],
      expiresAt: this.now() + ttlMs,
      inFlightRequests: 0,
      drainWaiters: new Set()
    })
    return token
  }

  /**
   * Adds one turn's identities to an existing capability and keeps it alive. A session-scoped capability is
   * issued once and extended as turns open, so the artifact server never ends up holding a capability for a
   * turn that has finished — which is what made every later write fail with a spent token.
   */
  extendArtifactRunCapability(
    token: string,
    scope: ArtifactRpcCapabilityTurnScope,
    ttlMs = DEFAULT_ARTIFACT_RPC_CAPABILITY_TTL_MS
  ): boolean {
    const capability = this.artifactRpcCapabilities.get(token)
    if (!capability) return false
    if (!capability.turnScopes.some((existing) => existing.artifactRunId === scope.artifactRunId)) {
      // The whole turn identity is recorded, not just its run: a later request carries the Agent Frame and
      // prompt of the turn that made it, and admitting it against a partial scope is what refused the second
      // turn of a session outright (measured: 403 on agentFrameId before this field was recorded).
      capability.turnScopes.push({
        artifactRunId: scope.artifactRunId,
        rootFrameId: scope.rootFrameId,
        agentFrameId: scope.agentFrameId,
        runtimeSegmentId: scope.runtimeSegmentId,
        promptMessageId: scope.promptMessageId,
        messageBranchId: scope.messageBranchId
      })
    }
    if (Number.isFinite(ttlMs) && ttlMs > 0) capability.expiresAt = this.now() + ttlMs
    return true
  }

  /**
   * Retires one turn's authority inside a session capability. The capability stays valid for the session (the
   * next turn extends it again), but a write that names a sealed turn is refused exactly as it was when the
   * capability was revoked per turn.
   */
  retireArtifactRunCapabilityScope(token: string, artifactRunId: string): Promise<void> {
    const capability = this.artifactRpcCapabilities.get(token)
    if (!capability) return Promise.resolve()
    capability.turnScopes = capability.turnScopes.filter(
      (scope) => scope.artifactRunId !== artifactRunId
    )
    // Closing admission is only half of it. Revocation also waited for the requests that were admitted before it
    // closed, and that wait is what keeps an accepted write ahead of the frozen claim — without it the claim
    // freezes while the write is still in flight, which is how the run ended up with no claim at all.
    if (capability.inFlightRequests === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      capability.drainWaiters.add(resolve)
    })
  }

  revokeArtifactRunCapability(token: string): Promise<void> {
    const draining = this.drainingArtifactRpcCapabilities.get(token)
    if (draining) return draining

    const capability = this.artifactRpcCapabilities.get(token)
    this.artifactRpcCapabilities.delete(token)
    if (!capability || capability.inFlightRequests === 0) return Promise.resolve()

    const drain = new Promise<void>((resolve) => {
      capability.drainWaiters.add(resolve)
    })
    this.drainingArtifactRpcCapabilities.set(token, drain)
    void drain.then(() => {
      if (this.drainingArtifactRpcCapabilities.get(token) === drain) {
        this.drainingArtifactRpcCapabilities.delete(token)
      }
    })
    return drain
  }

  // Starts the server once on an ephemeral port and returns the connection details for MCP env.
  async ensureStarted(): Promise<NotebookRpcConnection> {
    if (this.startPromise) {
      return this.startPromise
    }

    const server = createServer((request, response) => {
      void this.handleRequest(request, response)
    })
    this.server = server
    log.info('notebook RPC server starting', {
      transport: this.transport ?? (process.platform === 'win32' ? 'pipe' : 'tcp'),
      listening: server.listening
    })
    this.startPromise = listenForLocalRpc(server, {
      name: 'notebook-rpc',
      host: this.host,
      transport: this.transport
    })
      .then((connection) => {
        log.info('notebook RPC server listening', localRpcServerLogFields(server))
        return { ...connection, token: this.token }
      })
      .catch((error) => {
        log.error('notebook RPC server failed to listen', {
          ...localRpcServerLogFields(server),
          ...errorLogFields(error)
        })
        throw error
      })

    return this.startPromise
  }

  // Stops the local HTTP server without touching notebook history or runtime state.
  async close(): Promise<void> {
    const server = this.server

    this.server = undefined
    this.startPromise = undefined
    this.artifactRpcCapabilities.clear()
    this.sessionRpcCapabilities.clear()
    this.sessionRpcTokens.clear()
    this.skillImportRpcTokens.clear()
    this.memoryRpcTokens.clear()

    if (!server) return

    const connection = localRpcServerLogFields(server)
    log.info('notebook RPC server stopping', connection)

    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
    })
    log.info('notebook RPC server stopped', { ...connection, listening: server.listening })
  }

  // Remembers the final ACP session id for notebook aliases created before session start.
  registerSessionAlias(aliasSessionId: string, sessionId: string): void {
    this.sessionAliases.set(aliasSessionId, sessionId)
  }

  private resolveSessionCapabilityOwners(sessionId: string): Set<string> {
    const ownedSessionIds = new Set([sessionId])

    // Alias chains are not expected, but computing the small transitive closure keeps rotation and
    // revocation correct if an adopted session is ever remapped more than once.
    let foundAlias = true
    while (foundAlias) {
      foundAlias = false
      for (const [aliasSessionId, targetSessionId] of this.sessionAliases) {
        if (!ownedSessionIds.has(aliasSessionId) && !ownedSessionIds.has(targetSessionId)) continue
        if (!ownedSessionIds.has(aliasSessionId)) {
          ownedSessionIds.add(aliasSessionId)
          foundAlias = true
        }
        if (!ownedSessionIds.has(targetSessionId)) {
          ownedSessionIds.add(targetSessionId)
          foundAlias = true
        }
      }
    }

    return ownedSessionIds
  }

  private revokeAgentSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.sessionRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.sessionRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeSkillImportSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.skillImportRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.skillImportRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeMemorySessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.memoryRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.memoryRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeContextSummarySessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.contextSummaryRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.contextSummaryRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeRoutineSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.routineRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.routineRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeGoalSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.goalRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.goalRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeEndpointSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.endpointRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.endpointRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeAnnotationSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.annotationRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.annotationRpcTokens.delete(ownedSessionId)
    }
  }

  private revokePdfSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.pdfRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.pdfRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeKnowledgeSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.knowledgeRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.knowledgeRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeFigureSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.figureRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.figureRpcTokens.delete(ownedSessionId)
    }
  }

  private revokeHostQuerySessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.hostQueryRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.hostQueryRpcTokens.delete(ownedSessionId)
    }
  }

  private revokePlanSessionCapabilities(sessionId: string): void {
    for (const ownedSessionId of this.resolveSessionCapabilityOwners(sessionId)) {
      const token = this.planRpcTokens.get(ownedSessionId)
      if (token) this.sessionRpcCapabilities.delete(token)
      this.planRpcTokens.delete(ownedSessionId)
    }
  }

  // Releases ACP-owned session state without revoking the persistent control-plane capability. The
  // Notebook RuntimeSession owns that capability and revokes it through connection.release().
  releaseSessionCapabilities(sessionId: string): void {
    const ownedSessionIds = this.resolveSessionCapabilityOwners(sessionId)

    this.revokeAgentSessionCapabilities(sessionId)
    this.revokeSkillImportSessionCapabilities(sessionId)
    this.revokeMemorySessionCapabilities(sessionId)
    this.revokeContextSummarySessionCapabilities(sessionId)
    this.revokeRoutineSessionCapabilities(sessionId)
    this.revokeEndpointSessionCapabilities(sessionId)
    this.revokeAnnotationSessionCapabilities(sessionId)
    this.revokePdfSessionCapabilities(sessionId)
    this.revokeKnowledgeSessionCapabilities(sessionId)
    this.revokeFigureSessionCapabilities(sessionId)
    this.revokeHostQuerySessionCapabilities(sessionId)
    this.revokePlanSessionCapabilities(sessionId)
    for (const ownedSessionId of ownedSessionIds) {
      this.sessionSpecialists.delete(ownedSessionId)
    }
    for (const [aliasSessionId, targetSessionId] of this.sessionAliases) {
      if (ownedSessionIds.has(aliasSessionId) || ownedSessionIds.has(targetSessionId)) {
        this.sessionAliases.delete(aliasSessionId)
      }
    }
    this.onSessionReleased?.(sessionId)
  }

  async issueSessionConnection(
    sessionId: string,
    projectId: string
  ): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    // A context reset issues the replacement under the final ACP id, while the original token can be
    // keyed by its pre-start notebook-session-* alias. Rotate the complete Agent-facing alias closure;
    // dedicated control-plane capabilities stay valid for the live Notebook runtime.
    this.revokeAgentSessionCapabilities(sessionId)

    const token = randomUUID()
    this.sessionRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, { sessionId, projectId })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        // A stale startup may release after a same-ID successor has rotated the current token. Revoke
        // only this concrete capability and clear the owner projection only while it still points here.
        if (this.sessionRpcTokens.get(sessionId) === token) {
          this.sessionRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  // One ConnectorService.call with the same origin/session context the REPL's host.mcp path passes
  // (see the `mcpCall` branch above), so the built-in PureBio-agent's connector tools go through the
  // same approval cards, licence gate, credentials, rate limits and policy rows as every other
  // framework. Used by builtin-capability-bridge.ts; never called with model-supplied context.
  async callConnectorTool(
    connector: string,
    method: string,
    args: Record<string, unknown>,
    context: { sessionId: string; projectId?: string; specialistId?: string }
  ): Promise<unknown> {
    if (!this.connectorService) throw new Error('Connector service is not configured.')
    return this.connectorService.call(connector, method, args, {
      origin: 'agent',
      sessionId: context.sessionId,
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.specialistId ? { specialistId: context.specialistId } : {})
    })
  }

  async issueSkillImportConnection(sessionId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeSkillImportSessionCapabilities(sessionId)

    const token = randomUUID()
    this.skillImportRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      allowedMethods: SKILL_IMPORT_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.skillImportRpcTokens.get(sessionId) === token) {
          this.skillImportRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueMemoryConnection(sessionId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeMemorySessionCapabilities(sessionId)

    const token = randomUUID()
    this.memoryRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      allowedMethods: MEMORY_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.memoryRpcTokens.get(sessionId) === token) {
          this.memoryRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueContextSummaryConnection(sessionId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeContextSummarySessionCapabilities(sessionId)

    const token = randomUUID()
    this.contextSummaryRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      allowedMethods: CONTEXT_SUMMARY_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.contextSummaryRpcTokens.get(sessionId) === token) {
          this.contextSummaryRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueRoutineConnection(sessionId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeRoutineSessionCapabilities(sessionId)

    const token = randomUUID()
    this.routineRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      allowedMethods: ROUTINE_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.routineRpcTokens.get(sessionId) === token) {
          this.routineRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueGoalConnection(sessionId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeGoalSessionCapabilities(sessionId)

    const token = randomUUID()
    this.goalRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      allowedMethods: GOAL_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.goalRpcTokens.get(sessionId) === token) {
          this.goalRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueEndpointConnection(sessionId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeEndpointSessionCapabilities(sessionId)

    const token = randomUUID()
    this.endpointRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      allowedMethods: ENDPOINT_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.endpointRpcTokens.get(sessionId) === token) {
          this.endpointRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueAnnotationConnection(
    sessionId: string,
    projectId: string
  ): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeAnnotationSessionCapabilities(sessionId)

    const token = randomUUID()
    this.annotationRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      projectId,
      allowedMethods: ANNOTATION_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.annotationRpcTokens.get(sessionId) === token) {
          this.annotationRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issuePdfConnection(sessionId: string, projectId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokePdfSessionCapabilities(sessionId)

    const token = randomUUID()
    this.pdfRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      projectId,
      allowedMethods: PDF_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.pdfRpcTokens.get(sessionId) === token) {
          this.pdfRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueKnowledgeConnection(
    sessionId: string,
    projectId: string
  ): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeKnowledgeSessionCapabilities(sessionId)

    const token = randomUUID()
    this.knowledgeRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      projectId,
      allowedMethods: KNOWLEDGE_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.knowledgeRpcTokens.get(sessionId) === token) {
          this.knowledgeRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueFigureConnection(
    sessionId: string,
    projectId: string
  ): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeFigureSessionCapabilities(sessionId)

    const token = randomUUID()
    this.figureRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      projectId,
      allowedMethods: FIGURE_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.figureRpcTokens.get(sessionId) === token) {
          this.figureRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issueHostQueryConnection(
    sessionId: string,
    projectId: string
  ): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokeHostQuerySessionCapabilities(sessionId)

    const token = randomUUID()
    this.hostQueryRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      projectId,
      allowedMethods: HOST_QUERY_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.hostQueryRpcTokens.get(sessionId) === token) {
          this.hostQueryRpcTokens.delete(sessionId)
        }
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  async issuePlanConnection(sessionId: string, projectId: string): Promise<NotebookRpcConnection> {
    const connection = await this.ensureStarted()
    this.revokePlanSessionCapabilities(sessionId)

    const token = randomUUID()
    this.planRpcTokens.set(sessionId, token)
    this.sessionRpcCapabilities.set(token, {
      sessionId,
      projectId,
      allowedMethods: PLAN_RPC_METHODS
    })
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      release: () => {
        if (this.planRpcTokens.get(sessionId) === token) this.planRpcTokens.delete(sessionId)
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  // Issues a dedicated capability for the persistent control-plane REPL. Unlike the Agent-facing
  // session connection, this does not rotate `sessionRpcTokens`: both callers remain valid, and the
  // narrower capability cannot invoke Notebook lifecycle or execution RPC methods.
  async issueControlConnection(
    sessionId: string,
    projectId: string
  ): Promise<
    NotebookRpcConnection & {
      beginControlInvocation(context: TrustedControlInvocationIdentity): () => void
      release: () => void
    }
  > {
    const connection = await this.ensureStarted()
    const token = randomUUID()
    const binding: NotebookRpcSessionBinding = {
      sessionId,
      projectId,
      allowedMethods: CONTROL_RPC_METHODS
    }
    this.sessionRpcCapabilities.set(token, binding)

    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token,
      beginControlInvocation: (context) => {
        binding.activeControlInvocation = context
        return () => {
          if (binding.activeControlInvocation === context) {
            delete binding.activeControlInvocation
          }
        }
      },
      release: () => {
        this.sessionRpcCapabilities.delete(token)
      }
    }
  }

  registerSessionSpecialist(sessionId: string, specialistId: string | undefined): void {
    if (specialistId) this.sessionSpecialists.set(sessionId, specialistId)
    else this.sessionSpecialists.delete(sessionId)
  }

  // Pins Notebook executions to the app-owned active turn. The MCP caller cannot submit or override
  // these graph locators; clearing the turn removes the binding for later user-run cells.
  setArtifactProvenanceContext(
    sessionId: string,
    context: NotebookRunProvenanceContext | undefined
  ): void {
    if (context) this.artifactProvenanceContexts.set(sessionId, context)
    else {
      this.artifactProvenanceContexts.delete(sessionId)
      this.activeTurnProjectIds.delete(sessionId)
    }
  }

  async registerNotebookTurnInputs(request: RegisterNotebookTurnInputsRequest): Promise<void> {
    if (!this.inputRegistry) return
    await this.inputRegistry.registerTurn(request)
    this.activeTurnProjectIds.set(request.appSessionId, request.projectId)
  }

  private acquireArtifactRpcRequest(
    method: ArtifactRpcMethod,
    token: string,
    params: Record<string, unknown>
  ): { params: Record<string, unknown>; release: () => void } {
    const capability = this.artifactRpcCapabilities.get(token)
    if (!capability) {
      // Two ways to get here, and both of them are spend-once: the token belongs to a turn that has finished,
      // or it was already revoked (on expiry, or when its session released it). In either case a retry presents
      // the same token and fails the same way, so the message has to name the only action that can work
      // instead of inviting another attempt. The files stay on disk in the workspace; what is missing is a
      // capability the current turn never issued to this server.
      throw new RpcHttpError(
        401,
        'Artifact RPC capability is not valid for this turn: it is not registered for any live turn ' +
          '(the turn that issued it has finished, or the artifact server was restarted since). ' +
          'Retrying with the same capability cannot succeed — stop retrying this call and ask the user to ' +
          'send a new message; the file can only be written from a turn that holds a live capability.'
      )
    }
    if (!capability.allowedMethods.has(method)) {
      throw new RpcHttpError(403, `Artifact RPC capability does not allow ${method}.`)
    }

    const boundFields =
      method === 'artifactCreateVersion'
        ? [
            'projectId',
            'appSessionId',
            'artifactStorageSessionId',
            'artifactRunId',
            'rootFrameId',
            'agentFrameId',
            'messageBranchId',
            'runtimeSegmentId',
            'promptMessageId'
          ]
        : ['projectId', 'appSessionId', 'artifactStorageSessionId', 'artifactRunId']
    const boundTurnFields = boundFields.filter(
      (field): field is keyof ArtifactRpcCapabilityTurnScope =>
        field === 'artifactRunId' ||
        field === 'rootFrameId' ||
        field === 'agentFrameId' ||
        field === 'runtimeSegmentId' ||
        field === 'promptMessageId' ||
        field === 'messageBranchId'
    )
    // The turn this call belongs to: exactly one recorded scope has to agree with every turn-scoped field the
    // method's request carries. Checking the fields one at a time would let a call name one turn's run with
    // another turn's prompt, and the trusted parameters below are taken from this same scope — a later turn's
    // write would otherwise be attributed to the turn the capability was issued for.
    const matchedTurnScope = capability.turnScopes.find((scope) =>
      boundTurnFields.every((field) => params[field] === scope[field])
    )
    if (!matchedTurnScope && capability.expiresAt <= this.now()) {
      // The clock closes admission only when no live turn of this capability is asking. A scope is registered
      // when a turn opens and retired when that turn seals, so a matching scope is the main process saying
      // "this turn is still open" — and a turn can legitimately outlive the capability's lifetime (measured
      // live on 2026-10-03: an 11.5-hour turn lost its capability at the two-hour mark, the first write came
      // back "expired and was revoked", and every retry after it was refused as spent). Closing a live turn's
      // admission on the clock is a false refusal; the turn's own seal is what has to end its authority.
      // Expiry still closes a capability that no live turn holds. Keep the shared drain promise reachable so a
      // later turn teardown still waits for requests that acquired before expiry.
      void this.revokeArtifactRunCapability(token)
      throw new RpcHttpError(
        401,
        'Artifact RPC capability expired with no live turn holding it, and was revoked; a retry with it ' +
          'cannot be admitted. The write needs a capability issued by a new turn — ask the user to send a ' +
          'new message and write the file in that turn.'
      )
    }
    if (boundTurnFields.length > 0 && !matchedTurnScope) {
      // A turn-scoped field can only disagree in one way that matters: the capability was issued for one of
      // this session's turns, and the call carries the identities of another (or of a turn that has since
      // sealed). That happens when the artifact server keeps the capability it was started with — the caller
      // then sees a mismatch rather than a verdict, and no number of retries changes which turn it names.
      const field =
        boundTurnFields.find((candidate) => params[candidate] !== capability[candidate]) ??
        boundTurnFields[0]
      throw new RpcHttpError(
        403,
        `Artifact RPC capability does not match ${field}: the capability belongs to an earlier turn while this call carries the current one. A retry sends the same mismatch — the artifact has to be written from a turn the capability was issued for.`
      )
    }

    for (const field of boundFields) {
      if (boundTurnFields.includes(field as keyof ArtifactRpcCapabilityTurnScope)) continue
      const expected = capability[field as keyof ArtifactRpcCapabilityBinding]
      if (params[field] !== expected) {
        throw new RpcHttpError(403, `Artifact RPC capability does not match ${field}.`)
      }
    }

    const sanitizedParams = { ...params }
    delete sanitizedParams.messageBranchAncestry
    delete sanitizedParams.messageAncestry
    delete sanitizedParams.agentName
    delete sanitizedParams.notebookSessionId

    // The matched turn supplies the identities; the capability supplies everything that outlives a turn. For a
    // method whose request names no turn, there is nothing to match and the capability's own binding stands.
    const turnValues: ArtifactRpcCapabilityTurnScope = matchedTurnScope ?? {
      artifactRunId: capability.artifactRunId,
      rootFrameId: capability.rootFrameId,
      agentFrameId: capability.agentFrameId,
      messageBranchId: capability.messageBranchId,
      runtimeSegmentId: capability.runtimeSegmentId,
      promptMessageId: capability.promptMessageId
    }

    const trustedParams = {
      ...sanitizedParams,
      projectId: capability.projectId,
      appSessionId: capability.appSessionId,
      artifactStorageSessionId: capability.artifactStorageSessionId,
      artifactRunId: turnValues.artifactRunId,
      ...(method === 'artifactCreateVersion'
        ? {
            rootFrameId: turnValues.rootFrameId,
            agentFrameId: turnValues.agentFrameId,
            messageBranchId: turnValues.messageBranchId,
            messageBranchAncestry: capability.messageBranchAncestry
              ? [...capability.messageBranchAncestry]
              : undefined,
            messageAncestry: capability.messageAncestry
              ? [...capability.messageAncestry]
              : undefined,
            runtimeSegmentId: turnValues.runtimeSegmentId,
            promptMessageId: turnValues.promptMessageId,
            agentName: capability.agentName,
            notebookSessionId: capability.notebookSessionId
          }
        : {})
    }
    capability.inFlightRequests += 1
    if (matchedTurnScope && capability.expiresAt <= this.now()) {
      // Every check above passed for a turn that is still open, so the lifetime that ran out was the clock's,
      // not the turn's. Renew it and say so once per window, so the next long turn is diagnosable from the log
      // instead of looking like a capability that was never issued.
      capability.expiresAt = this.now() + DEFAULT_ARTIFACT_RPC_CAPABILITY_TTL_MS
      log.info('artifact RPC capability renewed for a turn that is still open', {
        artifactRunId: matchedTurnScope.artifactRunId
      })
    }
    let released = false
    return {
      params: trustedParams,
      release: () => {
        if (released) return
        released = true
        capability.inFlightRequests -= 1
        if (capability.inFlightRequests === 0) {
          for (const resolve of capability.drainWaiters) resolve()
          capability.drainWaiters.clear()
        }
      }
    }
  }

  // Authenticates one HTTP request, dispatches it, and serializes either result or error.
  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST') {
      writeJson(response, 405, { error: 'Notebook RPC only accepts POST requests.' })
      return
    }

    let releaseArtifactRequest: (() => void) | undefined
    try {
      const payload = await readJsonBody(request)
      const method = typeof payload.method === 'string' ? payload.method : ''
      let params = isRecord(payload.params) ? payload.params : {}
      const authorization = request.headers.authorization
      const bearerToken = authorization?.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : ''
      if (isArtifactRpcMethod(method)) {
        const acquired = this.acquireArtifactRpcRequest(method, bearerToken, params)
        params = acquired.params
        releaseArtifactRequest = acquired.release
      } else {
        const sessionBinding = this.sessionRpcCapabilities.get(bearerToken)
        if (sessionBinding) {
          if (sessionBinding.allowedMethods && !sessionBinding.allowedMethods.has(method)) {
            throw new RpcHttpError(403, `Notebook RPC capability does not allow ${method}.`)
          }
          if (
            method === 'agentsCall' &&
            params.op === 'switch' &&
            !sessionBinding.activeControlInvocation
          ) {
            throw new RpcHttpError(
              403,
              'host.agents.switch requires an active trusted control invocation.'
            )
          }
          // The request body is agent-controlled. Owner fields always come from the unforgeable,
          // per-session capability issued while building this session's Notebook environment.
          params = {
            ...params,
            sessionId: sessionBinding.sessionId,
            ...(sessionBinding.projectId ? { projectId: sessionBinding.projectId } : {}),
            ...(method === 'agentsCall'
              ? {
                  session_id: sessionBinding.sessionId,
                  turn_id: sessionBinding.activeControlInvocation?.turnId,
                  control_invocation_generation:
                    sessionBinding.activeControlInvocation?.controlInvocationGeneration,
                  control_invocation_id: sessionBinding.activeControlInvocation?.toolInvocationId
                }
              : {})
          }
        } else {
          if (authorization !== `Bearer ${this.token}`) {
            throw new RpcHttpError(401, 'Invalid notebook RPC token.')
          }
          if (
            CONTROL_RPC_METHODS.has(method) ||
            SKILL_IMPORT_RPC_METHODS.has(method) ||
            MEMORY_RPC_METHODS.has(method) ||
            PLAN_RPC_METHODS.has(method)
          ) {
            throw new RpcHttpError(401, 'A session-bound notebook RPC token is required.')
          }
        }
      }
      // Resolve pre-session aliases before the runtime service looks up persistent state.
      const result = await this.dispatch(method, this.resolveSessionAlias(params))

      writeJson(response, 200, { result })
    } catch (error) {
      // A captured control completion belongs to the approved handoff, not to this legacy RPC
      // caller. Do not serialize it as a tool error (or any result): cancellation of the old prompt
      // closes this request, at which point the transport ownership has been released.
      if (error instanceof NotebookControlCompletionCapturedError) {
        response.destroy()
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      const serializedError =
        error instanceof PlanCommandError ||
        (error as { name?: unknown })?.name === 'GoalValidationError'
          ? { code: (error as { code: string }).code, message }
          : message

      writeJson(response, error instanceof RpcHttpError ? error.statusCode : 500, {
        error: serializedError
      })
    } finally {
      releaseArtifactRequest?.()
    }
  }

  // Maps the narrow RPC method names to strongly-typed runtime service calls.
  private async dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
    // Artifact stdio/HTTP MCP handlers cannot own SQLite connections. Route the trusted run-bound
    // save envelope back into the main process, where the Provenance repository owns transactions,
    // immutable Version publication, and idempotency.
    if (method === 'artifactCreateVersion') {
      if (!this.artifactProvenance) {
        throw new Error('Artifact Provenance persistence is not configured.')
      }

      return this.artifactProvenance.createVersion(params as CreateArtifactVersionRequest)
    }
    if (method === 'artifactReplayVersion') {
      if (!this.artifactProvenance?.replayVersion) {
        throw new Error('Artifact Provenance persistence is not configured.')
      }

      return this.artifactProvenance.replayVersion(params as ReplayArtifactVersionRequest)
    }
    if (method === 'artifactCheckReproduction') {
      if (!this.artifactProvenance?.checkReproduction) {
        throw new Error('Artifact reproduction verification is not configured.')
      }

      return this.artifactProvenance.checkReproduction(
        params as ArtifactReproducibilityCheckRequest
      )
    }

    if (method === 'capabilityPreflight') {
      if (!this.capabilityPreflight) throw new Error('Capability preflight is not configured.')
      const capability = params.capability
      if (
        typeof params.sessionId !== 'string' ||
        typeof capability !== 'string' ||
        capability.trim().length === 0
      ) {
        throw new Error('Capability preflight RPC params must include sessionId and capability.')
      }
      const result = await this.capabilityPreflight({
        sessionId: params.sessionId,
        capability: capability.trim()
      })
      // A missing session is not an empty reading; it is a refusal to answer.
      if (!result) throw new Error(`No session for capability preflight: ${params.sessionId}`)
      return result
    }

    if (method === 'skillImport') {
      if (!this.skillImporter) throw new Error('Conversation Skill import is not configured.')
      if (
        typeof params.sessionId === 'string' &&
        typeof params.githubUrl === 'string' &&
        params.turnToken === undefined &&
        params.attachmentUri === undefined
      ) {
        const request: ConversationSkillImportRequest = {
          sessionId: params.sessionId,
          githubUrl: params.githubUrl
        }
        return this.skillImporter.request(request)
      }
      if (
        typeof params.sessionId !== 'string' ||
        params.githubUrl !== undefined ||
        typeof params.turnToken !== 'string' ||
        typeof params.attachmentUri !== 'string'
      ) {
        throw new Error(
          'Skill import RPC params must include sessionId and exactly one supported source.'
        )
      }
      const request: ConversationSkillImportRequest = {
        sessionId: params.sessionId,
        turnToken: params.turnToken,
        attachmentUri: params.attachmentUri
      }
      return this.skillImporter.request(request)
    }

    if (method === 'skillCreate') {
      if (!this.skillCreator) throw new Error('Conversation skill creation is not configured.')
      // 「方法即产物」: with from_run_id the app compiles the skill from its OWN record of that run.
      // Anything the caller also sends about the procedure (instructions / kind / evidence) is refused
      // by name: it would be a second, unchecked source of truth for the same skill, and silently
      // preferring one of the two is how a paraphrase ends up filed as the method.
      const fromRunId = params.fromRunId
      if (fromRunId !== undefined) {
        if (typeof fromRunId !== 'string' || fromRunId.trim().length === 0) {
          throw new Error('Skill create RPC from_run_id must be a non-empty string.')
        }
        const conflicting = [
          typeof params.instructions === 'string' && params.instructions.trim().length > 0
            ? 'instructions'
            : '',
          params.kind !== undefined ? 'kind' : '',
          Array.isArray(params.evidence) && params.evidence.length > 0 ? 'evidence' : ''
        ].filter((field) => field.length > 0)
        if (conflicting.length > 0) {
          throw new Error(
            `Skill creation from a recorded run derives the skill from the record: do not pass ${conflicting.join(', ')}.`
          )
        }
        if (!this.skillMethodCompiler) {
          throw new Error('Skill creation from a recorded run is not configured.')
        }
        if (typeof params.sessionId !== 'string' || typeof params.name !== 'string') {
          throw new Error('Skill create RPC from_run_id needs the sessionId and the skill name.')
        }
        return this.skillMethodCompiler.compileFromRun({
          sessionId: params.sessionId,
          runId: fromRunId,
          name: params.name,
          ...(typeof params.description === 'string' ? { description: params.description } : {})
        })
      }
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.name !== 'string' ||
        typeof params.description !== 'string' ||
        (params.instructions !== undefined && typeof params.instructions !== 'string') ||
        (params.references !== undefined &&
          (!Array.isArray(params.references) ||
            params.references.some((reference) => typeof reference !== 'string')))
      ) {
        throw new Error('Skill create RPC params must include sessionId, name and description.')
      }
      // `kind` and `evidence` used to be dropped right here, so a caller that asked for a
      // failure-mode entry (with the reproduction that makes it worth keeping) got an unverified
      // *procedure* with no evidence instead — the tool schema promised a field the app never read.
      const kind = params.kind
      if (
        kind !== undefined &&
        (typeof kind !== 'string' || !SKILL_KNOWLEDGE_KINDS.includes(kind as SkillKnowledgeKind))
      ) {
        throw new Error('Skill create RPC kind must be one of procedure, failure-mode.')
      }
      const evidence = params.evidence
      if (
        evidence !== undefined &&
        (!Array.isArray(evidence) || evidence.some((item) => typeof item !== 'string'))
      ) {
        throw new Error('Skill create RPC evidence must be a list of strings.')
      }
      const input: SkillCreateInput = {
        name: params.name,
        description: params.description,
        instructions: typeof params.instructions === 'string' ? params.instructions : '',
        ...(Array.isArray(params.references) ? { references: params.references as string[] } : {}),
        ...(typeof kind === 'string' ? { kind: kind as SkillKnowledgeKind } : {}),
        ...(Array.isArray(evidence) ? { evidence: evidence as string[] } : {})
      }
      return this.skillCreator.create(input) as Promise<SkillCreateResult>
    }

    if (method === 'memorySaveNote') {
      if (!this.memoryWriter) throw new Error('Agent memory writer is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.categoryName !== 'string' ||
        typeof params.text !== 'string'
      ) {
        throw new Error(
          'Memory save-note RPC params must include sessionId, categoryName, and text.'
        )
      }
      const evidence = typeof params.evidence === 'string' ? params.evidence : undefined
      return this.memoryWriter.saveNote(params.categoryName, params.text, evidence)
    }

    if (method === 'taskCheckpointSave') {
      if (!this.taskCheckpoint) throw new Error('Task checkpoint handler is not configured.')
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : ''
      if (!projectId) {
        throw new Error('Task checkpoint save RPC params must include sessionId and projectId.')
      }
      return this.taskCheckpoint.save(projectId, {
        activeStep: typeof params.activeStep === 'string' ? params.activeStep : undefined,
        fingerprintInputs: Array.isArray(params.fingerprintInputs)
          ? params.fingerprintInputs
          : undefined,
        verifiedFacts: Array.isArray(params.verifiedFacts) ? params.verifiedFacts : undefined,
        installedPackages: Array.isArray(params.installedPackages)
          ? params.installedPackages
          : undefined,
        computedOutputs: Array.isArray(params.computedOutputs) ? params.computedOutputs : undefined,
        notes: Array.isArray(params.notes) ? params.notes : undefined
      })
    }

    if (method === 'taskCheckpointLoad') {
      if (!this.taskCheckpoint) throw new Error('Task checkpoint handler is not configured.')
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : ''
      if (!projectId) {
        throw new Error('Task checkpoint load RPC params must include sessionId and projectId.')
      }
      const inputs = Array.isArray(params.fingerprintInputs)
        ? (params.fingerprintInputs as string[])
        : []
      return this.taskCheckpoint.load(projectId, fingerprintInputs(inputs))
    }

    if (method === 'summaryQueryChunk') {
      if (!this.contextSummary) {
        throw new Error('Context-summary query handler is not configured.')
      }
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.summaryId !== 'string' ||
        typeof params.question !== 'string'
      ) {
        throw new Error(
          'Context-summary query RPC params must include sessionId, summaryId, and question.'
        )
      }
      return this.contextSummary.queryChunk(params.sessionId, params.summaryId, params.question)
    }

    if (method === 'recordBoundary') {
      if (!this.contextSummary) {
        throw new Error('Context-summary boundary handler is not configured.')
      }
      if (typeof params.sessionId !== 'string' || typeof params.label !== 'string') {
        throw new Error('Context-summary boundary RPC params must include sessionId and label.')
      }
      return this.contextSummary.recordBoundary(params.sessionId, params.label)
    }

    if (method === 'goalConfigure') {
      if (!this.goal) throw new Error('Goal handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.objective !== 'string' ||
        !Array.isArray(params.acceptance)
      ) {
        throw new Error(
          'Goal configure RPC params must include sessionId, objective, and acceptance.'
        )
      }
      return this.goal.configure(params.sessionId, {
        goalId: typeof params.goalId === 'string' ? params.goalId : undefined,
        objective: params.objective,
        acceptance: params.acceptance.filter((item): item is string => typeof item === 'string')
      })
    }

    if (method === 'goalStatus') {
      if (!this.goal) throw new Error('Goal handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Goal status RPC params must include sessionId.')
      }
      return this.goal.status(params.sessionId)
    }

    if (method === 'goalAdvance') {
      if (!this.goal) throw new Error('Goal handler is not configured.')
      const reading = params.reading as
        { kind?: unknown; id?: unknown; fingerprint?: unknown } | undefined
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.goalId !== 'string' ||
        typeof params.criterion !== 'string' ||
        !reading ||
        typeof reading.id !== 'string' ||
        typeof reading.fingerprint !== 'string' ||
        (reading.kind !== 'run' &&
          reading.kind !== 'artifact-version' &&
          reading.kind !== 'connector-reading')
      ) {
        throw new Error(
          'Goal advance RPC params must include sessionId, goalId, criterion, and a reading with kind, id and fingerprint.'
        )
      }
      return this.goal.advance(params.sessionId, {
        goalId: params.goalId,
        criterion: params.criterion,
        note: typeof params.note === 'string' ? params.note : undefined,
        reading: { kind: reading.kind, id: reading.id, fingerprint: reading.fingerprint }
      })
    }

    if (method === 'routineConfigure') {
      if (!this.routine) throw new Error('Routine handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.everyMinutes !== 'number' ||
        typeof params.instruction !== 'string'
      ) {
        throw new Error(
          'Routine configure RPC params must include sessionId, everyMinutes, and instruction.'
        )
      }
      return this.routine.configure(params.sessionId, {
        routineId: typeof params.routineId === 'string' ? params.routineId : undefined,
        everyMinutes: params.everyMinutes,
        instruction: params.instruction,
        label: typeof params.label === 'string' ? params.label : undefined
      })
    }

    if (method === 'routineStatus') {
      if (!this.routine) throw new Error('Routine handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Routine status RPC params must include sessionId.')
      }
      return this.routine.status(params.sessionId)
    }

    if (method === 'routineCancel') {
      if (!this.routine) throw new Error('Routine handler is not configured.')
      if (typeof params.sessionId !== 'string' || typeof params.routineId !== 'string') {
        throw new Error('Routine cancel RPC params must include sessionId and routineId.')
      }
      return this.routine.cancel(params.sessionId, params.routineId)
    }

    if (method === 'endpointRegister') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.request !== 'object' ||
        params.request === null
      ) {
        throw new Error('Endpoint register RPC params must include sessionId and request.')
      }
      return this.endpoints.register(params.sessionId, params.request as EndpointRegisterRequest)
    }

    if (method === 'endpointUnregister') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      if (typeof params.sessionId !== 'string' || typeof params.name !== 'string') {
        throw new Error('Endpoint unregister RPC params must include sessionId and name.')
      }
      return this.endpoints.unregister(params.sessionId, params.name)
    }

    if (method === 'endpointStart') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      if (typeof params.sessionId !== 'string' || typeof params.name !== 'string') {
        throw new Error('Endpoint start RPC params must include sessionId and name.')
      }
      return this.endpoints.start(params.sessionId, params.name)
    }

    if (method === 'endpointStop') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      if (typeof params.sessionId !== 'string' || typeof params.name !== 'string') {
        throw new Error('Endpoint stop RPC params must include sessionId and name.')
      }
      return this.endpoints.stop(params.sessionId, params.name)
    }

    if (method === 'endpointStatus') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      if (typeof params.sessionId !== 'string' || typeof params.name !== 'string') {
        throw new Error('Endpoint status RPC params must include sessionId and name.')
      }
      return this.endpoints.status(params.sessionId, params.name)
    }

    if (method === 'endpointList') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      return this.endpoints.list()
    }

    if (method === 'endpointFreePort') {
      if (!this.endpoints) throw new Error('Endpoint handler is not configured.')
      return this.endpoints.freePort()
    }

    if (method === 'annotationSet') {
      if (!this.annotations) throw new Error('Annotation handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.request !== 'object' ||
        params.request === null
      ) {
        throw new Error('Annotation set RPC params must include sessionId, projectId, and request.')
      }
      return this.annotations.set(
        params.sessionId,
        params.projectId,
        params.request as AnnotationSetRequest
      )
    }

    if (method === 'annotationList') {
      if (!this.annotations) throw new Error('Annotation handler is not configured.')
      if (typeof params.sessionId !== 'string' || typeof params.projectId !== 'string') {
        throw new Error('Annotation list RPC params must include sessionId and projectId.')
      }
      return this.annotations.list(
        params.sessionId,
        params.projectId,
        typeof params.target === 'string' ? params.target : null
      )
    }

    if (method === 'annotationRemove') {
      if (!this.annotations) throw new Error('Annotation handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.annotationId !== 'string'
      ) {
        throw new Error(
          'Annotation remove RPC params must include sessionId, projectId, and annotationId.'
        )
      }
      return this.annotations.remove(params.sessionId, params.projectId, params.annotationId)
    }

    if (method === 'hostQuery') {
      if (!this.hostQuery) throw new Error('Host-query handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.sql !== 'string'
      ) {
        throw new Error('Host-query RPC params must include sessionId, projectId, and sql.')
      }
      return this.hostQuery.query(params.sessionId, params.projectId, params.sql)
    }

    if (method === 'figureReview') {
      if (!this.figure) throw new Error('Figure handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.request !== 'object' ||
        params.request === null
      ) {
        throw new Error('Figure review RPC params must include sessionId, projectId, and request.')
      }
      return this.figure.review(params.sessionId, params.projectId, params.request)
    }

    if (method === 'pdfOpen') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.path !== 'string'
      ) {
        throw new Error('PDF open RPC params must include sessionId, projectId, and path.')
      }
      return this.pdf.open(params.sessionId, params.projectId, params.path)
    }

    if (method === 'pdfPages') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.docId !== 'string' ||
        typeof params.start !== 'number'
      ) {
        throw new Error('PDF pages RPC params must include sessionId, projectId, docId, and start.')
      }
      return this.pdf.pages(
        params.sessionId,
        params.projectId,
        params.docId,
        params.start,
        typeof params.end === 'number' ? params.end : undefined
      )
    }

    if (method === 'pdfOutline') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.docId !== 'string'
      ) {
        throw new Error('PDF outline RPC params must include sessionId, projectId, and docId.')
      }
      return this.pdf.outline(params.sessionId, params.projectId, params.docId)
    }

    if (method === 'pdfScan') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.docId !== 'string' ||
        typeof params.query !== 'string'
      ) {
        throw new Error('PDF scan RPC params must include sessionId, projectId, docId, and query.')
      }
      return this.pdf.scan(params.sessionId, params.projectId, params.docId, params.query)
    }

    if (method === 'pdfTranslate') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.docId !== 'string'
      ) {
        throw new Error('PDF translate RPC params must include sessionId, projectId, and docId.')
      }
      // Optional fields are validated, never coerced: a blank target language must not fall back to a
      // language the caller did not ask for.
      const request: { targetLanguage?: string } = {}
      if (params.targetLanguage !== undefined) {
        if (typeof params.targetLanguage !== 'string' || params.targetLanguage.trim() === '') {
          throw new Error('PDF translate targetLanguage must be a non-empty string when given.')
        }
        request.targetLanguage = params.targetLanguage
      }
      return this.pdf.translate(params.sessionId, params.projectId, params.docId, request)
    }

    if (method === 'pdfTables') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.docId !== 'string'
      ) {
        throw new Error('PDF tables RPC params must include sessionId, projectId, and docId.')
      }
      const page = typeof params.page === 'number' ? params.page : undefined
      return this.pdf.tables(params.sessionId, params.projectId, params.docId, page)
    }

    if (method === 'pdfFigures') {
      if (!this.pdf) throw new Error('PDF handler is not configured.')
      if (
        typeof params.sessionId !== 'string' ||
        typeof params.projectId !== 'string' ||
        typeof params.docId !== 'string'
      ) {
        throw new Error('PDF figures RPC params must include sessionId, projectId, and docId.')
      }
      const page = typeof params.page === 'number' ? params.page : undefined
      return this.pdf.figures(params.sessionId, params.projectId, params.docId, page)
    }

    if (method === 'knowledgeSearch') {
      if (!this.knowledge) throw new Error('Knowledge handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Knowledge search RPC params must include sessionId.')
      }
      if (typeof params.text !== 'string' || params.text.trim().length === 0) {
        throw new Error('Knowledge search RPC params must include a non-empty text.')
      }
      if (params.limit !== undefined && typeof params.limit !== 'number') {
        throw new Error('Knowledge search RPC limit must be a number when given.')
      }
      return this.knowledge.search(params.sessionId, {
        text: params.text,
        ...(typeof params.limit === 'number' ? { limit: params.limit } : {})
      })
    }

    if (method === 'knowledgeRegisterSource') {
      if (!this.knowledge) throw new Error('Knowledge handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Knowledge register RPC params must include sessionId.')
      }
      const request = params.request
      if (typeof request !== 'object' || request === null) {
        throw new Error('Knowledge register RPC params must include a request.')
      }
      const candidate = request as Record<string, unknown>
      const kind = candidate.kind
      const path = candidate.path
      const url = candidate.url
      if (kind === 'file' || kind === 'folder') {
        if (typeof path !== 'string' || path.length === 0) {
          throw new Error('Knowledge register RPC params must include a path for a file or folder.')
        }
        return this.knowledge.registerSource(params.sessionId, { kind, path })
      }
      if (kind === 'url') {
        if (typeof url !== 'string' || url.length === 0) {
          throw new Error('Knowledge register RPC params must include a url for a url source.')
        }
        return this.knowledge.registerSource(params.sessionId, { kind, url })
      }
      throw new Error('Knowledge register RPC request kind must be file, folder, or url.')
    }

    if (method === 'knowledgeRemoveSource') {
      if (!this.knowledge) throw new Error('Knowledge handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Knowledge remove RPC params must include sessionId.')
      }
      if (typeof params.sourceId !== 'string' || params.sourceId.length === 0) {
        throw new Error('Knowledge remove RPC params must include a sourceId.')
      }
      return this.knowledge.removeSource(params.sessionId, params.sourceId)
    }

    if (method === 'knowledgeRemoveSources') {
      if (!this.knowledge) throw new Error('Knowledge handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Knowledge batch remove RPC params must include sessionId.')
      }
      const ids = params.sourceIds
      if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string')) {
        throw new Error(
          'Knowledge batch remove RPC params must include a non-empty sourceIds array.'
        )
      }
      if (!this.knowledge.removeSources) {
        throw new Error('Knowledge batch removal is not available in this build.')
      }
      return this.knowledge.removeSources(params.sessionId, ids as string[])
    }

    if (method === 'knowledgeListSources') {
      if (!this.knowledge) throw new Error('Knowledge handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Knowledge list RPC params must include sessionId.')
      }
      return this.knowledge.listSources(params.sessionId)
    }

    if (method === 'knowledgeRenderWiki') {
      if (!this.knowledge) throw new Error('Knowledge handler is not configured.')
      if (typeof params.sessionId !== 'string') {
        throw new Error('Knowledge wiki RPC params must include sessionId.')
      }
      if (typeof params.folder !== 'string' || params.folder.trim().length === 0) {
        throw new Error('Knowledge wiki RPC params must include a non-empty folder.')
      }
      return this.knowledge.renderWiki(params.sessionId, params.folder)
    }

    if (method === 'planCall') {
      if (!this.planService) throw new Error('Session Plan service is not configured.')
      if (
        typeof params.projectId !== 'string' ||
        typeof params.sessionId !== 'string' ||
        !['generate', 'approve', 'reject', 'updateStepStatus'].includes(String(params.operation))
      ) {
        throw new Error('Session Plan RPC params are invalid.')
      }
      return this.planService.call({
        projectId: params.projectId,
        sessionId: params.sessionId,
        operation: params.operation as 'generate' | 'approve' | 'reject' | 'updateStepStatus',
        input: params.input
      })
    }

    if (method === 'resolveNotebookInput') {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
      const inputRunLeaseId =
        typeof params.inputRunLeaseId === 'string' ? params.inputRunLeaseId : ''
      const sourceKind = params.sourceKind
      const inputFileVersionId = params.inputFileVersionId
      if (
        !sessionId ||
        !inputRunLeaseId ||
        (sourceKind !== 'upload-version' && sourceKind !== 'artifact-version') ||
        typeof inputFileVersionId !== 'string'
      ) {
        throw new Error(
          'Notebook input resolution requires sessionId, inputRunLeaseId, sourceKind and inputFileVersionId.'
        )
      }
      const leases = this.activeInputRunLeases.get(sessionId)
      if (!leases || leases.size === 0) {
        throw new Error('Notebook input resolution requires an active run lease.')
      }
      const lease = [...leases].find(
        (candidate) => this.inputRunLeaseIds.get(candidate) === inputRunLeaseId
      )
      if (!lease) {
        throw new Error('Notebook input resolution does not match an active run lease.')
      }
      const registered = lease
        .getRunInputFiles()
        .some(
          (input) =>
            input.sourceKind === sourceKind && input.inputFileVersionId === inputFileVersionId
        )
      if (!registered) {
        throw new Error(`Notebook input is not registered for this run: ${inputFileVersionId}`)
      }
      return {
        path: await lease.resolve({ sourceKind, inputFileVersionId })
      }
    }

    // mcpCall carries no runtime routing fields, so it bypasses assertSessionParams below. It does
    // forward the caller's session id (already alias-resolved above) as call context so a local tool
    // handler can attribute side effects to the session that invoked it.
    if (method === 'mcpCall') {
      if (!this.connectorService) throw new Error('Connector service is not configured.')
      const server = typeof params.server === 'string' ? params.server : ''
      const toolMethod = typeof params.method === 'string' ? params.method : ''
      const args = isRecord(params.args) ? params.args : {}
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined
      const projectId = typeof params.projectId === 'string' ? params.projectId : undefined
      return this.connectorService.call(server, toolMethod, args, {
        sessionId,
        ...(projectId ? { projectId } : {}),
        origin: 'agent',
        ...(sessionId && this.sessionSpecialists.get(sessionId)
          ? { specialistId: this.sessionSpecialists.get(sessionId) }
          : {})
      })
    }

    // computeCall routes compute API operations to ComputeService. Ownership comes only from the
    // session-bound RPC capability; snake_case owner fields in the agent-controlled body are never
    // accepted as authority.
    if (method === 'computeCall') {
      if (!this.computeService) throw new Error('Compute service is not configured.')
      const op = typeof params.op === 'string' ? params.op : ''
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
      const projectId = typeof params.projectId === 'string' ? params.projectId : ''
      if (op === 'call_command') {
        const providerId = typeof params.provider_id === 'string' ? params.provider_id : ''
        const cmd = typeof params.cmd === 'string' ? params.cmd : ''
        const intent = typeof params.intent === 'string' ? params.intent : ''
        const loginShell = typeof params.login_shell === 'boolean' ? params.login_shell : true
        const timeoutSeconds =
          typeof params.timeout_seconds === 'number' ? params.timeout_seconds : undefined
        const context = sessionId && projectId ? { sessionId, projectId } : undefined
        try {
          return await this.computeService.callCommand(
            providerId,
            cmd,
            intent,
            loginShell,
            timeoutSeconds,
            context
          )
        } catch (err) {
          // Re-throw compute call errors as structured error objects so the Python shim can
          // distinguish them from unexpected failures.
          if (err instanceof Error && 'computeCallError' in err) {
            throw new Error(
              JSON.stringify((err as Error & { computeCallError: unknown }).computeCallError)
            )
          }
          throw err
        }
      }

      // op='list' — returns all registered compute hosts for agent discovery (design.md §5).
      if (op === 'list') {
        return this.computeService.list()
      }

      // op='details' — agent-facing read/append/replace for host knowledge docs (design.md §5).
      // All writes set author='agent' so the repository records detailsUpdatedBy correctly.
      if (op === 'details') {
        const providerId = typeof params.provider_id === 'string' ? params.provider_id : ''
        const mode = typeof params.mode === 'string' ? params.mode : 'read'
        if (mode === 'read') {
          return this.computeService.getDetails(providerId)
        }
        if (mode === 'append') {
          const text = typeof params.text === 'string' ? params.text : ''
          await this.computeService.appendDetails(providerId, { text, author: 'agent' })
          return { ok: true }
        }
        if (mode === 'replace') {
          const text = typeof params.text === 'string' ? params.text : ''
          const oldText = typeof params.old_text === 'string' ? params.old_text : ''
          await this.computeService.replaceDetails(providerId, { text, oldText, author: 'agent' })
          return { ok: true }
        }
        throw new Error(`Unknown details mode: ${mode}`)
      }

      // op='download' — agent-initiated file download to session-cache (design.md §5).
      // Approval gate fires inside ComputeService.download() before scp starts.
      if (op === 'download') {
        const providerId = typeof params.provider_id === 'string' ? params.provider_id : ''
        const remotePath = typeof params.remote_path === 'string' ? params.remote_path : ''
        const context = sessionId && projectId ? { sessionId, projectId } : undefined
        return this.computeService.download(
          providerId,
          remotePath,
          { kind: 'session-cache' },
          context
        )
      }

      // op='submit_job' — non-blocking job submission (design.md §3a).
      // Approval fires inside ComputeService.submitJob() before any DB write or SSH.
      if (op === 'submit_job') {
        const providerId = typeof params.provider_id === 'string' ? params.provider_id : ''
        const intent = typeof params.intent === 'string' ? params.intent : ''
        const command = typeof params.command === 'string' ? params.command : ''
        const options = {
          environment: typeof params.environment === 'string' ? params.environment : undefined,
          resourceRequest: isRecord(params.resources)
            ? JSON.stringify(params.resources)
            : undefined,
          inputs: Array.isArray(params.inputs) ? (params.inputs as unknown[]) : undefined,
          outputManifest: Array.isArray(params.outputs)
            ? JSON.stringify(params.outputs)
            : undefined,
          harvestConfig: isRecord(params.harvest) ? JSON.stringify(params.harvest) : undefined,
          timeoutSeconds:
            typeof params.timeout_seconds === 'number' ? params.timeout_seconds : undefined,
          workspaceCwd: typeof params.workspace_cwd === 'string' ? params.workspace_cwd : undefined
        }
        try {
          return await this.computeService.submitJob(providerId, intent, command, options, {
            sessionId,
            projectId
          })
        } catch (err) {
          // Re-throw compute call errors as structured error objects so the JS shim can parse them.
          if (err instanceof Error && 'computeCallError' in err) {
            throw new Error(
              JSON.stringify((err as Error & { computeCallError: unknown }).computeCallError)
            )
          }
          throw err
        }
      }

      // op='job_status' — non-blocking read from DB (no SSH) (design.md §3a).
      if (op === 'job_status') {
        const jobId = typeof params.job_id === 'string' ? params.job_id : ''
        return this.computeService.getJobStatus(jobId)
      }

      // op='job_result' — full JobResult (spec §11.4, design §9). Non-blocking query: reads DB
      // row + scans the local harvest directory. No SSH, no harvest trigger (issue 04).
      if (op === 'job_result') {
        const jobId = typeof params.job_id === 'string' ? params.job_id : ''
        return this.computeService.getJobResult(jobId)
      }

      // op='list_compute' — returns session-enabled hosts (design.md §15.1, issue 06).
      // Differs from op='list' (all registered hosts): this returns only hosts the user enabled for
      // this conversation via the ComputeHostSelector. Session id comes from COMPUTE_SESSION_ID in
      // the repl spawn env (same passthrough used by submit_job / call_command).
      if (op === 'list_compute') {
        return this.computeService.getEnabledComputeHosts(sessionId)
      }

      // op='set_concurrency_limit' — set session-level concurrency limit (Phase 3c, issue 05).
      // Limits the number of non-terminal jobs across all providers in this session. Jobs exceeding
      // the limit enter 'queued' state and auto-dispatch when slots free up.
      if (op === 'set_concurrency_limit') {
        const limit = typeof params.limit === 'number' ? params.limit : 0
        return this.computeService.setSessionConcurrencyLimit(sessionId, limit)
      }

      // op='concurrency_status' — query session concurrency status (Phase 3c, issue 05).
      // Returns session_limit (user-set or null), active_count (non-terminal jobs in session),
      // queued_count (queued jobs in session), and provider_ceilings (per-provider hard limits).
      if (op === 'concurrency_status') {
        return this.computeService.getSessionConcurrencyStatus(sessionId)
      }

      throw new Error(`Unknown computeCall op: ${op}`)
    }

    // agentsCall: host.agents control-plane SDK (issue 02). Routes operations to the AgentsService
    // dispatcher.
    //
    // TRUSTED CONTROL IDENTITY: handleRequest authenticates a dedicated session-bound capability,
    // replaces request-body session/turn/control-generation/tool fields from that capability's active
    // executeControl binding, and rejects this method through the server master token. The fields
    // read below are therefore application-owned metadata rather than sandbox parameters.
    //
    // DISPATCH SEPARATION: this route owns ONLY auth + sandbox injection. It strips every reserved
    // routing/identity/switch key (AGENTS_RESERVED_PARAM_KEYS in src/shared/agents-contract.ts) and
    // forwards the op + sanitized params + trusted session to AgentsService.read() (which delegates
    // to the extensible dispatch()). Adding a new operation never touches this path — see
    // AgentsService.dispatch's extension-point comment.
    if (method === 'agentsCall') {
      if (!this.agentsService) throw new Error('Agents service is not configured.')
      const sessionId = typeof params.session_id === 'string' ? params.session_id : undefined
      const toolInvocationId =
        typeof params.control_invocation_id === 'string' ? params.control_invocation_id : undefined
      const resolvedSessionId = sessionId
        ? (this.sessionAliases.get(sessionId) ?? sessionId)
        : undefined
      const provenanceContext = resolvedSessionId
        ? this.artifactProvenanceContexts.get(resolvedSessionId)
        : undefined
      const projectId = resolvedSessionId
        ? this.activeTurnProjectIds.get(resolvedSessionId)
        : undefined
      const registeredInputs =
        provenanceContext && projectId && resolvedSessionId
          ? this.inputRegistry?.getTurnInputs({
              projectId,
              appSessionId: resolvedSessionId,
              promptMessageId: provenanceContext.promptMessageId
            })
          : undefined
      const turnId = typeof params.turn_id === 'string' ? params.turn_id : undefined
      const controlInvocationGeneration =
        typeof params.control_invocation_generation === 'number'
          ? params.control_invocation_generation
          : undefined
      const op = typeof params.op === 'string' ? params.op : ''
      // Strip every reserved routing/identity/switch key before forwarding. The AgentsService and
      // its injected approval/switch seams only ever see the op + their own snake_case params; the
      // trusted session identity stays in the server context (NOT taken from the forwarded params).
      // Sandbox-supplied values for specialist_id, target_specialist_id, reconfigure, etc. are
      // provably ignored — note that session_id above is intentionally read from the request as the
      // trusted identity, not from the forwarded op-params.
      const strippedParams = stripAgentsReservedParams(params)
      const {
        provenanceContext: _provenanceContext,
        registeredInputFiles: _registeredInputFiles,
        inputRunLeaseId: _inputRunLeaseId,
        ...rest
      } = strippedParams
      void _provenanceContext
      void _registeredInputFiles
      void _inputRunLeaseId
      return this.agentsService.read(
        { op, params: rest },
        turnId && controlInvocationGeneration !== undefined && toolInvocationId
          ? {
              sessionId: resolvedSessionId,
              turnId,
              controlInvocationGeneration,
              toolInvocationId,
              ...(provenanceContext
                ? {
                    originatingTurnId: provenanceContext.promptMessageId,
                    originatingUserMessageId: provenanceContext.promptMessageId
                  }
                : {}),
              attachmentIds:
                registeredInputs
                  ?.filter((input) => input.sourceKind === 'upload-version')
                  .map((input) => input.sourceFileId) ?? [],
              artifactIds:
                registeredInputs
                  ?.filter((input) => input.sourceKind === 'artifact-version')
                  .map((input) => input.sourceFileId) ?? []
            }
          : { sessionId: resolvedSessionId }
      )
    }

    const handler = resolveNotebookLocalRpcHandler(this.service, method, params)

    const projectId =
      typeof params.sessionId === 'string'
        ? this.activeTurnProjectIds.get(params.sessionId)
        : undefined
    const provenanceContext = params.provenanceContext
    const opensInputRun = opensNotebookInputRun(method)
    if (
      opensInputRun &&
      projectId &&
      isRecord(provenanceContext) &&
      typeof provenanceContext.promptMessageId === 'string' &&
      this.inputRegistry?.openRun
    ) {
      const sessionId = params.sessionId as string
      const lease = await this.inputRegistry.openRun({
        projectId,
        appSessionId: sessionId,
        promptMessageId: provenanceContext.promptMessageId
      })
      const leases = this.activeInputRunLeases.get(sessionId) ?? new Set<NotebookInputRunLease>()
      const inputRunLeaseId = randomUUID()
      leases.add(lease)
      this.inputRunLeaseIds.set(lease, inputRunLeaseId)
      this.activeInputRunLeases.set(sessionId, leases)
      try {
        return await handler({
          ...params,
          registeredInputFiles: lease.getRunInputFiles(),
          inputRunLeaseId
        })
      } finally {
        lease.close()
        leases.delete(lease)
        this.inputRunLeaseIds.delete(lease)
        if (leases.size === 0) this.activeInputRunLeases.delete(sessionId)
      }
    }

    return handler(params)
  }

  // Rewrites the temporary notebook session id to the final ACP session id when needed.
  private resolveSessionAlias(params: Record<string, unknown>): Record<string, unknown> {
    const sessionId = params.sessionId

    if (typeof sessionId !== 'string') {
      return params
    }

    const resolvedSessionId = this.sessionAliases.get(sessionId) ?? sessionId
    const provenanceContext = this.artifactProvenanceContexts.get(resolvedSessionId)
    const projectId = this.activeTurnProjectIds.get(resolvedSessionId)
    const registeredInputFiles =
      provenanceContext && projectId
        ? this.inputRegistry?.getTurnInputs({
            projectId,
            appSessionId: resolvedSessionId,
            promptMessageId: provenanceContext.promptMessageId
          })
        : undefined

    return {
      ...params,
      sessionId: resolvedSessionId,
      ...(provenanceContext ? { provenanceContext } : {}),
      ...(registeredInputFiles ? { registeredInputFiles } : {})
    }
  }
}

export { NotebookLocalRpcServer }
export type { NotebookLocalRpcServerOptions }
