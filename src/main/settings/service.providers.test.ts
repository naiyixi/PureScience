import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`cipher:${plaintext}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').slice('cipher:'.length)
  },
  app: { getPath: () => '/home', getAppPath: () => '/home/no-such-app-root', isPackaged: false }
}))

const { SettingsService } = await import('./service')
const { SettingsRepository } = await import('./repository')

describe('SettingsService provider facade', () => {
  let dir: string
  let repository: InstanceType<typeof SettingsRepository>
  let service: InstanceType<typeof SettingsService>

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'osci-service-providers-facade-'))
    repository = new SettingsRepository(dir)
    service = new SettingsService({ repository, storageRoot: dir })
    return async () => {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps provider key migration on the existing whole-settings read path', async () => {
    const legacyRef = `plain:${Buffer.from('legacy-key', 'utf8').toString('base64')}`
    await repository.upsertProvider({
      id: 'legacy-provider',
      type: 'custom',
      name: 'Legacy',
      baseUrl: 'https://legacy.example/v1',
      model: 'legacy-model',
      apiEndpoints: ['openai'],
      keyRef: legacyRef,
      keyMask: 'le•••••ey'
    })

    await service.getConnectors()
    expect(await readFile(join(dir, 'settings.json'), 'utf8')).toContain(legacyRef)

    const snapshot = await service.getSettingsView()
    const stored = await readFile(join(dir, 'settings.json'), 'utf8')
    expect(stored).not.toContain(legacyRef)
    expect(stored).toContain('enc:')
    expect(snapshot.providers[0]).toMatchObject({
      id: 'legacy-provider',
      maskedKey: 'le•••••ey',
      hasKey: true,
      needsKey: false
    })
    expect(JSON.stringify(snapshot)).not.toContain('legacy-key')
  })

  it('preserves the shared id suffix sequence across providers and runtime installs', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(123)
    const facade = new SettingsService({
      repository,
      storageRoot: dir,
      installManagedClaudeImpl: async ({ installId }) => ({
        result: { installId, ok: false, error: 'expected test failure' }
      })
    })

    try {
      const first = await facade.upsertProvider({
        type: 'custom',
        name: 'First',
        baseUrl: 'https://first.example/v1',
        model: 'first-model',
        key: 'first-key',
        apiEndpoints: ['openai']
      })
      expect(first.providers[0]?.id).toBe('p_123_1')

      const install = await facade.installClaude({ source: 'managed' }, () => undefined)
      expect(install.installId).toBe('install-123-2')

      const second = await facade.upsertProvider({
        type: 'custom',
        name: 'Second',
        baseUrl: 'https://second.example/v1',
        model: 'second-model',
        key: 'second-key',
        apiEndpoints: ['openai']
      })
      expect(second.providers.find((provider) => provider.name === 'Second')?.id).toBe('p_123_3')
    } finally {
      now.mockRestore()
    }
  })

  // The auxiliary chat target is what an app-side call (the PDF translation tool) asks for before it talks to
  // a model. Two things have to hold: the endpoint is the exact `/chat/completions` URL of the provider the
  // user is actually running, and "nothing is configured" answers with nothing — never a guessed endpoint.
  it('resolves the auxiliary chat target from the running provider, and nothing when none is configured', async () => {
    expect(await service.resolveAuxiliaryChatTarget()).toBeUndefined()

    await repository.upsertProvider({
      id: 'p_deepseek',
      type: 'official',
      vendorId: 'deepseek',
      name: 'DeepSeek',
      model: 'deepseek-v4-flash',
      keyRef: `plain:${Buffer.from('sk-test-key', 'utf8').toString('base64')}`,
      keyMask: 'sk-t•••••ey'
    })
    await repository.setActiveProvider('p_deepseek', 'deepseek-v4-flash')

    expect(await service.resolveAuxiliaryChatTarget()).toEqual({
      url: 'https://api.deepseek.com/v1/chat/completions',
      model: 'deepseek-v4-flash',
      providerName: 'DeepSeek',
      key: 'sk-test-key'
    })

    // A custom gateway's root becomes `<root>/v1/chat/completions` (the same rule the chat client uses), and a
    // provider stored without a key simply does not carry one.
    await repository.upsertProvider({
      id: 'p_gateway',
      type: 'custom',
      name: 'Gateway',
      baseUrl: 'https://gw.example.com',
      model: 'gw-model',
      apiEndpoints: ['openai']
    })
    await repository.setActiveProvider('p_gateway', 'gw-model')

    expect(await service.resolveAuxiliaryChatTarget()).toEqual({
      url: 'https://gw.example.com/v1/chat/completions',
      model: 'gw-model',
      providerName: 'Gateway'
    })
  })

  // S6.2: the Visual Critic asks the provider+model saved as the Vision model, not the active chat
  // model, and answers with nothing until one is saved.
  it('resolves the vision chat target from the saved Vision model, and nothing when none is saved', async () => {
    expect(await service.resolveVisionChatTarget()).toBeUndefined()

    await repository.upsertProvider({
      id: 'p_deepseek',
      type: 'official',
      vendorId: 'deepseek',
      name: 'DeepSeek',
      model: 'deepseek-v4-flash',
      keyRef: `plain:${Buffer.from('sk-test-key', 'utf8').toString('base64')}`,
      keyMask: 'sk-t•••••ey'
    })
    // A provider exists but no Vision model was saved: still nothing (the active model is not a substitute).
    expect(await service.resolveVisionChatTarget()).toBeUndefined()

    await repository.setVisionModel({
      providerId: 'p_deepseek',
      model: 'deepseek-v4-flash-vision-exp'
    } as never)
    expect(await service.resolveVisionChatTarget()).toEqual({
      url: 'https://api.deepseek.com/v1/chat/completions',
      model: 'deepseek-v4-flash-vision-exp',
      providerName: 'DeepSeek',
      key: 'sk-test-key'
    })
  })
})
