import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SettingsRepository,
  sanitizeExecutionProtectionSettings,
  sanitizeSettings
} from './repository'
import type { StoredProvider } from './types'

// Capture the warn calls the repository makes through createLogger. vi.hoisted runs before the
// module's top-level code so the vi.mock factory can reference the same spy instance.
const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
}))
const { warn: warnSpy } = loggerMock
vi.mock('../logger', () => ({
  createLogger: () => loggerMock
}))

beforeEach(() => {
  warnSpy.mockClear()
})

let storageRoot: string | undefined

const createStorageRoot = async (): Promise<string> => {
  storageRoot = await mkdtemp(join(tmpdir(), 'purescience-settings-'))
  return storageRoot
}

const provider = (overrides: Partial<StoredProvider> = {}): StoredProvider => ({
  id: 'p1',
  type: 'custom',
  name: 'Gateway',
  baseUrl: 'https://g/v1',
  model: 'm',
  keyRef: 'enc:abc',
  keyMask: 'sk-…abcd',
  ...overrides
})

afterEach(async () => {
  if (storageRoot) {
    await rm(storageRoot, { recursive: true, force: true })
    storageRoot = undefined
  }
})

describe('settings repository', () => {
  it('keeps only an existing Claude subscription provider as the preferred mode', () => {
    const providers = [
      {
        id: 'builtin-claude-isolated',
        type: 'claude-isolated',
        name: 'Claude subscription'
      }
    ]

    expect(
      sanitizeSettings({
        claudeSubscriptionProviderId: 'builtin-claude-isolated',
        providers
      }).claudeSubscriptionProviderId
    ).toBe('builtin-claude-isolated')
    expect(
      sanitizeSettings({
        claudeSubscriptionProviderId: 'builtin-claude-shared',
        providers
      }).claudeSubscriptionProviderId
    ).toBeUndefined()
    expect(
      sanitizeSettings({
        claudeSubscriptionProviderId: 'unknown',
        providers
      }).claudeSubscriptionProviderId
    ).toBeUndefined()
  })

  it('remembers the most recently upserted Claude subscription mode', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.upsertProvider(
      provider({
        id: 'builtin-claude-shared',
        type: 'claude-shared',
        name: 'Claude subscription'
      })
    )
    await repository.upsertProvider(
      provider({
        id: 'builtin-claude-isolated',
        type: 'claude-isolated',
        name: 'Claude subscription'
      })
    )

    await expect(repository.getSettings()).resolves.toMatchObject({
      claudeSubscriptionProviderId: 'builtin-claude-isolated'
    })
  })

  it('remembers the last activated Claude mode after switching to another provider', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.upsertProvider(
      provider({
        id: 'builtin-claude-isolated',
        type: 'claude-isolated',
        name: 'Claude subscription'
      })
    )
    await repository.upsertProvider(
      provider({
        id: 'builtin-claude-shared',
        type: 'claude-shared',
        name: 'Claude subscription'
      })
    )
    await repository.upsertProvider(provider())

    await repository.setActiveProvider('builtin-claude-isolated')
    await repository.setActiveProvider('p1')

    await expect(new SettingsRepository(root).getSettings()).resolves.toMatchObject({
      activeProviderId: 'p1',
      claudeSubscriptionProviderId: 'builtin-claude-isolated'
    })
  })

  // 这两条盯着一类"写了等于没写"的缺陷: 文件里存下来, 读回来却没了。
  it('keeps the Vision relay target across a read', () => {
    const settings = sanitizeSettings({
      providers: [{ id: 'p1', type: 'official', vendorId: 'deepseek', name: 'DeepSeek' }],
      visionModel: {
        providerId: 'p1',
        model: 'deepseek-v4-flash-vision-exp',
        reasoningEffort: 'default'
      }
    })

    expect(settings.visionModel).toEqual({
      providerId: 'p1',
      model: 'deepseek-v4-flash-vision-exp',
      reasoningEffort: 'default'
    })
  })

  it('keeps the detected agent CLI paths across a read', () => {
    const settings = sanitizeSettings({
      providers: [],
      codebuddyPath: '/Users/me/.local/bin/codebuddy',
      codebuddyVersion: '2.179.2',
      hermesPath: '/Users/me/.local/bin/hermes',
      hermesVersion: '0.23.3',
      deepseekHarnessPath: '/opt/homebrew/bin/deepseek-harness-acp',
      deepseekHarnessVersion: '0.1.27'
    })

    expect(settings).toMatchObject({
      codebuddyPath: '/Users/me/.local/bin/codebuddy',
      codebuddyVersion: '2.179.2',
      hermesPath: '/Users/me/.local/bin/hermes',
      hermesVersion: '0.23.3',
      deepseekHarnessPath: '/opt/homebrew/bin/deepseek-harness-acp',
      deepseekHarnessVersion: '0.1.27'
    })
  })

  it('migrates two legacy Codex subscription cards into one active-mode provider', () => {
    const settings = sanitizeSettings({
      activeProviderId: 'builtin-codex-isolated',
      providers: [
        { id: 'builtin-codex-shared', type: 'codex-shared', name: 'Existing Codex profile' },
        { id: 'builtin-codex-isolated', type: 'codex-isolated', name: 'PureScience Codex login' }
      ]
    })

    expect(settings.providers).toEqual([
      expect.objectContaining({
        id: 'builtin-codex-subscription',
        type: 'codex-isolated',
        codexAuthMode: 'isolated',
        name: 'Codex subscription'
      })
    ])
    expect(settings.activeProviderId).toBe('builtin-codex-subscription')
  })

  it('migrates a legacy shared Codex provider to the isolated runtime form', () => {
    const settings = sanitizeSettings({
      activeProviderId: 'builtin-codex-shared',
      providers: [
        {
          id: 'builtin-codex-shared',
          type: 'codex-shared',
          name: 'Existing Codex profile',
          lastValidatedAt: 1710000000000,
          lastValidationFailure: { at: 1710000000001, category: 'auth' },
          expiresAt: 1710000000002
        }
      ]
    })

    expect(settings.providers).toEqual([
      expect.objectContaining({
        id: 'builtin-codex-subscription',
        type: 'codex-isolated',
        codexAuthMode: 'isolated',
        name: 'Codex subscription'
      })
    ])
    expect(settings.providers[0].lastValidatedAt).toBeUndefined()
    expect(settings.providers[0].lastValidationFailure).toBeUndefined()
    expect(settings.providers[0].expiresAt).toBeUndefined()
    expect(settings.activeProviderId).toBe('builtin-codex-subscription')
  })

  it('migrates an ambiguous normalized Codex subscription as isolated', () => {
    const settings = sanitizeSettings({
      activeProviderId: 'builtin-codex-subscription',
      providers: [
        {
          id: 'builtin-codex-subscription',
          type: 'codex-isolated',
          name: 'Codex subscription'
        }
      ]
    })

    expect(settings.providers).toEqual([
      expect.objectContaining({
        id: 'builtin-codex-subscription',
        type: 'codex-isolated',
        codexAuthMode: 'isolated',
        name: 'Codex subscription'
      })
    ])
    expect(settings.activeProviderId).toBe('builtin-codex-subscription')
  })

  it('preserves an explicit imported mode on a normalized Codex subscription', () => {
    const settings = sanitizeSettings({
      activeProviderId: 'builtin-codex-subscription',
      providers: [
        {
          id: 'builtin-codex-subscription',
          type: 'codex-isolated',
          codexAuthMode: 'imported',
          name: 'Codex subscription'
        }
      ]
    })

    expect(settings.providers[0]).toMatchObject({
      id: 'builtin-codex-subscription',
      type: 'codex-isolated',
      codexAuthMode: 'imported'
    })
  })

  it('returns empty settings when nothing is stored yet', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await expect(repository.getSettings()).resolves.toEqual({ version: 2, providers: [] })
  })

  it('writes settings.json atomically and reads it back', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setClaudeInfo({ resolvedPath: '/bin/claude', version: '2.1.0' })
    await repository.upsertProvider(provider())

    const raw = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8')) as {
      version: number
    }
    expect(raw.version).toBe(2)

    const settings = await repository.getSettings()
    expect(settings.claude).toEqual({ resolvedPath: '/bin/claude', version: '2.1.0' })
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0]).toMatchObject({ id: 'p1', keyRef: 'enc:abc' })
  })

  it('persists the agent framework + opencode path across a sanitized read', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.setAgentFramework('opencode')
    await repository.setOpencodeInfo('/usr/local/bin/opencode', '1.18.3')

    // sanitizeSettings must not strip these fields on read-back, or the selector can never switch.
    const settings = await repository.getSettings()
    expect(settings.agentFrameworkId).toBe('opencode')
    expect(settings.opencodePath).toBe('/usr/local/bin/opencode')
    expect(settings.opencodeVersion).toBe('1.18.3')
  })

  it('keeps every framework id across a sanitized read, codebuddy included', async () => {
    // The sanitizer used to hard-code three of the four ids, so `setAgentFramework('codebuddy')` answered
    // successfully and the setting came back as the default on the next read — a silent downgrade that made
    // the four-runtime machine check produce a claude-code session no matter what was selected.
    for (const frameworkId of ['claude-code', 'opencode', 'codex', 'codebuddy'] as const) {
      const repository = new SettingsRepository(await createStorageRoot())
      await repository.setAgentFramework(frameworkId)
      expect((await repository.getSettings()).agentFrameworkId).toBe(frameworkId)
    }
  })

  it('persists the reasoning effort across a sanitized read and a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setReasoningEffort('high')

    // sanitizeSettings must not strip the level on read-back, or the selector can never switch.
    expect((await repository.getSettings()).reasoningEffort).toBe('high')

    // A fresh repository on the same storage dir models an app restart: the level is read back.
    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.reasoningEffort).toBe('high')
  })

  it.each(['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'keeps the %s reasoning effort on load',
    (effort) => {
      expect(sanitizeSettings({ reasoningEffort: effort }).reasoningEffort).toBe(effort)
    }
  )

  it('drops an unknown reasoning effort on load', () => {
    expect(sanitizeSettings({ reasoningEffort: 'ultra' }).reasoningEffort).toBeUndefined()
    expect(sanitizeSettings({ reasoningEffort: 42 }).reasoningEffort).toBeUndefined()
    expect(sanitizeSettings({}).reasoningEffort).toBeUndefined()
  })

  it('persists the notifications preference across a sanitized read and a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setNotificationsEnabled(false)

    // sanitizeSettings must not strip the flag on read-back, or the toggle can never switch.
    expect((await repository.getSettings()).notificationsEnabled).toBe(false)

    // A fresh repository on the same storage dir models an app restart: the flag is read back.
    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.notificationsEnabled).toBe(false)
  })

  it.each([true, false])('keeps the %s notifications preference on load', (enabled) => {
    expect(sanitizeSettings({ notificationsEnabled: enabled }).notificationsEnabled).toBe(enabled)
  })

  it('drops a non-boolean notifications preference on load', () => {
    expect(sanitizeSettings({ notificationsEnabled: 'yes' }).notificationsEnabled).toBeUndefined()
    expect(sanitizeSettings({ notificationsEnabled: 1 }).notificationsEnabled).toBeUndefined()
    expect(sanitizeSettings({}).notificationsEnabled).toBeUndefined()
  })

  it('persists the conversation Skill import preference across a sanitized read and a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setConversationSkillImportEnabled(false)

    expect((await repository.getSettings()).conversationSkillImportEnabled).toBe(false)
    expect((await new SettingsRepository(root).getSettings()).conversationSkillImportEnabled).toBe(
      false
    )
  })

  it.each([true, false])('keeps the %s conversation Skill import preference on load', (enabled) => {
    expect(
      sanitizeSettings({ conversationSkillImportEnabled: enabled }).conversationSkillImportEnabled
    ).toBe(enabled)
  })

  it('drops a non-boolean conversation Skill import preference on load', () => {
    expect(
      sanitizeSettings({ conversationSkillImportEnabled: 'yes' }).conversationSkillImportEnabled
    ).toBeUndefined()
    expect(
      sanitizeSettings({ conversationSkillImportEnabled: 1 }).conversationSkillImportEnabled
    ).toBeUndefined()
    expect(sanitizeSettings({}).conversationSkillImportEnabled).toBeUndefined()
  })

  it('persists the chemistry tools preference across a sanitized read and a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setChemistryToolsEnabled(false)

    expect((await repository.getSettings()).chemistryToolsEnabled).toBe(false)
    expect((await new SettingsRepository(root).getSettings()).chemistryToolsEnabled).toBe(false)
  })

  it.each([true, false])('keeps the %s chemistry tools preference on load', (enabled) => {
    expect(sanitizeSettings({ chemistryToolsEnabled: enabled }).chemistryToolsEnabled).toBe(enabled)
  })

  it('drops a non-boolean chemistry tools preference on load', () => {
    // A switch that reaches the runtime must not read `'false'` or `0` as a value at all: the only
    // way to say "off" is the boolean.
    expect(
      sanitizeSettings({ chemistryToolsEnabled: 'false' }).chemistryToolsEnabled
    ).toBeUndefined()
    expect(sanitizeSettings({ chemistryToolsEnabled: 0 }).chemistryToolsEnabled).toBeUndefined()
    expect(sanitizeSettings({}).chemistryToolsEnabled).toBeUndefined()
  })

  it('persists, sanitizes, and clears the close action preference', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setClosePreference('minimize')
    expect((await new SettingsRepository(root).getSettings()).closePreference).toBe('minimize')
    expect(sanitizeSettings({ closePreference: 'invalid' }).closePreference).toBeUndefined()

    await repository.setClosePreference(undefined)
    expect((await repository.getSettings()).closePreference).toBeUndefined()
  })

  it('persists the app icon variant across a sanitized read and a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setAppIconVariant('dark')

    // sanitizeSettings must not strip the variant on read-back, or the picker can never switch.
    expect((await repository.getSettings()).appIconVariant).toBe('dark')

    // A fresh repository on the same storage dir models an app restart: the variant is read back.
    expect((await new SettingsRepository(root).getSettings()).appIconVariant).toBe('dark')
  })

  it.each(['light', 'dark'] as const)('keeps the %s app icon variant on load', (variant) => {
    expect(sanitizeSettings({ appIconVariant: variant }).appIconVariant).toBe(variant)
  })

  it('drops an unknown app icon variant on load', () => {
    expect(sanitizeSettings({ appIconVariant: 'sparkle' }).appIconVariant).toBeUndefined()
    expect(sanitizeSettings({ appIconVariant: 3 }).appIconVariant).toBeUndefined()
    expect(sanitizeSettings({}).appIconVariant).toBeUndefined()
  })

  it.each(['ask', 'auto', 'full'] as const)(
    'keeps the %s default permission profile on load',
    (profile) => {
      expect(sanitizeSettings({ defaultPermissionProfile: profile }).defaultPermissionProfile).toBe(
        profile
      )
    }
  )

  it('drops an invalid default permission profile on load', () => {
    expect(
      sanitizeSettings({ defaultPermissionProfile: 'unsafe' }).defaultPermissionProfile
    ).toBeUndefined()
    expect(
      sanitizeSettings({ defaultPermissionProfile: 1 }).defaultPermissionProfile
    ).toBeUndefined()
    expect(sanitizeSettings({}).defaultPermissionProfile).toBeUndefined()
  })

  it('persists the default permission profile across a sanitized read and reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setDefaultPermissionProfile('full')

    expect((await repository.getSettings()).defaultPermissionProfile).toBe('full')
    expect((await new SettingsRepository(root).getSettings()).defaultPermissionProfile).toBe('full')
  })

  it('persists the Codex adapter and paired native runtime across a sanitized read', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.setAgentFramework('codex')
    await repository.setCodexInfo({
      resolvedPath: '/data/codex-acp/dist/index.js',
      version: '1.1.4',
      nativePath: '/data/codex-acp/vendor/codex',
      nativeVersion: '0.144.6'
    })

    expect(await repository.getSettings()).toMatchObject({
      agentFrameworkId: 'codex',
      codex: {
        resolvedPath: '/data/codex-acp/dist/index.js',
        version: '1.1.4',
        nativePath: '/data/codex-acp/vendor/codex',
        nativeVersion: '0.144.6'
      }
    })
  })

  it('replaces a provider in place on upsert by id', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.upsertProvider(provider({ name: 'First' }))
    await repository.upsertProvider(provider({ name: 'Renamed' }))

    const settings = await repository.getSettings()
    expect(settings.providers).toHaveLength(1)
    expect(settings.providers[0].name).toBe('Renamed')
  })

  it('keeps provider order stable when an existing provider is updated in place', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.upsertProvider(provider({ id: 'p1', name: 'One' }))
    await repository.upsertProvider(provider({ id: 'p2', name: 'Two' }))
    await repository.upsertProvider(provider({ id: 'p3', name: 'Three' }))

    // Editing p1 (or recording a test result on it) must not move it to the end of the list.
    await repository.upsertProvider(provider({ id: 'p1', name: 'One (edited)' }))

    const settings = await repository.getSettings()
    expect(settings.providers.map((item) => item.id)).toEqual(['p1', 'p2', 'p3'])
    expect(settings.providers[0].name).toBe('One (edited)')
  })

  it('clears the active pointer when the active provider is deleted', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.upsertProvider(provider())
    await repository.setActiveProvider('p1')
    expect((await repository.getSettings()).activeProviderId).toBe('p1')

    await repository.deleteProvider('p1')
    const settings = await repository.getSettings()
    expect(settings.providers).toEqual([])
    expect(settings.activeProviderId).toBeUndefined()
  })

  it('ignores an active pointer that references an unknown provider', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.upsertProvider(provider())
    await repository.setActiveProvider('does-not-exist')

    expect((await repository.getSettings()).activeProviderId).toBeUndefined()
  })

  it('drops unknown fields and invalid providers on load', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({
        version: 1,
        activeProviderId: 'p1',
        claude: { resolvedPath: '/bin/claude', junk: 'drop' },
        providers: [
          { id: 'p1', type: 'custom', name: 'Ok', secretPlaintext: 'should not persist' },
          { id: 'p2', type: 'not-a-type', name: 'Bad' },
          { type: 'custom', name: 'No id' }
        ]
      }),
      'utf8'
    )

    const settings = await repository.getSettings()
    expect(settings.providers.map((item) => item.id)).toEqual(['p1'])
    expect(settings.providers[0]).not.toHaveProperty('secretPlaintext')
    expect(settings.claude).toEqual({ resolvedPath: '/bin/claude' })
  })

  it('keeps only a positive whole-number custom context window', () => {
    const base = { id: 'p1', type: 'custom', name: 'Gateway' }

    expect(
      sanitizeSettings({ providers: [{ ...base, contextWindow: 64_000 }] }).providers[0]
        .contextWindow
    ).toBe(64_000)
    for (const contextWindow of [0, -1, 1.5, Number.NaN, '200000']) {
      expect(
        sanitizeSettings({ providers: [{ ...base, contextWindow }] }).providers[0].contextWindow
      ).toBeUndefined()
    }
  })

  it('keeps only a known custom-model reasoning effort preset', () => {
    const base = { id: 'p1', type: 'custom', name: 'Gateway' }

    expect(
      sanitizeSettings({ providers: [{ ...base, reasoningEffortPreset: 'none-high' }] })
        .providers[0].reasoningEffortPreset
    ).toBe('none-high')
    expect(
      sanitizeSettings({ providers: [{ ...base, reasoningEffortPreset: 'unsupported' }] })
        .providers[0].reasoningEffortPreset
    ).toBe('unsupported')
    expect(
      sanitizeSettings({ providers: [{ ...base, reasoningEffortPreset: 'dynamic' }] }).providers[0]
        .reasoningEffortPreset
    ).toBeUndefined()
  })

  it('keeps only a known custom-model reasoning effort transport', () => {
    const base = { id: 'p1', type: 'custom', name: 'Gateway' }

    expect(
      sanitizeSettings({ providers: [{ ...base, reasoningEffortTransport: 'deepseek' }] })
        .providers[0].reasoningEffortTransport
    ).toBe('deepseek')
    expect(
      sanitizeSettings({ providers: [{ ...base, reasoningEffortTransport: 'guessed' }] })
        .providers[0].reasoningEffortTransport
    ).toBeUndefined()
    expect(
      sanitizeSettings({
        providers: [
          {
            ...base,
            type: 'official',
            vendorId: 'deepseek',
            reasoningEffortTransport: 'openrouter'
          }
        ]
      }).providers[0].reasoningEffortTransport
    ).toBeUndefined()
  })

  it('round-trips a recorded validation failure across a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.upsertProvider(
      provider({
        lastValidationFailure: {
          at: 1717000000000,
          category: 'auth',
          status: 401,
          message: 'nope'
        }
      })
    )

    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.providers[0].lastValidationFailure).toEqual({
      at: 1717000000000,
      category: 'auth',
      status: 401,
      message: 'nope'
    })
  })

  it('round-trips an incompatible validation failure across a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.upsertProvider(
      provider({
        lastValidationFailure: {
          at: 1717000000000,
          category: 'incompatible',
          message: 'Not compatible with Claude Code: it needs /v1/messages.'
        }
      })
    )

    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.providers[0].lastValidationFailure).toEqual({
      at: 1717000000000,
      category: 'incompatible',
      message: 'Not compatible with Claude Code: it needs /v1/messages.'
    })
  })

  it('round-trips a server-error validation failure across a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.upsertProvider(
      provider({
        lastValidationFailure: {
          at: 1717000000000,
          category: 'server-error',
          status: 503,
          message: 'Service temporarily unavailable'
        }
      })
    )

    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.providers[0].lastValidationFailure).toEqual({
      at: 1717000000000,
      category: 'server-error',
      status: 503,
      message: 'Service temporarily unavailable'
    })
  })

  it('drops a malformed validation failure (bad category or missing timestamp) on load', async () => {
    const root = await createStorageRoot()

    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({
        version: 2,
        providers: [
          {
            id: 'a',
            type: 'custom',
            name: 'A',
            lastValidationFailure: { at: 1, category: 'bogus' }
          },
          { id: 'b', type: 'custom', name: 'B', lastValidationFailure: { category: 'auth' } }
        ]
      }),
      'utf8'
    )

    const settings = await new SettingsRepository(root).getSettings()
    expect(settings.providers.map((item) => item.id)).toEqual(['a', 'b'])
    expect(settings.providers[0].lastValidationFailure).toBeUndefined()
    expect(settings.providers[1].lastValidationFailure).toBeUndefined()
  })

  it('serializes concurrent mutations without losing writes', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await Promise.all([
      repository.upsertProvider(provider({ id: 'p1', name: 'One' })),
      repository.upsertProvider(provider({ id: 'p2', name: 'Two' })),
      repository.upsertProvider(provider({ id: 'p3', name: 'Three' }))
    ])

    const settings = await repository.getSettings()
    expect(settings.providers.map((item) => item.id).sort()).toEqual(['p1', 'p2', 'p3'])
  })

  it('stamps onboardingCompletedAt once and is idempotent', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    const first = await repository.markOnboardingComplete(1000)
    expect(first.onboardingCompletedAt).toBe(1000)

    // A second call must not overwrite or move the existing timestamp.
    const second = await repository.markOnboardingComplete(2000)
    expect(second.onboardingCompletedAt).toBe(1000)
  })

  it('preserves onboardingCompletedAt across a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.markOnboardingComplete(1234)

    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.onboardingCompletedAt).toBe(1234)
  })

  it('stamps pathsNormalizedAt once, is idempotent, and survives a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    const first = await repository.markPathsNormalized(1000)
    expect(first.pathsNormalizedAt).toBe(1000)

    // A second call must not overwrite or move the existing timestamp.
    const second = await repository.markPathsNormalized(2000)
    expect(second.pathsNormalizedAt).toBe(1000)

    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.pathsNormalizedAt).toBe(1000)
  })

  it('sets dataRoot, overwrites on a later call, and survives a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    const first = await repository.setDataRoot('/mnt/data-a')
    expect(first.dataRoot).toBe('/mnt/data-a')

    // Unlike the marker fields above, dataRoot is not idempotent-once: a later call must move it.
    const second = await repository.setDataRoot('/mnt/data-b')
    expect(second.dataRoot).toBe('/mnt/data-b')

    // getSettings reads through sanitizeSettings, which normalizes the stored path (backslashes on
    // Windows), so compare against the platform-normalized form rather than the literal.
    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.dataRoot).toBe(normalize('/mnt/data-b'))
  })

  it('sanitizeSettings drops a relative dataRoot and keeps only an absolute, normalized one', () => {
    // A relative dataRoot (corrupt or hand-edited settings.json) must be dropped so the data tree
    // never resolves against process.cwd(); initDataRoot then falls back to the default.
    expect(sanitizeSettings({ dataRoot: 'relative/path' }).dataRoot).toBeUndefined()
    expect(sanitizeSettings({ dataRoot: './PureScience' }).dataRoot).toBeUndefined()

    // Whitespace-only is not a path.
    expect(sanitizeSettings({ dataRoot: '   ' }).dataRoot).toBeUndefined()

    // Build an absolute path with platform-correct roots so isAbsolute holds on POSIX and Windows.
    const absolute = isAbsolute('/mnt/data') ? '/mnt/data' : `C:${sep}mnt${sep}data`
    // Surrounding whitespace is trimmed, then the path is kept.
    expect(sanitizeSettings({ dataRoot: `  ${absolute} ` }).dataRoot).toBe(normalize(absolute))

    // A redundant separator AND a trailing separator collapse to the canonical no-trailing-slash form.
    const messy = `${absolute}${sep}${sep}x${sep}`
    expect(sanitizeSettings({ dataRoot: messy }).dataRoot).toBe(normalize(`${absolute}${sep}x`))
  })

  it('never strips a trailing separator past a filesystem root', () => {
    // A drive/filesystem root ("C:\" on Windows, "/" on POSIX) must survive intact: stripping its
    // trailing separator would turn an absolute path into a drive-relative one.
    const rootPath = isAbsolute('C:\\') ? 'C:\\' : '/'
    expect(sanitizeSettings({ dataRoot: rootPath }).dataRoot).toBe(normalize(rootPath))
  })

  it('stamps legacyDataMovePromptDismissedAt once, is idempotent, and survives a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    const first = await repository.markLegacyDataMovePromptDismissed(1000)
    expect(first.legacyDataMovePromptDismissedAt).toBe(1000)

    // Answering again must never move the timestamp — the prompt stays dismissed for good.
    const second = await repository.markLegacyDataMovePromptDismissed(2000)
    expect(second.legacyDataMovePromptDismissedAt).toBe(1000)

    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.legacyDataMovePromptDismissedAt).toBe(1000)
  })
})

