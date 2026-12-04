import { Dialog } from 'radix-ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookMarked, Library, Network, Plus, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react'

import { useLanguage, type TranslationKey } from '@/i18n'
import { useDialogFocusRestore } from '@/components/ui/dialog-focus-restore'
import type {
  AddReferenceResult,
  CreateReferenceInput,
  Reference,
  ReferenceCollection
} from '../../../../shared/references'
import { normalizeTitleForDedupe } from '../../../../shared/references'
import { planReferenceImport } from '../../../../shared/ris-import-plan'
import { searchReferences, type ReferenceSearchField } from '../../../../shared/reference-search'
import type {
  ReferenceIntegrityEvidence,
  ReferenceIntegritySummary
} from '../../../../shared/references-integrity'
import {
  countCitedNotRead,
  matchesReadingFilter,
  referenceReadingStatusOf,
  REFERENCE_READING_STATUSES,
  type ReferenceReadingFilter,
  type ReferenceReadingStatus
} from '../../../../shared/references-reading'
import type { ProjectFileItem } from '../../../../shared/project-files'
import {
  citationReasonCodes,
  type CitationDirection,
  type CitationDiscoveryResult,
  type CitationReasonCode
} from '../../../../shared/references-citation-discovery'
import { ExternalTextLink } from '../ExternalTextLink'
import {
  citationItemFromReference,
  compareCitationStyles,
  formatCitation,
  formatCitationList,
  missingFieldsFromWarnings,
  resolveCitationStyles
} from '../../../../shared/citation/format'
import { formatBibTeXList } from '../../../../shared/citation/bibtex'
import { formatRisList } from '../../../../shared/citation/ris'
import {
  citationStyleFromImport,
  type ImportedCitationStyle
} from '../../../../shared/citation/csl'
import type { CitationStyleDefinition } from '../../../../shared/citation/types'
import { citationStyleLabel } from '../../../../shared/citation/types'
import { copyText } from '@/lib/copy-text'
import { ReferencesScreeningPanel } from './ReferencesScreeningPanel'
import { JournalMetricsPanel } from './JournalMetricsPanel'

const IDENTIFIER_KINDS = ['doi', 'pmid', 'pmcid', 'arxivId'] as const
type IdentifierKind = (typeof IDENTIFIER_KINDS)[number]

const addReference = async (
  projectId: string,
  input: Omit<CreateReferenceInput, 'projectId'>
): Promise<AddReferenceResult> => window.api.references.add({ ...input, projectId })

// Client-side duplicate grouping: same DOI/PMID/arXiv or normalized-title collisions.
const groupDuplicates = (references: Reference[]): Reference[][] => {
  const groups: Reference[][] = []
  const used = new Set<string>()
  for (const reference of references) {
    if (used.has(reference.id)) continue
    const identity = new Set(
      [reference.doi, reference.pmid, reference.pmcid, reference.arxivId]
        .filter((value): value is string => Boolean(value?.trim()))
        .map((value) => value.trim().toLowerCase())
    )
    const titleKey = normalizeTitleForDedupe(reference.title)
    const group = references.filter((candidate) => {
      if (candidate.id === reference.id || used.has(candidate.id)) return false
      const candidateIdentity = new Set(
        [candidate.doi, candidate.pmid, candidate.pmcid, candidate.arxivId]
          .filter((value): value is string => Boolean(value?.trim()))
          .map((value) => value.trim().toLowerCase())
      )
      return (
        (identity.size > 0 && [...identity].some((id) => candidateIdentity.has(id))) ||
        (titleKey.length > 0 && normalizeTitleForDedupe(candidate.title) === titleKey)
      )
    })
    if (group.length > 0) {
      used.add(reference.id)
      group.forEach((item) => used.add(item.id))
      groups.push([reference, ...group])
    }
  }
  return groups
}

// Citation-style warning tokens are machine-readable (`field:volume`, `unsupported:sort`,
// `style:unknown`). Each one is shown as a sentence; an unknown token is surfaced verbatim rather
// than dropped, so a new token can never go unnoticed.
const CITATION_FIELD_LABELS: Record<string, string> = {
  authors: 'authors',
  containerTitle: 'containerTitle',
  year: 'year',
  volume: 'volume',
  issue: 'issue',
  pages: 'pages',
  publisher: 'publisher',
  doi: 'doi'
}

type TranslateFn = (key: TranslationKey, vars?: Record<string, string | number>) => string

const describeCitationWarning = (warning: string, t: TranslateFn): string => {
  if (warning.startsWith('field:')) {
    const field = warning.slice('field:'.length)
    return t('references.citationWarning.missingField', {
      field: CITATION_FIELD_LABELS[field] ?? field
    })
  }
  if (warning.startsWith('unsupported:')) {
    return t('references.citationWarning.unsupported', {
      name: warning.slice('unsupported:'.length)
    })
  }
  if (warning === 'fidelity:partial') return t('references.citationWarning.fidelityPartial')
  if (warning.startsWith('fidelity:missing:')) {
    return t('references.citationWarning.fidelityMissing', {
      field: warning.slice('fidelity:missing:'.length)
    })
  }
  if (warning === 'fidelity:render-empty') return t('references.citationWarning.emptyRender')
  switch (warning) {
    case 'style:unknown':
      return t('references.citationWarning.unknownStyle')
    case 'style:no-locator':
      return t('references.citationWarning.noLocator')
    case 'style:empty-render':
      return t('references.citationWarning.emptyRender')
    default:
      return warning
  }
}

const EVIDENCE_LABEL_KEYS: Record<ReferenceIntegrityEvidence, TranslationKey> = {
  relation: 'references.integrity.evidence.relation',
  'update-to': 'references.integrity.evidence.update-to',
  'reverse-update': 'references.integrity.evidence.reverse-update',
  'title-label': 'references.integrity.evidence.title-label',
  none: 'references.integrity.evidence.none'
}

// B2: each reason code owns one sentence. The codes come from the shared module, so a row's reason can
// never drift from the signal that produced it — and every language writes its own sentence.
const CITATION_REASON_KEYS: Record<CitationReasonCode, TranslationKey> = {
  'from-references': 'references.citation.reason.fromReferences',
  'cited-by-others': 'references.citation.reason.citedByOthers',
  'chinese-title': 'references.citation.reason.chineseTitle',
  'chinese-doi-prefix': 'references.citation.reason.chineseDoiPrefix',
  'chinese-journal': 'references.citation.reason.chineseJournal',
  'no-chinese-signal': 'references.citation.reason.noChineseSignal'
}

// B3: the three states, each labelled by its own key — one list so the row control and the filter cannot
// drift apart about what the states are called.
const READING_STATUS_KEYS: Record<ReferenceReadingStatus, TranslationKey> = {
  unread: 'references.reading.unread',
  reading: 'references.reading.reading',
  read: 'references.reading.read'
}

const READING_FILTER_KEYS: Record<ReferenceReadingFilter, TranslationKey> = {
  any: 'references.reading.all',
  unread: 'references.reading.unread',
  reading: 'references.reading.reading',
  read: 'references.reading.read',
  // The callout's own view: wider than `unread`, because halfway is not read either.
  'cited-not-read': 'references.reading.citedNotReadFilter'
}

const STYLE_REJECTION_KEYS: Record<string, TranslationKey> = {
  'xml-parse-failed': 'references.styleRejection.xmlParseFailed',
  'not-a-style': 'references.styleRejection.notAStyle',
  'missing-info': 'references.styleRejection.missingInfo',
  'missing-title': 'references.styleRejection.missingTitle',
  'missing-license': 'references.styleRejection.missingLicense',
  'missing-bibliography': 'references.styleRejection.missingBibliography',
  'builtin-id-collision': 'references.styleRejection.idCollision',
  'too-large': 'references.styleRejection.tooLarge'
}

const SEARCH_FIELD_KEYS: Record<ReferenceSearchField, TranslationKey> = {
  title: 'references.search.field.title',
  authors: 'references.search.field.authors',
  venue: 'references.search.field.venue',
  doi: 'references.search.field.doi',
  year: 'references.search.field.year',
  abstract: 'references.search.field.abstract'
}

