import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseDiagnostics } from './diagnostics'
import { createWorkspaceTools, type FsLike, type ShellRunResult } from './tools'
import type { ToolSpec } from './tool-registry'

// What `verify` owes the caller:
//  * one line per problem, `path:line message`, deduplicated and capped with the cap stated;
//  * a checker that prints no location does not get one invented for it;
//  * no configured command is a refusal, never a silent "all clear".

const TSC_OUTPUT = [
  "src/main/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
  "src/main/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.",
  "src/main/b.ts(3,1): error TS6133: 'x' is declared but its value is never read."
].join('\n')

const ESLINT_OUTPUT = [
  '/repo/src/c.ts',
  "  4:7  error  'unused' is assigned a value but never used  no-unused-vars",
  '  9:1  warning  Unexpected console statement  no-console',
  '',
  '✖ 2 problems (1 error, 1 warning)'
].join('\n')

describe('parseDiagnostics', () => {
  it('reads tsc output and drops the duplicate it prints twice', () => {
    const report = parseDiagnostics(TSC_OUTPUT)
    expect(report.total).toBe(2)
    expect(report.diagnostics[0]).toEqual({
      path: 'src/main/a.ts',
      line: 12,
      message: "Type 'string' is not assignable to type 'number'."
    })
  })

  it('reads eslint stylish output, carrying the file header down to each problem', () => {
    const report = parseDiagnostics(ESLINT_OUTPUT)
    expect(report.diagnostics).toEqual([
      { path: '/repo/src/c.ts', line: 4, message: "'unused' is assigned a value but never used" },
      { path: '/repo/src/c.ts', line: 9, message: 'Unexpected console statement' }
    ])
  })

  it('states the cap instead of silently shortening the list', () => {
    const many = Array.from(
      { length: 30 },
      (_, index) => `src/f${index}.ts(1,1): error TS1000: problem ${index}`
    ).join('\n')
    const report = parseDiagnostics(many, 5)
    expect(report.total).toBe(30)
    expect(report.diagnostics).toHaveLength(5)
  })

  it('leaves a location unknown rather than guessing one', () => {
    const report = parseDiagnostics('error: the build failed before it reached a file')
    expect(report.diagnostics[0]).toEqual({
      path: undefined,
      message: 'error: the build failed before it reached a file'
    })
  })
})

describe('verify tool', () => {
  let root = ''

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-tools-verify-'))
    await writeFile(join(root, 'placeholder.txt'), 'x', 'utf8')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const makeSpecs = (options: {
    verifyCommand?: string
    verifyCommandProblem?: string
    result?: ShellRunResult
    noShell?: boolean
  }): ToolSpec[] => {
    const fs: FsLike = {
      readFile: async () => '',
      writeFile: async () => undefined,
      readdir: async () => [],
      stat: async () => ({ isDirectory: false, size: 0 }),
      mkdir: async () => undefined,
      realpath: async (path) => path
    }
    return createWorkspaceTools({
      root,
      fs,
      ...(options.verifyCommand === undefined ? {} : { verifyCommand: options.verifyCommand }),
      ...(options.verifyCommandProblem === undefined
        ? {}
        : { verifyCommandProblem: options.verifyCommandProblem }),
      ...(options.noShell ? {} : { runShell: async () => options.result! })
    })
  }

  const build = (options: {
    verifyCommand?: string
    verifyCommandProblem?: string
    result?: ShellRunResult
    noShell?: boolean
  }): ToolSpec => {
    const spec = makeSpecs(options).find((candidate) => candidate.name === 'verify')
    if (!spec) throw new Error('verify is not registered')
    return spec
  }

  const run = (spec: ToolSpec): Promise<{ text: string; meta?: Record<string, unknown> }> =>
    spec.run({}, { token: { cancelled: false } as never, turn: 1 }) as unknown as Promise<{
      text: string
      meta?: Record<string, unknown>
    }>

  // H5 (2027-01-02): a workspace with no declared check command gets no `verify` tool at all. It used to
  // be registered and refuse every call — 16 recorded calls in 68 real sessions, all of them guaranteed
  // to fail — while the default prompt told the model to use it.
  it('registers no verify tool at all when no check command is configured', () => {
    const names = makeSpecs({
      result: { exitCode: 0, stdout: '', stderr: '', timedOut: false }
    }).map((spec) => spec.name)
    expect(names).not.toContain('verify')
  })

  it('still registers verify for a broken declaration, so the breakage can be reported', async () => {
    await expect(
      run(
        build({
          verifyCommandProblem: '.purescience/verify.json is not valid JSON',
          result: { exitCode: 0, stdout: '', stderr: '', timedOut: false }
        })
      )
    ).rejects.toThrow(/not configured/i)
  })

  it('reports problems as path:line and passes the exit code through', async () => {
    const output = await run(
      build({
        verifyCommand: 'npm run -s typecheck',
        result: { exitCode: 2, stdout: TSC_OUTPUT, stderr: '', timedOut: false }
      })
    )

    expect(output.text).toContain('exit 2')
    expect(output.text).toContain('src/main/a.ts:12 ')
    expect(output.meta).toMatchObject({ exitCode: 2, diagnostics: 2 })
  })

  it('says "timed out" and keeps the problems it did see', async () => {
    const output = await run(
      build({
        verifyCommand: 'npm test',
        result: { exitCode: 124, stdout: '', stderr: TSC_OUTPUT, timedOut: true }
      })
    )

    expect(output.text).toContain('[timed out]')
    expect(output.meta).toMatchObject({ timedOut: true, diagnostics: 2 })
  })

  it('shows the raw output when the checker is clean', async () => {
    const output = await run(
      build({
        verifyCommand: 'npm run -s lint',
        result: { exitCode: 0, stdout: 'checked 12 files', stderr: '', timedOut: false }
      })
    )

    expect(output.text).toContain('verify: npm run -s lint — exit 0')
    expect(output.text).toContain('checked 12 files')
    expect(output.meta).toMatchObject({ diagnostics: 0 })
  })
})