describe('sanitizeSettings notebookRuntimes', () => {
  it('keeps a valid per-language selection and coerces external flags', () => {
    const result = sanitizeSettings({
      version: 2,
      providers: [],
      notebookRuntimes: {
        python: {
          source: 'external',
          interpreterPath: '/usr/bin/python3',
          interpreterArgs: ['-3', 42],
          appOwnedOverlay: true,
          packageInstallAuthorized: 'yes'
        },
        r: { source: 'managed' }
      }
    })
    expect(result.notebookRuntimes).toEqual({
      python: {
        source: 'external',
        interpreterPath: '/usr/bin/python3',
        interpreterArgs: ['-3'], // non-string arg dropped
        appOwnedOverlay: true,
        packageInstallAuthorized: false // only literal true authorizes; any other value is read-only
      },
      r: { source: 'managed' }
    })
  })

  it('drops an external entry with no interpreter path and an unknown source', () => {
    const result = sanitizeSettings({
      version: 2,
      providers: [],
      notebookRuntimes: {
        python: { source: 'external', appOwnedOverlay: true, packageInstallAuthorized: true },
        r: { source: 'bogus' }
      }
    })
    // Nothing valid -> the field stays absent (== use the managed default).
    expect(result.notebookRuntimes).toBeUndefined()
  })

  it('rejects an external R selection (R is managed-only in v1) while keeping external python', () => {
    const result = sanitizeSettings({
      version: 2,
      providers: [],
      notebookRuntimes: {
        python: {
          source: 'external',
          interpreterPath: '/usr/bin/python3',
          appOwnedOverlay: true,
          packageInstallAuthorized: true
        },
        r: { source: 'external', interpreterPath: '/usr/bin/Rscript', appOwnedOverlay: true }
      }
    })
    expect(result.notebookRuntimes?.python).toMatchObject({ source: 'external' })
    // External R is dropped; a managed R selection would still be allowed.
    expect(result.notebookRuntimes?.r).toBeUndefined()
  })
})

