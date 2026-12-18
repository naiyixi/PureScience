import { describe, expect, it, vi } from 'vitest'

import { RENDERER_CONTRACT_GROUPS } from '../../shared/renderer-contract-catalog'
import {
  createApplicationCommandRouter,
  type ApplicationCallerLease,
  type ApplicationCommand,
  type ApplicationInvocation
} from '../application-command-router'
import { createWebCallerContext } from '../caller-context'
import {
  registerCoreSettingsApplicationCommands,
  settingsCoreApplicationCommandGroup,
  settingsCoreApplicationCommands,
  type CoreSettingsApplicationCommandDependencies
} from './application-commands'

const expectedChannels = [
  'settings:cancel-claude-login',
  'settings:cancel-codex-login',
  'settings:cancel-isolated-claude-login',
  'settings:check-environment',
  'settings:detect-claude',
  'settings:detect-codebuddy',
  'settings:detect-codex',
  'settings:detect-deepseek-harness',
  'settings:detect-hermes',
  'settings:detect-opencode',
  'settings:execution-protection',
  'settings:skill-availability',
  'settings:function-models',
  'settings:get-connector-detail',
  'settings:get-memory',
  'settings:list-credentials',
  'settings:third-party-licenses',
  'settings:get-egress',
  'settings:get-auto-apply',
  'settings:list-external-compute-endpoints',
  'settings:get-package-mirror',
  'settings:get-proxy',
  'settings:get-preflight',
  'settings:get-settings',
  'settings:get-skill-detail',
  'settings:install-claude',
  'settings:install-deepseek-harness',
  'settings:install-codebuddy',
  'settings:install-codex',
  'settings:install-hermes',
  'settings:install-opencode',
  'settings:encryption-available',
  'settings:npm-available',
  'settings:list-app-icons',
  'settings:get-local-parsing-models',
  'settings:download-local-parsing-model',
  'settings:list-connectors',
  'settings:list-skills',
  'settings:skill-reuse',
  'settings:mark-onboarding-complete',
  'settings:preview-agent-home-skill',
  'settings:preview-github-skill',
  'settings:preview-skill-zip',
  'settings:refresh-provider-models',
  'settings:scan-repo-skills',
  'settings:set-app-icon-variant',
  'settings:set-ui-language',
  // 4.3：导出署名与许可。名字写在这里而不是只写在注册表里，是为了让「通道清单」这件事永远是一次显式改动。
  'settings:set-export-author',
  'settings:set-export-license',
  'settings:set-close-preference',
  'settings:set-default-permission-profile',
  'settings:set-memory',
  'settings:set-use-intent',
  'settings:set-credential',
  'settings:delete-credential',
  'settings:test-credential',
  'settings:set-egress',
  'settings:set-auto-apply',
  'egress:respond-approval',
  'settings:set-external-compute-endpoint',
  'settings:delete-external-compute-endpoint',
  'settings:set-builtin-agent',
  'settings:set-notifications-enabled',
  'settings:set-package-mirror',
  'settings:set-proxy',
  'settings:validate-provider',
  'settings:xai-oauth-start',
  'settings:xai-oauth-complete',
  'settings:xai-oauth-refresh',
  'settings:xai-oauth-status',
  'settings:xai-oauth-logout',
  'settings:export-mcp-servers',
  'settings:import-mcp-servers',
  'settings:get-purebio-runtime',
  'settings:install-purebio-runtime',
  'settings:uninstall-purebio-runtime'
] as const

type CommandArgs<Command> =
  Command extends ApplicationCommand<string, infer Args, unknown> ? Args : never

const callerLease = (): ApplicationCallerLease =>
  Object.freeze({
    leaseId: 'settings-client',
    generation: 1,
    signal: new AbortController().signal,
    isCurrent: () => true
  })

const invocation = <Args extends readonly unknown[]>(
  args: Args,
  location: 'local' | 'remote' = 'local'
): ApplicationInvocation<Args> =>
  Object.freeze({
    callerContext: createWebCallerContext('settings-client', { location }),
    callerLease: callerLease(),
    args
  })

