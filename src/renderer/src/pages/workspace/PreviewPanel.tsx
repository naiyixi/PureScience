import {
  BookOpen,
  ClipboardCopy,
  Download,
  File,
  FileUp,
  FolderOpen,
  Globe2,
  Layers,
  X
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PanelImperativeHandle, PanelSize } from 'react-resizable-panels'

import { dialogOverlayClassName, dialogPanelClassName } from '@/components/ui/dialog-chrome'
import { ResizablePanel } from '@/components/ui/resizable'
import { cn } from '@/lib/utils'
import { FigureReviewPanel } from '@/components/figure/FigureReviewPanel'
import { PdfExplorePanel } from '@/components/pdf/PdfExplorePanel'
import { PdfTablePanel } from '@/components/pdf/PdfTablePanel'
import { ReferenceImportPanel } from '@/components/pdf/ReferenceImportPanel'
import type {
  PreviewFileItem,
  PreviewItem,
  PreviewToolItem,
  PreviewWebItem
} from '@/stores/preview-workbench-store'
import { useLanguage } from '@/i18n'
import { useNavigationStore } from '@/stores/navigation-store'
import { usePreviewWorkbenchStore } from '@/stores/preview-workbench-store'

import { ExtensionPreservingFileName } from './ExtensionPreservingFileName'
import { FigureDigitizePanel } from '@/components/figure/FigureDigitizePanel'
import { OmicsPreviewLauncher } from '@/components/omics/OmicsPreviewLauncher'
import { PreviewFileSurface } from './PreviewFileSurface'
import { WebPreviewSurface } from './previews/renderers/WebPreview'
import { PreviewFileContent } from './previews/PreviewFileContent'
import { PreviewToolContent } from './previews/PreviewToolContent'
import { buildPreviewContentActions } from './previews/preview-content-actions'
import { copyText } from '@/lib/copy-text'

type PreviewPanelProps = {
  panelRef: React.Ref<PanelImperativeHandle>
  defaultSize: string
  minSize: string
  onResize: (panelSize: PanelSize, previousPanelSize: PanelSize | undefined) => void
}

type PreviewPanelSurfaceProps = {
  className?: string
}

// Renders the active tab's content, or an empty state when nothing is previewed yet.
const PreviewActiveContent = ({
  item,
  isActive
}: {
  item: PreviewItem | undefined
  isActive?: boolean
}): React.JSX.Element | null => {
  const { t } = useLanguage()
  if (!item) {
    return (
      <div className="flex size-full items-center justify-center text-[12px] text-text-300">
        {t('ui.nopreviewcontent')}
      </div>
    )
  }

  if (item.type === 'tool') return <PreviewToolContent item={item} />

  if (item.type === 'web') {
    return <WebPreviewSurface url={item.url} title={item.title} isActive={Boolean(isActive)} />
  }

  return <PreviewFileContent item={item} />
}

const previewTabClassName =
  'group flex h-8 max-w-[160px] shrink-0 items-center gap-1 rounded-md pl-2 pr-1 text-[12px] transition-colors'

const getPreviewTabId = (itemId: string): string => `preview-tab-${encodeURIComponent(itemId)}`
const getPreviewPanelId = (itemId: string): string => `preview-panel-${encodeURIComponent(itemId)}`
const PREVIEW_MODAL_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const PREVIEW_TAB_EDGE_INSET = 8

// Scrolls only when the complete tab falls outside the tab list's padded visible bounds.
const scrollPreviewTabIntoView = (
  tabList: HTMLElement,
  tab: HTMLElement,
  behavior: ScrollBehavior
): void => {
  const tabListRect = tabList.getBoundingClientRect()
  if (tabListRect.width <= PREVIEW_TAB_EDGE_INSET * 2) return

  const tabRect = tab.getBoundingClientRect()
  const visibleLeft = tabListRect.left + PREVIEW_TAB_EDGE_INSET
  const visibleRight = tabListRect.right - PREVIEW_TAB_EDGE_INSET
  let offset = 0

  if (tabRect.left < visibleLeft) offset = tabRect.left - visibleLeft
  else if (tabRect.right > visibleRight) offset = tabRect.right - visibleRight
  if (offset === 0) return

  tabList.scrollTo({ left: tabList.scrollLeft + offset, behavior })
}

