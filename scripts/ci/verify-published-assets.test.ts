import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  expectedAssets,
  parseRelease,
  parseSums,
  planVerification,
  readReceipt,
  verifyPublishedAssets
} from './verify-published-assets.mjs'

const sha256 = (contents: string): string => createHash('sha256').update(contents).digest('hex')

const installer = (name: string, contents: string): string => `${sha256(contents)}  ${name}`

// One fake release served through an injected `gh`, so the repair path is exercised without a network.
const fakeRelease = (
  files: Map<string, string>,
  overrides: { omit?: string[] } = {}
): Map<string, { size: number; digest: string | null }> => {
  const assets = new Map<string, { size: number; digest: string | null }>()
  for (const [name, contents] of files) {
    if (overrides.omit?.includes(name)) continue
    assets.set(name, { size: Buffer.byteLength(contents), digest: `sha256:${sha256(contents)}` })
  }
  return assets
}

const releasePayload = (assets: Map<string, { size: number; digest: string | null }>): string =>
  JSON.stringify({
    tag_name: 'nightly',
    assets: [...assets].map(([name, asset]) => ({ name, ...asset }))
  })

const artifactsDirectory = (files: Map<string, string>): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nightly-assets-'))
  for (const [name, contents] of files) writeFileSync(join(directory, name), contents)
  return directory
}

const PUBLISHED = new Map([
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-mac-arm64.dmg', 'arm64 dmg'],
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-mac-arm64.zip', 'arm64 zip'],
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-mac-x64.dmg', 'x64 dmg'],
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-mac-x64.zip', 'x64 zip'],
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-win-x64-setup.exe', 'win setup'],
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-win-x64.zip', 'win zip'],
  ['zerolink-purescience-3.1.1-nightly.ge4f3187-linux-x86_64.AppImage', 'appimage'],
  ['zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb', 'deb']
])

const withReceipts = (files: Map<string, string>): Map<string, string> => {
  const sums = [...files].map(([name, contents]) => installer(name, contents)).join('\n')
  const all = new Map(files)
  all.set('SHA256SUMS.txt', `${sums}\n`)
  all.set('RELEASE-CERTIFICATION.json', '{"sourceSha":"e4f318758"}')
  return all
}

describe('nightly asset receipt', () => {
  it('reads sha256sum lines, both the text and binary markers', () => {
    const sums = parseSums(
      `${'a'.repeat(64)}  mac-arm64.dmg\n${'b'.repeat(64)} *win-x64.zip\n\n${'c'.repeat(64)}  app.deb\r\n`
    )

    expect([...sums.entries()]).toEqual([
      ['mac-arm64.dmg', 'a'.repeat(64)],
      ['win-x64.zip', 'b'.repeat(64)],
      ['app.deb', 'c'.repeat(64)]
    ])
  })

  it('refuses a line it cannot read, by line number', () => {
    // Fail closed: a receipt this script cannot parse must not read as "nothing to verify".
    expect(() => parseSums(`${'a'.repeat(64)}  ok.dmg\nnot a checksum line\n`)).toThrow(
      /SHA256SUMS\.txt line 2 is not a sha256sum line/
    )
  })

  it('requires the receipt and the certification record even though the sums cannot name them', () => {
    const sums = new Map([['app.deb', 'a'.repeat(64)]])

    expect(expectedAssets(sums)).toEqual([
      'RELEASE-CERTIFICATION.json',
      'SHA256SUMS.txt',
      'app.deb'
    ])
  })

  it('names a file the receipt promises but the release does not carry', () => {
    // The 2026-12-05 shape: run 47551863483 uploaded eight of nine and left the .deb out.
    const files = withReceipts(PUBLISHED)
    const sums = parseSums(files.get('SHA256SUMS.txt') ?? '')
    const assets = fakeRelease(files, {
      omit: ['zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb']
    })

    const { problems } = planVerification({
      expected: expectedAssets(sums),
      sums,
      local: new Map(),
      assets
    })

    expect(problems).toEqual([
      {
        name: 'zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb',
        reason: 'missing from the release'
      }
    ])
  })

  it('names a truncated upload by size and a re-uploaded file by digest', () => {
    const local = new Map([
      ['app.dmg', { size: 100, sha256: 'a'.repeat(64) }],
      ['app.zip', { size: 200, sha256: 'b'.repeat(64) }],
      ['app.deb', { size: 300, sha256: 'c'.repeat(64) }]
    ])
    const assets = new Map([
      ['app.dmg', { size: 99, digest: `sha256:${'a'.repeat(64)}` }],
      ['app.zip', { size: 200, digest: `sha256:${'d'.repeat(64)}` }],
      ['app.deb', { size: 300, digest: `sha256:${'c'.repeat(64)}` }]
    ])

    const { problems } = planVerification({
      expected: ['app.dmg', 'app.zip', 'app.deb'],
      sums: new Map(),
      local,
      assets
    })

    expect(problems).toEqual([
      { name: 'app.dmg', reason: 'size differs from the local artifact (release 99, local 100)' },
      {
        name: 'app.zip',
        reason: `sha256 differs (release ${'d'.repeat(16)}…, receipt ${'b'.repeat(16)}…)`
      }
    ])
  })

  it('says "digest not verified" rather than calling an unreported digest a match', () => {
    const { problems, unverified } = planVerification({
      expected: ['app.dmg'],
      sums: new Map([['app.dmg', 'a'.repeat(64)]]),
      local: new Map(),
      assets: new Map([['app.dmg', { size: 10, digest: null }]])
    })

    expect(problems).toEqual([])
    expect(unverified).toEqual([
      { name: 'app.dmg', reason: 'the release payload reports no digest' }
    ])
  })

  it('reports a release payload without an asset list instead of reading it as empty', () => {
    expect(() => parseRelease('{"tag_name":"nightly"}')).toThrow(/carries no asset list/)
  })
})

