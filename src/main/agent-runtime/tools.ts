import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CheckpointEntry, CheckpointStore } from './checkpoints'
import { formatDiagnostics, parseDiagnostics } from './diagnostics'
import { AgentRuntimeError } from './errors'
import type { ToolOutput, ToolSpec } from './tool-registry'
import { VERIFY_DECLARATION_PATH } from './workspace-verify'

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
  // Optional: an undo that has to restore "this file did not exist" needs a delete. Without it the undo
  // refuses and says so rather than writing an empty file over a name.
  rm?(path: string): Promise<void>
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
  // When wired, every write and edit records what the file was before it changed, so `undo` can put it back.
  checkpoints?: CheckpointStore
  // The workspace's own check command (typecheck, lint, tests). Deliberately not defaulted: a tool that
  // guesses how to check a project is a tool that reports "all clear" for a project it never ran.
  verifyCommand?: string
  // Why a declaration the workspace does carry cannot be used (bad JSON, empty command). Separate from
  // `verifyCommand` so the refusal can say "the declaration is broken" rather than "nothing is declared".
  verifyCommandProblem?: string
  // Generates an image and stores it as an artifact of the current run. Wired by the composition root
  // (which owns the provider target and the artifact writer); the tool exists ONLY when this is
  // provided — a tool that can never succeed is worse than a missing one, because the model will keep
  // trying it.
  generateImage?: (arguments_: Record<string, unknown>) => Promise<GeneratedImages>
  // The web-fetch seam, wired by the composition root: it owns the network stack (Electron's Chromium
  // net, which honours the user's proxy) and the egress policy. Absent ⇒ no `fetch` tool is registered:
  // a hidden network call here would bypass both the proxy and the allowlist.
  fetchUrl?: (url: string, context: { cwd: string }) => Promise<FetchResult>
  // The Session Plan seam. The composition root owns the Plan service — it knows which session and which
  // artifact turn the plan belongs to, and it owns the approval the user clicks. This module only names
  // what a tool may ask for. Absent ⇒ no plan tools are registered: a plan nobody can approve is worse
  // than no plan tool at all, because the model would keep proposing one.
  plan?: PlanToolSeam
  // Which shell the wired backend actually runs. Named in the tool description because the model writes the
  // command: on Windows `rm -rf` is not a command, and pretending otherwise costs a turn and a wrong answer.
  shellLabel?: string
}

// What a generated image call hands back: the artifacts it created, never the pixels — the file is
// already an artifact of the run and the window renders it.
export type GeneratedImages = {
  images: Array<{ artifact_id: string; filename: string; mime_type: string }>
  model?: string
  revised_prompt?: string
}

// What a web fetch hands back: the response's facts plus its readable text. The raw body never reaches
// this type — an HTML page is reduced to text by the fetcher, because markup costs context and teaches
// the model nothing about the page.
export type FetchResult = {
  url: string
  status: number
  contentType: string
  bytes: number
  text: string
}

// What one plan call results in, as the model reads it. The service speaks documents and projections; a
// tool result is one sentence plus the decision, so the model never has to parse the projection.
export type PlanToolOutcome = {
  text: string
  // The approval state the Plan is in when the call returns. `pending` only happens when the call could
  // not park an approval (no live turn) — the tool says so rather than pretending a decision was made.
  approval: 'approved' | 'rejected' | 'pending'
}

export type PlanStepStatus = 'in_progress' | 'completed' | 'blocked' | 'skipped'

