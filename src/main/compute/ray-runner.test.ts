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

  it('does not read a job id mentioned in a log line as its status', async () => {
    // `ray job logs` echoes the entrypoint banner, which contains the id but no verdict. A status reader
    // that took the first line mentioning the id would call this "unknown" for the wrong reason.
    const exec = vi
      .fn<RayExec>()
      .mockResolvedValue(
        ok(
          '2026-12-08 INFO job_manager.py:588 -- Running entrypoint for job raysubmit_abc: python x.py'
        )
      )

    const outcome = await readRayJobStatus(target, 'raysubmit_abc', exec)

    expect(outcome).toEqual({ ok: true, value: 'unknown' })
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
