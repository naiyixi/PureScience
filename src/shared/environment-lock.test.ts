import { describe, expect, it } from 'vitest'

import type { EnvironmentLock } from './environment-lock'
import {
  assessLockRestorability,
  buildEnvironmentLock,
  environmentLockFilename,
  serializeEnvironmentLock
} from './environment-lock'
import type { ReproducibilityRecipeEnvironment } from './reproducibility'

const complete: ReproducibilityRecipeEnvironment = {
  name: 'conda: default-python',
  kernelKind: 'python',
  runtimeSource: 'managed',
  runtimeVersion: '3.12.4',
  platform: 'darwin',
  architecture: 'arm64',
  packageCount: 3,
  packages: [
    { name: 'numpy', version: '2.1.0', versionStatus: 'known' },
    { name: 'pandas', version: '2.2.2', versionStatus: 'known' },
    { name: 'scipy', version: '1.14.0', versionStatus: 'known' }
  ],
  captureStatus: 'complete',
  warnings: []
}

const build = (environment: ReproducibilityRecipeEnvironment | null): EnvironmentLock =>
  buildEnvironmentLock({ environment }, '2026-11-30T00:00:00.000Z')

describe('environment lock', () => {
  it('carries a complete environment with no gaps', () => {
    const lock = build(complete)

    expect(lock.gaps).toEqual([])
    expect(lock.packages.map((entry) => entry.name)).toEqual(['numpy', 'pandas', 'scipy'])
    expect(lock.environment.runtimeVersion).toBe('3.12.4')
  })

  it('says which parts of the capture the lock is missing instead of exporting a shorter list quietly', () => {
    const lock = build({
      ...complete,
      captureStatus: 'partial',
      platform: undefined,
      packages: [
        { name: 'numpy', version: '2.1.0', versionStatus: 'known' },
        // 版本未知的包装不回来——它不能混进"能按版本还原"的清单里。它确实是从已安装清单里扫出来的，
        // 所以这条缺口是真的：重建时不知道装哪一版。
        {
          name: 'some-private-wheel',
          versionStatus: 'unknown',
          evidenceSources: ['python-importlib-metadata']
        }
      ]
    })

    expect(lock.packages).toEqual([{ name: 'numpy', version: '2.1.0' }])
    expect(lock.gaps).toEqual(['capture-incomplete', 'platform-missing', 'package-version-missing'])
  })

  it("does not count the kernel's loaded modules as packages with unknown versions", () => {
    // A kernel reports the modules it imported. They have no version and no lock can rebuild them, so they
    // are not a gap in the environment — 2026-12-08: counting them made every session that imported
    // anything report `package-version-missing`, which kept the reproduction grade at R0.
    const lock = build({
      ...complete,
      packages: [
        { name: 'numpy', version: '2.1.0', versionStatus: 'known' },
        {
          name: 'sitecustomize',
          versionStatus: 'unavailable',
          evidenceSources: ['python-kernel-modules']
        }
      ]
    })

    expect(lock.packages).toEqual([{ name: 'numpy', version: '2.1.0' }])
    expect(lock.gaps).toEqual([])
  })

  it('keeps the gap for a record that does not say where an entry came from', () => {
    // Old recipes carry no evidence sources. Silence is not "it was only a module" — it is "we cannot
    // tell", so the conservative reading (a package we cannot pin) is what an old record gets.
    const lock = build({
      ...complete,
      packages: [
        { name: 'numpy', version: '2.1.0', versionStatus: 'known' },
        { name: 'who-knows', versionStatus: 'unknown' }
      ]
    })

    expect(lock.packages).toEqual([{ name: 'numpy', version: '2.1.0' }])
    expect(lock.gaps).toEqual(['package-version-missing'])
  })

  it('still names a module-shaped entry that an inventory scan reported as a real package', () => {
    const lock = build({
      ...complete,
      packages: [
        { name: 'numpy', version: '2.1.0', versionStatus: 'known' },
        {
          name: 'local-build',
          versionStatus: 'unavailable',
          evidenceSources: ['python-importlib-metadata', 'python-kernel-modules']
        }
      ]
    })

    expect(lock.packages).toEqual([{ name: 'numpy', version: '2.1.0' }])
    expect(lock.gaps).toEqual(['package-version-missing'])
  })

  it('exports an empty lock that says nothing was captured rather than no lock at all', () => {
    const lock = build(null)

    expect(lock.gaps).toEqual(['environment-missing'])
    expect(lock.capture.status).toBe('not-captured')
    expect(lock.packages).toEqual([])
  })

  it('is restorable only when the lock is complete and this host matches it', () => {
    const lock = build(complete)

    expect(
      assessLockRestorability(lock, {
        platform: 'darwin',
        kernelKind: 'python',
        runtimeVersion: '3.12.4'
      })
    ).toEqual({ restorable: true })

    expect(assessLockRestorability(lock, { platform: 'win32', kernelKind: 'python' })).toEqual({
      restorable: false,
      gaps: [],
      incompatibilities: ['platform-mismatch']
    })
  })

  it('treats a host that recorded nothing as unproven, not as a match', () => {
    const lock = build({ ...complete, platform: undefined })

    const verdict = assessLockRestorability(lock, { kernelKind: 'python' })

    expect(verdict.restorable).toBe(false)
    expect(verdict).toMatchObject({ incompatibilities: ['platform-unknown'] })
  })

  it('serializes the same lock to the same bytes, whatever order the inventory arrived in', () => {
    const forward = build(complete)
    const reversed = build({
      ...complete,
      packages: [...complete.packages].reverse()
    })

    expect(serializeEnvironmentLock(forward)).toBe(serializeEnvironmentLock(reversed))
    expect(serializeEnvironmentLock(forward).endsWith('\n')).toBe(true)
    expect(JSON.parse(serializeEnvironmentLock(forward)).packages).toHaveLength(3)
  })

  it('names the file after the artifact and the environment, without leaning on either to be clean', () => {
    expect(environmentLockFilename('cos.png', 'conda: default-python')).toBe(
      'cos-conda-default-python.lock.json'
    )
    expect(environmentLockFilename('figure', '   ')).toBe('figure-environment.lock.json')
  })
})