// Right-click menu actions for a preview tab: close / close others for every
// tab; download, copy path, and save-as-artifact for file tabs backed by a local path. A small
// pointer-anchored menu avoids pulling in a dialog dependency for a single interaction.
export const PreviewTabContextMenu = ({
  x,
  y,
  tab,
  onCloseTab,
  onCloseOthers,
  onDismiss,
  returnFocusTo
}: {
  x: number
  y: number
  tab: PreviewItem
  onCloseTab: (id: string) => void
  onCloseOthers: (id: string) => void
  onDismiss: () => void
  /** Element to hand focus back to when the menu closes (the tab it was opened from). */
  returnFocusTo?: HTMLElement | null
}): React.JSX.Element => {
  const { t } = useLanguage()
  const activeProjectId = useNavigationStore((state) => state.activeProjectId)
  const isFile = tab.type === 'file' && Boolean(tab.path)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    // Same contract as the content menu: take focus on open so the menu is walkable from the
    // keyboard, and give it back to the tab it was opened from on dismiss.
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const dismissAndRestore = (): void => {
      onDismiss()
      returnFocusTo?.focus()
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) dismissAndRestore()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dismissAndRestore()
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onDismiss, returnFocusTo])

  const run = (action: () => void): void => {
    onDismiss()
    action()
  }

  const copyPath = (): void => {
    if (tab.type === 'file' && tab.path) void copyText(tab.path)
  }
  const download = (): void => {
    if (tab.type === 'file' && tab.path) {
      void window.api.saveManagedFile({ source: 'local', path: tab.path, suggestedName: tab.name })
    }
  }
  const saveAsArtifact = (): void => {
    if (tab.type === 'file' && tab.path) {
      void window.api.uploads.stageLocalPath?.({
        transferId: crypto.randomUUID(),
        name: tab.name,
        sourcePath: tab.path,
        projectId: activeProjectId
      })
    }
  }

  const itemClassName =
    'flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-[13px] text-text-000 hover:bg-bg-300 focus-visible:outline-none'

  return (
    <div
      ref={menuRef}
      role="menu"
      className="fixed z-[90] w-52 rounded-lg border border-border-200 bg-bg-000 p-1 shadow-card"
      style={{ left: x, top: y }}
    >
      <button
        type="button"
        role="menuitem"
        className={itemClassName}
        onClick={() => run(() => onCloseTab(tab.id))}
      >
        <X className="size-3.5" aria-hidden="true" /> {t('ws.previewTabClose')}
      </button>
      <button
        type="button"
        role="menuitem"
        className={itemClassName}
        onClick={() => run(() => onCloseOthers(tab.id))}
      >
        <Layers className="size-3.5" aria-hidden="true" /> {t('ws.previewTabCloseOthers')}
      </button>
      {isFile ? (
        <>
          <div className="my-1 h-px bg-border-300/40" />
          <button
            type="button"
            role="menuitem"
            className={itemClassName}
            onClick={() => run(copyPath)}
          >
            <ClipboardCopy className="size-3.5" aria-hidden="true" /> {t('ws.previewTabCopyPath')}
          </button>
          <button
            type="button"
            role="menuitem"
            className={itemClassName}
            onClick={() => run(download)}
          >
            <Download className="size-3.5" aria-hidden="true" /> {t('ws.previewTabDownload')}
          </button>
          <button
            type="button"
            role="menuitem"
            className={itemClassName}
            onClick={() => run(saveAsArtifact)}
          >
            <FileUp className="size-3.5" aria-hidden="true" /> {t('ws.previewTabSaveAsArtifact')}
          </button>
        </>
      ) : null}
    </div>
  )
}

// Self-contained right-click menu for the preview CONTENT area (file panels). Mirrors the file
// actions of PreviewTabContextMenu above without touching that tested component: copy path,
// download, and save-as-artifact for path-backed file previews. A pointer-anchored fixed menu
// avoids a dialog dependency; dismissal matches the tab-menu pattern (outside pointer / Escape).
const previewContentMenuItemClassName =
  'flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-[13px] text-text-000 hover:bg-bg-300 focus-visible:outline-none'

