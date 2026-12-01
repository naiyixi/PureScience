import type { BackendId, RolloutDecision } from '../agent-runtime/rollout'
import { RuntimeRollout } from '../agent-runtime/rollout'
import type { BuiltinAgentPreference } from '../../shared/builtin-agent'

// Where the stored switch becomes a decision. Kept in main and out of the renderer: the renderer shows a
// toggle, it does not choose which runtime serves a session.
//
// A fresh rollout object per call on purpose — a cached one would keep serving the old preference after a
// toggle, which is exactly the bug a user would report as "the switch does nothing".

export type RuntimeTargetInput = { sessionKey: string; backendId: BackendId }

export const resolveRuntimeTarget = (
  preference: BuiltinAgentPreference,
  input: RuntimeTargetInput
): RolloutDecision =>
  new RuntimeRollout({ enabled: preference.enabled, percent: preference.percent }).decide(input)