describe('nightly asset verification', () => {
  it('re-uploads the one file the publish step dropped, then passes', () => {
    const files = withReceipts(PUBLISHED)
    const directory = artifactsDirectory(files)
    const missing = 'zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb'
    let assets = fakeRelease(files, { omit: [missing] })
    const uploads: string[][] = []
    const lines: string[] = []

    const result = verifyPublishedAssets({
      tag: 'nightly',
      directory,
      repo: 'naiyixi/PureScience',
      run: (command, args) => {
        if (command === 'gh' && args[0] === 'api') return releasePayload(assets)
        if (command === 'gh' && args[0] === 'release') {
          uploads.push(args)
          assets = fakeRelease(files)
          return ''
        }
        throw new Error(`unexpected command: ${command} ${args.join(' ')}`)
      },
      onWait: () => undefined,
      log: (line) => lines.push(line)
    })

    expect(result.ok).toBe(true)
    expect(result.repaired).toEqual([missing])
    expect(uploads).toEqual([
      [
        'release',
        'upload',
        'nightly',
        join(directory, missing),
        '--clobber',
        '--repo',
        'naiyixi/PureScience'
      ]
    ])
    expect(lines).toContain(
      `nightly assets: ${result.expected.length}/${result.expected.length} present and matching (1 re-uploaded)`
    )
  })

  it('fails by name when the re-upload cannot land, and only after the bounded attempts', () => {
    const files = withReceipts(PUBLISHED)
    const directory = artifactsDirectory(files)
    const missing = 'zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb'
    const assets = fakeRelease(files, { omit: [missing] })
    let attempts = 0

    const result = verifyPublishedAssets({
      tag: 'nightly',
      directory,
      run: (command, args) => {
        if (command === 'gh' && args[0] === 'api') return releasePayload(assets)
        attempts += 1
        throw new Error('HTTP 502: other side closed')
      },
      onWait: () => undefined,
      log: () => undefined
    })

    expect(result.ok).toBe(false)
    expect(attempts).toBe(3)
    expect(result.problems).toEqual([{ name: missing, reason: 'missing from the release' }])
  })

  it('can verify without touching the release', () => {
    const files = withReceipts(PUBLISHED)
    const directory = artifactsDirectory(files)
    const assets = fakeRelease(files, {
      omit: ['zerolink-purescience_3.1.1-nightly.ge4f3187_amd64.deb']
    })
    const calls: string[] = []

    const result = verifyPublishedAssets({
      tag: 'nightly',
      directory,
      allowRepair: false,
      run: (command, args) => {
        calls.push([command, ...args].join(' '))
        return releasePayload(assets)
      },
      log: () => undefined
    })

    expect(result.ok).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/^gh api repos\/naiyixi\/PureScience\/releases\/tags\/nightly$/)
  })

  it('refuses to verify against a directory with no receipt', () => {
    const directory = mkdtempSync(join(tmpdir(), 'nightly-assets-empty-'))

    expect(() => readReceipt(directory)).toThrow(
      /SHA256SUMS\.txt is missing from .*: the publish step/
    )
  })
})

