// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LanguageProvider } from '@/i18n'
import {
  createInitialPreviewWorkbenchState,
  usePreviewWorkbenchStore
} from '@/stores/preview-workbench-store'
import { LocalFileBrowser } from './LocalFileBrowser'

// Sensitive-path confirmation must be an in-app AlertDialog, never window.confirm (which renders
// browser chrome, cannot be localized, and blocks the renderer). These cases pin that contract:
// cancel leaves the listing untouched, confirm performs the pending open, and the two sentence
// variants (folder vs file) both come from the dictionary with the entry name interpolated.
// Measured 2026-12-29 for the UI de-AI P2 follow-up (docs/evidence/2026-12-29-local-file-browser-confirm.md).

const HOME = '/Users/fixture'

type Listing = {
  entries: Array<{ name: string; isDirectory: boolean; size: number; mtimeMs: number }>
  resolvedPath: string
  truncated: boolean
}

const homeListing = (): Listing => ({
  entries: [
    { name: '.ssh', isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 },
    { name: '.env', isDirectory: false, size: 42, mtimeMs: 1_700_000_000_000 },
    { name: 'notes', isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 }
  ],
  resolvedPath: HOME,
  truncated: false
})

let container: HTMLDivElement
let root: Root
let listDir: ReturnType<typeof vi.fn>

const setLocalApi = (): void => {
  Object.defineProperty(globalThis.window, 'api', {
    configurable: true,
    writable: true,
    value: {
      platform: 'darwin',
      localFs: {
        getRoots: vi.fn().mockResolvedValue({ home: HOME, machineName: 'Fixture' }),
        listDir,
        readPreview: vi.fn(),
        reveal: vi.fn(),
        openPath: vi.fn()
      },
      compute: {
        bookmarksGet: vi.fn().mockResolvedValue([]),
        bookmarksSet: vi.fn().mockResolvedValue(undefined)
      }
    }
  })
}

const renderBrowser = async (): Promise<void> => {
  await act(async () => {
    root.render(
      <LanguageProvider>
        <LocalFileBrowser />
      </LanguageProvider>
    )
  })
  await act(async () => {
    await Promise.resolve()
  })
}

const rowFor = (name: string): HTMLButtonElement => {
  const label = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === name)
  const button = label?.closest('button')
  if (!button) throw new Error(`row not found: ${name}`)
  return button as HTMLButtonElement
}

const dialog = (): HTMLElement | null =>
  document.body.querySelector('[data-testid="local-sensitive-confirm"]')

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  listDir = vi.fn(async (target: string) => ({
    ...(target === HOME
      ? homeListing()
      : {
          entries: [{ name: 'known_hosts', isDirectory: false, size: 10, mtimeMs: 1 }],
          resolvedPath: target,
          truncated: false
        })
  }))
  setLocalApi()
  usePreviewWorkbenchStore.setState(createInitialPreviewWorkbenchState())
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('LocalFileBrowser sensitive-path confirmation', () => {
  it('asks in an in-app dialog instead of window.confirm and does not navigate on cancel', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await renderBrowser()
    expect(container.textContent).toContain('.ssh')

    await act(async () => {
      rowFor('.ssh').click()
    })
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(dialog()).not.toBeNull()
    expect(dialog()?.textContent).toContain('Open a sensitive location?')
    expect(dialog()?.textContent).toContain('".ssh" may contain credentials')
    expect(dialog()?.textContent).toContain('Open this folder anyway?')
    // Caution mark arrives with the dialog: 40px badge above the title, and the two actions use the
    // large button step (h-10, 40px) instead of the 36px default (P2-BENCH-4, measured 2026-12-29).
    const icon = document.body.querySelector<HTMLElement>(
      '[data-testid="local-sensitive-confirm-icon"]'
    )
    expect(icon?.className).toContain('size-10')
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    expect(icon?.querySelector('.lucide-triangle-alert')).not.toBeNull()
    const cancel = document.body.querySelector<HTMLElement>(
      '[data-testid="local-sensitive-cancel"]'
    )
    const confirm = document.body.querySelector<HTMLElement>(
      '[data-testid="local-sensitive-confirm-action"]'
    )
    expect(cancel?.className).toContain('h-10')
    expect(confirm?.className).toContain('h-10')
    expect(listDir).not.toHaveBeenCalledWith(`${HOME}/.ssh`)

    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="local-sensitive-cancel"]') as HTMLElement
      ).click()
    })
    expect(dialog()).toBeNull()
    expect(listDir).not.toHaveBeenCalledWith(`${HOME}/.ssh`)
    expect(container.textContent).toContain('.ssh')
  })

  it('navigates into the folder after the user confirms', async () => {
    await renderBrowser()
    await act(async () => {
      rowFor('.ssh').click()
    })
    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="local-sensitive-confirm-action"]') as HTMLElement
      ).click()
    })
    expect(dialog()).toBeNull()
    expect(listDir).toHaveBeenCalledWith(`${HOME}/.ssh`)
    expect(container.textContent).toContain('known_hosts')
  })

  it('uses the file wording for a sensitive file and opens a preview tab only after confirming', async () => {
    await renderBrowser()
    await act(async () => {
      rowFor('.env').click()
    })
    expect(dialog()?.textContent).toContain('Open it anyway?')
    expect(dialog()?.textContent).toContain('".env"')
    expect(usePreviewWorkbenchStore.getState().items).toHaveLength(0)

    await act(async () => {
      ;(
        document.body.querySelector('[data-testid="local-sensitive-confirm-action"]') as HTMLElement
      ).click()
    })
    expect(usePreviewWorkbenchStore.getState().items).toHaveLength(1)
    expect(listDir).not.toHaveBeenCalledWith(`${HOME}/.env`)
  })
})
