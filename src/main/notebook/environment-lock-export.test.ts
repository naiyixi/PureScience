import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  assessLockText,
  exportEnvironmentLock,
  listCachedPackageFiles
} from './environment-lock-export'
import { envPrefix, pythonBin, rBin } from './runtime-paths'

const LINE =
  'https://conda.anaconda.org/conda-forge/osx-arm64/_openmp_mutex-4.5-7_kmp_llvm.conda#a44032f282e7d2acdeb1c240308052dd'
const LINE_TWO =
  'https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge/noarch/_python_abi3_support-1.0-hd8ed1ab_3.conda#3845f3d75991bae0fb90884662f4327c'
const LISTING = `# This file may be used to create an environment
@EXPLICIT
${LINE}
${LINE_TWO}
`

const roots: string[] = []

const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'ps-lock-export-'))
  roots.push(root)
  return root
}

/** An environment prefix that looks installed: conda-meta plus the interpreter the caller would use. */
const makeEnvironment = (
  root: string,
  name: string,
  interpreter: 'python' | 'r' | 'none'
): string => {
  // Ask the product where the prefix lives instead of assuming `envs/<name>`: on Windows the default
  // environments live in reserved short directories, so a hand-built path made every case report
  // `no-environment` there while macOS passed.
  const prefix = envPrefix(root, name)
  mkdirSync(join(prefix, 'conda-meta'), { recursive: true })
  if (interpreter === 'none') return prefix
  // Put the interpreter where the exporter actually looks for it on THIS host: `bin/python` on Unix,
  // `python.exe` at the prefix root on Windows. Hand-building `bin/python` passed on macOS and failed
  // every case on the Windows shard — the fixture, not the exporter, was wrong.
  const bin = interpreter === 'python' ? pythonBin(prefix) : rBin(prefix)
  mkdirSync(dirname(bin), { recursive: true })
  writeFileSync(bin, '')
  return prefix
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('exportEnvironmentLock', () => {
  it('asks the product for the prefix, because Windows renames the default environments', () => {
    // Why the fixture above goes through `envPrefix`: on Windows the default python/R environments live
    // in reserved short directories. A fixture that assumes `envs/<name>` reports `no-environment` for
    // every case there, which is exactly how this file failed its first Windows shard.
    const root = makeRoot()
    expect(envPrefix(root, 'kras-chart', 'win32')).toBe(join(root, 'envs', 'kras-chart'))
    expect(envPrefix(root, 'default-python', 'win32')).not.toBe(
      join(root, 'envs', 'default-python')
    )
  })

  it('exports what micromamba lists, and reports the cache the way an importer would read it', async () => {
    const root = makeRoot()
    const prefix = makeEnvironment(root, 'default-python', 'python')
    const capture = vi.fn(async () => LISTING)

    const result = await exportEnvironmentLock(
      {
        runtimeRoot: root,
        resolveMicromamba: () => '/opt/homebrew/bin/micromamba',
        capture,
        listCachedFiles: async () => ['_openmp_mutex-4.5-7_kmp_llvm.conda']
      },
      { name: 'default-python', languages: ['python'] }
    )

    expect(capture).toHaveBeenCalledWith([
      '/opt/homebrew/bin/micromamba',
      '--no-rc',
      'list',
      '--prefix',
      prefix,
      '--explicit',
      '--md5'
    ])
    expect(result.status).toBe('exported')
    if (result.status !== 'exported') return
    // The saved text is the listing normalized to its package lines: the `#` banner micromamba prints is
    // commentary about the file, not part of what a restore reads.
    expect(result.lockText.split('\n').filter((line) => line !== '')).toEqual([
      '@EXPLICIT',
      LINE,
      LINE_TWO
    ])
    expect(result.packageCount).toBe(2)
    expect(result.language).toBe('python')
    expect(result.prefix).toBe(prefix)
    expect(result.restore).toEqual({
      total: 2,
      cached: 1,
      missing: ['_python_abi3_support-1.0-hd8ed1ab_3.conda'],
      offlineRestorable: false
    })
  })

  it('says no micromamba is available instead of exporting an empty lock', async () => {
    const root = makeRoot()
    makeEnvironment(root, 'default-python', 'python')
    const capture = vi.fn(async () => LISTING)

    const result = await exportEnvironmentLock(
      {
        runtimeRoot: root,
        resolveMicromamba: () => undefined,
        capture,
        listCachedFiles: async () => []
      },
      { name: 'default-python', languages: ['python'] }
    )

    expect(capture).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: 'unavailable', reason: 'micromamba-missing' })
  })

  it('distinguishes "no such environment" from "that environment has no interpreter yet"', async () => {
    const root = makeRoot()
    const deps = {
      runtimeRoot: root,
      resolveMicromamba: () => '/opt/homebrew/bin/micromamba',
      capture: vi.fn(async () => LISTING),
      listCachedFiles: async () => []
    }

    const absent = await exportEnvironmentLock(deps, { name: 'nobody', languages: ['python'] })
    expect(absent).toMatchObject({ status: 'unavailable', reason: 'no-environment' })

    makeEnvironment(root, 'empty-env', 'none')
    const noInterpreter = await exportEnvironmentLock(deps, {
      name: 'empty-env',
      languages: ['python']
    })
    expect(noInterpreter).toMatchObject({ status: 'unavailable', reason: 'no-interpreter' })
  })

  it('falls through to the other language when the first one is not installed there', async () => {
    const root = makeRoot()
    const prefix = makeEnvironment(root, 'mixed', 'r')
    const capture = vi.fn(async () => LISTING)

    const result = await exportEnvironmentLock(
      {
        runtimeRoot: root,
        resolveMicromamba: () => '/opt/homebrew/bin/micromamba',
        capture,
        listCachedFiles: async () => [
          '_openmp_mutex-4.5-7_kmp_llvm.conda',
          '_python_abi3_support-1.0-hd8ed1ab_3.conda'
        ]
      },
      { name: 'mixed', languages: ['python', 'r'] }
    )

    expect(result.status).toBe('exported')
    if (result.status !== 'exported') return
    expect(result.language).toBe('r')
    expect(result.prefix).toBe(prefix)
    expect(result.restore.offlineRestorable).toBe(true)
  })

  it('refuses a listing it cannot read rather than saving it as a lock', async () => {
    const root = makeRoot()
    makeEnvironment(root, 'default-python', 'python')

    const result = await exportEnvironmentLock(
      {
        runtimeRoot: root,
        resolveMicromamba: () => '/opt/homebrew/bin/micromamba',
        capture: async () => 'something went wrong\n',
        listCachedFiles: async () => []
      },
      { name: 'default-python', languages: ['python'] }
    )

    expect(result).toMatchObject({ status: 'unavailable', reason: 'malformed-lock' })
  })

  it('names an empty listing as empty, not as malformed', async () => {
    const root = makeRoot()
    makeEnvironment(root, 'default-python', 'python')

    const result = await exportEnvironmentLock(
      {
        runtimeRoot: root,
        resolveMicromamba: () => '/opt/homebrew/bin/micromamba',
        capture: async () => '@EXPLICIT\n',
        listCachedFiles: async () => []
      },
      { name: 'default-python', languages: ['python'] }
    )

    expect(result).toMatchObject({ status: 'unavailable', reason: 'empty-lock' })
  })

  it('reports a failing capture as the reason it could not produce a lock', async () => {
    const root = makeRoot()
    makeEnvironment(root, 'default-python', 'python')

    const result = await exportEnvironmentLock(
      {
        runtimeRoot: root,
        resolveMicromamba: () => '/opt/homebrew/bin/micromamba',
        capture: async () => {
          throw new Error('micromamba exited 1')
        },
        listCachedFiles: async () => []
      },
      { name: 'default-python', languages: ['python'] }
    )

    expect(result).toMatchObject({
      status: 'unavailable',
      reason: 'malformed-lock',
      detail: 'micromamba exited 1'
    })
  })
})