describe('sanitizeSettings notebookRuntimeEnablement', () => {
  it('round-trips a valid per-language enablement (both maps)', () => {
    const result = sanitizeSettings({
      version: 2,
      providers: [],
      notebookRuntimeEnablement: {
        python: {
          enabled: { '/usr/bin/python3': true, '/opt/py/bin/python': false },
          installAuthorized: { '/usr/bin/python3': true }
        },
        r: { enabled: { '/usr/bin/R': true }, installAuthorized: {} }
      }
    })
    expect(result.notebookRuntimeEnablement).toEqual({
      python: {
        enabled: { '/usr/bin/python3': true, '/opt/py/bin/python': false },
        installAuthorized: { '/usr/bin/python3': true }
      },
      r: { enabled: { '/usr/bin/R': true }, installAuthorized: {} }
    })
  })

  it('drops non-boolean values and non-object maps, keeping only clean boolean entries', () => {
    const result = sanitizeSettings({
      version: 2,
      providers: [],
      notebookRuntimeEnablement: {
        python: {
          enabled: { '/a': true, '/b': 'yes', '/c': 1 },
          installAuthorized: 'nope'
        }
      }
    })
    expect(result.notebookRuntimeEnablement).toEqual({
      python: { enabled: { '/a': true }, installAuthorized: {} }
    })
  })

  it('drops an entry that sanitizes to empty and the whole field when nothing survives', () => {
    const result = sanitizeSettings({
      version: 2,
      providers: [],
      notebookRuntimeEnablement: {
        python: { enabled: { '/a': 42 }, installAuthorized: { '/b': 'x' } },
        r: 'garbage'
      }
    })
    expect(result.notebookRuntimeEnablement).toBeUndefined()
  })
})

