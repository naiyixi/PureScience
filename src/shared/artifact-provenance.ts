import type { ArtifactFile, ArtifactSourceFileObservation, ArtifactWriteSource } from './artifacts'
import type {
  NotebookInputAssociation,
  NotebookKernelKind,
  NotebookInputFileSummary,
  NotebookRunEnvironmentCapture,
  NotebookRunInputFile,
  NotebookRunStatus
} from './notebook'
import type { AgentRuntimeId } from './settings'
import type { StructureMeasurement } from './structure-measurement'
import type { StructureSelection } from './structure-selection'
import type { FigureDerivationObservation, FigureDerivationStatus } from './figure-observation'
import type { ArtifactAliasLineage } from './artifact-alias-lineage'
import type { StructureSelectionLabel } from './structure-selection-label'
import type {
  PersistedActivityGroup,
  PersistedMessageRole,
  PersistedToolActivity
} from './session-persistence'
import type { RecordedConnectorReading } from './reading-fingerprint'
import type { ArtifactVersionReviewProjection } from './reviewer'
import type { StoredReproductionGrade } from './reproduction-grade'

export type CreateArtifactVersionRequest = {
  projectId: string
  appSessionId: string
  artifactStorageSessionId: string
  artifactRunId: string
  writeOperationId: string
  writeRequestChecksum: string
  rootFrameId: string
  agentFrameId: string
  messageBranchId: string
  messageBranchAncestry?: string[]
  messageAncestry?: string[]
  runtimeSegmentId: string
  promptMessageId: string
  agentName?: string
  notebookSessionId?: string
  producerRunId?: string
  // App-owned adapter classification of the imported source. Legacy or unclassified requests stay
  // fail-closed when producer attribution would otherwise depend on the absence of a file observation.
  sourceKind?: ArtifactWriteSource['kind']
  // Untrusted adapter observation hint for a local source file. Main re-observes the path under the
  // durable Notebook roots and verifies its bytes before it may support producer attribution.
  sourceFileObservation?: ArtifactSourceFileObservation
  filename: string
  contentType?: string
  titleSnapshot?: string
}

export type ReplayArtifactVersionRequest = {
  projectId: string
  appSessionId: string
  artifactStorageSessionId: string
  artifactRunId: string
  writeOperationId: string
  filename: string
  contentType?: string
  producerRunId?: string
}

export type ArtifactRpcMethod =
  'artifactCreateVersion' | 'artifactReplayVersion' | 'artifactCheckReproduction'

// App-issued capability scope for one active assistant turn. These fields are runtime-owned and
// must match every durable Artifact RPC call; the model and MCP process cannot widen the scope.
export type ArtifactRpcCapabilityBinding = {
  projectId: string
  appSessionId: string
  artifactStorageSessionId: string
  artifactRunId: string
  rootFrameId: string
  agentFrameId: string
  messageBranchId: string
  messageBranchAncestry?: readonly string[]
  messageAncestry?: readonly string[]
  runtimeSegmentId: string
  promptMessageId: string
  agentName?: string
  notebookSessionId?: string
  allowedMethods?: ArtifactRpcMethod[]
}

export type ArtifactVersionFile = ArtifactFile & {
  artifactId: string
  versionId: string
  versionNumber: number
  checksum: string
  createdAt: string
  producerRunId?: string
  environment?: string
}

export type FinalizeArtifactVersionsRequest = {
  projectId: string
  appSessionId: string
  artifactRunId: string
  artifactVersionIds: string[]
  rootFrameId: string
  agentFrameId: string
  messageBranchId: string
  runtimeSegmentId: string
  promptMessageId: string
  messageId: string
  messageBranchAncestry?: string[]
  messageAncestry?: string[]
}

export type GetArtifactLineageRequest = {
  projectId: string
  appSessionId: string
  artifactId: string
}

export type GetArtifactVersionProvenanceRequest = GetArtifactLineageRequest & {
  versionId: string
}

export type ArtifactVersionIdentity = GetArtifactVersionProvenanceRequest

const ARTIFACT_VERSION_LOCATOR_PREFIX = 'artifact-version:'

