import type { McpServer } from '@agentclientprotocol/sdk'

import type { AgentFramework } from '../agent-framework'
import {
  canonicalAppMcpServerName,
  modelFacingAppMcpServerName
} from '../agent-framework/app-mcp-names'
import {
  ARTIFACT_MCP_SERVER_NAME,
  createArtifactMcpServerConfig,
  type ArtifactMcpEnvironment
} from '../artifacts/mcp-server'
import { getArtifactCurrentRunFilePath } from '../artifacts/repository'
import { chemistryToolsEnabled } from '../chemistry/tools-switch'
import { createLogger, diagnosticErrorFields } from '../logger'
import {
  NOTEBOOK_MCP_SERVER_NAME,
  createNotebookMcpServerConfig,
  type NotebookMcpEnvironment,
  type NotebookRpcConnection
} from '../notebook/mcp-server'
import {
  SKILL_IMPORT_MCP_SERVER_NAME,
  createSkillImportMcpServerConfig,
  type SkillImportMcpEnvironment,
  type SkillImportRpcConnection
} from '../skills/mcp-server'
import {
  PLAN_MCP_SERVER_NAME,
  createPlanMcpServerConfig,
  type PlanMcpEnvironment
} from '../session-plan/plan-mcp-server'
import type { MemoryMcpEnvironment, MemoryRpcConnection } from '../settings/memory-mcp-server'
import { MEMORY_MCP_SERVER_NAME, createMemoryMcpServerConfig } from '../settings/memory-mcp-server'
import type {
  ContextSummaryMcpEnvironment,
  ContextSummaryRpcConnection
} from '../settings/context-summary-mcp-server'
import {
  CONTEXT_SUMMARY_MCP_SERVER_NAME,
  createContextSummaryMcpServerConfig
} from '../settings/context-summary-mcp-server'
import type { RoutineMcpEnvironment, RoutineRpcConnection } from '../settings/routine-mcp-server'
import type { GoalMcpEnvironment, GoalRpcConnection } from '../goals/goal-mcp-server'
import {
  ROUTINE_MCP_SERVER_NAME,
  createRoutineMcpServerConfig
} from '../settings/routine-mcp-server'
import { GOAL_MCP_SERVER_NAME, createGoalMcpServerConfig } from '../goals/goal-mcp-server'
import type { EndpointMcpEnvironment, EndpointRpcConnection } from '../settings/endpoint-mcp-server'
import type {
  AnnotationMcpEnvironment,
  AnnotationRpcConnection
} from '../settings/annotation-mcp-server'
import type { PdfMcpEnvironment, PdfRpcConnection } from '../settings/pdf-mcp-server'
import type { FigureMcpEnvironment, FigureRpcConnection } from '../settings/figure-mcp-server'
import type {
  HostQueryMcpEnvironment,
  HostQueryRpcConnection
} from '../settings/host-query-mcp-server'
import {
  ENDPOINT_MCP_SERVER_NAME,
  createEndpointMcpServerConfig
} from '../settings/endpoint-mcp-server'
import {
  ANNOTATION_MCP_SERVER_NAME,
  createAnnotationMcpServerConfig
} from '../settings/annotation-mcp-server'
import { PDF_MCP_SERVER_NAME, createPdfMcpServerConfig } from '../settings/pdf-mcp-server'
import {
  KNOWLEDGE_MCP_SERVER_NAME,
  createKnowledgeMcpServerConfig
} from '../knowledge/knowledge-mcp-server'
import type {
  KnowledgeMcpEnvironment,
  KnowledgeRpcConnection
} from '../knowledge/knowledge-mcp-server'
import { FIGURE_MCP_SERVER_NAME, createFigureMcpServerConfig } from '../settings/figure-mcp-server'
import {
  HOST_QUERY_MCP_SERVER_NAME,
  createHostQueryMcpServerConfig
} from '../settings/host-query-mcp-server'
import { CHEMISTRY_MCP_SERVER_NAME, createChemistryMcpServerConfig } from '../chemistry/mcp-server'
import type { AgentMcpHttpHost } from './mcp-http-host'
import { resolveMcpTransport } from './mcp-transport-choice'
import {
  MCP_READINESS_PROBE_TIMEOUT_MS,
  runMcpReadinessProbe,
  shouldProbeMcpReadiness,
  summariseMcpReadiness
} from './mcp-readiness-probe'

const log = createLogger('acp')

export const CURRENT_PRIMARY_CAPABILITIES = [
  'artifacts',
  'notebook',
  'skill-import',
  'plan',
  'memory',
  'context-summary',
  'routine',
  'goal',
  'endpoint',
  'annotation',
  'pdf',
  'knowledge',
  'figure',
  'query',
  'chemistry',
  'host-agents'
] as const
const NOTEBOOK_CONTROL_RPC_METHODS = ['mcpCall', 'computeCall', 'agentsCall'] as const

export type SessionCapabilityName = (typeof CURRENT_PRIMARY_CAPABILITIES)[number]

export type SessionCapabilityPolicy = Readonly<{
  role: 'primary' | 'reviewer'
  // Delegation is deliberately explicit and denied for every currently shipped Session. Issue #458
  // can extend this input later without making prompts, identity text, or provider metadata authoritative.
  delegation: 'denied'
}>

export const CURRENT_PRIMARY_SESSION_CAPABILITY_POLICY: SessionCapabilityPolicy = Object.freeze({
  role: 'primary',
  delegation: 'denied'
})

export const REVIEWER_SESSION_CAPABILITY_POLICY: SessionCapabilityPolicy = Object.freeze({
  role: 'reviewer',
  delegation: 'denied'
})

export const policyAllowsSessionCapability = (
  policy: SessionCapabilityPolicy,
  capability: string
): capability is SessionCapabilityName =>
  policy.role === 'primary' &&
  policy.delegation === 'denied' &&
  (CURRENT_PRIMARY_CAPABILITIES as readonly string[]).includes(capability)

export type EffectiveSessionCapabilityDescriptor = Readonly<{
  role: SessionCapabilityPolicy['role']
  delegation: SessionCapabilityPolicy['delegation']
  transport: 'stdio' | 'http' | 'none'
  capabilities: readonly SessionCapabilityName[]
  canonicalMcpServerNames: readonly string[]
  modelFacingMcpServerNames: readonly string[]
  controlRpcMethods: readonly string[]
}>

type SessionCapabilityRoutingIds = Readonly<{
  artifact: string
  notebook: string
  skillImport: string
  plan: string
  memory: string
  contextSummary: string
  routine: string
  goal: string
  endpoint: string
  annotation: string
  pdf: string
  knowledge: string
  figure: string
  query: string
  chemistry: string
}>

export type SessionCapabilityArtifactOptions = {
  dataRoot: string
  projectName: string
  mcpEntryPath: string
  mcpCommand?: string
  getRpcConnection?: () => Promise<NotebookRpcConnection>
}

export type SessionCapabilityNotebookOptions = {
  projectName: string
  mcpEntryPath: string
  mcpCommand?: string
  getRpcConnection?: (binding: {
    sessionId: string
    projectId: string
  }) => Promise<NotebookRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
  releaseSessionCapabilities?: (sessionId: string) => void
}

export type SessionCapabilitySkillImportOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  // Framework config root containing `skills/`; passed to the skill MCP child for app-owned
  // conversational skill creation.
  configDir?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string }) => Promise<SkillImportRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
  releaseSessionCapabilities?: (sessionId: string) => void
}

export type SessionCapabilityPlanOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  getRpcConnection: (binding: {
    sessionId: string
    projectId: string
  }) => Promise<NotebookRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityMemoryOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string }) => Promise<MemoryRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityContextSummaryOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string }) => Promise<ContextSummaryRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityRoutineOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string }) => Promise<RoutineRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}
export type SessionCapabilityGoalOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string }) => Promise<GoalRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityEndpointOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string }) => Promise<EndpointRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityAnnotationOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: {
    sessionId: string
    projectId: string
  }) => Promise<AnnotationRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityPdfOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: { sessionId: string; projectId: string }) => Promise<PdfRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityKnowledgeOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: {
    sessionId: string
    projectId: string
  }) => Promise<KnowledgeRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityFigureOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: {
    sessionId: string
    projectId: string
  }) => Promise<FigureRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

export type SessionCapabilityQueryOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  isEnabled?: () => Promise<boolean>
  getRpcConnection: (binding: {
    sessionId: string
    projectId: string
  }) => Promise<HostQueryRpcConnection>
  registerSessionAlias?: (aliasSessionId: string, sessionId: string) => void
}

// Chemistry is the one capability with no RPC back into the app: the tools compute inside a Python
// interpreter that carries RDKit, so the only thing the owner supplies is where the server entry lives and
// which interpreter to use. `pythonPath` is the managed runtime's interpreter — pointing it anywhere else
// silently degrades every call to "RDKit is not available".
export type SessionCapabilityChemistryOptions = {
  mcpEntryPath: string
  mcpCommand?: string
  pythonPath?: string
}

