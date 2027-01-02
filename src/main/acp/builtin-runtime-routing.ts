import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  capabilityForTool,
  createWorkspaceGate,
  type ApprovalOutcome,
  type ApprovalRequester,
  type PermissionTier
} from '../agent-runtime/gate'
import { RuntimeRollout, type BackendId } from '../agent-runtime/rollout'
import type { BuiltinAgentPreference } from '../../shared/builtin-agent'
import type { PermissionProfileId } from '../../shared/permission-profiles'
import type { AcpPermissionRequest } from '../../shared/acp'
import { BUILTIN_AGENT_RUNTIME_ID } from '../../shared/settings'
import type { GateDecision, ToolGate, ToolSpec } from '../agent-runtime/tool-registry'
import type { ToolCall } from '../agent-runtime/types'

// Routing a session onto PureBio-agent, decided in one place.
//
// Two constraints that are not negotiable here:
//  * off means undefined — the ACP path must not change because this module exists;
//  * a backend the built-in runtime cannot serve is never selected, whatever the percentage says.
//
// The gate is deliberately narrower than "full access": a built-in turn may touch files inside the folder
// the session was opened on and nothing else. But narrow is not the same as unpoliced: the session's own
// permission tier still decides whether a write or a command may run without asking. Until this seam
// existed, the tier was decoration on this path — `ask` behaved like `full-access` for every built-in turn,
// which is the one place a research agent must not improvise.
//
// Narrower, but not blind: the tool still has to be in the capability table the other gate uses. Otherwise a
// tool registered without a capability would be allowed the moment it takes no `path` argument, and the
// table would be decoration in the one gate that production actually builds.

// The rollout speaks in backend ids ('claude'), the app speaks in framework ids ('claude-code'). Mapping in
// one place keeps a rename on either side from silently making every session ineligible.
const BACKEND_ID_FOR_FRAMEWORK: Readonly<Record<string, BackendId>> = {
  'claude-code': 'claude',
  codex: 'codex',
  opencode: 'opencode',
  codebuddy: 'codebuddy',
  hermes: 'hermes',
  'deepseek-harness': 'deepseek-harness'
}

export type BuiltinRoutingInput = {
  preference: BuiltinAgentPreference
  frameworkId: string
  sessionKey: string
}

export const shouldUseBuiltinRuntime = (input: BuiltinRoutingInput): boolean => {
  // A session that was created on the built-in runtime records that as its own framework id. That choice is
  // a decision, not a sample: it outranks both the percentage and the global switch, so turning the switch
  // off later does not silently move the user's session onto a CLI they never picked.
  if (input.frameworkId === BUILTIN_AGENT_RUNTIME_ID) return true
  if (!input.preference.enabled) return false
  const backendId = BACKEND_ID_FOR_FRAMEWORK[input.frameworkId]
  if (!backendId) return false
  const decision = new RuntimeRollout({
    enabled: input.preference.enabled,
    percent: input.preference.percent
  }).decide({ sessionKey: input.sessionKey, backendId })
  return decision.target === 'builtin'
}

const insideRoot = (root: string, candidate: string): boolean => {
  const base = resolve(root)
  const target = resolve(base, candidate)
  if (target === base) return true
  return target.startsWith(base + sep) && !relative(base, target).startsWith('..')
}

// The app's three permission profiles, in the built-in runtime's vocabulary. One mapping, so a rename on
// either side cannot silently turn `ask` into full access.
export const permissionTierFor = (profile: PermissionProfileId | undefined): PermissionTier => {
  switch (profile) {
    case 'full':
      return 'full-access'
    case 'auto':
      return 'auto-edit'
    default:
      // `ask`, and anything the app could not name: the narrow end. A missing profile is not a licence.
      return 'ask'
  }
}

