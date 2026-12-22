// External compute execution: Modal serverless GPU jobs (via the modal CLI), NVIDIA NIM inference
// endpoints (OpenAI-compatible HTTP) and Ray clusters (via the ray CLI's job submission server).
// These are the non-SSH branches of the compute dispatcher — the dispatcher routes by provider_id
// prefix ("modal:", "nvidia_nim:", "ray:") and this module turns a compute job into a
// `modal run` invocation, an HTTP model call, or a submitted Ray job.

import { execFile } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ExternalComputeEndpoint } from '../../shared/compute'
import { runKubernetesJob, type K8sExec, type K8sTarget } from './k8s-runner'
import { awaitRayJob, submitRayJob, type RayExec, type RayTarget } from './ray-runner'

export type ExternalJobOutcome = {
  exitCode: number | null
  stdout: string
  stderr: string
}

// Modal: writes a minimal Modal app entry that runs the job command inside a GPU container, then
// invokes `modal run`. Requires the modal CLI on PATH and the Modal token in the environment
// (injected from the Credentials panel by the caller).
export const runModalJob = async (
  _endpoint: ExternalComputeEndpoint,
  command: string,
  env: NodeJS.ProcessEnv
): Promise<ExternalJobOutcome> => {
  const dir = await mkdtemp(join(tmpdir(), 'purescience-modal-'))
  const entry = join(dir, 'entry.py')
  // A Modal app that executes the job command in a container with GPU support. The command is
  // written to a script file inside the container to avoid shell-escaping issues.
  const script = join(dir, 'job.sh')
  await writeFile(script, command, { mode: 0o755 })
  await writeFile(
    entry,
    [
      'import subprocess',
      'import modal',
      '',
      'app = modal.App("purescience-job")',
      '',
      '@app.function(gpu="T4", timeout=3600)',
      'def run_job():',
      '    return subprocess.run(["/job.sh"], capture_output=True, text=True).returncode',
      ''
    ].join('\n')
  )
  try {
    const result = await execFileAsync('modal', ['run', entry], {
      env: { ...process.env, ...env, MODAL_ENTRYPOINT: entry, JOB_SCRIPT: script }
    })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { exitCode: 1, stdout: '', stderr: message }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// NVIDIA NIM: sends the job command as a prompt to an OpenAI-compatible /v1/chat/completions
// endpoint and returns the model's text output. The API key comes from the Credentials panel.
export const runNimJob = async (
  endpoint: ExternalComputeEndpoint,
  command: string,
  apiKey: string
): Promise<ExternalJobOutcome> => {
  const baseUrl = (endpoint.baseUrl ?? 'http://127.0.0.1:8000/v1').replace(/\/$/, '')
  const modelName = endpoint.modelName ?? 'meta/llama-3.1-8b-instruct'
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: modelName,
        messages: [{ role: 'user', content: command }],
        max_tokens: 4096
      }),
      signal: AbortSignal.timeout(120_000)
    })
    if (!response.ok) {
      return { exitCode: 1, stdout: '', stderr: `NIM endpoint returned HTTP ${response.status}` }
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const text = payload.choices?.[0]?.message?.content ?? ''
    return { exitCode: 0, stdout: text, stderr: '' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { exitCode: 1, stdout: '', stderr: `NIM call failed: ${message}` }
  }
}

