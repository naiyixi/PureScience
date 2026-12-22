import { createHash } from 'node:crypto'

import type { ComputeJob, ExternalComputeEndpoint } from '../../shared/compute'
import { isExternalComputeProviderId } from '../../shared/compute'
import { redactSecrets } from '../../shared/secret-redaction'
import { runK8sJob, runModalJob, runNimJob, runRayJob } from './external-runner'
import type { ComputeHostRepository } from './repository'
import type { ComputeJobRepository } from './job-repository'
import type { SshRunner } from './ssh-runner'
import { resolveSshTarget } from './ssh-runner'
import type { ScpRunner } from './scp-runner'
import { SystemScpRunner, runScpUpload } from './scp-runner'
import { shellSingleQuote } from './scp-runner'
import { sharedDispatchTracker, type DispatchTracker } from './dispatch-tracker'

// Maximum number of bytes for the per-job dispatch SSH command (enough for base64 of large scripts).
const DISPATCH_MAX_OUTPUT_BYTES = 4 * 1024

// Timeout for the dispatch SSH connection (mkdir + write files + launch). Generous to accommodate
// slow cluster file systems; the job itself runs detached so the connection can close after.
const DISPATCH_TIMEOUT_MS = 120_000

// Remote handle stored in the DB once the job is launched.
// kind defaults to 'pid' (direct SSH launch). Slurm-submitted jobs carry kind 'slurm' plus the
// scheduler's job id; the poller switches its liveness probe and cancel command on this field.
export type RemoteHandle = {
  kind?: 'pid' | 'slurm'
  // Direct-SSH launch pid (kind 'pid' / absent). Absent for scheduler-submitted jobs.
  pid?: number
  // Scheduler job id (kind 'slurm').
  slurm_job_id?: number
  exit_code_path: string
  stdout_path: string
  stderr_path: string
  workdir: string
}

// Builds the launcher.sh script content for a given job.
//
// Wall-clock limit: `timeout(1)` is coreutils, and a stock macOS host has neither it nor `gtimeout`
// (Homebrew's copy is not on the PATH an sshd session gets). The limiter is therefore resolved at run
// time instead of assumed: when both are missing the workload still runs and the missing remote cap is
// NAMED on stderr, so the job relies on the app-side poller budget (same seconds — see job-poller's
// fallback kill) instead of dying at `timeout: command not found` with exit code 127.
//
// The workload runs under a login shell that sources a readable .bashrc (non-interactive bash does not
// source one itself). A missing .bashrc is a no-op; a source failure returns through the normal
// exit-code lifecycle; a .bashrc may deliberately return early for non-interactive shells. exec then
// replaces the initialized shell with the user workload shell, so the workload's exit code — not the
// initializer's — reaches the job lifecycle.
// exit_code is written via a tmp→rename atomic pattern so the poller never reads a partial value.
export const buildLauncherScript = (timeoutSeconds: number): string => {
  const workload =
    "bash -l -c 'if [ -r ~/.bashrc ]; then . ~/.bashrc || exit $?; fi; exec bash command.sh'"
  return (
    '#!/usr/bin/env bash\n' +
    'if command -v timeout >/dev/null 2>&1; then\n' +
    `  timeout -s TERM -k 30s ${timeoutSeconds} ${workload} > stdout 2> stderr\n` +
    'elif command -v gtimeout >/dev/null 2>&1; then\n' +
    `  gtimeout -s TERM -k 30s ${timeoutSeconds} ${workload} > stdout 2> stderr\n` +
    'else\n' +
    '  echo "purescience: no timeout(1) on this host - running without a remote wall-clock limit; the app stops the job at the same budget" > stderr\n' +
    `  ${workload} > stdout 2>> stderr\n` +
    'fi\n' +
    'echo $? > exit_code.tmp && mv exit_code.tmp exit_code\n'
  )
}

