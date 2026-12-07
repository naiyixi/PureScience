import { describe, expect, it, vi } from 'vitest'

import {
  commitForTag,
  judgeReleaseRecord,
  resolveReleaseTarget,
  verifyReleaseRecord
} from './release-record-commit.mjs'

const TAG_COMMIT = 'c1dade3029dcfe5addf8458c3658923c592eefa9'
const HEAD = 'd5a97e6ba36cdb89a3a89d0cf1c55c39ff483bea'

const runReturning = (answers: Record<string, string>): ReturnType<typeof vi.fn> => {
  return vi.fn((command: string, args: string[]) => {
    for (const [needle, answer] of Object.entries(answers)) {
      if (args.join(' ').includes(needle)) return answer
    }
    throw new Error(`unexpected gh call: ${command} ${args.join(' ')}`)
  })
}

const notFound = (): Error => {
  const error = Object.assign(new Error('Command failed: gh api'), {
    stderr: 'gh: Not Found (HTTP 404)\n'
  })
  return error
}

describe('commitForTag', () => {
  it('asks the commits endpoint, which dereferences an annotated tag to its commit', () => {
    const run = runReturning({ [`commits/v3.1.1`]: `${TAG_COMMIT}\n` })
    expect(commitForTag({ tag: 'v3.1.1', repo: 'o/r', run })).toBe(TAG_COMMIT)
    expect(run.mock.calls[0]?.[1]).toEqual(['api', 'repos/o/r/commits/v3.1.1', '--jq', '.sha'])
  })

  it('returns null only for a tag that does not exist yet', () => {
    const run = vi.fn(() => {
      throw notFound()
    })
    expect(commitForTag({ tag: 'v9.9.9', repo: 'o/r', run })).toBeNull()
  })

  it('does not read a 403 as "there is no tag"', () => {
    const run = vi.fn(() => {
      throw Object.assign(new Error('Command failed: gh api'), {
        stderr: 'gh: Resource not accessible by integration (HTTP 403)\n'
      })
    })
    expect(() => commitForTag({ tag: 'v3.1.1', repo: 'o/r', run })).toThrow(
      /could not resolve tag v3\.1\.1.*403/
    )
  })
})

describe('resolveReleaseTarget', () => {
  it("names an existing tag's own commit, never the branch the run started from", () => {
    const run = runReturning({ 'commits/v3.1.1': TAG_COMMIT })
    const log = vi.fn()
    expect(resolveReleaseTarget({ tag: 'v3.1.1', headSha: HEAD, repo: 'o/r', run, log })).toEqual({
      sha: TAG_COMMIT,
      source: 'tag'
    })
    expect(log).toHaveBeenCalledWith(`release record: v3.1.1 resolves to ${TAG_COMMIT}`)
  })

  it('falls back to the commit being built when the release has to create the tag', () => {
    const run = vi.fn(() => {
      throw notFound()
    })
    const log = vi.fn()
    expect(resolveReleaseTarget({ tag: 'v4.0.0', headSha: HEAD, repo: 'o/r', run, log })).toEqual({
      sha: HEAD,
      source: 'built'
    })
    expect(log).toHaveBeenCalledWith(
      `release record: v4.0.0 does not exist yet — the release will create it at ${HEAD}`
    )
  })

  it('refuses to resolve without the commit being built', () => {
    expect(() => resolveReleaseTarget({ tag: 'v4.0.0', headSha: '', run: vi.fn() })).toThrow(
      /needs the commit being built/
    )
  })
})

describe('judgeReleaseRecord', () => {
  it('passes only when the record names the tag commit exactly', () => {
    expect(judgeReleaseRecord({ recorded: TAG_COMMIT, tagCommit: TAG_COMMIT })).toEqual({
      ok: true,
      reason: `the record names the tag's commit ${TAG_COMMIT}`
    })
  })

  it('names a branch as a branch — the live v3.0.0/v3.1.1 reading', () => {
    const verdict = judgeReleaseRecord({ recorded: 'main', tagCommit: TAG_COMMIT })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toContain('records the ref "main", not a commit')
    expect(verdict.reason).toContain(TAG_COMMIT)
  })

  it('names a different commit as a mismatch, not as a branch', () => {
    const verdict = judgeReleaseRecord({ recorded: HEAD, tagCommit: TAG_COMMIT })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe(`the release records ${HEAD}, but the tag points at ${TAG_COMMIT}`)
  })

  it('fails closed when the release records nothing', () => {
    expect(judgeReleaseRecord({ recorded: '', tagCommit: TAG_COMMIT })).toEqual({
      ok: false,
      reason: 'the release records no target_commitish at all'
    })
  })
})

describe('verifyReleaseRecord', () => {
  it('reads the page back and throws the named reason on a ref name', () => {
    const run = runReturning({
      'releases/tags/v3.1.1': 'main\n',
      'commits/v3.1.1': TAG_COMMIT
    })
    expect(() => verifyReleaseRecord({ tag: 'v3.1.1', repo: 'o/r', run, log: vi.fn() })).toThrow(
      /records the ref "main"/
    )
    expect(run).toHaveBeenCalledWith('gh', [
      'api',
      'repos/o/r/releases/tags/v3.1.1',
      '--jq',
      '.target_commitish'
    ])
  })

  it('returns both readings when they agree', () => {
    const run = runReturning({
      'releases/tags/v3.1.1': `${TAG_COMMIT}\n`,
      'commits/v3.1.1': TAG_COMMIT
    })
    expect(verifyReleaseRecord({ tag: 'v3.1.1', repo: 'o/r', run, log: vi.fn() })).toEqual({
      recorded: TAG_COMMIT,
      tagCommit: TAG_COMMIT
    })
  })

  it('says the tag is missing rather than comparing against nothing', () => {
    const run = vi.fn(() => {
      throw notFound()
    })
    expect(() => verifyReleaseRecord({ tag: 'v9.9.9', repo: 'o/r', run })).toThrow(
      /tag v9\.9\.9 does not exist/
    )
  })
})