// A stable release uploads through the same action, and it also uploads files no receipt can describe:
// the version manifest the download page reads and the five feeds a client polls for updates. Those are
// the assets whose silent loss turns into "installed but never updates", so release mode demands them.
const RELEASE_FEEDS = new Map([
  ['version.json', '{"version":"3.2.0"}'],
  ['latest.yml', 'version: 3.2.0'],
  ['latest-linux.yml', 'version: 3.2.0'],
  ['latest-mac.yml', 'version: 3.2.0'],
  ['arm64-mac.yml', 'version: 3.2.0'],
  ['x64-mac.yml', 'version: 3.2.0']
])

const releaseFiles = (extra: Map<string, string> = new Map()): Map<string, string> =>
  withReceipts(new Map([...PUBLISHED, ...RELEASE_FEEDS, ...extra]))

describe('release asset verification', () => {
  it('demands the version manifest and all five feeds beside the receipted installers', () => {
    const files = releaseFiles()
    const directory = artifactsDirectory(files)
    const assets = fakeRelease(files)
    const lines: string[] = []

    const result = verifyPublishedAssets({
      tag: 'v3.2.0',
      directory,
      requirePublished: true,
      run: () => releasePayload(assets),
      log: (line) => lines.push(line)
    })

    expect(result.ok).toBe(true)
    expect(result.expected).toEqual(
      expect.arrayContaining([
        'version.json',
        'latest.yml',
        'latest-linux.yml',
        'latest-mac.yml',
        'arm64-mac.yml',
        'x64-mac.yml'
      ])
    )
    expect(lines).toContain(
      `release assets: ${result.expected.length}/${result.expected.length} present and matching`
    )
  })

  it('re-uploads a dropped feed from the artifacts directory', () => {
    const files = releaseFiles()
    const directory = artifactsDirectory(files)
    let assets = fakeRelease(files, { omit: ['latest.yml'] })
    const uploads: string[][] = []

    const result = verifyPublishedAssets({
      tag: 'v3.2.0',
      directory,
      requirePublished: true,
      run: (command, args) => {
        if (command === 'gh' && args[0] === 'api') return releasePayload(assets)
        uploads.push(args)
        assets = fakeRelease(files)
        return ''
      },
      onWait: () => undefined,
      log: () => undefined
    })

    expect(result.ok).toBe(true)
    expect(result.repaired).toEqual(['latest.yml'])
    expect(uploads).toHaveLength(1)
    expect(uploads[0]).toContain(join(directory, 'latest.yml'))
    expect(uploads[0]).toContain('v3.2.0')
  })

  it('fails by name when a promised file was never produced', () => {
    const filesForBuild = new Map([...releaseFiles()])
    filesForBuild.delete('latest.yml')
    const directory = artifactsDirectory(filesForBuild)
    const assets = fakeRelease(filesForBuild)

    const result = verifyPublishedAssets({
      tag: 'v3.2.0',
      directory,
      requirePublished: true,
      run: () => releasePayload(assets),
      log: () => undefined
    })

    expect(result.ok).toBe(false)
    expect(result.problems).toContainEqual({
      name: 'latest.yml',
      reason:
        'the publish step uploads latest.yml, but neither the artifacts directory nor the release has it'
    })
    expect(result.repaired).toEqual([])
  })

  it('demands a blockmap only when the artifacts directory produced one', () => {
    const withBlockmap = releaseFiles(
      new Map([['zerolink-purescience-3.2.0-win-x64-setup.exe.blockmap', 'blockmap']])
    )
    const withoutBlockmap = releaseFiles()

    const directoryWith = artifactsDirectory(withBlockmap)
    const directoryWithout = artifactsDirectory(withoutBlockmap)
    const assetsWith = fakeRelease(withBlockmap)
    const assetsWithout = fakeRelease(withoutBlockmap)

    const first = verifyPublishedAssets({
      tag: 'v3.2.0',
      directory: directoryWith,
      requirePublished: true,
      run: () => releasePayload(assetsWith),
      log: () => undefined
    })
    const second = verifyPublishedAssets({
      tag: 'v3.2.0',
      directory: directoryWithout,
      requirePublished: true,
      run: () => releasePayload(assetsWithout),
      log: () => undefined
    })

    expect(first.ok).toBe(true)
    expect(first.expected).toContain('zerolink-purescience-3.2.0-win-x64-setup.exe.blockmap')
    expect(second.ok).toBe(true)
    expect(second.expected).not.toContain('zerolink-purescience-3.2.0-win-x64-setup.exe.blockmap')
  })
})
