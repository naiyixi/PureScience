import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { AgentRuntimeError } from './errors'
import type { ToolOutput, ToolSpec } from './tool-registry'

// The seven tools the runtime can be handed on day one.
//
// Two rules that the external adapters do not enforce and that this file does:
//  * Every path is resolved inside one workspace root. `../`, absolute paths, and symlinks that point out
//    of the root are refused by name — a tool that can read anywhere makes every folder grant decorative.
//  * Every output has a cap, and a truncated result says it was truncated. Silent truncation teaches the
//    model that a file ends where the cap fell.

export type FsLike = {
  readFile(path: string): Promise<string>
  writeFile(path: string, contents: string): Promise<void>
  readdir(path: string): Promise<Array<{ name: string; isDirectory: boolean; size: number }>>
  stat(path: string): Promise<{ isDirectory: boolean; size: number }>
  mkdir(path: string): Promise<void>
  realpath(path: string): Promise<string>
}

export type ShellRunResult = {
  exitCode: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export type WorkspaceToolOptions = {
  root: string
  fs: FsLike
  // Injected so a shell call is never a hidden `child_process` in this file: the caller owns the policy
  // (timeout, cwd, environment) and the tests own the behaviour.
  runShell?: (command: string, context: { cwd: string }) => Promise<ShellRunResult>
  search?: (query: { pattern: string; path: string }) => Promise<string>
  maxOutputBytes?: number
}

const DEFAULT_MAX_OUTPUT_BYTES = 24_000

const truncate = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit)}\n…[truncated: showing ${limit} of ${text.length} characters]`

// Resolves a caller-supplied path against the root and refuses anything that leaves it. Both the lexical
// check (before touching the disk) and the realpath check (after, when the target exists) are needed: the
// first stops `../`, the second stops a symlink inside the workspace that points outside it.
const resolveInsideRoot = async (
  fs: FsLike,
  root: string,
  requested: string
): Promise<{ absolute: string; relativePath: string }> => {
  if (isAbsolute(requested)) {
    throw new AgentRuntimeError('tool', `path "${requested}" is absolute`, {
      detail: 'tools address files relative to the workspace root'
    })
  }
  const rootAbsolute = resolve(root)
  const candidate = resolve(rootAbsolute, requested)
  const inside = candidate === rootAbsolute || candidate.startsWith(rootAbsolute + sep)
  if (!inside) {
    throw new AgentRuntimeError('tool', `path "${requested}" leaves the workspace`, {
      detail: `resolved to ${candidate}, outside ${rootAbsolute}`
    })
  }

  let existingRealPath: string | undefined
  try {
    existingRealPath = await fs.realpath(candidate)
  } catch {
    existingRealPath = undefined
  }
  if (existingRealPath !== undefined) {
    const rootRealPath = await fs.realpath(rootAbsolute).catch(() => rootAbsolute)
    const stillInside =
      existingRealPath === rootRealPath || existingRealPath.startsWith(rootRealPath + sep)
    if (!stillInside) {
      throw new AgentRuntimeError('tool', `path "${requested}" is a link out of the workspace`, {
        detail: `${existingRealPath} is not under ${rootRealPath}`
      })
    }
  }

  return { absolute: candidate, relativePath: relative(rootAbsolute, candidate) || '.' }
}

const requireString = (arguments_: Record<string, unknown>, key: string): string => {
  const value = arguments_[key]
  if (typeof value !== 'string' || value.length === 0) {
    throw new AgentRuntimeError('tool', `argument "${key}" must be a non-empty string`, {
      detail: `received ${typeof value}`
    })
  }
  return value
}

export const createWorkspaceTools = (options: WorkspaceToolOptions): ToolSpec[] => {
  const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const rootAbsolute = resolve(options.root)

  const read: ToolSpec = {
    name: 'read',
    description: 'Read a UTF-8 text file from the workspace',
    requiredArguments: ['path'],
    run: async (arguments_): Promise<ToolOutput> => {
      const requested = requireString(arguments_, 'path')
      const { absolute, relativePath } = await resolveInsideRoot(
        options.fs,
        rootAbsolute,
        requested
      )
      const stat = await options.fs.stat(absolute)
      if (stat.isDirectory) {
        throw new AgentRuntimeError('tool', `"${relativePath}" is a directory`, {
          detail: 'use the list tool for directories'
        })
      }
      const text = await options.fs.readFile(absolute)
      return {
        text: truncate(text, limit),
        meta: { path: relativePath, bytes: Buffer.byteLength(text), truncated: text.length > limit }
      }
    }
  }

  const write: ToolSpec = {
    name: 'write',
    description: 'Write a UTF-8 text file inside the workspace, creating parent directories',
    requiredArguments: ['path', 'content'],
    run: async (arguments_): Promise<ToolOutput> => {
      const requested = requireString(arguments_, 'path')
      const content = typeof arguments_.content === 'string' ? arguments_.content : undefined
      if (content === undefined) {
        throw new AgentRuntimeError('tool', 'argument "content" must be a string', {
          detail: `received ${typeof arguments_.content}`
        })
      }
      const { absolute, relativePath } = await resolveInsideRoot(
        options.fs,
        rootAbsolute,
        requested
      )
      const parent = absolute.slice(0, Math.max(absolute.lastIndexOf(sep), 1))
      await options.fs.mkdir(parent)
      await options.fs.writeFile(absolute, content)
      return { text: `wrote ${Buffer.byteLength(content)} bytes to ${relativePath}` }
    }
  }

  const edit: ToolSpec = {
    name: 'edit',
    description: 'Replace one exact occurrence of a string in a workspace file',
    requiredArguments: ['path', 'oldText', 'newText'],
    run: async (arguments_): Promise<ToolOutput> => {
      const requested = requireString(arguments_, 'path')
      const oldText = requireString(arguments_, 'oldText')
      const newText = typeof arguments_.newText === 'string' ? arguments_.newText : undefined
      if (newText === undefined) {
        throw new AgentRuntimeError('tool', 'argument "newText" must be a string', {
          detail: `received ${typeof arguments_.newText}`
        })
      }
      const { absolute, relativePath } = await resolveInsideRoot(
        options.fs,
        rootAbsolute,
        requested
      )
      const before = await options.fs.readFile(absolute)
      const first = before.indexOf(oldText)
      if (first < 0) {
        throw new AgentRuntimeError(
          'tool',
          `"${relativePath}" does not contain the text to replace`,
          {
            detail: `${oldText.slice(0, 80)} was not found`
          }
        )
      }
      if (before.indexOf(oldText, first + oldText.length) >= 0) {
        // Editing the wrong occurrence is worse than not editing: ask for a longer context instead.
        throw new AgentRuntimeError(
          'tool',
          `the text to replace appears more than once in "${relativePath}"`,
          {
            detail: 'include more surrounding context so the edit is unambiguous'
          }
        )
      }
      const after = before.slice(0, first) + newText + before.slice(first + oldText.length)
      await options.fs.writeFile(absolute, after)
      return { text: `edited ${relativePath}` }
    }
  }

  const list: ToolSpec = {
    name: 'list',
    description: 'List a directory in the workspace',
    run: async (arguments_): Promise<ToolOutput> => {
      const requested =
        typeof arguments_.path === 'string' && arguments_.path.length > 0 ? arguments_.path : '.'
      const { absolute, relativePath } = await resolveInsideRoot(
        options.fs,
        rootAbsolute,
        requested
      )
      const entries = await options.fs.readdir(absolute)
      const sorted = [...entries].sort(
        (a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)
      )
      const lines = sorted.map((entry) =>
        entry.isDirectory ? `${entry.name}/` : `${entry.name}\t${entry.size}`
      )
      return {
        text: truncate(lines.join('\n') || '(empty directory)', limit),
        meta: { path: relativePath, entries: entries.length }
      }
    }
  }

  const search: ToolSpec = {
    name: 'search',
    description: 'Search workspace file contents for a pattern',
    requiredArguments: ['pattern'],
    run: async (arguments_): Promise<ToolOutput> => {
      const pattern = requireString(arguments_, 'pattern')
      const requested =
        typeof arguments_.path === 'string' && arguments_.path.length > 0 ? arguments_.path : '.'
      const { absolute, relativePath } = await resolveInsideRoot(
        options.fs,
        rootAbsolute,
        requested
      )
      if (!options.search) {
        throw new AgentRuntimeError('tool', 'search is not available in this run', {
          detail: 'no search backend was wired; use read or list instead'
        })
      }
      const result = await options.search({ pattern, path: absolute })
      return {
        text: truncate(result || `no matches for "${pattern}"`, limit),
        meta: { path: relativePath, pattern }
      }
    }
  }

  const shell: ToolSpec = {
    name: 'shell',
    description: 'Run a shell command in the workspace root',
    requiredArguments: ['command'],
    run: async (arguments_): Promise<ToolOutput> => {
      const command = requireString(arguments_, 'command')
      if (!options.runShell) {
        throw new AgentRuntimeError('tool', 'shell is not available in this run', {
          detail: 'no shell backend was wired'
        })
      }
      const result = await options.runShell(command, { cwd: rootAbsolute })
      const parts = [`exit ${result.exitCode}`]
      if (result.timedOut) parts.push('[timed out]')
      if (result.stdout.trim().length > 0) parts.push(`stdout:\n${result.stdout.trim()}`)
      if (result.stderr.trim().length > 0) parts.push(`stderr:\n${result.stderr.trim()}`)
      const text = truncate(parts.join('\n'), limit)
      if (result.exitCode !== 0) {
        // A non-zero exit is a *result*, not an exception: the model has to see the failure to react to it.
        return { text, meta: { exitCode: result.exitCode, timedOut: result.timedOut } }
      }
      return { text, meta: { exitCode: 0, timedOut: result.timedOut } }
    }
  }

  return [read, write, edit, list, search, shell]
}

export const workspaceJoin = (root: string, relativePath: string): string =>
  join(root, relativePath)