export const PreviewContentContextMenu = ({
  x,
  y,
  item,
  onDismiss,
  onStartDigitization,
  onStartOmicsPreview,
  onStartTableExtraction,
  onStartPdfExplore,
  onStartFigureReview,
  onStartReferenceImport,
  returnFocusTo
}: {
  x: number
  y: number
  item: PreviewItem
  onDismiss: () => void
  /** Opens the figure→data picking panel for image/PDF sources (estimated output, routed to review). */
  onStartDigitization?: (item: PreviewItem) => void
  onStartOmicsPreview?: (item: PreviewItem) => void
  onStartTableExtraction?: (item: PreviewItem) => void
  onStartPdfExplore?: (item: PreviewItem) => void
  onStartFigureReview?: (item: PreviewItem) => void
  /** Imports the references a PDF cites, by reading the identifiers off its pages (3.4). */
  onStartReferenceImport?: (item: PreviewItem) => void
  /** Element to hand focus back to when the menu closes (the surface it was opened from). */
  returnFocusTo?: HTMLElement | null
}): React.JSX.Element | null => {
  const { t } = useLanguage()
  const activeProjectId = useNavigationStore((state) => state.activeProjectId)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    // Keyboard invocation has no pointer to leave focus at, so the menu takes focus itself: the
    // reader can walk it with Tab, and Escape or a click outside hands focus back to the surface
    // that opened it instead of dropping it on <body>.
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const dismissAndRestore = (): void => {
      onDismiss()
      returnFocusTo?.focus()
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) dismissAndRestore()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dismissAndRestore()
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onDismiss, returnFocusTo])

  if (item.type !== 'file' || !item.path) return null

  const run = (action: () => void): void => {
    onDismiss()
    action()
  }
  // The same list the preview toolbar renders — one source, so an action cannot be reachable in one
  // surface and missing from the other.
  const actions = buildPreviewContentActions(item.name, {
    copyPath: () => void copyText(item.path),
    download: () =>
      void window.api.saveManagedFile({
        source: 'local',
        path: item.path,
        suggestedName: item.name
      }),
    saveAsArtifact: () =>
      void window.api.uploads.stageLocalPath?.({
        transferId: crypto.randomUUID(),
        name: item.name,
        sourcePath: item.path,
        projectId: activeProjectId
      }),
    digitizeFigure: onStartDigitization ? () => onStartDigitization(item) : undefined,
    omicsPreview: onStartOmicsPreview ? () => onStartOmicsPreview(item) : undefined,
    pdfReferenceImport: onStartReferenceImport ? () => onStartReferenceImport(item) : undefined,
    pdfTables: onStartTableExtraction ? () => onStartTableExtraction(item) : undefined,
    pdfExplore: onStartPdfExplore ? () => onStartPdfExplore(item) : undefined,
    figureReview: onStartFigureReview ? () => onStartFigureReview(item) : undefined
  })

  return (
    <div
      ref={menuRef}
      role="menu"
      className="fixed z-[90] w-52 rounded-lg border border-border-200 bg-bg-000 p-1 shadow-card"
      style={{ left: x, top: y }}
    >
      {actions.map((action) => {
        const Icon = action.Icon
        return (
          <button
            key={action.id}
            type="button"
            role="menuitem"
            data-testid={action.testId}
            className={previewContentMenuItemClassName}
            onClick={() => run(action.run)}
          >
            <Icon className="size-3.5" aria-hidden="true" /> {t(action.labelKey)}
          </button>
        )
      })}
    </div>
  )
}

