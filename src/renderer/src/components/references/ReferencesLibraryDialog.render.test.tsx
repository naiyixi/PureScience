// @vitest-environment jsdom
// Render + interaction tests for the reference library's collection lifecycle: a collection could be
// created and filled, but never emptied or deleted from the UI. These pin the two controls that close
// the loop, and the empty state a selected-but-empty collection gets instead of the generic one.
//
// The PDF picker's labels are pinned the same way: every one of them is read back through t(), so a
// hardcoded Chinese string (the state this area shipped in) renders the key or Chinese text and fails
// the assertion instead of reaching a non-Chinese interface.

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/i18n', () => ({
  useLanguage: () => {
    const labels: Record<string, string> = {
      'references.title': 'References',
      'references.close': 'Close',
      'references.allItems': 'All items ({n})',
      'references.empty': 'Import via an identifier above, or add your first reference manually.',
      'references.collectionNewPlaceholder': 'New collection…',
      'references.collectionDeleteLabel': 'Delete collection {name}',
      'references.collectionDeleteConfirm': 'Delete “{name}”? Its references stay in the library.',
      'references.collectionDeleted': 'Collection “{name}” deleted',
      'references.collectionRemoveShort': 'Remove',
      'references.collectionRemoveItem': 'Remove from {name}',
      'references.removedFromCollection': 'Removed from “{name}”',
      'references.collectionEmpty': 'No references in this collection yet.',
      'references.collectionEmptyHint':
        'Open All items and use the collection menu on a reference to put it here.',
      'references.removeReference': 'Remove reference',
      'references.pdfImport.open': 'Import PDFs',
      'references.pdfImport.titleAttach': 'Choose the PDF to attach to this record',
      'references.pdfImport.titleBatch': 'Import from project PDFs (selected {n})',
      'references.pdfImport.stop': 'Stop',
      'references.pdfImport.empty': 'No PDF files in this project.',
      'references.pdfImport.selectPage': 'Select every row on this page',
      'references.pdfImport.deselectPage': 'Clear this page',
      'references.pdfImport.pageSummary': 'This page: {page} file(s) · {selected} selected',
      'references.pdfImport.attachSelected': 'Attach to this record ({n})',
      'references.pdfImport.asNewRecords': 'Import as new records ({n})',
      'references.pdfImport.summary': 'Imported {imported} PDF file(s).',
      'references.pdfImport.summaryWithFailures':
        'Imported {imported} PDF file(s), {failed} failed.',
      'references.pdfImport.summaryStopped': 'Stopped · imported {imported} PDF file(s).',
      'references.pdfImport.summaryStoppedWithFailures':
        'Stopped · imported {imported} PDF file(s), {failed} failed.',
      'references.attachPdf': 'Attach PDF',
      'references.notes': 'Notes',
      'references.notesPlaceholder': 'Notes for this record',
      'references.notesSave': 'Save notes',
      'references.attachmentCurrent': 'current',
      'references.attachmentReplacedOn': 'replaced {date}',
      'references.attachmentAttachedOn': 'attached {date}',
      'references.addedToCollection': 'Added to collection.',
      'common.delete': 'Delete',
      'common.cancel': 'Cancel',
      'references.exportFormat': 'File format',
      'references.formatStyle': 'Journal style',
      'references.exportAs': 'Export as {format}',
      'references.markCited': 'Mark as cited',
      'references.unmarkCited': 'Remove citation mark',
      'references.citedBadge': 'Cited',
      'references.citedNotice': 'Marked “{title}” as cited.',
      'references.uncitedNotice': 'Citation mark removed from “{title}”.',
      'references.integrity.check': 'Check retractions/corrections',
      'references.integrity.checking': 'Checking, one DOI at a time…',
      'references.integrity.summary':
        '{checked}/{total} records checked · {gaps} verdicts still unknown · {retracted} retracted',
      'references.integrity.unknown': 'Integrity verdicts unreadable',
      'references.integrity.costNote': 'Walks Crossref one DOI at a time (no API key)',
      'references.integrity.checkDone':
        'Checked {checked}: {retracted} retracted, {unavailable} could not reach the registry.',
      'references.integrity.retractedBadge': 'Retracted',
      'references.import.button': 'Import references (Zotero JSON / RIS)',
      'references.import.notAnExport':
        'This file is neither a Zotero JSON export nor RIS — the RIS export from CNKI, Wanfang, VIP, NoteExpress or EndNote imports as it is.',
      'references.zotero.import': 'Import from Zotero',
      'references.zotero.notAnExport': 'That file is not a Zotero JSON export.',
      'references.zotero.nothingToImport': 'Nothing to import: {skipped} refused.',
      'references.zotero.imported': 'Imported {imported} records · {skipped} refused.',
      'references.search.label': 'Search the library',
      'references.search.placeholder': 'Title, author, journal, DOI, year, abstract',
      'references.search.clear': 'Clear search',
      'references.search.count': '{shown} of {total} records match',
      'references.search.noMatches':
        'No record matches “{query}” in title, author, journal, DOI, year or abstract.',
      'references.search.matchedIn': 'matched in {fields}',
      'references.search.field.title': 'title',
      'references.search.field.authors': 'author',
      'references.search.field.venue': 'journal',
      'references.search.field.doi': 'DOI',
      'references.search.field.year': 'year',
      'references.search.field.abstract': 'abstract',
      'references.reading.filterLabel': 'Reading state',
      'references.reading.all': 'Any reading state',
      'references.reading.unread': 'Unread',
      'references.reading.reading': 'Reading',
      'references.reading.read': 'Read',
      'references.reading.citedNotRead': 'Cited but not read: {count}',
      'references.reading.statusSaved': 'Marked as “{status}”',
      'references.citation.discover': 'Discover citations',
      'references.citation.discovering': 'Searching…',
      'references.citation.panelTitle': 'Citation network: {title}',
      'references.citation.referencesHeading': 'Works this record cites',
      'references.citation.citationsHeading': 'Works citing this record',
      'references.citation.empty': 'No hits (the index answered)',
      'references.citation.unavailable': 'Not available: {reason}',
      'references.citation.examined':
        'Read {examined} of {total} · {chinese} with a Chinese-source signal',
      'references.citation.incomplete': 'Partial read',
      'references.citation.close': 'Close the citation panel',
      'references.citation.costNote': 'Bounded to the first 50 per direction',
      'references.citation.reason.fromReferences': "From this record's reference list",
      'references.citation.reason.citedByOthers': 'Another work cites this one',
      'references.citation.reason.chineseTitle': 'Chinese title',
      'references.citation.reason.chineseDoiPrefix': 'DOI from a Chinese publisher',
      'references.citation.reason.chineseJournal': 'Journal language is Chinese',
      'references.citation.reason.noChineseSignal': 'No Chinese-source signal'
    }

    return {
      t: (key: string, vars?: Record<string, string | number>): string => {
        const template = labels[key] ?? key
        if (!vars) return template

        return Object.entries(vars).reduce(
          (text, [name, value]) => text.replace(`{${name}}`, String(value)),
          template
        )
      }
    }
  }
}))

