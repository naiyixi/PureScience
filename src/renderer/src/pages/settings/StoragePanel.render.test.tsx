// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StoragePanel } from './StoragePanel'
import { createInitialSettingsState, useSettingsStore } from '@/stores/settings-store'
import type { EnvironmentCheckResult } from '../../../../shared/settings'

let container: HTMLDivElement
let root: Root

const environment = (checks: EnvironmentCheckResult['checks']): EnvironmentCheckResult => ({
  checkedAt: 1,
  platform: 'darwin',
  architecture: 'arm64',
  checks,
  ready: checks.every((check) => check.status !== 'failed'),
  canAutoInstall: false,
  agentFrameworkId: 'claude-code',
  runtime: { found: false }
})

// Richer usage sample matching the brief: two zero-byte categories, and a runtime category with
// expandable children (mirrors the mock's "Conda environments" breakdown).
const richInfo = {
  dataRoot: '/home/u/.purescience',
  isDefault: true,
  usage: {
    categories: [
      { key: 'artifacts', bytes: 22_700_000 },
      {
        key: 'runtime',
        bytes: 3_700_000_000,
        children: [
          { name: 'python', bytes: 58_400_000 },
          { name: 'r', bytes: 25_500_000 }
        ]
      },
      { key: 'uploads', bytes: 0 },
      { key: 'notebooks', bytes: 0 }
    ],
    totalBytes: 3_722_700_000
  },
  availableBytes: 530_600_000_000
}