type BuildSessionCapabilitiesRequest = {
  framework: Pick<AgentFramework, 'id' | 'acceptsStdioMcp' | 'acceptsHttpMcp'>
  nativeMcpEnabled: boolean
  bridgeMcpAliasesEnabled: boolean
  policy: SessionCapabilityPolicy
  routingIds: SessionCapabilityRoutingIds
  routingOwner: object
  provisionGeneration: number
  sessionCwd: string
  projectName: string
  onNotebookConnection?: (connection: NotebookRpcConnection) => void
  onSkillImportConnection?: (connection: SkillImportRpcConnection) => void
  onPlanConnection?: (connection: NotebookRpcConnection) => void
  onMemoryConnection?: (connection: MemoryRpcConnection) => void
  onContextSummaryConnection?: (connection: ContextSummaryRpcConnection) => void
  onRoutineConnection?: (connection: RoutineRpcConnection) => void
  onGoalConnection?: (connection: GoalRpcConnection) => void
  onEndpointConnection?: (connection: EndpointRpcConnection) => void
  onAnnotationConnection?: (connection: AnnotationRpcConnection) => void
  onPdfConnection?: (connection: PdfRpcConnection) => void
  onKnowledgeConnection?: (connection: KnowledgeRpcConnection) => void
  onFigureConnection?: (connection: FigureRpcConnection) => void
  onQueryConnection?: (connection: HostQueryRpcConnection) => void
}

type BuiltSessionCapabilities = Readonly<{
  mcpServers: McpServer[]
  descriptor: EffectiveSessionCapabilityDescriptor
}>

export type ProvisionSessionCapabilitiesRequest = Omit<
  BuildSessionCapabilitiesRequest,
  | 'routingIds'
  | 'routingOwner'
  | 'provisionGeneration'
  | 'onNotebookConnection'
  | 'onSkillImportConnection'
  | 'onPlanConnection'
> & {
  stableAppSessionId?: string
}

export type SessionCapabilityOwnershipFacts = Readonly<{
  ownsStableIdentity: boolean
}>

export type SessionCapabilityProvision = Readonly<{
  mcpServers: McpServer[]
  descriptor: EffectiveSessionCapabilityDescriptor
  commit: (appSessionId: string) => void
  release: (ownershipFacts: SessionCapabilityOwnershipFacts) => void
}>

type CommitSessionCapabilitiesRequest = {
  appSessionId: string
  routingIds: SessionCapabilityRoutingIds
  descriptor: EffectiveSessionCapabilityDescriptor
  notebookRelease?: () => void
  skillImportRelease?: () => void
  planRelease?: () => void
  memoryRelease?: () => void
  contextSummaryRelease?: () => void
  routineRelease?: () => void
  goalRelease?: () => void
  endpointRelease?: () => void
  annotationRelease?: () => void
  pdfRelease?: () => void
  figureRelease?: () => void
  queryRelease?: () => void
}

type RevokeProvisionalSessionCapabilitiesRequest = {
  routingIds: readonly (string | undefined)[]
  usedHttpTransport: boolean
  notebookSessionId?: string
  notebookRelease?: () => void
  skillImportRelease?: () => void
  planRelease?: () => void
  memoryRelease?: () => void
  contextSummaryRelease?: () => void
  routineRelease?: () => void
  goalRelease?: () => void
  endpointRelease?: () => void
  annotationRelease?: () => void
  pdfRelease?: () => void
  figureRelease?: () => void
  queryRelease?: () => void
  ownsStableIdentity: boolean
}

type SessionCapabilityOwnerOptions = {
  artifacts?: SessionCapabilityArtifactOptions
  notebook?: SessionCapabilityNotebookOptions
  skillImport?: SessionCapabilitySkillImportOptions
  plan?: SessionCapabilityPlanOptions
  memory?: SessionCapabilityMemoryOptions
  contextSummary?: SessionCapabilityContextSummaryOptions
  routine?: SessionCapabilityRoutineOptions
  goal?: SessionCapabilityGoalOptions
  endpoints?: SessionCapabilityEndpointOptions
  annotations?: SessionCapabilityAnnotationOptions
  pdf?: SessionCapabilityPdfOptions
  knowledge?: SessionCapabilityKnowledgeOptions
  figure?: SessionCapabilityFigureOptions
  query?: SessionCapabilityQueryOptions
  chemistry?: SessionCapabilityChemistryOptions
  mcpHttpHost?: AgentMcpHttpHost
}

const freezeDescriptor = (
  descriptor: Omit<
    EffectiveSessionCapabilityDescriptor,
    'capabilities' | 'canonicalMcpServerNames' | 'modelFacingMcpServerNames' | 'controlRpcMethods'
  > & {
    capabilities: SessionCapabilityName[]
    canonicalMcpServerNames: string[]
    modelFacingMcpServerNames: string[]
    controlRpcMethods: string[]
  }
): EffectiveSessionCapabilityDescriptor =>
  Object.freeze({
    ...descriptor,
    capabilities: Object.freeze([...descriptor.capabilities]),
    canonicalMcpServerNames: Object.freeze([...descriptor.canonicalMcpServerNames]),
    modelFacingMcpServerNames: Object.freeze([...descriptor.modelFacingMcpServerNames]),
    controlRpcMethods: Object.freeze([...descriptor.controlRpcMethods])
  })

const safeLogError = (message: string, fields: Record<string, unknown>): void => {
  try {
    log.error(message, fields)
  } catch {
    /* cleanup must not be interrupted by diagnostics */
  }
}

// The split the readiness budget should have had from the start: a session's first turn needs artifacts,
// notebook, plan, memory and context-summary. Routine, goal, endpoint, annotation, pdf, knowledge, figure and
// host-query are attached for work that may never happen in that session — and on a loaded machine they
// compete with the five above for one startup budget.
const FIRST_SCREEN_MCP_SERVER_NAMES: readonly string[] = [
  ARTIFACT_MCP_SERVER_NAME,
  NOTEBOOK_MCP_SERVER_NAME,
  PLAN_MCP_SERVER_NAME,
  MEMORY_MCP_SERVER_NAME,
  CONTEXT_SUMMARY_MCP_SERVER_NAME
]
// Same canonicalisation the attach check uses (`-` and `_` are the same server to the agent), so a name
// that differs only in punctuation can never land in the wrong group.
const canonicalServerKey = (name: string): string => name.replace(/-/gu, '_')
const FIRST_SCREEN_MCP_SERVERS = new Set(FIRST_SCREEN_MCP_SERVER_NAMES.map(canonicalServerKey))

const deferredServerNames = (servers: readonly McpServer[]): string[] =>
  servers
    .map((server) => server.name)
    .filter((name) => !FIRST_SCREEN_MCP_SERVERS.has(canonicalServerKey(name)))

export class AcpSessionCapabilityOwner {
  private readonly artifactRoutingIds = new Map<string, string>()
  private readonly notebookRoutingIds = new Map<string, string>()
  private readonly notebookCapabilityReleases = new Map<string, () => void>()
  private readonly skillImportRoutingIds = new Map<string, string>()
  private readonly skillImportCapabilityReleases = new Map<string, () => void>()
  private readonly planRoutingIds = new Map<string, string>()
  private readonly planCapabilityReleases = new Map<string, () => void>()
  private readonly descriptors = new Map<string, EffectiveSessionCapabilityDescriptor>()
  private readonly committedSessionIds = new Set<string>()
  private readonly provisionalRoutingOwners = new Map<string, object>()
  private provisionalGeneration = 0
  private artifactSessionSequence = 0
  private notebookSessionSequence = 0
  private skillImportSessionSequence = 0
  private planSessionSequence = 0
  private memorySessionSequence = 0
  private contextSummarySessionSequence = 0
  private routineSessionSequence = 0
  private goalSessionSequence = 0
  private endpointSessionSequence = 0
  private annotationSessionSequence = 0
  private pdfSessionSequence = 0
  private knowledgeSessionSequence = 0
  private figureSessionSequence = 0
  private querySessionSequence = 0
  private skillImportEnabled = true

  constructor(private readonly options: SessionCapabilityOwnerOptions) {}

