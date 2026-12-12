// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createInitialPreviewWorkbenchState,
  type PreviewFileItem,
  usePreviewWorkbenchStore
} from '@/stores/preview-workbench-store'
import {
  createInitialSessionState,
  type ChatSession,
  useSessionStore
} from '@/stores/session-store'

const provenancePanelSpy = vi.hoisted(() => vi.fn())
const previewContentSpy = vi.hoisted(() => vi.fn())

vi.mock('./ArtifactProvenancePanel', () => ({
  ArtifactProvenancePanel: (props: { onClose: () => void }) => {
    provenancePanelSpy(props)
    return (
      <div data-testid="provenance-panel">
        <button type="button" onClick={props.onClose}>
          Close Provenance
        </button>
      </div>
    )
  }
}))

vi.mock('./ManagedFileDownloadButton', () => ({
  ManagedFileDownloadButton: () => <button type="button">Download file</button>
}))

vi.mock('./previews/PreviewFileContent', () => ({
  PreviewFileContent: (props: { item: PreviewFileItem }) => {
    previewContentSpy(props)
    return (
      <div data-testid="preview-content" data-path={props.item.path}>
        Preview content
      </div>
    )
  }
}))

import { PreviewFileSurface } from './PreviewFileSurface'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? ((): void => {})
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = (): boolean => false
  Element.prototype.setPointerCapture = (): void => {}
  Element.prototype.releasePointerCapture = (): void => {}
}
if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {
      /* no-op shim for Radix layout measurement in jsdom */
    }
    unobserve(): void {
      /* no-op */
    }
    disconnect(): void {
      /* no-op */
    }
  }
}

const item: PreviewFileItem = {
  id: 'artifact-1',
  artifactId: 'artifact-1',
  selectedVersionId: 'version-1',
  sessionId: 'session-1',
  type: 'file',
  title: 'sin.png',
  name: 'sin.png',
  path: '/data/sin.png',
  format: 'image',
  source: 'artifact'
}

const descriptor = {
  id: 'version-1',
  artifactId: 'artifact-1',
  versionId: 'version-1',
  versionNumber: 1,
  checksum: 'checksum-1',
  createdAt: '2026-07-27T20:00:00.000Z',
  state: 'finalized' as const,
  projectName: 'project-1',
  sessionId: 'session-1',
  runId: 'artifact-run-1',
  name: 'sin.png',
  size: 12,
  mtimeMs: 1
}

const secondDescriptor = {
  ...descriptor,
  id: 'version-2',
  versionId: 'version-2',
  versionNumber: 2,
  checksum: 'checksum-2',
  size: 18,
  mtimeMs: 2
}

const thirdDescriptor = {
  ...descriptor,
  id: 'version-3',
  versionId: 'version-3',
  versionNumber: 3,
  checksum: 'checksum-3',
  size: 24,
  mtimeMs: 3
}

let container: HTMLDivElement
let root: Root

const click = async (element: HTMLElement | null): Promise<void> => {
  if (!element) throw new Error('element not found')
  await act(async () => element.click())
}

