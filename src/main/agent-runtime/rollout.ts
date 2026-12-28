// Which runtime serves a session, decided in one place.
//
// The flag exists to answer one question safely: "can we turn the built-in runtime on for some sessions without
// changing anything for the rest?" So the default path must be boring — off means the ACP backend the session
// already uses, for every backend, byte for byte. A rollout that quietly reroutes 1% of sessions is a worse
// product than one that ships later.

export type RuntimeTarget = 'builtin' | 'acp'

export type BackendId =
  'claude' | 'codex' | 'opencode' | 'codebuddy' | 'hermes' | 'deepseek-harness'

// Only these can be served by the built-in runtime today. A backend that cannot be served must never be
// selected for it, whatever the percentage says — otherwise the flag silently disables a working backend.
// PB-7: 'hermes' joins the list. The built-in runtime does not depend on which ACP backend a session was
// created on — the entitlement was written before Hermes sessions could exist here, so a user whose
// framework selector sits on Hermes could never reach PureBio-agent (measured 2026-12-28: framework
// 'hermes' + builtinAgent 100% still routed the turn to the Hermes CLI). 'deepseek-harness' stays out
// until its adapter is verified with a real turn.
export const BUILTIN_ELIGIBLE_BACKENDS: readonly BackendId[] = [
  'claude',
  'codex',
  'opencode',
  'codebuddy',
  'hermes'
]

export type RolloutDecision = {
  target: RuntimeTarget
  reason: 'flag-off' | 'backend-not-eligible' | 'allowlisted' | 'bucket-hit' | 'bucket-miss'
}

export type RolloutOptions = {
  enabled: boolean
  // 0–100. Sessions are bucketed by a stable hash of their key, never by arrival order: a session must not
  // change runtime because it happened to be the 37th one created.
  percent?: number
  allowlist?: readonly string[]
  eligibleBackends?: readonly BackendId[]
}

// FNV-1a, 32-bit. Deterministic across runs and machines, which is the only property that matters here.
export const stableBucket = (key: string): number => {
  let hash = 0x811c9dc5
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash % 100
}

export class RuntimeRollout {
  private readonly options: Required<Omit<RolloutOptions, 'allowlist' | 'eligibleBackends'>> & {
    allowlist: readonly string[]
    eligibleBackends: readonly BackendId[]
  }

  constructor(options: RolloutOptions) {
    this.options = {
      enabled: options.enabled,
      percent: options.percent ?? 0,
      allowlist: options.allowlist ?? [],
      eligibleBackends: options.eligibleBackends ?? BUILTIN_ELIGIBLE_BACKENDS
    }
  }

  decide(input: { sessionKey: string; backendId: BackendId }): RolloutDecision {
    if (!this.options.enabled) return { target: 'acp', reason: 'flag-off' }

    if (!this.options.eligibleBackends.includes(input.backendId)) {
      return { target: 'acp', reason: 'backend-not-eligible' }
    }

    if (this.options.allowlist.includes(input.sessionKey)) {
      return { target: 'builtin', reason: 'allowlisted' }
    }

    if (this.options.percent <= 0) return { target: 'acp', reason: 'bucket-miss' }
    if (this.options.percent >= 100) return { target: 'builtin', reason: 'bucket-hit' }

    const bucket = stableBucket(input.sessionKey)
    return bucket < this.options.percent
      ? { target: 'builtin', reason: 'bucket-hit' }
      : { target: 'acp', reason: 'bucket-miss' }
  }

  // For the settings panel: what the current configuration would do to a session the user is looking at.
  explain(sessionKey: string, backendId: BackendId): string {
    const decision = this.decide({ sessionKey, backendId })
    const bucket = stableBucket(sessionKey)
    switch (decision.reason) {
      case 'flag-off':
        return `built-in runtime is off; ${backendId} serves this session`
      case 'backend-not-eligible':
        return `${backendId} cannot be served by the built-in runtime yet`
      case 'allowlisted':
        return `${backendId} is on the built-in allowlist (bucket ${bucket} ignored)`
      case 'bucket-hit':
        return `${backendId} is in the ${this.options.percent}% rollout (bucket ${bucket})`
      case 'bucket-miss':
        return `${backendId} is outside the ${this.options.percent}% rollout (bucket ${bucket})`
    }
  }
}
