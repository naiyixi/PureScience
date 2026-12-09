// The declaration is the only thing standing between `verify` and "all clear" for a check nobody ran, so
// each state it can be in is pinned here — including the ones that must NOT look like `absent`.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resolveVerifyCommand, VERIFY_DECLARATION_PATH } from './workspace-verify'

describe('resolveVerifyCommand', () => {
  let root: string

  const declare = async (contents: string): Promise<void> => {
    await mkdir(join(root, '.purescience'), { recursive: true })
    await writeFile(join(root, VERIFY_DECLARATION_PATH), contents, 'utf8')
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-verify-command-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('reads the declared command and trims it', async () => {
    await declare(JSON.stringify({ command: '  npm run check  ' }))
    await expect(resolveVerifyCommand(root)).resolves.toEqual({
      kind: 'declared',
      command: 'npm run check'
    })
  })

  it('is absent when the workspace declares nothing', async () => {
    await expect(resolveVerifyCommand(root)).resolves.toEqual({ kind: 'absent' })
  })

  it('is absent when the declaration directory exists but the file does not', async () => {
    await mkdir(join(root, '.purescience'), { recursive: true })
    await expect(resolveVerifyCommand(root)).resolves.toEqual({ kind: 'absent' })
  })

  it('carries the parse error instead of pretending nothing was declared', async () => {
    await declare('{ "command": "npm run check" ')
    const resolution = await resolveVerifyCommand(root)
    expect(resolution.kind).toBe('invalid')
    if (resolution.kind !== 'invalid') throw new Error('unreachable')
    expect(resolution.problem).toContain('not valid JSON')
    expect(resolution.problem).toContain('.purescience/verify.json')
  })

  it('rejects a declaration that is not an object', async () => {
    await declare('["npm run check"]')
    const resolution = await resolveVerifyCommand(root)
    expect(resolution).toMatchObject({ kind: 'invalid' })
  })

  it('rejects a missing, non-string or empty command', async () => {
    for (const contents of ['{}', '{"command": 42}', '{"command": ""}', '{"command": "   "}']) {
      await declare(contents)
      const resolution = await resolveVerifyCommand(root)
      expect(resolution.kind, contents).toBe('invalid')
      if (resolution.kind !== 'invalid') throw new Error('unreachable')
      expect(resolution.problem).toContain('command')
    }
  })

  it('rejects an absurdly long command line', async () => {
    await declare(JSON.stringify({ command: `npm run check ${'x'.repeat(600)}` }))
    const resolution = await resolveVerifyCommand(root)
    expect(resolution.kind).toBe('invalid')
    if (resolution.kind !== 'invalid') throw new Error('unreachable')
    expect(resolution.problem).toContain('longer than')
  })
})
