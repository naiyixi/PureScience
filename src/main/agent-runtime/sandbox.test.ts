import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildSeatbeltProfile,
  createSandboxedShellRunner,
  planSandbox,
  type SandboxOptions
} from './sandbox'

// What the fence owes the caller:
//  * a profile that names what it allows instead of allowing by default;
//  * network off unless asked for — a command approved to edit files has no reason to reach the internet;
//  * on a platform with no fence, a description that says "no fence" rather than a comforting silence;
//  * on macOS, a real check that a write inside the workdir lands and a write to $HOME does not.

const options = (overrides: Partial<SandboxOptions> = {}): SandboxOptions => ({
  workdir: '/tmp/ps-work',
  platform: 'darwin',
  ...overrides
})

describe('seatbelt profile', () => {
  it('denies by default and names the workdir as the writable root', () => {
    const profile = buildSeatbeltProfile(options())

    expect(profile.startsWith('(version 1)\n(deny default)')).toBe(true)
    expect(profile).toContain('(allow file-write* (subpath "/tmp/ps-work")')
    expect(profile).toContain('(allow file-read*)')
    // Temp dirs are allowed because `mktemp` failing inside the fence reads as a broken sandbox.
    expect(profile).toContain('/private/var/folders')
  })

  it('leaves network closed unless the caller opened it', () => {
    expect(buildSeatbeltProfile(options())).not.toContain('(allow network*)')
    expect(buildSeatbeltProfile(options({ allowNetwork: true }))).toContain('(allow network*)')
  })

  it('adds extra writable paths only when they are passed in', () => {
    const profile = buildSeatbeltProfile(options({ writablePaths: ['/tmp/ps-cache'] }))
    expect(profile).toContain('(subpath "/tmp/ps-cache")')
  })
})

describe('planSandbox', () => {
  it('uses sandbox-exec on macOS and says the network is denied', () => {
    const plan = planSandbox(options())
    expect(plan.kind).toBe('seatbelt')
    expect(plan.file).toBe('sandbox-exec')
    expect(plan.description).toContain('network denied')
    expect(plan.args?.[0]).toBe('-p')
  })

  it('uses bubblewrap on Linux and shares the network only when asked', () => {
    const fenced = planSandbox(options({ platform: 'linux' }))
    expect(fenced.kind).toBe('bubblewrap')
    expect(fenced.file).toBe('bwrap')
    expect(fenced.args).not.toContain('--share-net')
    expect(planSandbox(options({ platform: 'linux', allowNetwork: true })).args).toContain(
      '--share-net'
    )
  })

  it('admits there is no fence on Windows, and still gives the command a real shell', () => {
    const plan = planSandbox(
      options({ platform: 'win32', windowsComspec: 'C:\\Windows\\System32\\cmd.exe' })
    )
    expect(plan.kind).toBe('none')
    expect(plan.description).toContain('no process sandbox on win32')
    expect(plan.description).toContain('cmd.exe')
    // No fence binary, but the shell is named: spawning `/bin/sh` there returned exit 127 for every command.
    expect(plan.file).toBeUndefined()
    expect(plan.shell).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c'],
      verbatim: true
    })
  })

  it('keeps the Windows shell when the fence is switched off', () => {
    const plan = planSandbox(
      options({ platform: 'win32', windowsComspec: 'cmd.exe', disabled: true })
    )
    expect(plan.description).toContain('sandbox disabled')
    expect(plan.shell?.file).toBe('cmd.exe')
  })

  it('defaults the Windows shell to the machine own ComSpec', () => {
    const plan = planSandbox(options({ platform: 'win32', windowsComspec: undefined }))
    expect(plan.shell?.file).toBe(process.env.ComSpec ?? 'cmd.exe')
  })

  it('leaves the POSIX default in place off Windows', () => {
    expect(planSandbox(options()).shell).toBeUndefined()
  })
})