describe('assessLockText', () => {
  it('answers the import pre-flight from the cache alone', async () => {
    const assessment = await assessLockText(
      { listCachedFiles: async () => ['_openmp_mutex-4.5-7_kmp_llvm.conda'] },
      LISTING
    )

    expect(assessment).toEqual({
      status: 'assessed',
      total: 2,
      cached: 1,
      missing: ['_python_abi3_support-1.0-hd8ed1ab_3.conda'],
      offlineRestorable: false
    })
  })

  it('refuses text that is not a lock at all', async () => {
    const assessment = await assessLockText({ listCachedFiles: async () => [] }, 'hello\n')

    expect(assessment).toMatchObject({ status: 'refused', reason: 'malformed' })
  })

  it('treats an unreadable cache as an empty one rather than failing the pre-flight', async () => {
    const assessment = await assessLockText(
      {
        listCachedFiles: async () => {
          throw new Error('cache directory is not there')
        }
      },
      LISTING
    )

    expect(assessment).toMatchObject({ status: 'assessed', cached: 0 })
  })
})

describe('listCachedPackageFiles', () => {
  // The list decides `offlineRestorable`, so where it looks IS the claim. micromamba keeps tarballs under
  // pkgs/<protocol>/<host>/<channel>/<subdir>/, and reading only the top level made a machine holding every
  // tarball report "0 cached, 498 missing" (measured on default-python: 1168 .conda files, 3 top-level
  // entries). Both layouts therefore have to be read.
  it('counts the flat layout the app seeds bundles into', () => {
    const cache = join(makeRoot(), 'pkgs')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'numpy-2.1.0-py312h1.conda'), '')

    expect(listCachedPackageFiles(cache)).toEqual(['numpy-2.1.0-py312h1.conda'])
  })

  it('counts tarballs micromamba keeps under its protocol directories', () => {
    const cache = join(makeRoot(), 'pkgs')
    const nested = join(
      cache,
      'https',
      'mirrors.tuna.tsinghua.edu.cn',
      'anaconda',
      'cloud',
      'conda-forge',
      'osx-arm64'
    )
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'openssl-3.6.5-h55eecbc_0.conda'), '')
    mkdirSync(join(cache, 'cache'), { recursive: true })
    writeFileSync(join(cache, 'cache', '039824cd.json'), '{}')

    expect(listCachedPackageFiles(cache)).toContain('openssl-3.6.5-h55eecbc_0.conda')
  })

  it('ignores dot entries and does not follow symlinks', () => {
    const root = makeRoot()
    const cache = join(root, 'pkgs')
    mkdirSync(cache, { recursive: true })
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere, { recursive: true })
    writeFileSync(join(elsewhere, 'planted-1.0-0.conda'), '')
    writeFileSync(join(cache, '.hidden.conda'), '')
    symlinkSync(elsewhere, join(cache, 'linked'))

    expect(listCachedPackageFiles(cache)).toEqual([])
  })

  it('answers an absent cache with an empty list instead of throwing', () => {
    expect(listCachedPackageFiles(join(makeRoot(), 'nope'))).toEqual([])
  })
})
