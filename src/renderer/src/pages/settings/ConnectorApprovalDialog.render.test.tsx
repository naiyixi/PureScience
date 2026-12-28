// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ConnectorApprovalDialog } from './ConnectorApprovalDialog'
import { LanguageProvider } from '@/i18n'
import { createInitialSettingsState, useSettingsStore } from '@/stores/settings-store'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  useSettingsStore.setState({
    ...createInitialSettingsState(),
    connectors: [
      {
        id: 'biomart',
        displayName: 'BioMart',
        description: '',
        sources: [],
        requiresNcbi: false,
        enabled: true,
        autoAllow: false,
        group: 'featured'
      }
    ],
    respondApproval: vi.fn().mockResolvedValue(undefined),
    setConnectorAutoAllow: vi.fn().mockResolvedValue(undefined)
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
})

const button = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === text
  )

describe('ConnectorApprovalDialog', () => {
  it('renders nothing when there are no pending approvals', () => {
    act(() => root.render(<ConnectorApprovalDialog />))
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it('words an app action from its own block instead of naming a connector', () => {
    // 导出的卡上出现「连接器 BioMart / 工具 get_data」就是把假话印在用户做决定的那张面上。
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r-app',
          connector: 'structure-view',
          method: 'export-view-image',
          argsPreview: 'crambin-view.png',
          availableScopes: ['once'],
          appAction: {
            surface: 'structure-view',
            action: 'export-view-image',
            writes: [{ kind: 'image', fileName: 'crambin-view.png', extension: 'png' }],
            carriesMarkedRegion: true
          }
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    expect(document.body.textContent).toContain('Approve this export?')
    // 写出什么说清楚了，带走什么也说清楚了。
    expect(
      document.body.querySelector('[data-slot="approval-app-action-writes"]')?.textContent
    ).toContain('crambin-view.png')
    expect(
      document.body.querySelector('[data-slot="approval-app-action-carries"]')?.textContent
    ).toContain('the region you marked')
    // 连接器那几行必须**不在**（不是藏起来）：卡面没有一处说自己在调连接器。
    expect(document.body.textContent).not.toContain('BioMart')
    expect(document.body.textContent).not.toContain('structure-view')
    expect(document.body.textContent).not.toContain('get_data')
  })

  it('still names the connector and tool for a real connector call', () => {
    // 反向：真正的连接器调用一个字都没变（应用动作那一段只在它出现时才改卡面）。
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{"x":1}',
          availableScopes: ['once']
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    expect(document.body.textContent).toContain('BioMart')
    expect(document.body.textContent).toContain('get_data')
    expect(document.body.querySelector('[data-slot="approval-app-action-writes"]')).toBeNull()
  })

  it('shows the oldest request with the resolved connector name and tool', () => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{"x":1}',
          availableScopes: ['once', 'session', 'project', 'global']
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    expect(document.body.textContent).toContain('BioMart')
    expect(document.body.textContent).toContain('get_data')
    expect(document.body.textContent).toContain('{"x":1}')
    expect(button('Deny')?.getAttribute('data-slot')).toBe('button')
    expect(button('Deny')?.getAttribute('data-variant')).toBe('destructive')
    expect(button('This session')?.getAttribute('data-variant')).toBe('outline')
    expect(button('This project')?.getAttribute('data-variant')).toBe('outline')
    expect(button('Global')?.getAttribute('data-variant')).toBe('outline')
    expect(button('Allow once')?.getAttribute('data-variant')).toBe('default')
    expect(document.body.querySelector('[role="dialog"]')?.className).toContain(
      'overscroll-contain'
    )
  })

  it('Allow once responds with one-call scope without changing Connector policy', () => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{}',
          availableScopes: ['once']
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    act(() => button('Allow once')?.click())
    expect(useSettingsStore.getState().respondApproval).toHaveBeenCalledWith('r1', 'once')
    expect(useSettingsStore.getState().setConnectorAutoAllow).not.toHaveBeenCalled()
  })

  it.each([['This session', 'session']] as const)(
    '%s returns the remembered Broker scope without changing Connector policy',
    (label, scope) => {
      useSettingsStore.setState({
        pendingApprovals: [
          {
            id: 'r1',
            connector: 'biomart',
            method: 'get_data',
            argsPreview: '{}',
            availableScopes: ['once', 'session', 'project', 'global']
          }
        ]
      })
      act(() => root.render(<ConnectorApprovalDialog />))

      act(() => button(label)?.click())
      expect(useSettingsStore.getState().respondApproval).toHaveBeenCalledWith('r1', scope)
      expect(useSettingsStore.getState().setConnectorAutoAllow).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['This project', 'project', 'for this project'],
    ['Global', 'global', 'globally']
  ] as const)('requires confirmation before %s is remembered', (label, scope, scopePhrase) => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{}',
          availableScopes: ['once', 'session', 'project', 'global']
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    act(() => button(label)?.click())

    expect(useSettingsStore.getState().respondApproval).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain(scopePhrase)

    act(() =>
      document.body
        .querySelector<HTMLButtonElement>('[data-testid="permission-scope-confirm"]')
        ?.click()
    )

    expect(useSettingsStore.getState().respondApproval).toHaveBeenCalledWith('r1', scope)
    expect(useSettingsStore.getState().setConnectorAutoAllow).not.toHaveBeenCalled()
  })

  it('shows one dialog at a time: the scope confirmation replaces the approval card', () => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{}',
          availableScopes: ['once', 'session', 'project', 'global']
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    act(() => button('This project')?.click())

    expect(document.body.querySelectorAll('[role="dialog"], [role="alertdialog"]').length).toBe(1)
    expect(document.body.querySelector('[role="alertdialog"]')).toBeTruthy()
  })

  // The field labels and the two unconditional buttons were the last hardcoded English on this card; a
  // zh user read "Tool / Args / Deny" in the middle of their own language. Keying is not the deliverable
  // — the screen changing is — so this renders through the real provider and asserts what is on screen.
  it('reads Tool, Args, Deny and Global in the user’s language', () => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{}',
          availableScopes: ['once', 'session', 'project', 'global']
        }
      ]
    })
    window.localStorage.setItem('purescience-language', 'zh')
    act(() =>
      root.render(
        <LanguageProvider>
          <ConnectorApprovalDialog />
        </LanguageProvider>
      )
    )

    const text = document.body.textContent ?? ''
    expect(text).toContain('工具')
    expect(text).toContain('参数')
    expect(button('拒绝')?.getAttribute('data-variant')).toBe('destructive')
    expect(button('全局')).toBeDefined()
    // The English words the card used to print are gone, not merely accompanied by a translation.
    expect(text).not.toContain('Tool')
    expect(text).not.toContain('Args')
    expect(button('Deny')).toBeUndefined()
  })

  it('Deny responds deny', () => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{}',
          availableScopes: ['once']
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))

    act(() => button('Deny')?.click())
    expect(useSettingsStore.getState().respondApproval).toHaveBeenCalledWith('r1', 'deny')
  })
})

describe('ConnectorApprovalDialog persistence line', () => {
  const show = (extras: Record<string, unknown>): void => {
    useSettingsStore.setState({
      pendingApprovals: [
        {
          id: 'r1',
          connector: 'biomart',
          method: 'get_data',
          argsPreview: '{}',
          availableScopes: ['once'],
          ...extras
        }
      ]
    })
    act(() => root.render(<ConnectorApprovalDialog />))
  }

  it('says the call leaves an entry behind when the tool declares it', () => {
    show({ persistsOnService: true })
    expect(document.body.textContent).toContain("creates an entry on the service's own servers")
  })

  it('says nothing about persistence for a tool that only reads', () => {
    show({})
    expect(document.body.textContent).not.toContain('own servers')
  })
})