// One tab owns activation/keyboard behavior while its sibling close button preserves quick removal.
const PreviewTab = ({
  tab,
  isActive,
  containerRef,
  tabRef,
  onActivate,
  onClose,
  onKeyDown
}: {
  tab: PreviewItem
  isActive: boolean
  containerRef: (element: HTMLDivElement | null) => void
  tabRef: (element: HTMLButtonElement | null) => void
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  const removeItem = usePreviewWorkbenchStore((state) => state.removeItem)
  const [menu, setMenu] = useState<{ x: number; y: number; returnTo: HTMLElement | null } | null>(
    null
  )

  return (
    <div
      ref={containerRef}
      role="presentation"
      className={cn(
        previewTabClassName,
        isActive ? 'bg-bg-300 text-text-000' : 'text-text-300 hover:bg-bg-200 hover:text-text-100'
      )}
      onContextMenu={(event) => {
        event.preventDefault()
        setMenu({
          x: event.clientX,
          y: event.clientY,
          returnTo: event.currentTarget.querySelector<HTMLElement>('button[role="tab"]')
        })
      }}
      // Shift+F10 / the context-menu key reaches the same tab menu without a mouse, and focus goes
      // back to the tab it was opened from when it closes.
      onKeyDown={(event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect()
        setMenu({
          x: rect.left,
          y: rect.bottom,
          returnTo: event.currentTarget.querySelector<HTMLElement>('button[role="tab"]')
        })
      }}
    >
      <button
        ref={tabRef}
        type="button"
        role="tab"
        id={getPreviewTabId(tab.id)}
        aria-controls={getPreviewPanelId(tab.id)}
        aria-selected={isActive}
        tabIndex={isActive ? 0 : -1}
        className="flex min-w-0 flex-1 items-center gap-1 self-stretch text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
        onClick={() => onActivate(tab.id)}
        onKeyDown={onKeyDown}
        title={tab.title}
      >
        {tab.type === 'file' ? (
          <File className="size-3.5 shrink-0" aria-hidden="true" />
        ) : tab.type === 'web' ? (
          <Globe2 className="size-3.5 shrink-0" aria-hidden="true" />
        ) : tab.toolKind === 'files' ? (
          <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
        ) : tab.toolKind === 'notebook' ? (
          <BookOpen className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
        ) : null}
        {tab.type === 'file' ? (
          <ExtensionPreservingFileName name={tab.name} className="flex-1" />
        ) : (
          <span className="min-w-0 truncate">{tab.title}</span>
        )}
      </button>
      <button
        type="button"
        tabIndex={-1}
        // The tab list may expose only `role="tab"` children (axe: aria-required-children), and this
        // wrapper is `role="presentation"`, so its children are hoisted into the list. The X is a pointer
        // affordance only — it is out of the tab order by design — and the keyboard/AT path to the same
        // command is the tab's own context menu (Shift+F10 / menu key), so it stays hidden from the
        // accessibility tree rather than masquerading as a second tab.
        aria-hidden="true"
        className={cn(
          'shrink-0 rounded-sm p-0.5 outline-none hover:bg-bg-000/60 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50',
          isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
        )}
        onClick={() => onClose(tab.id)}
        aria-label={t('aria.closePreviewOf').replace('{name}', tab.title)}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
      {menu ? (
        <PreviewTabContextMenu
          x={menu.x}
          y={menu.y}
          tab={tab}
          onCloseTab={onClose}
          onCloseOthers={(id) => {
            const others = usePreviewWorkbenchStore
              .getState()
              .items.filter((item) => item.id !== id)
            for (const other of others) removeItem(other.id)
          }}
          onDismiss={() => setMenu(null)}
          returnFocusTo={menu.returnTo}
        />
      ) : null}
    </div>
  )
}

// Horizontal, scrollable strip of every file the user has asked to preview this session.
const PreviewTabBar = ({
  tabs,
  activeItemId,
  onActivate,
  onClose
}: {
  tabs: PreviewItem[]
  activeItemId: string | undefined
  onActivate: (id: string) => void
  onClose: (id: string) => void
}): React.JSX.Element => {
  const { t } = useLanguage()
  const tabListRef = useRef<HTMLDivElement | null>(null)
  const tabContainerRefs = useRef<Array<HTMLDivElement | null>>([])
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const scrollActiveTabIntoView = useCallback(
    (behavior: ScrollBehavior): void => {
      const tabList = tabListRef.current
      if (!tabList) return

      const activeIndex = tabs.findIndex((tab) => tab.id === activeItemId)
      const activeTab = activeIndex === -1 ? null : tabContainerRefs.current[activeIndex]
      if (activeTab) scrollPreviewTabIntoView(tabList, activeTab, behavior)
    },
    [activeItemId, tabs]
  )

  // External activation keeps the selected tab visible without moving keyboard focus.
  useEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    scrollActiveTabIntoView(reduceMotion ? 'auto' : 'smooth')
  }, [scrollActiveTabIntoView])

  // Panel expansion and drag-resizing can clip an unchanged active tab, so recheck on width changes.
  useEffect(() => {
    const tabList = tabListRef.current
    if (!tabList || typeof ResizeObserver === 'undefined') return

    let previousWidth = tabList.getBoundingClientRect().width
    const observer = new ResizeObserver(() => {
      const nextWidth = tabList.getBoundingClientRect().width
      if (nextWidth === previousWidth) return

      previousWidth = nextWidth
      scrollActiveTabIntoView('auto')
    })
    observer.observe(tabList)

    return () => observer.disconnect()
  }, [scrollActiveTabIntoView])

  const moveToTab = (index: number): void => {
    const tab = tabs[index]
    if (!tab) return

    onActivate(tab.id)
    tabRefs.current[index]?.focus()
  }

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const lastIndex = tabs.length - 1
    let nextIndex: number | undefined

    if (event.key === 'Delete' || event.key === 'Backspace') {
      const tab = tabs[index]
      if (!tab) return

      event.preventDefault()
      const fallbackIndex = index < lastIndex ? index + 1 : index - 1
      if (fallbackIndex >= 0) moveToTab(fallbackIndex)
      onClose(tab.id)
      return
    }

    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = lastIndex
    if (nextIndex === undefined) return

    event.preventDefault()
    moveToTab(nextIndex)
  }

  return (
    <div
      ref={tabListRef}
      role="tablist"
      aria-label={t('ui.openpreviews')}
      aria-orientation="horizontal"
      className="flex min-w-0 flex-1 basis-0 shrink-0 items-center gap-1 overflow-x-auto pb-2"
    >
      {tabs.map((tab, index) => (
        <PreviewTab
          key={tab.id}
          tab={tab}
          isActive={tab.id === activeItemId}
          containerRef={(element) => {
            tabContainerRefs.current[index] = element
          }}
          tabRef={(element) => {
            tabRefs.current[index] = element
          }}
          onActivate={onActivate}
          onClose={onClose}
          onKeyDown={(event) => handleTabKeyDown(event, index)}
        />
      ))}
    </div>
  )
}