  async provision(
    request: ProvisionSessionCapabilitiesRequest
  ): Promise<SessionCapabilityProvision> {
    const routingIds = this.createRoutingIds(request.stableAppSessionId)
    const routingOwner = this.trackProvisionalRoutingOwner(routingIds)
    const provisionGeneration = this.provisionalGeneration
    let notebookRelease: (() => void) | undefined
    let skillImportRelease: (() => void) | undefined
    let planRelease: (() => void) | undefined
    let memoryRelease: (() => void) | undefined
    let contextSummaryRelease: (() => void) | undefined
    let routineRelease: (() => void) | undefined
    let goalRelease: (() => void) | undefined
    let endpointRelease: (() => void) | undefined
    let annotationRelease: (() => void) | undefined
    let pdfRelease: (() => void) | undefined
    let figureRelease: (() => void) | undefined
    let queryRelease: (() => void) | undefined
    let built: BuiltSessionCapabilities
    try {
      built = await this.build({
        framework: request.framework,
        nativeMcpEnabled: request.nativeMcpEnabled,
        bridgeMcpAliasesEnabled: request.bridgeMcpAliasesEnabled,
        policy: request.policy,
        routingIds,
        routingOwner,
        provisionGeneration,
        sessionCwd: request.sessionCwd,
        projectName: request.projectName,
        onNotebookConnection: (connection) => {
          notebookRelease = connection.release
        },
        onSkillImportConnection: (connection) => {
          skillImportRelease = connection.release
        },
        onPlanConnection: (connection) => {
          planRelease = connection.release
        },
        onMemoryConnection: (connection) => {
          memoryRelease = connection.release
        },
        onContextSummaryConnection: (connection) => {
          contextSummaryRelease = connection.release
        },
        onRoutineConnection: (connection) => {
          routineRelease = connection.release
        },
        onGoalConnection: (connection) => {
          goalRelease = connection.release
        },
        onEndpointConnection: (connection) => {
          endpointRelease = connection.release
        },
        onAnnotationConnection: (connection) => {
          annotationRelease = connection.release
        },
        onPdfConnection: (connection) => {
          pdfRelease = connection.release
        },
        onFigureConnection: (connection) => {
          figureRelease = connection.release
        },
        onQueryConnection: (connection) => {
          queryRelease = connection.release
        }
      })
    } catch (error) {
      const ownsStableIdentity = this.ownsProvisionalRoutingIds(routingIds, routingOwner)
      this.revokeProvisional({
        routingIds: [
          routingIds.artifact,
          routingIds.notebook,
          routingIds.skillImport,
          routingIds.plan,
          routingIds.memory,
          routingIds.contextSummary,
          routingIds.routine,
          routingIds.goal,
          routingIds.endpoint,
          routingIds.annotation,
          routingIds.pdf,
          routingIds.figure,
          routingIds.query
        ],
        usedHttpTransport: ownsStableIdentity && !request.framework.acceptsStdioMcp,
        notebookSessionId: routingIds.notebook || undefined,
        notebookRelease,
        skillImportRelease,
        planRelease,
        contextSummaryRelease,
        routineRelease,
        goalRelease,
        endpointRelease,
        annotationRelease,
        pdfRelease,
        figureRelease,
        queryRelease,
        ownsStableIdentity
      })
      this.finishProvisionalRoutingOwner(routingIds, routingOwner)
      throw error
    }
    let terminal = false

    return Object.freeze({
      ...built,
      commit: (appSessionId: string): void => {
        if (terminal) return
        terminal = true
        const ownsRoutingIds = this.ownsProvisionalRoutingIds(routingIds, routingOwner)
        if (provisionGeneration !== this.provisionalGeneration) {
          this.revokeProvisional({
            routingIds: [
              routingIds.artifact,
              routingIds.notebook,
              routingIds.skillImport,
              routingIds.plan,
              routingIds.memory,
              routingIds.contextSummary,
              routingIds.routine,
              routingIds.goal,
              routingIds.endpoint,
              routingIds.annotation,
              routingIds.pdf,
              routingIds.figure,
              routingIds.query
            ],
            usedHttpTransport: ownsRoutingIds && !request.framework.acceptsStdioMcp,
            notebookSessionId: routingIds.notebook || undefined,
            notebookRelease,
            skillImportRelease,
            planRelease,
            memoryRelease,
            contextSummaryRelease,
            routineRelease,
            goalRelease,
            endpointRelease,
            annotationRelease,
            pdfRelease,
            figureRelease,
            queryRelease,
            ownsStableIdentity: ownsRoutingIds
          })
          this.finishProvisionalRoutingOwner(routingIds, routingOwner)
          throw new Error('ACP session capability provision was superseded.')
        }
        if (!ownsRoutingIds) {
          this.revokeProvisional({
            routingIds: [],
            usedHttpTransport: false,
            notebookSessionId: routingIds.notebook || undefined,
            notebookRelease,
            skillImportRelease,
            planRelease,
            memoryRelease,
            contextSummaryRelease,
            routineRelease,
            goalRelease,
            endpointRelease,
            annotationRelease,
            pdfRelease,
            figureRelease,
            queryRelease,
            ownsStableIdentity: false
          })
          this.finishProvisionalRoutingOwner(routingIds, routingOwner)
          throw new Error('ACP session capability provision was superseded.')
        }
        this.commit({
          appSessionId,
          routingIds,
          descriptor: built.descriptor,
          notebookRelease,
          skillImportRelease,
          planRelease,
          memoryRelease,
          contextSummaryRelease,
          routineRelease,
          goalRelease,
          endpointRelease,
          annotationRelease,
          pdfRelease,
          figureRelease,
          queryRelease
        })
        this.finishProvisionalRoutingOwner(routingIds, routingOwner)
      },
      release: (ownershipFacts: SessionCapabilityOwnershipFacts): void => {
        if (terminal) return
        terminal = true
        const ownsStableIdentity =
          ownershipFacts.ownsStableIdentity &&
          this.ownsProvisionalRoutingIds(routingIds, routingOwner)
        this.revokeProvisional({
          routingIds: [
            routingIds.artifact,
            routingIds.notebook,
            routingIds.skillImport,
            routingIds.plan,
            routingIds.memory,
            routingIds.contextSummary,
            routingIds.routine,
            routingIds.goal,
            routingIds.endpoint,
            routingIds.annotation,
            routingIds.pdf,
            routingIds.figure,
            routingIds.query
          ],
          usedHttpTransport: ownsStableIdentity && !request.framework.acceptsStdioMcp,
          notebookSessionId: routingIds.notebook || undefined,
          notebookRelease,
          skillImportRelease,
          planRelease,
          memoryRelease,
          contextSummaryRelease,
          routineRelease,
          goalRelease,
          endpointRelease,
          annotationRelease,
          pdfRelease,
          figureRelease,
          queryRelease,
          ownsStableIdentity
        })
        this.finishProvisionalRoutingOwner(routingIds, routingOwner)
      }
    })
  }

  private createRoutingIds(stableAppSessionId?: string): SessionCapabilityRoutingIds {
    if (stableAppSessionId) {
      return Object.freeze({
        artifact: this.options.artifacts ? stableAppSessionId : '',
        notebook: this.options.notebook ? stableAppSessionId : '',
        skillImport: this.options.skillImport ? stableAppSessionId : '',
        plan: this.options.plan ? stableAppSessionId : '',
        memory: this.options.memory ? stableAppSessionId : '',
        contextSummary: this.options.contextSummary ? stableAppSessionId : '',
        routine: this.options.routine ? stableAppSessionId : '',
        goal: this.options.goal ? stableAppSessionId : '',
        endpoint: this.options.endpoints ? stableAppSessionId : '',
        annotation: this.options.annotations ? stableAppSessionId : '',
        pdf: this.options.pdf ? stableAppSessionId : '',
        knowledge: this.options.knowledge ? stableAppSessionId : '',
        figure: this.options.figure ? stableAppSessionId : '',
        query: this.options.query ? stableAppSessionId : '',
        chemistry: this.options.chemistry ? stableAppSessionId : ''
      })
    }

    const timestamp = Date.now()
    if (this.options.artifacts) this.artifactSessionSequence += 1
    if (this.options.notebook) this.notebookSessionSequence += 1
    if (this.options.skillImport) this.skillImportSessionSequence += 1
    if (this.options.plan) this.planSessionSequence += 1
    if (this.options.memory) this.memorySessionSequence += 1
    if (this.options.contextSummary) this.contextSummarySessionSequence += 1
    if (this.options.routine) this.routineSessionSequence += 1
    if (this.options.goal) this.goalSessionSequence += 1
    if (this.options.endpoints) this.endpointSessionSequence += 1
    if (this.options.annotations) this.annotationSessionSequence += 1
    if (this.options.pdf) this.pdfSessionSequence += 1
    if (this.options.knowledge) this.knowledgeSessionSequence += 1
    if (this.options.figure) this.figureSessionSequence += 1
    if (this.options.query) this.querySessionSequence += 1

    return Object.freeze({
      artifact: this.options.artifacts
        ? `artifact-session-${timestamp}-${this.artifactSessionSequence}`
        : '',
      notebook: this.options.notebook
        ? `notebook-session-${timestamp}-${this.notebookSessionSequence}`
        : '',
      skillImport: this.options.skillImport
        ? `skill-import-session-${timestamp}-${this.skillImportSessionSequence}`
        : '',
      plan: this.options.plan ? `plan-session-${timestamp}-${this.planSessionSequence}` : '',
      memory: this.options.memory
        ? `memory-session-${timestamp}-${this.memorySessionSequence}`
        : '',
      contextSummary: this.options.contextSummary
        ? `context-summary-session-${timestamp}-${this.contextSummarySessionSequence}`
        : '',
      routine: this.options.routine
        ? `routine-session-${timestamp}-${this.routineSessionSequence}`
        : '',
      goal: this.options.goal ? `goal-session-${timestamp}-${this.goalSessionSequence}` : '',
      endpoint: this.options.endpoints
        ? `endpoint-session-${timestamp}-${this.endpointSessionSequence}`
        : '',
      annotation: this.options.annotations
        ? `annotation-session-${timestamp}-${this.annotationSessionSequence}`
        : '',
      pdf: this.options.pdf ? `pdf-session-${timestamp}-${this.pdfSessionSequence}` : '',
      knowledge: this.options.knowledge
        ? `knowledge-session-${timestamp}-${this.knowledgeSessionSequence}`
        : '',
      figure: this.options.figure
        ? `figure-session-${timestamp}-${this.figureSessionSequence}`
        : '',
      query: this.options.query ? `query-session-${timestamp}-${this.querySessionSequence}` : '',
      chemistry: this.options.chemistry ? `chemistry-session-${timestamp}` : ''
    })
  }