// Slurm job script: identical workload semantics to the direct-SSH launcher minus the local
// timeout(1) wrapper — wall-clock limits are enforced by the scheduler (#SBATCH --time). stdout /
// stderr / exit_code paths match the direct-SSH layout so the poller's terminal detection and tail
// capture are shared between both execution modes.
export const buildSlurmJobScript = (): string => {
  return (
    '#!/usr/bin/env bash\n' +
    "bash -l -c 'if [ -r ~/.bashrc ]; then . ~/.bashrc || exit $?; fi; exec bash command.sh' > stdout 2> stderr\n" +
    'echo $? > exit_code.tmp && mv exit_code.tmp exit_code\n'
  )
}

// Formats a seconds-based wall-clock limit as a Slurm --time value. Slurm accepts M, M:S, H:M:S and
// D-HH:MM:SS; values under a minute are clamped to 1 minute and the 7-day direct-SSH ceiling is
// replaced by a 30-day scheduler ceiling (multi-day jobs are the reason to use a scheduler driver).
export const formatSlurmTime = (seconds: number): string => {
  const clamped = Math.min(Math.max(Math.floor(seconds), 60), 30 * 86400)
  const days = Math.floor(clamped / 86400)
  const hours = Math.floor((clamped % 86400) / 3600)
  const minutes = Math.floor((clamped % 3600) / 60)
  const hms = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00`
  return days > 0 ? `${String(days).padStart(2, '0')}-${hms}` : hms
}

// Parses the free-text resource_request string into sbatch CLI arguments. Tolerates unknown keys
// (ignored) so a request written for the direct-SSH mode degrades gracefully instead of failing the
// submit; every directive is quoted for injection safety.
export const buildSlurmDirectiveArgs = (
  resourceRequest: string | undefined,
  jobId: string
): string[] => {
  const args = ['--parsable', '--job-name', `PureScience-${jobId.slice(0, 8)}`]
  if (!resourceRequest?.trim()) return args

  const directiveMap: Record<string, string> = {
    partition: '--partition',
    cpus: '--cpus-per-task',
    'cpus-per-task': '--cpus-per-task',
    mem: '--mem',
    gpus: '--gpus',
    qos: '--qos',
    account: '--account'
  }
  for (const token of resourceRequest.trim().split(/\s+/)) {
    const [rawKey, ...rest] = token.split('=')
    const key = rawKey?.trim().toLowerCase()
    const value = rest.join('=').trim()
    const flag = key ? directiveMap[key] : undefined
    if (flag && value) {
      args.push(flag, value)
    }
  }
  return args
}

// Encodes a string to base64 for safe transfer via a single SSH command (avoids heredoc/quoting).
export const toBase64 = (content: string): string => Buffer.from(content).toString('base64')

// Computes the SHA-256 hash of a command string for auditing and deduplication.
export const hashCommand = (command: string): string =>
  createHash('sha256').update(command).digest('hex')

// Calculates the remote workdir path from the scratch root and job id.
// This is called both at submit time (to return immediately) and by the dispatcher.
export const computeRemoteWorkdir = (scratchRoot: string | undefined, jobId: string): string => {
  const root = scratchRoot?.trim() || '~'
  return `${root}/.purescience/jobs/${jobId}`
}

// Quotes a remote path for safe interpolation into a remote shell command, while still allowing a
// leading `~` to be expanded to $HOME by the shell. A tilde inside double/single quotes is NOT
// expanded by bash, so the `~/` prefix is left unquoted and only the remainder is single-quoted
// (single quotes also neutralise $, backticks, spaces, etc. for injection safety). Paths without a
// leading tilde are single-quoted wholesale.
export const quoteRemotePath = (path: string): string => {
  const singleQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`
  if (path === '~') return '~'
  if (path.startsWith('~/')) return `~/${singleQuote(path.slice(2))}`
  return singleQuote(path)
}

// One entry in the stored input manifest. Created by ComputeService (validation/resolution)
// and consumed by the dispatcher (staging).
export type StagedInputEntry =
  | { kind: 'upload'; localPath: string; dstFilename: string; label: string }
  | { kind: 'symlink'; remotePath: string; dstFilename: string; label: string }

