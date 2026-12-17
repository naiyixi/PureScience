// Renderer-safe description of one generated file without embedding file contents.
export type ArtifactFile = {
  id: string
  projectName: string
  sessionId: string
  messageId?: string
  runId?: string
  name: string
  path: string
  fileUrl: string
  mimeType?: string
  size: number
  mtimeMs: number
  // Native Provenance Versions use id === versionId. These fields are absent on compatibility files.
  artifactId?: string
  versionId?: string
  versionNumber?: number
  checksum?: string
  createdAt?: string
  producerRunId?: string
  environment?: string
  // Present only when a produced Version was never published: its run closed without ever writing a
  // publication intent, so the file exists on disk but is not an artifact. Absent on published files.
  publication?: 'unpublished'
  /** Which named reason left it unpublished, when the producer recorded one. */
  publicationReason?: ArtifactVersionStateReason
  /**
   * How the file came to exist. `workspace-adopted` means the runtime found it in the workspace after the
   * run and registered it — it was not written through the artifact tool, so the UI must not present it as
   * something the agent deliberately produced. Absent means an ordinary write.
   *
   * Named `writeKind`, not `kind`: `PersistedArtifact.kind` already means the file-origin taxonomy
   * (`workspace-file` / `external-file` / `managed-file`) and the two would collide.
   */
  writeKind?: 'plan' | 'workspace-adopted'
}

// A user-picked reference to an existing file (upload or generated output) inserted via the
// composer `@` mention. Carries the durable path so the runtime can resolve and attach the file.
export type ArtifactReference = {
  id: string
  name: string
  path: string
  source: 'upload' | 'artifact'
  mimeType?: string
  // Reserved for a future version switcher; no version UI ships yet.
  versionId?: string
}

// Reserved reference shape for future user-linked folders. Persist only a granted root id and a
// relative path; never expose or accept an arbitrary renderer-provided absolute path.
export type LinkedFolderFileReference = {
  id: string
  name: string
  source: 'linked-folder'
  rootId: string
  relativePath: string
  mimeType?: string
}

export type FileReference = ArtifactReference | LinkedFolderFileReference

export type ArtifactWriteEncoding = 'utf8' | 'base64'

export type ArtifactWriteSource =
  | {
      kind: 'inline'
      content: string
      encoding: ArtifactWriteEncoding
    }
  | {
      kind: 'localPath'
      path: string
    }

// Trusted metadata captured by the app while importing an unchanged local source file. It remains
// internal to the main-process persistence path and is never accepted from the model tool schema.
export type ArtifactSourceFileObservation = {
  path: string
  sizeBytes: number
  mtimeMs: number
  // Which directory a relative source name resolved against, and the other probed roots that hold a file of
  // the same name. Recorded because the relative rule is deliberate (during a Notebook turn a bare name
  // resolves against the kernel directory) and a writer that saved elsewhere had no way to see which
  // directory answered, or that its own file was sitting in an unprobed-looking place under the same name.
  resolvedFrom?: string
  alsoPresentIn?: string[]
}

// Default logical project bucket used until the app exposes user-selected project names.
export const DEFAULT_ARTIFACT_PROJECT_NAME = 'default-project'

// Repository write request for files that are still scoped to an active assistant run.
export type WritePendingArtifactFileRequest = {
  projectName: string
  sessionId: string
  runId: string
  filename: string
  mimeType?: string
  kind?: 'plan' | 'workspace-adopted'
  source: ArtifactWriteSource
}

// Renderer request to claim a runtime-generated run for a concrete message id.
export type FinalizeRunArtifactsRequest = {
  claimId: string
  messageId: string
}

// The only finalization failure the renderer may recover inside one event delivery. Other failures
// remain rejected IPC calls so proof and compatibility errors cannot accidentally become retryable.
export const ARTIFACT_OWNERSHIP_PERSISTENCE_RACE = 'ownership-persistence-race' as const

// A run that closed its turn without ever writing its publication intent can never become published:
// the intent is written exactly once, at turn end. Naming that outcome keeps the rows and their bytes
// (so nothing is destroyed) while letting every reader say "produced but never published" instead of
// showing a pending Version that silently never resolves.
/** The two reasons a produced Version can never become an artifact, named for the user. */
export const ARTIFACT_VERSION_UNPUBLISHED_NO_INTENT = 'no-publication-intent'
export const ARTIFACT_VERSION_UNPUBLISHED_AMBIGUOUS_TURN = 'ambiguous-turn-message'
export type ArtifactVersionStateReason =
  typeof ARTIFACT_VERSION_UNPUBLISHED_NO_INTENT | typeof ARTIFACT_VERSION_UNPUBLISHED_AMBIGUOUS_TURN

export const ARTIFACT_VERSION_UNPUBLISHED = 'unpublished' as const

export type ArtifactFinalizationErrorCode = typeof ARTIFACT_OWNERSHIP_PERSISTENCE_RACE

export type FinalizeRunArtifactsResult =
  | { ok: true; artifacts: ArtifactFile[] }
  | { ok: false; code: ArtifactFinalizationErrorCode; message: string }