  private async build(request: BuildSessionCapabilitiesRequest): Promise<BuiltSessionCapabilities> {
    // The app-side half of the readiness chain: how long IT took to assemble and hand over the server
    // configs. The agent's own budget covers only what happens after this point, so without this number a
    // `RequestError -32603` cannot be split into "we were slow to hand over" vs "they were slow to boot".
    const buildStartedAt = Date.now()
    const transport = resolveMcpTransport({
      acceptsStdioMcp: request.framework.acceptsStdioMcp,
      acceptsHttpMcp: request.framework.acceptsHttpMcp,
      httpHostAvailable: this.options.mcpHttpHost !== undefined
    })
    const artifactsAllowed =
      policyAllowsSessionCapability(request.policy, 'artifacts') &&
      (request.nativeMcpEnabled || request.bridgeMcpAliasesEnabled)
    const notebookAllowed = policyAllowsSessionCapability(request.policy, 'notebook')
    const skillImportAllowed = policyAllowsSessionCapability(request.policy, 'skill-import')
    const planAllowed = policyAllowsSessionCapability(request.policy, 'plan')
    const memoryAllowed = policyAllowsSessionCapability(request.policy, 'memory')
    const contextSummaryAllowed = policyAllowsSessionCapability(request.policy, 'context-summary')
    const routineAllowed = policyAllowsSessionCapability(request.policy, 'routine')
    const goalAllowed = policyAllowsSessionCapability(request.policy, 'goal')
    const endpointAllowed = policyAllowsSessionCapability(request.policy, 'endpoint')
    const annotationAllowed = policyAllowsSessionCapability(request.policy, 'annotation')
    const pdfAllowed = policyAllowsSessionCapability(request.policy, 'pdf')
    const knowledgeAllowed = policyAllowsSessionCapability(request.policy, 'knowledge')
    const figureAllowed = policyAllowsSessionCapability(request.policy, 'figure')
    const queryAllowed = policyAllowsSessionCapability(request.policy, 'query')
    // The Tools switch decides whether a session is handed the chemistry server at all. It is read on
    // this path too, not only where the server is composed: composition runs once per process, so a
    // switch consulted there alone would need an app restart. The toggle retires the runtime
    // generation, and this function is what the fresh generation calls.
    const chemistryAllowed =
      policyAllowsSessionCapability(request.policy, 'chemistry') && chemistryToolsEnabled()

    const servers =
      transport === 'stdio'
        ? await this.buildStdioServers(request, {
            artifacts: artifactsAllowed,
            notebook: notebookAllowed,
            skillImport: skillImportAllowed,
            plan: planAllowed,
            memory: memoryAllowed,
            contextSummary: contextSummaryAllowed,
            routine: routineAllowed,
            goal: goalAllowed,
            endpoint: endpointAllowed,
            annotation: annotationAllowed,
            pdf: pdfAllowed,
            knowledge: knowledgeAllowed,
            figure: figureAllowed,
            query: queryAllowed,
            chemistry: chemistryAllowed
          })
        : transport === 'http'
          ? await this.buildHttpServers(request, {
              artifacts: artifactsAllowed,
              notebook: notebookAllowed,
              skillImport: skillImportAllowed,
              plan: planAllowed,
              memory: memoryAllowed,
              contextSummary: contextSummaryAllowed,
              routine: routineAllowed,
              goal: goalAllowed,
              endpoint: endpointAllowed,
              annotation: annotationAllowed,
              pdf: pdfAllowed,
              knowledge: knowledgeAllowed,
              figure: figureAllowed,
              query: queryAllowed,
              chemistry: chemistryAllowed
            })
          : []
    const modelFacingServers = servers.map((server) => {
      const name = (server as { name?: unknown }).name
      if (typeof name !== 'string') return server

      const modelFacingName = modelFacingAppMcpServerName(request.framework.id, name)
      return modelFacingName === name ? server : { ...server, name: modelFacingName }
    })
    const modelFacingMcpServerNames = modelFacingServers
      .map((server) => (server as { name?: unknown }).name)
      .filter((name): name is string => typeof name === 'string')
    const canonicalMcpServerNames = modelFacingMcpServerNames.map(canonicalAppMcpServerName)
    // 名字的**两套拼法不能决定能力是否挂载**：框架把服务名渲染进工具名时会把连字符折成下划线（有的折
    // 一处、有的折两处），而这里的常量是带连字符的那个 —— 于是同一个服务在「模型看得见的名字」与「能力
    // 检查用的名字」之间对不上，整类工具就**静默不挂载**，模型拿着正确的名字收到 `No such tool
    // available`（打包版近 7 天日志里这一类占 12/28，且分析器诊断为「这个名字就是今天渲染的那个」）。
    // 两侧都归一化后再比：只把同一个服务的两种拼法认成同一个，不改任何身份键。
    const normalizeServerName = (name: string): string => name.replace(/-/gu, '_')
    const attachedServers = new Set(canonicalMcpServerNames.map(normalizeServerName))
    const hasServer = (constant: string): boolean =>
      attachedServers.has(normalizeServerName(constant))
    const capabilities: SessionCapabilityName[] = []
    if (hasServer(ARTIFACT_MCP_SERVER_NAME)) capabilities.push('artifacts')
    if (hasServer(NOTEBOOK_MCP_SERVER_NAME)) capabilities.push('notebook')
    if (hasServer(SKILL_IMPORT_MCP_SERVER_NAME)) {
      capabilities.push('skill-import')
    }
    if (hasServer(PLAN_MCP_SERVER_NAME)) capabilities.push('plan')
    if (hasServer(MEMORY_MCP_SERVER_NAME)) capabilities.push('memory')
    if (hasServer(CONTEXT_SUMMARY_MCP_SERVER_NAME)) {
      capabilities.push('context-summary')
    }
    if (hasServer(ROUTINE_MCP_SERVER_NAME)) {
      capabilities.push('routine')
    }
    if (hasServer(GOAL_MCP_SERVER_NAME)) {
      capabilities.push('goal')
    }
    if (hasServer(ENDPOINT_MCP_SERVER_NAME)) {
      capabilities.push('endpoint')
    }
    if (hasServer(ANNOTATION_MCP_SERVER_NAME)) {
      capabilities.push('annotation')
    }
    if (hasServer(PDF_MCP_SERVER_NAME)) {
      capabilities.push('pdf')
    }
    if (hasServer(KNOWLEDGE_MCP_SERVER_NAME)) {
      capabilities.push('knowledge')
    }
    if (hasServer(FIGURE_MCP_SERVER_NAME)) {
      capabilities.push('figure')
    }
    if (hasServer(HOST_QUERY_MCP_SERVER_NAME)) {
      capabilities.push('query')
    }
    if (hasServer(CHEMISTRY_MCP_SERVER_NAME)) {
      capabilities.push('chemistry')
    }
    if (
      capabilities.includes('notebook') &&
      policyAllowsSessionCapability(request.policy, 'host-agents')
    ) {
      capabilities.push('host-agents')
    }

    const descriptor = freezeDescriptor({
      role: request.policy.role,
      delegation: request.policy.delegation,
      transport: modelFacingServers.length > 0 ? transport : 'none',
      capabilities,
      canonicalMcpServerNames,
      modelFacingMcpServerNames,
      controlRpcMethods: capabilities.includes('host-agents')
        ? [...NOTEBOOK_CONTROL_RPC_METHODS]
        : []
    })

    log.info('session capabilities built', {
      framework: request.framework.id,
      role: request.policy.role,
      transport: descriptor.transport,
      count: modelFacingServers.length,
      // Named, because the agent enforces its readiness budget over ALL of these at once and the only
      // thing the window ever said was `RequestError -32603`. On a real machine 11 of the 14 timed out in
      // one attempt (`[mcp-readiness] Timed out waiting for MCP servers: purescience_plan,
      // purescience_memory, …`), and a reader could not tell which were first-screen work and which were
      // never needed by that turn. `servers` is what was handed over; `deferred` is the group that the
      // next step (attach after the session is ready) will move off the startup budget.
      servers: modelFacingServers
        .map((server) => server.name)
        .sort()
        .join(','),
      groups: `${FIRST_SCREEN_MCP_SERVERS.size} core,${deferredServerNames(modelFacingServers).length} deferred`,
      buildMs: Date.now() - buildStartedAt
    })

    // Opt-in per-server readiness readings. `buildMs` above ends where our work ends; the agent's budget
    // only starts there, and a single slow child is what actually costs a session. Kept off by default
    // because it really spawns every server (measurement must not be a tax on normal sessions).
    if (shouldProbeMcpReadiness()) {
      const probe = await runMcpReadinessProbe(modelFacingServers, {
        timeoutMs: MCP_READINESS_PROBE_TIMEOUT_MS
      })
      const logPass = (mode: 'serial' | 'burst', samples: typeof probe.serial): void => {
        for (const sample of samples) {
          log.info('mcp readiness probe', {
            mode,
            server: sample.name,
            status: sample.status,
            spawnMs: sample.spawnMs,
            initializeMs: sample.initializeMs,
            toolsMs: sample.toolsMs,
            tools: sample.toolCount,
            ...(sample.detail ? { detail: sample.detail } : {})
          })
        }
        const summary = summariseMcpReadiness(samples)
        log.info('mcp readiness probe summary', {
          mode,
          servers: samples.length,
          ready: summary.ready,
          failed: summary.failed.join(',') || 'none',
          slowest: summary.slowest
        })
      }
      logPass('serial', probe.serial)
      logPass('burst', probe.burst)
    }

    return Object.freeze({ mcpServers: modelFacingServers, descriptor })
  }

