import { describe, expect, it } from 'vitest'

import { disambiguatedTitles, envOwnerOf, envRootOf } from './runtime-card-identity'

const env = (
  envId: string,
  label: string,
  interpreterPath = envId
): { envId: string; label: string; interpreterPath: string } => ({
  envId,
  label,
  interpreterPath
})

describe('envRootOf / envOwnerOf', () => {
  it('names the installation a conda prefix belongs to', () => {
    // The real shape that produced three identical cards: the same env NAME under three app copies.
    const appCopy = '/Users/someone/PureScience/runtime/envs/default-python/bin/python3.12'
    const devCopy = '/Users/someone/PureScience-DEV/runtime/envs/default-python/bin/python3.12'
    expect(envRootOf(appCopy)).toBe('/Users/someone/PureScience/runtime')
    expect(envOwnerOf(appCopy)).toBe('PureScience')
    expect(envOwnerOf(devCopy)).toBe('PureScience-DEV')
  })

  it('drops the /runtime level only when it is there, and keeps a plain conda root name', () => {
    expect(envOwnerOf('/opt/miniconda3/envs/research/bin/python')).toBe('miniconda3')
    expect(envOwnerOf('/opt/anaconda3/envs/research/bin/R')).toBe('anaconda3')
  })

  it('returns nothing for an interpreter that does not live in an envs/ directory', () => {
    expect(envRootOf('/usr/bin/python3')).toBeUndefined()
    expect(envOwnerOf('/usr/bin/python3')).toBeUndefined()
  })

  it('handles Windows separators (the same env is a different shape there)', () => {
    const win = 'C:\\Users\\someone\\PureScience-DEV\\runtime\\envs\\default-python\\python.exe'
    expect(envRootOf(win)).toBe('C:\\Users\\someone\\PureScience-DEV\\runtime')
    expect(envOwnerOf(win)).toBe('PureScience-DEV')
  })
})

describe('disambiguatedTitles', () => {
  it('leaves every unique label exactly as discovery reported it', () => {
    const titles = disambiguatedTitles([
      env('/usr/bin/python3', 'System Python'),
      env('/opt/miniconda3/envs/bio/bin/python', 'conda: bio')
    ])
    expect(titles.get('/usr/bin/python3')).toBe('System Python')
    expect(titles.get('/opt/miniconda3/envs/bio/bin/python')).toBe('conda: bio')
  })

  it('qualifies each member of a colliding group with its owner, so the titles differ', () => {
    const appCopy = '/Users/someone/PureScience/runtime/envs/default-python/bin/python3.12'
    const devCopy = '/Users/someone/PureScience-DEV/runtime/envs/default-python/bin/python3.12'
    const titles = disambiguatedTitles([
      env(appCopy, 'conda: default-python'),
      env(devCopy, 'conda: default-python')
    ])
    expect(titles.get(appCopy)).toBe('conda: default-python · PureScience')
    expect(titles.get(devCopy)).toBe('conda: default-python · PureScience-DEV')
    expect(new Set(titles.values()).size).toBe(2)
  })

  it('falls back to the full root when two owners would still read the same', () => {
    // Two checkouts of the same app folder name: the short name cannot separate them.
    const first = '/Volumes/one/App/runtime/envs/default-python/bin/python'
    const second = '/Volumes/two/App/runtime/envs/default-python/bin/python'
    const titles = disambiguatedTitles([
      env(first, 'conda: default-python'),
      env(second, 'conda: default-python')
    ])
    expect(titles.get(first)).toBe('conda: default-python · /Volumes/one/App/runtime')
    expect(titles.get(second)).toBe('conda: default-python · /Volumes/two/App/runtime')
    expect(new Set(titles.values()).size).toBe(2)
  })

  it('does not rename a colliding group that shares no owner to name (system interpreters)', () => {
    const a = '/usr/local/bin/python3'
    const b = '/opt/homebrew/bin/python3'
    const titles = disambiguatedTitles([env(a, a), env(b, b)])
    // Labels are the paths here, so they are already different — nothing to disambiguate.
    expect(titles.get(a)).toBe(a)
    expect(titles.get(b)).toBe(b)
  })
})
