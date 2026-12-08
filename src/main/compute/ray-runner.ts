// Ray as a job backend, reduced to the four calls a dispatch layer actually makes: submit, status,
// logs, and read the artifact the job wrote.
//
// Why the CLI and not `ray`'s Python/HTTP client: the app's compute layer already speaks to hosts by
// running a command and reading its exit code (`ssh-runner.ts`), and an operator's Ray cluster is a
// machine they already log into. Driving `ray job submit/status/logs` means the same failure vocabulary
// (auth token missing, address unreachable, job itself failed) applies on a laptop and on a head node —
// no second protocol to certify.
//
// The artifact contract is deliberately dumb: the job writes into an ABSOLUTE directory the caller
// names, and the caller reads that file. Anything cleverer (parsing the working-dir unpack path, poking
// the dashboard API) either breaks on a different Ray version or is inaccessible when the head node is
// remote.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** The resolved target: where the Ray dashboard/job server listens, and how to run the CLI. */
export type RayTarget = {
  /** Job submission server, e.g. http://127.0.0.1:8265 */
  address: string
  /** Absolute path of the `ray` binary. Passed explicitly so a spec or a test can pin the env's ray. */
  rayBinary: string
}

export type RayExecResult = { exitCode: number | null; stdout: string; stderr: string }

export type RayExec = (
  command: string,
  args: string[],
  options: { timeoutMs: number }
) => Promise<RayExecResult>

export type RayFailureReason =
  'auth' | 'unreachable' | 'not-found' | 'job-failed' | 'timeout' | 'unknown'

export type RayOutcome<T> =
  { ok: true; value: T } | { ok: false; reason: RayFailureReason; detail: string }

export type RayJobStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'stopped' | 'unknown'

const DEFAULT_TIMEOUT_MS = 120_000
// `ray job submit` prints the id as `ray job logs raysubmit_xxx` in its "Next steps" block; reading it
// from there is the only machine-readable place the CLI gives it.
const JOB_ID = /raysubmit_[A-Za-z0-9_]+/

const defaultExec: RayExec = async (command, args, options) => {
  try {
    const { stdout, stderr } = await run(command, args, {
      timeout: options.timeoutMs,
      maxBuffer: 8 * 1024 * 1024
    })
    return { exitCode: 0, stdout, stderr }
  } catch (error) {
    const shaped = error as {
      code?: number | string
      stdout?: string
      stderr?: string
      message?: string
    }
    if (shaped.code === 'ETIMEDOUT' || /timed out/i.test(shaped.message ?? '')) {
      return { exitCode: null, stdout: shaped.stdout ?? '', stderr: 'timed out' }
    }
    return {
      exitCode: typeof shaped.code === 'number' ? shaped.code : 1,
      stdout: shaped.stdout ?? '',
      stderr: shaped.stderr ?? shaped.message ?? ''
    }
  }
}

// One place that decides what a Ray CLI failure MEANS. Ray reports most problems as exit code 1 plus a
// line of prose, so the prose is the only signal available — and naming it here keeps the dispatch layer
// free of regexes over CLI output.
export const classifyRayFailure = (result: RayExecResult): RayFailureReason => {
  const text = `${result.stderr}\n${result.stdout}`
  if (result.exitCode === null) return 'timeout'
  if (/authentication token/i.test(text)) return 'auth'
  if (/Job .* not found|No job with id|does not exist/i.test(text)) return 'not-found'
  if (/ConnectionError|Failed to connect|Connection refused|Max retries exceeded/i.test(text)) {
    return 'unreachable'
  }
  return 'unknown'
}

export const parseJobId = (output: string): string | undefined => output.match(JOB_ID)?.[0]