const clickButton = (matcher: (button: HTMLButtonElement) => boolean): void => {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(matcher)
  act(() => {
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

// The move editor is collapsed behind the header "Change location" button + a warning-confirm step.
// Opening it: click the header button, then "Continue" in the warning dialog (rendered in a portal).
const openEditor = async (): Promise<void> => {
  await act(async () => {
    Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.trim() === 'Change location')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
  })
  await act(async () => {
    Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.trim() === 'Continue')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
  })
}

beforeEach(() => {
  useSettingsStore.setState(createInitialSettingsState())
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  ;(window as unknown as { api: unknown }).api = {
    storage: {
      getInfo: vi.fn().mockResolvedValue({
        dataRoot: '/home/u/.purescience',
        isDefault: true,
        usage: { categories: [], totalBytes: 35_600_000, sharedBytes: 2_500_000, sharedFiles: 3 },
        availableBytes: 500_000_000_000
      }),
      revealAppStorage: vi.fn().mockResolvedValue({ revealed: true }),
      pickDirectory: vi.fn().mockResolvedValue(null),
      inspectDataRoot: vi
        .fn()
        .mockResolvedValue({ kind: 'move', dataRoot: '/mnt/data/PureScience' }),
      setDataRootAndRelaunch: vi.fn().mockResolvedValue({ ok: true }),
      sweepDuplicateContent: vi.fn().mockResolvedValue({
        ok: true,
        scanned: 0,
        linked: 0,
        bytes: 0,
        distinct: 0,
        alreadyShared: 0,
        unreadable: 0,
        unlinked: 0,
        elapsedMs: 1
      }),
      detectActive: vi.fn().mockResolvedValue([]),
      migrate: vi.fn().mockResolvedValue({ ok: true }),
      cancelMigrate: vi.fn().mockResolvedValue(undefined),
      onProgress: vi.fn(() => () => {})
    }
  }
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  delete (window as unknown as { api?: unknown }).api
})

describe('StoragePanel', () => {
  it('says why the data-location read failed and offers a retry, instead of sitting on Loading', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockRejectedValue(new Error('EACCES: permission denied'))
    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    // The section says what happened…
    expect(document.querySelector('[data-slot="storage-info-error"]')).not.toBeNull()
    expect(container.textContent).toContain('Could not read the data location information.')
    // …and the way out exists. The move entry needs the info to be known, so it must not pretend otherwise.
    expect(document.querySelector('[data-slot="storage-retry-info"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Change location')
  })

  it('recovers to the real content when the retry succeeds', async () => {
    const getInfo = (
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo
    getInfo.mockRejectedValueOnce(new Error('EACCES: permission denied'))
    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(document.querySelector('[data-slot="storage-info-error"]')).not.toBeNull()

    getInfo.mockResolvedValue({
      dataRoot: '/home/u/.purescience',
      isDefault: true,
      usage: { categories: [], totalBytes: 35_600_000, sharedBytes: 2_500_000, sharedFiles: 3 },
      availableBytes: 500_000_000_000
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-retry-info"]')?.click()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(document.querySelector('[data-slot="storage-info-error"]')).toBeNull()
    expect(container.textContent).toContain('/home/u/.purescience')
    expect(container.textContent).toContain('Change location')
  })

  it('states what sharing saved, from the same walk as the total', async () => {
    await act(async () => {
      root.render(<StoragePanel />)
    })

    const row = document.body.querySelector('[data-testid="storage-shared-bytes"]')
    expect(row?.textContent).toContain('Shared with other files')
    expect(row?.textContent?.trim()).not.toBe('')
  })

  // A failed `statfs` (fresh install whose default root isn't created yet, or a volume that never answers)
  // used to arrive here as 0 and render as `0 B` free — a full-disk claim nobody measured. The row now keeps
  // the two states apart; the measured case is asserted beside it so the branch can't rot into always saying
  // "could not read".
  it('says free space could not be read instead of printing a zero nobody measured', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/home/u/.purescience',
      isDefault: true,
      usage: { categories: [], totalBytes: 35_600_000 },
      availableBytes: null
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })

    const row = document.body.querySelector('[data-testid="storage-available-bytes"]')
    expect(row?.textContent?.trim()).toBe('Could not read free space')
    expect(row?.textContent).not.toContain('0 B')
  })

  it('prints the measured free space when the lookup did answer', async () => {
    await act(async () => {
      root.render(<StoragePanel />)
    })

    const row = document.body.querySelector('[data-testid="storage-available-bytes"]')
    expect(row?.textContent).not.toContain('Could not read free space')
    expect(row?.textContent).toMatch(/\d/)
  })

  it('renders no sharing row when the walk found nothing shared', async () => {
    // A permanent "0 B saved" line would read as furniture and stop being read at all.
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/home/u/.purescience',
      isDefault: true,
      usage: { categories: [], totalBytes: 35_600_000 },
      availableBytes: 500_000_000_000
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })

    expect(document.body.querySelector('[data-testid="storage-shared-bytes"]')).toBeNull()
  })

  it('uses shared settings dialog chrome for data-location confirmations', async () => {
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue('/mnt/existing')
    ;(
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot.mockResolvedValue({
      kind: 'adopt',
      dataRoot: '/mnt/existing/PureScience'
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      clickButton((button) => button.textContent?.trim() === 'Change location')
      await Promise.resolve()
    })

    const warningOverlay = Array.from(document.body.querySelectorAll<HTMLElement>('div')).find(
      (element) => element.className.includes('bg-black/50')
    )
    const warningDialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]')

    expect(warningOverlay?.className).toContain('data-[state=open]:fade-in-0')
    expect(warningOverlay?.className).toContain('backdrop-blur-[2px]')
    expect(warningDialog?.className).toContain('rounded-xl')
    expect(warningDialog?.className).toContain('border-border')
    expect(warningDialog?.className).toContain('bg-card')
    expect(warningDialog?.className).toContain('shadow-dialog')
    expect(warningDialog?.className).toContain('data-[state=open]:zoom-in-95')

    await act(async () => {
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent?.trim() === 'Continue')
        ?.click()
      await Promise.resolve()
    })
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })
    clickButton((button) => button.textContent?.trim() === 'Use this folder')

    const adoptDialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]')
    expect(adoptDialog?.className).toContain('rounded-xl')
    expect(adoptDialog?.className).toContain('border-border')
    expect(adoptDialog?.className).toContain('bg-card')
    expect(adoptDialog?.className).toContain('data-[state=open]:zoom-in-95')
  })

  it('shows the exact application-storage failure and reveals the trusted config root', async () => {
    const detail = '/home/u/.purescience — EACCES: permission denied'
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.',
          detail
        }
      ])
    })

    await act(async () => root.render(<StoragePanel />))

    expect(container.textContent).toContain('Application storage')
    expect(container.textContent).toContain(detail)
    const reveal = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes('Reveal')
    )
    await act(async () => reveal?.click())

    expect(window.api.storage.revealAppStorage).toHaveBeenCalledWith()
  })

  it('uses warning styling only while application storage remains unavailable', async () => {
    const repairedEnvironment = environment([
      {
        id: 'storage',
        label: 'App storage permission',
        status: 'passed',
        summary: 'PureScience can write to its private data folder.',
        detail: '/home/u/.purescience'
      }
    ])
    const checkEnvironment = vi.fn().mockImplementation(async () => {
      useSettingsStore.setState({ environmentCheck: repairedEnvironment })
      return repairedEnvironment
    })
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.',
          detail: '/home/u/.purescience — EACCES: permission denied'
        }
      ]),
      checkEnvironment
    } as never)

    await act(async () => root.render(<StoragePanel />))

    const repairNotice = container.querySelector<HTMLElement>(
      '[aria-label="Application storage"] .space-y-3'
    )
    expect(repairNotice?.className).toContain('border-amber-500/30')
    expect(repairNotice?.className).toContain('bg-amber-500/5')
    expect(repairNotice?.querySelector('.lucide-triangle-alert')).not.toBeNull()

    const recheck = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Check again'
    )
    await act(async () => recheck?.click())

    const repairedNotice = container.querySelector<HTMLElement>(
      '[aria-label="Application storage"] .space-y-3'
    )
    expect(repairedNotice?.className).not.toContain('border-amber-500/30')
    expect(repairedNotice?.className).not.toContain('bg-amber-500/5')
    expect(repairedNotice?.querySelector('.lucide-triangle-alert')).toBeNull()
    expect(repairedNotice?.querySelector('.text-emerald-600')).not.toBeNull()
  })

  it('waits for an explicit Continue action after storage passes but Agent still fails', async () => {
    const repairedEnvironment = environment([
      {
        id: 'storage',
        label: 'App storage permission',
        status: 'passed',
        summary: 'PureScience can write to its private data folder.',
        detail: '/home/u/.purescience'
      },
      {
        id: 'agent',
        label: 'Claude runtime',
        status: 'failed',
        summary: 'Claude is missing.'
      }
    ])
    const checkEnvironment = vi.fn().mockImplementation(async () => {
      useSettingsStore.setState({ environmentCheck: repairedEnvironment })
      return repairedEnvironment
    })
    const onContinueToAgent = vi.fn()
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.',
          detail: '/home/u/.purescience — EACCES: permission denied'
        }
      ]),
      checkEnvironment
    } as never)

    await act(async () => root.render(<StoragePanel onContinueToAgent={onContinueToAgent} />))
    const recheck = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Check again'
    )
    await act(async () => recheck?.click())

    expect(onContinueToAgent).not.toHaveBeenCalled()
    const continueButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Continue to repair Agent'
    )
    expect(continueButton).toBeDefined()

    await act(async () => continueButton?.click())
    expect(onContinueToAgent).toHaveBeenCalledOnce()
  })

  it('keeps a full-check failure visible after Check again', async () => {
    const checkEnvironment = vi.fn().mockImplementation(async () => {
      useSettingsStore.setState({ environmentCheckError: 'Environment probe failed.' })
      return undefined
    })
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.',
          detail: '/home/u/.purescience — EACCES: permission denied'
        }
      ]),
      checkEnvironment
    })

    await act(async () => root.render(<StoragePanel />))
    const recheck = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Check again'
    )
    await act(async () => recheck?.click())

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Environment probe failed.'
    )
  })

  it('follows later authoritative environment updates after a storage recheck', async () => {
    const repairedWithAgentFailure = environment([
      {
        id: 'storage',
        label: 'App storage permission',
        status: 'passed',
        summary: 'PureScience can write to its private data folder.'
      },
      {
        id: 'agent',
        label: 'Claude runtime',
        status: 'failed',
        summary: 'Claude is missing.'
      }
    ])
    const checkEnvironment = vi.fn().mockImplementation(async () => {
      useSettingsStore.setState({ environmentCheck: repairedWithAgentFailure })
      return repairedWithAgentFailure
    })
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.'
        }
      ]),
      checkEnvironment
    })

    await act(async () => root.render(<StoragePanel />))
    const recheck = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Check again'
    )
    await act(async () => recheck?.click())
    expect(container.textContent).toContain('Continue to repair Agent')

    await act(async () => {
      useSettingsStore.setState({
        environmentCheck: environment([
          {
            id: 'storage',
            label: 'App storage permission',
            status: 'passed',
            summary: 'PureScience can write to its private data folder.'
          }
        ])
      })
    })

    expect(container.textContent).not.toContain('Continue to repair Agent')
  })

  it('shows a rejected reveal call inline', async () => {
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.'
        }
      ])
    })
    window.api.storage.revealAppStorage = vi
      .fn()
      .mockRejectedValue(new Error('The folder could not be opened.'))

    await act(async () => root.render(<StoragePanel />))
    const reveal = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes('Reveal')
    )
    await act(async () => reveal?.click())

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'The folder could not be opened.'
    )
  })

  it('disables Check again and shows progress while the full check is running', async () => {
    let finishCheck: (() => void) | undefined
    const checkEnvironment = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finishCheck = () => resolve(undefined)
        })
    )
    useSettingsStore.setState({
      environmentCheck: environment([
        {
          id: 'storage',
          label: 'App storage permission',
          status: 'failed',
          summary: 'PureScience cannot write to its private data folder.'
        }
      ]),
      checkEnvironment
    })

    await act(async () => root.render(<StoragePanel />))
    const recheck = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Check again'
    )
    act(() => recheck?.click())

    const checking = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Checking…'
    )
    expect(checking?.disabled).toBe(true)

    await act(async () => finishCheck?.())
  })

  it('shows a loading state before the data location resolves', () => {
    act(() => {
      root.render(<StoragePanel />)
    })

    expect(container.textContent).toContain('Loading')
  })

  it('shows the hand-editing warning only after Change location is clicked', async () => {
    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    // The warning is gated behind the confirm step — not shown on the collapsed panel.
    expect(container.textContent).not.toContain('PureScience manages this folder')

    await act(async () => {
      clickButton((button) => button.textContent?.trim() === 'Change location')
      await Promise.resolve()
    })

    expect(document.body.textContent).toContain('PureScience manages this folder')
    expect(document.body.textContent).toContain(
      "Don't move, rename, or delete files inside it — doing so can break your projects and history."
    )
  })

  it('loads and displays the current data location', async () => {
    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('/home/u/.purescience')
    expect(container.textContent).toMatch(/35\.6 MB/)
    expect(container.textContent).toContain('default location')
    expect(
      Array.from(container.querySelectorAll('button')).some((button) =>
        button.textContent?.includes('Change location')
      )
    ).toBe(true)
  })

  it('renders the disk-usage breakdown with expandable runtime children', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue(richInfo)

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Artifacts')
    expect(container.textContent).toMatch(/22\.7 MB/)
    expect(container.textContent).toContain('Runtime')
    expect(container.textContent).toMatch(/3\.7 GB/)
    expect(container.textContent).toContain('Total')
    expect(container.textContent).toContain('Available on disk')
    expect(container.textContent).toMatch(/530\.6 GB/)

    // Children are collapsed until the runtime row is expanded.
    expect(container.textContent).not.toContain('python')

    clickButton((button) => button.textContent?.includes('Runtime') ?? false)

    expect(container.textContent).toContain('python')
    expect(container.textContent).toMatch(/58\.4 MB/)
    expect(container.textContent).toContain('r')
    expect(container.textContent).toMatch(/25\.5 MB/)
  })

  it('renders an empty disk-usage state without dividing by zero when totalBytes is 0', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/home/u/.purescience',
      isDefault: true,
      usage: { categories: [], totalBytes: 0 },
      availableBytes: 500_000_000_000
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('No data yet')
    expect(container.textContent).not.toContain('NaN')
    expect(container.textContent).not.toContain('Infinity')
  })

  it('says it is measuring while the first usage walk runs, instead of showing a zero-byte total', async () => {
    // A cold usage read answers with a placeholder for the length of the first walk of the root (13.7 s measured
    // on a real 7 GB root). Rendering that placeholder as bytes would read as "your data is gone".
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/home/u/.purescience',
      isDefault: true,
      usage: { categories: [], totalBytes: 0, pending: true },
      availableBytes: 500_000_000_000
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Loading…')
    expect(container.textContent).not.toContain('No data yet')
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    // The migration sentence borrows the same figure: a placeholder there would promise to move 0 B.
    expect(container.textContent).not.toMatch(/0 B/)
  })

  it('collects the target path via Browse and opens the migration flow on Change', async () => {
    ;(
      window as unknown as {
        api: {
          storage: { getInfo: ReturnType<typeof vi.fn>; pickDirectory: ReturnType<typeof vi.fn> }
        }
      }
    ).api.storage.getInfo.mockResolvedValue(richInfo)
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue('/mnt/data')

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    await openEditor()

    // Editor open, nothing picked yet: the move action is disabled until a valid target is chosen.
    const changeButtonBefore = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button')
    ).find((button) => button.textContent?.trim() === 'Change location')
    expect(changeButtonBefore?.disabled).toBe(true)

    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })

    const input = container.querySelector('input[type="text"]') as HTMLInputElement
    expect(input.value).toBe('/mnt/data')
    // The final `<parent>/PureScience` path is shown so the user sees the appended folder before
    // acting, not just the raw parent they picked.
    expect(container.textContent).toContain('Data will be stored in')
    expect(container.textContent).toContain('/mnt/data/PureScience')
    // Migration excludes runtime (3.7GB - artifacts 22.7MB), so the moved-size note shows only the
    // migrated categories' total, not the disk-usage total that includes runtime.
    expect(container.textContent).toContain('Your existing data (~22.7 MB) will be moved')
    expect(container.textContent).not.toContain('Your existing data (~3.7 GB)')
    expect(container.textContent).toContain(
      'Python/R environments are rebuilt at the new location on first use (not moved).'
    )

    const changeButtonAfter = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button')
    ).find((button) => button.textContent?.trim() === 'Change location')
    expect(changeButtonAfter?.disabled).toBe(false)

    await act(async () => {
      clickButton((button) => button.textContent?.trim() === 'Change location')
      await Promise.resolve()
    })

    // Change opens the migration flow, which detects running sessions before moving anything.
    expect(
      (window as unknown as { api: { storage: { detectActive: ReturnType<typeof vi.fn> } } }).api
        .storage.detectActive
    ).toHaveBeenCalled()
  })

  it('collapses the editor and clears the field on Cancel', async () => {
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue('/mnt/data')

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    await openEditor()
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })

    expect((container.querySelector('input[type="text"]') as HTMLInputElement).value).toBe(
      '/mnt/data'
    )

    clickButton((button) => button.textContent?.trim() === 'Cancel')

    // Cancel collapses the editor entirely (input gone) and restores the header button.
    expect(container.querySelector('input[type="text"]')).toBeNull()
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Change location'
      )
    ).toBe(true)

    // Reopening starts from an empty field.
    await openEditor()
    expect((container.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('')
  })

  it('a path classified as move shows the migrate action, not the adopt one', async () => {
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue('/mnt/empty')
    ;(
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot.mockResolvedValue({
      kind: 'move',
      dataRoot: '/mnt/empty/PureScience'
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await openEditor()
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })

    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Change location'
      )
    ).toBe(true)
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Use this folder'
      )
    ).toBe(false)
  })

  it('a path classified as adopt shows "Use this folder" and switches without moving', async () => {
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue('/mnt/existing')
    ;(
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot.mockResolvedValue({
      kind: 'adopt',
      dataRoot: '/mnt/existing/PureScience'
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await openEditor()
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })

    expect(container.textContent).toContain('already contains PureScience data')
    expect(container.textContent).toContain('Data will be stored in')
    expect(container.textContent).toContain('/mnt/existing/PureScience')
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Change location'
      )
    ).toBe(false)

    clickButton((button) => button.textContent?.trim() === 'Use this folder')
    const dialog = document.body.querySelector('[role="alertdialog"]')
    expect(dialog).not.toBeNull()
    // The confirm dialog shows the derived `<parent>/PureScience` target, not the raw parent.
    expect(dialog?.textContent).toContain('/mnt/existing/PureScience')

    // Search only within the dialog: the "Use this folder" trigger button (still in `container`,
    // which lives inside document.body) has identical text to the dialog's confirm action.
    const confirmButton = Array.from(dialog?.querySelectorAll('button') ?? []).find((button) =>
      /^use this folder$/i.test(button.textContent ?? '')
    )
    await act(async () => {
      confirmButton?.click()
    })

    expect(
      (
        window as unknown as {
          api: { storage: { setDataRootAndRelaunch: ReturnType<typeof vi.fn> } }
        }
      ).api.storage.setDataRootAndRelaunch
    ).toHaveBeenCalledWith('/mnt/existing', false)
    // Adopt never touches the migration engine.
    expect(
      (window as unknown as { api: { storage: { migrate: ReturnType<typeof vi.fn> } } }).api.storage
        .migrate
    ).not.toHaveBeenCalled()
  })

  it('a path classified as invalid shows the inline error and disables both actions', async () => {
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue('/mnt/bad')
    ;(
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot.mockResolvedValue({
      kind: 'invalid',
      dataRoot: '/mnt/bad/PureScience',
      error: 'The selected folder is not writable.'
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await openEditor()
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })

    expect(container.textContent).toContain('The selected folder is not writable.')
    // Located by the stable testid the panel provides for this control (its label is localized, so
    // matching on text is what broke here); the intent — the action is unavailable for an invalid
    // folder — is unchanged.
    const changeButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="storage-change-location"]'
    )
    expect(changeButton?.disabled).toBe(true)
    expect(
      Array.from(container.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Use this folder'
      )
    ).toBe(false)
  })

  it('a spaced path explains the refusal and offers the space-free ancestor in one click', async () => {
    const spaced = '/Volumes/Samsung_T5/PureScience '
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue(spaced)
    const inspect = (
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot
    inspect.mockImplementation((path: string) =>
      Promise.resolve(
        path === spaced
          ? {
              kind: 'invalid',
              dataRoot: `${spaced}/PureScience`,
              error:
                "Choose a folder whose path has no spaces — Python or R environments can't run reliably from a spaced path on macOS or Linux.",
              blocked: 'spaced-path',
              suggestion: {
                parent: '/Volumes/Samsung_T5',
                dataRoot: '/Volumes/Samsung_T5/PureScience'
              }
            }
          : { kind: 'move', dataRoot: `${path}/PureScience` }
      )
    )

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await openEditor()
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="spaced-path-block"]')).not.toBeNull()
    expect(container.textContent).toContain('This path has a space in it')
    // The spaced folder itself is still refused…
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="storage-change-location"]')
        ?.disabled
    ).toBe(true)

    // …but the space-free ancestor is one click away, and that click re-classifies it.
    const suggestion = container.querySelector<HTMLButtonElement>(
      '[data-testid="storage-use-suggested-folder"]'
    )
    expect(suggestion?.textContent).toContain('/Volumes/Samsung_T5')
    await act(async () => {
      suggestion?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(
      (container.querySelector('#data-dir-path-input') as HTMLInputElement | null)?.value
    ).toBe('/Volumes/Samsung_T5')
    expect(inspect).toHaveBeenCalledWith('/Volumes/Samsung_T5')
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid="storage-change-location"]')
        ?.disabled
    ).toBe(false)
  })

  it('a spaced disk name names the disk to rename instead of offering a folder', async () => {
    const spacedVolume = '/Volumes/My Passport'
    ;(
      window as unknown as { api: { storage: { pickDirectory: ReturnType<typeof vi.fn> } } }
    ).api.storage.pickDirectory.mockResolvedValue(spacedVolume)
    ;(
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot.mockResolvedValue({
      kind: 'invalid',
      dataRoot: `${spacedVolume}/PureScience`,
      error:
        "Choose a folder whose path has no spaces — Python or R environments can't run reliably from a spaced path on macOS or Linux.",
      blocked: 'spaced-path',
      spacedVolume: 'My Passport'
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await openEditor()
    await act(async () => {
      clickButton((button) => button.textContent?.includes('Browse') ?? false)
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('My Passport')
    expect(container.textContent).toContain('contains a space')
    expect(container.querySelector('[data-testid="storage-use-suggested-folder"]')).toBeNull()
  })

  it('offers return-to-default inside the editor only when the current root is custom', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/mnt/data/PureScience',
      isDefault: false,
      defaultDataRoot: '/home/u/PureScience',
      defaultParent: '/home/u',
      usage: { categories: [], totalBytes: 12_000_000 },
      availableBytes: 500_000_000_000
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    // Collapsed panel never shows it — it belongs to the relocation editor, behind Change location.
    expect(container.textContent).not.toContain('move it back to the default location')

    await openEditor()
    expect(
      Array.from(container.querySelectorAll('button')).some((button) =>
        button.textContent?.includes('move it back to the default location')
      )
    ).toBe(true)
    // The destination (default data root) is shown so the user sees where "back to default" goes.
    expect(container.textContent).toContain('/home/u/PureScience')
  })

  it('does not offer return-to-default when the current root is already the default', async () => {
    // beforeEach's getInfo mock is isDefault:true.
    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    await openEditor()
    expect(container.textContent).not.toContain('move it back to the default location')
  })

  it('return-to-default inspects the default parent and opens the move-back flow', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/mnt/data/PureScience',
      isDefault: false,
      defaultDataRoot: '/home/u/PureScience',
      defaultParent: '/home/u',
      usage: { categories: [], totalBytes: 12_000_000 },
      availableBytes: 500_000_000_000
    })
    // The default folder is empty (move), so the flow relocates the data back into it.
    ;(
      window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }
    ).api.storage.inspectDataRoot.mockResolvedValue({
      kind: 'move',
      dataRoot: '/home/u/PureScience'
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    await openEditor()
    await act(async () => {
      clickButton(
        (button) => button.textContent?.includes('move it back to the default location') ?? false
      )
      await Promise.resolve()
    })

    // It classified the default parent, not some browsed path.
    expect(
      (window as unknown as { api: { storage: { inspectDataRoot: ReturnType<typeof vi.fn> } } }).api
        .storage.inspectDataRoot
    ).toHaveBeenCalledWith('/home/u')
    // A 'move' opens the migration modal, which detects running sessions before moving anything.
    expect(
      (window as unknown as { api: { storage: { detectActive: ReturnType<typeof vi.fn> } } }).api
        .storage.detectActive
    ).toHaveBeenCalled()
  })

  it('reclaims duplicate copies through the confirm step, says what came back, and re-reads the total', async () => {
    const sweep = (
      window as unknown as {
        api: { storage: { sweepDuplicateContent: ReturnType<typeof vi.fn> } }
      }
    ).api.storage.sweepDuplicateContent
    const getInfo = (
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo
    const reclaimed = {
      ok: true as const,
      scanned: 5,
      linked: 2,
      bytes: 2048,
      distinct: 3,
      alreadyShared: 1,
      unreadable: 0,
      unlinked: 0,
      elapsedMs: 12
    }
    // Held open so the in-flight state can be read: a maintenance call that walks the content store has
    // to say it is working rather than look like a button that did nothing.
    let release: (() => void) | undefined
    sweep.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(reclaimed)
        })
    )

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    // The entry lives with the reading it changes, and it confirms before touching anything.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-duplicates"]')?.click()
      await Promise.resolve()
    })
    expect(document.body.textContent).toContain('Reclaim duplicate copies?')

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-confirm"]')?.click()
      await Promise.resolve()
    })
    expect(sweep).toHaveBeenCalledTimes(1)
    const button = document.querySelector<HTMLButtonElement>(
      '[data-slot="storage-sweep-duplicates"]'
    )
    expect(button?.textContent).toContain('Checking for duplicates')
    expect(button?.disabled).toBe(true)

    await act(async () => {
      release?.()
      await Promise.resolve()
    })

    // The action reports its own numbers instead of succeeding silently…
    const result = document.querySelector('[data-slot="storage-sweep-reclaimed"]')
    expect(result?.textContent).toContain('2.0 KB')
    expect(result?.textContent).toContain('2')
    expect(button?.disabled).toBe(false)
    // …and the reading above is re-taken: the bytes it just reclaimed are exactly what that reading no
    // longer accounts for, so leaving the old number on screen would be knowingly showing a stale one.
    expect(getInfo).toHaveBeenCalledTimes(2)
  })

  it('says nothing was found, and does not re-walk the root for numbers that did not change', async () => {
    const sweep = (
      window as unknown as {
        api: { storage: { sweepDuplicateContent: ReturnType<typeof vi.fn> } }
      }
    ).api.storage.sweepDuplicateContent
    const getInfo = (
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo
    sweep.mockResolvedValue({
      ok: true,
      scanned: 2,
      linked: 0,
      bytes: 0,
      distinct: 2,
      alreadyShared: 0,
      unreadable: 0,
      unlinked: 0,
      elapsedMs: 4
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-duplicates"]')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-confirm"]')?.click()
      await Promise.resolve()
    })

    expect(document.querySelector('[data-slot="storage-sweep-nothing"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="storage-sweep-reclaimed"]')).toBeNull()
    // A no-op walk must not cost another full disk walk of the same root.
    expect(getInfo).toHaveBeenCalledTimes(1)
  })

  it('reports a failed reclaim instead of leaving the action looking dead', async () => {
    const sweep = (
      window as unknown as {
        api: { storage: { sweepDuplicateContent: ReturnType<typeof vi.fn> } }
      }
    ).api.storage.sweepDuplicateContent
    const getInfo = (
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo
    sweep.mockRejectedValue(new Error('EACCES: permission denied'))

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-duplicates"]')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-confirm"]')?.click()
      await Promise.resolve()
    })

    expect(document.querySelector('[data-slot="storage-sweep-error"]')).not.toBeNull()
    expect(container.textContent).toContain('Could not reclaim duplicate copies')
    expect(getInfo).toHaveBeenCalledTimes(1)
    // A transient failure must not leave the control disabled — the user has to be able to try again.
    const button = document.querySelector<HTMLButtonElement>(
      '[data-slot="storage-sweep-duplicates"]'
    )
    expect(button?.disabled).toBe(false)
  })

  it('names each project with its own title and size — from the payload, not the dictionary', async () => {
    ;(
      window as unknown as { api: { storage: { getInfo: ReturnType<typeof vi.fn> } } }
    ).api.storage.getInfo.mockResolvedValue({
      dataRoot: '/home/u/.purescience',
      isDefault: true,
      usage: {
        categories: [{ key: 'notebooks', bytes: 1_200_000_000 }],
        totalBytes: 1_200_000_000,
        projects: [
          { id: 'p1', name: 'Mpro docking', bytes: 1_100_000_000 },
          { id: 'p2', name: 'GSE331003', bytes: 100_000_000 }
        ]
      },
      availableBytes: 530_600_000_000
    })

    await act(async () => root.render(<StoragePanel />))

    const rows = container.querySelector('[data-testid="storage-project-rows"]')
    expect(rows).not.toBeNull()
    // Both titles are dynamic values: a dictionary key could never hold them, so they appear verbatim.
    expect(rows?.textContent).toContain('Mpro docking')
    expect(rows?.textContent).toContain('GSE331003')
    // Each row is asserted as a NAME+SIZE pair, so a row that lost its number cannot pass. The number is
    // formatted with the active locale (1.1 GB for 1_100_000_000), which is why it is matched here rather
    // than compared against a locale-less formatBytes() call.
    expect(rows?.textContent).toMatch(/Mpro docking\s*1\.1 GB/)
    expect(rows?.textContent).toMatch(/GSE331003\s*100\.0 MB/)
  })

  it('reports what the package-cache reclaim freed, and what it refused to touch', async () => {
    const sweep = (
      window as unknown as {
        api: { storage: { sweepDuplicateContent: ReturnType<typeof vi.fn> } }
      }
    ).api.storage.sweepDuplicateContent
    sweep.mockResolvedValue({
      ok: true,
      scanned: 3,
      linked: 0,
      bytes: 0,
      distinct: 3,
      alreadyShared: 0,
      unreadable: 0,
      unlinked: 0,
      elapsedMs: 9,
      cacheFreedBytes: 1_073_741_824,
      cacheFreedFiles: 12345,
      cacheLeftAloneBytes: 2_147_483_648
    })

    await act(async () => {
      root.render(<StoragePanel />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-duplicates"]')?.click()
      await Promise.resolve()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="storage-sweep-confirm"]')?.click()
      await Promise.resolve()
    })

    // A second, independent fact from the same click: redundant cache NAMES, not duplicate content. It
    // says both what it freed and what it left alone — a reclaim that silently ate last-copy files would
    // otherwise look exactly like one that behaved.
    const line = document.querySelector('[data-slot="storage-sweep-package-cache"]')
    expect(line).not.toBeNull()
    expect(line?.textContent).toMatch(/1\.1 GB/)
    expect(line?.textContent).toMatch(/12345/)
    expect(line?.textContent).toMatch(/2\.1 GB/)
    // The duplicate sweep still reports its own (empty) result alongside it.
    expect(document.querySelector('[data-slot="storage-sweep-nothing"]')).not.toBeNull()
  })
})
