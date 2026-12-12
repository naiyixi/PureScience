import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { copyFile, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Isolated replay of a sealed recipe.
//
// The runner is deliberately the only place in the app that executes a recorded script again, and it
// stays inside three rules: it never runs anything the recipe did not capture (no shell, no package
// installation, no environment bootstrap), it stages the recorded inputs checksum-verified before the
// interpreter starts, and it grades only the files the recipe says to expect. Anything that cannot be
// honoured is reported as a refusal, never silently skipped.
//
// Process spawning is injected so the whole flow is testable without a real interpreter and behaves
// identically on every platform.

export type ReplayStageRefusal =
  | 'unsafe-filename'
  | 'input-missing'
  | 'input-size-mismatch'
  | 'input-checksum-mismatch'
  | 'interpreter-missing'
  | 'workdir-unavailable'
  | 'replay-not-configured'

export type ReplayInputSource = {
  filename: string
  sha256: string
  sizeBytes: number
  // Absolute path of the recorded input's content in this installation.
  path: string
}

export type ReplayObservedOutput = {
  filename: string
  sizeBytes: number
  sha256: string
  /**
   * 产出在工作目录里的相对路径。只有产出不在顶层时才有值 —— 真实脚本常把结果写进
   * `outputs/…` 这样的子目录，而配方只记文件名；顶层时省略，免得每条读数都多一个冗余字段。
   */
  relativePath?: string
  /**
   * 产出的内容，**只在调用方要求做内容比对时**才有（工作目录跑完就删，事后读不到）。
   * 缺席不是「内容为空」：数值/文本比对没有内容就只能说不可比。
   */
  text?:
    | { state: 'read'; content: string }
    | { state: 'skipped'; reason: 'too-large' | 'not-text' | 'read-failed' }
}

export type ReplayProcessResult = {
  exitCode: number | null
  timedOut: boolean
  stdout: string
  stderr: string
}

export type ReplaySpawnRequest = {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string | undefined>
  timeoutMs: number
}

export type ReplayRunOptions = {
  kernelKind: 'python' | 'r'
  scripts: string[]
  interpreterPath: string
  expectedOutputFilenames: string[]
  inputs: ReplayInputSource[]
  spawnProcess?: (request: ReplaySpawnRequest) => Promise<ReplayProcessResult>
  timeoutMs?: number
  keepWorkDir?: boolean
  /** 声明了内容比对才读产出内容：逐字节比对只要摘要，读了只是多一遍 I/O。 */
  captureContent?: boolean
}

export type ReplayRunResult = {
  state: 'refused' | 'completed' | 'failed' | 'timed-out'
  refusal?: ReplayStageRefusal
  // Always present, so a failure can be read without guessing what happened.
  detail: string
  exitCode?: number | null
  outputs: ReplayObservedOutput[]
  missingOutputs: string[]
  /**
   * 同名产出在工作目录里出现在多处：此时不能替用户挑一个，也不能说「没有这个文件」——
   * 两种说法都会误导。单独列出来，由报告层给一个 `ambiguous` 的不可比原因。
   */
  ambiguousOutputs?: Array<{ filename: string; candidates: string[] }>
  stdoutTail: string
  stderrTail: string
}

export const REPLAY_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const OUTPUT_TAIL_CHARS = 4 * 1024
const SCRIPTS = { python: 'replay.py', r: 'replay.R' } as const

const sha256File = async (path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })

const isSafeFilename = (value: string): boolean =>
  value.length > 0 &&
  !value.includes('/') &&
  !value.includes('\\') &&
  value !== '.' &&
  value !== '..'

const tail = (value: string): string =>
  value.length > OUTPUT_TAIL_CHARS ? value.slice(value.length - OUTPUT_TAIL_CHARS) : value

const defaultSpawnProcess = async ({
  command,
  args,
  cwd,
  env,
  timeoutMs
}: ReplaySpawnRequest): Promise<ReplayProcessResult> => {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout = tail(stdout + chunk.toString('utf8'))
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = tail(stderr + chunk.toString('utf8'))
  })

  return new Promise<ReplayProcessResult>((resolve) => {
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ exitCode: null, timedOut, stdout, stderr: `${stderr}${String(error)}` })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ exitCode: code, timedOut, stdout, stderr })
    })
  })
}