describe('settings repository: v2 official providers & activeModel migration', () => {
  it('backfills activeModel from the active provider when a pre-v2 file omits it', async () => {
    const root = await createStorageRoot()

    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({
        version: 1,
        activeProviderId: 'p1',
        providers: [
          { id: 'p1', type: 'custom', name: 'G', baseUrl: 'https://g', model: 'legacy-m' }
        ]
      }),
      'utf8'
    )

    const settings = await new SettingsRepository(root).getSettings()
    expect(settings.version).toBe(2)
    expect(settings.activeModel).toBe('legacy-m')
  })

  it('keeps an explicit activeModel from a v2 file', async () => {
    const root = await createStorageRoot()

    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({
        version: 2,
        activeProviderId: 'p1',
        activeModel: 'glm-4.7',
        providers: [{ id: 'p1', type: 'official', name: 'GLM', vendorId: 'zhipu', keyRef: 'enc:x' }]
      }),
      'utf8'
    )

    const settings = await new SettingsRepository(root).getSettings()
    expect(settings.activeModel).toBe('glm-4.7')
    expect(settings.providers[0]).toMatchObject({ type: 'official', vendorId: 'zhipu' })
  })

  it('drops an official provider with an unknown or missing vendor', async () => {
    const root = await createStorageRoot()

    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({
        version: 2,
        providers: [
          { id: 'ok', type: 'official', name: 'DeepSeek', vendorId: 'deepseek', keyRef: 'enc:x' },
          { id: 'bad1', type: 'official', name: 'Bogus', vendorId: 'unknown', keyRef: 'enc:x' },
          { id: 'bad2', type: 'official', name: 'No vendor', keyRef: 'enc:x' }
        ]
      }),
      'utf8'
    )

    const settings = await new SettingsRepository(root).getSettings()
    expect(settings.providers.map((item) => item.id)).toEqual(['ok'])
  })

  it('clears activeModel when the active provider is deleted', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.upsertProvider(provider())
    await repository.setActiveProvider('p1', 'm')
    expect((await repository.getSettings()).activeModel).toBe('m')

    await repository.deleteProvider('p1')
    expect((await repository.getSettings()).activeModel).toBeUndefined()
  })

  it('does not recreate a deleted Claude provider when a late credential save arrives', async () => {
    const repository = new SettingsRepository(await createStorageRoot())
    await repository.upsertClaudeIsolatedProvider({
      keyRef: 'enc:initial',
      keyMask: 'sk-ant-…initial'
    })
    await repository.deleteProvider('builtin-claude-isolated')

    await expect(
      repository.updateClaudeIsolatedCredentialsIfExists({
        keyRef: 'enc:late',
        keyMask: 'sk-ant-…late'
      })
    ).resolves.toBe(false)
    expect((await repository.getSettings()).providers).toEqual([])
  })

  it('persists the active provider + model across a reload (app restart)', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.upsertProvider(provider())
    await repository.setActiveProvider('p1', 'my-model')

    // A fresh repository on the same storage dir models an app restart: the selection is read back.
    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.activeProviderId).toBe('p1')
    expect(reloaded.activeModel).toBe('my-model')
  })

  it('persists and clears disabledSkillIds via setSkillEnabled', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.setSkillEnabled('citation-formatter', false)
    expect((await repository.getSettings()).disabledSkillIds).toEqual(['citation-formatter'])

    // An explicit allow for a learnt-but-unverified skill is recorded separately from "not disabled",
    // because the verification gate withholds such skills regardless of the disabled list.
    await repository.setSkillEnabled('learnt-review', true, true)
    expect((await repository.getSettings()).trustedSkillIds).toEqual(['learnt-review'])

    // Turning it back off clears the allow as well, so the decision does not outlive the toggle.
    await repository.setSkillEnabled('learnt-review', false)
    expect((await repository.getSettings()).trustedSkillIds).toBeUndefined()

    // Re-enabling without the allow must not silently re-trust it, and must leave the disabled list
    // as clean as it found it (the assertions below depend on that).
    await repository.setSkillEnabled('learnt-review', true)
    expect((await repository.getSettings()).trustedSkillIds).toBeUndefined()

    // Re-enabling removes the id (and drops the field when the set becomes empty).
    await repository.setSkillEnabled('citation-formatter', true)
    expect((await repository.getSettings()).disabledSkillIds).toBeUndefined()
  })

  it('drops non-string / duplicate disabledSkillIds on read', async () => {
    const root = await createStorageRoot()

    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({ version: 2, providers: [], disabledSkillIds: ['a', 'a', 3, '', 'b'] }),
      'utf8'
    )

    expect((await new SettingsRepository(root).getSettings()).disabledSkillIds).toEqual(['a', 'b'])
  })

  it('persists and clears a per-language runtime selection via setRuntimeSelection', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    const external = {
      source: 'external' as const,
      interpreterPath: '/usr/bin/python3',
      appOwnedOverlay: false,
      packageInstallAuthorized: true
    }
    await repository.setRuntimeSelection('python', external)
    expect((await repository.getSettings()).notebookRuntimes).toEqual({ python: external })

    // Clearing (null) deletes the language entry and drops the whole map when it becomes empty.
    await repository.setRuntimeSelection('python', null)
    expect((await repository.getSettings()).notebookRuntimes).toBeUndefined()
  })

  it('keeps other languages when one is cleared', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.setRuntimeSelection('python', { source: 'managed' })
    await repository.setRuntimeSelection('r', { source: 'managed' })
    await repository.setRuntimeSelection('python', null)

    expect((await repository.getSettings()).notebookRuntimes).toEqual({ r: { source: 'managed' } })
  })

  it('rejects an external R selection (managed-only in v1)', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await expect(
      repository.setRuntimeSelection('r', {
        source: 'external',
        interpreterPath: '/usr/bin/Rscript',
        appOwnedOverlay: false,
        packageInstallAuthorized: false
      })
    ).rejects.toThrow(/managed/i)

    expect((await repository.getSettings()).notebookRuntimes).toBeUndefined()
  })

  it('rejects a malformed runtime selection (no interpreter path)', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await expect(
      repository.setRuntimeSelection('python', {
        source: 'external',
        interpreterPath: '',
        appOwnedOverlay: false,
        packageInstallAuthorized: false
      })
    ).rejects.toThrow(/invalid/i)
  })

  it('persists and clears a per-language runtime enablement via setRuntimeEnablement', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    const enablement = {
      enabled: { '/usr/bin/python3': true },
      installAuthorized: { '/usr/bin/python3': false }
    }
    await repository.setRuntimeEnablement('python', enablement)
    expect((await repository.getSettings()).notebookRuntimeEnablement).toEqual({
      python: enablement
    })

    // An entry that sanitizes to empty deletes the language and drops the map when it becomes empty.
    await repository.setRuntimeEnablement('python', { enabled: {}, installAuthorized: {} })
    expect((await repository.getSettings()).notebookRuntimeEnablement).toBeUndefined()
  })

  it('persists, dedupes, and clears the manual-interpreter catalog via setManualInterpreters', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    // Trim + dedupe on write.
    await repository.setManualInterpreters('python', [
      '/opt/py/bin/python3',
      '  /opt/py/bin/python3  ',
      '/other/python'
    ])
    expect((await repository.getSettings()).notebookManualInterpreters).toEqual({
      python: ['/opt/py/bin/python3', '/other/python']
    })

    // An empty list deletes the language and drops the map once empty.
    await repository.setManualInterpreters('python', [])
    expect((await repository.getSettings()).notebookManualInterpreters).toBeUndefined()
  })
})