export type PlanToolSeam = {
  // Blocks until the user approves, rejects, or replies with feedback; the plan service owns that wait.
  propose(content: Record<string, unknown>): Promise<PlanToolOutcome>
  // The decision a human's reply licenses. The plan service refuses this when nobody has spoken, so the
  // tool cannot approve a plan on its own.
  decide(decision: 'approved' | 'rejected'): Promise<PlanToolOutcome>
  updateStep(input: {
    title: string
    status: PlanStepStatus
    notes?: string
  }): Promise<PlanToolOutcome>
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

// Absent is not the same as empty: a missing `notes` keeps the field out of the record, and an empty one is
// treated as absent by the caller. Anything that is neither a string nor absent is a refusal, not a guess.
const optionalString = (arguments_: Record<string, unknown>, key: string): string | undefined => {
  const value = arguments_[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new AgentRuntimeError('tool', `argument "${key}" must be a string when present`, {
      detail: `received ${typeof value}`
    })
  }
  return value
}

// Whitespace drift is the commonest reason a model-supplied edit does not apply: the words are right, the
// indentation or the trailing spaces are not. Exact match is tried first and wins. Only when it finds
// nothing do we compare line by line with leading indentation flattened, require exactly one candidate,
// re-indent the replacement to the block we matched, and say so in the result. A tolerant edit that reports
// itself as exact is how a file quietly loses its formatting.
const commonIndent = (lines: string[]): string => {
  const indents = lines
    .filter((line) => line.trim() !== '')
    .map((line) => /^[ \t]*/.exec(line)?.[0] ?? '')
  if (indents.length === 0) return ''
  return indents.reduce((shared, next) => {
    let index = 0
    while (index < shared.length && index < next.length && shared[index] === next[index]) index += 1
    return shared.slice(0, index)
  })
}

type NormalizedMatch = {
  start: number
  end: number
  firstLine: number
  lastLine: number
  indent: string
  step: number
}

const findNormalizedMatch = (source: string, needle: string): NormalizedMatch[] => {
  const sourceLines = source.split('\n')
  const needleLines = needle.split('\n')
  while (needleLines.length > 0 && needleLines[0].trim() === '') needleLines.shift()
  while (needleLines.length > 0 && needleLines[needleLines.length - 1].trim() === '')
    needleLines.pop()
  if (!needleLines.some((line) => line.trim() !== '')) return []

  // Indentation is compared as a shape, not as a width: models write two spaces where the file uses four,
  // and a uniform-width assumption still fails there. Blank lines must answer blank lines.
  const needleCore = needleLines.map((line) => line.trim())
  const offsets: number[] = []
  let offset = 0
  for (const line of sourceLines) {
    offsets.push(offset)
    offset += line.length + 1
  }

  const matches: NormalizedMatch[] = []
  for (let index = 0; index + needleLines.length <= sourceLines.length; index += 1) {
    const window = sourceLines.slice(index, index + needleLines.length)
    const indent = commonIndent(window)
    const same = window.every((line, position) => {
      const flattened = line.trim()
      const expected = needleCore[position]
      return expected === '' ? flattened === '' : flattened === expected
    })
    if (!same) continue
    matches.push({
      start: offsets[index],
      end: offsets[index + needleLines.length - 1] + window[window.length - 1].length,
      firstLine: index + 1,
      lastLine: index + needleLines.length,
      indent,
      step: indentStep(window, indent, 2)
    })
  }
  return matches
}

const indentWidth = (line: string): number => /^[ \t]*/.exec(line)?.[0].length ?? 0

// The smallest positive indentation step in a block: 4 for a file indented in fours, 2 for one in twos.
// `fallback` is used when the block has no nesting at all (every line at the same depth).
const indentStep = (lines: string[], base: string, fallback: number): number => {
  const steps = lines
    .filter((line) => line.trim() !== '')
    .map((line) => indentWidth(line) - base.length)
    .filter((width) => width > 0)
  return steps.length === 0 ? fallback : Math.min(...steps)
}

const reindent = (text: string, indent: string, step: number): string => {
  const lines = text.split('\n')
  const own = commonIndent(lines)
  const ownStep = indentStep(lines, own, step)
  return lines
    .map((line) => {
      if (line.trim() === '') return line
      // Levels, not spaces: the model's two spaces and the file's four are the same level of nesting, and
      // pasting the model's width into a four-wide file is how a block comes back visually misaligned.
      const level = Math.round((indentWidth(line) - own.length) / ownStep)
      return indent + ' '.repeat(Math.max(0, level) * step) + line.trim()
    })
    .join('\n')
}

// Declarations per language, matched line by line. Deliberately crude: a real parser per language is a
// dependency, a build and a lockfile away, and the model only needs somewhere to start reading.
const MAP_SKIP_DIRECTORIES = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.turbo',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'vendor'
])
// Candidates are collected first and read second, because the read budget has to be spent on the files a
// model is most likely to need. A plain alphabetical walk of this repository spends all 400 reads on docs/
// and cli/ before it ever reaches src/ — the map said "no match" for a directory that was right there.
const MAP_MAX_CANDIDATES = 2_000
const MAP_MAX_FILES = 400
const MAP_PRIORITY_DIRECTORIES = ['src', 'app', 'lib', 'packages', 'cli', 'scripts']
const MAP_TEST_FILE = /(\.test\.|\.spec\.|(^|\/)__tests__(\/|$)|(^|\/)(test|tests)\/)/
const MAP_MAX_FILE_BYTES = 200_000
const MAP_DEFAULT_BUDGET = 4_000
const MAP_MAX_BUDGET = 12_000

