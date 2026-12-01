import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createWorkspaceTools, type FsLike } from './tools'
import type { ToolSpec } from './tool-registry'

// The tools promise three things this file exists to keep true:
//  * an edit whose words are right but whose indentation drifted still applies, and says it did;
//  * a tolerant edit never becomes an ambiguous edit — two candidates is a refusal with line numbers;
//  * the outline (`repo_map`) gives `path:line` addresses, skips vendor trees, and admits its budget.

const nodeFs: FsLike = {
  readFile: (path) => readFile(path, 'utf8'),
  writeFile: async (path, contents) => {
    await writeFile(path, contents, 'utf8')
  },
  readdir: async (path) => {
    const entries = await readdir(path, { withFileTypes: true })
    const withSizes = await Promise.all(
      entries.map(async (entry) => {
        const info = entry.isDirectory()
          ? undefined
          : await stat(join(path, entry.name)).catch(() => undefined)
        return { name: entry.name, isDirectory: entry.isDirectory(), size: info?.size ?? 0 }
      })
    )
    return withSizes
  },
  stat: async (path) => {
    const info = await stat(path)
    return { isDirectory: info.isDirectory(), size: info.size }
  },
  mkdir: async (path) => {
    await mkdir(path, { recursive: true })
  },
  realpath
}

let root = ''

const tool = (name: string): ToolSpec => {
  const specs = createWorkspaceTools({ root, fs: nodeFs })
  const found = specs.find((spec) => spec.name === name)
  if (!found) throw new Error(`tool ${name} is not registered`)
  return found
}

const run = (
  name: string,
  arguments_: Record<string, unknown>
): Promise<{ text: string; meta?: Record<string, unknown> }> =>
  tool(name).run(arguments_, {
    token: { cancelled: false } as never,
    turn: 1
  }) as unknown as Promise<{ text: string; meta?: Record<string, unknown> }>

describe('edit with whitespace drift', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-tools-edit-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('applies an edit whose indentation drifted, and says it matched that way', async () => {
    const file = join(root, 'service.ts')
    await writeFile(
      file,
      ['function outer() {', '    if (x) {', '        return 1', '    }', '}', ''].join('\n'),
      'utf8'
    )

    // The model quotes the block with two spaces of indentation; the file uses four.
    const result = await run('edit', {
      path: 'service.ts',
      oldText: '  if (x) {\n    return 1\n  }',
      newText: '  if (x) {\n    return 2\n  }'
    })

    expect(result.text).toContain('whitespace-insensitive match at line 2')
    expect(result.meta).toMatchObject({ match: 'normalized', firstLine: 2, lastLine: 4 })

    const after = await readFile(file, 'utf8')
    // The file's own indentation survives: the replacement is re-indented to the block that matched.
    expect(after).toContain('    if (x) {')
    expect(after).toContain('        return 2')
    expect(after).not.toContain('return 1')
  })

  it('refuses a whitespace-insensitive match that is not unique, naming the lines', async () => {
    const file = join(root, 'twice.ts')
    await writeFile(
      file,
      [
        'if (a) {',
        '  return 1',
        '}',
        '',
        'export function g() {',
        '  if (a) {',
        '    return 1',
        '  }',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )

    await expect(
      run('edit', {
        path: 'twice.ts',
        oldText: ' if (a) {\n   return 1\n }',
        newText: ' if (a) {\n   return 2\n }'
      })
    ).rejects.toThrow(/not unique/i)

    // Nothing was written: an ambiguous tolerant match must not pick one.
    expect(await readFile(file, 'utf8')).toContain('return 1')
  })

  it('keeps an exact match exact, with no tolerance in the answer', async () => {
    const file = join(root, 'exact.ts')
    await writeFile(file, 'const a = 1\nconst b = 2\n', 'utf8')

    const result = await run('edit', {
      path: 'exact.ts',
      oldText: 'const b = 2',
      newText: 'const b = 3'
    })

    expect(result.text).toBe('edited exact.ts')
    expect(result.meta?.match).toBeUndefined()
  })
})

describe('repo_map', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-tools-map-'))
    await mkdir(join(root, 'src'), { recursive: true })
    await mkdir(join(root, 'lib'), { recursive: true })
    await mkdir(join(root, 'node_modules', 'dep'), { recursive: true })
    await writeFile(
      join(root, 'src', 'a.ts'),
      'export function alpha() {}\nexport const beta = 1\n',
      'utf8'
    )
    await writeFile(join(root, 'lib', 'b.py'), 'def gamma():\n    pass\n', 'utf8')
    await writeFile(join(root, 'node_modules', 'dep', 'skip.ts'), 'export const nope = 1\n', 'utf8')
    await writeFile(join(root, 'notes.md'), '# not code\n', 'utf8')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('lists declarations with traceable path:line addresses and skips vendor trees', async () => {
    const result = await run('repo_map', {})

    expect(result.text).toContain('src/a.ts:1 alpha')
    expect(result.text).toContain('src/a.ts:2 beta')
    expect(result.text).toContain('lib/b.py:1 gamma')
    expect(result.text).not.toContain('nope')
    expect(result.text).not.toContain('notes.md')
    expect(result.meta).toMatchObject({
      filesScanned: 2,
      filesShown: 2,
      symbols: 3,
      truncated: false
    })
  })

  it('narrows to a query and says so when nothing matches', async () => {
    const narrowed = await run('repo_map', { query: 'gamma' })
    expect(narrowed.text).toContain('lib/b.py:1 gamma')
    expect(narrowed.text).not.toContain('alpha')

    const missed = await run('repo_map', { query: 'zzz-not-here' })
    expect(missed.text).toContain(
      '[no file or symbol matched "zzz-not-here"; showing the outline instead]'
    )
    expect(missed.text).toContain('src/a.ts:1 alpha')
  })

  it('admits when the budget left files out instead of silently shortening the map', async () => {
    // Enough declarations that a 200-character budget cannot hold them all.
    for (let index = 0; index < 8; index += 1) {
      await writeFile(
        join(root, 'src', `module-${index}.ts`),
        Array.from(
          { length: 6 },
          (_, symbol) => `export function symbol${index}x${symbol}() {}`
        ).join('\n'),
        'utf8'
      )
    }

    const result = await run('repo_map', { budget: 200 })
    expect(result.meta?.truncated).toBe(true)
    expect(result.text).toMatch(/repo_map truncated: \d+ file\(s\) did not fit the budget/)
  })
})