// A tool call the tier does not clear becomes a card on the same broker an ACP provider's request uses. The
// title names what would happen; the tool call itself rides along in `rawInput` so the card can show it.
export const describeBuiltinApproval = (input: {
  tool: string
  capability: 'read' | 'write' | 'execute' | 'network'
  path?: string
}): string => {
  const target = input.path === undefined ? undefined : ` ${input.path}`
  switch (input.capability) {
    case 'write':
      return input.path === undefined ? `Let the agent write an artifact?` : `Write to${target}?`
    case 'execute':
      return `Run a command through ${input.tool}?`
    case 'network':
      return `Fetch a network resource through ${input.tool}?`
    default:
      return `Read${target ?? ' files'}?`
  }
}

// The card's icon and wording follow the same vocabulary a provider request uses. `fetch` is the kind the
// renderer turns into "Access network resource?", which is exactly what this call does.
export const TOOL_KIND_FOR_CAPABILITY: Readonly<
  Record<'read' | 'write' | 'execute' | 'network' | 'plan', AcpPermissionRequest['toolKind']>
> = {
  read: 'read',
  write: 'edit',
  execute: 'execute',
  network: 'fetch',
  // Plan state never asks the broker for a card, so this entry exists only so the map stays total: a plan
  // tool that started asking would say `think` rather than crash on a missing key.
  plan: 'think'
}

export type ScopedWorkspaceGateOptions = {
  // Defaults to `full-access`, which is what this gate meant before the tier seam existed: the folder fence
  // was the only rule. Production always passes the session's own tier.
  tier?: PermissionTier
  // Required as soon as the tier can ask; absent only where the caller has already decided every call is
  // allowed (the tier gate then refuses to guess and denies instead).
  approvals?: ApprovalRequester
}

export const createScopedWorkspaceGate = (
  root: string,
  options: ScopedWorkspaceGateOptions = {}
): ToolGate => {
  // The folder the session was opened on is the only grant. `@folder` grants belong to the settings layer
  // and never reached this path, so the gate states that rather than asking per call.
  const tierGate = createWorkspaceGate({
    workspaceRoot: root,
    tier: options.tier ?? 'full-access',
    listGrants: async () => [{ rootId: 'session-workspace', rootPath: resolve(root) }],
    approvals: options.approvals ?? {
      request: async (input): Promise<ApprovalOutcome> => ({
        decision: 'deny',
        reason: `"${input.tool}" needs a ${input.capability} approval, and this session has no approval channel`
      })
    }
  })

  return {
    async authorize(call: ToolCall, spec: ToolSpec): Promise<GateDecision> {
      // Same refusal the tier gate gives: a tool nobody classified is not "assumed safe". Without this, a
      // tool registered with no capability would pass the moment it has no path argument to scope.
      // capabilityForTool is the one and only reader of the capability table: it also maps the
      // `connector_*` namespace mounted by discover_scientific_tools to `read`. Indexing
      // TOOL_CAPABILITIES directly here refused every connector call in production (81 hard failures
      // plus 52 downstream, measured 2026-12-31 → 2027-01-02 in 68 real sessions).
      if (!capabilityForTool(call.name)) {
        return {
          decision: 'deny',
          reason: `tool "${call.name}" has no capability mapping, so it cannot be authorized`
        }
      }
      const path = call.arguments.path
      if (typeof path !== 'string' || path.length === 0) {
        // shell / verify / list / repo_map / search / generate_image: no single path to scope, so the
        // folder fence has nothing to say and the tier gate decides.
        return tierGate.authorize(call, spec)
      }
      // An absolute path inside the folder is what a model usually writes. The tier gate refuses every
      // absolute path (its callers work relative), so the fence translates first and the decision stays one
      // implementation: outside the folder is still a refusal, named the same way.
      if (isAbsolute(path)) {
        if (!insideRoot(root, path)) {
          return {
            decision: 'deny',
            reason: `"${path}" is outside the folder this session was opened on (${root})`
          }
        }
        const translated = relative(resolve(root), resolve(path)) || '.'
        return tierGate.authorize(
          { ...call, arguments: { ...call.arguments, path: translated } },
          spec
        )
      }
      return tierGate.authorize(call, spec)
    }
  }
}