describe('settings repository: unknown provider type on load (claude-default removal)', () => {
  // This is the upgrade-path guarantee #346 makes: an existing install with a stored
  // claude-default provider (and possibly an activeProviderId / activeModel pointing at it) must
  // come up cleanly on the next launch, with the unknown provider dropped, the active pointers
  // cleared, and a WARN log so the user can see what happened.

  const writeRawSettings = async (root: string, payload: object): Promise<void> => {
    await writeFile(join(root, 'settings.json'), JSON.stringify(payload), 'utf8')
  }

  it('drops a stored claude-default provider at load and logs a WARN with the unknown id+type', async () => {
    // The repository's `log` is a module-scoped const created via createLogger. We can't reach it
    // directly, so the test mocks the logger module at the top of the file and asserts the
    // repository called `warn` with the unknown id + type. The dedicated log-format tests in
    // logger.test.ts cover the formatting pipeline; this test pins the repository's call site.
    const { warn: warnSpy } = loggerMock
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await writeRawSettings(root, {
      version: 1,
      providers: [
        { id: 'p-custom', type: 'custom', name: 'Custom' },
        // claude-shared is a real, supported type: it must survive the allowlist, not be dropped.
        { id: 'builtin-claude-shared', type: 'claude-shared', name: 'Claude subscription' },
        { id: 'p-removed', type: 'claude-default', name: 'Old Local Claude' }
      ]
    })

    const settings = await repository.getSettings()
    expect(settings.providers.map((p) => p.id)).toEqual(['p-custom', 'builtin-claude-shared'])
    // One warn call for the dropped record, carrying id + type so an operator reading the log can
    // identify which provider was discarded.
    expect(warnSpy).toHaveBeenCalledWith(
      'dropping stored provider with unknown type',
      expect.objectContaining({ id: 'p-removed', type: 'claude-default' })
    )
  })

  it('clears activeProviderId and activeModel when the active provider is the dropped one', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await writeRawSettings(root, {
      version: 1,
      activeProviderId: 'p-removed',
      activeModel: 'claude-sonnet-4-5',
      providers: [
        {
          id: 'p-removed',
          type: 'claude-default',
          name: 'Old Local Claude',
          model: 'claude-sonnet-4-5'
        }
      ]
    })

    const settings = await repository.getSettings()

    // The dropped provider's id is no longer in the list, so the active pointer must be cleared.
    expect(settings.providers.find((p) => p.id === 'p-removed')).toBeUndefined()
    expect(settings.activeProviderId).toBeUndefined()
    // activeModel must follow the activeProviderId: a stale model without a provider is a half-state
    // the composer can pick up.
    expect(settings.activeModel).toBeUndefined()
  })

  it('keeps activeProviderId when the active provider survives the drop', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await writeRawSettings(root, {
      version: 1,
      activeProviderId: 'p-survives',
      activeModel: 'gpt-4o',
      providers: [
        { id: 'p-survives', type: 'custom', name: 'Survives', model: 'gpt-4o' },
        { id: 'p-removed', type: 'claude-default', name: 'Old Local Claude' }
      ]
    })

    const settings = await repository.getSettings()

    expect(settings.activeProviderId).toBe('p-survives')
    expect(settings.activeModel).toBe('gpt-4o')
    expect(settings.providers.find((p) => p.id === 'p-removed')).toBeUndefined()
  })
})

