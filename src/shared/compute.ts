import type { ExecutionProtectionSnapshot } from './execution-protection'

// Shared compute-host types crossing the main <-> renderer IPC boundary.
//
// Phase 1 (issue 01) covers host record management only: the SQLite/Prisma layer owns ComputeHost
// rows (see src/main/compute). Probe/SSH execution and approvals land in later issues. Timestamps are
// normalized to epoch milliseconds at the repository boundary so the renderer treats them like other
// persisted timestamps. No credentials are ever stored — only an ssh alias and optional overrides.

// Host topology, inferred by probe in a later issue. Persisted so downstream issues can branch on it;
// Phase 1 never reads it for behavior.
export type ComputeHostShape = 'direct_ssh' | 'scheduler_cluster' | 'bridge_runner'

// How jobs are executed on a registered host. 'direct_ssh' runs the job command under a detached SSH
// session (pid handle); 'slurm' submits the job through the host's scheduler (sbatch/squeue handle).
// 'slurm' is selectable only when the probe detected a scheduler (detectedScheduler === 'slurm').
export type ComputeHostExecutionMode = 'direct_ssh' | 'slurm'

// Optional connection overrides layered on top of ~/.ssh/config (never credentials/keys). Stored as a
// JSON string in the DB column; parsed to this shape at the repository boundary.
export type SshOverrides = {
  user?: string
  port?: number
  identityFile?: string
  // References a Credentials-panel credential whose secret is the SSH password. The password is
  // decrypted only at dispatch time and injected via SSH_ASKPASS; it is never persisted here.
  passwordCredentialId?: string
}

// One GPU model + how many of it a probe found. Part of the probe snapshot, not written in Phase 1.
export type ProbeGpu = {
  type: string
  count: number
}

// Structured probe snapshot (drives Connected / Probe failed chrome). Written by the probe in a later
// issue; Phase 1 only reads it back if present.
export type ProbeResult = {
  ok: boolean
  probedAt: string
  exitCode: number | null
  errorTail: string | null
  os?: string
  cpus?: number
  memMib?: number
  gpus?: ProbeGpu[]
  detectedScheduler?: 'slurm' | 'pbs' | 'lsf' | 'none'
}

// Who last wrote the details doc — the user (UI edit) or the agent (compute_details, later issue).
export type DetailsAuthor = 'user' | 'agent'

// A registered SSH compute host, normalized for the renderer.
export type ComputeHost = {
  id: string
  // "ssh:<alias>", unique across hosts.
  providerId: string
  displayName: string
  shape: ComputeHostShape
  executionMode: ComputeHostExecutionMode
  sshAlias: string
  sshOverrides: SshOverrides | undefined
  scratchRoot: string | undefined
  scratchPinned: boolean
  concurrencyLimit: number | undefined
  probeResult: ProbeResult | undefined
  detailsDoc: string
  detailsUpdatedAt: number | undefined
  detailsUpdatedBy: DetailsAuthor | undefined
  createdAt: number
  updatedAt: number
}

// Add-form payload. displayName defaults to the alias; detailsDoc seeds the notes (author = user).
// executionMode defaults to 'direct_ssh'; callers select 'slurm' only when a scheduler was detected.
export type CreateComputeHostRequest = {
  sshAlias: string
  displayName?: string
  detailsDoc?: string
  sshOverrides?: SshOverrides
  executionMode?: ComputeHostExecutionMode
}

export type DeleteComputeHostRequest = {
  providerId: string
}

// Matches the UI character counter and the compute_details cap (32 KiB) in later issues.
export const DETAILS_DOC_MAX_LENGTH = 32768

// The single source of truth for the provider_id convention: "ssh:<alias>".
export const computeProviderId = (alias: string): string => `ssh:${alias.trim()}`

// ---------------------------------------------------------------------------
// External compute endpoints (modal serverless GPU + NVIDIA NIM inference).
// These are non-SSH execution targets: Modal runs serverless GPU jobs via its CLI
// (authenticated with a Modal token from the Credentials panel), and an NVIDIA NIM
// endpoint serves OpenAI-compatible model inference over HTTP (authenticated with an
// NVIDIA API key from the Credentials panel).
// ---------------------------------------------------------------------------

