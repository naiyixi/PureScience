import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { PUREBIO_RUNTIME_DEFAULT_BASE_URL } from '../src/main/agent-runtime/runtime-installer'

// The publish script is the only thing that puts the PureBio-agent bundle on the channel the Settings
// card's download key reads. These cases run it against a fixture bundle (`--plan` needs no ssh): the
// public/dest paths are compared with the installer's own constants, so the two sides cannot drift.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(repoRoot, 'scripts', 'push-purebio-runtime.sh')

const ENTRY = "exports.PUREBIO_AGENT_NAME = 'PureBio-agent'\n"
const ENTRY_SHA = createHash('sha256').update(Buffer.from(ENTRY, 'utf8')).digest('hex')

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const makeBundle = (overrides: Record<string, unknown> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ps-purebio-publish-'))
  tempDirs.push(dir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'purebio-agent.cjs'), ENTRY)
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({
      schema: 1,
      name: 'purebio-agent',
      version: '3.2.1',
      entry: 'purebio-agent.cjs',
      sha256: ENTRY_SHA,
      bytes: Buffer.byteLength(ENTRY, 'utf8'),
      exports: ['createPureBioAgent', 'PUREBIO_AGENT_NAME', 'DEFAULT_PUREBIO_SYSTEM_PROMPT'],
      ...overrides
    })
  )
  return dir
}

const run = (
  args: string[],
  bundleDir: string
): { status: number | null; stdout: string; stderr: string; fields: Record<string, string> } => {
  const result = spawnSync('bash', [script, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, PURESCIENCE_PUREBIO_BUNDLE_DIR: bundleDir }
  })
  const fields: Record<string, string> = {}
  for (const line of (result.stdout ?? '').split('\n')) {
    const at = line.indexOf('=')
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1)
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    fields
  }
}

describe('push-purebio-runtime --plan', () => {
  it('names the same channel the installer downloads from and the version the manifest pins', () => {
    const bundle = makeBundle()
    const { status, fields, stderr } = run(['--plan', '--skip-build'], bundle)
    expect(status, stderr).toBe(0)
    // One channel: the script's PUBLIC is the installer's default base URL, the dest is what nginx serves.
    expect(fields.public).toBe(PUREBIO_RUNTIME_DEFAULT_BASE_URL)
    expect(fields.dest).toBe('/var/www/purescience/downloads/purebio-agent')
    expect(fields.version).toBe('3.2.1')
    expect(fields.sha256).toBe(ENTRY_SHA)
    expect(fields.bytes).toBe(String(Buffer.byteLength(ENTRY, 'utf8')))
  })

  it('refuses a version that is not one safe path segment', () => {
    const bundle = makeBundle({ version: '../evil' })
    const { status, stderr } = run(['--plan', '--skip-build'], bundle)
    expect(status, stderr).toBe(1)
    expect(stderr).toContain('unsafe version')
  })

  it('refuses when the entry bytes do not match the manifest', () => {
    const bundle = makeBundle({ sha256: 'a'.repeat(64) })
    const { status, stderr } = run(['--plan', '--skip-build'], bundle)
    expect(status, stderr).toBe(1)
    expect(stderr).toContain('sha256')
  })
})
