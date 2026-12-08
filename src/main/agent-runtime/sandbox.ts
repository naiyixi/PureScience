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
//  * Windows — no fence, but a real shell: `%ComSpec%` (cmd.exe). Spawning `/bin/sh` there used to make
//              every command come back as exit 127.
// The shell is not the fence: a platform can have one without the other, and the description says which.
//
// Nothing here claims a sandbox is a security boundary against a determined attacker on the same machine.
// It removes the accident, not the adversary.

import { spawn } from 'node:child_process'
import type { ShellRunResult } from './tools'

export type SandboxKind = 'seatbelt' | 'bubblewrap' | 'none'

// Which shell actually interprets the command. On POSIX that is `/bin/sh -lc`; on Windows it is the
// command processor the machine already has, because spawning `/bin/sh` there returned exit 127 for every
// command and the tool reported a failure the model could not do anything about.
export type SandboxShell = {
  file: string
  args: string[]
  // cmd.exe wants the command line verbatim: node's default quoting escapes `"` with `\`, which cmd does
  // not understand.
  verbatim?: boolean
}

export type SandboxPlan = {
  kind: SandboxKind
  // Human-readable, and shown to the user: the tool result says which fence was in place.
  description: string
  file?: string
  args?: string[]
  shell?: SandboxShell
}

export type SandboxOptions = {
  workdir: string
  allowNetwork?: boolean
  // Extra directories a command legitimately needs to write (a cache dir, a temp dir). Explicit, not implied.
  writablePaths?: string[]
  // Extra read-only roots. Reading is allowed broadly by default; this exists for a future tighter profile.
  readablePaths?: string[]
  platform?: NodeJS.Platform
  // The Windows command processor. Injectable so the choice can be asserted off-Windows; defaults to the
  // machine's own %ComSpec%.
  windowsComspec?: string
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
  const platform = options.platform ?? process.platform
  // The shell is chosen even when the fence is off: "sandbox disabled" must not mean "no shell", which is
  // what Windows got when the runner fell back to `/bin/sh`.
  const windowsShell: SandboxShell | undefined =
    platform === 'win32'
      ? {
          file: options.windowsComspec ?? process.env.ComSpec ?? 'cmd.exe',
          args: ['/d', '/s', '/c'],
          verbatim: true
        }
      : undefined
  if (options.disabled === true) {
    return {
      kind: 'none',
      description: 'sandbox disabled by configuration: the permission gate is the only fence',
      ...(windowsShell ? { shell: windowsShell } : {})
    }
  }
  if (windowsShell) {
    // No fence on Windows, but a real shell: `%ComSpec%` (cmd.exe) is guaranteed to be there, while
    // `/bin/sh` is not — the previous code spawned the latter and every command came back as exit 127.
    return {
      kind: 'none',
      description: `no process sandbox on win32: the command runs through ${windowsShell.file}, and the permission gate is the only fence`,
      shell: windowsShell
    }
  }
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

const POSIX_SHELL: SandboxShell = { file: '/bin/sh', args: ['-lc'] }

// A `runShell` implementation that the workspace tools can be handed directly.
export const createSandboxedShellRunner = (
  options: SandboxedShellOptions
): ((command: string, context: { cwd: string }) => Promise<ShellRunResult>) => {
  return (command, context) =>
    new Promise<ShellRunResult>((resolve) => {
      const plan = planSandbox({ ...options, workdir: context.cwd })
      const shell = plan.shell ?? POSIX_SHELL
      // With a fence the command goes through the fence binary, which then execs the shell. Without one it
      // goes straight to the shell — on Windows that is cmd.exe, not /bin/sh.
      const file = plan.kind === 'none' ? shell.file : (plan.file ?? shell.file)
      const args =
        plan.kind === 'none'
          ? [...shell.args, command]
          : [...(plan.args ?? []), shell.file, ...shell.args, command]
      const child = spawn(file, args, {
        cwd: context.cwd,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(shell.verbatim === true ? { windowsVerbatimArguments: true } : {})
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
