import { isAbsolute, resolve, sep } from 'node:path'
import type { GateDecision, ToolGate, ToolSpec } from './tool-registry'
import type { ToolCall } from './types'

// Authorization for the built-in runtime, expressed in the vocabulary the app already uses:
// folder grants, three permission tiers, and one approval path. Nothing here invents a second approval
// surface — an approval request is delegated to the caller, which in production is the same broker that
// already puts the card on screen.

export type ToolCapability = 'read' | 'write' | 'execute' | 'network' | 'plan'

// A tool with no mapping is not "assumed safe": it is refused by name, so a new tool cannot silently
// inherit permission to run.
// Module-private on purpose: capabilityForTool is the only reader, so no gate can look up the static
// table and silently miss the `connector_*` prefix rule (the exact bug that refused 81 connector calls).
const TOOL_CAPABILITIES: Readonly<Record<string, ToolCapability>> = {
  read: 'read',
  list: 'read',
  search: 'read',
  // The outline only reads: it walks directories and reads files to find declarations.
  repo_map: 'read',
  write: 'write',
  edit: 'write',
  // Undo writes to the same files the write/edit tools write to, so it needs the same permission.
  undo: 'write',
  shell: 'execute',
  // `verify` runs the workspace's own check command, so it is an execution capability, not a read one.
  verify: 'execute',
  // A web fetch reaches outside the machine. That is not a file read, and no granted folder covers it —
  // `coveredByGrant` below says so, so the tier has to name the decision (or an approval has to).
  fetch: 'network',
  // `generate_image` writes a new artifact version through the composition root's writer. It names no path,
  // so no folder grant can speak for it — but it still writes, so it must not be filed under `read` just
  // because it has no `path` argument.
  generate_image: 'write',
  // The Plan tools touch app-owned Plan state and never the workspace. Their approval is the Plan card
  // itself — `generate_plan` blocks until the user answers — so a second permission card would ask the
  // same question twice, in a place where the user cannot see the plan it is about.
  generate_plan: 'plan',
  update_step_status: 'plan',
  // The notebook tools bridged from the app's notebook MCP server (see builtin-notebook-bridge.ts).
  // Running a cell or installing packages is an execution capability like `shell`; reading notebook
  // state or listing runtimes is a read. Each one is named here explicitly so none can inherit
  // permission by accident.
  notebook_execute: 'execute',
  repl_execute: 'execute',
  bash_execute: 'execute',
  notebook_restart: 'execute',
  notebook_shutdown: 'execute',
  manage_packages: 'execute',
  manage_environments: 'execute',
  notebook_bind_runtime: 'execute',
  notebook_switch_runtime: 'execute',
  notebook_state: 'read',
  list_notebook_runtimes: 'read',
  inspect_packages: 'read',
  // The bridged chemistry server's RDKit tools: each spawns the managed interpreter for one computation,
  // which is execution, not a read of anything the folder grant covers.
  chem_descriptors: 'execute',
  chem_substructure: 'execute',
  chem_similarity: 'execute',
  // The bridged knowledge store's two read-only tools: both read the project's own indexed corpus.
  knowledge_search: 'read',
  knowledge_list_sources: 'read',
  // Discovery only reads the app's connector catalog; what it mounts is mapped by prefix below.
  discover_scientific_tools: 'read'
}

// Tools mounted at runtime by `discover_scientific_tools` (`connector_<connector>_<method>`, see
// builtin-capability-bridge.ts) cannot be enumerated in the static table. They call read-only connector
// endpoints through ConnectorService, which keeps its own approval cards, licence gate and rate limits;
// state-creating connector tools (`persistsOnService`) are never mounted. So the whole prefix is `read`
// here — anything outside that namespace still has to be named in TOOL_CAPABILITIES above or is refused.
export const CONNECTOR_TOOL_PREFIX = 'connector_'

export const capabilityForTool = (name: string): ToolCapability | undefined =>
  TOOL_CAPABILITIES[name] ?? (name.startsWith(CONNECTOR_TOOL_PREFIX) ? 'read' : undefined)

// Mirrors the three tiers the app already exposes to users.
export type PermissionTier = 'ask' | 'auto-edit' | 'full-access'

export type GrantedRoot = { rootId: string; rootPath: string }

export type ApprovalOutcome = {
  decision: 'allow' | 'deny'
  reason?: string
}

