import { describe, expect, it, vi } from 'vitest'

import {
  awaitRayJob,
  classifyRayFailure,
  parseJobId,
  readRayJobLogs,
  readRayJobStatus,
  submitRayJob,
  type RayExec,
  type RayExecResult
} from './ray-runner'

const target = { address: 'http://127.0.0.1:8265', rayBinary: '/opt/ray/bin/ray' }

const ok = (stdout: string): RayExecResult => ({ exitCode: 0, stdout, stderr: '' })
const failed = (stderr: string, exitCode = 1): RayExecResult => ({ exitCode, stdout: '', stderr })

// The outputs below are copies of what the real CLI printed on this machine (ray 2.61.0), so the parsers
// are pinned to observed text rather than to an imagined format.
const SUBMIT_OUTPUT = `2026-12-08 18:32:15 SUCC cli.py:67 -- Job 'raysubmit_snVmT5B9VLem4Jn5' submitted successfully
2026-12-08 18:32:15 INFO cli.py:331 -- Query the logs of the job:
2026-12-08 18:32:15 INFO cli.py:333 -- ray job logs raysubmit_snVmT5B9VLem4Jn5`

describe('ray-runner', () => {
  it('reads the job id out of the submit output', () => {
    expect(parseJobId(SUBMIT_OUTPUT)).toBe('raysubmit_snVmT5B9VLem4Jn5')
  })

  it('submits with the working dir and the entrypoint as separate argv', async () => {
    const exec = vi.fn<RayExec>().mockResolvedValue(ok(SUBMIT_OUTPUT))

    const outcome = await submitRayJob(
      target,
      { workingDir: '/tmp/ray-job', entrypoint: 'python job2.py' },
      exec
    )

    expect(outcome).toEqual({ ok: true, value: { jobId: 'raysubmit_snVmT5B9VLem4Jn5' } })
    expect(exec).toHaveBeenCalledWith(
      '/opt/ray/bin/ray',
      [
        'job',
        'submit',
        '--address',
        'http://127.0.0.1:8265',
        // Blocking submit would make the submit timeout the job's real limit (the CLI tails the driver
        // to completion without this flag) and would report a job that ran as a failed submission.
        '--no-wait',
        '--working-dir',
        '/tmp/ray-job',
        '--',
        'python',
        'job2.py'
      ],
      { timeoutMs: 120_000 }
    )
  })

  it('reads the terminal verb from the status line that names the job', async () => {
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValue(
        ok("2026-12-08 18:32:56 SUCC cli.py:67 -- Job 'raysubmit_KpuPZEu2p93cW5Wa' succeeded")
      )

    const outcome = await readRayJobStatus(target, 'raysubmit_KpuPZEu2p93cW5Wa', exec)

    expect(outcome).toEqual({ ok: true, value: 'succeeded' })
  })

  it('reads the in-flight state the CLI spells in upper case', async () => {
    // The live answer for a job that has not finished is `Status for job '<id>': PENDING` — upper case,
    // unlike the terminal `Job '<id>' succeeded`. A case-sensitive reader called every running job
    // `unknown`, and an `unknown` that is treated as an answer turned a job that then succeeded into a
    // reported failure (caught against the real cluster, not in a fixture).
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValue(
        ok(
          "2026-12-08 20:38:00 INFO cli.py:92 -- Status for job 'raysubmit_VMWCtQU71VQv2qif': PENDING"
        )
      )

    const outcome = await readRayJobStatus(target, 'raysubmit_VMWCtQU71VQv2qif', exec)

    expect(outcome).toEqual({ ok: true, value: 'pending' })
  })

  it('keeps polling when a status answer cannot be read, and returns the verdict when it can', async () => {
    // First answer: the job server does not know the id yet (a submit has just returned). Second: the
    // real verdict. The wait must not turn the first answer into a failure.
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValueOnce(ok('no verdict here'))
      .mockResolvedValueOnce(failed('Connection reset by peer'))
      .mockResolvedValueOnce(ok("SUCC cli.py:67 -- Job 'raysubmit_seq1' succeeded"))

    const outcome = await awaitRayJob(target, 'raysubmit_seq1', {
      exec,
      pollMs: 1,
      timeoutMs: 5_000
    })

    expect(outcome).toEqual({ ok: true, value: 'succeeded' })
    expect(exec).toHaveBeenCalledTimes(3)
  })

  it('reports an unreachable cluster at once instead of polling it for the whole budget', async () => {
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValue(failed('ConnectionError: Failed to connect to 127.0.0.1:8265'))

    const outcome = await awaitRayJob(target, 'raysubmit_down', {
      exec,
      pollMs: 1,
      timeoutMs: 60_000
    })

    expect(outcome).toMatchObject({ ok: false, reason: 'unreachable' })
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('does not read a log banner as a verdict', async () => {
    // `ray job logs` echoes the entrypoint banner, which contains the id and the word "Running". Read
    // case-insensitively that is `running` — a true statement, and not a verdict: the poller keeps
    // waiting. What must never happen is reading this banner as `succeeded`/`failed`.
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValue(
        ok(
          '2026-12-08 INFO job_manager.py:588 -- Running entrypoint for job raysubmit_abc: python x.py'
        )
      )

    const outcome = await readRayJobStatus(target, 'raysubmit_abc', exec)

    expect(outcome).toEqual({ ok: true, value: 'running' })
  })

  it('names an auth failure instead of "unknown" when the cluster wants a token', async () => {
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValue(
        failed(
          'PANIC scripts.py:1081 -- Token authentication is enabled but no authentication token was found.'
        )
      )

    const outcome = await submitRayJob(
      target,
      { workingDir: '/tmp/ray-job', entrypoint: 'python job.py' },
      exec
    )

    expect(outcome).toEqual({
      ok: false,
      reason: 'auth',
      detail: expect.stringContaining('Token authentication')
    })
  })

  it('classifies unreachable, not-found and timeout apart', () => {
    expect(classifyRayFailure(failed('ConnectionError: Failed to connect to 127.0.0.1:8265'))).toBe(
      'unreachable'
    )
    expect(classifyRayFailure(failed('Job raysubmit_x not found'))).toBe('not-found')
    expect(classifyRayFailure({ exitCode: null, stdout: '', stderr: 'timed out' })).toBe('timeout')
  })

  it('returns the logs verbatim so the caller owns what "output" means', async () => {
    const exec = vi.fn<RayExec>().mockResolvedValue(ok('wrote /tmp/ray-job/out/result.json\n'))

    const outcome = await readRayJobLogs(target, 'raysubmit_abc', exec)

    expect(outcome).toEqual({ ok: true, value: { logs: 'wrote /tmp/ray-job/out/result.json\n' } })
  })

  it('reports a still-running job as a timeout, never as failed', async () => {
    const exec = vi.fn<RayExec>().mockResolvedValue(ok("SUCC -- Job 'raysubmit_abc' running"))

    const outcome = await awaitRayJob(target, 'raysubmit_abc', {
      timeoutMs: 30,
      pollMs: 10,
      exec
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.reason).toBe('timeout')
  })
})
