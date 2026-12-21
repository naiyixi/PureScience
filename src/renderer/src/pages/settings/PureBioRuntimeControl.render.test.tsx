// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n', () => {
  const labels: Record<string, string> = {
    'settings.agentBuiltinDownload': 'Download runtime',
    'settings.agentBuiltinDownloading': 'Downloading and verifying…',
    'settings.agentBuiltinRedownload': 'Download again',
    'settings.agentBuiltinUpdate': 'Update',
    'settings.agentBuiltinRuntimeInstalled': 'Runtime v{version} downloaded',
    'settings.agentBuiltinRuntimeInvalid': 'Runtime check failed ({reason})',
    'settings.agentBuiltinDownloadFailed': 'Download failed: {detail}',
    'settings.agentBuiltinRemove': 'Remove',
    'settings.agentBuiltinRemoving': 'Removing…',
    'settings.agentBuiltinRemoveFailed': 'Remove failed: {detail}'
  }
  const t = (key: string, vars?: Record<string, string | number>): string =>
    (labels[key] ?? key)
      .replace('{version}', String(vars?.version ?? ''))
      .replace('{reason}', String(vars?.reason ?? ''))
      .replace('{detail}', String(vars?.detail ?? ''))
  return {
    useLanguage: () => ({ t, language: 'en', setLanguage: vi.fn() }),
    useT: () => t,
    LanguageProvider: ({ children }: { children: React.ReactNode }) => children
  }
})

import { PureBioRuntimeControl } from './PureBioRuntimeControl'
import { usePureBioRuntime } from './use-purebio-runtime'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const Harness = (): React.JSX.Element => {
  const state = usePureBioRuntime()
  return (
    <PureBioRuntimeControl
      view={state.view}
      installing={state.installing}
      removing={state.removing}
      error={state.error}
      install={state.install}
      remove={state.remove}
    />
  )
}

type Api = {
  getPurebioRuntime?: () => Promise<unknown>
  installPurebioRuntime?: () => Promise<unknown>
  uninstallPurebioRuntime?: () => Promise<unknown>
}