// Shared modal behavior for surfaces that switch between panel and modal layout without
// remounting: Escape closes, Tab traps focus inside, body scroll locks, and closing returns
// focus to the owning tab. Escape is ignored while focus lives outside the surface (e.g. a
// portaled dialog above it) so nested overlays close one layer at a time.
const usePreviewModalSurface = ({
  isOpen,
  onClose,
  surfaceRef,
  itemId
}: {
  isOpen: boolean
  onClose: () => void
  surfaceRef: React.RefObject<HTMLElement | null>
  itemId: string
}): void => {
  useEffect(() => {
    if (!isOpen) return

    const surface = surfaceRef.current
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    surface?.focus()

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (
          surface &&
          document.activeElement !== surface &&
          !surface.contains(document.activeElement)
        ) {
          return
        }
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab' || !surface) return

      const focusable = Array.from(
        surface.querySelectorAll<HTMLElement>(PREVIEW_MODAL_FOCUSABLE_SELECTOR)
      )
      if (focusable.length === 0) {
        event.preventDefault()
        surface.focus()
        return
      }

      const first = focusable[0]
      const last = focusable.at(-1)
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      document.body.style.overflow = previousOverflow
      document.getElementById(getPreviewTabId(itemId))?.focus()
    }
  }, [isOpen, onClose, surfaceRef, itemId])
}

