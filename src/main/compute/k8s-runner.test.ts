import { describe, expect, it, vi } from 'vitest'

import {
  buildK8sManifest,
  classifyK8sFailure,
  runKubernetesJob,
  type K8sExec,
  type K8sExecResult,
  type K8sTarget
} from './k8s-runner'

const target: K8sTarget = { kubectlBinary: '/opt/bin/kubectl', namespace: 'ps-test' }

const ok = (stdout: string): K8sExecResult => ({ exitCode: 0, stdout, stderr: '' })
const failed = (stderr: string, exitCode = 1): K8sExecResult => ({ exitCode, stdout: '', stderr })

const callsFor = (args: string[]): string => args.join(' ')

describe('k8s-runner', () => {
  it('builds a ConfigMap with the script plus a batch/v1 Job that keeps the pod alive for kubectl cp', () => {
    const manifest = buildK8sManifest(
      target,
      'ps-job-test',
      'echo hello\nprintf "%s" ok > result.json',
      'busybox:1.36'
    )

    expect(manifest).toContain('kind: ConfigMap')
    expect(manifest).toContain('  name: ps-job-test-script')
    expect(manifest).toContain('  namespace: ps-test')
    expect(manifest).toContain('  job.sh: |\n    echo hello\n    printf "%s" ok > result.json')
    expect(manifest).toContain('kind: Job')
    expect(manifest).toContain('  name: ps-job-test')
    expect(manifest).toContain('  backoffLimit: 0')
    expect(manifest).toContain('restartPolicy: Never')
    expect(manifest).toContain('image: "busybox:1.36"')
    expect(manifest).toContain('workingDir: /work')
    expect(manifest).toContain('sh /scripts/job.sh')
    expect(manifest).toContain('printf \'%s\' "$rc" > /work/.exit_code')
    expect(manifest).toContain('exec sleep 120')
    expect(manifest).toContain('defaultMode: 493')
  })

  it('applies the manifest, waits for the exit marker, copies /work back and deletes its objects', async () => {
    const exec = vi.fn<K8sExec>().mockImplementation(async (_cmd, args) => {
      const line = callsFor(args)
      if (line.includes(' apply -f ')) return ok('job.batch/ps-job-test created\n')
      if (line.includes(' get pods -l ')) return ok('ps-job-test-pod\n')
      if (line.includes(' get pod ps-job-test-pod ')) return ok('Running')
      if (line.includes(' exec ps-job-test-pod -- test -f /work/.exit_code')) return ok('')
      if (line.includes(' exec ps-job-test-pod -- cat /work/.exit_code')) return ok('0\n')
      if (line.includes(' logs ps-job-test-pod')) return ok('hello from pod\n')
      if (line.includes('cp ps-test/ps-job-test-pod:/work ')) return ok('')
      if (line.includes(' delete job ') || line.includes(' delete configmap ')) return ok('')
      return failed(`unexpected kubectl call: ${line}`)
    })

    const outcome = await runKubernetesJob(
      target,
      {
        command: 'echo hello',
        jobName: 'ps-job-test',
        artifactDir: '/tmp/ps-k8s-test-artifacts',
        timeoutMs: 5000
      },
      exec
    )

    expect(outcome).toEqual({
      ok: true,
      value: {
        jobName: 'ps-job-test',
        podName: 'ps-job-test-pod',
        exitCode: 0,
        logs: 'hello from pod\n',
        artifactDir: '/tmp/ps-k8s-test-artifacts'
      }
    })
    expect(exec.mock.calls.some(([, args]) => callsFor(args).includes('kill'))).toBe(false)
    expect(
      exec.mock.calls.some(
        ([, args]) =>
          callsFor(args) === '--namespace=ps-test delete job ps-job-test --ignore-not-found'
      )
    ).toBe(true)
    expect(
      exec.mock.calls.some(
        ([, args]) =>
          callsFor(args) ===
          '--namespace=ps-test delete configmap ps-job-test-script --ignore-not-found'
      )
    ).toBe(true)
  })

  it('returns the script exit code from the marker instead of treating it as a transport failure', async () => {
    const exec = vi.fn<K8sExec>().mockImplementation(async (_cmd, args) => {
      const line = callsFor(args)
      if (line.includes(' apply -f ')) return ok('created')
      if (line.includes(' get pods -l ')) return ok('ps-job-test-pod')
      if (line.includes(' get pod ')) return ok('Running')
      if (line.includes(' -- test -f ')) return ok('')
      if (line.includes(' -- cat /work/.exit_code')) return ok('7\n')
      if (line.includes(' logs ')) return ok('boom\n')
      if (line.includes(' cp ')) return ok('')
      return ok('')
    })

    const outcome = await runKubernetesJob(
      target,
      {
        command: 'exit 7',
        jobName: 'ps-job-test',
        artifactDir: '/tmp/ps-k8s-test-artifacts',
        timeoutMs: 5000
      },
      exec
    )

    expect(outcome).toMatchObject({ ok: true, value: { exitCode: 7, logs: 'boom\n' } })
  })

  it('names an unreachable cluster on apply without waiting for the job timeout', async () => {
    const exec = vi
      .fn<K8sExec>()
      .mockResolvedValue(failed('The connection to the server 127.0.0.1:6443 was refused'))

    const outcome = await runKubernetesJob(
      target,
      {
        command: 'echo hi',
        jobName: 'ps-job-test',
        artifactDir: '/tmp/ps-k8s-test-artifacts',
        timeoutMs: 60_000
      },
      exec
    )

    expect(outcome).toMatchObject({ ok: false, reason: 'unreachable' })
    expect(
      exec.mock.calls.filter(([, args]) => callsFor(args).includes(' apply -f '))
    ).toHaveLength(1)
  })

  it('reports a Failed pod as job-failed and still deletes the Job', async () => {
    const exec = vi.fn<K8sExec>().mockImplementation(async (_cmd, args) => {
      const line = callsFor(args)
      if (line.includes(' apply -f ')) return ok('created')
      if (line.includes(' get pods -l ')) return ok('ps-job-test-pod')
      if (line.includes(' get pod ps-job-test-pod ')) return ok('Failed')
      if (line.includes(' logs ')) return ok('ImagePullBackOff\n')
      return ok('')
    })

    const outcome = await runKubernetesJob(
      target,
      {
        command: 'echo hi',
        jobName: 'ps-job-test',
        artifactDir: '/tmp/ps-k8s-test-artifacts',
        timeoutMs: 5000
      },
      exec
    )

    expect(outcome).toMatchObject({ ok: false, reason: 'job-failed' })
    expect(
      exec.mock.calls.some(([, args]) => callsFor(args).includes(' delete job ps-job-test'))
    ).toBe(true)
  })

  it('classifies auth, unreachable, not-found and timeout apart', () => {
    expect(classifyK8sFailure(failed('Error from server (Forbidden): forbidden'))).toBe('auth')
    expect(classifyK8sFailure(failed('Unable to connect to the server: dial tcp'))).toBe(
      'unreachable'
    )
    expect(
      classifyK8sFailure(failed('Error from server (NotFound): namespaces "x" not found'))
    ).toBe('not-found')
    expect(classifyK8sFailure({ exitCode: null, stdout: '', stderr: 'timed out' })).toBe('timeout')
  })
})
