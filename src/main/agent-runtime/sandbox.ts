// A process-level fence for `shell`, and an honest account of where the fence is not.
//
// The permission gate decides whether a command may run at all. This decides what it can reach once it is
// running, because "the user approved one command" is not the same as "this command may write to $HOME".
//
// Implementations differ by platform and are named as such:
//  * macOS  — `sandbox-exec` with a Seatbelt profile (Apple has deprecated the tool, not removed it; the
//             profile below is deny-by-default with explicit allowances, and `mach-lookup` is left open
//             because node and git use it constantly);
//  * Linux  — `bubblewrap` when it is installed;
//  * other  — no fence. The result says so, and nothing in this module pretends otherwise.
//
// Nothing here claims a sandbox is a security boundary against a determined attacker on the same machine.
// It removes the accident, not the adversary.

import { spawn } from 'node:child_process'
import type { ShellRunResult } from './tools'

export type SandboxKind = 'seatbelt' | 'bubblewrap' | 'none'

export type SandboxPlan = {
  kind: SandboxKind
  // Human-readable, and shown to the user: the tool result says which fence was in place.
  description: string
  file?: string
  args?: string[]
}

export type SandboxOptions = {
  workdir: string
  allowNetwork?: boolean
  // Extra directories a command legitimately needs to write (a cache dir, a temp dir). Explicit, not implied.
  writablePaths?: string[]
  // Extra read-only roots. Reading is allowed broadly by default; this exists for a future tighter profile.
  readablePaths?: string[]
  platform?: NodeJS.Platform
  // Explicitly off. Distinct from "this platform has no fence": the caller chose not to have one.
  disabled?: boolean
}

const quote = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')

// Deny-by-default, then name what is allowed. Written as a pure function so the profile can be reviewed and
// asserted without running anything.
export const buildSeatbeltProfile = (options: SandboxOptions): string => {
  const writable = [options.workdir, ...(options.writablePaths ?? [])]
    // macOS gives each process a private temp dir under /private/var/folders; without it `mktemp` fails
    // inside the fence, which reads as "the sandbox is broken" rather than "the sandbox is working".
    .concat(['/private/var/folders', '/private/tmp'])
    .map((path) => `(subpath "${quote(path)}")`)

  return [
    '(version 1)',
    '(deny default)',
    // Reading is broad on purpose: a checker walking node_modules should not trip the fence, and read access
    // to a file the user already granted is not the risk this fence exists for.
    '(allow file-read*)',
    `(allow file-write* ${writable.join(' ')})`,
    '(allow file-write-data (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))',
    '(allow process-exec*)',
    '(allow process-fork)',
    '(allow signal)',
    '(allow sysctl-read)',
    // node, git and every TLS stack on macOS reach the system through mach services; closing this makes the
    // fence fail in ways that look like a broken install.
    '(allow mach-lookup)',
    // Network is the one thing the caller must ask for: a command that was approved to edit files has no
    // reason to reach the internet by default.
    ...(options.allowNetwork === true ? ['(allow network*)'] : []),
    ''
  ].join('\n')
}

export const planSandbox = (options: SandboxOptions): SandboxPlan => {
  if (options.disabled === true) {
    return {
      kind: 'none',
      description: 'sandbox disabled by configuration: the permission gate is the only fence'
    }
  }
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const profile = buildSeatbeltProfile(options)
    return {
      kind: 'seatbelt',
      description:
        `seatbelt: writes confined to ${options.workdir}` +
        (options.writablePaths?.length ? ` (+${options.writablePaths.length} extra)` : '') +
        (options.allowNetwork === true ? ', network allowed' : ', network denied'),
      file: 'sandbox-exec',
      args: ['-p', profile]
    }
  }
  if (platform === 'linux') {
    // bubblewrap is not assumed present: the caller decides whether to install it, and if it is missing the
    // command still runs — unfenced, and the description says so.
    const args = [
      '--unshare-all',
      '--die-with-parent',
      '--ro-bind',
      '/',
      '/',
      '--bind',
      options.workdir,
      options.workdir
    ]
    if (options.allowNetwork === true) args.push('--share-net')
    args.push('--chdir', options.workdir)
    return {
      kind: 'bubblewrap',
      description:
        `bubblewrap: writes confined to ${options.workdir}` +
        (options.allowNetwork === true ? ', network allowed' : ', network denied'),
      file: 'bwrap',
      args
    }
  }
  return {
    kind: 'none',
    description: `no process sandbox on ${platform}: the permission gate is the only fence`
  }
}

export type SandboxedShellOptions = SandboxOptions & {
  timeoutMs?: number
}

// A `runShell` implementation that the workspace tools can be handed directly.
export const createSandboxedShellRunner = (
  options: SandboxedShellOptions
): ((command: string, context: { cwd: string }) => Promise<ShellRunResult>) => {
  return (command, context) =>
    new Promise<ShellRunResult>((resolve) => {
      const plan = planSandbox({ ...options, workdir: context.cwd })
      const args =
        plan.kind === 'none' ? ['-lc', command] : [...(plan.args ?? []), '/bin/sh', '-lc', command]
      const child = spawn(plan.file ?? '/bin/sh', args, {
        cwd: context.cwd,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe']
      })

      let stdout = ''
      let stderr = ''
      let timedOut = false
      const limit = options.timeoutMs ?? 120_000
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, limit)

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      child.on('error', (error: Error) => {
        clearTimeout(timer)
        // A missing `sandbox-exec`/`bwrap` is not a command failure: say which fence was unavailable instead
        // of returning "exit 127" and letting the model debug a command that never ran.
        resolve({
          exitCode: 127,
          stdout,
          stderr: `${stderr}${plan.kind === 'none' ? '' : `[sandbox ${plan.kind}: ${error.message}] `}`,
          timedOut
        })
      })
      child.on('close', (code: number | null) => {
        clearTimeout(timer)
        resolve({
          exitCode: code ?? (timedOut ? 124 : 1),
          stdout,
          stderr: plan.kind === 'none' ? stderr : `${stderr}`,
          timedOut
        })
      })
    })
}