// The same surface switches between panel and modal layout so stateful renderers never remount.
const PreviewFilePanel = ({
  item,
  contentKey,
  onClose
}: {
  item: PreviewFileItem
  contentKey: string
  onClose: (id: string) => void
}): React.JSX.Element => {
  const [isFullScreenOpen, setIsFullScreenOpen] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; returnTo: HTMLElement | null } | null>(
    null
  )
  // Figure→data picking target: set when the user asks to extract numbers from a figure.
  const [digitizeItem, setDigitizeItem] = useState<PreviewItem | null>(null)
  const [omicsItem, setOmicsItem] = useState<PreviewItem | null>(null)
  const [tableItem, setTableItem] = useState<PreviewItem | null>(null)
  const [exploreItem, setExploreItem] = useState<PreviewItem | null>(null)
  const [figureReviewItem, setFigureReviewItem] = useState<PreviewItem | null>(null)
  const [referenceImportItem, setReferenceImportItem] = useState<PreviewItem | null>(null)
  const activeProjectId = useNavigationStore((state) => state.activeProjectId)
  const surfaceRef = useRef<HTMLElement | null>(null)
  // What this file can do, as visible buttons in the header. Built from the same list the right-click
  // menu renders, so the two can never drift; media gating and ordering live in the builder.
  const toolbarActions = buildPreviewContentActions(item.name, {
    copyPath: () => void copyText(item.path),
    download: () =>
      void window.api.saveManagedFile({
        source: 'local',
        path: item.path,
        suggestedName: item.name
      }),
    saveAsArtifact: () =>
      void window.api.uploads.stageLocalPath?.({
        transferId: crypto.randomUUID(),
        name: item.name,
        sourcePath: item.path,
        projectId: activeProjectId
      }),
    figureReview:
      typeof window.api?.figure?.review === 'function'
        ? () => setFigureReviewItem(item)
        : undefined,
    digitizeFigure: () => setDigitizeItem(item),
    omicsPreview: () => setOmicsItem(item),
    pdfExplore:
      activeProjectId && typeof window.api?.pdf?.outline === 'function'
        ? () => setExploreItem(item)
        : undefined,
    pdfTables:
      activeProjectId && typeof window.api?.pdf?.pages === 'function'
        ? () => setTableItem(item)
        : undefined,
    pdfReferenceImport:
      activeProjectId && typeof window.api?.references?.importDoisFromPdf === 'function'
        ? () => setReferenceImportItem(item)
        : undefined
  })

  const closeFullScreen = useCallback((): void => {
    setIsFullScreenOpen(false)
  }, [])

  const openFullScreen = (): void => {
    setIsFullScreenOpen(true)
  }

  usePreviewModalSurface({
    isOpen: isFullScreenOpen,
    onClose: closeFullScreen,
    surfaceRef,
    itemId: item.id
  })

  return (
    <>
      {isFullScreenOpen ? (
        <div
          aria-hidden="true"
          data-state="open"
          className={`${dialogOverlayClassName} z-[60] cursor-default`}
          onClick={closeFullScreen}
        />
      ) : null}
      <section
        ref={surfaceRef}
        data-testid="preview-card"
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu({ x: event.clientX, y: event.clientY, returnTo: event.currentTarget })
        }}
        // Shift+F10 / the context-menu key opens the same menu, anchored to the panel: without this
        // the only way in was a right-click, so the file actions had no keyboard route at all.
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          setMenu({
            x: rect.left + 16,
            y: rect.top + 16,
            returnTo: event.currentTarget
          })
        }}
        role={isFullScreenOpen ? 'dialog' : 'tabpanel'}
        aria-modal={isFullScreenOpen || undefined}
        aria-label={isFullScreenOpen ? `Preview ${item.title}` : undefined}
        id={isFullScreenOpen ? undefined : getPreviewPanelId(item.id)}
        aria-labelledby={isFullScreenOpen ? undefined : getPreviewTabId(item.id)}
        tabIndex={isFullScreenOpen ? -1 : 0}
        data-state={isFullScreenOpen ? 'open' : undefined}
        className={
          isFullScreenOpen
            ? dialogPanelClassName(
                'z-[61] flex h-[90vh] w-[90vw] max-w-none min-h-0 flex-col overflow-hidden overscroll-contain p-0'
              )
            : cn(
                'flex h-full min-h-0 w-full flex-col overflow-hidden rounded-md bg-bg-000 shadow-card'
              )
        }
      >
        <PreviewFileSurface
          item={item}
          contentKey={contentKey}
          contentActions={toolbarActions}
          // Full-screen mode floats above the modal panel (z-[61]); tooltips must follow.
          tooltipClassName={isFullScreenOpen ? 'z-[70]' : undefined}
          onClose={isFullScreenOpen ? closeFullScreen : () => onClose(item.id)}
          onOpenFullScreen={isFullScreenOpen ? undefined : openFullScreen}
          provenanceEntry={isFullScreenOpen ? 'trailing' : 'menu'}
        />
      </section>
      {menu ? (
        <PreviewContentContextMenu
          x={menu.x}
          y={menu.y}
          item={item}
          onDismiss={() => setMenu(null)}
          returnFocusTo={menu.returnTo}
          onStartDigitization={(target) => setDigitizeItem(target)}
          onStartOmicsPreview={(target) => setOmicsItem(target)}
          {...(activeProjectId && typeof window.api?.pdf?.pages === 'function'
            ? {
                onStartTableExtraction: (target: PreviewItem) => setTableItem(target),
                onStartPdfExplore: (target: PreviewItem) => setExploreItem(target),
                onStartFigureReview: (target: PreviewItem) => setFigureReviewItem(target)
              }
            : {})}
          {...(activeProjectId && typeof window.api?.references?.importDoisFromPdf === 'function'
            ? { onStartReferenceImport: (target: PreviewItem) => setReferenceImportItem(target) }
            : {})}
        />
      ) : null}
      {digitizeItem && digitizeItem.type === 'file' ? (
        <div className="absolute inset-x-3 bottom-3 z-[80] max-h-[70%] overflow-y-auto rounded-lg bg-bg-000 shadow-card">
          <FigureDigitizePanel
            sourcePath={digitizeItem.path ?? digitizeItem.title}
            defaultFigureRef={digitizeItem.title}
            requiresPageEntry={/\.pdf$/i.test(digitizeItem.title)}
            onExport={async (csv) => {
              // Awaited so a refused clipboard reaches the panel instead of disappearing into a void.
              await copyText(csv)
            }}
            onClose={() => setDigitizeItem(null)}
          />
        </div>
      ) : null}
      {tableItem && tableItem.type === 'file' && activeProjectId ? (
        <div className="absolute inset-x-3 bottom-3 z-[80] max-h-[70%] overflow-y-auto rounded-lg bg-bg-000 shadow-card">
          <PdfTablePanel
            projectId={activeProjectId}
            sourcePath={tableItem.path ?? tableItem.title}
            sourceSessionId={tableItem.sessionId}
            onClose={() => setTableItem(null)}
          />
        </div>
      ) : null}
      {figureReviewItem && figureReviewItem.type === 'file' && activeProjectId ? (
        <div className="absolute inset-x-3 bottom-3 z-[80] max-h-[70%] overflow-y-auto rounded-lg bg-bg-000 shadow-card">
          <FigureReviewPanel
            projectId={activeProjectId}
            sourceName={figureReviewItem.path ?? figureReviewItem.title}
            onClose={() => setFigureReviewItem(null)}
          />
        </div>
      ) : null}
      {exploreItem && exploreItem.type === 'file' && activeProjectId ? (
        <div className="absolute inset-x-3 bottom-3 z-[80] max-h-[70%] overflow-y-auto rounded-lg bg-bg-000 shadow-card">
          <PdfExplorePanel
            projectId={activeProjectId}
            sourcePath={exploreItem.path ?? exploreItem.title}
            sourceSessionId={exploreItem.sessionId}
            onClose={() => setExploreItem(null)}
          />
        </div>
      ) : null}
      {referenceImportItem && referenceImportItem.type === 'file' && activeProjectId ? (
        <div className="absolute inset-x-3 bottom-3 z-[80] max-h-[70%] overflow-y-auto rounded-lg bg-bg-000 shadow-card">
          <ReferenceImportPanel
            projectId={activeProjectId}
            sourcePath={referenceImportItem.path ?? referenceImportItem.title}
            onClose={() => setReferenceImportItem(null)}
          />
        </div>
      ) : null}
      {omicsItem && omicsItem.type === 'file' ? (
        <div className="absolute inset-x-3 bottom-3 z-[80] max-h-[70%] overflow-y-auto rounded-lg bg-bg-000 shadow-card">
          <OmicsPreviewLauncher sourceName={omicsItem.title} onClose={() => setOmicsItem(null)} />
        </div>
      ) : null}
    </>
  )
}

