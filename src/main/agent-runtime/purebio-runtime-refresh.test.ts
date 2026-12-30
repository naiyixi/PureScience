import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  installPureBioRuntime: vi.fn(),
  readInstalledPureBioRuntime: vi.fn(),
  resolvePureBioRuntimeBaseUrl: vi.fn(() => 'https://channel.example/purebio-agent')
}))

vi.mock('./runtime-installer', () => mocks)

import {
  refreshOutdatedPureBioRuntime,
  resetPureBioRuntimeRefreshStateForTests
} from './purebio-runtime-refresh'

describe('refreshOutdatedPureBioRuntime', () => {
  beforeEach(() => {
    resetPureBioRuntimeRefreshStateForTests()
    mocks.installPureBioRuntime.mockReset()
    mocks.readInstalledPureBioRuntime.mockReset()
  })
  afterEach(() => resetPureBioRuntimeRefreshStateForTests())

  it('installs from the channel and reports the newer version', async () => {
    mocks.installPureBioRuntime.mockResolvedValue({
      ok: true,
      version: '3.2.4',
      sha256: 'a'.repeat(64),
      directory: '/tmp/x',
      installedAt: 1,
      source: 'channel'
    })
    mocks.readInstalledPureBioRuntime.mockResolvedValue({
      status: 'installed',
      version: '3.2.4',
      sha256: 'a'.repeat(64),
      directory: '/tmp/x',
      installedAt: 1,
      source: 'channel'
    })

    await expect(
      refreshOutdatedPureBioRuntime({ installedVersion: '3.2.1', runtimeRoot: '/tmp/root' })
    ).resolves.toEqual({ status: 'updated', version: '3.2.4' })
    expect(mocks.installPureBioRuntime).toHaveBeenCalledWith({
      runtimeRoot: '/tmp/root',
      baseUrl: 'https://channel.example/purebio-agent',
      installedVersion: '3.2.1'
    })
  })

  it('reports skipped when the channel is not newer than the installed runtime', async () => {
    mocks.installPureBioRuntime.mockResolvedValue({
      ok: true,
      version: '3.2.1',
      sha256: 'a'.repeat(64),
      directory: '/tmp/x',
      installedAt: 1,
      source: 'channel'
    })
    mocks.readInstalledPureBioRuntime.mockResolvedValue({
      status: 'installed',
      version: '3.2.1',
      sha256: 'a'.repeat(64),
      directory: '/tmp/x',
      installedAt: 1,
      source: 'channel'
    })

    await expect(
      refreshOutdatedPureBioRuntime({ installedVersion: '3.2.1', runtimeRoot: '/tmp/root' })
    ).resolves.toEqual({ status: 'skipped', reason: 'channel-not-newer' })
  })

  it('passes the installed version so the installer can refuse a downgrade to the channel', async () => {
    mocks.installPureBioRuntime.mockResolvedValue({
      ok: false,
      reason: 'channel-not-newer',
      detail: 'channel serves 3.2.6; 3.2.7 is already installed'
    })

    await expect(
      refreshOutdatedPureBioRuntime({ installedVersion: '3.2.7', runtimeRoot: '/tmp/root' })
    ).resolves.toEqual({ status: 'skipped', reason: 'channel-not-newer' })
    expect(mocks.readInstalledPureBioRuntime).not.toHaveBeenCalled()
  })

  it('attempts once per installed version so a broken channel cannot retry every turn', async () => {
    mocks.installPureBioRuntime.mockResolvedValue({
      ok: false,
      reason: 'network',
      detail: 'offline'
    })

    await expect(
      refreshOutdatedPureBioRuntime({ installedVersion: '3.2.1', runtimeRoot: '/tmp/root' })
    ).resolves.toEqual({ status: 'skipped', reason: 'network' })
    await expect(
      refreshOutdatedPureBioRuntime({ installedVersion: '3.2.1', runtimeRoot: '/tmp/root' })
    ).resolves.toEqual({ status: 'skipped', reason: 'already-attempted' })
    expect(mocks.installPureBioRuntime).toHaveBeenCalledTimes(1)
  })
})