describe('auto-apply update flag', () => {
  it('keeps only a boolean autoApplyUpdate through sanitize', async () => {
    expect(sanitizeSettings({ autoApplyUpdate: true }).autoApplyUpdate).toBe(true)
    expect(sanitizeSettings({ autoApplyUpdate: false }).autoApplyUpdate).toBe(false)
    expect(sanitizeSettings({ autoApplyUpdate: 'yes' }).autoApplyUpdate).toBeUndefined()
  })

  it('persists true and drops false so absence stays the default (off)', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    await repository.setAutoApplyUpdate(true)
    expect((await repository.getSettings()).autoApplyUpdate).toBe(true)

    await repository.setAutoApplyUpdate(false)
    expect((await repository.getSettings()).autoApplyUpdate).toBeUndefined()
  })
})

describe('per-target skill availability', () => {
  it('round-trips a target set and drops what this build cannot read', async () => {
    const repository = new SettingsRepository(await createStorageRoot())

    const stored = await repository.setSkillAvailability({
      codex: { disabledSkillIds: ['pdf-notes', 'pdf-notes'] },
      'claude-code': { disabledSkillIds: [] },
      broken: { disabledSkillIds: 'not-a-list' } as never
    })

    expect(stored.skillAvailability).toEqual({ codex: { disabledSkillIds: ['pdf-notes'] } })
    expect((await repository.getSettings()).skillAvailability).toEqual({
      codex: { disabledSkillIds: ['pdf-notes'] }
    })
  })

  it('clears the setting when nothing usable is left', async () => {
    const repository = new SettingsRepository(await createStorageRoot())
    await repository.setSkillAvailability({ codex: { disabledSkillIds: ['pdf-notes'] } })

    const cleared = await repository.setSkillAvailability({ codex: { disabledSkillIds: [] } })

    // "No target withholds anything" is the absence of the setting, not an empty map.
    expect(cleared.skillAvailability).toBeUndefined()
  })
})