export type ExternalComputeKind = 'modal' | 'nvidia_nim' | 'ray' | 'k8s'

// A configured external endpoint. `providerId` uses the `<kind>:<alias>` convention
// ("modal:my-gpu", "nvidia_nim:my-nim") so the dispatcher can route by prefix.
export type ExternalComputeEndpoint = {
  id: string
  providerId: string
  kind: ExternalComputeKind
  displayName: string
  // Credentials-panel credential id holding the secret (Modal token / NVIDIA API key). Empty for a
  // Ray cluster or a Kubernetes cluster: the CLI reads its own token from ~/.ray/auth_token or its
  // own kubeconfig, so a stored secret would be a second place to keep the same fact (and a form
  // field that cannot be filled from this panel).
  credentialId: string
  // For NIM: the base URL of the OpenAI-compatible endpoint (e.g. http://127.0.0.1:8000/v1).
  // For Ray: the job submission server (e.g. http://127.0.0.1:8265, the dashboard/jobs address).
  // For Kubernetes: the namespace job objects are created in (e.g. "default").
  baseUrl?: string
  // For NIM: the model name to request (e.g. "meta/llama-3.1-8b-instruct").
  modelName?: string
  // For Kubernetes: the container image the job script runs in (e.g. "busybox:1.36").
  image?: string
  detailsDoc: string
  detailsUpdatedAt: number | undefined
  createdAt: number
  updatedAt: number
}

// Add-form payload for an external endpoint.
export type CreateExternalComputeEndpointRequest = {
  kind: ExternalComputeKind
  alias: string
  displayName?: string
  credentialId: string
  baseUrl?: string
  modelName?: string
  image?: string
  detailsDoc?: string
}

export const externalComputeProviderId = (kind: ExternalComputeKind, alias: string): string =>
  `${kind}:${alias.trim()}`

export const isExternalComputeProviderId = (providerId: string): boolean =>
  providerId.startsWith('modal:') ||
  providerId.startsWith('nvidia_nim:') ||
  providerId.startsWith('ray:') ||
  providerId.startsWith('k8s:')

// Result returned by call_command / computeCall RPC. exit_code is null when the process was killed
// (e.g. timeout). truncated=true means at least one of stdout/stderr was capped at 64 KB.
export type ExecResult = {
  exit_code: number | null
  stdout: string
  stderr: string
  truncated: boolean
  // The protection level this remote command ran under. A command on a compute host cannot be
  // isolated by this machine, so the result carries the fact rather than leaving the reader to
  // assume either way. Absent only when no protection resolver was wired.
  execution_protection?: ExecutionProtectionSnapshot
}

// Structured error payload for call_command failures. error_code identifies the failure class;
// retry_after_user_action=true means the system will NOT retry automatically — the user must fix
// an external condition first (e.g. SSH connectivity).
export type ComputeCallError = {
  // `approval_denied` means a card was shown and the user said no. `protection_refused` means the
  // app's execution-protection policy refused the run outright — nobody was asked, so reporting it as
  // a denied approval would tell the caller a question was answered that never existed (and sends it
  // looking for a missing grant instead of for the setting that refuses the run).
  error_code:
    'host_unreachable' | 'timeout' | 'approval_denied' | 'protection_refused' | 'queue_full'
  message: string
  retry_after_user_action: boolean
}

// Broker-owned durable scopes. `conversation` remains the wire value for compatibility, but is
// presented and persisted as a Session grant; Agent ACP adapters still receive only allow-once.
export type ComputeApprovalScope = 'once' | 'conversation' | 'project' | 'global'
export type ComputeApprovalDecision = ComputeApprovalScope | 'deny'