// Renderer request to open one managed artifact through main-process path validation.
export type OpenArtifactFileRequest = {
  path: string
}
// Renderer-originated edit of an existing text Artifact Version: publishes a NEW immutable version
// in the same lineage (source version untouched). sourceVersionId must reference a finalized version
// of the session; the edit is finalized immediately and carries no agent/message association.
// Restoring an older Version: the bytes of an existing Version become a NEW Version on the same artifact.
//
// Not a time travel and not a delete: history keeps both, and the restored Version is the one a reader is
// looking at afterwards. Text only — a binary version (an image, a workbook) has no meaningful "edit" path
// through `writeUserEditedVersion`, and pretending otherwise would publish bytes nobody verified.
export type RestoreArtifactVersionRequest = {
  projectId: string
  appSessionId: string
  artifactStorageSessionId: string
  versionId: string
}

export type RestoreArtifactVersionResult =
  | { status: 'restored'; version: ArtifactFile }
  // The four reasons `readVersionContent` can decline, passed through rather than flattened into one
  // "failed": "this version is an image" and "the storage went away" are different news.
  | { status: 'refused'; reason: 'not-text' | 'too-large' | 'unavailable' | 'read-failed' }

// Renderer request for the composer's explicit Generate image entry. The prompt is sent to the
// configured provider's images endpoint and every returned image is stored as an Artifact Version of
// the named session. No agent turn is involved, so no message owns the result.
export type GenerateImageArtifactRequest = {
  projectId: string
  sessionId: string
  prompt: string
  filename?: string
  // Provider size token, e.g. 1024x1024. Omitted uses the provider default.
  size?: string
  // Explicit image model for providers that need one (Zhipu takes cogview-3-flash, for example).
  model?: string
}

export type GenerateImageArtifactResult = {
  images: Array<{ artifactId: string; filename: string; mimeType: string }>
  model?: string
  revisedPrompt?: string
}

export type WriteUserEditedVersionRequest = {
  projectId: string
  appSessionId: string
  artifactStorageSessionId: string
  sourceVersionId: string
  content: string
  contentType?: string
}

// Renderer request for a bounded text preview of one managed artifact.
export type ReadArtifactPreviewRequest = {
  path: string
  projectId?: string
  sessionId?: string
  maxBytes?: number
  encoding?: 'utf8' | 'base64'
  offset?: number
}

export type ArtifactPreviewResult = {
  content: string
  encoding: 'utf8' | 'base64'
  size: number
  truncated: boolean
  offset?: number
  nextOffset?: number
}

// One question, asked for many files at once: "is this still on disk?" Every artifact card in a transcript
// used to ask it one file at a time, and each ask paid for a full content resolve (a query, the whole file
// read, and its checksum) to answer a yes/no. Batched per session, the ids resolve in one query and only a
// stat per file remains — and the caller gets the answer per path it asked about.
export type ProbeArtifactAvailabilityItem = {
  path: string
  source: 'artifact' | 'upload' | 'notebook-input'
  projectId?: string
  sessionId?: string
}

export type ProbeArtifactAvailabilityRequest = {
  items: ProbeArtifactAvailabilityItem[]
}

export type ProbeArtifactAvailabilityResult = {
  /** The requested paths that could not be resolved to a file that is present. */
  unavailable: string[]
}

export const MAX_ARTIFACT_AVAILABILITY_PATHS = 200

// Repository request that moves pending run files into a durable message directory.
export type MovePendingRunArtifactsRequest = {
  projectName: string
  sessionId: string
  sourceSessionId?: string
  runId: string
  messageId: string
  artifactVersionIds?: string[]
  provenanceContext?: {
    rootFrameId: string
    agentFrameId: string
    messageBranchId: string
    runtimeSegmentId: string
    promptMessageId: string
  }
}

// Repository request for files written during a run before the renderer finalizes them.
export type ListPendingRunArtifactsRequest = {
  projectName: string
  sessionId: string
  runId: string
}

// Public message-file list request shape before the project name is resolved.
export type ListMessageArtifactsRequest = {
  sessionId: string
  messageId: string
}

// Renderer request to enumerate every finalized artifact on disk for one project, so the file library
// can surface files whose owning session was deleted (the project name matches the durable project id).
export type ListProjectArtifactsRequest = {
  projectName: string
}

// A copied conversation stores native generated-file Version ids in its messages, not paths or a
// second file-library entry. Keep this query small because it is issued while historical messages
// mount in the renderer.
export const MAX_ARTIFACT_VERSION_DESCRIPTOR_IDS = 100

// Renderer input for resolving immutable native Artifact Versions referenced by one visible Session.
// Main validates the Session's persisted project ownership before applying this project scope.
export type ResolveArtifactVersionDescriptorsRequest = {
  projectId: string
  appSessionId: string
  versionIds: string[]
}

// Renderer request to re-finalize pending artifacts a crash left behind: the persisted message still
// references `.pending/<run>/<file>` paths whose in-memory finalize claim was lost on restart. Returns
// the message's finalized files so the renderer can replace the stale pending references.
export type ReconcilePendingArtifactsRequest = {
  projectName: string
  sessionId: string
  messageId: string
  pendingPaths: string[]
}

// Internal repository list request after the app has resolved the logical project bucket.
export type ListProjectMessageArtifactsRequest = ListMessageArtifactsRequest & {
  projectName: string
}