// Performs the remote staging for all entries: scp upload for 'upload' entries,
// remote ln -s for 'symlink' entries. All-or-nothing: throws on first failure.
// Called inside dispatchJob after the SSH target is resolved.
export const stageInputs = async (
  entries: StagedInputEntry[],
  workdir: string,
  runner: SshRunner,
  target: import('./ssh-runner').ResolvedSshTarget,
  scpRunner: ScpRunner
): Promise<void> => {
  for (const entry of entries) {
    if (entry.kind === 'upload') {
      const remoteDest = `${workdir}/${entry.dstFilename}`
      await runScpUpload(scpRunner, target, entry.localPath, remoteDest)
    } else {
      // Remote symlink: ln -s /abs/path workdir/dst_filename
      const quoted = shellSingleQuote(entry.remotePath)
      const destQ = quoteRemotePath(`${workdir}/${entry.dstFilename}`)
      const lnCmd = `ln -s ${quoted} ${destQ}`
      const result = await runner.run(target, lnCmd, {
        timeoutMs: 30_000,
        loginShell: false,
        maxOutputBytes: 4 * 1024
      })
      if (result.exitCode !== 0) {
        throw new Error(
          `ln -s failed for ${entry.label}: ${result.stderr.trim() || `exit ${result.exitCode ?? 'null'}`}`
        )
      }
    }
  }
}

// Dependency interface for the dispatcher. Tests inject a fake SshRunner.
export type DispatcherDeps = {
  runner: SshRunner
  scpRunner?: ScpRunner
  hostRepository: ComputeHostRepository
  jobRepository: ComputeJobRepository
  // Optional broadcast hook for Phase 3d renderer IPC; no-op when omitted (Phase 3a).
  onJobUpdated?: (job: ComputeJob) => void
  // Tracks this dispatch as in-flight so the poller won't mistake a job that is still staging
  // inputs for a restart-orphaned one. Defaults to the process-wide shared tracker.
  dispatchTracker?: DispatchTracker
  // External compute endpoints (modal / nvidia_nim), resolved lazily from settings. Absent ⇒
  // external provider ids fail dispatch with a clear error (unconfigured environment).
  externalEndpoints?: () => Promise<ExternalComputeEndpoint[]>
  // Resolves the plaintext secret for a Credentials-panel credential id. Absent ⇒ external
  // dispatch cannot authenticate. Not consulted for Ray endpoints, which carry no stored secret.
  resolveCredentialSecret?: (credentialId: string) => Promise<string | undefined>
  // Absolute path of the `ray` binary. A cluster installed in an isolated environment is not on the
  // app's PATH; absent ⇒ "ray" (whatever PATH resolves).
  rayBinary?: string
  // Absolute path of the `kubectl` binary for Kubernetes endpoints; absent ⇒ PURESCIENCE_KUBECTL_BIN or "kubectl".
  k8sKubectlBinary?: string
  // Root directory where Kubernetes job artifacts are copied back from the pod's /work volume.
  k8sArtifactRoot?: string
}

// Dispatches one job to its remote host asynchronously (not awaited by submit_job RPC).
// Transitions: submitted → running (success) or error (any failure).
export async function dispatchJob(jobId: string, deps: DispatcherDeps): Promise<void> {
  const tracker = deps.dispatchTracker ?? sharedDispatchTracker
  // Mark in-flight synchronously (before the first await) so the poller can never observe this job
  // as untracked while its dispatch is genuinely running. Cleared in the finally below.
  tracker.begin(jobId)
  try {
    await dispatchJobInner(jobId, deps)
  } finally {
    tracker.end(jobId)
  }
}