describe.skipIf(process.platform !== 'darwin')('seatbelt, for real', () => {
  let workdir = ''

  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'ps-sandbox-test-'))
  })

  afterEach(async () => {
    await rm(workdir, { recursive: true, force: true })
  })

  it('lets a command write inside the workdir', async () => {
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 30_000 })
    const inside = join(workdir, 'inside.txt')

    const result = await runner(`echo ok > ${JSON.stringify(inside)}`, { cwd: workdir })

    expect(result.exitCode).toBe(0)
    expect((await readFile(inside, 'utf8')).trim()).toBe('ok')
  })

  it('stops a command writing into the home directory', async () => {
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 30_000 })
    const escape = join(homedir(), `ps-sandbox-escape-${process.pid}-${Date.now()}.txt`)
    await rm(escape, { force: true })

    const result = await runner(`echo nope > ${JSON.stringify(escape)}`, { cwd: workdir })

    expect(result.exitCode).not.toBe(0)
    await expect(readFile(escape, 'utf8')).rejects.toThrow()
  })

  it('still runs node inside the fence', async () => {
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 60_000 })

    const result = await runner('node -e "console.log(process.cwd())"', { cwd: workdir })

    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim().length).toBeGreaterThan(0)
  })

  it('reports a timeout as a timeout', async () => {
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 1_000 })

    const result = await runner('sleep 5', { cwd: workdir })

    expect(result.timedOut).toBe(true)
    expect(result.exitCode).toBe(124)
  })
})

// The wiring test runs on POSIX only: its probe is a `#!/bin/sh` script, and Windows cannot exec that
// (`spawn EFTYPE`). What it proves — the command reaching the planned shell with that shell's own argument
// shape — is proven on Windows by the real `cmd.exe` cases below instead.
describe.skipIf(process.platform === 'win32')('the runner runs what the plan chose', () => {
  let workdir = ''

  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'ps-sandbox-wire-'))
  })

  afterEach(async () => {
    await rm(workdir, { recursive: true, force: true })
  })

  it('passes the command to the planned shell, in that shell own argument shape', async () => {
    const probe = join(workdir, 'probe-shell.sh')
    await writeFile(
      probe,
      '#!/bin/sh\nprintf "argc=%s flag1=%s flag2=%s flag3=%s command=%s\\n" "$#" "$1" "$2" "$3" "$4"\n',
      {
        encoding: 'utf8',
        mode: 0o755
      }
    )

    const runner = createSandboxedShellRunner({
      workdir,
      timeoutMs: 30_000,
      platform: 'win32',
      windowsComspec: probe
    })
    const result = await runner('echo hi', { cwd: workdir })

    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe('argc=4 flag1=/d flag2=/s flag3=/c command=echo hi')
  })
})

// The Windows lane. These run on the Windows runner only — which is exactly where the old code returned
// exit 127 for every command, and where a passing unit test is the first real reading.
describe.skipIf(process.platform !== 'win32')('cmd.exe, for real', () => {
  let workdir = ''

  beforeEach(async () => {
    workdir = await mkdtemp(join(tmpdir(), 'ps-sandbox-win-'))
  })

  afterEach(async () => {
    await rm(workdir, { recursive: true, force: true })
  })

  it('runs a command through the Windows shell', async () => {
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 30_000 })

    const result = await runner('echo hello-windows', { cwd: workdir })

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('hello-windows')
  })

  it('reports a non-zero exit as the command exit, not as a missing shell', async () => {
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 30_000 })

    const result = await runner('exit /b 3', { cwd: workdir })

    expect(result.exitCode).toBe(3)
    expect(result.exitCode).not.toBe(127)
  })

  it('counts a file bytes with a cmd builtin — the reading the certification turn asserts', async () => {
    await writeFile(
      join(workdir, 'agent-note.csv'),
      'condition,value\ncontrol,1\ntreated,3\n',
      'utf8'
    )
    const runner = createSandboxedShellRunner({ workdir, timeoutMs: 30_000 })

    const result = await runner('for %I in (agent-note.csv) do @echo %~zI', { cwd: workdir })

    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe('36')
  })
})