const SYMBOL_PATTERNS: Array<{ extensions: string[]; pattern: RegExp }> = [
  {
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
    pattern:
      /^[ \t]*export[ \t]+(?:default[ \t]+)?(?:async[ \t]+)?(?:function\*?|class|const|let|var|interface|type|enum)[ \t]+([A-Za-z_$][\w$]*)/gm
  },
  { extensions: ['.py'], pattern: /^[ \t]*(?:async[ \t]+)?(?:def|class)[ \t]+([A-Za-z_]\w*)/gm },
  { extensions: ['.go'], pattern: /^(?:func|type)[ \t]+(?:\([^)]*\)[ \t]*)?([A-Za-z_]\w*)/gm },
  { extensions: ['.rs'], pattern: /^(?:pub[ \t]+)?(?:fn|struct|enum|trait)[ \t]+([A-Za-z_]\w*)/gm },
  {
    extensions: ['.java', '.kt', '.kts'],
    pattern:
      /^[ \t]*(?:public[ \t]+|private[ \t]+|protected[ \t]+)?(?:static[ \t]+)?(?:final[ \t]+)?(?:class|interface|object|fun|record)[ \t]+([A-Za-z_]\w*)/gm
  }
]

type OutlineEntry = { line: number; name: string }
type OutlineFile = { path: string; entries: OutlineEntry[] }

const outlineOf = (contents: string): OutlineEntry[] => {
  const entries: OutlineEntry[] = []
  const seen = new Set<string>()
  const lines = contents.split('\n')
  for (const { pattern } of SYMBOL_PATTERNS) {
    pattern.lastIndex = 0
    let match = pattern.exec(contents)
    while (match !== null) {
      const name = match[1]
      const line = contents.slice(0, match.index).split('\n').length
      if (!seen.has(`${line}:${name}`)) {
        seen.add(`${line}:${name}`)
        entries.push({ line, name })
      }
      match = pattern.exec(contents)
    }
  }
  // One line per file position, whatever language matched first; `lines` is only used to keep the order stable.
  return entries
    .sort((a, b) => a.line - b.line || a.name.localeCompare(b.name))
    .filter((entry) => entry.line >= 1 && entry.line <= lines.length)
}

const mapPathRank = (path: string): number => {
  const first = path.split('/')[0]
  const priority = MAP_PRIORITY_DIRECTORIES.indexOf(first)
  const depth = path.split('/').length
  const isTest = MAP_TEST_FILE.test(path)
  // Source trees first, then shallow files, then tests last: a declaration in src/ explains far more than
  // the same declaration in a fixture.
  return (
    (priority < 0 ? MAP_PRIORITY_DIRECTORIES.length : priority) * 100 + (isTest ? 50 : 0) + depth
  )
}

const walkWorkspace = async (
  readdir: (
    directory: string
  ) => Promise<Array<{ name: string; isDirectory: boolean; size: number }>>,
  directory: string,
  prefix: string,
  into: Array<{ path: string }>
): Promise<void> => {
  let entries: Array<{ name: string; isDirectory: boolean; size: number }>
  try {
    entries = await readdir(directory)
  } catch {
    return
  }
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (into.length >= MAP_MAX_CANDIDATES) return
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory) {
      if (MAP_SKIP_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) continue
      await walkWorkspace(readdir, join(directory, entry.name), relativePath, into)
      continue
    }
    const extension = entry.name.includes('.')
      ? entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase()
      : ''
    if (!SYMBOL_PATTERNS.some((candidate) => candidate.extensions.includes(extension))) continue
    if (entry.size > MAP_MAX_FILE_BYTES) continue
    into.push({ path: relativePath })
  }
}

