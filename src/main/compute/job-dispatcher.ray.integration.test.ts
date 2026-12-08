// The Ray branch of the compute dispatcher, driven end to end against a real cluster.
//
// What this proves that the unit tests cannot: a job row with provider_id `ray:<alias>` reaches
// `dispatchJob`, is routed to the Ray submission server, the driver actually runs on the cluster, and
// the row that comes back says `success` with a real artifact on disk. The unit tests pin the argv
// shape and the failure vocabulary with a fake CLI; this one pins the wiring.
//
// Gated by RUN_RAY=1 so the default suite stays offline. Run it with:
//
//   RUN_RAY=1 \
//   PURESCIENCE_RAY_BIN=~/.purescience/runtime/envs/default-python/bin/ray \
//   npx vitest run src/main/compute/job-dispatcher.ray.integration.test.ts --silent=false
//
// The cluster must already be up (`ray start --head --port 6379`); the submission server address is
// read from PURESCIENCE_RAY_ADDRESS (default http://127.0.0.1:8265).

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { ComputeJob, ExternalComputeEndpoint } from '../../shared/compute'
import { dispatchJob } from './job-dispatcher'

const RUN_RAY = process.env.RUN_RAY === '1'
const RAY_BIN =
  process.env.PURESCIENCE_RAY_BIN ??
  join(process.env.HOME ?? '', '.purescience/runtime/envs/default-python/bin/ray')
const RAY_ADDRESS = process.env.PURESCIENCE_RAY_ADDRESS ?? 'http://127.0.0.1:8265'

const rayEndpoint: ExternalComputeEndpoint = {
  id: 'e-ray',
  providerId: 'ray:local',
  kind: 'ray',
  displayName: 'Local Ray',
  credentialId: '',
  baseUrl: RAY_ADDRESS,
  detailsDoc: '',
  detailsUpdatedAt: undefined,
  createdAt: 1,
  updatedAt: 1
}

// A job repository thin enough to be honest: it holds one row in memory and records every update the
// dispatcher made, so the assertion reads the same values the real repository would have written.
const makeJobRepository = (
  job: ComputeJob
): {
  get: (jobId: string) => Promise<ComputeJob | null>
  update: (jobId: string, updates: Record<string, unknown>) => Promise<ComputeJob>
  row: () => ComputeJob
} => {
  let current = job
  const updates: Array<Record<string, unknown>> = []
  return {
    get: async (jobId: string) => (jobId === current.job_id ? current : null),
    update: async (_jobId, patch) => {
      updates.push(patch)
      // The real repository maps the request's camelCase keys onto the domain fields; this stub has to
      // do the same or the assertion would read a field the product never writes.
      const row = { ...current }
      const asRecord = patch as Record<string, unknown>
      const mapping: Record<string, keyof ComputeJob> = {
        exitCode: 'exit_code',
        stdoutTail: 'stdout_tail',
        stderrTail: 'stderr_tail',
        errorCode: 'error_code',
        finishedAt: 'finished_at'
      }
      for (const [key, value] of Object.entries(asRecord)) {
        const field = mapping[key] ?? (key as keyof ComputeJob)
        ;(row as unknown as Record<string, unknown>)[field as string] = value
      }
      current = row
      return current
    },
    row: () => current
  }
}

describe.runIf(RUN_RAY)('Ray dispatch (real cluster)', () => {
  it('routes a ray: job row to the cluster and records the outcome it got', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'ps-ray-dispatch-'))
    const artifact = join(artifactDir, 'result.json')
    // The driver writes the artifact itself, with no script file and no nested quoting: a single
    // `printf` whose payload is one single-quoted shell literal. (The first version of this test used
    // an inline `python3 -c "…"` and the quotes were eaten a layer down — Python then read a bare path
    // and the job failed. That was the fixture, not the product, and it is why this line is boring.)
    const command = `printf '%s' '{"marker":"ps-ray-dispatch","n":227}' > ${artifact}`

    const job: ComputeJob = {
      job_id: 'job-ray-dispatch-1',
      provider_id: 'ray:local',
      shape: 'background_job',
      session_id: 's1',
      project_id: 'p1',
      status: 'submitted',
      intent: 'write a small artifact on the cluster',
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
      // The row's timestamps: the durable repository always writes them, and a fixture that omits them
      // would not be the shape the dispatcher actually reads.
      created_at: Date.now(),
      submitted_at: Date.now(),
      started_at: undefined,
      finished_at: undefined,
      harvested_at: undefined
    }

    const repository = makeJobRepository(job)
    try {
      await dispatchJob(job.job_id, {
        // The SSH runner is never reached on this path; passing a thrower proves it.
        runner: {
          run: async () => {
            throw new Error('ray dispatch must not use ssh')
          }
        } as unknown as Parameters<typeof dispatchJob>[1]['runner'],
        hostRepository: {
          get: async () => null
        } as unknown as Parameters<typeof dispatchJob>[1]['hostRepository'],
        jobRepository: repository as unknown as Parameters<typeof dispatchJob>[1]['jobRepository'],
        externalEndpoints: async () => [rayEndpoint],
        rayBinary: RAY_BIN
      })

      const row = repository.row()
      const wrote = existsSync(artifact)
      const payload = wrote ? JSON.parse(await readFile(artifact, 'utf8')) : undefined
      // Asserted as one object so a failure prints the whole reading (the project's vitest config
      // swallows console output, so a separate log line would be invisible in the failure report).
      expect({
        status: row.status,
        exit: row.exit_code,
        artifact: wrote,
        marker: payload?.marker,
        stderr: String(row.stderr_tail ?? '').slice(0, 200)
      }).toEqual({
        status: 'success',
        exit: 0,
        artifact: true,
        marker: 'ps-ray-dispatch',
        stderr: ''
      })
    } finally {
      await rm(artifactDir, { recursive: true, force: true })
    }
  }, 180_000)
})