// Renderer state persists this opaque, root-independent identity instead of a local filesystem path.
// Main parses it and resolves the immutable Version through SQLite after every data-root migration.
export const createArtifactVersionLocator = (identity: ArtifactVersionIdentity): string =>
  `${ARTIFACT_VERSION_LOCATOR_PREFIX}${[
    identity.projectId,
    identity.appSessionId,
    identity.artifactId,
    identity.versionId
  ]
    .map(encodeURIComponent)
    .join('/')}`

export const parseArtifactVersionLocator = (value: string): ArtifactVersionIdentity | undefined => {
  if (!value.startsWith(ARTIFACT_VERSION_LOCATOR_PREFIX)) return undefined
  const parts = value.slice(ARTIFACT_VERSION_LOCATOR_PREFIX.length).split('/')
  if (parts.length !== 4 || parts.some((part) => part.length === 0)) return undefined

  try {
    const [projectId, appSessionId, artifactId, versionId] = parts.map(decodeURIComponent)
    if (!projectId || !appSessionId || !artifactId || !versionId) return undefined
    return { projectId, appSessionId, artifactId, versionId }
  } catch {
    return undefined
  }
}

// Lineage crosses IPC and is persisted in renderer state, so it deliberately excludes root-bound
// path/fileUrl fields. File access goes through the opaque Artifact Version locator above.
export type ArtifactVersionDescriptor = Omit<ArtifactVersionFile, 'path' | 'fileUrl'> & {
  state: 'pending' | 'finalized'
  messageId?: string
}

export type ArtifactLineageProvenance = {
  artifactId: string
  filename: string
  originSession: {
    sessionId: string
    state: 'active' | 'deleting' | 'deleted'
    title?: string
    deletedAt?: string
  }
  versions: ArtifactVersionDescriptor[]
}

type ArtifactEnvironmentUnavailableReason = Extract<
  NotebookRunEnvironmentCapture,
  { state: 'unavailable' }
>['reason']

export type ArtifactProducerUnavailableReason =
  'producer-not-supplied' | 'producer-source-unverifiable' | 'user-edit'

export type ArtifactVersionAvailability =
  | { state: 'available' | 'partial' }
  | {
      state: 'unavailable'
      reason: ArtifactProducerUnavailableReason | ArtifactEnvironmentUnavailableReason
    }

export type ArtifactVersionInputEvidence = {
  ordinal: number
  input_file_version_id: string
  source_kind: 'upload-version' | 'artifact-version'
  source_file_id: string
  source_version_number?: number
  source_created_at?: string
  source_project_id: string
  source_session_id: string
  filename: string
  content_type?: string
  size_bytes: number
  checksum: string
  storage_key: string
  strongest_association: NotebookInputAssociation
}

export type ArtifactVersionEnvironmentEvidence = {
  capture_kind: 'completed-run'
  environment_name: string
  kernel_kind: 'python' | 'r'
  runtime_source: 'managed' | 'external'
  runtime_version?: string
  platform?: string
  architecture?: string
  packages: Array<{
    name: string
    version?: string
    version_status: 'known' | 'unavailable'
    ecosystem: 'python' | 'r' | 'native' | 'unknown'
    evidence_sources: Array<
      | 'python-importlib-metadata'
      | 'python-kernel-modules'
      | 'r-installed-packages'
      | 'r-session-info'
    >
    loaded_state: 'attached' | 'loaded' | 'installed-only' | 'unknown'
    library_rank?: number
    library_scope?: 'environment' | 'user' | 'system' | 'unknown'
    built_for_runtime?: string
    priority?: 'base' | 'recommended' | 'other'
  }>
  python_version?: string
  r_version?: string
  inventory_sources: Array<'kernel-native' | 'interpreter-native' | 'operation-log'>
  installed_inventory: {
    captured_at: string
    source: 'full-scan' | 'cache-reused'
    validation: 'full-scan' | 'best-effort'
  }
  op_log?: Array<{
    operation_id: string
    timestamp: string
    operation: 'create' | 'install' | 'uninstall' | 'update'
    packages: string[]
    result: 'success' | 'failure'
    attempts: Array<{
      group_ordinal: number
      installer:
        | 'conda'
        | 'pip'
        | 'uv'
        | 'poetry'
        | 'r-install-packages'
        | 'renv'
        | 'pak'
        | 'biocmanager'
        | 'unknown'
      packages: string[]
      status: 'succeeded' | 'failed' | 'skipped'
      mutation_risk: 'none' | 'possible' | 'confirmed' | 'unknown'
      reason?:
        | 'package-not-found'
        | 'solver-failed'
        | 'installer-unavailable'
        | 'permission'
        | 'network'
        | 'authentication'
        | 'tls-policy'
        | 'validation'
        | 'cancelled'
        | 'process-unconfirmed'
        | 'recovery-blocked'
        | 'unknown'
    }>
    fallback_used: boolean
    inventory_refresh: 'published' | 'unchanged' | 'failed'
    inventory_refresh_attempts: Array<{
      attempt: number
      trigger: 'terminal' | 'recovery'
      timestamp: string
      result: 'published' | 'unchanged' | 'failed'
      error?: string
    }>
    package_changes?: Array<{
      name: string
      ecosystem: 'python' | 'r' | 'native' | 'unknown'
      relationship: 'requested' | 'dependency' | 'unattributed'
      change: 'installed' | 'updated' | 'removed' | 'unchanged' | 'observed'
      before_version?: string
      after_version?: string
      library_rank?: number
      library_scope?: 'environment' | 'user' | 'system' | 'unknown'
    }>
  }>
  op_log_truncation?: {
    omitted_count: number
    earliest_retained_at?: string
  }
  captured_at: string
  source_manifest_checksum: string
  complete: boolean
  capture_status: 'complete' | 'partial'
  warnings?: string[]
}

