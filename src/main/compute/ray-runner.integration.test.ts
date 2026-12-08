import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { awaitRayJob, readRayJobLogs, submitRayJob } from './ray-runner'

// Real cluster, real job — gated so the suite stays runnable without Ray:
//
//   RUN_RAY=1 PURESCIENCE_RAY_BIN=$HOME/.purescience/runtime/envs/default-python/bin/ray \
//     PURESCIENCE_RAY_ADDRESS=http://127.0.0.1:8265 npx vitest run src/main/compute/ray-runner.integration.test.ts
//
// What it proves: a job submitted through THIS module runs on the cluster, its logs come back through
// this module, and the artifact it wrote is readable at the absolute path the caller named. What it does
// not prove: scheduling on a real multi-node cluster, GPU placement, or a remote head node.

const enabled = process.env.RUN_RAY === '1'
const describeRay = enabled ? describe : describe.skip

const rayBinary = process.env.PURESCIENCE_RAY_BIN ?? ''
const address = process.env.PURESCIENCE_RAY_ADDRESS ?? 'http://127.0.0.1:8265'

describeRay('ray-runner against a live cluster', () => {
  it('runs a job and hands back the artifact it wrote', async () => {
    const workDir = join(process.env.TMPDIR ?? '/tmp', `ps-ray-runner-${process.pid}`)
    const outDir = join(workDir, 'out')
    mkdirSync(outDir, { recursive: true })
    // The artifact contract from the runner's own doc: the job writes to an ABSOLUTE path the caller
    // named, and the caller reads that file. Nothing here parses Ray's internal unpack directory.
    const resultPath = join(outDir, 'result.json')
    writeFileSync(
      join(workDir, 'job.py'),
      [
        'import json, os',
        // The path is baked into the script the caller wrote — the same thing a researcher's own job does
        // when it is told where results belong.
        `out = ${JSON.stringify(resultPath)}`,
        'os.makedirs(os.path.dirname(out), exist_ok=True)',
        'payload = {"rows": 150, "mean": 1.462, "marker": "ps-ray-runner"}',
        'with open(out, "w") as handle:',
        '    json.dump(payload, handle)',
        'print("wrote", out)'
      ].join('\n'),
      'utf8'
    )

    try {
      const submitted = await submitRayJob(
        { address, rayBinary },
        { workingDir: workDir, entrypoint: `python job.py` }
      )
      expect(submitted.ok).toBe(true)
      if (!submitted.ok) throw new Error(`${submitted.reason}: ${submitted.detail}`)

      const finished = await awaitRayJob({ address, rayBinary }, submitted.value.jobId, {
        timeoutMs: 120_000,
        pollMs: 500
      })
      expect(finished).toEqual({ ok: true, value: 'succeeded' })

      const logs = await readRayJobLogs({ address, rayBinary }, submitted.value.jobId)
      expect(logs.ok).toBe(true)
      if (logs.ok) expect(logs.value.logs).toContain('wrote')

      // Artifact pickup, read by the caller — the half that makes this a job backend and not a log tail.
      const artifact = JSON.parse(readFileSync(resultPath, 'utf8')) as {
        marker?: string
        rows?: number
      }
      expect(artifact.marker).toBe('ps-ray-runner')
      expect(artifact.rows).toBe(150)

      console.log(
        `[p16-ray] job=${submitted.value.jobId} status=succeeded artifact=${resultPath} rows=${artifact.rows}`
      )
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})