// Ray: submits the job command to the cluster's job submission server and waits for the driver to
// finish. The command goes into a one-file working directory that `ray job submit --working-dir`
// ships to the cluster — the same reason the Modal branch writes a script file: the job text must
// not be re-quoted through a shell.
//
// Three facts this function deliberately does not hide:
//   - the ray binary is resolved from PURESCIENCE_RAY_BIN, because a cluster installed in an isolated
//     environment is not on the app's PATH;
//   - the auth token is the CLI's own (~/.ray/auth_token) — there is no secret in the endpoint;
//   - a job that ran and failed is reported with the driver's exit code, while a submission that never
//     reached the cluster is reported with the reason the submit call gave. The dispatcher writes both
//     as the job's stderr tail, so the reader sees which of the two happened.
export const runRayJob = async (
  endpoint: ExternalComputeEndpoint,
  command: string,
  options: { exec?: RayExec; rayBinary?: string; timeoutMs?: number } = {}
): Promise<ExternalJobOutcome> => {
  const target: RayTarget = {
    address: (endpoint.baseUrl ?? 'http://127.0.0.1:8265').replace(/\/$/, ''),
    rayBinary: options.rayBinary ?? process.env.PURESCIENCE_RAY_BIN ?? 'ray'
  }
  const dir = await mkdtemp(join(tmpdir(), 'purescience-ray-'))
  const script = join(dir, 'job.sh')
  await writeFile(script, command, { mode: 0o755 })
  try {
    const submitted = await submitRayJob(
      target,
      { workingDir: dir, entrypoint: 'bash job.sh' },
      options.exec
    )
    if (!submitted.ok) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `Ray submission failed (${submitted.reason}): ${submitted.detail}`
      }
    }
    const finished = await awaitRayJob(target, submitted.value.jobId, {
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.exec ? { exec: options.exec } : {})
    })
    if (!finished.ok) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `Ray job ${submitted.value.jobId} did not finish (${finished.reason}): ${finished.detail}`
      }
    }
    if (finished.value === 'succeeded') {
      return { exitCode: 0, stdout: `Ray job ${submitted.value.jobId} succeeded.`, stderr: '' }
    }
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Ray job ${submitted.value.jobId} ended as ${finished.value}.`
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// Kubernetes: submits the command as a batch/v1 Job in the configured namespace, waits for the
// wrapper's exit marker, copies `/work` back with kubectl cp, and deletes the Job it created. The
// kubectl binary is resolved from PURESCIENCE_KUBECTL_BIN or PATH; authentication is the user's own
// kubeconfig, so the endpoint carries no stored secret (same rule as Ray).
export const runK8sJob = async (
  endpoint: ExternalComputeEndpoint,
  command: string,
  options: {
    exec?: K8sExec
    kubectlBinary?: string
    artifactRoot?: string
    jobId?: string
    timeoutMs?: number
  } = {}
): Promise<ExternalJobOutcome> => {
  const target: K8sTarget = {
    kubectlBinary: options.kubectlBinary ?? process.env.PURESCIENCE_KUBECTL_BIN ?? 'kubectl',
    namespace: endpoint.baseUrl?.trim() || 'default'
  }
  const root = options.artifactRoot ?? join(tmpdir(), 'purescience-k8s-artifacts')
  const artifactDir = join(root, options.jobId ?? `k8s-${Date.now()}`)
  const outcome = await runKubernetesJob(
    target,
    {
      command,
      ...(endpoint.image ? { image: endpoint.image } : {}),
      artifactDir,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    },
    options.exec
  )
  if (!outcome.ok) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `Kubernetes job failed (${outcome.reason}): ${outcome.detail}`
    }
  }
  const { exitCode, logs, jobName, artifactDir: copiedDir } = outcome.value
  const tail = `Kubernetes job ${jobName}${exitCode === 0 ? ' succeeded' : ` ended with exit code ${exitCode}`}. Artifacts: ${copiedDir}`
  const stdout = logs.length > 0 && !logs.endsWith('\n') ? `${logs}\n${tail}` : `${logs}${tail}`
  if (exitCode === 0) return { exitCode: 0, stdout, stderr: '' }
  return { exitCode, stdout: logs, stderr: `${tail}\n` }
}

const execFileAsync = (
  file: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv }
): Promise<ExternalJobOutcome> =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: options.env, timeout: 3_600_000, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          // ENOENT (CLI not installed) or any other spawn failure: surface the message. Use ||
          // because ENOENT delivers an empty stderr string, not null.
          resolve({
            exitCode: typeof error.code === 'number' ? error.code : 1,
            stdout: String(stdout ?? ''),
            stderr: String(stderr || error.message || '')
          })
          return
        }
        resolve({ exitCode: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      }
    )
  })
