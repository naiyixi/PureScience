// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PermissionGrantSnapshot } from '../../../../shared/permission-grants'
import { usePermissionGrantsStore } from '@/stores/permission-grants-store'
import { useSettingsStore } from '@/stores/settings-store'
import { PermissionsPanel } from './PermissionsPanel'

/**
 * How long a coordination wait may take.
 *
 * Every `vi.waitFor` in this file is a *coordination* wait: it waits for the side effect of work that
 * is already in flight (a spy being called, a process dying, a worker reporting that it started, a
 * rendered node reaching its final text), never for something that may never happen. The only thing
 * the window has to cover is how long a loaded machine takes to schedule that continuation -- so the
 * default 1s is a quiet-machine budget, not a correctness budget. Measured on this repository: under
 * load a coordinated wait took up to 704ms (34 samples, p90 = 361ms), and a site elsewhere in the
 * suite failed at ~1.1s under load average ~70 while passing on a quiet machine.
 *
 * 30s matches the window this repository already uses for load-sensitive waits, and it stays well below
 * vitest's 60s per-test timeout, so an assertion that is genuinely stuck still fails as a failure
 * instead of hanging.
 */
const COORDINATION_WINDOW_MS = 30_000

let container: HTMLDivElement
let root: Root
let setDefaultPermissionProfile: ReturnType<typeof vi.fn>

const snapshot: PermissionGrantSnapshot = {
  version: 1,
  incompleteStores: [],
  grants: [
    {
      id: 'grant-1',
      revision: 1,
      family: 'local_compute',
      capabilityKind: 'execution',
      capabilityLabel: 'Shell',
      qualifierLabel: 'Specific input',
      scopeKind: 'session',
      scopeLabel: 'Session: Analyze samples',
      coveredBy: 'project',
      projectId: 'project-1',
      sessionId: 'session-1'
    }
  ],
  counts: { all: 1, global: 0, project: 0, session: 1 }
}