const createDependencies = (): Readonly<{
  appearance: ReturnType<typeof vi.fn>
  dependencies: CoreSettingsApplicationCommandDependencies
  emitInstallEvent: ReturnType<typeof vi.fn>
  serviceMethod: (
    name: keyof CoreSettingsApplicationCommandDependencies['service']
  ) => ReturnType<typeof vi.fn>
}> => {
  const methods = new Map<PropertyKey, ReturnType<typeof vi.fn>>()
  const service = new Proxy(
    {},
    {
      get: (_target, property) => {
        let method = methods.get(property)
        if (!method) {
          method = vi.fn()
          methods.set(property, method)
        }
        return method
      }
    }
  ) as CoreSettingsApplicationCommandDependencies['service']
  const appearance = vi.fn()
  const emitInstallEvent = vi.fn()

  return {
    appearance,
    dependencies: {
      service,
      appearance: { setAppIconVariant: appearance },
      emitInstallEvent,
      listAppIconPreviews: vi.fn(() => [])
    },
    emitInstallEvent,
    serviceMethod: (name) => service[name] as ReturnType<typeof vi.fn>
  }
}

describe('Settings core application commands', () => {
  it('installs the exact 73-command inventory and dispatches a remote-safe preflight query', async () => {
    const { dependencies, serviceMethod } = createDependencies()
    const preflight = { agentReady: true }
    serviceMethod('getPreflight').mockResolvedValue(preflight)
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)
    const settingsChannels = RENDERER_CONTRACT_GROUPS.find(
      (group) => group.capability === 'settings'
    )?.contracts.map((contract) => contract.channel)

    expect(settingsCoreApplicationCommandGroup.commands.map((command) => command.name)).toEqual(
      expectedChannels
    )
    expect(settingsChannels).toEqual(
      expect.arrayContaining([
        ...expectedChannels.filter((channel) => channel !== 'egress:respond-approval')
      ])
    )
    expect(router.dispatcher.commandNames()).toEqual([...expectedChannels].sort())
    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.getPreflight,
        invocation([] as const, 'remote')
      )
    ).resolves.toBe(preflight)
    expect(serviceMethod('getPreflight')).toHaveBeenCalledOnce()
  })

  it('applies an egress decision that arrives as one request object', async () => {
    const { dependencies, serviceMethod } = createDependencies()
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)

    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.respondApproval,
      invocation([{ requestId: 'egress-9', decision: 'allow_once' }] as const)
    )

    // The web surface sends one request object, exactly as the preload bridge does. Reading two positional
    // arguments here made the lookup key that whole object, so the decision was dropped and the suspended
    // request ran to its timeout while the card stayed on screen.
    expect(serviceMethod('respondEgressApproval')).toHaveBeenCalledWith('egress-9', 'allow_once')
  })

  it('routes the protection matrix read and the remote-policy write through one channel', async () => {
    const { dependencies, serviceMethod } = createDependencies()
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)
    const matrix = { platform: 'darwin', surfaces: [] }
    serviceMethod('getExecutionProtectionMatrix').mockResolvedValue(matrix)
    serviceMethod('setRemoteUnprotectedPolicy').mockResolvedValue({ matrix })

    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.executionProtection,
        invocation([{ action: 'matrix' }] as const)
      )
    ).resolves.toEqual({ matrix })

    // A write returns the freshly resolved matrix, so the panel never renders a level that predates
    // the change it just made.
    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.executionProtection,
        invocation([{ action: 'set-remote-policy', policy: 'deny' }] as const)
      )
    ).resolves.toEqual({ matrix })
    expect(serviceMethod('setRemoteUnprotectedPolicy')).toHaveBeenCalledWith('deny')

    // Local-only by construction: a paired remote browser may neither read nor change this machine's
    // protection policy, so the command must refuse a remote caller before touching the service.
    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.executionProtection,
        invocation([{ action: 'matrix' }] as const, 'remote')
      )
    ).rejects.toThrow()
    expect(serviceMethod('getExecutionProtectionMatrix')).toHaveBeenCalledTimes(1)
  })

  it('delegates canonical requests for every direct remote-safe owner command', async () => {
    const { dependencies, serviceMethod } = createDependencies()
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)
    const invoke = <Command extends keyof typeof settingsCoreApplicationCommands>(
      command: Command,
      args: CommandArgs<(typeof settingsCoreApplicationCommands)[Command]>
    ): Promise<unknown> =>
      router.dispatcher.invoke(settingsCoreApplicationCommands[command], invocation(args, 'remote'))

    await invoke('checkEnvironment', [])
    await invoke('detectClaude', [])
    await invoke('detectCodex', [])
    await invoke('detectOpencode', [])
    await invoke('getConnectorDetail', ['connector-1'])
    await invoke('getPackageMirror', [])
    await invoke('getSettings', [])
    await invoke('getSkillDetail', ['skill-1'])
    await invoke('isEncryptionAvailable', [])
    await invoke('isNpmAvailable', [])
    await invoke('listAppIcons', [])
    await invoke('listConnectors', [])
    await invoke('listSkills', [])
    await invoke('markOnboardingComplete', [])
    await invoke('previewAgentHomeSkill', [{ source: 'agents', slug: 'demo' }])
    await invoke('previewGitHubSkill', [{ url: 'https://github.com/org/repo' }])
    await invoke('previewSkillZip', [{ dataBase64: 'AA==' }])
    await invoke('refreshProviderModels', [{ providerId: 'provider-1' }])
    await invoke('scanRepoSkills', [{ repo: 'org/repo' }])
    await invoke('validateProvider', [{ providerId: 'provider-1' }])

    expect(serviceMethod('getConnectorDetail')).toHaveBeenCalledWith('connector-1')
    expect(serviceMethod('getSkillDetail')).toHaveBeenCalledWith('skill-1')
    expect(serviceMethod('previewAgentHomeSkill')).toHaveBeenCalledWith({
      source: 'agents',
      slug: 'demo'
    })
    expect(serviceMethod('previewGitHubSkill')).toHaveBeenCalledWith({
      url: 'https://github.com/org/repo'
    })
    expect(serviceMethod('previewSkillZip')).toHaveBeenCalledWith({ dataBase64: 'AA==' })
    expect(serviceMethod('refreshProviderModels')).toHaveBeenCalledWith({
      providerId: 'provider-1'
    })
    expect(serviceMethod('scanRepoSkills')).toHaveBeenCalledWith({ repo: 'org/repo' })
    expect(serviceMethod('validateProvider')).toHaveBeenCalledWith({ providerId: 'provider-1' })
  })

  it('rejects all eleven local-only commands before an owner can run', async () => {
    const { appearance, dependencies, serviceMethod } = createDependencies()
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)

    const attempts = [
      [settingsCoreApplicationCommands.cancelClaudeLogin, []],
      [settingsCoreApplicationCommands.cancelCodexLogin, []],
      [settingsCoreApplicationCommands.cancelIsolatedClaudeLogin, []],
      [settingsCoreApplicationCommands.installClaude, [{ source: 'managed' }]],
      [settingsCoreApplicationCommands.installCodex, [{ source: 'managed' }]],
      [settingsCoreApplicationCommands.installOpencode, [{ source: 'managed' }]],
      [settingsCoreApplicationCommands.setAppIconVariant, [{ variant: 'dark' }]],
      [settingsCoreApplicationCommands.setClosePreference, [{ preference: 'quit' }]],
      [settingsCoreApplicationCommands.setDefaultPermissionProfile, [{ profile: 'auto' }]],
      [settingsCoreApplicationCommands.setNotificationsEnabled, [{ enabled: true }]],
      [settingsCoreApplicationCommands.setPackageMirror, [{}]]
    ] as const

    for (const [command, args] of attempts) {
      await expect(router.dispatcher.invoke(command, invocation(args, 'remote'))).rejects.toThrow(
        `Channel only available from the local app: ${command.name}`
      )
    }
    expect(serviceMethod('cancelClaudeLogin')).not.toHaveBeenCalled()
    expect(serviceMethod('cancelCodexLogin')).not.toHaveBeenCalled()
    expect(serviceMethod('cancelClaudeIsolatedLogin')).not.toHaveBeenCalled()
    expect(serviceMethod('installClaude')).not.toHaveBeenCalled()
    expect(serviceMethod('installCodex')).not.toHaveBeenCalled()
    expect(serviceMethod('installOpencode')).not.toHaveBeenCalled()
    expect(appearance).not.toHaveBeenCalled()
    expect(serviceMethod('setClosePreference')).not.toHaveBeenCalled()
    expect(serviceMethod('setDefaultPermissionProfile')).not.toHaveBeenCalled()
    expect(serviceMethod('setNotificationsEnabled')).not.toHaveBeenCalled()
    expect(serviceMethod('setPackageMirror')).not.toHaveBeenCalled()
  })

  it('delegates local requests without taking persistence or native-effect ownership', async () => {
    const { appearance, dependencies, emitInstallEvent, serviceMethod } = createDependencies()
    const installEvent = {
      kind: 'log' as const,
      installId: 'install-1',
      stream: 'system' as const,
      chunk: 'started'
    }
    const installProgressEvent = {
      kind: 'progress' as const,
      installId: 'install-1',
      phase: 'download' as const,
      percent: 50
    }
    serviceMethod('installClaude').mockImplementation(async (_request, onEvent) => {
      onEvent(installEvent)
      onEvent(installProgressEvent)
      return { installId: 'install-1', ok: true }
    })
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)

    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.cancelClaudeLogin,
      invocation([] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.cancelCodexLogin,
      invocation([] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.cancelIsolatedClaudeLogin,
      invocation([] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.installClaude,
      invocation([{ source: 'managed' }] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.installCodex,
      invocation([{ source: 'npm' }] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.installOpencode,
      invocation([{ source: 'official-script' }] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.setAppIconVariant,
      invocation([{ variant: 'dark' }] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.setClosePreference,
      invocation([{}] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.setDefaultPermissionProfile,
      invocation([{ profile: 'auto' }] as const)
    )
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.setNotificationsEnabled,
      invocation([{ enabled: false }] as const)
    )
    const mirror = { pypiIndex: 'https://pypi.example/simple' }
    await router.dispatcher.invoke(
      settingsCoreApplicationCommands.setPackageMirror,
      invocation([mirror] as const)
    )

    expect(serviceMethod('cancelClaudeLogin')).toHaveBeenCalledOnce()
    expect(serviceMethod('cancelCodexLogin')).toHaveBeenCalledOnce()
    expect(serviceMethod('cancelClaudeIsolatedLogin')).toHaveBeenCalledOnce()
    expect(serviceMethod('installClaude')).toHaveBeenCalledWith(
      { source: 'managed' },
      emitInstallEvent
    )
    expect(serviceMethod('installCodex')).toHaveBeenCalledWith({ source: 'npm' }, emitInstallEvent)
    expect(serviceMethod('installOpencode')).toHaveBeenCalledWith(
      { source: 'official-script' },
      emitInstallEvent
    )
    expect(emitInstallEvent.mock.calls.map(([event]) => event)).toEqual([
      installEvent,
      installProgressEvent
    ])
    expect(emitInstallEvent.mock.calls[0]?.[0]).toBe(installEvent)
    expect(emitInstallEvent.mock.calls[1]?.[0]).toBe(installProgressEvent)
    expect(appearance).toHaveBeenCalledWith('dark')
    expect(serviceMethod('setClosePreference')).toHaveBeenCalledWith(undefined)
    expect(serviceMethod('setDefaultPermissionProfile')).toHaveBeenCalledWith('auto')
    expect(serviceMethod('setNotificationsEnabled')).toHaveBeenCalledWith(false)
    expect(serviceMethod('setPackageMirror')).toHaveBeenCalledWith(mirror)
  })

  it('preserves exact validation errors before Settings or appearance owners run', async () => {
    const { appearance, dependencies, serviceMethod } = createDependencies()
    const router = createApplicationCommandRouter()
    registerCoreSettingsApplicationCommands(router.registrar, dependencies)

    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.setAppIconVariant,
        invocation([{ variant: 'sparkle' } as never] as const)
      )
    ).rejects.toThrow('Unknown app icon variant: sparkle')
    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.setClosePreference,
        invocation([{ preference: 'close' } as never] as const)
      )
    ).rejects.toThrow('Invalid close preference: close')
    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.setDefaultPermissionProfile,
        invocation([{ profile: 'always' } as never] as const)
      )
    ).rejects.toThrow('Unknown default permission profile: always')
    await expect(
      router.dispatcher.invoke(
        settingsCoreApplicationCommands.setNotificationsEnabled,
        invocation([{ enabled: 'yes' } as never] as const)
      )
    ).rejects.toThrow('Invalid notifications-enabled flag: yes')

    expect(appearance).not.toHaveBeenCalled()
    expect(serviceMethod('setClosePreference')).not.toHaveBeenCalled()
    expect(serviceMethod('setDefaultPermissionProfile')).not.toHaveBeenCalled()
    expect(serviceMethod('setNotificationsEnabled')).not.toHaveBeenCalled()
  })
})