const { ReferencesLibraryDialog } = await import('./ReferencesLibraryDialog')
import type { Reference, ReferenceCollection } from '../../../../shared/references'

const collection: ReferenceCollection = {
  id: 'collection-1',
  projectId: 'project-1',
  name: 'Variant screens',
  description: undefined,
  createdAt: 1,
  updatedAt: 1
}

const emptyCollection: ReferenceCollection = {
  ...collection,
  id: 'collection-2',
  name: 'Empty one'
}

const reference: Reference = {
  id: 'reference-1',
  projectId: 'project-1',
  title: 'A screen for variants',
  authors: [{ name: 'A. Author' }],
  venue: 'Journal',
  year: 2026,
  doi: undefined,
  pmid: undefined,
  pmcid: undefined,
  arxivId: undefined,
  url: undefined,
  abstractSnippet: undefined,
  sourceConnector: 'manual',
  sourceRecordId: undefined,
  citationKey: 'Author2026',
  provenance: undefined,
  pdfManagedFileId: undefined,
  notes: undefined,
  collectionIds: ['collection-1'],
  createdAt: 1,
  updatedAt: 1
}

describe('ReferencesLibraryDialog collections', () => {
  let container: HTMLDivElement
  let root: Root
  // The PDF-picker channels are held as local mocks so a test can re-point them (an empty project, a
  // candidate list) and read back exactly what the picker asked the backend to do.
  let listFiles: ReturnType<typeof vi.fn>
  let addReference: ReturnType<typeof vi.fn>
  let attachPdf: ReturnType<typeof vi.fn>
  let setNotes: ReturnType<typeof vi.fn>
  let readIntegritySummary: ReturnType<typeof vi.fn>
  let checkIntegrity: ReturnType<typeof vi.fn>
  let setReadingStatus: ReturnType<typeof vi.fn>
  let discoverCitations: ReturnType<typeof vi.fn>
  let expandCitationNode: ReturnType<typeof vi.fn>

  const findButton = (name: string | RegExp): HTMLButtonElement => {
    // Radix renders the dialog into a portal on document.body, not into the container div.
    const buttons = Array.from(document.querySelectorAll('button'))
    const match = buttons.find((button) => {
      const label = `${button.textContent ?? ''} ${button.getAttribute('aria-label') ?? ''} ${
        button.getAttribute('title') ?? ''
      }`
      return typeof name === 'string' ? label.includes(name) : name.test(label)
    })
    if (!match) throw new Error(`no button matching ${String(name)}`)

    return match
  }

  // The trash button's accessible name contains "Delete", so the confirmation's own button is found
  // by exact text instead.
  const findExactButton = (label: string): HTMLButtonElement => {
    const match = Array.from(document.querySelectorAll('button')).find(
      (button) => (button.textContent ?? '').trim() === label
    )
    if (!match) throw new Error(`no button whose text is exactly ${label}`)

    return match
  }

  const flush = async (): Promise<void> => {
    await act(async () => {
      await Promise.resolve()
    })
  }

  const render = async (): Promise<void> => {
    await act(async () => {
      root.render(<ReferencesLibraryDialog open projectId="project-1" onClose={() => {}} />)
    })
    await flush()
    await flush()
  }

  // Clicks the first button whose visible text matches exactly (the row's controls are text buttons).
  const clickButtonByText = (text: string): void => {
    const button = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
      (candidate) => candidate.textContent?.trim() === text
    )
    act(() => button?.click())
  }

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    listFiles = vi.fn().mockResolvedValue({
      items: [{ id: 'file-1', name: 'table-evidence.pdf', mimeType: 'application/pdf' }],
      nextCursor: undefined
    })
    addReference = vi.fn().mockResolvedValue({
      status: 'created',
      reference: { id: 'reference-2', title: 'table evidence' },
      duplicateOf: []
    })
    attachPdf = vi.fn().mockResolvedValue(undefined)
    setNotes = vi.fn().mockResolvedValue(reference)
    // Stored verdicts are read on open; the check is only ever reached through the button.
    readIntegritySummary = vi.fn().mockResolvedValue({
      retracted: [],
      gaps: [],
      checked: 0,
      total: 0
    })
    checkIntegrity = vi.fn().mockResolvedValue({
      checked: 0,
      unavailable: 0,
      retracted: 0,
      gaps: []
    })
    setReadingStatus = vi.fn(async (id: string, status: 'unread' | 'reading' | 'read') => ({
      ...reference,
      id,
      readingStatus: status,
      readingStatusUpdatedAt: 1
    }))
    // B2: the two directions answer independently, so the stub is keyed by the direction argument.
    // P12: expanding from a surfaced node. Same answer shape as the walk, keyed by direction.
    expandCitationNode = vi.fn(
      async (_projectId: string, openAlexId: string, direction: 'references' | 'citations') => ({
        status: 'found' as const,
        direction,
        referenceId: `openalex:${openAlexId}`,
        doi: '10.3760/cma.j.issn.0376-2491.2019.01.001',
        total: 12,
        examined: 1,
        candidates: [
          {
            openAlexId: 'W300',
            doi: '10.3969/j.issn.1000-0000.2020.01.001',
            title: 'Work surfaced from the re-centred node',
            year: 2020,
            chineseSignals: ['doi-prefix'],
            sourceUrl: 'https://openalex.org/W300'
          }
        ],
        chineseCount: 1,
        sourceUrl: '',
        checkedAt: '2026-12-04T00:00:00.000Z',
        incomplete: false
      })
    )
    discoverCitations = vi.fn(
      async (_projectId: string, referenceId: string, direction: 'references' | 'citations') => ({
        status: 'found' as const,
        direction,
        referenceId,
        doi: '10.3760/cma.j.issn.0254-6450.2020.02.003',
        total: 40,
        examined: 2,
        candidates: [
          {
            openAlexId: direction === 'references' ? 'W100' : 'W200',
            doi: '10.3760/cma.j.issn.0376-2491.2019.01.001',
            title: direction === 'references' ? 'Earlier trial' : 'Later systematic review',
            year: 2021,
            language: 'zh',
            chineseSignals: ['doi-prefix'],
            sourceUrl: `https://openalex.org/${direction === 'references' ? 'W100' : 'W200'}`
          }
        ],
        chineseCount: 1,
        sourceUrl: '',
        checkedAt: '2026-10-29T00:00:00.000Z',
        incomplete: false
      })
    )
    window.api = {
      references: {
        list: vi.fn().mockResolvedValue([reference]),
        listCollections: vi.fn().mockResolvedValue([collection, emptyCollection]),
        listCitationStyles: vi.fn().mockResolvedValue([]),
        createCollection: vi.fn().mockResolvedValue({ id: 'collection-3' }),
        deleteCollection: vi.fn().mockResolvedValue(undefined),
        addToCollection: vi.fn().mockResolvedValue(undefined),
        removeFromCollection: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
        add: addReference,
        attachPdf,
        setNotes,
        readIntegritySummary,
        checkIntegrity,
        setReadingStatus,
        discoverCitations,
        expandCitationNode
      },
      projectFiles: { listFiles }
    } as unknown as typeof window.api
  })

  // IC25: the attachment history the repository already sends with the list. Its semantics decide the shape —
  // `pdfVersions` holds the versions a later attachment displaced (the current one is on the record itself,
  // named by the chip), so one replacement is enough to have something to show.
  it('shows the attachment history once a PDF has been replaced (IC25)', async () => {
    vi.mocked(window.api.references.list).mockResolvedValue([
      {
        ...reference,
        pdfManagedFileId: 'managed-new',
        pdfVersions: [
          {
            id: 'version-1',
            managedFileId: 'managed-old',
            contentHash: 'aaaaaaaa11',
            attachedAt: Date.UTC(2026, 8, 1),
            replacedAt: Date.UTC(2026, 9, 5)
          }
        ]
      }
    ] as never)

    await render()

    const history = document.querySelector('[data-testid="reference-attachment-history"]')
    expect(history).not.toBeNull()
    const text = history?.textContent ?? ''
    // The displaced version: when it was replaced, when it had been attached, and its own hash prefix.
    expect(text).toContain('replaced 2026-10-05')
    expect(text).toContain('attached 2026-09-01')
    expect(text).toContain('aaaaaaaa')
    // The current attachment is named on the chip instead (the newest version is not in this list).
    expect(document.body.textContent).toContain('current')
  })

  it('stays quiet for a record that never had a PDF replaced (IC25)', async () => {
    vi.mocked(window.api.references.list).mockResolvedValue([
      { ...reference, pdfManagedFileId: 'managed-only' }
    ] as never)

    await render()

    expect(document.querySelector('[data-testid="reference-attachment-history"]')).toBeNull()
  })

  // IC26: the record's own notes. The column, the create path and the list projection all existed; what was
  // missing was any way to change them, so these pin the write and the "cancel changes nothing" case.
  it('edits a record’s notes and writes them through the reference channel (IC26)', async () => {
    await render()

    clickButtonByText('Notes')
    const field = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')
    expect(field).not.toBeNull()

    act(() => {
      if (field) {
        // React tracks the DOM value and dedupes a plain assignment, so the native setter is what makes the
        // change event observable (the same trick the composer tests use).
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
        setter?.call(field, 'Follow up on the supplement')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await act(async () => {
      clickButtonByText('Save notes')
    })

    expect(setNotes).toHaveBeenCalledWith('reference-1', 'Follow up on the supplement')
  })

  it('leaves the notes alone when the editor is cancelled (IC26)', async () => {
    await render()

    clickButtonByText('Notes')
    expect(document.body.querySelector('textarea[aria-label="Notes"]')).not.toBeNull()

    await act(async () => {
      clickButtonByText('Cancel')
    })

    expect(setNotes).not.toHaveBeenCalled()
    expect(document.body.querySelector('textarea[aria-label="Notes"]')).toBeNull()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.removeAttribute('style')
  })

  it('asks once before deleting a collection and says the references survive', async () => {
    await render()

    act(() => findButton('Delete collection Variant screens').click())
    expect(document.body.textContent).toContain(
      'Delete “Variant screens”? Its references stay in the library.'
    )
    expect(window.api.references.deleteCollection).not.toHaveBeenCalled()

    await act(async () => {
      findExactButton('Delete').click()
      await Promise.resolve()
    })
    await flush()

    expect(window.api.references.deleteCollection).toHaveBeenCalledWith('collection-1')
    expect(document.body.textContent).toContain('Collection “Variant screens” deleted')
  })

  it('keeps the collection when the confirmation is declined', async () => {
    await render()

    act(() => findButton('Delete collection Variant screens').click())
    await act(async () => {
      findExactButton('Cancel').click()
      await Promise.resolve()
    })

    expect(window.api.references.deleteCollection).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('Delete “Variant screens”?')
  })

  it('removes a reference from the open collection with the pairing the backend expects', async () => {
    await render()

    await act(async () => {
      findButton('Variant screens').click()
      await Promise.resolve()
    })
    await flush()
    // The row only offers this while a collection is open — in All items there is nothing to remove.
    expect(document.querySelector('[title="Remove from Variant screens"]')).not.toBeNull()

    await act(async () => {
      findButton('Remove from Variant screens').click()
      await Promise.resolve()
    })
    await flush()

    expect(window.api.references.removeFromCollection).toHaveBeenCalledWith(
      'collection-1',
      'reference-1'
    )
    expect(document.body.textContent).toContain('Removed from “Variant screens”')
  })

  it('gives a selected empty collection its own empty state, not the library-wide one', async () => {
    await render()

    await act(async () => {
      findButton('Empty one').click()
      await Promise.resolve()
    })
    await flush()

    expect(document.body.textContent).toContain('No references in this collection yet.')
    expect(document.body.textContent).toContain(
      'Open All items and use the collection menu on a reference to put it here.'
    )
    expect(document.body.textContent).not.toContain('Import via an identifier above')
  })

  it('imports a project PDF through the picker, asking the file index one allowed page', async () => {
    await render()

    act(() => findButton('Import PDFs').click())
    await flush()

    // The picker names itself and the selection count through t(), lists the project's PDF, and asks
    // the file index for a page it will accept (a larger limit is rejected outright, which is how this
    // button used to report an empty project).
    expect(document.body.textContent).toContain('Import from project PDFs (selected 0)')
    expect(document.body.textContent).toContain('table-evidence.pdf')
    expect(listFiles).toHaveBeenCalledWith({
      projectId: 'project-1',
      collection: { kind: 'all' },
      limit: 100
    })

    const checkbox = document.querySelector<HTMLInputElement>('label input[type="checkbox"]')
    expect(checkbox).not.toBeNull()
    await act(async () => {
      checkbox?.click()
    })
    await flush()
    expect(document.body.textContent).toContain('Import as new records (1)')

    await act(async () => {
      findButton('Import as new records (1)').click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    // The record is titled from the file name, and the file is attached to that very record.
    expect(addReference).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'project-1', title: 'table evidence' })
    )
    expect(attachPdf).toHaveBeenCalledWith('reference-2', 'file-1')
    expect(document.body.textContent).toContain('Imported 1 PDF file(s).')
  })

  it('says an empty project has no PDFs in the interface language, and closes on Cancel', async () => {
    listFiles.mockResolvedValue({ items: [], nextCursor: undefined })
    await render()

    act(() => findButton('Import PDFs').click())
    await flush()

    expect(document.body.textContent).toContain('No PDF files in this project.')
    // Not one of this area's former hardcoded strings survives anywhere in the dialog. (Citation style
    // names are the shared catalogue's own labels, chosen by interface language — backend data, not UI
    // copy — so they stay out of this list.) Each of these used to be written
    // into the JSX and reached every non-Chinese interface verbatim.
    for (const former of [
      '项目内没有 PDF 文件。',
      '选择要挂到该条目的 PDF',
      '从项目 PDF 批量入册',
      '入册为新记录',
      '挂到该条目',
      'PDF 入册',
      '已导入',
      '已停止',
      '停止'
    ]) {
      expect(document.body.textContent).not.toContain(former)
    }

    act(() => findExactButton('Cancel').click())
    await flush()
    expect(document.body.textContent).not.toContain('No PDF files in this project.')
  })

  it('attaches the picked PDF to the record whose own button opened the picker', async () => {
    await render()

    act(() => findButton('Attach PDF').click())
    await flush()
    expect(document.body.textContent).toContain('Choose the PDF to attach to this record')
    expect(document.body.textContent).toContain('table-evidence.pdf')
    expect(listFiles).toHaveBeenCalledTimes(1)

    const checkbox = document.querySelector<HTMLInputElement>('label input[type="checkbox"]')
    await act(async () => {
      checkbox?.click()
    })
    await flush()
    expect(document.body.textContent).toContain('Attach to this record (1)')

    await act(async () => {
      findButton('Attach to this record (1)').click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    // The row that asked for the picker is the row that gets the file.
    expect(attachPdf).toHaveBeenCalledWith('reference-1', 'file-1')
    expect(addReference).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Added to collection.')
  })

  it('selects every row on the page, clears only that page, and states the page it is acting on', async () => {
    listFiles.mockResolvedValue({
      items: [
        { id: 'file-1', name: 'table-evidence.pdf', mimeType: 'application/pdf' },
        { id: 'file-2', name: 'figure-legend.pdf', mimeType: 'application/pdf' }
      ],
      nextCursor: undefined
    })
    await render()

    act(() => findButton('Import PDFs').click())
    await flush()

    // Nothing chosen yet: of the pair, only the selecting side has work to do.
    expect(findExactButton('Clear this page').disabled).toBe(true)
    expect(findExactButton('Select every row on this page').disabled).toBe(false)

    await act(async () => {
      findExactButton('Select every row on this page').click()
    })
    await flush()

    // The selection equals the page, and the scope it was taken from is stated on the same line.
    expect(document.body.textContent).toContain('This page: 2 file(s) · 2 selected')
    expect(document.body.textContent).toContain('Import as new records (2)')
    expect(findExactButton('Select every row on this page').disabled).toBe(true)

    await act(async () => {
      findExactButton('Clear this page').click()
    })
    await flush()
    expect(document.body.textContent).toContain('Import from project PDFs (selected 0)')
    // With nothing selected there is no scope line to read, and no leftover claim about one.
    expect(document.body.textContent).not.toContain('This page: 2 file(s)')
  })

  it('starts the selection over when the picker reopens, so no chosen row can be off-screen', async () => {
    // Opening the picker resets the selection and the candidates are loaded once per open, which is what
    // makes the page pair honest: a selection can never hold a row the list is not showing, and the scope
    // line always describes the list actually on screen rather than an earlier one.
    listFiles.mockResolvedValueOnce({
      items: [
        { id: 'file-1', name: 'table-evidence.pdf', mimeType: 'application/pdf' },
        { id: 'file-2', name: 'figure-legend.pdf', mimeType: 'application/pdf' }
      ],
      nextCursor: undefined
    })
    listFiles.mockResolvedValue({
      items: [{ id: 'file-1', name: 'table-evidence.pdf', mimeType: 'application/pdf' }],
      nextCursor: undefined
    })
    await render()

    act(() => findButton('Import PDFs').click())
    await flush()
    await act(async () => {
      findExactButton('Select every row on this page').click()
    })
    await flush()
    expect(document.body.textContent).toContain('This page: 2 file(s) · 2 selected')

    // Close and reopen: the file index now lists one file, and the two-row selection is gone with the view.
    act(() => findExactButton('Cancel').click())
    await flush()
    act(() => findButton('Import PDFs').click())
    await flush()
    expect(document.body.textContent).toContain('Import as new records (0)')
    expect(document.body.textContent).not.toContain('This page: 2 file(s)')

    // Selecting the page now means the one row that is on it.
    await act(async () => {
      findExactButton('Select every row on this page').click()
    })
    await flush()
    expect(document.body.textContent).toContain('This page: 1 file(s) · 1 selected')
    expect(document.body.textContent).toContain('Import as new records (1)')
  })
  it('offers neither page action when the project has no PDFs', async () => {
    listFiles.mockResolvedValue({ items: [], nextCursor: undefined })
    await render()

    act(() => findButton('Import PDFs').click())
    await flush()

    expect(findExactButton('Select every row on this page').disabled).toBe(true)
    expect(findExactButton('Clear this page').disabled).toBe(true)
  })

  // v2.6.0 A2: the library exports BibTeX/RIS through the same control the style export already
  // uses, and what leaves is an entry a reference manager can read — not a renamed journal list.
  it('exports the selection as BibTeX through the format control (A2)', async () => {
    await render()
    const select = document.body.querySelector<HTMLSelectElement>(
      'select[aria-label="File format"]'
    )
    expect(select).not.toBeNull()
    expect(Array.from(select?.options ?? []).map((option) => option.value)).toEqual([
      'style',
      'bibtex',
      'ris'
    ])

    const captured: Blob[] = []
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    URL.createObjectURL = ((blob: Blob): string => {
      captured.push(blob)
      return 'blob:test'
    }) as typeof URL.createObjectURL
    URL.revokeObjectURL = ((): void => undefined) as typeof URL.revokeObjectURL
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)
    try {
      await act(async () => {
        if (select) {
          select.value = 'bibtex'
          select.dispatchEvent(new Event('change', { bubbles: true }))
        }
      })
      await flush()
      expect(findButton('Export as BibTeX')).toBeTruthy()
      await act(async () => {
        findButton('Export as BibTeX').click()
      })
      await flush()
      const text = captured[0] ? await captured[0].text() : ''
      expect(text).toContain('@article{')
      expect(text).toContain('title = {A screen for variants}')
    } finally {
      clickSpy.mockRestore()
      URL.createObjectURL = originalCreate
      URL.revokeObjectURL = originalRevoke
    }
  })

  // v2.6.0 A2: the citation mark goes through the record's own update path and the row shows what
  // came back — this reads the store call and the re-read state, not just that a button took a click.
  it('records a citation mark and shows the re-read state (A2)', async () => {
    const markCited = vi
      .fn()
      .mockResolvedValue({ ...reference, citedAt: 1710000000000, citedSessionId: undefined })
    window.api.references.markCited = markCited as unknown as typeof window.api.references.markCited
    await render()

    act(() => findButton('Mark as cited').click())
    await flush()

    expect(markCited).toHaveBeenCalledWith('reference-1')
    expect(document.body.textContent).toContain('as cited')
    expect(findButton('Cited')).toBeTruthy()
  })

  // Citation integrity (B1): the module, the command and the export gate all existed — what was missing was
  // any way for a reader to make their references carry a verdict. These pin the three things that makes
  // real: the stored summary is read on open, the check runs only when clicked, and a retracted record is
  // named in the list itself.
  it('reads the stored verdicts when the library opens, without checking anything (B1)', async () => {
    readIntegritySummary.mockResolvedValue({
      retracted: [],
      gaps: [
        {
          referenceId: 'reference-1',
          citationKey: 'Author2026',
          doi: '10.1/x',
          reason: 'never-checked'
        }
      ],
      checked: 0,
      total: 1
    })

    await render()

    expect(readIntegritySummary).toHaveBeenCalledWith('project-1')
    expect(checkIntegrity).not.toHaveBeenCalled()
    const text = document.body.textContent ?? ''
    expect(text).toContain('0/1 records checked')
    expect(text).toContain('1 verdicts still unknown')
  })

  it('runs the check only from its own button and states what it reached (B1)', async () => {
    checkIntegrity.mockResolvedValue({
      checked: 3,
      unavailable: 1,
      retracted: 1,
      gaps: []
    })
    readIntegritySummary
      .mockResolvedValueOnce({ retracted: [], gaps: [], checked: 0, total: 3 })
      .mockResolvedValueOnce({
        retracted: [
          {
            referenceId: 'reference-1',
            citationKey: 'Author2026',
            doi: '10.1/retracted',
            checkedAt: '2026-10-28T00:00:00.000Z',
            noticeUrls: ['https://doi.org/10.1/notice']
          }
        ],
        gaps: [],
        checked: 3,
        total: 3
      })

    await render()
    expect(checkIntegrity).not.toHaveBeenCalled()

    act(() => findButton('Check retractions/corrections').click())
    await flush()
    await flush()

    expect(checkIntegrity).toHaveBeenCalledWith('project-1')
    const text = document.body.textContent ?? ''
    expect(text).toContain('Checked 3: 1 retracted, 1 could not reach the registry')
    // The re-read summary is what the toolbar and the badge then speak from.
    expect(text).toContain('3/3 records checked')
    expect(document.querySelector('[data-testid="reference-retracted-badge"]')).not.toBeNull()
  })

  it('names a retracted record in the list and leaves a clean one unmarked (B1)', async () => {
    readIntegritySummary.mockResolvedValue({
      retracted: [
        {
          referenceId: 'reference-2',
          citationKey: 'Other2025',
          doi: '10.1/retracted',
          checkedAt: '2026-10-28T00:00:00.000Z',
          noticeUrls: ['https://doi.org/10.1/notice']
        }
      ],
      gaps: [],
      checked: 2,
      total: 2
    })
    vi.mocked(window.api.references.list).mockResolvedValue([
      reference,
      { ...reference, id: 'reference-2', title: 'A retracted trial', citationKey: 'Other2025' }
    ] as never)

    await render()

    const badges = Array.from(
      document.querySelectorAll('[data-testid="reference-retracted-badge"]')
    )
    expect(badges).toHaveLength(1)
    // The badge belongs to the retracted row, not to whichever row happens to be first.
    expect(badges[0].closest('li')?.textContent ?? '').toContain('A retracted trial')
  })

  // B3: the reading queue. The write goes through the record's own channel, the row shows what came back,
  // the filter narrows on the same reading, and the callout names records the manuscript cites but nobody
  // has read — including the ones someone is halfway through.
  const rowOf = (text: string): HTMLElement => {
    const row = Array.from(document.querySelectorAll('li')).find((candidate) =>
      (candidate.textContent ?? '').includes(text)
    )
    if (!row) throw new Error(`no row containing ${text}`)
    return row as HTMLElement
  }

  const setRowStatus = async (text: string, status: string): Promise<void> => {
    const select = rowOf(text).querySelector<HTMLSelectElement>(
      '[data-testid="reference-reading-status"]'
    )
    if (!select) throw new Error('no reading control in that row')
    await act(async () => {
      select.value = status
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()
    await flush()
  }

  it('marks a record and shows what the write returned (B3)', async () => {
    await render()
    // Nothing stored reads as unread — the control must not invent a state.
    const before = rowOf('A screen for variants').querySelector<HTMLSelectElement>(
      '[data-testid="reference-reading-status"]'
    )
    expect(before?.value).toBe('unread')

    await setRowStatus('A screen for variants', 'read')

    expect(setReadingStatus).toHaveBeenCalledWith('reference-1', 'read')
    expect(document.body.textContent ?? '').toContain('Marked as “Read”')
    const after = rowOf('A screen for variants').querySelector<HTMLSelectElement>(
      '[data-testid="reference-reading-status"]'
    )
    expect(after?.value).toBe('read')
  })

  it('filters the library on the reading state (B3)', async () => {
    vi.mocked(window.api.references.list).mockResolvedValue([
      { ...reference, id: 'r-unread', title: 'Never opened', readingStatus: 'unread' },
      { ...reference, id: 'r-read', title: 'Already read', readingStatus: 'read' }
    ] as never)
    await render()

    const filter = document.querySelector<HTMLSelectElement>('select[aria-label="Reading state"]')
    expect(filter).not.toBeNull()
    await act(async () => {
      filter!.value = 'read'
      filter!.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()

    expect(document.body.textContent ?? '').toContain('Already read')
    expect(document.body.textContent ?? '').not.toContain('Never opened')
  })

  it('names cited-but-unread records and turns the filter onto them (B3)', async () => {
    vi.mocked(window.api.references.list).mockResolvedValue([
      { ...reference, id: 'r-cited', title: 'Cited and unread', citedAt: 1710000000000 },
      {
        ...reference,
        id: 'r-reading',
        title: 'Cited and halfway',
        citedAt: 1710000000001,
        readingStatus: 'reading'
      },
      {
        ...reference,
        id: 'r-done',
        title: 'Cited and read',
        citedAt: 1710000000002,
        readingStatus: 'read'
      }
    ] as never)
    await render()

    const callout = document.querySelector('[data-testid="cited-not-read-callout"]')
    expect(callout).not.toBeNull()
    // `reading` counts: halfway is not read.
    expect(callout?.textContent ?? '').toContain('Cited but not read: 2')

    await act(async () => {
      ;(callout as HTMLElement).click()
      await Promise.resolve()
    })
    await flush()

    const shown = Array.from(document.querySelectorAll('li')).map((li) => li.textContent ?? '')
    expect(shown.some((text) => text.includes('Cited and unread'))).toBe(true)
    expect(shown.some((text) => text.includes('Cited and halfway'))).toBe(true)
    expect(shown.some((text) => text.includes('Cited and read'))).toBe(false)
  })

  it('walks both citation directions from one row and prints a reason for every hit (B2)', async () => {
    await render()

    const trigger = document.querySelector<HTMLButtonElement>(
      '[data-testid="reference-discover-citations"]'
    )
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    // Identity, not a query target: the record's id and one direction per call.
    expect(discoverCitations).toHaveBeenCalledWith('project-1', 'reference-1', 'references')
    expect(discoverCitations).toHaveBeenCalledWith('project-1', 'reference-1', 'citations')

    const panel = document.querySelector('[data-testid="citation-discovery-panel"]')
    expect(panel).not.toBeNull()
    const text = panel?.textContent ?? ''
    expect(text).toContain('Citation network: A screen for variants')
    expect(text).toContain('Works this record cites')
    expect(text).toContain('Works citing this record')
    // How much was read, not "all of it" — and the Chinese-signal count is stated, not implied.
    expect(text).toContain('Read 2 of 40 · 1 with a Chinese-source signal')
    // Every row names the direction it came from and the criterion that fired.
    expect(text).toContain("From this record's reference list · DOI from a Chinese publisher")
    expect(text).toContain('Another work cites this one · DOI from a Chinese publisher')
    expect(document.querySelectorAll('[data-testid="citation-discovery-row"]')).toHaveLength(2)

    // Closing removes the panel rather than leaving an empty frame behind.
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="citation-discovery-close"]')?.click()
      await Promise.resolve()
    })
    await flush()
    expect(document.querySelector('[data-testid="citation-discovery-panel"]')).toBeNull()
  })

  it('re-centres the citation picture on a surfaced node and can walk back to the original (P12)', async () => {
    await render()

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="reference-discover-citations"]')
        ?.click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    const recenter = document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="citation-graph-recenter"]'
    )
    expect(recenter).toHaveLength(2)

    await act(async () => {
      recenter[0]?.click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    // The handle crosses the bridge — not a DOI, and one direction per call.
    expect(expandCitationNode).toHaveBeenCalledWith('project-1', 'W100', 'references')
    expect(expandCitationNode).toHaveBeenCalledWith('project-1', 'W100', 'citations')

    const panel = document.querySelector('[data-testid="citation-discovery-panel"]')
    const text = panel?.textContent ?? ''
    // The picture now shows what the NEW centre surfaced, and the trail names both stops.
    expect(text).toContain('Work surfaced from the re-centred node')
    expect(text).toContain('A screen for variants › Earlier trial')
    // One row per direction: the expansion answered both sides from the new centre.
    expect(document.querySelectorAll('[data-testid="citation-discovery-row"]')).toHaveLength(2)

    // Back to the record the walk started from: a fresh read of the original, and the trail collapses.
    discoverCitations.mockClear()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="citation-graph-back"]')?.click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    expect(discoverCitations).toHaveBeenCalledWith('project-1', 'reference-1', 'references')
    const back =
      document.querySelector('[data-testid="citation-discovery-panel"]')?.textContent ?? ''
    expect(back).toContain('Earlier trial')
    expect(document.querySelector('[data-testid="citation-graph-back"]')).toBeNull()
  })

  it('keeps "could not reach the index" apart from "nothing cites this" (B2)', async () => {
    discoverCitations.mockImplementation(
      async (_projectId: string, referenceId: string, direction: 'references' | 'citations') =>
        direction === 'citations'
          ? {
              status: 'unavailable' as const,
              direction,
              referenceId,
              doi: '10.3760/x',
              total: null,
              examined: 0,
              candidates: [],
              chineseCount: 0,
              sourceUrl: '',
              checkedAt: '2026-10-29T00:00:00.000Z',
              incomplete: false,
              error: 'OpenAlex answered HTTP 503'
            }
          : {
              status: 'empty' as const,
              direction,
              referenceId,
              doi: '10.3760/x',
              total: 0,
              examined: 0,
              candidates: [],
              chineseCount: 0,
              sourceUrl: '',
              checkedAt: '2026-10-29T00:00:00.000Z',
              incomplete: false
            }
    )

    await render()
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="reference-discover-citations"]')
        ?.click()
      await Promise.resolve()
    })
    await flush()
    await flush()

    const references = document.querySelector('[data-testid="citation-discovery-references"]')
    const citations = document.querySelector('[data-testid="citation-discovery-citations"]')
    expect(references?.textContent ?? '').toContain('No hits (the index answered)')
    expect(citations?.textContent ?? '').toContain('Not available: OpenAlex answered HTTP 503')
    // The failed direction must not borrow the empty direction's wording.
    expect(citations?.textContent ?? '').not.toContain('No hits')
  })

  it('narrows the library to what the query hits and says which field matched', async () => {
    await render()

    const input = document.querySelector<HTMLInputElement>('input[type="search"]')
    expect(input).not.toBeNull()

    // A React input needs the native setter plus an input event; setting .value alone leaves state untouched
    // and the test would pass against a box that does nothing.
    const type = async (value: string): Promise<void> => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )?.set
        setter?.call(input, value)
        input?.dispatchEvent(new Event('input', { bubbles: true }))
        await Promise.resolve()
      })
      await flush()
    }

    await type('author')
    expect(document.body.textContent).toContain('1 of 1 records match')
    expect(document.body.textContent).toContain('matched in author')
    expect(document.body.textContent).toContain('A screen for variants')

    await type('variant')
    expect(document.body.textContent).toContain('matched in title')

    await type('2026')
    expect(document.body.textContent).toContain('matched in year')

    // A query that hits nothing says so, and names the fields it looked in rather than a bare "no results".
    await type('nothing-here')
    expect(document.body.textContent).toContain('No record matches')
    expect(document.body.textContent).not.toContain('A screen for variants')

    // Clearing restores the library: the count line belongs to the query, not to the list.
    await type('')
    expect(document.body.textContent).toContain('A screen for variants')
    expect(document.body.textContent).not.toContain('records match')
  })

  it('imports a Zotero JSON export and reports the records it refused', async () => {
    await render()

    const input = document.querySelector<HTMLInputElement>('input[accept*=".ris"]')
    expect(input).not.toBeNull()

    const payload = JSON.stringify([
      {
        type: 'article-journal',
        title: 'Zotero work',
        DOI: '10.1000/z1',
        author: [{ family: 'Chen', given: 'Wei' }],
        issued: { 'date-parts': [[2021]] }
      },
      // Refused: no title. The count in the notice is the claim that it was not silently dropped.
      { type: 'article-journal', DOI: '10.1000/no-title' }
    ])
    const file = new File([payload], 'zotero.json', { type: 'application/json' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })

    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()
    await flush()

    expect(addReference).toHaveBeenCalledTimes(1)
    expect(addReference).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-1',
        title: 'Zotero work',
        doi: '10.1000/z1',
        year: 2021,
        authors: [{ name: 'Wei Chen' }]
      })
    )
    expect(document.body.textContent).toContain('Imported 1 records · 1 refused')
  })

  it('refuses a file that is not a Zotero export instead of importing nothing quietly', async () => {
    await render()

    const input = document.querySelector<HTMLInputElement>('input[accept*=".ris"]')
    const file = new File(['{"nope":true}'], 'other.json', { type: 'application/json' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })

    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()

    expect(addReference).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('neither a Zotero JSON export nor RIS')
  })

  it('imports a RIS file from a Chinese database through the same control', async () => {
    await render()

    const input = document.querySelector<HTMLInputElement>('input[accept*=".ris"]')
    const ris = [
      'TY  - JOUR',
      'TI  - 深度学习在肺结节检出中的价值',
      'AU  - 张三',
      'JO  - 中华放射学杂志',
      'PY  - 2023',
      'DO  - 10.3760/cma.j.2023.001',
      'ER  - '
    ].join('\n')
    const file = new File([ris], 'cnki.ris', { type: 'text/plain' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })

    await act(async () => {
      input?.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()

    expect(addReference).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'project-1',
        title: '深度学习在肺结节检出中的价值',
        doi: '10.3760/cma.j.2023.001'
      })
    )
  })
})
