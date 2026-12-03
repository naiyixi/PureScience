// The record sheet's facts, shared by the collector (main), the page renderer (renderer) and the export
// writer. Deliberately a plain data shape: the sheet is assembled from stores, then rendered — nothing in
// here is prose the collector invented.

/** Why a file's hash is, or is not, worth anything to the reader. */
export type RecordSheetFileState =
  /** Recomputed from the bytes and equal to what the store recorded. */
  | 'confirmed'
  /** Recomputed from the bytes; the store recorded nothing to compare against. */
  | 'recomputed'
  /** Recomputed from the bytes and it does NOT equal what the store recorded. */
  | 'mismatch'
  /** The store recorded a hash; the bytes were not re-read, so this is the store's claim only. */
  | 'recorded-only'
  /** The store recorded nothing and the bytes were not re-read. */
  | 'unrecorded'
  /** Too large to re-hash under this sheet's bound. */
  | 'too-large'
  /** The bytes could not be read at all. */
  | 'unreadable'

export type RecordSheetFileFact = {
  name: string
  source: string
  size: number
  /** What the store said, without the `sha256:` prefix. */
  recorded?: string
  /** What this machine computed from the bytes. */
  actual?: string
  state: RecordSheetFileState
}

export type RecordSheetApproval = {
  /** `profile` is the posture the session ran under; `refusal` is a boundary the gate enforced at runtime. */
  kind: 'profile' | 'refusal'
  detail: string
}

export type RecordSheetFacts = {
  session: { id: string; projectId: string; title?: string; createdAt: number; updatedAt: number }
  who: {
    localUser: string
    signerName: string
    keyId: string
    frameworkId?: string
    backendId?: string
  }
  when: {
    sessionCreatedAt: number
    sessionUpdatedAt: number
    firstActivityAt?: number
    lastActivityAt?: number
    messageCount: number
  }
  /** One row per distinct framework/backend/model the session actually ran on. */
  models: ReadonlyArray<{
    /** The runtime that owns the session. */
    frameworkId: string
    /** What the ACP provider reported about itself, when that differs from the owner. */
    reportedFrameworkId?: string
    backendId: string
    model: string
    startedAt?: number
    endedAt?: number
  }>
  work: {
    toolCalls: number
    byTool: ReadonlyArray<{
      tool: string
      completed: number
      failed: number
      /** The tool names this provider ran, as the transcript named them. */
      names: ReadonlyArray<string>
    }>
    failures: ReadonlyArray<{ tool: string; reason: string }>
  }
  files: ReadonlyArray<RecordSheetFileFact>
  approvals: ReadonlyArray<RecordSheetApproval>
  /** What this sheet does not claim. Rendered as its own closing section, never dropped. */
  notClaimed: ReadonlyArray<string>
}

export type RecordSheetRequest = { projectId: string; sessionId: string }

export type RecordSheetOutcome =
  | { status: 'ok'; facts: RecordSheetFacts }
  | { status: 'session-missing' }
  | { status: 'session-unreadable' }