describe('execution protection settings', () => {
  it('keeps a known remote policy and resolves an unknown one to the default', () => {
    expect(sanitizeExecutionProtectionSettings({ remoteUnprotectedPolicy: 'deny' })).toEqual({
      remoteUnprotectedPolicy: 'deny'
    })
    expect(sanitizeExecutionProtectionSettings({ remoteUnprotectedPolicy: 'remembered' })).toEqual({
      remoteUnprotectedPolicy: 'remembered'
    })
    // A hand-edited file must not be able to reach a silent policy: unknown values fall back to the
    // default (ask explicitly) instead of being dropped or trusted.
    expect(sanitizeExecutionProtectionSettings({ remoteUnprotectedPolicy: 'silent' })).toEqual({
      remoteUnprotectedPolicy: 'deny'
    })
    expect(sanitizeExecutionProtectionSettings({})).toEqual({
      remoteUnprotectedPolicy: 'deny'
    })
    expect(sanitizeExecutionProtectionSettings('deny')).toBeUndefined()
    expect(sanitizeExecutionProtectionSettings(null)).toBeUndefined()
  })

  it('round-trips the policy through settings.json', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)

    await repository.setExecutionProtection({ remoteUnprotectedPolicy: 'deny' })
    expect((await repository.getSettings()).executionProtection).toEqual({
      remoteUnprotectedPolicy: 'deny'
    })

    const raw = JSON.parse(await readFile(join(root, 'settings.json'), 'utf8')) as {
      executionProtection?: { remoteUnprotectedPolicy?: string }
    }
    expect(raw.executionProtection?.remoteUnprotectedPolicy).toBe('deny')
  })

  it('falls back to the default when the stored value is unreadable', async () => {
    const root = await createStorageRoot()
    await writeFile(
      join(root, 'settings.json'),
      JSON.stringify({ version: 2, executionProtection: { remoteUnprotectedPolicy: 'whatever' } })
    )
    const repository = new SettingsRepository(root)
    expect((await repository.getSettings()).executionProtection).toEqual({
      remoteUnprotectedPolicy: 'deny'
    })
  })
})

