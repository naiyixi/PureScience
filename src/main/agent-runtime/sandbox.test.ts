import { mkdtemp, readFile, rm } from 'node:fs/promises'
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

  it('admits there is no fence on a platform that has none', () => {
    const plan = planSandbox(options({ platform: 'win32' }))
    expect(plan.kind).toBe('none')
    expect(plan.description).toContain('no process sandbox on win32')
    expect(plan.file).toBeUndefined()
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