// The interpreter environment: the recipe never gets to install anything, so the replay inherits only
// what running a plot script needs (a PATH, a home for caches, and a headless matplotlib backend so an
// unrunnable GUI backend cannot masquerade as a reproduction failure).
export const replayEnvironment = (
  source: NodeJS.ProcessEnv = process.env
): Record<string, string> => {
  const env: Record<string, string> = {
    MPLBACKEND: 'Agg',
    PYTHONUNBUFFERED: '1',
    PYTHONNOUSERSITE: '1'
  }
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'R_HOME', 'R_LIBS_USER']) {
    const value = source[key]
    if (value) env[key] = value
  }

  return env
}

const OUTPUT_TEXT_LIMIT_BYTES = 2 * 1024 * 1024

const readOutputText = async (
  path: string,
  sizeBytes: number
): Promise<NonNullable<ReplayObservedOutput['text']>> => {
  if (sizeBytes > OUTPUT_TEXT_LIMIT_BYTES) return { state: 'skipped', reason: 'too-large' }
  try {
    const bytes = await readFile(path)
    // 一段 NUL 就够判定二进制了，不必把 2 MB 当 UTF-8 解一遍。
    if (bytes.subarray(0, 8192).includes(0)) return { state: 'skipped', reason: 'not-text' }
    return { state: 'read', content: bytes.toString('utf8') }
  } catch {
    return { state: 'skipped', reason: 'read-failed' }
  }
}

// The last thing the replay said, trimmed to one readable line. Empty stderr stays empty: a failure with
// nothing on stderr is a real observation and must not be dressed up.
const describeStderr = (stderr: string | undefined): string => {
  const line = (stderr ?? '')
    .split('\n')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .at(-1)
  if (!line) return ''
  return `. The run said: ${line.length > 240 ? `${line.slice(0, 240)}…` : line}`
}

const observeOutput = async (
  path: string,
  filename: string,
  relativePath: string,
  captureContent: boolean
): Promise<ReplayObservedOutput | undefined> => {
  try {
    const info = await stat(path)
    if (!info.isFile()) return undefined

    const observed: ReplayObservedOutput = {
      filename,
      sizeBytes: info.size,
      sha256: await sha256File(path),
      ...(relativePath === filename ? {} : { relativePath })
    }
    if (captureContent) observed.text = await readOutputText(path, info.size)
    return observed
  } catch {
    return undefined
  }
}

// Real scripts do not always write next to the script: the descriptive-stats sample writes
// `outputs/descriptive.json`, and the recipe only records the file's name. Looking solely at the top of
// the working directory therefore reported “the re-run produced nothing” for a run that had produced the
// file one level down — a missing-file claim about a file that exists, which then blocked R2 for every
// recipe whose outputs live in a subdirectory.
//
// The search is bounded (depth and entry count) and never follows symlinks. The top level wins, because
// that is where the replay's own script and staged inputs live, and a same-named file there is the one a
// reader would expect to be graded. A tie anywhere else is reported as ambiguous instead of picking one:
// choosing between two candidates would manufacture a comparison the recipe never described.
const OUTPUT_SEARCH_MAX_DEPTH = 4
const OUTPUT_SEARCH_MAX_ENTRIES = 2_000

type OutputLocation =
  | { state: 'found'; relativePath: string }
  | { state: 'missing' }
  | { state: 'ambiguous'; candidates: string[] }

const locateOutput = async (workDir: string, filename: string): Promise<OutputLocation> => {
  try {
    if ((await stat(join(workDir, filename))).isFile()) {
      return { state: 'found', relativePath: filename }
    }
  } catch {
    // Not at the top: fall through to the bounded search.
  }

  const matches: string[] = []
  let visited = 0
  let truncated = false
  const walk = async (dir: string, depth: number, prefix: string): Promise<void> => {
    if (depth > OUTPUT_SEARCH_MAX_DEPTH) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
      if (visited >= OUTPUT_SEARCH_MAX_ENTRIES) {
        truncated = true
        return
      }
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(path, depth + 1, relativePath)
        continue
      }
      if (!entry.isFile()) continue
      visited += 1
      if (entry.name === filename) matches.push(relativePath)
    }
  }
  await walk(workDir, 1, '')

  if (matches.length === 0)
    return truncated ? { state: 'ambiguous', candidates: [] } : { state: 'missing' }
  if (matches.length > 1) return { state: 'ambiguous', candidates: matches }
  return { state: 'found', relativePath: matches[0]! }
}

