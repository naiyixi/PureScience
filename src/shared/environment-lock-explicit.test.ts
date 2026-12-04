import { describe, expect, it } from 'vitest'

import { assessExplicitLockRestore, parseExplicitLock } from './environment-lock-explicit'

const LINE_A =
  'https://conda.anaconda.org/conda-forge/osx-arm64/_openmp_mutex-4.5-7_kmp_llvm.conda#a44032f282e7d2acdeb1c240308052dd'
const LINE_B =
  'https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge/noarch/_python_abi3_support-1.0-hd8ed1ab_3.conda#3845f3d75991bae0fb90884662f4327c'

describe('parseExplicitLock', () => {
  it('reads the lines micromamba prints, and names each tarball by its URL', () => {
    const parsed = parseExplicitLock(`# This file may be used to create an environment
@EXPLICIT
${LINE_A}
${LINE_B}
`)

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.entries).toEqual([
      {
        url: LINE_A.slice(0, LINE_A.lastIndexOf('#')),
        file: '_openmp_mutex-4.5-7_kmp_llvm.conda',
        md5: 'a44032f282e7d2acdeb1c240308052dd'
      },
      {
        url: LINE_B.slice(0, LINE_B.lastIndexOf('#')),
        file: '_python_abi3_support-1.0-hd8ed1ab_3.conda',
        md5: '3845f3d75991bae0fb90884662f4327c'
      }
    ])
  })

  it('refuses a line with no md5 instead of keeping the half it could read', () => {
    const parsed = parseExplicitLock(`@EXPLICIT
${LINE_A}
https://conda.anaconda.org/conda-forge/noarch/some-package-1.0-0.conda
`)

    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.problem).toBe('malformed')
    expect(parsed.detail).toContain('no 32-hex md5')
    expect(parsed.detail).toContain('some-package-1.0-0.conda')
  })

  it('refuses a checksum that is not 32 hex characters, even if it looks like one', () => {
    const parsed = parseExplicitLock(`@EXPLICIT
${LINE_A.slice(0, LINE_A.lastIndexOf('#'))}#a44032f282e7d2acdeb1c240308052d
`)

    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.problem).toBe('malformed')
  })

  it('refuses a line that is not a URL at all', () => {
    const parsed = parseExplicitLock(`@EXPLICIT
some-package 1.0 py_0
`)

    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.problem).toBe('malformed')
    expect(parsed.detail).toContain('not a package URL')
  })

  it('calls a lock with no package lines empty rather than valid', () => {
    const parsed = parseExplicitLock(`# nothing installed yet
@EXPLICIT
`)

    expect(parsed).toEqual({ ok: false, problem: 'empty', detail: 'the lock has no package lines' })
  })
})

describe('assessExplicitLockRestore', () => {
  const parsed = parseExplicitLock(`@EXPLICIT
${LINE_A}
${LINE_B}
`)
  if (!parsed.ok) throw new Error('fixture lock must parse')
  const entries = parsed.entries

  it('says a machine that already holds every tarball can rebuild with no network', () => {
    const restore = assessExplicitLockRestore(
      entries,
      new Set(['_openmp_mutex-4.5-7_kmp_llvm.conda', '_python_abi3_support-1.0-hd8ed1ab_3.conda'])
    )

    expect(restore).toEqual({
      total: 2,
      cached: 2,
      missing: [],
      offlineRestorable: true
    })
  })

  it('names the tarballs that are absent, because with no network those are the whole verdict', () => {
    const restore = assessExplicitLockRestore(
      entries,
      new Set(['_python_abi3_support-1.0-hd8ed1ab_3.conda'])
    )

    expect(restore.missing).toEqual(['_openmp_mutex-4.5-7_kmp_llvm.conda'])
    expect(restore.cached).toBe(1)
    expect(restore.offlineRestorable).toBe(false)
  })

  it('is not offline-restorable when nothing is cached', () => {
    const restore = assessExplicitLockRestore(entries, new Set())

    expect(restore.cached).toBe(0)
    expect(restore.offlineRestorable).toBe(false)
  })
})