const mockApi = (settings: Api | undefined): void => {
  ;(window as unknown as { api: unknown }).api = settings === undefined ? undefined : { settings }
}

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('PureBioRuntimeControl', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    mockApi(undefined)
  })

  const render = (): Promise<void> =>
    act(async () => {
      root.render(<Harness />)
    })

  const byTestId = <T extends Element>(id: string): T | null =>
    container.querySelector<T>(`[data-testid="${id}"]`)

  it('offers a download button when nothing is installed, then shows the pinned version', async () => {
    const install = vi.fn(async () => ({
      ok: true,
      runtime: { status: 'installed', version: '3.2.1', sha256: 'a'.repeat(64), installedAt: 1 }
    }))
    mockApi({
      getPurebioRuntime: async () => ({ status: 'not-installed' }),
      installPurebioRuntime: install
    })
    await render()
    await flush()

    const button = byTestId<HTMLButtonElement>('purebio-runtime-download')
    expect(button?.textContent).toBe('Download runtime')
    expect(byTestId('purebio-runtime-status')).toBeNull()

    await act(async () => {
      button?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()

    expect(install).toHaveBeenCalledTimes(1)
    expect(byTestId('purebio-runtime-status')?.textContent).toBe('Runtime v3.2.1 downloaded')
    expect(byTestId('purebio-runtime-download')).toBeNull()
  })

  it('shows the installed version, an update key instead of download, and installs the newer runtime', async () => {
    const install = vi.fn(async () => ({
      ok: true,
      runtime: { status: 'installed', version: '3.2.3', sha256: 'b'.repeat(64), installedAt: 2 }
    }))
    mockApi({
      getPurebioRuntime: async () => ({ status: 'installed', version: '3.2.1' }),
      installPurebioRuntime: install
    })
    await render()
    await flush()
    expect(byTestId('purebio-runtime-status')?.textContent).toBe('Runtime v3.2.1 downloaded')
    expect(byTestId('purebio-runtime-download')).toBeNull()
    const update = byTestId<HTMLButtonElement>('purebio-runtime-update')
    expect(update?.textContent).toBe('Update')

    await act(async () => {
      update?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()

    expect(install).toHaveBeenCalledTimes(1)
    expect(byTestId('purebio-runtime-status')?.textContent).toBe('Runtime v3.2.3 downloaded')
    expect(byTestId('purebio-runtime-update')?.textContent).toBe('Update')
  })

  it('names an invalid install and offers a fresh download whose failure is shown with its reason', async () => {
    const install = vi.fn(async () => ({
      ok: false,
      reason: 'entry-unreachable',
      detail: 'GET purebio-agent.cjs answered HTTP 404'
    }))
    mockApi({
      getPurebioRuntime: async () => ({
        status: 'invalid',
        reason: 'entry-sha256-mismatch',
        detail: 'sha mismatch'
      }),
      installPurebioRuntime: install
    })
    await render()
    await flush()

    expect(byTestId('purebio-runtime-invalid')?.textContent).toBe(
      'Runtime check failed (entry-sha256-mismatch)'
    )
    const button = byTestId<HTMLButtonElement>('purebio-runtime-download')
    expect(button?.textContent).toBe('Download again')

    await act(async () => {
      button?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()
    expect(byTestId('purebio-runtime-error')?.textContent).toBe(
      'Download failed: entry-unreachable: GET purebio-agent.cjs answered HTTP 404'
    )
  })

  it('offers to remove an installed runtime, then shows the download button again', async () => {
    const uninstall = vi.fn(async () => ({ ok: true, view: { status: 'not-installed' } }))
    mockApi({
      getPurebioRuntime: async () => ({ status: 'installed', version: '3.2.1' }),
      installPurebioRuntime: vi.fn(),
      uninstallPurebioRuntime: uninstall
    })
    await render()
    await flush()

    expect(byTestId('purebio-runtime-download')).toBeNull()
    const button = byTestId<HTMLButtonElement>('purebio-runtime-remove')
    expect(button?.textContent).toBe('Remove')

    await act(async () => {
      button?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()

    expect(uninstall).toHaveBeenCalledTimes(1)
    expect(byTestId('purebio-runtime-status')).toBeNull()
    expect(byTestId('purebio-runtime-remove')).toBeNull()
    expect(byTestId('purebio-runtime-download')?.textContent).toBe('Download runtime')
  })

  it('names a failed removal with its reason instead of calling it a download failure', async () => {
    mockApi({
      getPurebioRuntime: async () => ({ status: 'installed', version: '3.2.1' }),
      installPurebioRuntime: vi.fn(),
      uninstallPurebioRuntime: async () => ({
        ok: false,
        reason: 'remove-failed',
        detail: 'EPERM: operation not permitted'
      })
    })
    await render()
    await flush()

    await act(async () => {
      byTestId<HTMLButtonElement>('purebio-runtime-remove')?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()
    expect(byTestId('purebio-runtime-error')?.textContent).toBe(
      'Remove failed: remove-failed: EPERM: operation not permitted'
    )
    // The install is still there: the status line and its Remove button stay.
    expect(byTestId('purebio-runtime-status')?.textContent).toBe('Runtime v3.2.1 downloaded')
  })

  it('lets a click on the status line reach the card, while the buttons keep their click', async () => {
    // The control sits inside the PureBio-agent card, whose whole surface selects it. A click that landed on
    // the block used to be swallowed (clicking the middle of the card did nothing); only the buttons may
    // stop the event now.
    mockApi({
      getPurebioRuntime: async () => ({ status: 'installed', version: '3.2.1' }),
      installPurebioRuntime: vi.fn(),
      uninstallPurebioRuntime: vi.fn(async () => ({ ok: true, view: { status: 'not-installed' } }))
    })
    const card = vi.fn()
    await act(async () => {
      root.render(
        <div onClick={card}>
          <Harness />
        </div>
      )
    })
    await flush()

    await act(async () => {
      byTestId<HTMLElement>('purebio-runtime-status')?.click()
    })
    expect(card).toHaveBeenCalledTimes(1)

    await act(async () => {
      byTestId<HTMLButtonElement>('purebio-runtime-remove')?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    await flush()
    expect(card).toHaveBeenCalledTimes(1)
  })

  it('renders nothing when the window has no such bridge', async () => {
    mockApi(undefined)
    await render()
    await flush()
    expect(container.innerHTML).toBe('')
  })
})