export type ArtifactVersionEvidence = {
  schema_version: 1
  project_id: string
  app_session_id: string
  artifact_id: string
  version_id: string
  version_number: number
  filename: string
  content_type?: string
  size_bytes: number
  checksum: string
  created_at: string
  agent_name?: string
  conversation: {
    root_frame_id: string
    agent_frame_id: string
    message_branch_id: string
    runtime_segment_id: string
    prompt_message_id: string
  }
  is_user_upload: false
  reproduction_code?: string
  execution_snapshot_checksum?: string
  execution_status: ArtifactVersionAvailability
  inputs: ArtifactVersionInputEvidence[]
  producer:
    | {
        state: 'available'
        notebook_session_id: string
        producer_run_id: string
        run_index: number
        kernel_kind: NotebookKernelKind
        association_method:
          | 'agent-declared-and-session-validated'
          | 'agent-declared-earlier-turn-validated'
          | 'server-inferred-file-observation'
        environment_manifest_checksum?: string
        /** Environment-defining digest; equal across runs of one environment. */
        environment_fingerprint?: string
      }
    | { state: 'unavailable'; reason: ArtifactProducerUnavailableReason }
  environment?: ArtifactVersionEnvironmentEvidence
  environment_status: ArtifactVersionAvailability
}

export type ProvenanceNotebookOutput =
  | { type: 'text'; text: string; truncated?: boolean }
  | { type: 'error'; name?: string; message: string; traceback?: string[] }
  | { type: 'table'; columns: string[]; rowCount: number; previewRows: unknown[][] }
  | { type: 'omitted-media'; mimeType: string; byteLength?: number }

export type ProvenanceNotebookRun = {
  runId: string
  runIndex: number
  agentFrameId: string
  messageBranchId: string
  runtimeSegmentId: string
  promptMessageId: string
  kernelKind: NotebookKernelKind
  environmentName?: string
  script: string
  scriptTruncated?: true
  status: NotebookRunStatus
  executionCount?: number
  startedAt: string
  completedAt?: string
  outputs: ProvenanceNotebookOutput[]
  inputFileVersionKeys: Array<{
    sourceKind: NotebookRunInputFile['sourceKind']
    inputFileVersionId: string
  }>
  hasOmittedFiles?: true
  hasOmittedInputs?: true
  omittedOutputCount?: number
}

export type ArtifactExecutionInputAvailability =
  | { state: 'available' }
  | {
      state: 'unavailable'
      reason: 'input-content-missing' | 'input-content-corrupt'
    }

export type ProvenanceExecutionInputFile = NotebookInputFileSummary & {
  availability: ArtifactExecutionInputAvailability
}

