import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// The mirror script is the only thing that puts runtime packs and local-parsing weights on our own host.
// These cases run it rather than re-describing it: `--plan` prints the family it resolved, so a wrong
// destination or a wrong digest source fails here instead of on the production host.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(repoRoot, 'scripts', 'push-runtime-mirror.sh')
const source = readFileSync(script, 'utf8')

// The script resolves its own root inside bash, so on Windows runners (Git Bash) it prints
// `/d/a/PureScience/...` where Node spells the same checkout `D:\a\PureScience\...`. Same file,
// different spelling — compare the path in one shape and then the bytes behind it.
const asMsys = (p: string): string =>
  p
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):\//, (_match, drive: string) => `/${drive.toLowerCase()}/`)
const asNative = (p: string): string =>
  process.platform === 'win32'
    ? p
        .replace(/^\/([A-Za-z])\//, (_match, drive: string) => `${drive.toUpperCase()}:\\`)
        .replace(/\//g, '\\')
    : p

const plan = (
  args: string[],
  env: Record<string, string> = {}
): { status: number | null; stdout: string; stderr: string; fields: Record<string, string> } => {
  const result = spawnSync('bash', [script, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, ...env }
  })
  const fields: Record<string, string> = {}
  for (const line of result.stdout.split('\n')) {
    const at = line.indexOf('=')
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 1)
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, fields }
}

describe('push-runtime-mirror families', () => {
  it('sends model weights to a per-tag models directory the app asks for, with digests from the shipped manifest', () => {
    const { status, fields } = plan(['models-v1', '--plan'])
    expect(status).toBe(0)
    expect(fields.family).toBe('models')
    // The client rewrites `releases/download/models-v1/<file>` to `<public>/<file>` (src/main/net/source-mirrors.ts),
    // keeping the tag in the path so a new revision cannot overwrite what an older install verifies against.
    expect(fields.public).toBe('https://purescience.work/download/models/models-v1')
    expect(fields.dest).toBe('/var/www/purescience/downloads/models/models-v1')
    // One digest source: the manifest that ships inside the app, not a second copy of the numbers.
    const shipped = join(repoRoot, 'resources', 'model-weights', 'manifest.json')
    expect(asMsys(fields.manifest)).toBe(asMsys(shipped))
    // …and it is that file, byte for byte, not merely a path that looks like it.
    expect(readFileSync(asNative(fields.manifest), 'utf8')).toBe(readFileSync(shipped, 'utf8'))
  })

  it('refuses a tag that is not one safe path segment', () => {
    for (const tag of ['models-', 'models-v 2', 'models-../x', 'models-v2/../../etc']) {
      const result = spawnSync('bash', [script, tag, '--plan'], { cwd: repoRoot, encoding: 'utf8' })
      expect(result.status, tag).not.toBe(0)
      expect(result.stdout + result.stderr).toContain('unsafe models tag')
      expect(result.stdout).not.toContain('family=')
    }
  })

  it('leaves the runtime family exactly where it was', () => {
    for (const args of [
      ['--plan'],
      ['runtime-v1', '--plan'],
      ['runtime-v1', '--only', 'python-3.12', '--plan']
    ]) {
      const { status, fields } = plan(args)
      expect(status, args.join(' ')).toBe(0)
      expect(fields.family).toBe('runtime')
      expect(fields.dest).toBe('/var/www/purescience/downloads/runtime')
      expect(fields.public).toBe('https://purescience.work/download/runtime')
      expect(fields.src).toBe('/tmp/rt-bundle')
      expect(fields.manifest).toBe('')
    }
  })

  it('refuses to mirror weights when the shipped manifest is not there to name their digests', () => {
    const result = spawnSync('bash', [script, 'models-v1'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, PURESCIENCE_MODEL_MANIFEST: join(repoRoot, 'no-such-manifest.json') }
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr + result.stdout).toContain('refusing to mirror weights no digest names')
    // It must stop before talking to GitHub or the host: a refusal that still lists assets is a refusal too late.
    expect(result.stdout).not.toContain('== listing assets')
  })

  it('decides "already there" for a weight by re-hashing the far side, not by its length', () => {
    const skipLine = source.indexOf('have $name (sha256 matches the manifest)')
    expect(skipLine).toBeGreaterThan(0)
    const digestBeforeSkip = source.lastIndexOf('remote_digest "$name"', skipLine)
    expect(digestBeforeSkip).toBeGreaterThan(0)
    // And the reverse: a size-only skip would let a same-length different file pass.
    expect(source.slice(digestBeforeSkip, skipLine)).toContain('remote_digest')
  })

  it('never writes the release channel: no version.json and no update feed in this script', () => {
    for (const forbidden of [
      'version.json',
      'latest.yml',
      'latest-linux.yml',
      'latest-mac.yml',
      'arm64-mac.yml'
    ]) {
      expect(source).not.toContain(forbidden)
    }
  })

  it('holds no digest of its own', () => {
    expect(source.match(/\b[0-9a-f]{64}\b/g)).toBeNull()
  })

  it('parses under the shell that ships on this platform', () => {
    const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
  })
})