export const createWorkspaceTools = (options: WorkspaceToolOptions): ToolSpec[] => {
  const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES
  const rootAbsolute = resolve(options.root)

  const read: ToolSpec = {
    name: 'read',
    description: 'Read a UTF-8 text file from the workspace',
    requiredArguments: ['path'],
    concurrencySafe: true,
    reobtainable: true,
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
    run: async (arguments_, _context): Promise<ToolOutput> => {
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
      const before = await options.fs.readFile(absolute).catch(() => null)
      await options.fs.writeFile(absolute, content)
      options.checkpoints?.record({
        tool: 'write',
        path: relativePath,
        before,
        after: content
      })
      return { text: `wrote ${Buffer.byteLength(content)} bytes to ${relativePath}` }
    }
  }

  const edit: ToolSpec = {
    name: 'edit',
    description:
      'Replace one occurrence of a string in a workspace file (exact first, then indentation-insensitive)',
    requiredArguments: ['path', 'oldText', 'newText'],
    run: async (arguments_, _context): Promise<ToolOutput> => {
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
        const candidates = findNormalizedMatch(before, oldText)
        if (candidates.length === 1) {
          const match = candidates[0]
          const after =
            before.slice(0, match.start) +
            reindent(newText, match.indent, match.step) +
            before.slice(match.end)
          await options.fs.writeFile(absolute, after)
          options.checkpoints?.record({
            tool: 'edit (whitespace-insensitive)',
            path: relativePath,
            before,
            after
          })
          return {
            // Said out loud, with the lines it landed on: the caller can see that the match was tolerant
            // and go read those lines if the indentation was not what it meant.
            text:
              `edited ${relativePath} (exact match found nothing; whitespace-insensitive match at ` +
              `line ${match.firstLine}${match.lastLine === match.firstLine ? '' : `–${match.lastLine}`})`,
            meta: {
              path: relativePath,
              match: 'normalized',
              firstLine: match.firstLine,
              lastLine: match.lastLine
            }
          }
        }
        if (candidates.length > 1) {
          // Tolerant matching must not become ambiguous matching: name the candidates, refuse the edit.
          const lines = candidates.slice(0, 3).map((candidate) => candidate.firstLine)
          throw new AgentRuntimeError(
            'tool',
            `whitespace-insensitive match for the text to replace is not unique in "${relativePath}"`,
            {
              detail:
                `${candidates.length} candidates at lines ${lines.join(', ')}` +
                `${candidates.length > 3 ? ', …' : ''}; include more surrounding context so the edit is unambiguous`
            }
          )
        }
        throw new AgentRuntimeError(
          'tool',
          `"${relativePath}" does not contain the text to replace`,
          {
            detail: `${oldText.slice(0, 80)} was not found (neither exactly nor with indentation flattened)`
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
      options.checkpoints?.record({
        tool: 'edit',
        path: relativePath,
        before,
        after
      })
      return { text: `edited ${relativePath}` }
    }
  }

  // A map is only useful if the model can trust its addresses: every entry is `path:line`, and the result
  // says how many files did not fit the budget. It is a lexical outline (regex declarations), not a
  // dependency graph — aider ranks its map with tree-sitter + pagerank; this one trades that for having no
  // parser to install, and pays for it by being explicit about what it skipped.
  const repoMap: ToolSpec = {
    name: 'repo_map',
    description:
      'Outline workspace code declarations as `path:line name` (lexical outline, not a semantic index)',
    concurrencySafe: true,
    reobtainable: true,
    run: async (arguments_): Promise<ToolOutput> => {
      const query = typeof arguments_.query === 'string' ? arguments_.query.trim() : ''
      const requestedBudget =
        typeof arguments_.budget === 'number' && Number.isFinite(arguments_.budget)
          ? Math.round(arguments_.budget)
          : MAP_DEFAULT_BUDGET
      const budget = Math.min(Math.max(200, requestedBudget), MAP_MAX_BUDGET)

      const files: Array<{ path: string }> = []
      await walkWorkspace((directory) => options.fs.readdir(directory), rootAbsolute, '', files)

      const selected = [...files]
        .sort((a, b) => mapPathRank(a.path) - mapPathRank(b.path))
        .slice(0, MAP_MAX_FILES)
      const outlines: OutlineFile[] = []
      for (const file of selected) {
        const contents = await options.fs.readFile(join(rootAbsolute, file.path)).catch(() => '')
        const entries = outlineOf(contents)
        if (entries.length > 0) outlines.push({ path: file.path, entries })
      }

      const needle = query.toLowerCase()
      const ranked = outlines
        .map((file) => {
          const pathHit = needle !== '' && file.path.toLowerCase().includes(needle)
          const symbolHit =
            needle !== '' && file.entries.some((entry) => entry.name.toLowerCase().includes(needle))
          return { ...file, score: pathHit ? 2 : symbolHit ? 1 : 0 }
        })
        .sort(
          (a, b) =>
            b.score - a.score || b.entries.length - a.entries.length || a.path.localeCompare(b.path)
        )
      const matched = ranked.filter((file) => file.score > 0)
      // A query that matches nothing is answered with the whole outline plus a note, never with silence:
      // an empty map reads as "this repo has no symbols", which is a different and wrong statement.
      const pool = matched.length > 0 ? matched : ranked

      const lines: string[] = []
      let used = 0
      let symbolsShown = 0
      let filesShown = 0
      let didNotFit = 0
      for (const file of pool) {
        const block = file.entries.map((entry) => `${file.path}:${entry.line} ${entry.name}`)
        const size = block.join('\n').length + 1
        if (used + size > budget) {
          didNotFit += 1
          continue
        }
        lines.push(...block)
        used += size
        filesShown += 1
        symbolsShown += block.length
      }

      const scope =
        `repo_map: ${filesShown} of ${pool.length} files with declarations, ${symbolsShown} symbols ` +
        `(${selected.length} of ${files.length} files read, budget ${budget} characters)`
      if (lines.length === 0) {
        return {
          text:
            `${scope}\n(no declarations found; looked for TypeScript/JavaScript, Python, Go, Rust and ` +
            'Java/Kotlin declarations)',
          meta: {
            filesScanned: files.length,
            filesShown: 0,
            symbols: 0,
            truncated: false,
            budget,
            query
          }
        }
      }
      const noteQuery =
        matched.length === 0 && needle !== ''
          ? `\n[no file or symbol matched "${query}"; showing the outline instead]`
          : ''
      const noteBudget =
        didNotFit > 0
          ? `\n[repo_map truncated: ${didNotFit} file(s) did not fit the budget — raise \`budget\` or pass \`query\`]`
          : ''
      return {
        text: `${scope}\n${lines.join('\n')}${noteQuery}${noteBudget}`,
        meta: {
          filesScanned: files.length,
          filesShown,
          symbols: symbolsShown,
          truncated: didNotFit > 0,
          budget,
          query
        }
      }
    }
  }

  // Undo is a tool, not a UI affordance, because the model is what breaks the file: it needs the same
  // interface for repair that it has for damage.
  const undo: ToolSpec = {
    name: 'undo',
    description:
      'Restore files to how they were before the last write/edit in this run (refuses if a file changed since)',
    run: async (arguments_): Promise<ToolOutput> => {
      const store = options.checkpoints
      if (!store) {
        throw new AgentRuntimeError('tool', 'undo is not available in this run', {
          detail: 'no checkpoint store was wired'
        })
      }
      const requested =
        typeof arguments_.steps === 'number' && Number.isFinite(arguments_.steps)
          ? Math.round(arguments_.steps)
          : 1
      const steps = Math.min(Math.max(1, requested), 20)
      const entries = store.peek(steps)
      if (entries.length === 0) return { text: 'nothing to undo' }

      // Validate every step before touching anything: a half-applied multi-step undo is a state nobody
      // asked for, and the caller cannot tell which half landed.
      const plan: Array<{ entry: CheckpointEntry; absolute: string }> = []
      for (const entry of entries) {
        const { absolute } = await resolveInsideRoot(options.fs, rootAbsolute, entry.path)
        const current = await options.fs.readFile(absolute).catch(() => null)
        if (current !== entry.after) {
          throw new AgentRuntimeError(
            'tool',
            `cannot undo ${entry.path}: it changed after this run wrote it`,
            { detail: 'restoring would overwrite a change this run did not make' }
          )
        }
        if (entry.before === null && !options.fs.rm) {
          throw new AgentRuntimeError(
            'tool',
            `cannot undo ${entry.path}: it did not exist before this run`,
            { detail: 'the file system handed to this run cannot delete files' }
          )
        }
        plan.push({ entry, absolute })
      }

      const restored: string[] = []
      for (const { entry, absolute } of plan) {
        if (entry.before === null) await options.fs.rm!(absolute)
        else await options.fs.writeFile(absolute, entry.before)
        restored.push(
          entry.before === null
            ? `${entry.path} — removed (it did not exist before the change being undone)`
            : `${entry.path} — restored ${Buffer.byteLength(entry.before)} bytes (the bytes that change replaced)`
        )
      }
      store.consume(plan.length)
      return {
        text: `undid ${plan.length} change(s):\n${restored.join('\n')}`,
        meta: { undone: plan.length, paths: plan.map((item) => item.entry.path) }
      }
    }
  }

  // The point of `verify` over `shell` is the shape of the answer: a checker's raw output is hundreds of
  // lines, and the model then spends context parsing what a parser could have done once.
  const verify: ToolSpec = {
    name: 'verify',
    // The model has to know which command its "check passed" refers to; a bare "the check command" leaves
    // it unable to tell the user what was run.
    description: options.verifyCommand
      ? `Run the workspace check command (\`${options.verifyCommand}\`) and report one line per problem as \`path:line message\``
      : 'Run the workspace check command and report one line per problem as `path:line message`',
    run: async (): Promise<ToolOutput> => {
      const command = options.verifyCommand
      if (!command || command.trim() === '') {
        throw new AgentRuntimeError('tool', 'verify is not configured for this workspace', {
          detail: options.verifyCommandProblem
            ? `the check-command declaration is unusable: ${options.verifyCommandProblem}`
            : `no check command was declared; add ${VERIFY_DECLARATION_PATH} with {"command": "<your check>"}, or run the check through \`shell\``
        })
      }
      if (!options.runShell) {
        throw new AgentRuntimeError('tool', 'verify is not available in this run', {
          detail: 'no shell backend was wired'
        })
      }
      const result = await options.runShell(command, { cwd: rootAbsolute })
      const combined = [result.stdout, result.stderr]
        .filter((part) => part.trim() !== '')
        .join('\n')
      const header = `verify: ${command} — exit ${result.exitCode}${result.timedOut ? ' [timed out]' : ''}`
      const report = parseDiagnostics(combined)
      if (report.total === 0) {
        return {
          text: `${header}\n${combined.trim() === '' ? '(no output)' : truncate(combined.trim(), 800)}`,
          meta: { exitCode: result.exitCode, timedOut: result.timedOut, diagnostics: 0 }
        }
      }
      const notShown = report.total - report.diagnostics.length
      return {
        text:
          `${header}\n${formatDiagnostics(report)}` +
          (notShown > 0 ? `\n…[${notShown} more problem(s) not shown]` : ''),
        meta: {
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          diagnostics: report.total,
          shown: report.diagnostics.length
        }
      }
    }
  }

  const list: ToolSpec = {
    name: 'list',
    description: 'List a directory in the workspace',
    concurrencySafe: true,
    reobtainable: true,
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
    concurrencySafe: true,
    reobtainable: true,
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
    description:
      'Run a shell command in the workspace root' +
      (options.shellLabel ? ` (the shell is ${options.shellLabel})` : ''),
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

  // A publisher's paywall or bot wall answers 401/403 (or resets the connection) to a plain HTML fetch, and
  // the model used to retry the same URL. When that happens on a known publisher host, the failure says
  // what to do instead: take the DOI/PMID/title to the literature connectors. Measured 2027-01-02 in 68
  // real sessions: repeated 403 fetches of publisher pages with the connectors one call away.
  const ACADEMIC_PUBLISHER_SUFFIXES = [
    'elsevier.com',
    'sciencedirect.com',
    'thelancet.com',
    'wiley.com',
    'springer.com',
    'nature.com',
    'aacrjournals.org',
    'ascopubs.org',
    'jstage.jst.go.jp',
    'cell.com',
    'nejm.org',
    'jamanetwork.com',
    'tandfonline.com',
    'sagepub.com',
    'karger.com',
    'biomedcentral.com',
    'frontiersin.org',
    'mdpi.com',
    'pubs.acs.org',
    'rsc.org',
    'iopscience.iop.org',
    'journals.lww.com',
    'academic.oup.com',
    'cambridge.org',
    'annualreviews.org',
    'science.org',
    'pnas.org',
    'embopress.org',
    'journals.plos.org'
  ]
  const PAYWALL_GUIDANCE =
    'Publisher paywall/anti-bot blocked raw HTML fetch; extract the DOI/PMID or title and query ' +
    'connector_pubmed / connector_literature (EuropePMC / OpenAlex) instead of retrying fetch.'
  const isAcademicPublisherUrl = (url: string): boolean => {
    let host: string
    try {
      host = new URL(url).hostname.toLowerCase()
    } catch {
      return false
    }
    return ACADEMIC_PUBLISHER_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    )
  }

  // `fetch` reaches the network, which no folder grant covers. It is registered only when the composition
  // root wires a fetcher: the fetcher owns the proxy, the egress allowlist and the size cap, so this file
  // never opens a socket of its own.
  const fetchTool: ToolSpec = {
    name: 'fetch',
    concurrencySafe: true,
    reobtainable: true,
    // The instruction text in assemble.ts has said "no more than 12 fetch calls per question" since PB-10;
    // run pb18-full-2026-12-30 T6 measured 39 / 27 / 18, so PB-21 enforces the same number in the loop.
    maxCallsPerRun: 12,
    description:
      'Fetch an http(s) URL and return its readable text (HTML is reduced to text; the response status, ' +
      'content type and byte count are reported)',
    requiredArguments: ['url'],
    defaultTimeoutMs: 60_000,
    run: async (arguments_): Promise<ToolOutput> => {
      const url = requireString(arguments_, 'url').trim()
      if (!options.fetchUrl) {
        throw new AgentRuntimeError('tool', 'fetch is not available in this run', {
          detail: 'no web fetcher was wired; use `shell` with the platform’s own downloader instead'
        })
      }
      let result: Awaited<ReturnType<NonNullable<typeof options.fetchUrl>>>
      try {
        result = await options.fetchUrl(url, { cwd: rootAbsolute })
      } catch (error) {
        if (isAcademicPublisherUrl(url)) {
          throw new AgentRuntimeError('tool', `fetch failed for a publisher page (${url})`, {
            detail: `${error instanceof Error ? error.message : String(error)} — ${PAYWALL_GUIDANCE}`
          })
        }
        throw error
      }
      const paywalled =
        (result.status === 401 || result.status === 403) &&
        isAcademicPublisherUrl(result.url || url)
      const header =
        `fetched ${result.url} — HTTP ${result.status}, ` +
        `${result.contentType || 'unknown content type'}, ${result.bytes} bytes` +
        (paywalled ? `\n${PAYWALL_GUIDANCE}` : '')
      return {
        text: truncate(`${header}\n\n${result.text}`, limit),
        meta: {
          url: result.url,
          status: result.status,
          contentType: result.contentType,
          bytes: result.bytes
        }
      }
    }
  }

  const tools: ToolSpec[] = [read, write, edit, undo, list, repoMap, search, shell]

  // `verify` exists only when the workspace declared a check command — or when the declaration is broken
  // and reporting that is the point. A workspace with neither got a tool whose only outcome was
  // "verify is not configured": 16 recorded calls in 68 real sessions (measured 2027-01-02), all of them
  // guaranteed to fail, plus a default prompt that told the model to use it.
  if (options.verifyCommand !== undefined || options.verifyCommandProblem !== undefined) {
    tools.push(verify)
  }

  if (options.fetchUrl) tools.push(fetchTool)

  if (options.generateImage) {
    const generateImage = options.generateImage
    // The result names the artifacts, never the bytes: the image is already an artifact of this run, and
    // putting base64 in the transcript would cost the context window for something the window renders.
    tools.push({
      name: 'generate_image',
      description:
        'Generate an image from a prompt and store it as an artifact of this run ' +
        '(returns artifact ids and filenames)',
      requiredArguments: ['prompt'],
      // Image generation is a network round-trip plus a vendor queue: the workspace tools' default budget
      // is far too short for it.
      defaultTimeoutMs: 180_000,
      run: async (arguments_): Promise<ToolOutput> => {
        const prompt = requireString(arguments_, 'prompt').trim()
        if (!prompt) {
          throw new AgentRuntimeError('tool', 'argument "prompt" must not be empty', {
            detail: 'describe the image to generate'
          })
        }
        const saved = await generateImage({ ...arguments_, prompt })
        const names = saved.images.map((image) => image.filename)
        return {
          text:
            saved.images.length === 1
              ? `saved ${names[0]}`
              : `saved ${saved.images.length} images (${names.join(', ')})`,
          meta: {
            images: saved.images,
            ...(saved.model ? { model: saved.model } : {}),
            ...(saved.revised_prompt ? { revised_prompt: saved.revised_prompt } : {})
          }
        }
      }
    })
  }

  if (options.plan) {
    const plan = options.plan
    // The approval wait is a human, not a network timeout. The registry's default budget is two minutes;
    // a reviewer reading a five-phase plan takes longer than that, and a timeout here would hand the model
    // "the plan tool failed" while the plan is still on the user's screen waiting for a click.
    const PLAN_WAIT_TIMEOUT_MS = 30 * 60_000
    const PLAN_CONTENT_KEYS = ['task_summary', 'phases', 'desired_outputs', 'feasibility'] as const
    tools.push({
      name: 'generate_plan',
      description:
        "Propose an execution plan for a multi-step task, or record the user's verdict on the active plan. " +
        'With plan content ({task_summary, phases: [{name, delegations: [{name, steps: [{title, ' +
        'description}]}]}], desired_outputs: string[], feasibility: {confidence: "high"|"medium"|"low", ' +
        'rationale}}) the call blocks until the user replies in the Plan card; the text they type arrives ' +
        'as feedback, never as an automatic decision. With only decision: "approved" or "rejected" it ' +
        'records an unambiguous verdict — approval also binds this turn to the plan. Do not combine a ' +
        'decision with plan content. Nothing may run before the plan is approved. ' +
        'Keep the plan small: task_summary <= 120 characters, at most 6 steps in total, each step title ' +
        '<= 30 characters and each description one short sentence. Put formulas, tables and full paper ' +
        'outlines in the workspace documents or Notebook during execution, never in this JSON.',
      // Either a decision or plan content is required, so neither is listed as required on its own.
      requiredArguments: [],
      // The plan content schema, spelled out: without it a model has to infer the nested shape from the
      // description, and the first thing it got wrong on a real run was a sibling tool's argument names.
      parameters: {
        type: 'object',
        properties: {
          decision: { type: 'string', enum: ['approved', 'rejected'] },
          task_summary: {
            type: 'string',
            description: 'One sentence, at most 120 characters.'
          },
          phases: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                delegations: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      steps: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            title: { type: 'string' },
                            description: {
                              type: 'string',
                              description: 'One short sentence; no formulas or tables.'
                            }
                          },
                          required: ['title']
                        }
                      }
                    },
                    required: ['name', 'steps']
                  }
                }
              },
              required: ['name', 'delegations']
            }
          },
          desired_outputs: { type: 'array', items: { type: 'string' } },
          feasibility: {
            type: 'object',
            properties: {
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              rationale: { type: 'string' }
            },
            required: ['confidence', 'rationale']
          }
        },
        additionalProperties: true
      },
      defaultTimeoutMs: PLAN_WAIT_TIMEOUT_MS,
      run: async (arguments_): Promise<ToolOutput> => {
        const decision = optionalString(arguments_, 'decision')
        const content = Object.fromEntries(
          PLAN_CONTENT_KEYS.filter((key) => arguments_[key] !== undefined).map((key) => [
            key,
            arguments_[key]
          ])
        )
        const hasContent = Object.keys(content).length > 0
        if (decision !== undefined) {
          if (decision !== 'approved' && decision !== 'rejected') {
            throw new AgentRuntimeError(
              'tool',
              'argument "decision" must be "approved" or "rejected"',
              {
                detail: `received ${JSON.stringify(decision)}`
              }
            )
          }
          if (hasContent) {
            throw new AgentRuntimeError(
              'tool',
              'a plan decision cannot be combined with plan content',
              { detail: `received decision together with ${Object.keys(content).join(', ')}` }
            )
          }
          const outcome = await plan.decide(decision)
          return { text: outcome.text, meta: { approval: outcome.approval } }
        }
        if (!hasContent) {
          throw new AgentRuntimeError(
            'tool',
            'generate_plan needs plan content, or decision "approved"/"rejected"',
            { detail: `no plan field was present (${PLAN_CONTENT_KEYS.join(', ')})` }
          )
        }
        const taskSummary = requireString(arguments_, 'task_summary').trim()
        if (!taskSummary) {
          throw new AgentRuntimeError('tool', 'argument "task_summary" must not be empty', {
            detail: 'say in one sentence what the multi-step objective is'
          })
        }
        const phases = arguments_.phases
        if (!Array.isArray(phases) || phases.length === 0) {
          throw new AgentRuntimeError('tool', 'argument "phases" must be a non-empty array', {
            detail: 'a plan needs at least one phase with one delegation and one step'
          })
        }
        const outcome = await plan.propose({ ...content, task_summary: taskSummary })
        return { text: outcome.text, meta: { approval: outcome.approval } }
      }
    })
    tools.push({
      name: 'update_step_status',
      description:
        'Record the status of one step of the approved plan, by its exact title ' +
        '(in_progress / completed / blocked / skipped). Steps cannot finish out of order.',
      requiredArguments: ['title', 'status'],
      // Explicit schema: `status` is an enum, and the two plan tools are the ones a model got wrong when
      // it had only a description to read (it sent `step_title`).
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The exact step title from the approved plan.' },
          status: {
            type: 'string',
            enum: ['in_progress', 'completed', 'blocked', 'skipped'],
            description: 'in_progress / completed / blocked / skipped'
          },
          notes: { type: 'string', description: 'Optional one-line note recorded with the status.' }
        },
        required: ['title', 'status'],
        additionalProperties: true
      },
      defaultTimeoutMs: 60_000,
      run: async (arguments_): Promise<ToolOutput> => {
        const title = requireString(arguments_, 'title').trim()
        if (!title) {
          throw new AgentRuntimeError('tool', 'argument "title" must not be empty', {
            detail: 'use the exact step title from the approved plan'
          })
        }
        const status = requireString(arguments_, 'status').trim()
        if (
          status !== 'in_progress' &&
          status !== 'completed' &&
          status !== 'blocked' &&
          status !== 'skipped'
        ) {
          throw new AgentRuntimeError('tool', `argument "status" is not a plan step status`, {
            detail: 'one of in_progress / completed / blocked / skipped'
          })
        }
        const notes = optionalString(arguments_, 'notes')
        const outcome = await plan.updateStep({
          title,
          status,
          ...(notes === undefined || notes.trim() === '' ? {} : { notes: notes.trim() })
        })
        return { text: outcome.text, meta: { approval: outcome.approval } }
      }
    })
  }

  return tools
}

export const workspaceJoin = (root: string, relativePath: string): string =>
  join(root, relativePath)