const openMenu = async (trigger: Element | null): Promise<void> => {
  if (!trigger) throw new Error('menu trigger not found')
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

const zIndexFromClassName = (element: Element): number => {
  const match = element.className.match(/(?:^|\s)z-(?:\[(\d+)\]|(\d+))(?:\s|$)/)
  return Number(match?.[1] ?? match?.[2] ?? Number.NaN)
}

beforeEach(() => {
  provenancePanelSpy.mockClear()
  previewContentSpy.mockClear()
  usePreviewWorkbenchStore.setState(createInitialPreviewWorkbenchState())
  usePreviewWorkbenchStore.getState().activateProject('project-1')
  useSessionStore.setState(createInitialSessionState())
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      artifacts: {
        getLineage: vi.fn().mockResolvedValue({
          artifactId: 'artifact-1',
          filename: 'sin.png',
          originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
          versions: [descriptor, secondDescriptor]
        })
      }
    }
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

describe('PreviewFileSurface Provenance entry', () => {
  it('opens and closes Provenance from the full-screen preview header', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={item} provenanceEntry="leading" onClose={vi.fn()} />)
    })

    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    await click(container.querySelector('[aria-label="Open Provenance for sin.png"]'))

    expect(container.querySelector('[data-testid="provenance-panel"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
    expect(provenancePanelSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({
          id: 'artifact-1',
          selectedVersionId: 'version-1',
          versionNumber: 1
        }),
        projectId: 'project-1'
      })
    )

    await click(
      [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Close Provenance'
      ) ?? null
    )

    expect(container.querySelector('[data-testid="provenance-panel"]')).toBeNull()
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
  })

  it('does not offer Provenance for uploaded inputs', async () => {
    await act(async () => {
      root.render(
        <PreviewFileSurface
          item={{ ...item, id: 'upload-1', artifactId: undefined, source: 'upload' }}
          provenanceEntry="leading"
          onClose={vi.fn()}
        />
      )
    })

    expect(container.querySelector('[aria-label^="Open Provenance"]')).toBeNull()
  })

  it('keeps Provenance open when the selected Artifact version changes', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={item} provenanceEntry="leading" onClose={vi.fn()} />)
    })
    await click(container.querySelector('[aria-label="Open Provenance for sin.png"]'))

    await act(async () => {
      root.render(
        <PreviewFileSurface
          item={{ ...item, selectedVersionId: 'version-2', versionNumber: 2 }}
          provenanceEntry="leading"
          onClose={vi.fn()}
        />
      )
    })

    expect(container.querySelector('[data-testid="provenance-panel"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="preview-content"]')).toBeNull()
  })

  it('switches Artifact versions while keeping the image preview open', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={item} onClose={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const next = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Next Artifact version"]'
    )
    expect(next).not.toBeNull()

    await click(next)

    expect(container.querySelector('[data-testid="provenance-panel"]')).toBeNull()
    expect(container.querySelector('[data-testid="preview-content"]')).not.toBeNull()
    expect(container.textContent).toContain('v2')
    expect(previewContentSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({
          id: 'artifact-1',
          selectedVersionId: 'version-2',
          versionNumber: 2,
          path: 'artifact-version:project-1/session-1/artifact-1/version-2'
        })
      })
    )
    expect(usePreviewWorkbenchStore.getState().items).toHaveLength(0)
  })

  it('refreshes a stale lineage when a GENERATED click selects a newly finalized version', async () => {
    const getLineage = vi
      .fn()
      .mockResolvedValueOnce({
        artifactId: 'artifact-1',
        filename: 'sin.png',
        originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
        versions: [descriptor, secondDescriptor]
      })
      .mockResolvedValueOnce({
        artifactId: 'artifact-1',
        filename: 'sin.png',
        originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
        versions: [descriptor, secondDescriptor, thirdDescriptor]
      })
    window.api.artifacts.getLineage = getLineage
    const versionTwoItem = {
      ...item,
      selectedVersionId: 'version-2',
      versionNumber: 2,
      path: 'artifact-version:project-1/session-1/artifact-1/version-2'
    }

    await act(async () => {
      root.render(<PreviewFileSurface item={versionTwoItem} onClose={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('v2')

    await act(async () => {
      usePreviewWorkbenchStore.getState().upsertAndActivateItem({
        ...versionTwoItem,
        selectedVersionId: 'version-3',
        versionNumber: 3,
        path: 'artifact-version:project-1/session-1/artifact-1/version-3'
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(usePreviewWorkbenchStore.getState().items[0]).toMatchObject({
      selectedVersionId: 'version-3',
      versionNumber: 3
    })
    expect(getLineage).toHaveBeenCalledTimes(2)
    // The preview follows the version that now exists: the restore published v3 and nothing deleted v2.
    expect(previewContentSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({
          selectedVersionId: 'version-3',
          versionNumber: 3,
          path: 'artifact-version:project-1/session-1/artifact-1/version-3'
        })
      })
    )
  })

  it('refreshes version navigation when finalization increments the Session file revision', async () => {
    const getLineage = vi
      .fn()
      .mockResolvedValueOnce({
        artifactId: 'artifact-1',
        filename: 'sin.png',
        originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
        versions: [descriptor, secondDescriptor]
      })
      .mockResolvedValueOnce({
        artifactId: 'artifact-1',
        filename: 'sin.png',
        originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
        versions: [descriptor, secondDescriptor, thirdDescriptor]
      })
    window.api.artifacts.getLineage = getLineage
    const session: ChatSession = {
      id: 'session-1',
      projectId: 'project-1',
      title: 'Sine',
      cwd: '/workspace',
      status: 'idle',
      messages: [],
      artifacts: [],
      filesRevision: 1,
      createdAt: 1,
      updatedAt: 1
    }
    useSessionStore.setState({ sessions: [session], selectedSessionId: session.id })
    const versionTwoItem = {
      ...item,
      selectedVersionId: 'version-2',
      versionNumber: 2,
      path: 'artifact-version:project-1/session-1/artifact-1/version-2'
    }

    await act(async () => {
      root.render(<PreviewFileSurface item={versionTwoItem} onClose={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Next Artifact version"]')
        ?.disabled
    ).toBe(true)

    await act(async () => {
      useSessionStore.setState({
        sessions: [{ ...session, filesRevision: 2, updatedAt: 2 }]
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(getLineage).toHaveBeenCalledTimes(2)
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="Next Artifact version"]')
        ?.disabled
    ).toBe(false)
    expect(container.textContent).toContain('v2')
  })

  it('opens its menu above an expanded preview modal', async () => {
    await act(async () => {
      root.render(
        <section role="dialog" className="z-[61]">
          <PreviewFileSurface item={item} onClose={vi.fn()} />
        </section>
      )
    })

    await openMenu(container.querySelector('[aria-label="File actions for sin.png"]'))

    const dialog = container.querySelector('[role="dialog"]')
    const menu = document.body.querySelector('[role="menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain('Provenance')
    expect(zIndexFromClassName(menu!)).toBeGreaterThan(zIndexFromClassName(dialog!))
  })
})

const localItem: PreviewFileItem = {
  id: 'local:/Users/example/logs/proxy.log',
  sessionId: '__local_files__',
  type: 'file',
  title: 'proxy.log',
  name: 'proxy.log',
  path: '/Users/example/logs/proxy.log',
  format: 'text',
  source: 'local'
}

const setupLocalApi = (): void => {
  window.api.localFs = {
    reveal: vi.fn(),
    openPath: vi.fn()
  } as unknown as typeof window.api.localFs
  window.api.saveManagedFile = vi.fn().mockResolvedValue({ saved: true })
  window.api.uploads = {
    stageLocalPath: vi
      .fn()
      .mockResolvedValue({ id: 'attachment-1', path: '/managed/.pending/proxy.log' })
  } as unknown as typeof window.api.uploads
}

const clickMenuItem = async (label: string): Promise<void> => {
  const menuItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.textContent?.includes(label)
  )
  if (!menuItem) throw new Error(`menu item not found: ${label}`)
  await click(menuItem)
}

describe('PreviewFileSurface local file header', () => {
  beforeEach(() => {
    setupLocalApi()
  })

  it('shows a This computer pill before the file path in a light style', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={localItem} onClose={vi.fn()} />)
    })

    const pathLine = container.querySelector('[data-testid="local-file-path"]')
    expect(pathLine?.textContent).toBe('This computer/Users/example/logs/proxy.log')
    expect(pathLine?.className).toContain('text-text-100')
    expect(pathLine?.querySelector('span')?.className).toContain('rounded-full')
  })

  it('offers a reload button instead of a standalone reveal button', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={localItem} onClose={vi.fn()} />)
    })

    expect(container.querySelector('[aria-label="Reveal in Finder"]')).toBeNull()
    previewContentSpy.mockClear()

    await click(container.querySelector('[aria-label="Reload file"]'))

    // Reload remounts the content tree so the preview is re-read from disk.
    expect(previewContentSpy).toHaveBeenCalled()
  })

  it('groups the menu per the local-file design: identity header, Copy path, On this machine', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={localItem} onClose={vi.fn()} />)
    })
    await openMenu(container.querySelector('[aria-label="More actions"]'))

    const menu = document.body.querySelector('[role="menu"]')
    // The menu opens with the file identity: name above the full path in a light tone.
    expect(menu?.textContent).toContain('proxy.log')
    expect(menu?.textContent).toContain('/Users/example/logs/proxy.log')
    expect(menu?.textContent).toContain('Copy path')
    expect(menu?.textContent).toContain('On this machine')
    expect(menu?.textContent).toContain('Download')
    expect(menu?.textContent).toContain('Save as artifact')
    expect(menu?.textContent).not.toContain('Reveal in Finder')
    expect(menu?.textContent).not.toContain('Open with default app')
    expect(menu?.textContent).not.toContain('Annotate')
    expect(menu?.textContent).not.toContain('Delete')

    await clickMenuItem('Download')

    expect(window.api.saveManagedFile).toHaveBeenCalledWith({
      source: 'local',
      path: '/Users/example/logs/proxy.log',
      suggestedName: 'proxy.log'
    })
  })

  it('opens its menu above an expanded preview modal', async () => {
    await act(async () => {
      root.render(
        <section role="dialog" className="z-[61]">
          <PreviewFileSurface item={localItem} onClose={vi.fn()} />
        </section>
      )
    })

    await openMenu(container.querySelector('[aria-label="More actions"]'))

    const dialog = container.querySelector('[role="dialog"]')
    const menu = document.body.querySelector('[role="menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.textContent).toContain('Save as artifact')
    expect(zIndexFromClassName(menu!)).toBeGreaterThan(zIndexFromClassName(dialog!))
  })

  it('shows no tooltip for the More actions trigger', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={localItem} onClose={vi.fn()} />)
    })
    const trigger = container.querySelector('[aria-label="More actions"]')!

    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 300))
    })

    // Tooltip content carries bg-text-000; the dropdown menu content (bg-popover) must not match.
    expect(
      document.body.querySelector('[data-radix-popper-content-wrapper] .bg-text-000')
    ).toBeNull()
  })

  it('saves as artifact, then swaps the menu item for a saved chip', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={localItem} onClose={vi.fn()} />)
    })
    await openMenu(container.querySelector('[aria-label="More actions"]'))
    await clickMenuItem('Save as artifact')

    expect(window.api.uploads.stageLocalPath).toHaveBeenCalledWith({
      transferId: expect.any(String),
      name: 'proxy.log',
      sourcePath: '/Users/example/logs/proxy.log'
    })
    const chip = container.querySelector('[data-testid="saved-as-artifact"]')
    expect(chip).not.toBeNull()
    // The Saved chip leads the local action cluster, ahead of the reload button.
    const reload = container.querySelector('[aria-label="Reload file"]')
    expect(chip!.compareDocumentPosition(reload!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await openMenu(container.querySelector('[aria-label="More actions"]'))
    expect(document.body.querySelector('[role="menu"]')?.textContent).not.toContain(
      'Save as artifact'
    )
  })
})