// Persisted only in main-process SQLite/immutable execution.json. storageKey is required to verify and
// resolve the exact input Version, but this type must never cross the renderer IPC seam.
export type PersistedArtifactExecutionSnapshot = {
  schemaVersion: 2
  rootFrameId: string
  agentFrameId: string
  messageBranchId: string
  terminalPromptMessageId: string
  producerRunId: string
  producerRunIndex: number
  // True when the run that produced the artifact ran in an earlier turn of this branch. The recipe carries it
  // so a reader sees the crossing instead of inferring it from a prompt id that does not match.
  producerRunEarlierTurn?: boolean
  /** Which identities differed because of that crossing (turn-scoped ones only). */
  producerRunDifferingFields?: string[]
  createdAt: string
  inputFiles: NotebookRunInputFile[]
  runs: ProvenanceNotebookRun[]
  truncation?: {
    reason: 'payload-limit'
    omittedLeadingRunCount: number
    omittedOutputCount: number
    omittedInputCount: number
  }
}

// Renderer-safe execution projection. Input storage keys are resolved in main and replaced with the
// current immutable-byte availability before this value crosses IPC.
export type ArtifactExecutionSnapshot = Omit<PersistedArtifactExecutionSnapshot, 'inputFiles'> & {
  inputFiles: ProvenanceExecutionInputFile[]
}

/** One structure observation as it was recorded at turn time (see the journal in src/main/structure). */
export type RecordedStructureObservation = {
  /** ISO 8601, the moment the turn carrying it was prepared. */
  recordedAt: string
  /**
   * Every kind the journal can record has to be representable here: a kind that is written but not
   * representable would be dropped by the projection, and a dropped row reads as "nothing was recorded".
   * `figure-derivation`（U4）is what an illustration was classified as and what could be derived from it.
   */
  kind: 'selection' | 'measurement' | 'figure-derivation'
  selection?: StructureSelection
  measurement?: StructureMeasurement
  /** D4: what the user called that region, as it was at that moment (normalised at the recording point). */
  label?: StructureSelectionLabel
  /** U4: the illustration derivation this entry records, with its input fingerprint. */
  figureDerivation?: FigureDerivationObservation
  /**
   * U4-f: whether that derivation is still supported by the latest basis recorded for the same figure.
   * Computed in main from the session's FULL journal (a later derivation may sit outside this Version's
   * window and still supersede an earlier one), so the renderer displays a verdict rather than guessing
   * one. Present exactly on `figure-derivation` rows: a missing field means "not a derivation row",
   * never "no verdict".
   */
  figureDerivationStatus?: FigureDerivationStatus
}

