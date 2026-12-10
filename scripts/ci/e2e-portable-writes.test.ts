import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * A spec that writes to `/tmp/...` is a macOS-only spec.
 *
 * `D:\tmp` does not exist on a Windows runner, so `writeFileSync('/tmp/x.txt', …)` throws ENOENT before the
 * assertion under it ever runs. That is what turned the windows-x64 P0 lane red on 2026-12-10 (run
 * 48554371989): a leftover N13 diagnostic dump failed the whole `session-package-invalid-signature` spec,
 * and the certification record carried `electronP0: failed` on a product that was fine.
 *
 * Reading `/tmp/...` is a different matter — several specs point at fixtures produced elsewhere and skip
 * when they are absent. The rule here is only about *writes*: they must go through `os.tmpdir()`,
 * `testInfo.outputPath()`, or the repo's own test-results directory.
 */
const WRITE_WITH_POSIX_TMP = /\b(writeFileSync|appendFileSync|mkdirSync|writeFile)\(\s*['"`]\/tmp\//g

const walk = (directory: string): string[] => {
  const found: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...walk(path))
    else if (entry.name.endsWith('.spec.ts')) found.push(path)
  }
  return found
}

describe('e2e specs write to portable temp paths', () => {
  const specs = walk(resolve('e2e'))
  const offenders = specs
    .map((path) => ({ path, source: readFileSync(path, 'utf8') }))
    .flatMap(({ path, source }) =>
      [...source.matchAll(WRITE_WITH_POSIX_TMP)].map((match) => `${path}: ${match[0]}`)
    )

  it('scans a non-trivial number of specs (so a broken walk cannot pass silently)', () => {
    expect(specs.length).toBeGreaterThan(50)
  })

  it('has no write call with a literal /tmp path', () => {
    expect(offenders).toEqual([])
  })

  it('would catch the defect it is aimed at', () => {
    const sample = "writeFileSync('/tmp/n13-page.txt', body)"
    expect([...sample.matchAll(WRITE_WITH_POSIX_TMP)]).toHaveLength(1)
    // A read is allowed; so is a path built at runtime from os.tmpdir().
    expect([...`readFileSync('/tmp/x')`.matchAll(WRITE_WITH_POSIX_TMP)]).toHaveLength(0)
    expect([...`writeFileSync(join(tmpdir(), 'x'))`.matchAll(WRITE_WITH_POSIX_TMP)]).toHaveLength(0)
  })
})