export function ReferencesLibraryDialog({
  open,
  onClose,
  projectId
}: {
  open: boolean
  onClose: () => void
  projectId: string | undefined
}): React.JSX.Element | null {
  const { t, lang } = useLanguage()
  const focusRestore = useDialogFocusRestore(open)
  const [references, setReferences] = useState<Reference[]>([])
  // v2.6.0 A2: which row's citation mark is in flight, so the control that was pressed is the
  // control that goes busy — not every row at once.
  const [citedBusyId, setCitedBusyId] = useState<string | null>(null)
  const [collections, setCollections] = useState<ReferenceCollection[]>([])
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  // Citation integrity (B1): the STORED verdicts, read when the library opens (zero network) and re-read
  // after an explicit check. The check itself is a separate button because it walks Crossref one DOI at a
  // time — an export or an open must never pay for that, and a rate-limited registry must never decide
  // whether a bibliography can be written.
  const [integrity, setIntegrity] = useState<ReferenceIntegritySummary | undefined>(undefined)
  const [integrityBusy, setIntegrityBusy] = useState(false)
  // B3: the reading queue. The filter is local state — the library list already carries every record, so
  // narrowing it never waits on the main process. The busy id keeps one row's control from disarming the
  // others while its write lands.
  const [readingFilter, setReadingFilter] = useState<ReferenceReadingFilter>('any')
  const [searchQuery, setSearchQuery] = useState('')
  const [zoteroBusy, setZoteroBusy] = useState(false)
  const [readingBusyId, setReadingBusyId] = useState<string | null>(null)
  const [integrityResult, setIntegrityResult] = useState<string | undefined>(undefined)
  // B2: one citation walk, on demand, for one row. The two directions are two calls (different endpoints),
  // and both answers are kept so a failure of one direction does not erase the other's result.
  const [discovery, setDiscovery] = useState<{
    reference: Reference
    references?: CitationDiscoveryResult
    citations?: CitationDiscoveryResult
  } | null>(null)
  const [discoveryBusyId, setDiscoveryBusyId] = useState<string | null>(null)
  // P12: the citation graph's history. The first entry is the record whose row the walk started from; every
  // re-centre appends the node that became the centre. Kept beside `discovery` (not inside it) because a
  // failed expansion leaves the trail untouched — the picture stays where the reader left it.
  const [citationTrail, setCitationTrail] = useState<
    Array<{ label: string; kind: 'reference' | 'node'; id: string }>
  >([])

  // Identifier-import state.
  const [kind, setKind] = useState<IdentifierKind>('doi')
  const [identifier, setIdentifier] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetched, setFetched] = useState<CreateReferenceInput | null>(null)

  // New-collection + manual-add state.
  const [newCollectionName, setNewCollectionName] = useState('')
  // Deleting a collection is destructive enough to ask twice, and the confirmation says the
  // references survive — the single most useful thing to know before clicking it.
  const [pendingCollectionDeleteId, setPendingCollectionDeleteId] = useState<string | null>(null)
  const [showManual, setShowManual] = useState(false)
  const [manualTitle, setManualTitle] = useState('')
  const [manualDoi, setManualDoi] = useState('')
  const [manualYear, setManualYear] = useState('')
  const [manualAuthors, setManualAuthors] = useState('')
  // PDF batch-import state: many project PDFs become library records (one record per file,
  // title from the filename, provenance recorded as a manual file import), each with its PDF
  // attached so it opens in the page-level annotation flow.
  const [pdfCandidates, setPdfCandidates] = useState<{ id: string; name: string }[]>([])
  const [pdfLoading, setPdfLoading] = useState(false)
  const [showPdfPicker, setShowPdfPicker] = useState(false)
  const [selectedPdfIds, setSelectedPdfIds] = useState<string[]>([])
  // The page pair acts on what is VISIBLE, and the visible set is the whole selection scope: opening the
  // picker starts an empty selection (openPdfPicker), and the candidates are loaded once per open, so a
  // selection can never contain a row the list is not showing. The summary therefore states the size of
  // that scope beside the selection instead of reporting an invisible remainder that cannot occur.
  const visiblePdfIds = pdfCandidates.map((candidate) => candidate.id)
  const selectedOnPage = visiblePdfIds.filter((id) => selectedPdfIds.includes(id)).length
  const selectPage = (): void => {
    setSelectedPdfIds((current) => Array.from(new Set([...current, ...visiblePdfIds])))
  }
  const clearPage = (): void => {
    setSelectedPdfIds((current) => current.filter((id) => !visiblePdfIds.includes(id)))
  }
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null)
  const cancelImportRef = useRef(false)
  const [attachToReferenceId, setAttachToReferenceId] = useState<string | null>(null)
  // Literature screening (v1.77) is a per-collection view: the triage columns replace the plain list
  // while it is on, and it is only offered once a collection is open (a screen runs against a
  // collection's references, never against the whole library).
  const [showScreening, setShowScreening] = useState(false)
  // Journals are a library-level entity, not a per-collection one, so this toggle does not depend on the
  // selected collection (unlike the screening pass, which runs against one).
  const [showJournalMetrics, setShowJournalMetrics] = useState(false)
  // IC26: the record's notes. The column and the create path existed; this is the way to change them on an
  // existing record, so the draft lives here and is written back through the reference channel.
  const [notesEditingId, setNotesEditingId] = useState<string | null>(null)
  const [notesDraft, setNotesDraft] = useState('')
  const [notesSaving, setNotesSaving] = useState(false)

  // v2.6.0 A2: the citation mark is a fact written through the record's own update path and then
  // re-read, so the row shows what the store holds rather than what the click assumed.
  const toggleCited = async (reference: Reference): Promise<void> => {
    setCitedBusyId(reference.id)
    try {
      const updated = reference.citedAt
        ? await window.api.references.clearCited(reference.id)
        : await window.api.references.markCited(reference.id)
      setReferences((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      setNotice(
        updated.citedAt
          ? t('references.citedNotice', { title: updated.title })
          : t('references.uncitedNotice', { title: updated.title })
      )
    } finally {
      setCitedBusyId(null)
    }
  }

  const saveNotes = async (referenceId: string): Promise<void> => {
    setNotesSaving(true)
    try {
      await window.api.references.setNotes(referenceId, notesDraft)
      await refresh()
      setNotesEditingId(null)
    } finally {
      setNotesSaving(false)
    }
  }

  // Citation-style layer (v1.65): built-ins come from the shared catalogue, imported styles from the
  // store; both are merged here so one picker drives export, copy and the side-by-side comparison.
  const [importedStyles, setImportedStyles] = useState<ImportedCitationStyle[]>([])
  const [selectedStyleId, setSelectedStyleId] = useState<string>('gbt7714-2015')
  // v2.6.0 A2: the same list leaves as a journal style, BibTeX or RIS. The file format is a
  // parameter of the one export path rather than a second command, so the selection it exports and
  // the notice it prints stay the same in all three modes.
  const [exportFormat, setExportFormat] = useState<'style' | 'bibtex' | 'ris'>('style')
  const [compareTarget, setCompareTarget] = useState<Reference | null>(null)
  const [styleBusy, setStyleBusy] = useState(false)
  const styleFileInputRef = useRef<HTMLInputElement | null>(null)
  // Zotero hands its library over as JSON; the picker is the only file the import reads.
  const zoteroFileInputRef = useRef<HTMLInputElement | null>(null)

  const citationStyles = useMemo<readonly CitationStyleDefinition[]>(
    () => resolveCitationStyles(importedStyles.map((style) => citationStyleFromImport(style))),
    [importedStyles]
  )
  // One name per style, in the interface language — the picker, the export button, the copy tooltip
  // and the side-by-side comparison all read from here, so a Chinese style name can never leak into an
  // English window (or the reverse) through one of those surfaces.
  const styleLabelById = useMemo(
    () =>
      new Map(citationStyles.map((style) => [style.id, citationStyleLabel(style, lang)] as const)),
    [citationStyles, lang]
  )
  // What the export will actually write — the style's own label, or the interchange format's name.
  const exportFormatLabel =
    exportFormat === 'bibtex'
      ? 'BibTeX'
      : exportFormat === 'ris'
        ? 'RIS'
        : (styleLabelById.get(selectedStyleId) ?? selectedStyleId)

  const loadCitationStyles = useCallback(async (): Promise<void> => {
    try {
      setImportedStyles(await window.api.references.listCitationStyles())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  const handleImportCitationStyle = async (file: File): Promise<void> => {
    setStyleBusy(true)
    setError(undefined)
    try {
      const xml = await file.text()
      const outcome = await window.api.references.importCitationStyle({
        fileName: file.name,
        xml
      })
      if (outcome.status === 'imported') {
        await loadCitationStyles()
        setSelectedStyleId(outcome.style.id)
        setNotice(
          outcome.replacedExisting
            ? t('references.styleReplaced', { label: outcome.style.label })
            : t('references.styleImported', {
                label: outcome.style.label,
                license: outcome.style.license
              })
        )
      } else {
        setError(
          t(STYLE_REJECTION_KEYS[outcome.reason] ?? 'references.styleRejection.unknown') +
            (outcome.detail ? ` (${outcome.detail})` : '')
        )
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStyleBusy(false)
    }
  }

  const handleRemoveCitationStyle = async (styleId: string): Promise<void> => {
    try {
      await window.api.references.removeCitationStyle(styleId)
      if (selectedStyleId === styleId) setSelectedStyleId('gbt7714-2015')
      await loadCitationStyles()
      setNotice(t('references.styleRemoved'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const refresh = useCallback(async (): Promise<void> => {
    if (!projectId) return
    try {
      const [items, folders] = await Promise.all([
        window.api.references.list(projectId),
        window.api.references.listCollections(projectId)
      ])
      setReferences(items)
      setCollections(folders)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [projectId])

  // The stored verdicts. A failed read leaves the previous summary in place instead of rendering an empty
  // one: "we could not read the ledger" must not look like "nothing has a verdict".
  const loadIntegrity = useCallback(async (): Promise<void> => {
    if (!projectId) return
    try {
      setIntegrity(await window.api.references.readIntegritySummary(projectId))
    } catch {
      setIntegrity(undefined)
    }
  }, [projectId])

  // The explicit check: one click, one Crossref walk (serial, no API key). The result line states what it
  // actually reached — an unavailable lookup is counted as such and never folded into "clean".
  const handleCheckIntegrity = async (): Promise<void> => {
    if (!projectId || integrityBusy) return
    setIntegrityBusy(true)
    setIntegrityResult(undefined)
    try {
      const result = await window.api.references.checkIntegrity(projectId)
      await loadIntegrity()
      setIntegrityResult(
        t('references.integrity.checkDone', {
          checked: result.checked,
          unavailable: result.unavailable,
          retracted: result.retracted
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setIntegrityBusy(false)
    }
  }

  // B2: one row's two directions, asked together — each walk is already bounded to two pages, so the pair
  // costs at most eight requests and one click. A failed call leaves the panel closed with the error line,
  // rather than opening an empty panel that reads like "nothing cites this".
  const handleDiscoverCitations = async (reference: Reference): Promise<void> => {
    if (!projectId || discoveryBusyId !== null) return
    setDiscoveryBusyId(reference.id)
    setError(undefined)
    try {
      const directions: CitationDirection[] = ['references', 'citations']
      const answers = await Promise.all(
        directions.map((direction) =>
          window.api.references.discoverCitations(projectId, reference.id, direction)
        )
      )
      setDiscovery({
        reference,
        references: answers[0],
        citations: answers[1]
      })
      setCitationTrail([{ label: reference.title, kind: 'reference', id: reference.id }])
    } catch (cause) {
      setDiscovery(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDiscoveryBusyId(null)
    }
  }

  // P12: re-centre the same picture on a node the walk surfaced. The handle is what crosses the bridge;
  // the main process refuses any handle it did not hand out in this project, so this cannot become a way to
  // make the app query whatever the window likes.
  const handleExpandCitationNode = async (candidate: {
    openAlexId: string
    title: string
    doi?: string
  }): Promise<void> => {
    if (!projectId || discoveryBusyId !== null || !candidate.doi) return
    setDiscoveryBusyId(candidate.openAlexId)
    setError(undefined)
    try {
      const directions: CitationDirection[] = ['references', 'citations']
      const answers = await Promise.all(
        directions.map((direction) =>
          window.api.references.expandCitationNode(projectId, candidate.openAlexId, direction)
        )
      )
      // A refusal (a handle this process never surfaced) leaves the trail and the picture alone: the reader
      // is still looking at the node they were looking at.
      if (answers.some((answer) => answer.status === 'unavailable')) {
        setError(answers.find((answer) => answer.status === 'unavailable')?.error ?? undefined)
        return
      }
      setDiscovery((current) =>
        current ? { ...current, references: answers[0], citations: answers[1] } : current
      )
      setCitationTrail((trail) => [
        ...trail,
        { label: candidate.title, kind: 'node', id: candidate.openAlexId }
      ])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDiscoveryBusyId(null)
    }
  }

  // P12: back to the record the walk started from. Deliberately re-reads instead of caching the first answer:
  // a stale graph shown as "the original" is worse than one more call on an index that costs nothing.
  const handleBackToCitationRoot = async (): Promise<void> => {
    if (!projectId || !discovery || discoveryBusyId !== null) return
    if (citationTrail.length === 0) return
    await handleDiscoverCitations(discovery.reference)
  }

  // B3: one row's mark. The re-read record replaces the row, so the control shows what landed — and a
  // failed write leaves the row as it was rather than showing a state nobody stored.
  const handleSetReadingStatus = async (
    referenceId: string,
    status: ReferenceReadingStatus
  ): Promise<void> => {
    if (readingBusyId !== null) return
    setReadingBusyId(referenceId)
    try {
      const updated = await window.api.references.setReadingStatus(referenceId, status)
      setReferences((current) =>
        current.map((item) => (item.id === referenceId ? { ...item, ...updated } : item))
      )
      setNotice(t('references.reading.statusSaved', { status: t(READING_STATUS_KEYS[status]) }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setReadingBusyId(null)
    }
  }

  const retractedByReferenceId = useMemo(
    () => new Map((integrity?.retracted ?? []).map((entry) => [entry.referenceId, entry])),
    [integrity]
  )

  useEffect(() => {
    if (!open || !projectId) return
    let alive = true
    void Promise.all([
      window.api.references.list(projectId),
      window.api.references.listCollections(projectId),
      window.api.references.listCitationStyles(),
      // Stored verdicts only — no network on open. A failed read resolves to `undefined`, which the toolbar
      // renders as "unreadable" rather than as "nothing has a verdict".
      window.api.references.readIntegritySummary(projectId).catch(() => undefined)
    ])
      .then(([items, folders, styles, summary]) => {
        if (!alive) return
        setReferences(items)
        setCollections(folders)
        setImportedStyles(styles)
        setIntegrity(summary)
        setError(undefined)
      })
      .catch((cause: unknown) => {
        if (!alive) return
        setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      alive = false
    }
  }, [open, projectId])

  const collectionReferences = useMemo(() => {
    if (selectedCollectionId === null) return references
    return references.filter(
      (reference) => reference.collectionIds?.includes(selectedCollectionId) ?? false
    )
  }, [references, selectedCollectionId])

  // The library's search box. It runs over the list this dialog already holds (every record, in memory), so a
  // keystroke costs a pass over an array instead of a round-trip — and the ranking comes from the shared
  // module, which also says which field each hit came from.
  const searching = searchQuery.trim().length > 0
  const searchResults = useMemo(
    () => (searching ? searchReferences(collectionReferences, searchQuery) : []),
    [collectionReferences, searchQuery, searching]
  )
  const searchMatchesById = useMemo(
    () => new Map(searchResults.map((result) => [result.reference.id, result])),
    [searchResults]
  )
  const searchedReferences = useMemo(
    () => (searching ? searchResults.map((result) => result.reference) : collectionReferences),
    [collectionReferences, searchResults, searching]
  )

  const shownReferences = useMemo(
    () => searchedReferences.filter((reference) => matchesReadingFilter(reference, readingFilter)),
    [searchedReferences, readingFilter]
  )

  // B3: the callout this feature exists for — records the manuscript cites that nobody has read. Counted on
  // the collection's own set, not on the filtered view, so turning the filter on does not erase the number.
  const citedNotReadCount = useMemo(
    () => countCitedNotRead(collectionReferences),
    [collectionReferences]
  )

  // Leaving the collection leaves the screening view too: the state on screen belongs to one collection,
  // so the toggle is reset where the selection is made rather than in an effect.
  const selectCollection = (collectionId: string | null): void => {
    setSelectedCollectionId(collectionId)
    setShowScreening(false)
  }

  if (!open) return null

  const todayIso = (): string => new Date().toISOString().slice(0, 10)

  // One export path, three file formats (v2.6.0 A2): the journal style that was already here, plus
  // the two interchange formats a reference manager imports. The file name carries what produced it
  // — a style id, or `bibtex`/`ris` — and the notice names the format that was written instead of
  // claiming a journal style in every mode.
  const handleExportWithStyle = async (): Promise<void> => {
    if (shownReferences.length === 0) {
      setNotice(t('references.noDuplicates'))
      return
    }
    const items = shownReferences.map((reference) => citationItemFromReference(reference))
    const text =
      exportFormat === 'bibtex'
        ? formatBibTeXList(items)
        : exportFormat === 'ris'
          ? formatRisList(items)
          : formatCitationList(items, selectedStyleId, { retrievedAt: todayIso() }, citationStyles)
    const extension = exportFormat === 'bibtex' ? 'bib' : exportFormat === 'ris' ? 'ris' : 'txt'
    const slug =
      exportFormat === 'style' ? selectedStyleId.replace(/[^a-z0-9-]+/gi, '-') : exportFormat
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `references-${slug}-${todayIso()}.${extension}`
    link.click()
    URL.revokeObjectURL(url)
    setNotice(
      t('references.exportedWithStyle', {
        n: shownReferences.length,
        style: exportFormatLabel
      })
    )
  }

  const handleCopyInStyle = async (reference: Reference): Promise<void> => {
    const formatted = formatCitation(
      citationItemFromReference(reference),
      selectedStyleId,
      { retrievedAt: todayIso() },
      citationStyles
    )
    await copyText(formatted.text)
    setNotice(t('references.copiedInStyle', { style: formatted.styleLabel }))
  }

  const runAdd = async (input: Omit<CreateReferenceInput, 'projectId'>): Promise<void> => {
    try {
      const result = await addReference(projectId ?? '', input)
      if (result.status === 'created') {
        setNotice(t('references.addedNotice', { key: result.reference.citationKey }))
        setFetched(null)
        setManualTitle('')
        setManualDoi('')
        setManualYear('')
        setManualAuthors('')
        await refresh()
      } else {
        setError(t('references.duplicateNotice', { n: result.duplicateOf.length }))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  // Import a reference export — Zotero JSON, or the RIS that the Chinese databases write: plan first (what
  // would be written, what is refused and why), then write one record at a time so a failure halfway leaves
  // the records already written in place and reports the error.
  const handleZoteroImport = async (file: File): Promise<void> => {
    setZoteroBusy(true)
    setError(undefined)
    try {
      const plan = planReferenceImport(await file.text(), references)
      if ('error' in plan) {
        setError(t('references.import.notAnExport'))
        return
      }
      if (plan.records.length === 0) {
        setNotice(t('references.zotero.nothingToImport', { skipped: plan.skipped.length }))
        return
      }
      let imported = 0
      for (const record of plan.records) {
        const result = await addReference(projectId ?? '', record.input)
        if (result.status === 'created') imported += 1
      }
      await refresh()
      setNotice(t('references.zotero.imported', { imported, skipped: plan.skipped.length }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setZoteroBusy(false)
    }
  }

  const handleFetch = async (): Promise<void> => {
    if (!identifier.trim()) return
    setFetching(true)
    setError(undefined)
    try {
      const found = await window.api.references.fetchByIdentifier(kind, identifier.trim())
      if (!found) {
        setError(t('references.notFound'))
        setFetched(null)
      } else {
        setFetched(found)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setFetching(false)
    }
  }

  const handleMergeDuplicates = async (): Promise<void> => {
    const groups = groupDuplicates(references)
    if (groups.length === 0) {
      setNotice(t('references.noDuplicates'))
      return
    }
    for (const group of groups) {
      const [keeper, ...rest] = group
      try {
        await window.api.references.merge(
          keeper.id,
          rest.map((item) => item.id)
        )
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
    setNotice(t('references.merged', { n: groups.length }))
    await refresh()
  }

  const pendingCollectionDelete =
    collections.find((collection) => collection.id === pendingCollectionDeleteId) ?? null
  const selectedCollectionName =
    collections.find((collection) => collection.id === selectedCollectionId)?.name ?? ''

  const handleDeleteCollection = async (collection: ReferenceCollection): Promise<void> => {
    try {
      await window.api.references.deleteCollection(collection.id)
      if (selectedCollectionId === collection.id) selectCollection(null)
      setPendingCollectionDeleteId(null)
      await refresh()
      setNotice(t('references.collectionDeleted', { name: collection.name }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const handleRemoveFromCollection = async (
    reference: Reference,
    collectionId: string
  ): Promise<void> => {
    try {
      await window.api.references.removeFromCollection(collectionId, reference.id)
      await refresh()
      setNotice(t('references.removedFromCollection', { name: selectedCollectionName }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const handleAddToCollection = async (
    referenceId: string,
    collectionId: string
  ): Promise<void> => {
    try {
      await window.api.references.addToCollection(collectionId, referenceId)
      setNotice(t('references.addedToCollection'))
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  // The main process caps one page at 100 entries (project-files/query-support.ts MAX_PAGE_LIMIT), so a
  // single 500-entry request was rejected outright and the rejection surfaced as "no PDFs in this project"
  // — a failure dressed as an empty project, on a button whose whole job is to find PDFs. Walk the cursor
  // instead, keeping the original 500-entry intent as a cap so one large project cannot stall the picker.
  const PDF_CANDIDATE_PAGE_LIMIT = 100
  const PDF_CANDIDATE_MAX = 500
  const loadPdfCandidates = async (projectId: string): Promise<void> => {
    setPdfLoading(true)
    try {
      const items: ProjectFileItem[] = []
      let cursor: string | undefined
      do {
        const page = await window.api.projectFiles.listFiles({
          projectId,
          collection: { kind: 'all' },
          limit: PDF_CANDIDATE_PAGE_LIMIT,
          ...(cursor === undefined ? {} : { cursor })
        })
        items.push(...page.items)
        cursor = page.nextCursor
      } while (cursor !== undefined && items.length < PDF_CANDIDATE_MAX)
      const pdfs = items
        .slice(0, PDF_CANDIDATE_MAX)
        .filter(
          (item) =>
            item.name.toLowerCase().endsWith('.pdf') ||
            item.mimeType?.toLowerCase() === 'application/pdf'
        )
      setPdfCandidates(pdfs.map((item) => ({ id: item.id, name: item.name })))
      if (pdfs.length === 0) setError(t('references.notFound'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPdfLoading(false)
    }
  }

  const openPdfPicker = (projectId: string, targetReferenceId: string | null): void => {
    setAttachToReferenceId(targetReferenceId)
    setSelectedPdfIds([])
    setShowPdfPicker(true)
    void loadPdfCandidates(projectId)
  }

  const handleAttachSelectedToRecord = async (referenceId: string): Promise<void> => {
    const selected = pdfCandidates.filter((candidate) => selectedPdfIds.includes(candidate.id))
    if (selected.length === 0) return
    cancelImportRef.current = false
    setImportProgress({ done: 0, total: selected.length })
    let done = 0
    for (const candidate of selected) {
      if (cancelImportRef.current) break
      try {
        await window.api.references.attachPdf(referenceId, candidate.id)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
      done += 1
      setImportProgress({ done, total: selected.length })
    }
    setImportProgress(null)
    setShowPdfPicker(false)
    setAttachToReferenceId(null)
    setSelectedPdfIds([])
    setPdfCandidates([])
    setNotice(t('references.addedToCollection'))
    await refresh()
  }

  const handleImportSelectedPdfs = async (projectId: string): Promise<void> => {
    const selected = pdfCandidates.filter((candidate) => selectedPdfIds.includes(candidate.id))
    if (selected.length === 0) return
    cancelImportRef.current = false
    setImportProgress({ done: 0, total: selected.length })
    let imported = 0
    let failed = 0
    for (const candidate of selected) {
      if (cancelImportRef.current) break
      try {
        const title = candidate.name
          .replace(/\.pdf$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim()
        const added = await window.api.references.add({
          projectId,
          title: title || candidate.name,
          authors: [],
          sourceConnector: 'manual',
          notes: `Imported from project file: ${candidate.name}`
        })
        if (added.status === 'created') {
          await window.api.references.attachPdf(added.reference.id, candidate.id)
          imported += 1
        } else {
          // A record with this title/identity already exists: attach the PDF to it instead of
          // creating a duplicate entry.
          const existing = added.duplicateOf[0]
          if (existing && !existing.pdfManagedFileId) {
            await window.api.references.attachPdf(existing.id, candidate.id)
          }
          imported += 1
        }
      } catch {
        failed += 1
      }
      setImportProgress({ done: imported + failed, total: selected.length })
    }
    const stopped = cancelImportRef.current
    setImportProgress(null)
    setShowPdfPicker(false)
    setSelectedPdfIds([])
    setPdfCandidates([])
    // Four whole sentences rather than concatenated fragments: a stop and a failure count are each
    // optional, and every language needs to be able to word the combination its own way.
    const summaryKey = stopped
      ? failed > 0
        ? 'references.pdfImport.summaryStoppedWithFailures'
        : 'references.pdfImport.summaryStopped'
      : failed > 0
        ? 'references.pdfImport.summaryWithFailures'
        : 'references.pdfImport.summary'
    setNotice(t(summaryKey, { imported, failed }))
    await refresh()
  }

  const handleDetachPdf = async (referenceId: string): Promise<void> => {
    try {
      await window.api.references.detachPdf(referenceId)
      setNotice(t('references.addedToCollection'))
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const buttonClass =
    'inline-flex items-center gap-1 rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-50'
  const ghostClass =
    'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--muted-foreground)] hover:bg-[var(--border)]'

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[95] bg-black/40" />
        <Dialog.Content
          aria-label={t('references.title')}
          aria-describedby={undefined}
          onOpenAutoFocus={focusRestore.onOpenAutoFocus}
          onCloseAutoFocus={focusRestore.onCloseAutoFocus}
          className="fixed left-1/2 top-1/2 z-[95] flex h-[82vh] w-[min(1080px,92vw)] flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-2xl outline-none -translate-x-1/2 -translate-y-1/2"
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--foreground)]">
              <Library className="size-4" aria-hidden="true" /> {t('references.title')}
            </div>
            <button
              type="button"
              aria-label={t('references.close')}
              className={ghostClass}
              onClick={onClose}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>

          {/* Import strip */}
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-2">
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as IdentifierKind)}
              className="rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
              aria-label="DOI / PMID / PMCID / arXiv"
            >
              {IDENTIFIER_KINDS.map((value) => (
                <option key={value} value={value}>
                  {value.toUpperCase()}
                </option>
              ))}
            </select>
            <input
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleFetch()
              }}
              placeholder={t('references.identifierPlaceholder')}
              className="w-72 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              className={buttonClass}
              disabled={fetching}
              onClick={() => void handleFetch()}
            >
              <RefreshCw
                className={`size-3 ${fetching ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {fetching ? t('references.fetching') : t('references.fetch')}
            </button>
            <button type="button" className={ghostClass} onClick={() => setShowManual((v) => !v)}>
              <Plus className="size-3.5" aria-hidden="true" /> {t('references.manualAdd')}
            </button>
          </div>

          {/* Citation integrity (B1): what the project's stored verdicts say, and the one explicit action
              that adds to them. The cost note is part of the control because the check is serial and the
              registry is keyless — a reader deciding whether to click it deserves that number up front. */}
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-2">
            <button
              type="button"
              className={ghostClass}
              disabled={integrityBusy || !projectId}
              onClick={() => void handleCheckIntegrity()}
            >
              <ShieldCheck
                className={`size-3.5 ${integrityBusy ? 'animate-pulse' : ''}`}
                aria-hidden="true"
              />
              {integrityBusy ? t('references.integrity.checking') : t('references.integrity.check')}
            </button>
            {integrity ? (
              <span className="text-[11px] text-[var(--muted-foreground)]">
                {t('references.integrity.summary', {
                  checked: integrity.checked,
                  total: integrity.total,
                  gaps: integrity.gaps.length,
                  retracted: integrity.retracted.length
                })}
              </span>
            ) : (
              <span className="text-[11px] text-[var(--muted-foreground)]">
                {t('references.integrity.unknown')}
              </span>
            )}
            {integrityResult ? (
              <span className="text-[11px] text-[var(--foreground)]">{integrityResult}</span>
            ) : null}
            <span className="text-[10px] text-[var(--muted-foreground)]">
              {t('references.integrity.costNote')}
            </span>
            {/* B3: the reader's queue. The filter narrows the list in memory (the list already carries every
                record), and the callout names the records this feature exists for: cited, not read. */}
            <div className="flex items-center gap-1">
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('references.search.placeholder')}
                aria-label={t('references.search.label')}
                className="w-56 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-[11px]"
              />
              {searching ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={t('references.search.clear')}
                  className="rounded p-1 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
            {searching ? (
              <p
                className="text-[11px] text-[var(--muted-foreground)]"
                data-testid="reference-search-count"
              >
                {shownReferences.length === 0
                  ? t('references.search.noMatches', { query: searchQuery.trim() })
                  : t('references.search.count', {
                      shown: shownReferences.length,
                      total: collectionReferences.length
                    })}
              </p>
            ) : null}
            <select
              value={readingFilter}
              onChange={(event) => setReadingFilter(event.target.value as ReferenceReadingFilter)}
              aria-label={t('references.reading.filterLabel')}
              className="rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-[11px]"
            >
              {(Object.keys(READING_FILTER_KEYS) as ReferenceReadingFilter[]).map((value) => (
                <option key={value} value={value}>
                  {t(READING_FILTER_KEYS[value])}
                </option>
              ))}
            </select>
            {citedNotReadCount > 0 ? (
              <button
                type="button"
                data-testid="cited-not-read-callout"
                className="inline-flex items-center gap-1 rounded-full border border-danger-000/30 bg-danger-000/10 px-2 py-0.5 text-[10px] font-semibold text-danger-000"
                onClick={() => setReadingFilter('cited-not-read')}
              >
                {t('references.reading.citedNotRead', { count: citedNotReadCount })}
              </button>
            ) : null}
          </div>

          {/* B2: the citation network of ONE record, asked for on demand. Two sections, because the two
              directions answer different questions; every row carries its own reason line, and the header
              states how much of the set was read instead of implying "all of it". */}
          {discovery ? (
            <div
              className="mx-4 mt-2 rounded-lg border border-[var(--border)] px-3 py-2"
              data-testid="citation-discovery-panel"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate text-xs font-medium text-[var(--foreground)]">
                  {t('references.citation.panelTitle', { title: discovery.reference.title })}
                </p>
                <button
                  type="button"
                  className={ghostClass}
                  data-testid="citation-discovery-close"
                  aria-label={t('references.citation.close')}
                  onClick={() => setDiscovery(null)}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              {/* P12: where the picture currently is, and the way back. The breadcrumb is the trail, so a
                  reader who re-centred three times can see how far they walked. */}
              <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-[var(--muted-foreground)]">
                <span data-testid="citation-graph-trail">
                  {citationTrail.map((entry) => entry.label).join(' › ')}
                </span>
                {citationTrail.length > 1 ? (
                  <button
                    type="button"
                    className={ghostClass}
                    data-testid="citation-graph-back"
                    onClick={() => void handleBackToCitationRoot()}
                  >
                    {t('references.citation.backToRoot')}
                  </button>
                ) : null}
              </div>
              <div className="mt-1 max-h-64 overflow-y-auto">
                {(
                  [
                    ['references', discovery.references],
                    ['citations', discovery.citations]
                  ] as const
                ).map(([direction, result]) =>
                  result ? (
                    <div
                      key={direction}
                      className="mt-2"
                      data-testid={`citation-discovery-${direction}`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold text-[var(--foreground)]">
                          {direction === 'references'
                            ? t('references.citation.referencesHeading')
                            : t('references.citation.citationsHeading')}
                        </span>
                        <span className="text-[10px] text-[var(--muted-foreground)]">
                          {result.status === 'unavailable'
                            ? t('references.citation.unavailable', { reason: result.error ?? '' })
                            : result.status === 'empty'
                              ? t('references.citation.empty')
                              : t('references.citation.examined', {
                                  examined: result.examined,
                                  total: result.total ?? result.examined,
                                  chinese: result.chineseCount
                                })}
                        </span>
                        {result.incomplete ? (
                          <span
                            className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] text-[var(--muted-foreground)]"
                            data-testid={`citation-discovery-${direction}-partial`}
                          >
                            {t('references.citation.incomplete')}
                          </span>
                        ) : null}
                      </div>
                      {result.candidates.length > 0 ? (
                        <ul className="mt-1 flex flex-col gap-1">
                          {result.candidates.map((candidate) => (
                            <li
                              key={candidate.openAlexId}
                              className="rounded border border-[var(--border)] px-2 py-1"
                              data-testid="citation-discovery-row"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <ExternalTextLink
                                  href={candidate.sourceUrl}
                                  className="min-w-0 text-[11px]"
                                >
                                  <span className="truncate">
                                    {candidate.title || candidate.doi || candidate.openAlexId}
                                  </span>
                                </ExternalTextLink>
                                <span className="shrink-0 text-[10px] text-[var(--muted-foreground)]">
                                  {candidate.year ?? ''}
                                </span>
                                {/* P12: only a node with a handle can become the centre. Without a DOI there
                                    is nothing to query, so the control is absent rather than dead. */}
                                {candidate.doi ? (
                                  <button
                                    type="button"
                                    className="shrink-0 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-50"
                                    data-testid="citation-graph-recenter"
                                    disabled={discoveryBusyId !== null}
                                    onClick={() => void handleExpandCitationNode(candidate)}
                                  >
                                    {t('references.citation.recenter')}
                                  </button>
                                ) : null}
                              </div>
                              <p className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                                {citationReasonCodes({
                                  direction: result.direction,
                                  candidate
                                })
                                  .map((code) => t(CITATION_REASON_KEYS[code]))
                                  .join(' · ')}
                                {candidate.doi ? ` · ${candidate.doi}` : ''}
                              </p>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null
                )}
              </div>
              <p className="mt-1 text-[10px] text-[var(--muted-foreground)]">
                {t('references.citation.costNote')}
              </p>
            </div>
          ) : null}

          {showPdfPicker ? (
            <div className="mx-4 mt-2 rounded-lg border border-[var(--border)] px-3 py-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-[var(--foreground)]">
                  {attachToReferenceId
                    ? t('references.pdfImport.titleAttach')
                    : t('references.pdfImport.titleBatch', { n: selectedPdfIds.length })}
                </p>
                {importProgress ? (
                  <span className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                    {importProgress.done}/{importProgress.total}
                    <button
                      type="button"
                      className={ghostClass}
                      onClick={() => {
                        cancelImportRef.current = true
                      }}
                    >
                      {t('references.pdfImport.stop')}
                    </button>
                  </span>
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={ghostClass}
                  data-testid="pdf-page-select-all"
                  disabled={visiblePdfIds.length === 0 || selectedOnPage === visiblePdfIds.length}
                  onClick={selectPage}
                >
                  {t('references.pdfImport.selectPage')}
                </button>
                <button
                  type="button"
                  className={ghostClass}
                  data-testid="pdf-page-clear"
                  disabled={selectedOnPage === 0}
                  onClick={clearPage}
                >
                  {t('references.pdfImport.deselectPage')}
                </button>
                {selectedPdfIds.length > 0 ? (
                  <span
                    className="text-[11px] text-[var(--muted-foreground)]"
                    data-testid="pdf-page-summary"
                  >
                    {t('references.pdfImport.pageSummary', {
                      selected: selectedPdfIds.length,
                      page: visiblePdfIds.length
                    })}
                  </span>
                ) : null}
              </div>{' '}
              <div className="mt-2 max-h-40 overflow-y-auto rounded border border-[var(--border)] p-1">
                {pdfLoading ? (
                  <p className="px-2 py-3 text-[11px] text-[var(--muted-foreground)]">…</p>
                ) : pdfCandidates.length === 0 ? (
                  <p className="px-2 py-3 text-[11px] text-[var(--muted-foreground)]">
                    {t('references.pdfImport.empty')}
                  </p>
                ) : (
                  pdfCandidates.map((candidate) => (
                    <label
                      key={candidate.id}
                      className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[11px] text-[var(--foreground)] hover:bg-[var(--border)]"
                    >
                      <input
                        type="checkbox"
                        checked={selectedPdfIds.includes(candidate.id)}
                        onChange={(event) => {
                          setSelectedPdfIds((current) =>
                            event.target.checked
                              ? [...current, candidate.id]
                              : current.filter((id) => id !== candidate.id)
                          )
                        }}
                      />
                      {candidate.name}
                    </label>
                  ))
                )}
              </div>
              <div className="mt-2 flex items-center gap-2">
                {attachToReferenceId ? (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={selectedPdfIds.length === 0 || importProgress !== null}
                    onClick={() => void handleAttachSelectedToRecord(attachToReferenceId)}
                  >
                    {t('references.pdfImport.attachSelected', { n: selectedPdfIds.length })}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={selectedPdfIds.length === 0 || importProgress !== null || !projectId}
                    onClick={() => {
                      if (projectId) void handleImportSelectedPdfs(projectId)
                    }}
                  >
                    {t('references.pdfImport.asNewRecords', { n: selectedPdfIds.length })}
                  </button>
                )}
                <button
                  type="button"
                  className={ghostClass}
                  disabled={importProgress !== null}
                  onClick={() => {
                    setShowPdfPicker(false)
                    setAttachToReferenceId(null)
                    setSelectedPdfIds([])
                    setPdfCandidates([])
                  }}
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : null}

          {fetched ? (
            <div className="mx-4 mt-2 flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--muted)] px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-[var(--foreground)]">
                  {fetched.title}
                </p>
                <p className="truncate text-[11px] text-[var(--muted-foreground)]">
                  {(fetched.authors ?? []).map((author) => author.name).join(', ')}
                  {fetched.year ? ` · ${fetched.year}` : ''}
                  {fetched.venue ? ` · ${fetched.venue}` : ''}
                </p>
              </div>
              <button type="button" className={buttonClass} onClick={() => void runAdd(fetched)}>
                <BookMarked className="size-3" aria-hidden="true" /> {t('references.addToLibrary')}
              </button>
            </div>
          ) : null}

          {showManual ? (
            <div className="mx-4 mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2">
              <input
                value={manualTitle}
                onChange={(event) => setManualTitle(event.target.value)}
                placeholder={t('references.manualTitlePlaceholder')}
                className="w-80 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
              />
              <input
                value={manualAuthors}
                onChange={(event) => setManualAuthors(event.target.value)}
                placeholder={t('references.manualAuthorsPlaceholder')}
                className="w-64 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
              />
              <input
                value={manualDoi}
                onChange={(event) => setManualDoi(event.target.value)}
                placeholder={t('references.manualDoiPlaceholder')}
                className="w-48 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
              />
              <input
                value={manualYear}
                onChange={(event) => setManualYear(event.target.value)}
                placeholder={t('references.manualYearPlaceholder')}
                className="w-20 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
              />
              <button
                type="button"
                className={buttonClass}
                onClick={() => {
                  const year = Number.parseInt(manualYear, 10)
                  void runAdd({
                    title: manualTitle,
                    authors: manualAuthors
                      .split(',')
                      .map((name) => name.trim())
                      .filter(Boolean)
                      .map((name) => ({ name })),
                    doi: manualDoi.trim() || undefined,
                    year: Number.isFinite(year) && manualYear.trim() !== '' ? year : undefined
                  })
                }}
                disabled={!manualTitle.trim()}
              >
                {t('references.add')}
              </button>
            </div>
          ) : null}

          {error ? (
            <p
              className="mx-4 mt-2 rounded bg-red-500/10 px-2 py-1 text-xs text-red-400"
              role="alert"
            >
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="mx-4 mt-2 rounded bg-emerald-500/10 px-2 py-1 text-xs text-emerald-400">
              {notice}
            </p>
          ) : null}

          {/* Body */}
          <div className="flex min-h-0 flex-1">
            {/* Collections */}
            <aside className="flex w-52 shrink-0 flex-col gap-1 overflow-y-auto border-r border-[var(--border)] p-2">
              <button
                type="button"
                onClick={() => selectCollection(null)}
                className={`rounded-md px-2 py-1 text-left text-xs ${
                  selectedCollectionId === null
                    ? 'bg-[var(--accent)]/15 font-medium text-[var(--accent)]'
                    : 'text-[var(--muted-foreground)] hover:bg-[var(--border)]'
                }`}
              >
                {t('references.allItems', { n: references.length })}
              </button>
              {collections.map((collection) => (
                <div key={collection.id} className="group/collection flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => selectCollection(collection.id)}
                    className={`min-w-0 flex-1 truncate rounded-md px-2 py-1 text-left text-xs ${
                      selectedCollectionId === collection.id
                        ? 'bg-[var(--accent)]/15 font-medium text-[var(--accent)]'
                        : 'text-[var(--muted-foreground)] hover:bg-[var(--border)]'
                    }`}
                  >
                    {collection.name}
                  </button>
                  <button
                    type="button"
                    className={`${ghostClass} shrink-0 opacity-0 transition-opacity group-hover/collection:opacity-100 focus-visible:opacity-100`}
                    title={t('references.collectionDeleteLabel', { name: collection.name })}
                    aria-label={t('references.collectionDeleteLabel', { name: collection.name })}
                    onClick={() => setPendingCollectionDeleteId(collection.id)}
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
              {pendingCollectionDelete ? (
                <div
                  role="group"
                  aria-label={t('references.collectionDeleteConfirm', {
                    name: pendingCollectionDelete.name
                  })}
                  className="rounded-md border border-[var(--border)] bg-[var(--accent)]/5 p-2"
                >
                  <p className="text-[10px] leading-snug text-[var(--muted-foreground)]">
                    {t('references.collectionDeleteConfirm', {
                      name: pendingCollectionDelete.name
                    })}
                  </p>
                  <div className="mt-1.5 flex gap-1">
                    <button
                      type="button"
                      className={ghostClass}
                      onClick={() => void handleDeleteCollection(pendingCollectionDelete)}
                    >
                      {t('common.delete')}
                    </button>
                    <button
                      type="button"
                      className={ghostClass}
                      onClick={() => setPendingCollectionDeleteId(null)}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              ) : null}
              <div className="mt-2 flex gap-1 border-t border-[var(--border)] pt-2">
                <input
                  value={newCollectionName}
                  onChange={(event) => setNewCollectionName(event.target.value)}
                  placeholder={t('references.collectionNewPlaceholder')}
                  className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !newCollectionName.trim() || !projectId) return
                    void window.api.references
                      .createCollection({ projectId, name: newCollectionName.trim() })
                      .then(() => {
                        setNewCollectionName('')
                        return refresh()
                      })
                  }}
                />
              </div>
            </aside>

            {/* Items */}
            <section className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-1.5">
                <span className="text-xs font-medium text-[var(--foreground)]">
                  {selectedCollectionId === null
                    ? t('references.allItems', { n: shownReferences.length })
                    : (collections.find((c) => c.id === selectedCollectionId)?.name ?? '')}
                </span>
                {selectedCollectionId === null ? null : (
                  <button
                    type="button"
                    className={`${ghostClass} ml-2`}
                    aria-pressed={showScreening}
                    title={t('references.screening.scopeHint')}
                    onClick={() => setShowScreening((current) => !current)}
                  >
                    {t('references.screening.title')}
                  </button>
                )}
                <button
                  type="button"
                  className={`${ghostClass} ml-2`}
                  aria-pressed={showJournalMetrics}
                  title={t('references.journalMetrics.hint')}
                  onClick={() => setShowJournalMetrics((current) => !current)}
                >
                  {t('references.journalMetrics.title')}
                </button>
                <button
                  type="button"
                  className={ghostClass}
                  onClick={() => void handleMergeDuplicates()}
                >
                  <RefreshCw className="size-3" aria-hidden="true" /> {t('references.dedupe')}
                </button>
                <select
                  className="ml-2 max-w-56 rounded border border-[var(--border)] bg-transparent px-1 py-0.5 text-[10px]"
                  aria-label={t('references.citationStyle')}
                  value={selectedStyleId}
                  onChange={(event) => setSelectedStyleId(event.target.value)}
                >
                  <optgroup label={t('references.builtinStyles')}>
                    {citationStyles
                      .filter((style) => style.source === 'builtin')
                      .map((style) => (
                        <option key={style.id} value={style.id}>
                          {styleLabelById.get(style.id) ?? style.label}
                        </option>
                      ))}
                  </optgroup>
                  {importedStyles.length > 0 ? (
                    <optgroup label={t('references.importedStyles')}>
                      {citationStyles
                        .filter((style) => style.source === 'imported')
                        .map((style) => (
                          <option key={style.id} value={style.id}>
                            {style.label}
                          </option>
                        ))}
                    </optgroup>
                  ) : null}
                </select>
                <select
                  className="ml-1 rounded border border-[var(--border)] bg-transparent px-1 py-0.5 text-[10px]"
                  aria-label={t('references.exportFormat')}
                  value={exportFormat}
                  onChange={(event) =>
                    setExportFormat(event.target.value as 'style' | 'bibtex' | 'ris')
                  }
                >
                  <option value="style">{t('references.formatStyle')}</option>
                  <option value="bibtex">BibTeX</option>
                  <option value="ris">RIS</option>
                </select>
                <button
                  type="button"
                  className={ghostClass}
                  onClick={() => void handleExportWithStyle()}
                >
                  <BookMarked className="size-3" aria-hidden="true" />{' '}
                  {t('references.exportAs', { format: exportFormatLabel })}
                </button>
                <button
                  type="button"
                  className={ghostClass}
                  disabled={styleBusy}
                  onClick={() => styleFileInputRef.current?.click()}
                >
                  <Plus className="size-3" aria-hidden="true" /> {t('references.importCsl')}
                </button>
                <input
                  ref={styleFileInputRef}
                  type="file"
                  accept=".csl,.xml,application/xml,text/xml"
                  className="hidden"
                  aria-label={t('references.importCsl')}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) void handleImportCitationStyle(file)
                  }}
                />
                <button
                  type="button"
                  className={ghostClass}
                  onClick={() =>
                    setCompareTarget((current) => (current ? null : (shownReferences[0] ?? null)))
                  }
                  disabled={shownReferences.length === 0}
                >
                  {t('references.compareStyles')}
                </button>
                <button
                  type="button"
                  className={ghostClass}
                  onClick={() => {
                    if (projectId) openPdfPicker(projectId, null)
                  }}
                >
                  <BookMarked className="size-3" aria-hidden="true" />{' '}
                  {t('references.pdfImport.open')}
                </button>
                <button
                  type="button"
                  className={ghostClass}
                  disabled={zoteroBusy}
                  onClick={() => zoteroFileInputRef.current?.click()}
                  data-slot="references-zotero-import"
                >
                  <Plus className="size-3" aria-hidden="true" /> {t('references.import.button')}
                </button>
                <input
                  ref={zoteroFileInputRef}
                  type="file"
                  accept=".json,.ris,.enw,.nbib,.txt,application/json,text/plain"
                  className="hidden"
                  aria-label={t('references.zotero.import')}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (file) void handleZoteroImport(file)
                  }}
                />
              </div>
              {importedStyles.length > 0 ? (
                <div className="border-b border-[var(--border)] px-3 py-1">
                  <p className="text-[10px] text-[var(--muted-foreground)]">
                    {t('references.importedStylesHint')}
                  </p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {importedStyles.map((style) => (
                      <li key={style.id} className="flex items-center gap-2 text-[10px]">
                        <span className="font-medium text-[var(--foreground)]">{style.label}</span>
                        <span className="text-[var(--muted-foreground)]">
                          {t('references.styleLicense', { license: style.license })}
                        </span>
                        {style.unsupported.length > 0 ? (
                          <span className="text-amber-400">
                            {t('references.styleUnsupported', {
                              names: style.unsupported.join(', ')
                            })}
                          </span>
                        ) : null}
                        {style.fidelity === 'partial' ? (
                          <span
                            className="text-amber-400"
                            title={t('references.citationWarning.fidelityPartial')}
                          >
                            {t('references.styleFidelity', {
                              fidelity: style.fidelityNotes.join(', ') || 'partial'
                            })}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className={ghostClass}
                          onClick={() => void handleRemoveCitationStyle(style.id)}
                        >
                          {t('references.removeStyle')}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {compareTarget ? (
                <div className="border-b border-[var(--border)] bg-[var(--accent)]/5 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--foreground)]">
                      {t('references.compareStylesTitle')} · {compareTarget.title}
                    </span>
                    <button
                      type="button"
                      className={ghostClass}
                      onClick={() => setCompareTarget(null)}
                    >
                      {t('references.close')}
                    </button>
                  </div>
                  <p className="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                    {t('references.compareStylesHint')}
                  </p>
                  <ul
                    className="mt-1 flex max-h-48 flex-col gap-1 overflow-y-auto"
                    data-testid="citation-style-comparison"
                  >
                    {compareCitationStyles(
                      citationItemFromReference(compareTarget),
                      citationStyles.map((style) => style.id),
                      { retrievedAt: todayIso() },
                      citationStyles
                    ).map((entry) => (
                      <li key={entry.styleId} className="text-[11px]">
                        <span className="font-medium text-[var(--foreground)]">
                          {styleLabelById.get(entry.styleId) ?? entry.styleLabel}
                        </span>
                        <p className="whitespace-pre-wrap text-[var(--muted-foreground)]">
                          {entry.text || t('references.compareEmpty')}
                        </p>
                        {entry.warnings.length > 0 ? (
                          <p className="text-[10px] text-amber-400">
                            {entry.warnings
                              .map((warning) => describeCitationWarning(warning, t))
                              .join('；')}
                          </p>
                        ) : null}
                        {missingFieldsFromWarnings(entry.warnings).length > 0 ? (
                          <p className="text-[10px] text-[var(--muted-foreground)]">
                            {t('references.compareMissingFields', {
                              fields: missingFieldsFromWarnings(entry.warnings).join(', ')
                            })}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {showJournalMetrics ? (
                <JournalMetricsPanel />
              ) : showScreening && selectedCollectionId !== null ? (
                <ReferencesScreeningPanel
                  // Re-keyed by collection: every piece of screening state belongs to exactly one
                  // collection, so switching collections starts from that collection's own reads.
                  key={selectedCollectionId}
                  projectId={projectId}
                  collectionId={selectedCollectionId}
                  collectionName={selectedCollectionName}
                  references={shownReferences}
                  onNotice={setNotice}
                  onError={setError}
                />
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto p-2">
                  {shownReferences.length === 0 ? (
                    <div className="py-10 text-center">
                      <p className="text-xs text-[var(--muted-foreground)]">
                        {selectedCollectionId === null
                          ? t('references.empty')
                          : t('references.collectionEmpty')}
                      </p>
                      {selectedCollectionId === null ? null : (
                        <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                          {t('references.collectionEmptyHint')}
                        </p>
                      )}
                    </div>
                  ) : (
                    <ul className="flex flex-col gap-1.5">
                      {shownReferences.map((reference) => (
                        <li
                          key={reference.id}
                          className="group rounded-lg border border-[var(--border)] px-3 py-2"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-xs font-medium leading-snug text-[var(--foreground)]">
                                {reference.title}
                              </p>
                              {/* The search says which field it hit, so a DOI match is not read as a title
                                  match. Absent when the box is empty: no query, no attribution to make. */}
                              {searchMatchesById.get(reference.id) ? (
                                <p
                                  className="mt-0.5 text-[10px] text-[var(--muted-foreground)]"
                                  data-testid="reference-search-match"
                                >
                                  {t('references.search.matchedIn', {
                                    fields:
                                      searchMatchesById
                                        .get(reference.id)
                                        ?.matches.map((match) => t(SEARCH_FIELD_KEYS[match.field]))
                                        .join(' · ') ?? ''
                                  })}
                                </p>
                              ) : null}
                              {/* B3: the reading mark, on the row it belongs to. A record with no stored
                                  value reads as unread, so the control shows the same state the filter counts. */}
                              <label className="mt-1 flex items-center gap-1 text-[10px] text-[var(--muted-foreground)]">
                                <select
                                  value={referenceReadingStatusOf(reference.readingStatus)}
                                  disabled={readingBusyId !== null}
                                  data-testid="reference-reading-status"
                                  onChange={(event) =>
                                    void handleSetReadingStatus(
                                      reference.id,
                                      event.target.value as ReferenceReadingStatus
                                    )
                                  }
                                  className="rounded border border-[var(--border)] bg-transparent px-1 py-0.5 text-[10px]"
                                >
                                  {REFERENCE_READING_STATUSES.map((value) => (
                                    <option key={value} value={value}>
                                      {t(READING_STATUS_KEYS[value])}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {/* B2: the walk starts from this row, so the row says whose network the
                                  panel is showing. Disabled while any walk runs — one keyless endpoint
                                  answers them all, and a second click would just queue behind it. */}
                              <button
                                type="button"
                                data-testid="reference-discover-citations"
                                disabled={!projectId || discoveryBusyId !== null}
                                onClick={() => void handleDiscoverCitations(reference)}
                                className="mt-1 inline-flex items-center gap-1 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-50"
                              >
                                <Network
                                  className={`size-3 ${discoveryBusyId === reference.id ? 'animate-pulse' : ''}`}
                                  aria-hidden="true"
                                />
                                {discoveryBusyId === reference.id
                                  ? t('references.citation.discovering')
                                  : t('references.citation.discover')}
                              </button>
                              {retractedByReferenceId.has(reference.id) ? (
                                <p
                                  className="mt-1 inline-flex items-center gap-1 rounded-full border border-danger-000/30 bg-danger-000/10 px-2 py-0.5 text-[10px] font-semibold text-danger-000"
                                  data-testid="reference-retracted-badge"
                                  title={t(
                                    EVIDENCE_LABEL_KEYS[
                                      retractedByReferenceId.get(reference.id)?.evidence ?? 'none'
                                    ]
                                  )}
                                >
                                  {t('references.integrity.retractedBadge')}
                                </p>
                              ) : null}
                              <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                                {reference.authors
                                  .slice(0, 3)
                                  .map((author) => author.name)
                                  .join(', ')}
                                {reference.authors.length > 3 ? ' et al.' : ''}
                                {reference.year ? ` · ${reference.year}` : ''}
                                {reference.venue ? ` · ${reference.venue}` : ''}
                                {reference.doi ? ` · ${reference.doi}` : ''}
                                {reference.provenance
                                  ? ` · ${t('references.provenanceBadge')}`
                                  : ''}
                              </p>
                              {/* IC26: the record's own notes. The column and the create path existed; this is
                                  the way to change them, so a reader's own annotation is editable and shown. */}
                              {notesEditingId === reference.id ? (
                                <div className="mt-1.5 flex flex-col gap-1">
                                  <textarea
                                    className="min-h-16 w-full rounded border border-[var(--border)] bg-transparent px-2 py-1 text-xs text-[var(--foreground)]"
                                    aria-label={t('references.notes')}
                                    placeholder={t('references.notesPlaceholder')}
                                    value={notesDraft}
                                    onChange={(event) => setNotesDraft(event.target.value)}
                                  />
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      className={ghostClass}
                                      disabled={notesSaving}
                                      onClick={() => void saveNotes(reference.id)}
                                    >
                                      {t('references.notesSave')}
                                    </button>
                                    <button
                                      type="button"
                                      className={ghostClass}
                                      onClick={() => setNotesEditingId(null)}
                                    >
                                      {t('common.cancel')}
                                    </button>
                                  </div>
                                </div>
                              ) : reference.notes ? (
                                <p className="mt-1 text-xs text-[var(--muted-foreground)] [text-wrap:pretty]">
                                  {reference.notes}
                                </p>
                              ) : null}
                              {/* IC25: the attachment history the repository already sends with the list. Its
                                  semantics decide the shape: `pdfVersions` holds the versions a later attachment
                                  DISPLACED (the current one lives on the record itself, named by the chip
                                  above), so the list starts at the first replacement and every entry in it is a
                                  replaced version. The rows are deliberately not clickable: there is no
                                  attachment-read channel yet, and a control that cannot open anything would be
                                  a dead one. */}
                              {reference.pdfVersions && reference.pdfVersions.length > 0 ? (
                                <ul
                                  className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-[var(--muted-foreground)]"
                                  data-testid="reference-attachment-history"
                                >
                                  {reference.pdfVersions.map((version) => (
                                    <li key={version.id} className="flex items-center gap-1">
                                      <span className="text-[var(--foreground)]">
                                        {t('references.attachmentReplacedOn').replace(
                                          '{date}',
                                          new Date(version.replacedAt ?? version.attachedAt)
                                            .toISOString()
                                            .slice(0, 10)
                                        )}
                                      </span>
                                      <span>
                                        {t('references.attachmentAttachedOn').replace(
                                          '{date}',
                                          new Date(version.attachedAt).toISOString().slice(0, 10)
                                        )}
                                      </span>
                                      <span className="rounded border border-[var(--border)] px-1">
                                        {version.contentHash
                                          ? version.contentHash.slice(0, 8)
                                          : version.managedFileId.slice(-8)}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                              <button
                                type="button"
                                className={ghostClass}
                                disabled={citedBusyId === reference.id}
                                aria-pressed={Boolean(reference.citedAt)}
                                title={
                                  reference.citedAt
                                    ? t('references.unmarkCited')
                                    : t('references.markCited')
                                }
                                onClick={() => void toggleCited(reference)}
                              >
                                {reference.citedAt
                                  ? t('references.citedBadge')
                                  : t('references.markCited')}
                              </button>
                              <button
                                type="button"
                                className={ghostClass}
                                title={t('references.notes')}
                                onClick={() => {
                                  setNotesEditingId(reference.id)
                                  setNotesDraft(reference.notes ?? '')
                                }}
                              >
                                {t('references.notes')}
                              </button>
                              {reference.pdfManagedFileId ? (
                                <span className="flex items-center gap-1 rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                                  PDF · {t('references.attachmentCurrent')} ·{' '}
                                  {reference.pdfManagedFileId.slice(-8)}
                                  <button
                                    type="button"
                                    title={t('references.detachPdf')}
                                    onClick={() => void handleDetachPdf(reference.id)}
                                  >
                                    <X className="size-3" aria-hidden="true" />
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className={ghostClass}
                                  title={t('references.attachPdf')}
                                  onClick={() => {
                                    if (projectId) openPdfPicker(projectId, reference.id)
                                  }}
                                >
                                  {t('settings.fileTypePdf')}
                                </button>
                              )}
                              <button
                                type="button"
                                className={ghostClass}
                                title={t('references.copyInStyle', {
                                  style: styleLabelById.get(selectedStyleId) ?? ''
                                })}
                                onClick={() => void handleCopyInStyle(reference)}
                              >
                                {t('references.copyCitation')}
                              </button>
                              <button
                                type="button"
                                className={ghostClass}
                                title={t('references.compareStyles')}
                                onClick={() =>
                                  setCompareTarget((current) =>
                                    current?.id === reference.id ? null : reference
                                  )
                                }
                              >
                                {t('references.compareStyles')}
                              </button>
                              {collections.length > 0 ? (
                                <select
                                  className="max-w-24 rounded border border-[var(--border)] bg-transparent px-1 py-0.5 text-[10px]"
                                  aria-label={t('references.manualAdd')}
                                  data-testid="reference-collection-select"
                                  defaultValue=""
                                  onChange={(event) => {
                                    if (event.target.value) {
                                      void handleAddToCollection(reference.id, event.target.value)
                                    }
                                  }}
                                >
                                  <option value="" disabled>
                                    {t('references.collectionNewPlaceholder')}
                                  </option>
                                  {collections.map((collection) => (
                                    <option key={collection.id} value={collection.id}>
                                      {collection.name}
                                    </option>
                                  ))}
                                </select>
                              ) : null}
                              {selectedCollectionId === null ? null : (
                                <button
                                  type="button"
                                  className={ghostClass}
                                  title={t('references.collectionRemoveItem', {
                                    name: selectedCollectionName
                                  })}
                                  onClick={() =>
                                    void handleRemoveFromCollection(reference, selectedCollectionId)
                                  }
                                >
                                  {t('references.collectionRemoveShort')}
                                </button>
                              )}
                              <button
                                type="button"
                                className={ghostClass}
                                title={t('references.removeReference')}
                                onClick={() => {
                                  void window.api.references.remove(reference.id).then(refresh)
                                }}
                              >
                                <X className="size-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
