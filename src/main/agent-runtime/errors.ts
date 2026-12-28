// Failure vocabulary for the built-in agent runtime.
//
// The rule this file exists to enforce: a failure must say *what* failed, not only which bucket it fell
// into. The shipped alternative (four external agent adapters) has cost us three real defects in one
// release — an env placeholder used as a bearer token, an external CLI landing on a node without fts5,
// and an adapter superseded by its successor leaving nothing but `errorCategory: "error"`. Every one of
// those was diagnosable from a single field that the code never carried.
//
// So: every error here carries a kind (for grouping), a name (the concrete throwing class or code), a
// message written for a human, and an optional detail with secrets removed.

export type AgentFailureKind =
  'provider' | 'transport' | 'tool' | 'permission' | 'cancel' | 'timeout' | 'protocol' | 'internal'

// Credentials show up in provider error bodies far more often than anyone expects — an auth failure
// routinely echoes the key it rejected. Redaction happens at construction, not at render time, so a
// detail string can never travel further than this file while still holding a usable secret.
const SECRET_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***'],
  [/\bpk-[A-Za-z0-9_-]{6,}/g, 'pk-***'],
  [/\bak-[A-Za-z0-9_-]{6,}/g, 'ak-***'],
  [/\bgh[pousr]_[A-Za-z0-9]{8,}/g, 'gh*_***'],
  [/\b[A-Fa-f0-9]{40,}\b/g, '***'],
  [/\b[A-Za-z0-9_-]{48,}\b/g, '***']
]

export const redactSecrets = (text: string): string => {
  let output = text
  for (const [pattern, replacement] of SECRET_PATTERNS)
    output = output.replace(pattern, replacement)
  return output
}

export type AgentFailureShape = {
  kind: AgentFailureKind
  name: string
  message: string
  detail?: string
  retryable: boolean
}

export type AgentRuntimeErrorOptions = {
  detail?: string
  retryable?: boolean
  cause?: unknown
  // Vendor-provided Retry-After, in ms, when the failure came from an HTTP response that carried one.
  retryAfterMs?: number
}

export class AgentRuntimeError extends Error {
  readonly kind: AgentFailureKind
  readonly detail?: string
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly causeName?: string

  constructor(kind: AgentFailureKind, message: string, options: AgentRuntimeErrorOptions = {}) {
    super(message)
    this.name = 'AgentRuntimeError'
    this.kind = kind
    this.retryable = options.retryable ?? false
    this.retryAfterMs = options.retryAfterMs
    this.detail = options.detail === undefined ? undefined : redactSecrets(options.detail)
    if (options.cause !== undefined) {
      // The concrete class or code of the underlying error is the part that actually identifies the
      // fault; keeping only `Error` throws it away.
      const cause = options.cause
      this.causeName =
        cause instanceof Error
          ? (cause.name || 'Error') + (cause.message ? `: ${redactSecrets(cause.message)}` : '')
          : typeof cause === 'string'
            ? redactSecrets(cause)
            : 'unknown'
    }
  }

  toShape(): AgentFailureShape {
    return {
      kind: this.kind,
      name: this.causeName ?? this.name,
      message: redactSecrets(this.message),
      ...(this.detail === undefined ? {} : { detail: this.detail }),
      retryable: this.retryable
    }
  }
}

// The PureBio-agent runtime ships as its own CJS bundle (downloaded, not part of the app bundle), so it
// carries its own copy of this class. An AgentRuntimeError a main-process seam throws across that boundary
// (the plan seam, for one) is not `instanceof` this copy — recognising it by shape keeps its kind, detail
// and retryability instead of degrading it to "internal: AgentRuntimeError".
export const isAgentRuntimeError = (error: unknown): error is AgentRuntimeError =>
  error instanceof AgentRuntimeError ||
  (error instanceof Error &&
    error.name === 'AgentRuntimeError' &&
    typeof (error as Partial<AgentRuntimeError>).kind === 'string' &&
    typeof (error as Partial<AgentRuntimeError>).toShape === 'function')

// Turns anything thrown by a provider, a tool or a transport into the same shape. A plain string throw
// is legal in JS and does happen inside subprocess plumbing, so it is handled rather than assumed away.
export const describeFailure = (error: unknown): AgentFailureShape => {
  if (isAgentRuntimeError(error)) return error.toShape()
  if (error instanceof Error) {
    return {
      kind: 'internal',
      name: error.name || 'Error',
      message: redactSecrets(error.message || '(no message)'),
      retryable: false
    }
  }
  if (typeof error === 'string') {
    return {
      kind: 'internal',
      name: 'ThrownString',
      message: redactSecrets(error),
      retryable: false
    }
  }
  return { kind: 'internal', name: 'ThrownValue', message: String(error), retryable: false }
}

export const asRuntimeError = (
  kind: AgentFailureKind,
  error: unknown,
  context: string
): AgentRuntimeError => {
  const shape = describeFailure(error)
  return new AgentRuntimeError(kind, `${context} failed: ${shape.name}`, {
    detail: shape.detail ?? shape.message,
    retryable: shape.retryable,
    cause: error
  })
}