// Dispatches a job to an external compute target (Modal serverless GPU, NVIDIA NIM inference, or a
// Ray cluster). The endpoint config — and, for Modal/NIM, its credential secret — come from the
// injected providers; without them the job fails with a clear dispatch error.
async function dispatchExternalJob(job: ComputeJob, deps: DispatcherDeps): Promise<void> {
  const { jobRepository, onJobUpdated } = deps

  const fail = async (
    stderrTail: string,
    errorCode: 'dispatch_failed' | 'host_unreachable' = 'dispatch_failed'
  ): Promise<void> => {
    const updated = await jobRepository.update(job.job_id, {
      status: 'error',
      errorCode,
      stderrTail,
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
  }

  if (!deps.externalEndpoints) {
    await fail('External compute dispatch is not configured in this environment.')
    return
  }

  const endpoints = await deps.externalEndpoints()
  const endpoint = endpoints.find((candidate) => candidate.providerId === job.provider_id)
  if (!endpoint) {
    await fail(
      `No external compute endpoint configured for ${job.provider_id}.`,
      'host_unreachable'
    )
    return
  }

  // A Ray endpoint carries no stored secret: the CLI authenticates from its own token file. Requiring
  // one here would have refused every Ray job with a message about a credential the panel cannot even
  // create for this kind.
  let secret = ''
  if (endpoint.kind !== 'ray' && endpoint.kind !== 'k8s') {
    if (!deps.resolveCredentialSecret) {
      await fail('External compute dispatch is not configured in this environment.')
      return
    }
    const resolved = await deps.resolveCredentialSecret(endpoint.credentialId)
    if (!resolved) {
      await fail(
        `Credential ${endpoint.credentialId} has no secret — configure it in Settings → Credentials.`
      )
      return
    }
    secret = resolved
  }

  let outcome
  if (endpoint.kind === 'modal') {
    // Modal: expose the credential as the standard Modal token env vars; the CLI authenticates
    // from them. `modal run` executes the job command in a GPU container.
    outcome = await runModalJob(endpoint, job.command, {
      MODAL_TOKEN_ID: secret,
      MODAL_TOKEN_SECRET: secret
    })
  } else if (endpoint.kind === 'ray') {
    // Ray: the command becomes a submitted job on the cluster; the driver's exit status is the job's.
    outcome = await runRayJob(endpoint, job.command, {
      ...(deps.rayBinary ? { rayBinary: deps.rayBinary } : {})
    })
  } else if (endpoint.kind === 'k8s') {
    // Kubernetes: a batch/v1 Job in the endpoint's namespace; kubectl copies /work back locally.
    outcome = await runK8sJob(endpoint, job.command, {
      jobId: job.job_id,
      ...(deps.k8sKubectlBinary ? { kubectlBinary: deps.k8sKubectlBinary } : {}),
      ...(deps.k8sArtifactRoot ? { artifactRoot: deps.k8sArtifactRoot } : {})
    })
  } else {
    outcome = await runNimJob(endpoint, job.command, secret)
  }

  const updated = await jobRepository.update(job.job_id, {
    status: outcome.exitCode === 0 ? 'success' : 'failed',
    exitCode: outcome.exitCode,
    stdoutTail: redactSecrets(outcome.stdout.slice(-64_000)),
    stderrTail: redactSecrets(outcome.stderr.slice(-64_000)),
    finishedAt: new Date()
  })
  onJobUpdated?.(updated)
}

// Submits a job through the host's Slurm scheduler. Inputs are already staged by the caller (same
// path as direct SSH). One SSH round-trip writes command.sh + slurm-job.sh and runs sbatch with the
// resource_request mapped to directives and the wall clock capped via --time. stdout carries
// markers so the job id and sbatch's own exit code parse independently of scheduler chatter.
async function dispatchSlurmLaunch(
  jobId: string,
  deps: {
    runner: SshRunner
    job: import('../../shared/compute').ComputeJob
    workdir: string
    timeoutSecs: number
    target: import('./ssh-runner').ResolvedSshTarget
    jobRepository: ComputeJobRepository
    onJobUpdated?: (job: import('../../shared/compute').ComputeJob) => void
  }
): Promise<void> {
  const { runner, job, workdir, timeoutSecs, target, jobRepository, onJobUpdated } = deps
  const fail = async (
    errorCode: 'dispatch_failed' | 'host_unreachable',
    stderrTail: string
  ): Promise<void> => {
    const updated = await jobRepository.update(jobId, {
      status: 'error',
      errorCode,
      stderrTail,
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
  }

  const commandScript = job.command
  const slurmScript = buildSlurmJobScript()
  const commandB64 = toBase64(commandScript)
  const scriptB64 = toBase64(slurmScript)

  const quotedWorkdir = quoteRemotePath(workdir)
  const directiveArgs = buildSlurmDirectiveArgs(job.resource_request ?? undefined, jobId)
  const sbatchArgs = [...directiveArgs, '--time', formatSlurmTime(timeoutSecs)]
    .map((arg) => shellSingleQuote(arg))
    .join(' ')
  const dispatchCmd = [
    `mkdir -p ${quotedWorkdir}`,
    `cd ${quotedWorkdir}`,
    `printf '%s' ${JSON.stringify(commandB64)} | base64 -d > command.sh`,
    `printf '%s' ${JSON.stringify(scriptB64)} | base64 -d > slurm-job.sh`,
    `chmod +x command.sh slurm-job.sh`,
    `sbatch ${sbatchArgs} slurm-job.sh > sbatch.out 2> sbatch.err`,
    `echo "SBATCH_EXIT=$?"`,
    `echo "SBATCH_ERR_START"`,
    `cat sbatch.err`
  ].join('\n')

  const runResult = await runner.run(target, dispatchCmd, {
    timeoutMs: DISPATCH_TIMEOUT_MS,
    loginShell: false,
    maxOutputBytes: DISPATCH_MAX_OUTPUT_BYTES
  })

  // Connection-level failure.
  if (runResult.timedOut || runResult.exitCode === 255) {
    await fail('host_unreachable', runResult.stderr || 'SSH connection failed')
    return
  }

  // Non-connection failure (mkdir, base64, …).
  if (runResult.exitCode !== 0) {
    await fail('dispatch_failed', runResult.stderr || `exit code ${runResult.exitCode ?? 'null'}`)
    return
  }

  const lines = runResult.stdout.split('\n')
  const exitIdx = lines.findIndex((line) => line.startsWith('SBATCH_EXIT='))
  const errIdx = lines.findIndex((line) => line === 'SBATCH_ERR_START')
  const sbatchExit =
    exitIdx >= 0 ? Number.parseInt(lines[exitIdx]?.slice('SBATCH_EXIT='.length) ?? '', 10) : NaN
  const errorTail =
    errIdx >= 0
      ? lines
          .slice(errIdx + 1)
          .join('\n')
          .trim()
      : ''

  if (!Number.isFinite(sbatchExit) || sbatchExit !== 0) {
    await fail('dispatch_failed', errorTail || `sbatch exited with ${sbatchExit}`)
    return
  }

  // With --parsable, sbatch stdout is the numeric job id on the first non-empty line.
  const slurmJobId = Number.parseInt(
    lines.slice(0, exitIdx >= 0 ? exitIdx : undefined).find((line) => line.trim() !== '') ?? '',
    10
  )
  if (!Number.isFinite(slurmJobId) || slurmJobId <= 0) {
    await fail(
      'dispatch_failed',
      `Could not read the scheduler job id from: ${JSON.stringify(runResult.stdout)}`
    )
    return
  }

  const handle: RemoteHandle = {
    kind: 'slurm',
    slurm_job_id: slurmJobId,
    exit_code_path: `${workdir}/exit_code`,
    stdout_path: `${workdir}/stdout`,
    stderr_path: `${workdir}/stderr`,
    workdir
  }
  const updated = await jobRepository.update(jobId, {
    status: 'running',
    remoteHandle: JSON.stringify(handle),
    startedAt: new Date()
  })
  onJobUpdated?.(updated)
}

async function dispatchJobInner(jobId: string, deps: DispatcherDeps): Promise<void> {
  const { runner, hostRepository, jobRepository, onJobUpdated } = deps
  const scpRunner = deps.scpRunner ?? new SystemScpRunner()

  const job = await jobRepository.get(jobId)
  if (!job) return // already gone (unlikely but guard anyway)

  // External compute targets (modal / nvidia_nim) are dispatched by kind instead of SSH.
  if (isExternalComputeProviderId(job.provider_id)) {
    await dispatchExternalJob(job, deps)
    return
  }

  const host = await hostRepository.get(job.provider_id)
  if (!host) {
    const updated = await jobRepository.update(jobId, {
      status: 'error',
      errorCode: 'dispatch_failed',
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
    return
  }

  // Resolve SSH target (runs ssh -G). Failure = host_unreachable.
  let target
  try {
    target = await resolveSshTarget(host.sshAlias, host.sshOverrides)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const updated = await jobRepository.update(jobId, {
      status: 'error',
      errorCode: 'host_unreachable',
      stderrTail: msg,
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
    return
  }

  const workdir = job.remote_workdir ?? computeRemoteWorkdir(host.scratchRoot, jobId)
  const timeoutSecs = job.timeout_seconds ?? 86400 // default 24h

  // Stage inputs declared in the manifest (all-or-nothing: failure → dispatch_failed).
  if (job.input_manifest) {
    let entries: StagedInputEntry[]
    try {
      entries = JSON.parse(job.input_manifest) as StagedInputEntry[]
    } catch {
      const updated = await jobRepository.update(jobId, {
        status: 'error',
        errorCode: 'dispatch_failed',
        stderrTail: 'Failed to parse inputManifest JSON',
        finishedAt: new Date()
      })
      onJobUpdated?.(updated)
      return
    }

    // Mkdir workdir first so symlinks and uploads have a destination.
    const mkdirResult = await runner.run(target, `mkdir -p ${quoteRemotePath(workdir)}`, {
      timeoutMs: 30_000,
      loginShell: false,
      maxOutputBytes: 4 * 1024
    })
    if (mkdirResult.exitCode !== 0) {
      const tail = mkdirResult.stderr || `mkdir exit ${mkdirResult.exitCode ?? 'null'}`
      const updated = await jobRepository.update(jobId, {
        status: 'error',
        errorCode: 'dispatch_failed',
        stderrTail: tail,
        finishedAt: new Date()
      })
      onJobUpdated?.(updated)
      return
    }

    try {
      await stageInputs(entries, workdir, runner, target, scpRunner)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const updated = await jobRepository.update(jobId, {
        status: 'error',
        errorCode: 'dispatch_failed',
        stderrTail: `Input staging failed: ${msg}`,
        finishedAt: new Date()
      })
      onJobUpdated?.(updated)
      return
    }
  }

  // Slurm execution mode: the scheduler owns the process lifecycle, so dispatch ends at sbatch
  // submission. Exit-code/tail capture then runs through the shared poller, which probes squeue.
  if (host.executionMode === 'slurm') {
    await dispatchSlurmLaunch(jobId, {
      runner,
      job,
      workdir,
      timeoutSecs,
      target,
      jobRepository,
      onJobUpdated
    })
    return
  }

  // Build scripts.
  const commandScript = job.command // raw command content written to command.sh
  const launcherScript = buildLauncherScript(timeoutSecs)

  // Encode to base64 to avoid all shell quoting/injection issues.
  const commandB64 = toBase64(commandScript)
  const launcherB64 = toBase64(launcherScript)

  // One SSH command: mkdir workdir, write scripts via base64 pipes, launch detached, echo pid.
  // Stdout = the pid (we echo it last).
  const quotedWorkdir = quoteRemotePath(workdir)
  // Detached launch, resolved at run time so the job survives the SSH channel closing. A hard-coded
  // `nohup setsid …` is dead on a host without setsid — stock macOS — where the recorded pid is a
  // process that never started (`setsid: command not found`). Ladder: setsid (util-linux) → perl's
  // POSIX::setsid (macOS ships a system perl) → nohup alone as the last resort. Every branch
  // backgrounds its command, so `$!` below is that command's pid; in the perl branch exec keeps the
  // pid stable into the launcher. No `nohup` wraps the perl branch on purpose: each exec between the
  // fork and `setsid()` is time the sshd session cleanup can use — measured under zsh, `nohup perl …`
  // lost that race while `perl …` won it.
  // Detaching is also what makes the group stop in `remote-job-kill` work: the launcher becomes its
  // own session and process-group leader.
  const detachLauncher = [
    'if command -v setsid >/dev/null 2>&1; then',
    'nohup setsid bash launcher.sh >/dev/null 2>&1 </dev/null &',
    'elif command -v perl >/dev/null 2>&1; then',
    "perl -e 'use POSIX qw(setsid); setsid(); exec @ARGV or exit 9' bash launcher.sh >/dev/null 2>&1 </dev/null &",
    'else',
    'nohup bash launcher.sh >/dev/null 2>&1 </dev/null &',
    'fi'
  ].join('\n')
  const dispatchCmd = [
    `mkdir -p ${quotedWorkdir}`,
    `cd ${quotedWorkdir}`,
    // Write command.sh and launcher.sh via base64 to avoid heredoc/quoting issues.
    `printf '%s' ${JSON.stringify(commandB64)} | base64 -d > command.sh`,
    `printf '%s' ${JSON.stringify(launcherB64)} | base64 -d > launcher.sh`,
    `chmod +x command.sh launcher.sh`,
    detachLauncher,
    // Write pid to file AND echo it so we can read it back in this round-trip.
    `LAUNCHED_PID=$!`,
    `echo $LAUNCHED_PID > job.pid`,
    // Hold the channel open for a moment so the escape lands. sshd kills this session's process group
    // when the channel closes, and the launcher is only out of that group once setsid() has run inside
    // the child — measured under zsh: returning immediately recorded a pid that was already dead while
    // the job row read `running` and the workload never ran.
    `sleep 1`,
    // A launcher that is already gone with no exit_code never started: say so and let the dispatcher
    // record a named dispatch failure, instead of handing the poller a pid it would soon call
    // "vanished" with no cause (this is also the shape a host with neither setsid nor perl produces).
    `if ! kill -0 $LAUNCHED_PID 2>/dev/null && [ ! -f exit_code ]; then`,
    `echo "the detached job launcher is not running on this host (no setsid, no perl, or the shell was not allowed to fork)" >&2`,
    `exit 1`,
    `fi`,
    `echo $LAUNCHED_PID`
  ].join('\n')

  const runResult = await runner.run(target, dispatchCmd, {
    timeoutMs: DISPATCH_TIMEOUT_MS,
    loginShell: false,
    maxOutputBytes: DISPATCH_MAX_OUTPUT_BYTES
  })

  // Connection-level failure.
  if (runResult.timedOut || runResult.exitCode === 255) {
    const tail = runResult.stderr || 'SSH connection failed'
    const updated = await jobRepository.update(jobId, {
      status: 'error',
      errorCode: 'host_unreachable',
      stderrTail: tail,
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
    return
  }

  // Non-connection failure (mkdir, base64, etc.)
  if (runResult.exitCode !== 0) {
    const tail = runResult.stderr || `exit code ${runResult.exitCode ?? 'null'}`
    const updated = await jobRepository.update(jobId, {
      status: 'error',
      errorCode: 'dispatch_failed',
      stderrTail: tail,
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
    return
  }

  // Parse pid from stdout (last non-empty line).
  const pid = Number.parseInt(runResult.stdout.trim().split('\n').pop() ?? '', 10)
  if (!Number.isFinite(pid) || pid <= 0) {
    const updated = await jobRepository.update(jobId, {
      status: 'error',
      errorCode: 'dispatch_failed',
      stderrTail: `Could not read pid from dispatch output: ${JSON.stringify(runResult.stdout)}`,
      finishedAt: new Date()
    })
    onJobUpdated?.(updated)
    return
  }

  // Build the remote handle JSON.
  const handle: RemoteHandle = {
    pid,
    exit_code_path: `${workdir}/exit_code`,
    stdout_path: `${workdir}/stdout`,
    stderr_path: `${workdir}/stderr`,
    workdir
  }

  const updated = await jobRepository.update(jobId, {
    status: 'running',
    remoteHandle: JSON.stringify(handle),
    startedAt: new Date()
  })
  onJobUpdated?.(updated)
}