describe('settings repository — export attribution', () => {
  it('stores the affiliation beside the author and keeps it across a reload', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)
    await repository.setExportAuthor('Abel Wang', 'person', '浙江大学医学院附属第二医院')

    // 重新开一个仓库读同一个根：验的是「写进文件了」，不是「进程里记住了」。
    const reloaded = await new SettingsRepository(root).getSettings()
    expect(reloaded.exportAuthor).toBe('Abel Wang')
    expect(reloaded.exportAuthorKind).toBe('person')
    expect(reloaded.exportAffiliation).toBe('浙江大学医学院附属第二医院')
  })

  it('leaves a stored affiliation alone when the call does not mention it', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)
    await repository.setExportAuthor('Abel Wang', 'person', 'zerolink Bio')

    // 只改署名文字，不带 affiliation —— 机构不能被顺手抹掉。
    await repository.setExportAuthor('Abel Wang (NEOlab)', 'person')
    const settings = await repository.getSettings()
    expect(settings.exportAuthor).toBe('Abel Wang (NEOlab)')
    expect(settings.exportAffiliation).toBe('zerolink Bio')
  })

  it('clears the affiliation on an empty string, and on clearing the author', async () => {
    const root = await createStorageRoot()
    const repository = new SettingsRepository(root)
    await repository.setExportAuthor('Abel Wang', 'person', 'zerolink Bio')

    // 空串 = 用户清空了这一栏（与「这次没提机构」是两件事）。
    await repository.setExportAuthor('Abel Wang', 'person', '')
    expect((await repository.getSettings()).exportAffiliation).toBeUndefined()

    await repository.setExportAuthor('Abel Wang', 'person', 'zerolink Bio')
    // 没有署名时机构一并清掉：留着一个没有作者的机构是悬空的偏好。
    await repository.setExportAuthor(undefined, 'person')
    const cleared = await repository.getSettings()
    expect(cleared.exportAuthor).toBeUndefined()
    expect(cleared.exportAuthorKind).toBeUndefined()
    expect(cleared.exportAffiliation).toBeUndefined()
  })
})

// Windows rejects `rename` onto a destination another process holds open (real-time scanner, search
// indexer, a second instance). The write is fine and the condition clears, so the publication retries;
// what these tests pin down is that the mutation lands, the temp file never survives, and a lock that
// really does not clear is still reported rather than swallowed.
describe('settings repository: publishing settings.json under a transient rename lock', () => {
  const lockedError = (code: string): NodeJS.ErrnoException =>
    Object.assign(new Error(`${code}: operation not permitted, rename`), { code })

  const leftovers = async (root: string): Promise<string[]> =>
    (await readdir(root)).filter((name) => name.endsWith('.tmp'))

  it('retries a lock the platform reports as transient and lands the mutation', async () => {
    const root = await createStorageRoot()
    let locksLeft = 2
    const renameFile = vi.fn(async (from: string, to: string) => {
      if (locksLeft > 0) {
        locksLeft -= 1
        throw lockedError('EPERM')
      }
      await rename(from, to)
    })
    const repository = new SettingsRepository(root, { renameFile, retryDelaysMs: [0, 0, 0] })

    await expect(repository.upsertProvider(provider())).resolves.toMatchObject({
      providers: [expect.objectContaining({ id: 'p1' })]
    })

    // 换一个仓库读同一个根：验的是「写进文件了」，不是「进程里记住了」。
    await expect(new SettingsRepository(root).getSettings()).resolves.toMatchObject({
      providers: [expect.objectContaining({ id: 'p1' })]
    })
    expect(await leftovers(root)).toEqual([])
    expect(warnSpy).toHaveBeenCalledTimes(2)
    expect(warnSpy.mock.calls.map((call) => call[0])).toEqual([
      'settings rename hit a transient lock; retrying',
      'settings rename hit a transient lock; retrying'
    ])
  })

  it('reports the lock that never clears instead of pretending the write landed', async () => {
    const root = await createStorageRoot()
    const renameFile = vi.fn(async () => {
      throw lockedError('EPERM')
    })
    const repository = new SettingsRepository(root, { renameFile, retryDelaysMs: [0, 0, 0] })

    await expect(repository.upsertProvider(provider())).rejects.toMatchObject({ code: 'EPERM' })
    // 三档重试 + 最后一次原样抛出：窗口用尽就不再假装还能等到。
    expect(renameFile).toHaveBeenCalledTimes(4)
    expect(await leftovers(root)).toEqual([])
  })

  it('does not retry a failure that is not a lock', async () => {
    const root = await createStorageRoot()
    const renameFile = vi.fn(async () => {
      throw lockedError('EXDEV')
    })
    const repository = new SettingsRepository(root, { renameFile, retryDelaysMs: [0, 0, 0] })

    await expect(repository.upsertProvider(provider())).rejects.toMatchObject({ code: 'EXDEV' })
    expect(renameFile).toHaveBeenCalledTimes(1)
    expect(warnSpy).not.toHaveBeenCalled()
    expect(await leftovers(root)).toEqual([])
  })
})
