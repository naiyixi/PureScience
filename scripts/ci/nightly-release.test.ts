import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  ensureNightlyRelease,
  finalizeNightlyRelease,
  isNotFound,
  nightlyNotes,
  parseTaggedRelease,
  planPrune
} from './nightly-release.mjs'

type Call = { command: string; args: string[] }

const sha256 = (contents: string): string => createHash('sha256').update(contents).digest('hex')

const receiptDirectory = (names: string[]): string => {
  const directory = mkdtempSync(join(tmpdir(), 'nightly-release-'))
  const lines = names.map((name) => `${sha256(name)}  ${name}`).join('\n')
  writeFileSync(join(directory, 'SHA256SUMS.txt'), `${lines}\n`)
  return directory
}

// One injected `gh`, so every API call the script makes is visible and orderable without a network.
const recorder = (
  handler: (call: Call, index: number) => string | Error
): { calls: Call[]; run: (command: string, args: string[]) => string } => {
  const calls: Call[] = []
  const run = (command: string, args: string[]): string => {
    const call = { command, args }
    calls.push(call)
    const result = handler(call, calls.length - 1)
    if (result instanceof Error) throw result
    return result
  }
  return { calls, run }
}

// `execFileSync` shapes: the command on `message`, the API's answer on `stderr`. Reproduced here so
// the naming path is exercised the way a real `gh` failure arrives.
const error404 = Object.assign(
  new Error('Command failed: gh api repos/o/r/releases/tags/nightly'),
  { stderr: 'gh: Not Found (HTTP 404)\n' }
)
const error403 = Object.assign(new Error('Command failed: gh release create nightly'), {
  stderr: 'Resource not accessible by integration — 403\n'
})

const SHA = 'f5887a7e91dfc06d8a889d1a03db83508bf4f2ff'

describe('nightly release notes', () => {
  it('names the commit and the mac warning, in one place', () => {
    const notes = nightlyNotes(SHA)

    expect(notes).toContain(`latest \`main\` (${SHA})`)
    expect(notes).toContain('ad-hoc signed (not notarized)')
    expect(notes).toContain('xattr -dr com.apple.quarantine')
  })
})

describe('ensure', () => {
  it('leaves an existing page untouched', () => {
    const { calls, run } = recorder(() => '{"id":1,"assets":[]}')

    const result = ensureNightlyRelease({ tag: 'nightly', target: SHA, run, log: () => undefined })

    expect(result).toEqual({ created: false, attempt: 1 })
    expect(calls).toHaveLength(1)
    expect(calls[0].args).toEqual(['api', 'repos/naiyixi/PureScience/releases/tags/nightly'])
  })

  it('creates the release when the lookup says it is absent', () => {
    const { calls, run } = recorder((call) =>
      call.args.includes('create') ? 'https://github.com/…/releases/1' : error404
    )

    const result = ensureNightlyRelease({
      tag: 'nightly',
      target: SHA,
      repo: 'o/r',
      run,
      onWait: () => undefined,
      log: () => undefined
    })

    expect(result).toEqual({ created: true, attempt: 1 })
    const create = calls[1].args
    expect(create.slice(0, 3)).toEqual(['release', 'create', 'nightly'])
    expect(create).toContain('--target')
    expect(create[create.indexOf('--target') + 1]).toBe(SHA)
    expect(create).toContain('--prerelease')
    expect(create[create.indexOf('--notes') + 1]).toContain(SHA)
  })

  it('retries the transient failure that produced the 403 instead of reading it as absent', () => {
    // Measured on run 47666194124: create answered `403 Resource not accessible by integration`.
    // A retry with backoff is the whole point — the lookup must not treat that as a reason to
    // create a second release, and the second attempt must reuse the same target.
    let creates = 0
    const waits: number[] = []
    const { calls, run } = recorder((call) => {
      if (!call.args.includes('create')) return error404
      creates += 1
      return creates < 3 ? error403 : 'created'
    })

    const result = ensureNightlyRelease({
      tag: 'nightly',
      target: SHA,
      run,
      attempts: 3,
      onWait: (ms) => waits.push(ms),
      log: () => undefined
    })

    expect(result).toEqual({ created: true, attempt: 3 })
    expect(creates).toBe(3)
    expect(waits).toEqual([2000, 4000])
    // Every retry re-checks presence first: if an earlier attempt actually landed, we must not
    // create over it.
    expect(calls.map((call) => call.args[0])).toEqual([
      'api',
      'release',
      'api',
      'release',
      'api',
      'release'
    ])
  })

  it('fails by name after the retry budget, quoting the API answer', () => {
    const { run } = recorder(() => error403)

    expect(() =>
      ensureNightlyRelease({
        tag: 'nightly',
        target: SHA,
        run,
        attempts: 2,
        onWait: () => undefined,
        log: () => undefined
      })
    ).toThrow(/could not ensure the nightly release after 2 attempt\(s\).*403/)
  })

  it('does not read a 403 lookup as an absent release', () => {
    expect(isNotFound('gh: Not Found (HTTP 404)')).toBe(true)
    expect(isNotFound('Resource not accessible by integration — 403')).toBe(false)
  })
})