export const runSealedRecipeReplay = async ({
  kernelKind,
  scripts,
  interpreterPath,
  expectedOutputFilenames,
  inputs,
  spawnProcess = defaultSpawnProcess,
  timeoutMs = REPLAY_DEFAULT_TIMEOUT_MS,
  keepWorkDir = false,
  captureContent = false
}: ReplayRunOptions): Promise<ReplayRunResult> => {
  const refuse = (refusal: ReplayStageRefusal, detail: string): ReplayRunResult => ({
    state: 'refused',
    refusal,
    detail,
    outputs: [],
    missingOutputs: [],
    stdoutTail: '',
    stderrTail: ''
  })

  if (
    inputs.some((input) => !isSafeFilename(input.filename)) ||
    expectedOutputFilenames.some((filename) => !isSafeFilename(filename))
  ) {
    return refuse(
      'unsafe-filename',
      'A recorded input or expected output name is not a plain file name, so the replay was refused.'
    )
  }

  let workDir: string
  try {
    workDir = await mkdtemp(join(tmpdir(), 'purescience-replay-'))
  } catch (error) {
    return refuse('workdir-unavailable', error instanceof Error ? error.message : String(error))
  }

  try {
    // Stage the recorded inputs first: an interpreter must never start against a missing or mutated
    // input, because the resulting comparison would blame the recipe instead of the missing evidence.
    for (const input of inputs) {
      let sizeBytes: number
      try {
        sizeBytes = (await stat(input.path)).size
      } catch {
        return refuse('input-missing', `Recorded input content is gone: ${input.filename}`)
      }
      if (sizeBytes !== input.sizeBytes) {
        return refuse(
          'input-size-mismatch',
          `Recorded input ${input.filename} is ${sizeBytes} bytes, expected ${input.sizeBytes}.`
        )
      }

      const staged = join(workDir, input.filename)
      try {
        await copyFile(input.path, staged)
      } catch (error) {
        return refuse('input-missing', error instanceof Error ? error.message : String(error))
      }
      if ((await sha256File(staged)) !== input.sha256) {
        return refuse(
          'input-checksum-mismatch',
          `Recorded input ${input.filename} no longer matches its recorded checksum.`
        )
      }
    }

    const scriptName = SCRIPTS[kernelKind]
    await writeFile(join(workDir, scriptName), `${scripts.join('\n\n')}\n`, 'utf8')

    const run = await spawnProcess({
      command: interpreterPath,
      args: [scriptName],
      cwd: workDir,
      env: replayEnvironment(),
      timeoutMs
    })

    const outputs: ReplayObservedOutput[] = []
    const missingOutputs: string[] = []
    const ambiguousOutputs: Array<{ filename: string; candidates: string[] }> = []
    for (const filename of expectedOutputFilenames) {
      const located = await locateOutput(workDir, filename)
      if (located.state === 'ambiguous') {
        ambiguousOutputs.push({ filename, candidates: located.candidates })
        continue
      }
      if (located.state === 'missing') {
        missingOutputs.push(filename)
        continue
      }
      const observed = await observeOutput(
        join(workDir, located.relativePath),
        filename,
        located.relativePath,
        captureContent
      )
      if (observed) outputs.push(observed)
      else missingOutputs.push(filename)
    }

    const ambiguityNote =
      ambiguousOutputs.length === 0
        ? ''
        : `. Could not pick a single ${ambiguousOutputs
            .map((entry) =>
              entry.candidates.length === 0
                ? `${entry.filename} (the search gave up before finding it)`
                : `${entry.filename} (found ${entry.candidates.length}: ${entry.candidates.join(', ')})`
            )
            .join('; ')}`

    return {
      state: run.timedOut ? 'timed-out' : run.exitCode === 0 ? 'completed' : 'failed',
      exitCode: run.exitCode,
      // Name the reason, not just the exit code. `exited with code 1` was all the grade carried, so a user
      // reading "re-execution failed" had nothing to act on — the stderr we already captured was right here
      // and never reached the sentence.
      detail: `${
        run.timedOut
          ? `The replay exceeded ${timeoutMs} ms and was stopped.`
          : `The replay exited with code ${run.exitCode ?? 'null'}${describeStderr(run.stderr)}`
      }${ambiguityNote}`,
      outputs,
      missingOutputs,
      ...(ambiguousOutputs.length === 0 ? {} : { ambiguousOutputs }),
      stdoutTail: run.stdout,
      stderrTail: run.stderr
    }
  } finally {
    if (!keepWorkDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