export const submitRayJob = async (
  target: RayTarget,
  request: { workingDir: string; entrypoint: string; timeoutMs?: number },
  exec: RayExec = defaultExec
): Promise<RayOutcome<{ jobId: string }>> => {
  const result = await exec(
    target.rayBinary,
    [
      'job',
      'submit',
      '--address',
      target.address,
      // Without --no-wait the CLI tails the driver to completion and blocks for the whole job, which
      // would make the submit timeout the job's real limit and would report "submission failed" for a
      // job that actually ran. Submit, read the id, and let our own poller own the wall clock.
      '--no-wait',
      '--working-dir',
      request.workingDir,
      '--',
      ...request.entrypoint.split(' ').filter(Boolean)
    ],
    { timeoutMs: request.timeoutMs ?? DEFAULT_TIMEOUT_MS }
  )
  if (result.exitCode !== 0) {
    return { ok: false, reason: classifyRayFailure(result), detail: result.stderr.trim() }
  }
  const jobId = parseJobId(result.stdout)
  if (!jobId) {
    return { ok: false, reason: 'unknown', detail: `no job id in output: ${result.stdout.trim()}` }
  }
  return { ok: true, value: { jobId } }
}

const STATUS_WORDS: ReadonlyArray<RayJobStatus> = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'stopped'
]

export const readRayJobStatus = async (
  target: RayTarget,
  jobId: string,
  exec: RayExec = defaultExec
): Promise<RayOutcome<RayJobStatus>> => {
  const result = await exec(
    target.rayBinary,
    ['job', 'status', jobId, '--address', target.address],
    { timeoutMs: 30_000 }
  )
  if (result.exitCode !== 0) {
    return { ok: false, reason: classifyRayFailure(result), detail: result.stderr.trim() }
  }
  // Two shapes on the line that names the id, and they differ in case: the in-flight answer is
  // `Status for job 'raysubmit_x': PENDING` (upper), the terminal one is `Job 'raysubmit_x' succeeded`
  // (lower). Matching case-sensitively read every running job as `unknown` — and an `unknown` that the
  // caller treats as an answer turns a job that went on to succeed into a reported failure.
  const line = result.stdout.split('\n').find((candidate) => candidate.includes(jobId)) ?? ''
  const status =
    STATUS_WORDS.find((word) => new RegExp(`\\b${word}\\b`, 'i').test(line)) ?? 'unknown'
  return { ok: true, value: status }
}

export const readRayJobLogs = async (
  target: RayTarget,
  jobId: string,
  exec: RayExec = defaultExec
): Promise<RayOutcome<{ logs: string }>> => {
  const result = await exec(target.rayBinary, ['job', 'logs', jobId, '--address', target.address], {
    timeoutMs: 60_000
  })
  if (result.exitCode !== 0) {
    return { ok: false, reason: classifyRayFailure(result), detail: result.stderr.trim() }
  }
  return { ok: true, value: { logs: result.stdout } }
}

/**
 * Waits for a job to reach a terminal state. Returns the terminal status; a job that is still running
 * when the budget runs out comes back as `timeout`, never as a fabricated `failed`.
 */
export const awaitRayJob = async (
  target: RayTarget,
  jobId: string,
  options: { timeoutMs?: number; pollMs?: number; exec?: RayExec } = {}
): Promise<RayOutcome<RayJobStatus>> => {
  const deadline = Date.now() + (options.timeoutMs ?? 10 * 60_000)
  const pollMs = options.pollMs ?? 1_000
  for (;;) {
    const status = await readRayJobStatus(target, jobId, options.exec ?? defaultExec)
    // A terminal state is an answer, whatever else is going on.
    if (
      status.ok &&
      (status.value === 'succeeded' || status.value === 'failed' || status.value === 'stopped')
    ) {
      return status
    }
    // `unknown` is the one answer that means "not read", not "did not happen" — the line did not parse
    // or the id is not registered yet. Poll again under the same deadline. Every other failure
    // (auth, unreachable, not-found) is reported immediately: retrying an unreachable cluster for ten
    // minutes turns a clear answer into a timeout.
    const unreadable = status.ok || status.reason === 'unknown'
    if (!unreadable) return status
    if (Date.now() >= deadline) {
      return status.ok
        ? { ok: false, reason: 'timeout', detail: `job ${jobId} still ${status.value}` }
        : status
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