export interface ApprovalRequester {
  request(input: {
    tool: string
    // `plan` is absent on purpose: plan state is authorized by the Plan card the call itself waits on, so
    // the gate returns before asking. Typing it out of the broker keeps a second card from being drawn for
    // the same question.
    capability: Exclude<ToolCapability, 'plan'>
    path?: string
    arguments: Record<string, unknown>
  }): Promise<ApprovalOutcome>
}

export type WorkspaceGateOptions = {
  workspaceRoot: string
  tier: PermissionTier
  listGrants: () => Promise<GrantedRoot[]>
  approvals: ApprovalRequester
  // Called for every decision that reached the user or a grant, so an audit trail can be built without
  // this module owning storage.
  onDecision?: (record: {
    tool: string
    capability: ToolCapability
    path?: string
    decision: 'allow' | 'deny'
    source: 'grant' | 'tier' | 'approval'
    reason?: string
  }) => void
}

const insideRoot = (rootPath: string, candidate: string): boolean => {
  const root = resolve(rootPath)
  return candidate === root || candidate.startsWith(root + sep)
}

const requestedPath = (call: ToolCall): string | undefined => {
  const value = call.arguments.path
  if (typeof value === 'string' && value.length > 0) return value
  return undefined
}

// `shell` has no path, so it is never covered by a folder grant: a granted folder says which files may be
// read, not which commands may run.
const coveredByGrant = (capability: ToolCapability): boolean =>
  capability === 'read' || capability === 'write'

export const createWorkspaceGate = (options: WorkspaceGateOptions): ToolGate => {
  const rootAbsolute = resolve(options.workspaceRoot)

  return {
    async authorize(call: ToolCall, _spec: ToolSpec): Promise<GateDecision> {
      const capability = capabilityForTool(call.name)
      if (!capability) {
        return {
          decision: 'deny',
          reason: `tool "${call.name}" has no capability mapping, so it cannot be authorized`
        }
      }

      // The Plan review is the authorization for plan state: `generate_plan` blocks until the user answers,
      // and no tier can hand the model a plan the user has not seen. No file is involved, so neither the
      // folder fence nor the approval broker has anything to add.
      if (capability === 'plan') {
        options.onDecision?.({
          tool: call.name,
          capability,
          decision: 'allow',
          source: 'tier',
          reason: 'authorized by the Plan review the call itself waits on'
        })
        return { decision: 'allow' }
      }

      const relativePath = requestedPath(call)
      let absolutePath: string | undefined
      if (relativePath !== undefined) {
        if (isAbsolute(relativePath)) {
          return {
            decision: 'deny',
            reason: `"${relativePath}" is absolute; tools work inside the workspace`
          }
        }
        absolutePath = resolve(rootAbsolute, relativePath)
        if (!insideRoot(rootAbsolute, absolutePath)) {
          return {
            decision: 'deny',
            reason: `"${relativePath}" resolves outside the workspace (${rootAbsolute})`
          }
        }
      }

      // Tier rules, in the order a user would expect them: the tier widens what is allowed without asking;
      // it never narrows what a grant already covers.
      if (options.tier === 'full-access') {
        options.onDecision?.({
          tool: call.name,
          capability,
          ...(relativePath === undefined ? {} : { path: relativePath }),
          decision: 'allow',
          source: 'tier'
        })
        return { decision: 'allow' }
      }

      if (coveredByGrant(capability)) {
        const grants = await options.listGrants()
        const candidate = absolutePath ?? rootAbsolute
        const grant = grants.find((entry) => insideRoot(entry.rootPath, candidate))
        const allowedByGrant =
          grant !== undefined && (capability === 'read' || options.tier === 'auto-edit')
        if (allowedByGrant) {
          options.onDecision?.({
            tool: call.name,
            capability,
            ...(relativePath === undefined ? {} : { path: relativePath }),
            decision: 'allow',
            source: 'grant',
            ...(grant === undefined
              ? {}
              : { reason: `covered by granted folder ${grant.rootPath}` })
          })
          return { decision: 'allow' }
        }
      }

      const outcome = await options.approvals.request({
        tool: call.name,
        capability,
        ...(relativePath === undefined ? {} : { path: relativePath }),
        arguments: call.arguments
      })
      options.onDecision?.({
        tool: call.name,
        capability,
        ...(relativePath === undefined ? {} : { path: relativePath }),
        decision: outcome.decision,
        source: 'approval',
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason })
      })
      return outcome.decision === 'allow'
        ? { decision: 'allow' }
        : {
            decision: 'deny',
            reason: outcome.reason ?? `"${call.name}" was not approved`
          }
    }
  }
}
