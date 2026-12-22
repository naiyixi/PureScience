// Kubernetes as a job backend, reduced to the calls a dispatch layer actually makes: submit a Job,
// wait for the script's exit marker while the container is still alive, read logs, copy artifacts
// back with `kubectl cp`, and delete what this run created.
//
// Why the CLI and not the Kubernetes JS client: the compute layer already speaks to Ray through its
// CLI and to SSH hosts through a command runner. Driving `kubectl` means the same failure vocabulary
// (auth, unreachable, not-found, job-failed, timeout) applies to a kind cluster on a laptop and a
// real cluster on a head node, with no second protocol to certify.
//
// The artifact contract is a directory: the job command runs with cwd `/work`; when it finishes the
// wrapper records the exit code in `/work/.exit_code` and keeps the container alive long enough for
// `kubectl cp` to copy `/work` to a local directory. That is the same "job writes a file, caller
// reads it" contract as the Ray branch, only the hop is a pod instead of a driver process.

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** The resolved target: how to invoke kubectl and which namespace jobs land in. */
export type K8sTarget = {
  /** Absolute path (or PATH name) of the kubectl binary. */
  kubectlBinary: string
  /** Namespace for the Job, ConfigMap and pod. Defaults to "default" by callers. */
  namespace: string
}

export type K8sExecResult = { exitCode: number | null; stdout: string; stderr: string }

export type K8sExec = (
  command: string,
  args: string[],
  options: { timeoutMs: number }
) => Promise<K8sExecResult>

export type K8sFailureReason =
  'auth' | 'unreachable' | 'not-found' | 'job-failed' | 'timeout' | 'unknown'

export type K8sJobOutcome =
  | {
      ok: true
      value: {
        jobName: string
        podName: string
        exitCode: number
        logs: string
        artifactDir: string
      }
    }
  | { ok: false; reason: K8sFailureReason; detail: string }

const DEFAULT_TIMEOUT_MS = 300_000
const DEFAULT_IMAGE = 'busybox:1.36'
const POLL_INTERVAL_MS = 1_000
// Keep the container alive after the script finishes. `kubectl cp` needs a running container; the
// runner deletes the Job as soon as it has copied `/work`, so this is only an upper bound.
const HOLD_SECONDS = 120