  private commit(request: CommitSessionCapabilitiesRequest): void {
    const { appSessionId, routingIds, descriptor } = request
    if (routingIds.artifact) this.artifactRoutingIds.set(appSessionId, routingIds.artifact)
    if (routingIds.notebook) {
      this.notebookRoutingIds.set(appSessionId, routingIds.notebook)
      this.registerAlias(
        'notebook',
        routingIds.notebook,
        appSessionId,
        this.options.notebook?.registerSessionAlias
      )
    }
    if (routingIds.skillImport && this.skillImportEnabled) {
      this.skillImportRoutingIds.set(appSessionId, routingIds.skillImport)
      this.registerAlias(
        'skill import',
        routingIds.skillImport,
        appSessionId,
        this.options.skillImport?.registerSessionAlias
      )
    }
    if (routingIds.plan) {
      this.planRoutingIds.set(appSessionId, routingIds.plan)
      this.registerAlias(
        'plan',
        routingIds.plan,
        appSessionId,
        this.options.plan?.registerSessionAlias
      )
    }
    this.descriptors.set(appSessionId, descriptor)
    this.committedSessionIds.add(appSessionId)
    this.commitNotebookRelease(appSessionId, request.notebookRelease)
    this.commitSkillImportRelease(appSessionId, request.skillImportRelease)
    this.commitPlanRelease(appSessionId, request.planRelease)
  }

  private revokeProvisional(request: RevokeProvisionalSessionCapabilitiesRequest): void {
    if (request.usedHttpTransport && this.options.mcpHttpHost) {
      for (const routingId of new Set(request.routingIds)) {
        if (!routingId) continue
        try {
          this.options.mcpHttpHost.unregister(routingId)
        } catch (error) {
          safeLogError('provisional http MCP route cleanup failed', {
            ...diagnosticErrorFields(error),
            routingId
          })
        }
      }
    }

    if (request.notebookRelease) {
      try {
        request.notebookRelease()
      } catch (error) {
        safeLogError('provisional notebook capability cleanup failed', {
          ...diagnosticErrorFields(error),
          sessionId: request.notebookSessionId
        })
      }
    }
    if (request.skillImportRelease) {
      try {
        request.skillImportRelease()
      } catch (error) {
        safeLogError('provisional Skill import capability cleanup failed', {
          ...diagnosticErrorFields(error)
        })
      }
    }
    if (request.planRelease) {
      try {
        request.planRelease()
      } catch (error) {
        safeLogError('provisional Plan capability cleanup failed', {
          ...diagnosticErrorFields(error)
        })
      }
    }
    if (request.notebookSessionId && request.ownsStableIdentity) {
      this.releaseSessionCapabilities(request.notebookSessionId)
    }
  }

  revokeSession(appSessionId: string): void {
    if (!this.committedSessionIds.has(appSessionId)) return

    if (this.options.mcpHttpHost) {
      const routingIds = [
        this.artifactRoutingIds.get(appSessionId),
        this.notebookRoutingIds.get(appSessionId),
        this.skillImportRoutingIds.get(appSessionId),
        this.planRoutingIds.get(appSessionId)
      ]
      for (const routingId of routingIds) {
        if (!routingId) continue
        try {
          this.options.mcpHttpHost.unregister(routingId)
        } catch (error) {
          safeLogError('committed http MCP route cleanup failed', {
            ...diagnosticErrorFields(error),
            routingId,
            sessionId: appSessionId
          })
        }
      }
    }

    this.artifactRoutingIds.delete(appSessionId)
    this.notebookRoutingIds.delete(appSessionId)
    this.skillImportRoutingIds.delete(appSessionId)
    this.planRoutingIds.delete(appSessionId)
    this.descriptors.delete(appSessionId)
    this.committedSessionIds.delete(appSessionId)
    this.releaseCommittedNotebookCapability(appSessionId)
    this.releaseCommittedSkillImportCapability(appSessionId)
    this.releaseCommittedPlanCapability(appSessionId)
    this.releaseSessionCapabilities(appSessionId)
  }

  dispose(sessionIds: Iterable<string> = []): void {
    this.provisionalGeneration += 1
    const ownedSessionIds = new Set([
      ...sessionIds,
      ...this.artifactRoutingIds.keys(),
      ...this.notebookRoutingIds.keys(),
      ...this.skillImportRoutingIds.keys(),
      ...this.planRoutingIds.keys(),
      ...this.notebookCapabilityReleases.keys(),
      ...this.skillImportCapabilityReleases.keys(),
      ...this.planCapabilityReleases.keys(),
      ...this.descriptors.keys(),
      ...this.committedSessionIds
    ])
    for (const sessionId of ownedSessionIds) {
      this.releaseCommittedNotebookCapability(sessionId)
      this.releaseCommittedSkillImportCapability(sessionId)
      this.releaseCommittedPlanCapability(sessionId)
      this.releaseSessionCapabilities(sessionId)
    }
    this.artifactRoutingIds.clear()
    this.notebookRoutingIds.clear()
    this.skillImportRoutingIds.clear()
    this.planRoutingIds.clear()
    this.notebookCapabilityReleases.clear()
    this.skillImportCapabilityReleases.clear()
    this.planCapabilityReleases.clear()
    this.descriptors.clear()
    this.committedSessionIds.clear()
    // In-flight provisions retain terminal cleanup ownership across teardown. A same-id successor
    // supersedes that ownership when it starts provisioning.
  }

  clearHttpRoutes(): void {
    this.options.mcpHttpHost?.clear()
  }

  artifactRoutingIdFor(appSessionId: string): string | undefined {
    return this.artifactRoutingIds.get(appSessionId)
  }

  mcpServerNamesFor(appSessionId: string): readonly string[] {
    return this.descriptors.get(appSessionId)?.canonicalMcpServerNames ?? []
  }

  isSkillImportEnabled(): boolean {
    return this.skillImportEnabled
  }

  // Skill-import enablement is preference-backed and may change between connections. Refresh it
  // before projecting tooling guidance into backend-native instructions, which happens before the
  // concrete session capability set is built.
  async refreshDynamicAvailability(): Promise<void> {
    if (!this.options.skillImport) return
    this.skillImportEnabled = (await this.options.skillImport.isEnabled?.()) ?? true
  }