beforeEach(() => {
  Object.defineProperties(HTMLElement.prototype, {
    hasPointerCapture: { configurable: true, value: () => false },
    setPointerCapture: { configurable: true, value: () => undefined },
    // Radix Select scrolls the highlighted option into view when it opens; jsdom has no layout.
    scrollIntoView: { configurable: true, value: () => undefined },
    releasePointerCapture: { configurable: true, value: () => undefined }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  usePermissionGrantsStore.setState({
    version: 0,
    grants: [],
    counts: { all: 0, global: 0, project: 0, session: 0 },
    incompleteStores: [],
    status: 'idle',
    error: undefined,
    undo: undefined,
    undoQueue: [],
    isRestoring: false
  })
  useSettingsStore.setState({ defaultPermissionProfile: 'ask', settingsWriteError: undefined })
  setDefaultPermissionProfile = vi.fn(({ profile }: { profile: 'ask' | 'auto' | 'full' }) =>
    Promise.resolve({ defaultPermissionProfile: profile })
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const setPermissionApi = (api: Partial<Window['api']['permissions']>): void => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { permissions: api, settings: { setDefaultPermissionProfile } }
  })
}

describe('PermissionsPanel', () => {
  it('separates the new-conversation default from remembered permissions', async () => {
    setPermissionApi({
      list: vi.fn().mockResolvedValue({
        version: 1,
        incompleteStores: [],
        grants: [],
        counts: { all: 0, global: 0, project: 0, session: 0 }
      })
    })

    await act(async () => root.render(<PermissionsPanel />))

    expect(document.body.textContent).toContain('New conversations')
    expect(document.body.textContent).toContain('Remembered permissions')
    expect(
      document.body.querySelector('[aria-label="Default permission mode"]')?.textContent
    ).toContain('Ask for approval')
    expect(document.body.textContent).toContain('Applied only to new conversations')
  })

  it('saves Auto directly and confirms before making Full access the default', async () => {
    setPermissionApi({
      list: vi.fn().mockResolvedValue({
        version: 1,
        incompleteStores: [],
        grants: [],
        counts: { all: 0, global: 0, project: 0, session: 0 }
      })
    })
    await act(async () => root.render(<PermissionsPanel />))

    const openDefaultSelect = (): void => {
      const trigger = document.body.querySelector<HTMLButtonElement>(
        '[aria-label="Default permission mode"]'
      )
      act(() => {
        trigger?.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
        trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
    }
    const choose = async (label: string): Promise<void> => {
      const option = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="option"]')
      ).find((candidate) => candidate.textContent?.includes(label))
      await act(async () => {
        option?.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }))
        option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
    }

    openDefaultSelect()
    await choose('Auto-approve edits')
    expect(setDefaultPermissionProfile).toHaveBeenLastCalledWith({ profile: 'auto' })

    openDefaultSelect()
    await choose('Full access')
    expect(setDefaultPermissionProfile).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Use Full access by default?')

    const confirm = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === 'Use Full access'
    )
    await act(async () => confirm?.click())

    expect(setDefaultPermissionProfile).toHaveBeenLastCalledWith({ profile: 'full' })
  })

  it('explains an empty permission list in plain sight while exposing all scope counts', async () => {
    setPermissionApi({
      list: vi.fn().mockResolvedValue({
        version: 1,
        incompleteStores: [],
        grants: [],
        counts: { all: 0, global: 0, project: 0, session: 0 }
      })
    })

    await act(async () => root.render(<PermissionsPanel />))

    const trigger = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Filter permissions by scope"]'
    )
    expect(trigger?.textContent).toContain('All (0)')
    // This used to be an sr-only paragraph: sighted readers got a blank panel with no reason given.
    const empty = document.body.querySelector<HTMLElement>('.border-dashed')
    expect(empty).not.toBeNull()
    expect(empty?.textContent).toContain('No permission decisions remembered yet')
    expect(empty?.textContent).toContain('always allow')
    // With nothing remembered at all there is nothing to clear, so no dead-end button.
    expect(empty?.querySelector('button')).toBeNull()
  })

  it('offers to clear the scope filter when only the filter is empty', async () => {
    setPermissionApi({ list: vi.fn().mockResolvedValue(snapshot) })

    await act(async () => root.render(<PermissionsPanel />))

    const trigger = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Filter permissions by scope"]'
    )
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.click()
    })
    const projectOption = Array.from(
      document.body.querySelectorAll<HTMLElement>('[role="option"]')
    ).find((option) => option.textContent?.includes('Project'))
    expect(projectOption).not.toBeUndefined()
    await act(async () => {
      projectOption?.click()
    })

    const empty = document.body.querySelector<HTMLElement>('.border-dashed')
    expect(empty).not.toBeNull()
    expect(empty?.textContent).toContain('Nothing remembered for this scope')
    const showAll = empty?.querySelector('button')
    expect(showAll?.textContent).toContain('Show all scopes')
    await act(async () => {
      showAll?.click()
    })
    expect(document.body.querySelector('.border-dashed')).toBeNull()
  })

  it('uses the shared Settings danger banner for load failures', async () => {
    setPermissionApi({ list: vi.fn().mockRejectedValue(new Error('Permission load failed')) })

    await act(async () => root.render(<PermissionsPanel />))

    await vi.waitFor(
      () => {
        const alert = document.body.querySelector<HTMLElement>('[role="alert"]')
        expect(alert?.textContent).toContain('Permission load failed')
        expect(alert?.className).toContain('border-danger-000/30')
        expect(alert?.className).toContain('bg-danger-000/10')
        expect(alert?.className).toContain('text-danger-000')
      },
      { timeout: COORDINATION_WINDOW_MS }
    )
  })

  it('renders a Project grant with its project label and compact family description', async () => {
    const projectSnapshot: PermissionGrantSnapshot = {
      version: 1,
      incompleteStores: [],
      grants: [
        {
          id: 'project-grant',
          revision: 1,
          family: 'local_compute',
          capabilityKind: 'execution',
          capabilityLabel: 'python',
          qualifierLabel: 'any call',
          scopeKind: 'project',
          scopeLabel: 'Project: Example project',
          projectId: 'project-1'
        }
      ],
      counts: { all: 1, global: 0, project: 1, session: 0 }
    }
    setPermissionApi({ list: vi.fn().mockResolvedValue(projectSnapshot) })

    await act(async () => root.render(<PermissionsPanel />))

    expect(document.body.textContent).toContain('Local compute')
    expect(document.body.textContent).toContain('Sandbox tools that run without preview')
    expect(document.body.textContent).toContain('python')
    expect(document.body.textContent).toContain('any call')
    expect(document.body.textContent).toContain('Project: Example project')
    expect(document.body.querySelector('[aria-label="Revoke python"]')).not.toBeNull()
    expect(document.body.querySelector('h3')?.className).toContain('text-[17px]')
    const permissionRow = document.body.querySelector<HTMLElement>('[data-slot="permission-row"]')
    expect(permissionRow?.className).toContain('min-h-11')
    expect(permissionRow?.className).toContain('py-1.5')
    const filterTrigger = document.body.querySelector<HTMLElement>(
      '[aria-label="Filter permissions by scope"]'
    )
    expect(filterTrigger?.parentElement?.className).toContain('mb-2')
  })

  it('renders grouped grants with a scope filter and per-row revoke control', async () => {
    setPermissionApi({ list: vi.fn().mockResolvedValue(snapshot) })

    await act(async () => root.render(<PermissionsPanel />))

    expect(document.body.textContent).toContain('All (1)')
    expect(document.body.textContent).toContain('Local compute')
    expect(document.body.textContent).toContain('Shell')
    expect(document.body.textContent).toContain('Session: Analyze samples')
    expect(document.body.textContent).toContain('Also allowed for this project')
    expect(document.body.querySelector('[aria-label="Revoke Shell"]')).not.toBeNull()
  })

  it('opens the owning session from a session scope chip', async () => {
    const onOpenSession = vi.fn()
    setPermissionApi({ list: vi.fn().mockResolvedValue(snapshot) })

    await act(async () => root.render(<PermissionsPanel onOpenSession={onOpenSession} />))

    const sessionButton = document.body.querySelector<HTMLButtonElement>(
      '[aria-label="Open Session: Analyze samples"]'
    )
    expect(sessionButton).not.toBeNull()
    expect(sessionButton?.className).toContain('hover:bg-accent')
    expect(sessionButton?.className).toContain('focus-visible:ring-3')

    await act(async () => sessionButton?.click())

    expect(onOpenSession).toHaveBeenCalledOnce()
    expect(onOpenSession).toHaveBeenCalledWith('session-1')
  })

  it('revokes one exact revision and retains an app-root Undo receipt', async () => {
    const revoke = vi.fn().mockResolvedValue({
      grants: [],
      counts: { all: 0, global: 0, project: 0, session: 0 },
      conflicts: [],
      receipt: { undoToken: 'undo-1', expiresAt: Date.now() + 8_000, revokedCount: 1 }
    })
    setPermissionApi({ list: vi.fn().mockResolvedValue(snapshot), revoke })
    await act(async () => root.render(<PermissionsPanel />))

    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Revoke Shell"]')?.click()
    })

    expect(revoke).toHaveBeenCalledWith({ grants: [{ id: 'grant-1', revision: 1 }] })
    expect(usePermissionGrantsStore.getState().undo).toMatchObject({
      token: 'undo-1',
      message: 'Revoked Local compute · Shell'
    })
  })

  it('keeps the restored permission list visible when revoke persistence fails', async () => {
    setPermissionApi({
      list: vi.fn().mockResolvedValue(snapshot),
      revoke: vi.fn().mockRejectedValue(new Error('database locked'))
    })
    await act(async () => root.render(<PermissionsPanel />))

    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[aria-label="Revoke Shell"]')?.click()
    })

    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('database locked')
    expect(document.body.textContent).toContain('Shell')
    expect(document.body.querySelector('[aria-label="Revoke Shell"]')).not.toBeNull()
  })

  it('shows Connector policy coverage and links to the owning Connector', async () => {
    const onOpenConnector = vi.fn()
    const connectorSnapshot: PermissionGrantSnapshot = {
      version: 1,
      incompleteStores: [],
      grants: [
        {
          id: 'connector-grant',
          revision: 1,
          family: 'connectors',
          capabilityKind: 'mcp_tool',
          capabilityLabel: 'Search',
          scopeKind: 'global',
          scopeLabel: 'Global',
          connectorServerId: 'chemistry',
          connectorToolName: 'search',
          effectiveState: 'covered_by_policy',
          policyHint: 'Allowed by Connector policy even without this permission'
        }
      ],
      counts: { all: 1, global: 1, project: 0, session: 0 }
    }
    setPermissionApi({ list: vi.fn().mockResolvedValue(connectorSnapshot) })
    await act(async () => root.render(<PermissionsPanel onOpenConnector={onOpenConnector} />))

    const policyLink = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.includes('Allowed by Connector policy')
    )
    expect(policyLink?.className).toContain('focus-visible:ring-3')
    await act(async () => policyLink?.click())
    expect(onOpenConnector).toHaveBeenCalledWith('chemistry')
  })

  it('names incomplete stores and disables bulk revoke while retaining row revoke', async () => {
    setPermissionApi({
      list: vi.fn().mockResolvedValue({
        ...snapshot,
        incompleteStores: ['sessions', 'connector_policy']
      })
    })
    await act(async () => root.render(<PermissionsPanel />))

    expect(document.body.textContent).toContain(
      'Session names, Connector policy could not be loaded'
    )
    expect(
      document.body.querySelector<HTMLButtonElement>('[aria-label*="Revoke all"]')?.disabled
    ).toBe(true)
    expect(
      document.body.querySelector<HTMLButtonElement>('[aria-label="Revoke Shell"]')?.disabled
    ).toBeFalsy()
  })

  it('calls restore defaults with the baseline capabilities and refreshes from the result', async () => {
    const restoreDefaults = vi.fn().mockResolvedValue({
      version: 2,
      incompleteStores: [],
      grants: [
        {
          id: 'grant-default',
          revision: 1,
          family: 'skills',
          capabilityKind: 'skill_operation',
          capabilityLabel: 'Skill invocation',
          scopeKind: 'global',
          scopeLabel: 'Global'
        }
      ],
      counts: { all: 1, global: 1, project: 0, session: 0 },
      conflicts: []
    })
    setPermissionApi({
      list: vi.fn().mockResolvedValue({
        version: 1,
        incompleteStores: [],
        grants: [],
        counts: { all: 0, global: 0, project: 0, session: 0 }
      }),
      restoreDefaults
    })
    await act(async () => root.render(<PermissionsPanel />))

    const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Restore defaults'
    )
    expect(button).toBeDefined()
    await act(async () => button?.click())

    expect(restoreDefaults).toHaveBeenCalledWith({
      capabilities: [{ kind: 'skill_operation', key: 'skill:invoke' }]
    })
    expect(document.body.textContent).toContain('Skill invocation')
  })

  it('disables restore defaults while stores are incomplete', async () => {
    setPermissionApi({
      list: vi.fn().mockResolvedValue({
        ...snapshot,
        incompleteStores: ['sessions']
      })
    })
    await act(async () => root.render(<PermissionsPanel />))

    const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Restore defaults'
    )
    expect(button?.disabled).toBe(true)
  })
})