const defaultExec: K8sExec = async (command, args, options) => {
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

// One place that decides what a kubectl failure MEANS. kubectl reports most problems as exit code 1
// plus a line of prose, so the prose is the only signal available — naming it here keeps the
// dispatcher free of regexes over CLI output.
export const classifyK8sFailure = (result: K8sExecResult): K8sFailureReason => {
  const text = `${result.stderr}\n${result.stdout}`
  if (result.exitCode === null) return 'timeout'
  if (/Unauthorized|Forbidden|authentication|must be logged in/i.test(text)) return 'auth'
  if (/No resources found|NotFound|not found/i.test(text)) return 'not-found'
  if (
    /Unable to connect|Connection refused|no such host|connection to the server|failed to connect/i.test(
      text
    )
  ) {
    return 'unreachable'
  }
  return 'unknown'
}

export const resolveK8sImage = (image?: string): string =>
  image?.trim() || process.env.PURESCIENCE_K8S_IMAGE || DEFAULT_IMAGE

export const makeK8sJobName = (): string => `ps-job-${randomBytes(4).toString('hex')}`

const indentBlock = (text: string, spaces: number): string => {
  const pad = ' '.repeat(spaces)
  const lines = `${text.replace(/\s+$/, '')}\n`.split('\n')
  return lines
    .slice(0, -1)
    .map((line) => `${pad}${line}`)
    .join('\n')
}

// The manifest is a ConfigMap carrying job.sh plus a batch/v1 Job. The wrapper records the script's
// exit code in /work/.exit_code and sleeps so `kubectl cp` can run; the container's own exit status
// is therefore the wrapper's, not the job's, which is why the exit code is read from the marker.
export const buildK8sManifest = (
  target: K8sTarget,
  jobName: string,
  command: string,
  image: string
): string => {
  const scriptName = `${jobName}-script`
  const namespace = target.namespace || 'default'
  return [
    'apiVersion: v1',
    'kind: ConfigMap',
    'metadata:',
    `  name: ${scriptName}`,
    `  namespace: ${namespace}`,
    'data:',
    '  job.sh: |',
    indentBlock(command, 4),
    '---',
    'apiVersion: batch/v1',
    'kind: Job',
    'metadata:',
    `  name: ${jobName}`,
    `  namespace: ${namespace}`,
    'spec:',
    '  backoffLimit: 0',
    '  ttlSecondsAfterFinished: 600',
    '  template:',
    '    metadata:',
    '      labels:',
    `        purescience-job: ${jobName}`,
    '    spec:',
    '      restartPolicy: Never',
    '      containers:',
    '        - name: job',
    `          image: ${JSON.stringify(image)}`,
    '          workingDir: /work',
    '          command: ["/bin/sh", "-c"]',
    '          args:',
    '            - |',
    '              set +e',
    '              sh /scripts/job.sh',
    '              rc=$?',
    '              printf \'%s\' "$rc" > /work/.exit_code',
    `              exec sleep ${HOLD_SECONDS}`,
    '          volumeMounts:',
    '            - name: work',
    '              mountPath: /work',
    '            - name: script',
    '              mountPath: /scripts',
    '      volumes:',
    '        - name: work',
    '          emptyDir: {}',
    '        - name: script',
    '          configMap:',
    `            name: ${scriptName}`,
    '            defaultMode: 493',
    ''
  ].join('\n')
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const kubectl = (
  target: K8sTarget,
  args: string[],
  exec: K8sExec,
  timeoutMs: number
): Promise<K8sExecResult> =>
  exec(target.kubectlBinary, [`--namespace=${target.namespace || 'default'}`, ...args], {
    timeoutMs
  })

const failure = (
  reason: K8sFailureReason,
  detail: string
): Extract<K8sJobOutcome, { ok: false }> => ({ ok: false, reason, detail })

// Runs one job command in a Kubernetes Job, waits for the script marker, copies `/work` to the
// local artifact directory, and always removes the Job and ConfigMap it created.
export const runKubernetesJob = async (
  target: K8sTarget,
  request: {
    command: string
    image?: string
    artifactDir: string
    timeoutMs?: number
    jobName?: string
  },
  exec: K8sExec = defaultExec
): Promise<K8sJobOutcome> => {
  const namespace = target.namespace || 'default'
  const jobName = request.jobName ?? makeK8sJobName()
  const scriptName = `${jobName}-script`
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const image = resolveK8sImage(request.image)
  const dir = await mkdtemp(join(tmpdir(), 'purescience-k8s-'))
  const manifest = join(dir, 'manifest.yaml')
  await writeFile(
    manifest,
    buildK8sManifest({ ...target, namespace }, jobName, request.command, image)
  )

  const cleanup = async (): Promise<void> => {
    await kubectl(target, ['delete', 'job', jobName, '--ignore-not-found'], exec, 30_000).catch(
      () => undefined
    )
    await kubectl(
      target,
      ['delete', 'configmap', scriptName, '--ignore-not-found'],
      exec,
      30_000
    ).catch(() => undefined)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }

  try {
    const applied = await kubectl(target, ['apply', '-f', manifest], exec, 30_000)
    if (applied.exitCode !== 0) {
      return failure(
        classifyK8sFailure(applied),
        `kubectl apply failed: ${(applied.stderr || applied.stdout).trim()}`
      )
    }

    const deadline = Date.now() + timeoutMs
    let podName = ''
    let ready = false
    while (Date.now() < deadline) {
      const pods = await kubectl(
        target,
        ['get', 'pods', '-l', `job-name=${jobName}`, '-o', 'jsonpath={.items[0].metadata.name}'],
        exec,
        15_000
      )
      if (pods.exitCode !== 0) {
        const reason = classifyK8sFailure(pods)
        if (reason === 'auth' || reason === 'unreachable') {
          return failure(reason, (pods.stderr || pods.stdout).trim())
        }
      } else {
        podName = pods.stdout.trim()
      }

      if (podName) {
        const phase = await kubectl(
          target,
          ['get', 'pod', podName, '-o', 'jsonpath={.status.phase}'],
          exec,
          15_000
        )
        if (phase.exitCode === 0 && phase.stdout.trim() === 'Failed') {
          const logs = await kubectl(target, ['logs', podName], exec, 15_000)
          return failure(
            'job-failed',
            `pod ${podName} failed before writing a result: ${(logs.stdout || logs.stderr).slice(-2000).trim()}`
          )
        }
        const probe = await kubectl(
          target,
          ['exec', podName, '--', 'test', '-f', '/work/.exit_code'],
          exec,
          15_000
        )
        if (probe.exitCode === 0) {
          ready = true
          break
        }
      }
      await sleep(POLL_INTERVAL_MS)
    }

    if (!ready || !podName) {
      return failure('timeout', `job ${jobName} did not finish within ${timeoutMs} ms`)
    }

    const exitReading = await kubectl(
      target,
      ['exec', podName, '--', 'cat', '/work/.exit_code'],
      exec,
      15_000
    )
    if (exitReading.exitCode !== 0) {
      return failure(
        classifyK8sFailure(exitReading),
        `could not read exit code from ${podName}: ${(exitReading.stderr || exitReading.stdout).trim()}`
      )
    }
    const exitCode = Number.parseInt(exitReading.stdout.trim(), 10)
    if (!Number.isFinite(exitCode)) {
      return failure(
        'unknown',
        `unreadable exit code from ${podName}: ${exitReading.stdout.trim()}`
      )
    }

    const logsReading = await kubectl(target, ['logs', podName], exec, 30_000)
    const logs = `${logsReading.stdout}${logsReading.stderr}`

    await mkdir(request.artifactDir, { recursive: true })
    const copied = await exec(
      target.kubectlBinary,
      ['cp', `${namespace}/${podName}:/work`, request.artifactDir],
      { timeoutMs: 60_000 }
    )
    if (copied.exitCode !== 0) {
      return failure(
        classifyK8sFailure(copied),
        `kubectl cp failed for ${podName}: ${(copied.stderr || copied.stdout).trim()}`
      )
    }

    return {
      ok: true,
      value: { jobName, podName, exitCode, logs, artifactDir: request.artifactDir }
    }
  } finally {
    await cleanup()
  }
}