// Approval request broadcast from main to the renderer for a compute:call_command invocation.
// provider_name is the human-readable display name; shape is the host topology string.
// For call_command: command_preview + command_full are set.
// For download: remote_path is set instead of command fields.
// For submit_job (Phase 3a): command_preview + command_full + submit_job-specific fields are set.
export type ComputeApprovalRequest = {
  id: string
  provider_id: string
  provider_name: string
  shape: string
  intent: string
  // call_command fields (present for op=call_command).
  command_preview?: string
  command_full?: string
  // download field (present for op=download).
  remote_path?: string
  // submit_job fields (present for op=submit_job, Phase 3a).
  inputs_summary?: string
  resources?: string
  timeout_seconds?: number
  remote_workdir?: string
  // The protection level in force when this operation was requested. Always present in production:
  // a remote approval must state whether the run is protected, and the same value is persisted with
  // the job so the answer survives the turn.
  protection?: ExecutionProtectionSnapshot
}

// The job status values for the Phase 3a state machine. 'queued' is reserved for Phase 3c.
// 'cancelled' is the status a job takes when the user stops it from the window (IC39): it is a
// terminal resting state, distinct from 'failed' so the UI does not report a user's own decision as
// a failure, and it is deliberately NOT harvested and NOT notified (the user asked for the stop).
export type ComputeJobStatus =
  'queued' | 'submitted' | 'running' | 'success' | 'failed' | 'timeout' | 'error' | 'cancelled'

// Every status a stored job row can hold, named once. A reader that has to validate a value coming
// out of the database must normalize against THIS list (see `asStatus` in the compute job
// repository): a hand-maintained copy is how a stored 'cancelled' was read back as 'error', which
// turned a real cancellation into "this job had already finished, so there was nothing to stop".
export const COMPUTE_JOB_STATUSES = [
  'queued',
  'submitted',
  'running',
  'success',
  'failed',
  'timeout',
  'error',
  'cancelled'
] as const

// Compile-time proof that the list above still matches the union in both directions: adding a status
// to ComputeJobStatus without listing it here (or listing one that is not in the union) is a type
// error on this line, so no reader can quietly fall behind the union again.
type ComputeJobStatusDrift =
  | Exclude<ComputeJobStatus, (typeof COMPUTE_JOB_STATUSES)[number]>
  | Exclude<(typeof COMPUTE_JOB_STATUSES)[number], ComputeJobStatus>
export const COMPUTE_JOB_STATUSES_ARE_EXHAUSTIVE: ComputeJobStatusDrift extends never
  ? true
  : never = true

// Every status a job can rest in: it will never be polled again and can no longer be cancelled.
// Declared once so a new terminal status cannot be honoured by one consumer (the poller's query, the
// concurrency manager's queue release, the timeline's completed-job card) and forgotten by another.
export const TERMINAL_COMPUTE_JOB_STATUSES = [
  'success',
  'failed',
  'timeout',
  'error',
  'cancelled'
] as const

export type TerminalComputeJobStatus = (typeof TERMINAL_COMPUTE_JOB_STATUSES)[number]

export const isTerminalComputeJobStatus = (status: ComputeJobStatus): boolean =>
  (TERMINAL_COMPUTE_JOB_STATUSES as readonly string[]).includes(status)

// Why a user-initiated cancel could not stop the job (IC39). Kept as codes, not sentences:
// the window owns the wording (9 languages) and the main process reports what it observed.
export type CancelComputeJobRefusal =
  // The row was already in a terminal state when the cancel arrived — nothing was left to stop.
  | 'already-terminal'
  // The job's host could not be reached (missing record, or the SSH round-trip failed), so the
  // remote process is still running. The row is left non-terminal and keeps being polled: a
  // cancellation that could not be delivered must not be reported as one.
  | 'host-unreachable'
  // The job is still being prepared on the host (queued behind a free slot, or staging/launching
  // with no remote handle yet), so there is no remote process to address. Nothing was stopped;
  // the caller may try again once the job reports as running.
  | 'starting'

// Result of the window's cancel request. `status` is the status the row holds *after* the attempt,
// so the window states what happened instead of assuming the cancel landed.
export type CancelComputeJobResult = {
  job_id: string
  outcome: 'cancelled' | 'refused'
  refusal?: CancelComputeJobRefusal
  status: ComputeJobStatus
  // The launch/transport failure that stopped the kill from running. Present only on
  // 'host-unreachable'; the window shows it verbatim beneath its own wording.
  detail?: string
}

