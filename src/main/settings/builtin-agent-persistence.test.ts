import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsRepository } from './repository'
import { DEFAULT_BUILTIN_AGENT } from '../../shared/builtin-agent'

// The switch is only a switch if it survives a restart. These run against a real file on disk: a fake
// repository would pass while the sanitizer quietly dropped the field on the way back in.

let storageRoot: string | undefined

const createStorageRoot = async (): Promise<string> => {
  storageRoot = await mkdtemp(join(tmpdir(), 'purescience-builtin-agent-'))
  return storageRoot
}

beforeEach(async () => {
  await createStorageRoot()
})

afterEach(async () => {
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true })
})

describe('builtin-agent preference persistence', () => {
  it('is absent until it is set, so an untouched install stays off', async () => {
    const repository = new SettingsRepository(storageRoot as string)

    expect((await repository.getSettings()).builtinAgent).toBeUndefined()
    expect(DEFAULT_BUILTIN_AGENT.enabled).toBe(false)
  })

  it('keeps the value across a fresh repository read', async () => {
    const repository = new SettingsRepository(storageRoot as string)
    await repository.setBuiltinAgent({ enabled: true, percent: 40 })

    const reloaded = new SettingsRepository(storageRoot as string)

    expect((await reloaded.getSettings()).builtinAgent).toEqual({ enabled: true, percent: 40 })
  })

  it('writes the value to settings.json, not just to memory', async () => {
    const repository = new SettingsRepository(storageRoot as string)
    await repository.setBuiltinAgent({ enabled: true, percent: 100 })

    const contents = JSON.parse(
      await readFile(join(storageRoot as string, 'settings.json'), 'utf8')
    ) as Record<string, unknown>

    expect(contents.builtinAgent).toEqual({ enabled: true, percent: 100 })
  })

  it('clamps a percent smuggled in through the file on disk', async () => {
    const repository = new SettingsRepository(storageRoot as string)
    await repository.setBuiltinAgent({ enabled: true, percent: 100 })

    const path = join(storageRoot as string, 'settings.json')
    const contents = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    contents.builtinAgent = { enabled: true, percent: 900 }
    await import('node:fs/promises').then((fs) => fs.writeFile(path, JSON.stringify(contents)))

    expect(
      (await new SettingsRepository(storageRoot as string).getSettings()).builtinAgent
    ).toEqual({ enabled: true, percent: 100 })
  })
})