describe('PreviewFileSurface bookmark entry', () => {
  const withBookmarkApi = (set: ReturnType<typeof vi.fn>): void => {
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        artifacts: {
          getLineage: vi.fn().mockResolvedValue({
            artifactId: 'artifact-1',
            filename: 'sin.png',
            originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
            versions: [descriptor, secondDescriptor]
          })
        },
        bookmark: { set }
      }
    })
  }

  const selectionOf = (text: string): void => {
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => text
    } as unknown as Selection)
  }

  // The entry the reader uses is the selection itself, and the anchor must name the version on screen:
  // a passage read from version 1 has to open version 1 later, not whatever carries the file name then.
  it('saves the selected passage together with the version on screen', async () => {
    const set = vi.fn().mockResolvedValue({ ok: true })
    withBookmarkApi(set)
    selectionOf('  the measured passage  ')
    await act(async () => {
      root.render(<PreviewFileSurface item={item} onClose={vi.fn()} />)
    })

    await click(container.querySelector('[data-slot="preview-bookmark-action"]'))

    expect(set).toHaveBeenCalledWith({
      sessionId: 'session-1',
      anchor: {
        kind: 'preview-text',
        text: 'the measured passage',
        artifactVersionId: 'version-1',
        // The canonical pointer a jump reopens; built from the ids of the managed version on screen.
        locator: expect.stringContaining('version-1')
      }
    })
    expect(container.textContent).toContain('Saved to bookmarks')
  })

  // An empty selection is not a bookmark: the reader is told what is missing rather than being handed a
  // blank entry, and nothing is written.
  it('refuses an empty selection and says so', async () => {
    const set = vi.fn()
    withBookmarkApi(set)
    selectionOf('   ')
    await act(async () => {
      root.render(<PreviewFileSurface item={item} onClose={vi.fn()} />)
    })

    await click(container.querySelector('[data-slot="preview-bookmark-action"]'))

    expect(set).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Select a passage in the preview first')
  })
})