// A compute job record, normalized for cross-process sharing (main → renderer via IPC, main → repl
// via JSON RPC). Timestamps are epoch milliseconds; JSON columns are parsed at the repository
// boundary to their respective types.
export type ComputeJob = {
  job_id: string
  provider_id: string
  shape: string
  session_id: string
  project_id: string
  status: ComputeJobStatus
  intent: string
  command: string
  command_hash: string
  environment: string | undefined
  resource_request: string | undefined
  input_manifest: string | undefined
  output_manifest: string | undefined
  harvest_config: string | undefined
  timeout_seconds: number | undefined
  remote_workdir: string | undefined
  remote_handle: string | undefined
  exit_code: number | undefined
  stdout_tail: string | undefined
  stderr_tail: string | undefined
  error_code: string | undefined
  // Set when a poll SSH connection fails; job status is NOT changed. Cleared on next successful poll.
  // retry_after_user_action is always true for this condition (design.md §8 boundary 2 / §11).
  // Optional: absent means no poll error has been recorded for this job.
  last_poll_error?: string
  // Phase 3b harvest fields (compute-harvest issue 01). All optional; null until Phase 3b fills them.
  // harvest_error: non-null means the harvest completed but with errors (harvest_failed outcome).
  harvest_error?: string
  // left_on_remote: JSON string [{uri, size_mb, reason}] — files not downloaded from remote.
  left_on_remote?: string
  // The protection level this job was submitted under. Persisted (not recomputed on read) because
  // the level in force at submission is the fact a later reader needs; the settings may have changed
  // since. Absent on jobs submitted before protection levels existed.
  execution_protection?: ExecutionProtectionSnapshot
  // notified_at: epoch ms when the compute_done notification was enqueued to the inbox.
  notified_at?: number
  // notification_consumed_at: epoch ms when wait_for_notification consumed the notification.
  notification_consumed_at?: number
  created_at: number
  submitted_at: number | undefined
  started_at: number | undefined
  finished_at: number | undefined
  harvested_at: number | undefined
}

// Lightweight job status shape returned by attach_job().status() and the job_status computeCall op.
// Only the fields needed for the agent to track job progress are included.
export type JobStatusResult = {
  job_id: string
  status: ComputeJobStatus
  exit_code: number | undefined
  stdout_tail: string | undefined
  stderr_tail: string | undefined
  remote_workdir: string | undefined
}

// Full job result shape returned by attach_job().result() (spec §11.4, design §9).
// File lists are workspace-relative paths (e.g. "hpc/<jobId>/featured/out.result").
// In non-terminal states or before harvest completes, file fields are empty arrays.
export type JobResult = {
  job_id: string
  status: ComputeJobStatus
  exit_code: number | undefined
  // Workspace-relative paths of featured output files (hpc/<jobId>/featured/*).
  featured_files: string[]
  // Workspace-relative paths of hidden output files (hpc/<jobId>/hidden/*).
  hidden_files: string[]
  // featured_files + hidden_files combined, featured first.
  output_files: string[]
  // Files not downloaded from the remote workdir (JSON [{uri,size_mb,reason,limit_mb?}]).
  left_on_remote: LeftOnRemoteEntry[]
  // Whether `left_on_remote` is the whole truth. 'enumerated' means the remote was listed, so an empty
  // array means nothing stayed behind; 'not-enumerated' means the harvest stopped earlier and the array
  // is empty because nothing was looked at — an agent chaining outputs must not read it as "clean".
  left_on_remote_state: LeftOnRemoteState
  // Remote workdir path; preserved even on harvest_failed so the user can manually retrieve files.
  remote_workdir: string | undefined
  stdout_tail: string | undefined
  stderr_tail: string | undefined
}

// Result returned by submit_job (immediate, before dispatch completes). remote_workdir is
// deterministically computed from the job_id before any SSH connection is made.
export type SubmitJobResult = {
  job_id: string
  provider_id: string
  status: 'queued' | 'submitted'
  remote_workdir: string
}