  toolingAvailability(input: {
    framework: Pick<AgentFramework, 'acceptsStdioMcp'>
    nativeMcpEnabled: boolean
    bridgeMcpAliasesEnabled: boolean
    policy: SessionCapabilityPolicy
  }): Readonly<{
    artifacts: boolean
    notebook: boolean
    skillImport: boolean
    plan: boolean
    hostAgents: boolean
    memory: boolean
    contextSummary: boolean
    routine: boolean
    goal: boolean
    endpoint: boolean
    annotation: boolean
    pdf: boolean
    knowledge: boolean
    figure: boolean
    query: boolean
    chemistry: boolean
  }> {
    const transportAvailable = input.framework.acceptsStdioMcp || Boolean(this.options.mcpHttpHost)
    const notebook =
      transportAvailable &&
      Boolean(this.options.notebook) &&
      policyAllowsSessionCapability(input.policy, 'notebook')
    return Object.freeze({
      artifacts:
        transportAvailable &&
        Boolean(this.options.artifacts) &&
        (input.nativeMcpEnabled || input.bridgeMcpAliasesEnabled) &&
        policyAllowsSessionCapability(input.policy, 'artifacts'),
      notebook,
      skillImport:
        transportAvailable &&
        this.skillImportEnabled &&
        Boolean(this.options.skillImport) &&
        policyAllowsSessionCapability(input.policy, 'skill-import'),
      plan:
        transportAvailable &&
        Boolean(this.options.plan) &&
        policyAllowsSessionCapability(input.policy, 'plan'),
      hostAgents: notebook && policyAllowsSessionCapability(input.policy, 'host-agents'),
      memory:
        transportAvailable &&
        Boolean(this.options.memory) &&
        policyAllowsSessionCapability(input.policy, 'memory'),
      contextSummary:
        transportAvailable &&
        Boolean(this.options.contextSummary) &&
        policyAllowsSessionCapability(input.policy, 'context-summary'),
      routine:
        transportAvailable &&
        Boolean(this.options.routine) &&
        policyAllowsSessionCapability(input.policy, 'routine'),
      goal:
        transportAvailable &&
        Boolean(this.options.goal) &&
        policyAllowsSessionCapability(input.policy, 'goal'),
      endpoint:
        transportAvailable &&
        Boolean(this.options.endpoints) &&
        policyAllowsSessionCapability(input.policy, 'endpoint'),
      annotation:
        transportAvailable &&
        Boolean(this.options.annotations) &&
        policyAllowsSessionCapability(input.policy, 'annotation'),
      knowledge:
        transportAvailable &&
        Boolean(this.options.knowledge) &&
        policyAllowsSessionCapability(input.policy, 'knowledge'),
      pdf:
        transportAvailable &&
        Boolean(this.options.pdf) &&
        policyAllowsSessionCapability(input.policy, 'pdf'),
      figure:
        transportAvailable &&
        Boolean(this.options.figure) &&
        policyAllowsSessionCapability(input.policy, 'figure'),
      query:
        transportAvailable &&
        Boolean(this.options.query) &&
        policyAllowsSessionCapability(input.policy, 'query'),
      // Chemistry rides the stdio path only: the server is a local child process with the managed
      // interpreter, so there is no HTTP host to serve it from (see buildHttpServers).
      //
      // The switch is read here, not only where the server is composed: composition happens once per
      // process, so a switch that was only consulted there would need an app restart to take effect.
      // Capabilities are rebuilt whenever the runtime generation is, which is what the toggle triggers.
      chemistry:
        input.framework.acceptsStdioMcp &&
        Boolean(this.options.chemistry) &&
        chemistryToolsEnabled() &&
        policyAllowsSessionCapability(input.policy, 'chemistry')
    })
  }

  private async buildArtifactEnvironment(
    routingId: string,
    sessionCwd: string,
    projectName: string
  ): Promise<ArtifactMcpEnvironment | undefined> {
    if (!this.options.artifacts || !routingId) return undefined
    const connection = await this.options.artifacts.getRpcConnection?.()
    return {
      storageRoot: this.options.artifacts.dataRoot,
      projectName,
      sessionId: routingId,
      currentRunFile: getArtifactCurrentRunFilePath(
        this.options.artifacts.dataRoot,
        projectName,
        routingId
      ),
      allowedImportRoots: [sessionCwd],
      rpcEndpoint: connection?.endpoint,
      rpcSocketPath: connection?.socketPath
    }
  }

  private async buildNotebookEnvironment(
    routingId: string,
    sessionCwd: string,
    projectName: string,
    onConnection?: (connection: NotebookRpcConnection) => void
  ): Promise<NotebookMcpEnvironment | undefined> {
    if (!this.options.notebook || !routingId) return undefined
    if (!this.options.notebook.getRpcConnection) {
      throw new Error('Notebook runtime RPC connection is not configured.')
    }
    const connection = await this.options.notebook.getRpcConnection({
      sessionId: routingId,
      projectId: projectName
    })
    onConnection?.(connection)
    return {
      endpoint: connection.endpoint,
      socketPath: connection.socketPath,
      token: connection.token,
      projectName,
      sessionId: routingId,
      workspaceCwd: sessionCwd
    }
  }