// Tool tabs (files/notebook/reviewer) reuse the same panel/modal layout switch as file previews.
// The expanded state lives in the workbench store because the expand button is rendered by the
// tool content itself (ProjectFilesView), not by this chrome. Overlay/panel stay below z-[60] so
// workspace-level dialogs such as FilePreviewDialog stack above the modal.
// Rendered for every tool tab, active or not, so component state (e.g. the local file browser's
// current directory) survives switching to another tab and back. Inactive panels only get `hidden`;
// returning a different element from this map position would let React unmount the subtree.
const PreviewToolPanel = ({
  item,
  isActive
}: {
  item: PreviewToolItem | PreviewWebItem
  isActive: boolean
}): React.JSX.Element => {
  const isExpanded = usePreviewWorkbenchStore(
    (state) => state.expandedToolItemId === item.id && isActive
  )
  const setToolItemExpanded = usePreviewWorkbenchStore((state) => state.setToolItemExpanded)
  const surfaceRef = useRef<HTMLElement | null>(null)

  const closeExpanded = useCallback((): void => {
    setToolItemExpanded(null)
  }, [setToolItemExpanded])

  usePreviewModalSurface({
    isOpen: isExpanded,
    onClose: closeExpanded,
    surfaceRef,
    itemId: item.id
  })

  return (
    <>
      {isExpanded ? (
        <div
          aria-hidden="true"
          data-state="open"
          className={`${dialogOverlayClassName} z-[55] cursor-default`}
          onClick={closeExpanded}
        />
      ) : null}
      <section
        ref={surfaceRef}
        role={isExpanded ? 'dialog' : 'tabpanel'}
        aria-modal={isExpanded || undefined}
        aria-label={isExpanded ? item.title : undefined}
        id={isExpanded ? undefined : getPreviewPanelId(item.id)}
        aria-labelledby={isExpanded ? undefined : getPreviewTabId(item.id)}
        tabIndex={isExpanded ? -1 : 0}
        hidden={!isActive && !isExpanded}
        data-state={isExpanded ? 'open' : undefined}
        className={
          isExpanded
            ? dialogPanelClassName(
                'z-[56] flex h-[90vh] w-[90vw] max-w-none min-h-0 flex-col overflow-hidden overscroll-contain p-0'
              )
            : item.type === 'web'
              ? 'h-full min-h-0 w-full overflow-hidden'
              : 'h-full min-h-0 w-full overflow-y-auto'
        }
      >
        <PreviewActiveContent item={item} isActive={isActive} />
      </section>
    </>
  )
}