describe('preview content toolbar', () => {
  it('offers a file action as a visible button, not only in the right-click menu', async () => {
    const run = vi.fn()
    await act(async () => {
      root.render(
        <PreviewFileSurface
          item={item}
          onClose={vi.fn()}
          contentActions={[
            {
              id: 'pdfTables',
              labelKey: 'pdf.table.menu',
              testId: 'preview-pdf-tables',
              Icon: () => <span data-testid="stub-icon" />,
              run
            }
          ]}
        />
      )
    })

    const toolbar = container.querySelector('[data-testid="preview-toolbar"]')
    expect(toolbar).not.toBeNull()
    expect(toolbar?.getAttribute('role')).toBe('toolbar')

    const button = toolbar?.querySelector<HTMLButtonElement>(
      '[data-testid="preview-toolbar-pdfTables"]'
    )
    expect(button).not.toBeNull()
    // Visible and named: the accessible name and the tooltip come from the same label key, so a button
    // can never be visible but nameless. The assertion stays on the stable marker, not on the copy.
    expect(button?.getAttribute('aria-label')).toBeTruthy()
    expect(button?.getAttribute('title')).toBe(button?.getAttribute('aria-label'))

    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('renders no toolbar when the surface was given no actions', async () => {
    await act(async () => {
      root.render(<PreviewFileSurface item={item} onClose={vi.fn()} />)
    })

    expect(container.querySelector('[data-testid="preview-toolbar"]')).toBeNull()
  })
})

// P13: 「以这一版为准」. Restoring is a write, so these cases pin what the reader sees: the older
// version's text published as a NEW version, the preview following it, and a refusal that explains
// itself instead of silently doing nothing.
const textItem: PreviewFileItem = {
  ...item,
  title: 'notes.md',
  name: 'notes.md',
  path: '/data/notes.md',
  format: 'text'
}

const textVersions = [
  { ...descriptor, id: 'version-1', versionId: 'version-1', versionNumber: 1, name: 'notes.md' },
  {
    ...secondDescriptor,
    id: 'version-2',
    versionId: 'version-2',
    versionNumber: 2,
    name: 'notes.md'
  }
]

const renderTextArtifactOnV2 = async (restoreVersion: ReturnType<typeof vi.fn>): Promise<void> => {
  window.api.artifacts.getLineage = vi.fn().mockResolvedValue({
    artifactId: 'artifact-1',
    filename: 'notes.md',
    originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
    versions: textVersions
  })
  ;(window.api.artifacts as { restoreVersion?: unknown }).restoreVersion = restoreVersion
  await act(async () => {
    root.render(
      <PreviewFileSurface
        item={{ ...textItem, selectedVersionId: 'version-2' }}
        onClose={vi.fn()}
      />
    )
    await Promise.resolve()
    await Promise.resolve()
  })
}

// N22: an image has no text to edit, but two Versions of one picture are exactly what "hold them
// side by side" is for. The bar used to hide the whole action group behind the text gate, so the
// compare dialog's image branch was unreachable from the preview panel.
const imageVersions = [
  { ...descriptor, mimeType: 'image/png' },
  { ...secondDescriptor, mimeType: 'image/png' }
]

const renderImageArtifactOnV2 = async (
  format: PreviewFileItem['format'] = 'image'
): Promise<void> => {
  window.api.artifacts.getLineage = vi.fn().mockResolvedValue({
    artifactId: 'artifact-1',
    filename: 'sin.png',
    originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
    versions: imageVersions
  })
  ;(window.api.artifacts as { readPreview?: unknown }).readPreview = vi.fn(
    async (request: { path: string }) => ({
      content: request.path.includes('version-1') ? 'BASE64A' : 'BASE64B',
      encoding: 'base64',
      size: 12,
      truncated: false,
      offset: 0
    })
  )
  await act(async () => {
    root.render(
      <PreviewFileSurface
        item={{ ...item, format, selectedVersionId: 'version-2' }}
        onClose={vi.fn()}
      />
    )
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('PreviewFileSurface image version compare', () => {
  it('opens the side-by-side image compare from the version bar on v2', async () => {
    await renderImageArtifactOnV2()

    const compare = container.querySelector<HTMLButtonElement>(
      '[data-testid="artifact-version-compare"]'
    )
    expect(compare).not.toBeNull()
    expect(compare!.disabled).toBe(false)
    // Nothing to edit, nothing to republish: those actions stay absent for a picture.
    expect(container.querySelector('[data-testid="artifact-version-restore"]')).toBeNull()

    await click(compare)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(document.body.querySelector('[data-testid="compare-image-pair"]')).not.toBeNull()
    const base = document.body.querySelector<HTMLImageElement>('[data-testid="compare-image-base"]')
    const target = document.body.querySelector<HTMLImageElement>(
      '[data-testid="compare-image-target"]'
    )
    expect(base?.src).toBe('data:image/png;base64,BASE64A')
    expect(target?.src).toBe('data:image/png;base64,BASE64B')
    expect(document.body.textContent).toContain('Different bytes')
    // The text diff must not run for a picture: a line diff of a PNG says "everything changed".
    expect(document.body.querySelector('[data-testid="compare-diff"]')).toBeNull()
  })

  it('keeps a TIFF version bar a pure navigator, because Chromium cannot decode it', async () => {
    await renderImageArtifactOnV2('tiff')

    expect(container.querySelector('[data-testid="artifact-version-compare"]')).toBeNull()
  })
})

describe('PreviewFileSurface version restore', () => {
  it('restores the selected version and jumps the preview to the new one', async () => {
    const restoreVersion = vi.fn().mockResolvedValue({
      status: 'restored',
      version: {
        ...textVersions[1],
        id: 'version-9',
        versionId: 'version-9',
        versionNumber: 3,
        checksum: 'checksum-9'
      }
    })
    await renderTextArtifactOnV2(restoreVersion)

    const restore = container.querySelector<HTMLButtonElement>(
      '[data-testid="artifact-version-restore"]'
    )
    expect(restore).not.toBeNull()
    expect(restore!.disabled).toBe(false)

    await click(restore)

    expect(restoreVersion).toHaveBeenCalledWith({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'session-1',
      versionId: 'version-2'
    })
    expect(previewContentSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({ selectedVersionId: 'version-9', versionNumber: 3 })
      })
    )
    expect(container.querySelector('[data-testid="artifact-restore-note"]')).toBeNull()
  })

  it('says why a version cannot be restored instead of doing nothing', async () => {
    const restoreVersion = vi.fn().mockResolvedValue({ status: 'refused', reason: 'not-text' })
    await renderTextArtifactOnV2(restoreVersion)

    await click(container.querySelector('[data-testid="artifact-version-restore"]'))

    const note = container.querySelector('[data-testid="artifact-restore-note"]')
    expect(note).not.toBeNull()
    expect(note!.textContent).toContain('not text')
    // The preview stays on the version the reader was reading.
    expect(previewContentSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({ selectedVersionId: 'version-2' })
      })
    )
  })

  it('offers no restore for an image, where there is no text to publish', async () => {
    window.api.artifacts.getLineage = vi.fn().mockResolvedValue({
      artifactId: 'artifact-1',
      filename: 'sin.png',
      originSession: { sessionId: 'session-1', state: 'active', title: 'Sine' },
      versions: [descriptor, secondDescriptor]
    })
    ;(window.api.artifacts as { restoreVersion?: unknown }).restoreVersion = vi.fn()
    await act(async () => {
      root.render(<PreviewFileSurface item={item} onClose={vi.fn()} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const restore = container.querySelector<HTMLButtonElement>(
      '[data-testid="artifact-version-restore"]'
    )
    // Present but disabled: an image has nothing to publish as text, and a button that looks alive
    // but cannot act is worse than one that says so.
    expect(restore === null || restore.disabled).toBe(true)
  })
})