// Error codes for compute jobs (Phase 3a subset of spec §12).
export type ComputeJobErrorCode =
  | 'approval_denied'
  | 'host_unreachable'
  | 'dispatch_failed'
  | 'job_failed'
  | 'timeout'
  | 'process_vanished'

// What the harvest actually knows about the remote workdir.
//
// `enumerated` means the remote listing was taken, so an empty `left_on_remote` is a fact: nothing was
// left behind. `not-enumerated` means the harvest stopped before that listing (disk headroom, host
// lookup, SSH resolution or the enumeration itself), so an empty list says nothing about what is still
// on the remote — the two used to be the same shape, and every reader of the payload (the panel, the
// job summary, and `attach_job().result()`) reported the second as the first.
export type LeftOnRemoteState = 'enumerated' | 'not-enumerated'

// One file that stayed on the remote host. `reason` is the harvest's machine enum (verbatim: it is what
// an agent chains against and what the evidence documents quote). `limit_mb` is the threshold the file
// ran into, when the harvest recorded one — a file left behind for exceeding a limit without the limit
// itself tells a reader that something was too big, never how big was allowed or what to change.
export type LeftOnRemoteEntry = {
  uri: string
  size_mb: number
  reason: string
  limit_mb?: number
}

export type LeftOnRemoteReading = { state: LeftOnRemoteState; entries: LeftOnRemoteEntry[] }

// Reads the `left_on_remote` column (a JSON array written by the harvest) into a state plus its
// entries. Absent and unparseable both mean "we never recorded a listing" — never "the list was
// empty": a malformed column read as `[]` claims the remote was checked and found clean, which is the
// one thing the column cannot tell us when it does not parse.
export const readLeftOnRemote = (column: string | null | undefined): LeftOnRemoteReading => {
  if (!column) return { state: 'not-enumerated', entries: [] }
  try {
    const parsed: unknown = JSON.parse(column)
    if (!Array.isArray(parsed)) return { state: 'not-enumerated', entries: [] }
    return { state: 'enumerated', entries: parsed as LeftOnRemoteEntry[] }
  } catch {
    return { state: 'not-enumerated', entries: [] }
  }
}

// Lightweight job summary returned by the renderer IPC `compute:jobs:list` and broadcast via
// `compute:job-updated`. Contains the fields the UI needs for badge + job feed display. The host
// display_name is denormalized here so the renderer never needs a separate host lookup.
// Shape defined in design.md §9 and issue 05 Interfaces.
// Phase 3b: notification payload fields (spec §11.3) are embedded here so the renderer can
// display the done card and decide whether to trigger an analysis turn (issue 05/07).
export type JobSummary = {
  job_id: string
  provider_id: string
  // Human-readable host name, denormalized from ComputeHost.displayName at query time.
  display_name: string
  shape: string
  // Session the job was submitted in — needed for the renderer store to filter by active session.
  session_id: string
  status: ComputeJobStatus
  intent: string
  created_at: number
  started_at: number | undefined
  finished_at: number | undefined
  exit_code: number | undefined
  error_code: string | undefined
  remote_workdir: string | undefined
  stdout_tail: string | undefined
  stderr_tail: string | undefined
  // The protection level this job was submitted under, so the job view can state what the run was.
  // Absent on jobs submitted before protection levels existed.
  execution_protection?: ExecutionProtectionSnapshot
  // Phase 3b: inbox timestamps — renderer uses these to decide whether to start an analysis turn.
  notified_at: number | undefined
  notification_consumed_at: number | undefined
  // Phase 3b: compute_done payload fields (spec §11.3). Present when notified_at is set.
  featured_files?: string[]
  featured_file_count?: number
  // Absent means the harvest never recorded a listing (it stopped before enumerating), so an absent
  // count is not zero: read `left_on_remote_state` before saying anything about what stayed behind.
  left_on_remote_count?: number
  left_on_remote?: LeftOnRemoteEntry[]
  left_on_remote_state?: LeftOnRemoteState
  harvest_error?: string
}