export type ArtifactVersionProvenance = {
  descriptor: ArtifactVersionDescriptor
  contentStatus:
    { state: 'available' } | { state: 'unavailable'; reason: 'missing' | 'checksum-mismatch' }
  evidence: ArtifactVersionEvidence
  execution?: ArtifactExecutionSnapshot
  messages:
    | {
        state: 'available'
        items: ProvenanceMessage[]
        activities: PersistedToolActivity[]
        activityGroups: PersistedActivityGroup[]
      }
    | {
        state: 'unavailable'
        reason: 'not-loaded' | 'message-snapshot-pending' | 'message-snapshot-corrupt'
      }
  review:
    | {
        state: 'available'
        value: ArtifactVersionReviewProjection
      }
    | {
        state: 'unavailable'
        reason: 'not-loaded' | 'not-triggered' | 'source-session-unavailable'
      }
  /**
   * The structure observations (a selected region, a measured distance/angle) recorded in this Version's
   * session. Same shape and the same honest limits as `readings` below: attribution is SESSION + TIME
   * WINDOW and the window is ENFORCED, not implied.
   *
   * The payload travels with the record (not just a fingerprint) because the point of this section is to
   * be able to jump back to the observation: the renderer recomputes the fingerprint from the payload with
   * the shared functions, so the two can never drift apart.
   */
  structureObservations:
    | {
        state: 'available'
        attribution: 'session-window' | 'session'
        items: RecordedStructureObservation[]
        dropped: number
        /** 有时间戳、但写在版本写出之后 ⇒ 不在窗口内，数量如实报出。 */
        afterWindow: number
        /** 时间戳无法解析 ⇒ 既不能说在窗口内、也不能说晚于版本，单独具名。 */
        undated: number
      }
    | {
        state: 'unavailable'
        reason: 'not-loaded' | 'not-recorded' | 'unreadable'
      }
  /**
   * The connector readings recorded in this Version's session, so a number in a report can be walked
   * back to the bytes it came from instead of ending at the tool result.
   *
   * Read the attribution literally: it is SESSION + TIME WINDOW, not per-run causality. The connector
   * service knows which session called it and nothing finer — a run id reaching that layer would have
   * come from RPC parameters, which are not authority.
   *
   * "Window" is ENFORCED, not implied: `items` are the readings recorded at or before this Version's
   * `created_at`. Readings taken later in the same session belong to later work and are NOT listed —
   * they are counted in `afterWindow` so their absence is stated rather than left to be inferred. That
   * makes an item a real link to check, and still NOT a claim that this Version was derived from it.
   */
  /**
   * B2-3: this Version's producing run, alias-level lineage — the values that run wrote that a LATER run
   * changed, whether by a plain rewrite, in place, or through an alias chain. Absent means this read did
   * not carry the section (or the Version names no producing run to scope it to): it never means the
   * dependencies are clean. Each row carries the producer's content hash and the recipe version, so it is
   * recomputable from the run record rather than trusted.
   */
  aliasLineage?: ArtifactAliasLineage

  /**
   * The reproduction grade last stored beside this Version (`reproduction-grade.json`).
   *
   * Absent means no grade has been stored for this Version (or this read did not load the section) —
   * it never means the version passed. `unavailable / unreadable` means a file exists but cannot be
   * parsed as a stored grade, which is not the same as "never graded" and is named as such.
   */
  reproduction?:
    | ({ state: 'available' } & StoredReproductionGrade)
    | { state: 'unavailable'; reason: 'unreadable' }

  readings:
    | {
        state: 'available'
        /**
         * `session-window` when the window could be enforced (the Version's evidence carries a
         * parseable `created_at`); `session` when it could NOT, in which case every reading of the
         * session is listed and the surface must say that the window is missing rather than print a
         * promise it cannot keep.
         */
        attribution: 'session-window' | 'session'
        /** Readings recorded at or before this Version's `created_at`. */
        items: RecordedConnectorReading[]
        /** Entries the journal dropped to stay inside its cap, so a short list is explainable. */
        dropped: number
        /** Readings in the journal that fall AFTER this Version was written, hence not listed above. */
        afterWindow: number
      }
    | {
        state: 'unavailable'
        reason: 'not-loaded' | 'not-recorded' | 'unreadable'
      }
}

export type ArtifactVersionCoreProvenance = Pick<
  ArtifactVersionProvenance,
  'descriptor' | 'contentStatus' | 'evidence'
>

export type ArtifactVersionExecutionProvenance = Pick<ArtifactVersionProvenance, 'execution'>
export type ArtifactVersionMessagesProvenance = Pick<ArtifactVersionProvenance, 'messages'>
export type ArtifactVersionReviewProvenance = Pick<ArtifactVersionProvenance, 'review'>

export type ProvenanceMessagePart =
  | { type: 'text'; text: string }
  | { type: 'skill'; name: string }
  | { type: 'artifact'; versionId?: string; name: string }
  | { type: 'session'; id: string; title: string }

export type ProvenanceMessage = {
  id: string
  parentMessageId?: string
  supersedesMessageId?: string
  role: PersistedMessageRole
  content: string
  parts?: ProvenanceMessagePart[]
  artifacts?: Array<{ versionId: string; name: string }>
  createdAt: number
  hasOmittedMedia?: boolean
  agentAttribution?: {
    // Runtime identity (built-in loop included), matching the runtime segment it is read from.
    frameworkId: AgentRuntimeId
    agentName?: string
    model?: string
  }
}

type ArtifactMessageSnapshotBase = {
  snapshotId: string
  rootFrameId: string
  agentFrameId: string
  messageBranchId: string
  terminalMessageId: string
  createdAt: string
  messages: ProvenanceMessage[]
}

export type ArtifactMessageSnapshotFile =
  | (ArtifactMessageSnapshotBase & { schemaVersion: 2 })
  | (ArtifactMessageSnapshotBase & {
      schemaVersion: 3
      activities: PersistedToolActivity[]
      activityGroups: PersistedActivityGroup[]
    })