  private async buildSkillImportEnvironment(
    routingId: string,
    onConnection?: (connection: SkillImportRpcConnection) => void
  ): Promise<SkillImportMcpEnvironment | undefined> {
    if (!this.options.skillImport || !routingId) return undefined
    await this.refreshDynamicAvailability()
    if (!this.skillImportEnabled) return undefined
    const connection = await this.options.skillImport.getRpcConnection({ sessionId: routingId })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId }
  }

  private async buildPlanEnvironment(
    routingId: string,
    projectId: string,
    onConnection?: (connection: NotebookRpcConnection) => void
  ): Promise<PlanMcpEnvironment | undefined> {
    if (!this.options.plan || !routingId) return undefined
    const connection = await this.options.plan.getRpcConnection({ sessionId: routingId, projectId })
    onConnection?.(connection)
    return { ...connection, projectId, sessionId: routingId }
  }

  private async buildStdioServers(
    request: BuildSessionCapabilitiesRequest,
    enabled: {
      artifacts: boolean
      notebook: boolean
      skillImport: boolean
      plan: boolean
      memory: boolean
      contextSummary: boolean
      routine: boolean
      goal: boolean
      endpoint: boolean
      annotation: boolean
      knowledge: boolean
      pdf: boolean
      figure: boolean
      query: boolean
      chemistry: boolean
    }
  ): Promise<McpServer[]> {
    const servers: McpServer[] = []
    if (enabled.artifacts) {
      const environment = await this.buildArtifactEnvironment(
        request.routingIds.artifact,
        request.sessionCwd,
        request.projectName
      )
      if (environment && this.options.artifacts) {
        servers.push(
          createArtifactMcpServerConfig({
            command: this.options.artifacts.mcpCommand ?? process.execPath,
            entryPath: this.options.artifacts.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.notebook) {
      const environment = await this.buildNotebookEnvironment(
        request.routingIds.notebook,
        request.sessionCwd,
        request.projectName,
        request.onNotebookConnection
      )
      if (environment && this.options.notebook) {
        servers.push(
          createNotebookMcpServerConfig({
            command: this.options.notebook.mcpCommand ?? process.execPath,
            entryPath: this.options.notebook.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.skillImport) {
      const environment = await this.buildSkillImportEnvironment(
        request.routingIds.skillImport,
        request.onSkillImportConnection
      )
      if (environment && this.options.skillImport) {
        servers.push(
          createSkillImportMcpServerConfig({
            command: this.options.skillImport.mcpCommand ?? process.execPath,
            entryPath: this.options.skillImport.mcpEntryPath,
            configDir: this.options.skillImport.configDir ?? '',
            ...environment
          })
        )
      }
    }
    if (enabled.plan) {
      const environment = await this.buildPlanEnvironment(
        request.routingIds.plan,
        request.projectName,
        request.onPlanConnection
      )
      if (environment && this.options.plan) {
        servers.push(
          createPlanMcpServerConfig({
            command: this.options.plan.mcpCommand ?? process.execPath,
            entryPath: this.options.plan.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.memory) {
      const environment = await this.buildMemoryEnvironment(
        request.routingIds.memory,
        request.onMemoryConnection
      )
      if (environment && this.options.memory) {
        servers.push(
          createMemoryMcpServerConfig({
            command: this.options.memory.mcpCommand ?? process.execPath,
            entryPath: this.options.memory.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.contextSummary) {
      const environment = await this.buildContextSummaryEnvironment(
        request.routingIds.contextSummary,
        request.onContextSummaryConnection
      )
      if (environment && this.options.contextSummary) {
        servers.push(
          createContextSummaryMcpServerConfig({
            command: this.options.contextSummary.mcpCommand ?? process.execPath,
            entryPath: this.options.contextSummary.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.routine) {
      const environment = await this.buildRoutineEnvironment(
        request.routingIds.routine,
        request.onRoutineConnection
      )
      if (environment && this.options.routine) {
        servers.push(
          createRoutineMcpServerConfig({
            command: this.options.routine.mcpCommand ?? process.execPath,
            entryPath: this.options.routine.mcpEntryPath,
            ...environment
          })
        )
      }
    }

    if (enabled.goal) {
      const environment = await this.buildGoalEnvironment(
        request.routingIds.goal,
        request.onGoalConnection
      )
      if (environment && this.options.goal) {
        servers.push(
          createGoalMcpServerConfig({
            command: this.options.goal.mcpCommand ?? process.execPath,
            entryPath: this.options.goal.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.endpoint) {
      const environment = await this.buildEndpointEnvironment(
        request.routingIds.endpoint,
        request.onEndpointConnection
      )
      if (environment && this.options.endpoints) {
        servers.push(
          createEndpointMcpServerConfig({
            command: this.options.endpoints.mcpCommand ?? process.execPath,
            entryPath: this.options.endpoints.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.annotation) {
      const environment = await this.buildAnnotationEnvironment(
        request.routingIds.annotation,
        request.projectName,
        request.onAnnotationConnection
      )
      if (environment && this.options.annotations) {
        servers.push(
          createAnnotationMcpServerConfig({
            command: this.options.annotations.mcpCommand ?? process.execPath,
            entryPath: this.options.annotations.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.pdf) {
      const environment = await this.buildPdfEnvironment(
        request.routingIds.pdf,
        request.projectName,
        request.onPdfConnection
      )
      if (environment && this.options.pdf) {
        servers.push(
          createPdfMcpServerConfig({
            command: this.options.pdf.mcpCommand ?? process.execPath,
            entryPath: this.options.pdf.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.knowledge) {
      const environment = await this.buildKnowledgeEnvironment(
        request.routingIds.knowledge,
        request.projectName,
        request.onKnowledgeConnection
      )
      if (environment && this.options.knowledge) {
        servers.push(
          createKnowledgeMcpServerConfig({
            command: this.options.knowledge.mcpCommand ?? process.execPath,
            entryPath: this.options.knowledge.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.figure) {
      const environment = await this.buildFigureEnvironment(
        request.routingIds.figure,
        request.projectName,
        request.onFigureConnection
      )
      if (environment && this.options.figure) {
        servers.push(
          createFigureMcpServerConfig({
            command: this.options.figure.mcpCommand ?? process.execPath,
            entryPath: this.options.figure.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    if (enabled.query) {
      const environment = await this.buildQueryEnvironment(
        request.routingIds.query,
        request.projectName,
        request.onQueryConnection
      )
      if (environment && this.options.query) {
        servers.push(
          createHostQueryMcpServerConfig({
            command: this.options.query.mcpCommand ?? process.execPath,
            entryPath: this.options.query.mcpEntryPath,
            ...environment
          })
        )
      }
    }
    // No environment to build: the chemistry server computes in its own Python child, so it is attached
    // even before the app has anything to hand it.
    if (enabled.chemistry && this.options.chemistry) {
      servers.push(
        createChemistryMcpServerConfig({
          command: this.options.chemistry.mcpCommand ?? process.execPath,
          entryPath: this.options.chemistry.mcpEntryPath,
          ...(this.options.chemistry.pythonPath
            ? { pythonPath: this.options.chemistry.pythonPath }
            : {})
        })
      )
    }
    return servers
  }

  private async buildMemoryEnvironment(
    routingId: string,
    onConnection?: (connection: MemoryRpcConnection) => void
  ): Promise<MemoryMcpEnvironment | undefined> {
    if (!this.options.memory || !routingId) return undefined
    const connection = await this.options.memory.getRpcConnection({ sessionId: routingId })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId }
  }

  private async buildContextSummaryEnvironment(
    routingId: string,
    onConnection?: (connection: ContextSummaryRpcConnection) => void
  ): Promise<ContextSummaryMcpEnvironment | undefined> {
    if (!this.options.contextSummary || !routingId) return undefined
    const connection = await this.options.contextSummary.getRpcConnection({ sessionId: routingId })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId }
  }

  private async buildRoutineEnvironment(
    routingId: string,
    onConnection?: (connection: RoutineRpcConnection) => void
  ): Promise<RoutineMcpEnvironment | undefined> {
    if (!this.options.routine || !routingId) return undefined
    const connection = await this.options.routine.getRpcConnection({ sessionId: routingId })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId }
  }

  private async buildGoalEnvironment(
    routingId: string,
    onConnection?: (connection: GoalRpcConnection) => void
  ): Promise<GoalMcpEnvironment | undefined> {
    if (!this.options.goal || !routingId) return undefined
    const connection = await this.options.goal.getRpcConnection({ sessionId: routingId })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId }
  }

  private async buildEndpointEnvironment(
    routingId: string,
    onConnection?: (connection: EndpointRpcConnection) => void
  ): Promise<EndpointMcpEnvironment | undefined> {
    if (!this.options.endpoints || !routingId) return undefined
    const connection = await this.options.endpoints.getRpcConnection({ sessionId: routingId })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId }
  }

  private async buildAnnotationEnvironment(
    routingId: string,
    projectName: string,
    onConnection?: (connection: AnnotationRpcConnection) => void
  ): Promise<AnnotationMcpEnvironment | undefined> {
    if (!this.options.annotations || !routingId || !projectName) return undefined
    const connection = await this.options.annotations.getRpcConnection({
      sessionId: routingId,
      projectId: projectName
    })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId, projectId: projectName }
  }

  private async buildKnowledgeEnvironment(
    routingId: string,
    projectName: string,
    onConnection?: (connection: KnowledgeRpcConnection) => void
  ): Promise<KnowledgeMcpEnvironment | undefined> {
    if (!this.options.knowledge || !routingId || !projectName) return undefined
    const connection = await this.options.knowledge.getRpcConnection({
      sessionId: routingId,
      projectId: projectName
    })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId, projectId: projectName }
  }

  private async buildPdfEnvironment(
    routingId: string,
    projectName: string,
    onConnection?: (connection: PdfRpcConnection) => void
  ): Promise<PdfMcpEnvironment | undefined> {
    if (!this.options.pdf || !routingId || !projectName) return undefined
    const connection = await this.options.pdf.getRpcConnection({
      sessionId: routingId,
      projectId: projectName
    })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId, projectId: projectName }
  }

  private async buildFigureEnvironment(
    routingId: string,
    projectName: string,
    onConnection?: (connection: FigureRpcConnection) => void
  ): Promise<FigureMcpEnvironment | undefined> {
    if (!this.options.figure || !routingId || !projectName) return undefined
    const connection = await this.options.figure.getRpcConnection({
      sessionId: routingId,
      projectId: projectName
    })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId, projectId: projectName }
  }

  private async buildQueryEnvironment(
    routingId: string,
    projectName: string,
    onConnection?: (connection: HostQueryRpcConnection) => void
  ): Promise<HostQueryMcpEnvironment | undefined> {
    if (!this.options.query || !routingId || !projectName) return undefined
    const connection = await this.options.query.getRpcConnection({
      sessionId: routingId,
      projectId: projectName
    })
    onConnection?.(connection)
    return { ...connection, sessionId: routingId, projectId: projectName }
  }

  private async buildHttpServers(
    request: BuildSessionCapabilitiesRequest,
    enabled: {
      artifacts: boolean
      notebook: boolean
      skillImport: boolean
      plan: boolean
      memory: boolean
      contextSummary: boolean
      routine: boolean
      goal: boolean
      endpoint: boolean
      annotation: boolean
      knowledge: boolean
      pdf: boolean
      figure: boolean
      query: boolean
      // Present so both call sites pass the same shape; the HTTP host cannot serve a stdio child that needs
      // a local interpreter, so chemistry is attached on the stdio transport only.
      chemistry: boolean
    }
  ): Promise<McpServer[]> {
    const host = this.options.mcpHttpHost
    if (!host) return []
    const { token } = await host.ensureStarted()
    const authHeader = { name: 'authorization', value: `Bearer ${token}` }
    const servers: McpServer[] = []

    if (enabled.artifacts) {
      const environment = await this.buildArtifactEnvironment(
        request.routingIds.artifact,
        request.sessionCwd,
        request.projectName
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerArtifact(request.routingIds.artifact, environment)
        servers.push({
          type: 'http',
          name: ARTIFACT_MCP_SERVER_NAME,
          url: host.urlFor('artifact', request.routingIds.artifact),
          headers: [authHeader]
        })
      }
    }
    if (enabled.notebook) {
      const environment = await this.buildNotebookEnvironment(
        request.routingIds.notebook,
        request.sessionCwd,
        request.projectName,
        request.onNotebookConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerNotebook(request.routingIds.notebook, environment)
        servers.push({
          type: 'http',
          name: NOTEBOOK_MCP_SERVER_NAME,
          url: host.urlFor('notebook', request.routingIds.notebook),
          headers: [authHeader]
        })
      }
    }
    if (enabled.skillImport) {
      const environment = await this.buildSkillImportEnvironment(
        request.routingIds.skillImport,
        request.onSkillImportConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerSkillImport(request.routingIds.skillImport, environment)
        servers.push({
          type: 'http',
          name: SKILL_IMPORT_MCP_SERVER_NAME,
          url: host.urlFor('skill-import', request.routingIds.skillImport),
          headers: [authHeader]
        })
      }
    }
    if (enabled.plan) {
      const environment = await this.buildPlanEnvironment(
        request.routingIds.plan,
        request.projectName,
        request.onPlanConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerPlan(request.routingIds.plan, environment)
        servers.push({
          type: 'http',
          name: PLAN_MCP_SERVER_NAME,
          url: host.urlFor('plan', request.routingIds.plan),
          headers: [authHeader]
        })
      }
    }
    if (enabled.query) {
      const environment = await this.buildQueryEnvironment(
        request.routingIds.query,
        request.projectName,
        request.onQueryConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerQuery(request.routingIds.query, environment)
        servers.push({
          type: 'http',
          name: HOST_QUERY_MCP_SERVER_NAME,
          url: host.urlFor('query', request.routingIds.query),
          headers: [authHeader]
        })
      }
    }
    if (enabled.memory) {
      const environment = await this.buildMemoryEnvironment(
        request.routingIds.memory,
        request.onMemoryConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerMemory(request.routingIds.memory, environment)
        servers.push({
          type: 'http',
          name: MEMORY_MCP_SERVER_NAME,
          url: host.urlFor('memory', request.routingIds.memory),
          headers: [authHeader]
        })
      }
    }
    if (enabled.contextSummary) {
      const environment = await this.buildContextSummaryEnvironment(
        request.routingIds.contextSummary,
        request.onContextSummaryConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerContextSummary(request.routingIds.contextSummary, environment)
        servers.push({
          type: 'http',
          name: CONTEXT_SUMMARY_MCP_SERVER_NAME,
          url: host.urlFor('context-summary', request.routingIds.contextSummary),
          headers: [authHeader]
        })
      }
    }
    if (enabled.routine) {
      const environment = await this.buildRoutineEnvironment(
        request.routingIds.routine,
        request.onRoutineConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerRoutine(request.routingIds.routine, environment)
        servers.push({
          type: 'http',
          name: ROUTINE_MCP_SERVER_NAME,
          url: host.urlFor('routine', request.routingIds.routine),
          headers: [authHeader]
        })
      }
    }
    if (enabled.goal) {
      const environment = await this.buildGoalEnvironment(
        request.routingIds.goal,
        request.onGoalConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerGoal(request.routingIds.goal, environment)
        servers.push({
          type: 'http',
          name: GOAL_MCP_SERVER_NAME,
          url: host.urlFor('goal', request.routingIds.goal),
          headers: [authHeader]
        })
      }
    }
    if (enabled.endpoint) {
      const environment = await this.buildEndpointEnvironment(
        request.routingIds.endpoint,
        request.onEndpointConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerEndpoint(request.routingIds.endpoint, environment)
        servers.push({
          type: 'http',
          name: ENDPOINT_MCP_SERVER_NAME,
          url: host.urlFor('endpoint', request.routingIds.endpoint),
          headers: [authHeader]
        })
      }
    }
    if (enabled.annotation) {
      const environment = await this.buildAnnotationEnvironment(
        request.routingIds.annotation,
        request.projectName,
        request.onAnnotationConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerAnnotation(request.routingIds.annotation, environment)
        servers.push({
          type: 'http',
          name: ANNOTATION_MCP_SERVER_NAME,
          url: host.urlFor('annotation', request.routingIds.annotation),
          headers: [authHeader]
        })
      }
    }
    if (enabled.pdf) {
      const environment = await this.buildPdfEnvironment(
        request.routingIds.pdf,
        request.projectName,
        request.onPdfConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerPdf(request.routingIds.pdf, environment)
        servers.push({
          type: 'http',
          name: PDF_MCP_SERVER_NAME,
          url: host.urlFor('pdf', request.routingIds.pdf),
          headers: [authHeader]
        })
      }
    }
    if (enabled.knowledge) {
      const environment = await this.buildKnowledgeEnvironment(
        request.routingIds.knowledge,
        request.projectName,
        request.onKnowledgeConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerKnowledge(request.routingIds.knowledge, environment)
        servers.push({
          type: 'http',
          name: KNOWLEDGE_MCP_SERVER_NAME,
          url: host.urlFor('knowledge', request.routingIds.knowledge),
          headers: [authHeader]
        })
      }
    }
    if (enabled.figure) {
      const environment = await this.buildFigureEnvironment(
        request.routingIds.figure,
        request.projectName,
        request.onFigureConnection
      )
      if (environment && this.canPublishHttpRoute(request)) {
        host.registerFigure(request.routingIds.figure, environment)
        servers.push({
          type: 'http',
          name: FIGURE_MCP_SERVER_NAME,
          url: host.urlFor('figure', request.routingIds.figure),
          headers: [authHeader]
        })
      }
    }
    // Hosted in-process rather than spawned: the HTTP transport must not serve fewer capabilities than the
    // stdio one (mcp-transport-parity), and this server needs nothing but an interpreter path.
    if (enabled.chemistry && this.options.chemistry && this.canPublishHttpRoute(request)) {
      host.registerChemistry(request.routingIds.chemistry, {
        ...(this.options.chemistry.pythonPath
          ? { pythonPath: this.options.chemistry.pythonPath }
          : {})
      })
      servers.push({
        type: 'http',
        name: CHEMISTRY_MCP_SERVER_NAME,
        url: host.urlFor('chemistry', request.routingIds.chemistry),
        headers: [authHeader]
      })
    }
    return servers
  }

  private canPublishHttpRoute(request: BuildSessionCapabilitiesRequest): boolean {
    return (
      request.provisionGeneration === this.provisionalGeneration &&
      this.ownsProvisionalRoutingIds(request.routingIds, request.routingOwner)
    )
  }

  private trackProvisionalRoutingOwner(routingIds: SessionCapabilityRoutingIds): object {
    const owner = {}
    for (const routingId of new Set(Object.values(routingIds))) {
      if (routingId) this.provisionalRoutingOwners.set(routingId, owner)
    }
    return owner
  }

  private ownsProvisionalRoutingIds(
    routingIds: SessionCapabilityRoutingIds,
    owner: object
  ): boolean {
    for (const routingId of new Set(Object.values(routingIds))) {
      if (routingId && this.provisionalRoutingOwners.get(routingId) !== owner) return false
    }
    return true
  }

  private finishProvisionalRoutingOwner(
    routingIds: SessionCapabilityRoutingIds,
    owner: object
  ): void {
    for (const routingId of new Set(Object.values(routingIds))) {
      if (routingId && this.provisionalRoutingOwners.get(routingId) === owner) {
        this.provisionalRoutingOwners.delete(routingId)
      }
    }
  }

  private registerAlias(
    kind: string,
    aliasSessionId: string,
    appSessionId: string,
    register: ((aliasSessionId: string, sessionId: string) => void) | undefined
  ): void {
    if (!register || aliasSessionId === appSessionId) return
    try {
      register(aliasSessionId, appSessionId)
    } catch (error) {
      safeLogError(`register ${kind} session alias failed`, {
        ...diagnosticErrorFields(error),
        aliasSessionId,
        sessionId: appSessionId
      })
    }
  }

  private commitNotebookRelease(sessionId: string, release: (() => void) | undefined): void {
    const previousRelease = this.notebookCapabilityReleases.get(sessionId)
    if (previousRelease === release) return
    if (release) this.notebookCapabilityReleases.set(sessionId, release)
    else this.notebookCapabilityReleases.delete(sessionId)
    if (!previousRelease) return
    try {
      previousRelease()
    } catch (error) {
      safeLogError('replaced notebook capability cleanup failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }

  private releaseCommittedNotebookCapability(sessionId: string): void {
    const release = this.notebookCapabilityReleases.get(sessionId)
    this.notebookCapabilityReleases.delete(sessionId)
    if (!release) return
    try {
      release()
    } catch (error) {
      safeLogError('committed notebook capability cleanup failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }

  private commitSkillImportRelease(sessionId: string, release: (() => void) | undefined): void {
    const previousRelease = this.skillImportCapabilityReleases.get(sessionId)
    if (previousRelease === release) return
    if (release) this.skillImportCapabilityReleases.set(sessionId, release)
    else this.skillImportCapabilityReleases.delete(sessionId)
    if (!previousRelease) return
    try {
      previousRelease()
    } catch (error) {
      safeLogError('replaced Skill import capability cleanup failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }

  private releaseCommittedSkillImportCapability(sessionId: string): void {
    const release = this.skillImportCapabilityReleases.get(sessionId)
    this.skillImportCapabilityReleases.delete(sessionId)
    if (!release) return
    try {
      release()
    } catch (error) {
      safeLogError('committed Skill import capability cleanup failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }

  private commitPlanRelease(sessionId: string, release: (() => void) | undefined): void {
    const previousRelease = this.planCapabilityReleases.get(sessionId)
    if (previousRelease === release) return
    if (release) this.planCapabilityReleases.set(sessionId, release)
    else this.planCapabilityReleases.delete(sessionId)
    try {
      previousRelease?.()
    } catch (error) {
      safeLogError('replaced Plan capability cleanup failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }

  private releaseCommittedPlanCapability(sessionId: string): void {
    const release = this.planCapabilityReleases.get(sessionId)
    this.planCapabilityReleases.delete(sessionId)
    try {
      release?.()
    } catch (error) {
      safeLogError('committed Plan capability cleanup failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }

  private releaseSessionCapabilities(sessionId: string): void {
    try {
      const release =
        this.options.notebook?.releaseSessionCapabilities ??
        this.options.skillImport?.releaseSessionCapabilities
      release?.(sessionId)
    } catch (error) {
      safeLogError('release session capabilities failed', {
        ...diagnosticErrorFields(error),
        sessionId
      })
    }
  }
}
