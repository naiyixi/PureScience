// The Kubernetes branch of the compute dispatcher, driven end to end against a real cluster.
//
// What this proves that the unit tests cannot: a job row with provider_id `k8s:<alias>` reaches
// `dispatchJob`, is routed to a batch/v1 Job in the target namespace, the script actually runs in the
// pod, its `/work` artifacts are copied back to the host, and the row that comes back says `success`.
// The unit tests pin the manifest and failure vocabulary with a fake kubectl; this one pins the wiring.
//
// Gated by RUN_K8S=1 so the default suite stays offline. Run it with:
//
//   RUN_K8S=1 npx vitest run src/main/compute/job-dispatcher.k8s.integration.test.ts --silent=false
//
// The cluster must already be up and the current kubectl context must reach it. The runner resolves
// kubectl from PURESCIENCE_KUBECTL_BIN or PATH.

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { ComputeJob, ExternalComputeEndpoint } from '../../shared/compute'
import { dispatchJob } from './job-dispatcher'

const RUN_K8S = process.env.RUN_K8S === '1'
const KUBECTL_BIN = process.env.PURESCIENCE_KUBECTL_BIN ?? 'kubectl'

const k8sEndpoint: ExternalComputeEndpoint = {
  id: 'e-k8s',
  providerId: 'k8s:kind',
  kind: 'k8s',
  displayName: 'kind ps-k8s',
  credentialId: '',
  baseUrl: process.env.PURESCIENCE_K8S_NAMESPACE ?? 'default',
  image: process.env.PURESCIENCE_K8S_TEST_IMAGE ?? 'busybox:1.36',
  detailsDoc: '',
  detailsUpdatedAt: undefined,
  createdAt: 1,
  updatedAt: 1
}

const makeJobRepository = (
  job: ComputeJob
): {
  get: (jobId: string) => Promise<ComputeJob | null>
  update: (jobId: string, updates: Record<string, unknown>) => Promise<ComputeJob>
  row: () => ComputeJob
} => {
  let current = job
  return {
    get: async (jobId: string) => (jobId === current.job_id ? current : null),
    update: async (_jobId, patch) => {
      const row = { ...current }
      const mapping: Record<string, keyof ComputeJob> = {
        exitCode: 'exit_code',
        stdoutTail: 'stdout_tail',
        stderrTail: 'stderr_tail',
        errorCode: 'error_code',
        finishedAt: 'finished_at'
      }
      for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
        const field = mapping[key] ?? (key as keyof ComputeJob)
        ;(row as unknown as Record<string, unknown>)[field as string] = value
      }
      current = row
      return current
    },
    row: () => current
  }
}

describe.runIf(RUN_K8S)('Kubernetes dispatch (real cluster)', () => {
  it('routes a k8s: job row to a Job and copies its /work artifacts back', async () => {
    const artifactRoot = await mkdtemp(join(tmpdir(), 'ps-k8s-dispatch-'))
    const jobId = 'job-k8s-dispatch-1'
    const expectedArtifact = join(artifactRoot, jobId, 'result.json')
    const command = `printf '%s' '{"marker":"ps-k8s-dispatch","n":227}' > result.json`

    const job: ComputeJob = {
      job_id: jobId,
      provider_id: 'k8s:kind',
      shape: 'background_job',
      session_id: 's1',
      project_id: 'p1',
      status: 'submitted',
      intent: 'write a small artifact inside a Kubernetes pod',
      command,
      command_hash: 'hash',
      environment: undefined,
      resource_request: undefined,
      input_manifest: undefined,
      output_manifest: undefined,
      harvest_config: undefined,
      timeout_seconds: 120,
      remote_workdir: undefined,
      remote_handle: undefined,
      exit_code: undefined,
      stdout_tail: undefined,
      stderr_tail: undefined,
      error_code: undefined,
      created_at: Date.now(),
      submitted_at: Date.now(),
      started_at: undefined,
      finished_at: undefined,
      harvested_at: undefined
    }

    const repository = makeJobRepository(job)
    try {
      await dispatchJob(job.job_id, {
        runner: {
          run: async () => {
            throw new Error('k8s dispatch must not use ssh')
          }
        } as unknown as Parameters<typeof dispatchJob>[1]['runner'],
        hostRepository: {
          get: async () => null
        } as unknown as Parameters<typeof dispatchJob>[1]['hostRepository'],
        jobRepository: repository as unknown as Parameters<typeof dispatchJob>[1]['jobRepository'],
        externalEndpoints: async () => [k8sEndpoint],
        k8sKubectlBinary: KUBECTL_BIN,
        k8sArtifactRoot: artifactRoot
      })

      const row = repository.row()
      const wrote = existsSync(expectedArtifact)
      const payload = wrote ? JSON.parse(await readFile(expectedArtifact, 'utf8')) : undefined
      expect({
        status: row.status,
        exit: row.exit_code,
        artifact: wrote,
        marker: payload?.marker,
        stderr: String(row.stderr_tail ?? '').slice(0, 300)
      }).toEqual({
        status: 'success',
        exit: 0,
        artifact: true,
        marker: 'ps-k8s-dispatch',
        stderr: ''
      })
    } finally {
      await rm(artifactRoot, { recursive: true, force: true })
    }
  }, 180_000)
})