describe('finalize', () => {
  const releasePayload = JSON.stringify({
    id: 7,
    assets: [
      { id: 10, name: 'zerolink-purescience-3.1.1-nightly.gdeadbee-mac-arm64.dmg' },
      { id: 11, name: 'SHA256SUMS.txt' }
    ]
  })

  it('drops only what the new receipt does not name', () => {
    expect(
      planPrune(
        ['new.dmg', 'SHA256SUMS.txt'],
        [
          { id: 1, name: 'new.dmg' },
          { id: 2, name: 'SHA256SUMS.txt' },
          { id: 3, name: 'old.dmg' }
        ]
      )
    ).toEqual([{ id: 3, name: 'old.dmg' }])
  })

  it('moves the tag and writes the notes before dropping the previous assets', () => {
    const directory = receiptDirectory(['zerolink-purescience-3.1.1-nightly.gabc1234-win-x64.zip'])
    const { calls, run } = recorder(() => releasePayload)

    const result = finalizeNightlyRelease({
      tag: 'nightly',
      target: SHA,
      directory,
      repo: 'o/r',
      run,
      log: () => undefined
    })

    const patch = calls.findIndex((call) => call.args.includes('PATCH'))
    const update = calls.findIndex((call) => call.args.includes('repos/o/r/releases/7'))
    const drop = calls.findIndex((call) => call.args.includes('DELETE'))
    expect(patch).toBeGreaterThanOrEqual(0)
    expect(update).toBeGreaterThan(patch)
    expect(drop).toBeGreaterThan(update)

    expect(calls[patch].args).toEqual([
      'api',
      '--method',
      'PATCH',
      'repos/o/r/git/refs/tags/nightly',
      '-f',
      `sha=${SHA}`,
      '-F',
      'force=true'
    ])
    // Moving the ref leaves `target_commitish` on the previous commit, so the release object is
    // updated too — body and commitish in one call.
    expect(calls[update].args).toEqual([
      'api',
      '--method',
      'PATCH',
      'repos/o/r/releases/7',
      '-f',
      `target_commitish=${SHA}`,
      '-f',
      `body=${nightlyNotes(SHA)}`
    ])
    expect(calls[drop].args).toEqual(['api', '--method', 'DELETE', 'repos/o/r/releases/assets/10'])
    expect(result).toEqual({
      stale: ['zerolink-purescience-3.1.1-nightly.gdeadbee-mac-arm64.dmg'],
      tagMoved: true,
      notesWritten: true,
      dryRun: false
    })
  })

  it('recreates a missing tag instead of failing a page whose assets are complete', () => {
    const directory = receiptDirectory(['a.zip'])
    // `Array#includes` compares whole elements, and the ref path is one element of `args` — matching
    // on the element, not on a substring, is what makes this handler answer only the ref call.
    const { calls, run } = recorder((call) =>
      call.args.some((arg) => arg.endsWith('/git/refs/tags/nightly')) ? error404 : releasePayload
    )

    const result = finalizeNightlyRelease({
      tag: 'nightly',
      target: SHA,
      directory,
      run,
      log: () => undefined
    })

    expect(result.tagMoved).toBe(true)
    const post = calls.find((call) => call.args.includes('POST'))
    expect(post?.args).toEqual([
      'api',
      '--method',
      'POST',
      'repos/naiyixi/PureScience/git/refs',
      '-f',
      'ref=refs/tags/nightly',
      '-f',
      `sha=${SHA}`
    ])
  })

  it('does not mutate anything on a dry run', () => {
    const directory = receiptDirectory(['a.zip'])
    const { calls, run } = recorder(() => releasePayload)
    const lines: string[] = []

    const result = finalizeNightlyRelease({
      tag: 'nightly',
      target: SHA,
      directory,
      run,
      dryRun: true,
      log: (line) => lines.push(line)
    })

    expect(calls).toHaveLength(1)
    expect(result.tagMoved).toBe(false)
    expect(lines.join('\n')).toContain('dry run: would move nightly')
  })

  it('refuses without a receipt, by name', () => {
    const empty = mkdtempSync(join(tmpdir(), 'nightly-release-empty-'))
    const { run } = recorder(() => releasePayload)

    expect(() =>
      finalizeNightlyRelease({ tag: 'nightly', target: SHA, directory: empty, run })
    ).toThrow(/SHA256SUMS\.txt is missing/)
  })
})

describe('release payload', () => {
  it('keeps asset ids so stale files can be named for deletion', () => {
    expect(
      parseTaggedRelease(JSON.stringify({ id: 3, assets: [{ id: 9, name: 'a.dmg' }] }))
    ).toEqual({
      id: 3,
      assets: [{ id: 9, name: 'a.dmg' }]
    })
    expect(() => parseTaggedRelease('{"id":3}')).toThrow(/no asset list/)
  })
})