// Shared workbench surface. Desktop wraps it in a resizable panel; mobile presents the exact same
// tabs and active content inside a bottom sheet.
const PreviewPanelSurface = ({ className }: PreviewPanelSurfaceProps): React.JSX.Element => {
  const items = usePreviewWorkbenchStore((state) => state.items)
  const activeItemId = usePreviewWorkbenchStore((state) => state.activeItemId)
  const panelState = usePreviewWorkbenchStore((state) => state.panelState)
  const activateItem = usePreviewWorkbenchStore((state) => state.activateItem)
  const removeItem = usePreviewWorkbenchStore((state) => state.removeItem)
  const activeItem = items.find((item) => item.id === activeItemId)
  // Remount replaced files and unmount collapsed content so renderer-owned resources are released.
  const activeContentKey =
    activeItem?.type === 'file'
      ? JSON.stringify([
          activeItem.id,
          activeItem.source ?? 'artifact',
          activeItem.path,
          activeItem.mimeType ?? null,
          activeItem.size ?? null,
          activeItem.mtimeMs ?? null
        ])
      : (activeItem?.id ?? 'empty')

  return (
    <aside
      id="right-panel"
      className={cn(
        'relative flex h-full w-full flex-col overflow-hidden bg-bg-10 py-[10px]',
        className
      )}
    >
      {items.length > 0 ? (
        <div
          data-testid="preview-panel-top-bar"
          // pr reserves the workspace top-controls cluster (preview + side-chat toggles: 28 + 4 + 28 px,
          // plus the cluster's 8 px inset inside the workspace box). The panel group bleeds 10 px past
          // that box (`-mr-[10px]`), so measured from this bar's own right edge the cluster can reach
          // 10 + 8 + 60 = 78 px in → 5.25rem (84 px) leaves 6 px of clearance. `pr-14` (56 px) let the
          // last tab's close button slide under the side-chat toggle when many tabs were open.
          className="flex min-w-0 w-full shrink-0 items-start pl-2 pr-[5.25rem]"
        >
          <PreviewTabBar
            tabs={items}
            activeItemId={activeItemId}
            onActivate={activateItem}
            onClose={removeItem}
          />
        </div>
      ) : null}
      <div className={cn('min-h-0 flex-1', activeItem?.type === 'file' && 'pl-2 pr-1')}>
        {!activeItem ? <PreviewActiveContent key={activeContentKey} item={activeItem} /> : null}
        {items.map((item) => {
          const isActivePanel = item.id === activeItemId && panelState === 'open'
          // Tool and web panels render at this map position whether active or not, so React keeps
          // the subtree mounted across tab switches (a web iframe keeps its scroll position and
          // does not refetch on tab switches). File panels re-create on activation anyway
          // (contentKey encodes path+mtime), so an inactive one collapses to an empty region.
          if (item.type === 'tool' || item.type === 'web') {
            return <PreviewToolPanel key={item.id} item={item} isActive={isActivePanel} />
          }

          return isActivePanel ? (
            <PreviewFilePanel
              key={item.id}
              item={item}
              contentKey={activeContentKey}
              onClose={removeItem}
            />
          ) : (
            <section
              key={item.id}
              role="tabpanel"
              id={getPreviewPanelId(item.id)}
              aria-labelledby={getPreviewTabId(item.id)}
              hidden
            />
          )
        })}
      </div>
    </aside>
  )
}

// Desktop right-side workbench: a tab strip over every previewed file, plus active content.
const PreviewPanel = ({
  panelRef,
  defaultSize,
  minSize,
  onResize
}: PreviewPanelProps): React.JSX.Element => {
  const handleResize = (
    panelSize: PanelSize,
    _panelId: string | number | undefined,
    previousPanelSize: PanelSize | undefined
  ): void => {
    onResize(panelSize, previousPanelSize)
  }

  return (
    <ResizablePanel
      id="right-panel-resizable"
      // The parent drives expand/collapse in response to store open requests and header toggles.
      panelRef={panelRef}
      defaultSize={defaultSize}
      minSize={minSize}
      collapsible
      collapsedSize="0%"
      onResize={handleResize}
    >
      <PreviewPanelSurface />
    </ResizablePanel>
  )
}

export { PreviewPanel }
export { PreviewPanelSurface }
