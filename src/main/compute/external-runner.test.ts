// Tests for external compute dispatch: provider-id routing in the dispatcher and the Modal / NIM
// execution branches.

import { describe, expect, it } from 'vitest'

import type { ExternalComputeEndpoint } from '../../shared/compute'
import { isExternalComputeProviderId } from '../../shared/compute'

const modalEndpoint: ExternalComputeEndpoint = {
  id: 'e1',
  providerId: 'modal:my-gpu',
  kind: 'modal',
  displayName: 'My GPU',
  credentialId: 'cred-1',
  detailsDoc: '',
  detailsUpdatedAt: undefined,
  createdAt: 1,
  updatedAt: 1
}

const nimEndpoint: ExternalComputeEndpoint = {
  id: 'e2',
  providerId: 'nvidia_nim:local-nim',
  kind: 'nvidia_nim',
  displayName: 'Local NIM',
  credentialId: 'cred-2',
  baseUrl: 'http://127.0.0.1:8000/v1',
  modelName: 'meta/llama-3.1-8b-instruct',
  detailsDoc: '',
  detailsUpdatedAt: undefined,
  createdAt: 1,
  updatedAt: 1
}

const rayEndpoint: ExternalComputeEndpoint = {
  id: 'e3',
  providerId: 'ray:local',
  kind: 'ray',
  displayName: 'Local Ray',
  // Deliberately empty: a Ray endpoint has no stored secret (the CLI reads ~/.ray/auth_token).
  credentialId: '',
  baseUrl: 'http://127.0.0.1:8265/',
  detailsDoc: '',
  detailsUpdatedAt: undefined,
  createdAt: 1,
  updatedAt: 1
}

describe('external compute provider ids', () => {
  it('recognizes modal, nvidia_nim and ray provider ids', () => {
    expect(isExternalComputeProviderId('modal:my-gpu')).toBe(true)
    expect(isExternalComputeProviderId('nvidia_nim:local')).toBe(true)
    expect(isExternalComputeProviderId('ray:local')).toBe(true)
    expect(isExternalComputeProviderId('ssh:cluster')).toBe(false)
  })
})

describe('NIM execution branch', () => {
  it('calls the OpenAI-compatible endpoint and returns model output', async () => {
    const { runNimJob } = await import('./external-runner')
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'model-answer' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch

    try {
      const outcome = await runNimJob(nimEndpoint, 'what is 2+2?', 'nim-key')
      expect(outcome.exitCode).toBe(0)
      expect(outcome.stdout).toContain('model-answer')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('returns an error when the NIM endpoint refuses', async () => {
    const { runNimJob } = await import('./external-runner')
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response('denied', { status: 401 })) as typeof fetch

    try {
      const outcome = await runNimJob(nimEndpoint, 'prompt', 'bad-key')
      expect(outcome.exitCode).toBe(1)
      expect(outcome.stderr).toContain('401')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('Ray execution branch', () => {
  // A fake ray CLI: it records the argv it was handed and answers by command.
  const fakeRay = (answers: {
    submit?: string
    status?: string
  }): { exec: import('./ray-runner').RayExec; calls: string[][] } => {
    const calls: string[][] = []
    const exec = async (
      _command: string,
      args: string[]
    ): Promise<{ exitCode: number; stdout: string; stderr: string }> => {
      calls.push(args)
      if (args[0] === 'job' && args[1] === 'submit') {
        return answers.submit !== undefined
          ? { exitCode: 0, stdout: answers.submit, stderr: '' }
          : {
              exitCode: 1,
              stdout: '',
              stderr: 'ConnectionError: Failed to connect to 127.0.0.1:8265'
            }
      }
      if (args[0] === 'job' && args[1] === 'status') {
        // The CLI answers `Job '<id>' succeeded`; the parser reads the verb off the line that names
        // the id, so the fake has to keep that shape or the poller never sees a terminal state.
        const status = answers.status ?? 'succeeded'
        return { exitCode: 0, stdout: `Job '${args[2]}' ${status}`, stderr: '' }
      }
      return { exitCode: 1, stdout: '', stderr: `unexpected: ${args.join(' ')}` }
    }
    return { exec, calls }
  }

  it('submits the command as a Ray job and reports the job that succeeded', async () => {
    const { runRayJob } = await import('./external-runner')
    const { exec, calls } = fakeRay({ submit: 'Next steps: ray job logs raysubmit_FAKE123' })
    const outcome = await runRayJob(rayEndpoint, 'python train.py', { exec, rayBinary: '/opt/ray' })

    expect(outcome.exitCode).toBe(0)
    expect(outcome.stdout).toContain('raysubmit_FAKE123')
    // The address is used verbatim, with the trailing slash the endpoint may carry removed.
    expect(calls[0]).toEqual(
      expect.arrayContaining(['submit', '--address', 'http://127.0.0.1:8265'])
    )
    // The command travels as a working directory, never re-quoted into a shell string.
    expect(calls[0]).toEqual(expect.arrayContaining(['--working-dir']))
    // `--` then the entrypoint words; nothing is collapsed into one quoted string.
    expect(calls[0]?.at(-3)).toBe('--')
    expect(calls[0]?.slice(-2)).toEqual(['bash', 'job.sh'])
  })

  it('names an unreachable cluster instead of reporting a failed job', async () => {
    const { runRayJob } = await import('./external-runner')
    const { exec } = fakeRay({})
    const outcome = await runRayJob(rayEndpoint, 'echo hi', { exec, rayBinary: '/opt/ray' })

    expect(outcome.exitCode).toBe(1)
    expect(outcome.stderr).toContain('submission failed (unreachable)')
    expect(outcome.stderr).not.toContain('ended as')
  })

  it('reports a job that ran and failed as a failure, with the state it ended in', async () => {
    const { runRayJob } = await import('./external-runner')
    const { exec } = fakeRay({ submit: 'ray job logs raysubmit_FAKE999', status: 'failed' })
    const outcome = await runRayJob(rayEndpoint, 'exit 3', { exec, rayBinary: '/opt/ray' })

    expect(outcome.exitCode).toBe(1)
    expect(outcome.stderr).toContain('raysubmit_FAKE999 ended as failed')
  })
})

describe('Modal execution branch', () => {
  it('invokes the modal CLI with the job command', async () => {
    const { runModalJob } = await import('./external-runner')
    // Without a real modal CLI the execFile fails; the runner must surface a non-zero outcome
    // rather than throwing.
    const outcome = await runModalJob(modalEndpoint, 'echo hi', {
      MODAL_TOKEN_ID: 'ak-test',
      MODAL_TOKEN_SECRET: 'ak-test'
    })
    expect(outcome.exitCode).toBe(1)
    expect(outcome.stderr.length).toBeGreaterThan(0)
  })
})
