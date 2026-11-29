import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  pickSetupForVersion,
  releasesFromApiJson,
  resolveDrillVersions
} from './windows-install-drill.mjs'

// 这些名字是 2026-11-29 那次红车道的原样产物名（run 46258764159 的 setups 目录）。
const NIGHTLY_SETUP = 'zerolink-purescience-2.33.12-nightly.g4533bd4-win-x64-setup.exe'
const STABLE_SETUPS = [
  'zerolink-purescience-2.33.11-win-x64-setup.exe',
  'zerolink-purescience-2.33.12-win-x64-setup.exe'
]

describe('windows install drill version resolution', () => {
  it('skips the rolling pre-release even when it is the newest entry', () => {
    const resolved = resolveDrillVersions({
      releases: [
        { tag_name: 'nightly', draft: false, prerelease: true },
        { tag_name: 'v2.33.12', draft: false, prerelease: false },
        { tag_name: 'v2.33.11', draft: false, prerelease: false }
      ]
    })
    expect(resolved.oldVersion).toBe('v2.33.11')
    expect(resolved.newVersion).toBe('v2.33.12')
    expect(resolved.source).toBe('repository')
    expect(resolved.eligible).toEqual(['v2.33.12', 'v2.33.11'])
  })

  it('never treats a draft as a version to install', () => {
    const resolved = resolveDrillVersions({
      releases: [
        { tag_name: 'v2.34.0', draft: true, prerelease: false },
        { tag_name: 'v2.33.12', draft: false, prerelease: false },
        { tag_name: 'v2.33.11', draft: false, prerelease: false }
      ]
    })
    expect(resolved.newVersion).toBe('v2.33.12')
    expect(resolved.eligible).not.toContain('v2.34.0')
  })

  it('refuses to drill when fewer than two stable releases exist, naming what it found', () => {
    expect(() =>
      resolveDrillVersions({
        releases: [
          { tag_name: 'nightly', draft: false, prerelease: true },
          { tag_name: 'v2.33.12', draft: false, prerelease: false }
        ]
      })
    ).toThrow(/found 1 \(v2\.33\.12\)/)
  })

  it('keeps an explicitly pinned pair exactly as given', () => {
    const resolved = resolveDrillVersions({
      releases: [{ tag_name: 'v2.33.12', draft: false, prerelease: false }],
      oldVersion: 'v2.33.9',
      newVersion: 'v2.33.12'
    })
    expect(resolved.oldVersion).toBe('v2.33.9')
    expect(resolved.newVersion).toBe('v2.33.12')
    expect(resolved.source).toBe('input')
  })

  it('fills the missing side of a half-pinned pair from the repository', () => {
    const resolved = resolveDrillVersions({
      releases: [
        { tag_name: 'v2.33.12', draft: false, prerelease: false },
        { tag_name: 'v2.33.11', draft: false, prerelease: false }
      ],
      newVersion: 'v2.33.10'
    })
    expect(resolved.oldVersion).toBe('v2.33.11')
    expect(resolved.newVersion).toBe('v2.33.10')
  })

  it('reads only the three fields it judges from the API payload', () => {
    expect(
      releasesFromApiJson([
        { tag_name: 'nightly', draft: false, prerelease: true, assets: [{ name: 'x' }] }
      ])
    ).toEqual([{ tag_name: 'nightly', draft: false, prerelease: true }])
  })
})

describe('windows install drill installer selection', () => {
  it('picks the plain installer and not the nightly build of the same base version', () => {
    expect(pickSetupForVersion([NIGHTLY_SETUP, ...STABLE_SETUPS], 'v2.33.12')).toBe(
      'zerolink-purescience-2.33.12-win-x64-setup.exe'
    )
  })

  it('returns nothing when the only asset for that base version carries a nightly suffix', () => {
    // 这就是 2026-11-29 那次红的形状：子串匹配会挑中它，逐字锚定则不会。
    expect(pickSetupForVersion([NIGHTLY_SETUP], 'v2.33.12')).toBeNull()
  })

  it('does not match a name where the version is only a tail of a longer number', () => {
    // `12.33.12` 里确实含着 `2.33.12`，但它前面是数字不是分隔符 —— 逐字锚定不认。
    expect(
      pickSetupForVersion(['zerolink-purescience-12.33.12-win-x64-setup.exe'], '3.12')
    ).toBeNull()
    expect(
      pickSetupForVersion(['zerolink-purescience-12.33.12-win-x64-setup.exe'], '2.33.12')
    ).toBeNull()
  })

  it('refuses an ambiguous directory instead of picking one at random', () => {
    expect(() =>
      pickSetupForVersion(
        ['a-2.33.12-win-x64-setup.exe', 'b-2.33.12-win-x64-setup.exe'],
        'v2.33.12'
      )
    ).toThrow(/ambiguous installers/)
  })

  it('tolerates the version being written without the v prefix', () => {
    expect(pickSetupForVersion(STABLE_SETUPS, '2.33.11')).toBe(
      'zerolink-purescience-2.33.11-win-x64-setup.exe'
    )
  })
})

describe('windows install drill CLI', () => {
  it('prints the pair in the KEY=VALUE form the workflow appends to GITHUB_ENV', () => {
    const dir = mkdtempSync(join(tmpdir(), 'win-drill-'))
    try {
      const releasesFile = join(dir, 'releases.json')
      writeFileSync(
        releasesFile,
        JSON.stringify([
          { tag_name: 'nightly', draft: false, prerelease: true },
          { tag_name: 'v2.33.12', draft: false, prerelease: false },
          { tag_name: 'v2.33.11', draft: false, prerelease: false }
        ])
      )
      const result = spawnSync(
        process.execPath,
        ['scripts/verify/windows-install-drill.mjs', 'resolve', '--releases', releasesFile],
        { encoding: 'utf8', cwd: process.cwd() }
      )
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('OLD_VERSION=v2.33.11\nNEW_VERSION=v2.33.12\n')
      expect(result.stderr).toContain('v2.33.11 -> v2.33.12')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits non-zero with the reason when no pair can be resolved', () => {
    const dir = mkdtempSync(join(tmpdir(), 'win-drill-'))
    try {
      const releasesFile = join(dir, 'releases.json')
      writeFileSync(
        releasesFile,
        JSON.stringify([{ tag_name: 'nightly', draft: false, prerelease: true }])
      )
      const result = spawnSync(
        process.execPath,
        ['scripts/verify/windows-install-drill.mjs', 'resolve', '--releases', releasesFile],
        { encoding: 'utf8', cwd: process.cwd() }
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('need two published releases')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prints the absolute installer path the download step exports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'win-drill-'))
    try {
      writeFileSync(join(dir, NIGHTLY_SETUP), 'nightly')
      writeFileSync(join(dir, 'zerolink-purescience-2.33.12-win-x64-setup.exe'), 'stable')
      const result = spawnSync(
        process.execPath,
        ['scripts/verify/windows-install-drill.mjs', 'pick', '--dir', dir, '--version', 'v2.33.12'],
        { encoding: 'utf8', cwd: process.cwd() }
      )
      expect(result.status).toBe(0)
      expect(result.stdout.trim()).toBe(join(dir, 'zerolink-purescience-2.33.12-win-x64-setup.exe'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
