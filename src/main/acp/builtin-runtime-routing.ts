import { isAbsolute, relative, resolve, sep } from 'node:path'
import { TOOL_CAPABILITIES } from '../agent-runtime/gate'
import { RuntimeRollout, type BackendId } from '../agent-runtime/rollout'
import type { BuiltinAgentPreference } from '../../shared/builtin-agent'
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
// the session was opened on and nothing else. `shell` is allowed because the built-in runtime's whole point
// is running the project's own commands — but its writes are still fenced by the seatbelt profile.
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

export const createScopedWorkspaceGate = (root: string): ToolGate => ({
  async authorize(call: ToolCall, _spec: ToolSpec): Promise<GateDecision> {
    // Same refusal the tier gate gives: a tool nobody classified is not "assumed safe". Without this, a
    // tool registered with no capability would pass the moment it has no path argument to scope.
    if (!TOOL_CAPABILITIES[call.name]) {
      return {
        decision: 'deny',
        reason: `tool "${call.name}" has no capability mapping, so it cannot be authorized`
      }
    }
    const path = call.arguments.path
    if (typeof path !== 'string' || path.length === 0) {
      // shell / verify / list / repo_map / search: no single path to scope, allowed by the switch itself.
      return { decision: 'allow' }
    }
    if (isAbsolute(path) && !insideRoot(root, path)) {
      return {
        decision: 'deny',
        reason: `"${path}" is outside the folder this session was opened on (${root})`
      }
    }
    return insideRoot(root, path)
      ? { decision: 'allow' }
      : {
          decision: 'deny',
          reason: `"${path}" resolves outside the folder this session was opened on (${root})`
        }
  }
})
