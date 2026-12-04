import {
  createIpcHandlerInstallationScope,
  ipcMainHandle,
  type IpcHandlerInstallation
} from '../ipc-handler-registry'
import { getProjectDbClient } from '../projects/prisma-client'
import { resolveStorageRoot } from '../storage-root'

import type { ReferenceIntegritySummary } from '../../shared/references-integrity'
import type { ReferenceReadingStatus } from '../../shared/references-reading'
import type {
  CitationDirection,
  CitationDiscoveryResult
} from '../../shared/references-citation-discovery'
import type {
  AddReferenceResult,
  CollectionItem,
  CreateReferenceCollectionInput,
  CreateReferenceInput,
  Reference,
  ReferenceCollection
} from '../../shared/references'
import type {
  AppendScreeningRuleRevisionInput,
  AppendScreeningRuleRevisionResult,
  CancelScreeningRunResult,
  ClearScreeningOverrideResult,
  ScreeningBatchOverrideRequest,
  ScreeningBatchOverrideResult,
  ScreeningCollectionSnapshot,
  ScreeningItemView,
  ScreeningOverrideRequest,
  ScreeningRuleRevision,
  StartScreeningRunInput,
  StartScreeningRunResult
} from '../../shared/references-screening'
import type { ImportedCitationStyle } from '../../shared/citation/csl'
import type {
  JournalMetricImportRequest,
  JournalMetricImportResult
} from '../../shared/journal-metrics'
import type { JournalMetricLibrary } from '../../shared/journal-metrics-overview'
import type {
  JournalAliasUnbindRequest,
  JournalAliasUnbindResult,
  JournalMergeRequest,
  JournalMergeResult
} from '../../shared/journal-merge'
import { fetchReferenceByIdentifier, type IdentifierKind } from './service'
import { createPdfDoiImportOwner, type PdfDocumentPorts } from './pdf-doi-owner'
import type { PdfDoiImportResult } from './pdf-doi-import'
import { ReferenceRepository } from './repository'
import { ReferenceService } from './service'
import { createJournalMetricImportOwner } from './journal-metric-import'
import { JournalRepository, type JournalClient } from './journal-repository'
import { CitationStyleRepository, type CitationStyleClient } from './citation-style-repository'
import { CitationStyleService, type CitationStyleImportResult } from './citation-style-service'
import { ScreeningRunnerUnavailableError, ScreeningService } from './screening-service'
import type { ScreeningModelRunner } from './screening-engine'
import type { ScreeningFullTextReader } from './screening-full-text-cache'
import { ScreeningRepository } from './screening-repository'
import { checkDoiIntegrity } from './doi-integrity'
import { discoverCitations } from './citation-discovery'
import { CitationNodeRegistry } from './citation-node-registry'

// Renderer-callable surface of the project reference library (v1.51).
export type ReferencesHandlers = {
  list(projectId: string): Promise<Reference[]>
  add(input: CreateReferenceInput): Promise<AddReferenceResult>
  remove(id: string): Promise<void>
  listCollections(projectId: string): Promise<ReferenceCollection[]>
  createCollection(input: CreateReferenceCollectionInput): Promise<ReferenceCollection>
  deleteCollection(id: string): Promise<void>
  addToCollection(collectionId: string, referenceId: string): Promise<CollectionItem>
  removeFromCollection(collectionId: string, referenceId: string): Promise<void>
  merge(keeperId: string, duplicateIds: readonly string[]): Promise<Reference>
  fetchByIdentifier(kind: IdentifierKind, identifier: string): Promise<CreateReferenceInput | null>
  // DOI integrity (B1): check every DOI-bearing reference in a project, persist each verdict, and return
  // what is still unknown in the three shapes an export has to distinguish.
  checkIntegrity(projectId: string): Promise<{
    checked: number
    unavailable: number
    retracted: number
    gaps: ReadonlyArray<{ citationKey: string; doi: string; reason: string }>
  }>
  // The export gate's read: no network, so one click cannot turn into tens of Crossref round-trips.
  readIntegritySummary(projectId: string): Promise<ReferenceIntegritySummary>
  // B2: walk one direction from ONE stored record. The surface passes identity (project + record +
  // direction) and the main process resolves the DOI from its own store — a surface that could name the
  // query target would be borrowing this process's outbound access for anything it liked.
  discoverCitations(
    projectId: string,
    referenceId: string,
    direction: CitationDirection
  ): Promise<CitationDiscoveryResult>
  // P12: re-centre the citation graph on a node a walk already surfaced. The handle — not a DOI — is what
  // the surface passes, and only handles this process returned in THIS project are accepted (see
  // citation-node-registry.ts): the graph can be walked outward, but the renderer still cannot name a query
  // target. An unknown handle is a refusal with a named reason, never a silent empty graph.
  expandCitationNode(
    projectId: string,
    openAlexId: string,
    direction: CitationDirection
  ): Promise<CitationDiscoveryResult>
  // Imports the references a PDF cites, by reading the DOIs off its pages (3.4).
  importDoisFromPdf(projectId: string, pdfPath: string, limit?: number): Promise<PdfDoiImportResult>
  attachPdf(referenceId: string, pdfManagedFileId: string | null): Promise<Reference>
  detachPdf(referenceId: string): Promise<Reference>
  // IC26: the record's own notes. The column, the create path and the list projection all existed; there was
  // simply no way to change them on an existing record.
  setNotes(referenceId: string, notes: string): Promise<Reference>
  // B3: the reader's queue state (unread / reading / read). Returns the re-read record, like setNotes.
  setReadingStatus(referenceId: string, status: ReferenceReadingStatus): Promise<Reference>
  // v2.6.0 A2: a citation is a fact recorded on the record — when it was declared cited, and by
  // which session. Both come back as the re-read record, so the surface shows what landed.
  markCited(referenceId: string, sessionId?: string): Promise<Reference>
  clearCited(referenceId: string): Promise<Reference>
  // Journal metric import (R2): one downloaded publisher table in, one outcome per row out — imported, or
  // skipped with a named reason. Nothing is dropped silently, and no row without a year and a source lands.
  importJournalMetrics(input: JournalMetricImportRequest): Promise<JournalMetricImportResult>
  // The screening view's read path (R2-U3): journals + every claim in one call; the renderer applies the
  // filter with the shared pure function, so a filter change costs no round trip.
  listJournalMetrics(): Promise<JournalMetricLibrary>
  // Aliases and the explicit merge (R2-U4): merging two journals re-attributes their metrics and references
  // and keeps the source's spelling as an alias — never a fuzzy/automatic merge, and every refusal is named.
  mergeJournals(input: JournalMergeRequest): Promise<JournalMergeResult>
  // The merge's other half, and only that half: a spelling a merge created can be released again, so the
  // name stops resolving here and can be used afresh. The metrics and references the merge moved stay where
  // it put them — the row carries no former owner to move back — and the result says so.
  removeJournalAlias(input: JournalAliasUnbindRequest): Promise<JournalAliasUnbindResult>
  // IC29: a reader's own correction is an append, not an edit — the table is append-only so that what the
  // source originally said stays readable beside the correction (and the repository enforces the doctrine:
  // a missing value is not a zero, and an undated or unsourced number is refused outright).
  appendJournalMetric(input: {
    journalId: string
    kind: string
    value: string
    year: number
    source: string
    note?: string
  }): Promise<{ id: string }>
  // Every claim ever made about one journal, newest year first inside each kind.
  listJournalClaims(
    journalId: string
  ): Promise<{ kind: string; value: string; year: number; source: string; fetchedAt: number }[]>
  // Citation-style layer (v1.65): imported CSL styles live application-wide; the renderer merges
  // them with the built-in styles and formats locally.
  listCitationStyles(): Promise<ImportedCitationStyle[]>
  importCitationStyle(input: { fileName: string; xml: string }): Promise<CitationStyleImportResult>
  removeCitationStyle(styleId: string): Promise<void>
  // Literature screening (v1.77): one collection's triage against a versioned rule set. The reads keep
  // the AI verdict and the human override apart; the writes are append-only (a rule change is a new
  // revision) and layered (an override never rewrites the verdict it overrides).
  getScreening(collectionId: string): Promise<ScreeningCollectionSnapshot>
  listScreeningRuleRevisions(collectionId: string): Promise<ScreeningRuleRevision[]>
  appendScreeningRuleRevision(
    input: AppendScreeningRuleRevisionInput
  ): Promise<AppendScreeningRuleRevisionResult>
  startScreeningRun(input: StartScreeningRunInput): Promise<StartScreeningRunResult>
  cancelScreeningRun(collectionId: string): Promise<CancelScreeningRunResult>
  setScreeningOverride(input: ScreeningOverrideRequest): Promise<ScreeningItemView>
  setScreeningOverrides(input: ScreeningBatchOverrideRequest): Promise<ScreeningBatchOverrideResult>
  clearScreeningOverride(
    collectionId: string,
    referenceId: string
  ): Promise<ClearScreeningOverrideResult>
}

// The pieces of the screening layer that can only be created later in the composition root: the model
// runner (which lives beside the agent runtime) and the reader that turns a record's attached managed
// file into body text (which lives beside the PDF service). Binding them late is the same seam the PDF
// reader uses below — until they are bound, the surface reports a named failure instead of pretending
// a pass ran.
export type ReferencesScreeningPorts = {
  runner: () => ScreeningModelRunner
  readFullText: ScreeningFullTextReader
  beginPass?: () => void
}

export type ReferencesIpcModule = {
  handlers: ReferencesHandlers
  service: ReferenceService
  screening: ScreeningService
  // Bound by the composition root once the PDF reader exists (see createReferencesIpcModule).
  bindPdfPorts: (ports: PdfDocumentPorts) => void
  bindScreening: (ports: ReferencesScreeningPorts) => void
}

const createDefaultReferenceRepository = (): ReferenceRepository =>
  new ReferenceRepository(() => getProjectDbClient(resolveStorageRoot()))

// How long a stored DOI-integrity verdict is taken at face value. Crossref notices arrive months after a
// paper is flagged, so a verdict is a dated observation, not a permanent fact: past this horizon the
// export gate reports the record as `stale` (re-check it) rather than quoting a year-old clean reading.
const INTEGRITY_VERDICT_MAX_AGE_DAYS = 365

// Same lazy-client seam for the screening store: it lives in the same project database, so a
// schema-ensure failure can recover exactly like the reference library does.
const createDefaultScreeningRepository = (): ScreeningRepository =>
  new ScreeningRepository(() => getProjectDbClient(resolveStorageRoot()))

// Same lazy-client seam for the citation-style store: it lives in the project database, so a
// schema-ensure failure can recover exactly like the reference library does.
const createDefaultCitationStyleRepository = (): CitationStyleRepository =>
  new CitationStyleRepository(
    async () => (await getProjectDbClient(resolveStorageRoot())) as unknown as CitationStyleClient
  )

// Same lazy-client seam for the journal store: it lives in the same project database, so a schema-ensure
// failure can recover exactly like the reference library does.
const createDefaultJournalRepository = (): JournalRepository =>
  new JournalRepository({
    getClient: async () =>
      (await getProjectDbClient(resolveStorageRoot())) as unknown as JournalClient
  })

// Constructs the references module without installing an Electron transport (same seam as compute).
export const createReferencesIpcModule = (
  repository: ReferenceRepository = createDefaultReferenceRepository(),
  options: {
    resolvePdfFingerprint?: (projectId: string, managedFileId: string) => Promise<string | null>
  } = {},
  citationStyleRepository: CitationStyleRepository = createDefaultCitationStyleRepository(),
  screeningRepository: ScreeningRepository = createDefaultScreeningRepository(),
  journalRepository: JournalRepository = createDefaultJournalRepository()
): ReferencesIpcModule => {
  const service = new ReferenceService(repository, options)
  const citationStyles = new CitationStyleService(citationStyleRepository)
  const journalMetrics = createJournalMetricImportOwner({ journals: journalRepository })
  // Per-process, per-project: what the walks in this session returned. Not persisted on purpose —
  // a node map is a view of one session's reading, not a stored claim about the literature.
  const citationNodes = new CitationNodeRegistry()
  // Long-lived holders for the two late-bound collaborators of the screening layer (see
  // ReferencesScreeningPorts). Until they are bound the surface says so: a snapshot reports
  // runnerAvailable: false, and starting a pass fails with a named error instead of opening a run
  // whose items could never be decided.
  const screeningHolder: { ports?: ReferencesScreeningPorts } = {}
  const screening = new ScreeningService({
    repository: screeningRepository,
    references: {
      listCollectionReferences: (collectionId) =>
        repository.listReferencesByCollection(collectionId),
      getReference: (referenceId) => repository.getReference(referenceId)
    },
    fullText: async (reference) =>
      screeningHolder.ports ? screeningHolder.ports.readFullText(reference) : null,
    runner: () => {
      const ports = screeningHolder.ports
      if (!ports) throw new ScreeningRunnerUnavailableError()
      return ports.runner()
    },
    beginPass: () => screeningHolder.ports?.beginPass?.()
  })
  // The PDF reader lives in the settings/pdf module and is created later in the composition root, so it
  // arrives through a holder rather than forcing the creation order. Until it is bound, the import
  // reports a named failure instead of pretending a document was read.
  const pdfHolder: { ports?: PdfDocumentPorts } = {}
  const pdfDoi = createPdfDoiImportOwner({
    pdf: {
      open: async (path, projectId) => {
        if (!pdfHolder.ports) throw new Error('The PDF reader is not available yet.')
        return pdfHolder.ports.open(path, projectId)
      },
      pages: async (docId, start, end) => {
        if (!pdfHolder.ports) throw new Error('The PDF reader is not available yet.')
        return pdfHolder.ports.pages(docId, start, end)
      }
    },
    references: {
      resolveByIdentifier: async (kind, identifier, projectId) => {
        const draft = await fetchReferenceByIdentifier(kind, identifier)
        return draft ? { ...draft, projectId } : undefined
      },
      // The library's add call reports the created record or the records it collided with; the import
      // only needs to know which of the two happened and which reference it maps to.
      addReference: async (input) => {
        const result = await service.addReference(input)
        return result.status === 'created'
          ? { status: 'created' as const, referenceId: result.reference.id }
          : { status: 'duplicate' as const, referenceId: result.duplicateOf[0]?.id ?? '' }
      }
    }
  })
  const handlers: ReferencesHandlers = {
    list: (projectId) => service.listReferences(projectId),
    add: (input) => service.addReference(input),
    remove: (id) => service.deleteReference(id),
    listCollections: (projectId) => service.listCollections(projectId),
    createCollection: (input) => service.createCollection(input),
    deleteCollection: (id) => service.deleteCollection(id),
    addToCollection: (collectionId, referenceId) =>
      service.addToCollection(collectionId, referenceId),
    removeFromCollection: (collectionId, referenceId) =>
      service.removeFromCollection(collectionId, referenceId),
    merge: (keeperId, duplicateIds) => service.mergeReferences(keeperId, duplicateIds),
    fetchByIdentifier: (kind, identifier) => fetchReferenceByIdentifier(kind, identifier),
    // Sequential on purpose: Crossref's public API has no key here, so this walks the list one DOI at a
    // time and stores each verdict as it lands. A failure to reach Crossref stays `unavailable` in the
    // record and in the summary — an export must not read it as "nothing found".
    checkIntegrity: async (projectId) => {
      const references = await repository.listReferences(projectId)
      let checked = 0
      let unavailable = 0
      let retracted = 0
      for (const reference of references) {
        const doi = reference.doi?.trim()
        if (!doi) continue
        const result = await checkDoiIntegrity(doi, { fetchImpl: fetch })
        await repository.recordDoiIntegrity(reference.id, result)
        checked += 1
        if (result.status === 'unavailable') unavailable += 1
        if (result.status === 'retracted') retracted += 1
      }
      const gaps = await repository.listIntegrityGaps(projectId)
      return {
        checked,
        unavailable,
        retracted,
        gaps: gaps.map((gap) => ({
          citationKey: gap.citationKey,
          doi: gap.doi,
          reason: gap.reason
        }))
      }
    },
    // The gate reads stored verdicts only — no network here. The horizon matters: without one the
    // `stale` gap class could never be produced, and an export would silently speak in two classes while
    // claiming three. A verdict older than a year is reported as stale rather than assumed current.
    readIntegritySummary: (projectId) =>
      repository.summarizeIntegrity(projectId, { maxAgeDays: INTEGRITY_VERDICT_MAX_AGE_DAYS }),
    // B2: the DOI is read from OUR record, never from the caller. A record that is not in this project is
    // a named refusal rather than an empty answer — the two would otherwise look the same on screen.
    discoverCitations: async (projectId, referenceId, direction) => {
      const references = await repository.listReferences(projectId)
      const reference = references.find((entry) => entry.id === referenceId)
      if (!reference) {
        return {
          status: 'unavailable',
          direction,
          referenceId,
          doi: '',
          total: null,
          examined: 0,
          candidates: [],
          chineseCount: 0,
          sourceUrl: '',
          checkedAt: new Date().toISOString(),
          incomplete: false,
          error: 'this record is not in the requested project'
        }
      }
      const result = await discoverCitations({
        referenceId: reference.id,
        doi: reference.doi ?? '',
        direction,
        fetchImpl: fetch
      })
      // Whatever this walk surfaced becomes expandable; nothing else does.
      citationNodes.remember(projectId, result.candidates)
      return result
    },
    expandCitationNode: async (projectId, openAlexId, direction) => {
      const node = citationNodes.get(projectId, openAlexId)
      if (!node) {
        return {
          status: 'unavailable',
          direction,
          referenceId: `openalex:${openAlexId}`,
          doi: '',
          total: null,
          examined: 0,
          candidates: [],
          chineseCount: 0,
          sourceUrl: '',
          checkedAt: new Date().toISOString(),
          incomplete: false,
          error:
            'this node was not surfaced by a citation walk in this project, so there is no handle to expand'
        }
      }
      const result = await discoverCitations({
        referenceId: `openalex:${openAlexId}`,
        doi: node.doi,
        direction,
        fetchImpl: fetch
      })
      citationNodes.remember(projectId, result.candidates)
      return result
    },
    importDoisFromPdf: (projectId, pdfPath, limit) =>
      pdfDoi.importFromPdf(projectId, pdfPath, limit === undefined ? {} : { limit }),
    attachPdf: (referenceId, pdfManagedFileId) => service.attachPdf(referenceId, pdfManagedFileId),
    detachPdf: (referenceId) => service.detachPdf(referenceId),
    setNotes: (referenceId, notes) => service.setNotes(referenceId, notes),
    setReadingStatus: (referenceId, status) => service.setReadingStatus(referenceId, status),
    markCited: (referenceId, sessionId) => service.markCited(referenceId, sessionId),
    clearCited: (referenceId) => service.clearCited(referenceId),
    importJournalMetrics: (input) => journalMetrics.importMetrics(input),
    // Read side of the same store: one call for the whole library, filtered in the renderer (see the shared
    // pure view), so changing a filter never waits on the main process.
    listJournalMetrics: () => journalRepository.listJournalsWithMetrics(),
    // The merge is the store's own write: no owner layer sits between the user's decision and the rewrite, so
    // there is nowhere for a second interpretation of "the same journal" to creep in.
    mergeJournals: (input) => journalRepository.mergeJournals(input),
    // Straight to the store, like the merge above: releasing a name is the user's decision, and there is no
    // owner layer that could reinterpret which alias was meant.
    removeJournalAlias: (input) => journalRepository.removeJournalAlias(input),
    appendJournalMetric: (input) => journalRepository.appendMetric(input),
    listJournalClaims: async (journalId) =>
      (await journalRepository.listMetrics(journalId)).map((claim) => ({
        kind: claim.kind,
        value: claim.value,
        year: claim.year,
        source: claim.source,
        // A Date does not survive the bridge as a Date; the renderer only prints the day.
        fetchedAt: claim.fetchedAt.getTime()
      })),
    listCitationStyles: () => citationStyles.listStyles(),
    importCitationStyle: (input) => citationStyles.importStyle(input),
    removeCitationStyle: (styleId) => citationStyles.removeStyle(styleId),
    getScreening: (collectionId) => screening.snapshot(collectionId),
    listScreeningRuleRevisions: (collectionId) => screening.listRuleRevisions(collectionId),
    appendScreeningRuleRevision: (input) => screening.appendRuleRevision(input),
    startScreeningRun: (input) => screening.startRun(input),
    cancelScreeningRun: (collectionId) => screening.cancelRun(collectionId),
    setScreeningOverride: (input) => screening.setOverride(input),
    setScreeningOverrides: (input) => screening.setOverrides(input),
    clearScreeningOverride: (collectionId, referenceId) =>
      screening.clearOverride(collectionId, referenceId)
  }
  return {
    handlers,
    service,
    screening,
    bindPdfPorts: (ports) => {
      pdfHolder.ports = ports
    },
    bindScreening: (ports) => {
      screeningHolder.ports = ports
    }
  }
}

// Installs the renderer-callable Electron adapter over a references module.
export const installReferencesIpcHandlers = (
  module: ReferencesIpcModule
): IpcHandlerInstallation => {
  const scope = createIpcHandlerInstallationScope()
  try {
    const { handlers } = module
    ipcMainHandle('references:list', (_event, projectId: string) => handlers.list(projectId))
    ipcMainHandle('references:add', (_event, input: CreateReferenceInput) => handlers.add(input))
    ipcMainHandle('references:check-integrity', (_event, projectId: string) =>
      handlers.checkIntegrity(projectId)
    )
    ipcMainHandle('references:read-integrity-summary', (_event, projectId: string) =>
      handlers.readIntegritySummary(projectId)
    )
    ipcMainHandle(
      'references:discover-citations',
      (_event, projectId: string, referenceId: string, direction: CitationDirection) =>
        handlers.discoverCitations(projectId, referenceId, direction)
    )
    // P12: the graph's second step. Without this line the channel exists in the catalog and the preload
    // surface but no ipcMain handler answers it — the real window then reports "No handler registered",
    // which is precisely how this was found (the e2e clicked the button, the unit tests never did).
    ipcMainHandle(
      'references:expand-citation-node',
      (_event, projectId: string, openAlexId: string, direction: CitationDirection) =>
        handlers.expandCitationNode(projectId, openAlexId, direction)
    )
    ipcMainHandle('references:remove', (_event, id: string) => handlers.remove(id))
    ipcMainHandle('references:list-collections', (_event, projectId: string) =>
      handlers.listCollections(projectId)
    )
    ipcMainHandle('references:create-collection', (_event, input: CreateReferenceCollectionInput) =>
      handlers.createCollection(input)
    )
    ipcMainHandle('references:delete-collection', (_event, id: string) =>
      handlers.deleteCollection(id)
    )
    ipcMainHandle(
      'references:add-to-collection',
      (_event, collectionId: string, referenceId: string) =>
        handlers.addToCollection(collectionId, referenceId)
    )
    ipcMainHandle(
      'references:import-dois-from-pdf',
      (_event, projectId: string, pdfPath: string, limit?: number) =>
        handlers.importDoisFromPdf(projectId, pdfPath, limit)
    )
    ipcMainHandle(
      'references:remove-from-collection',
      (_event, collectionId: string, referenceId: string) =>
        handlers.removeFromCollection(collectionId, referenceId)
    )
    ipcMainHandle('references:merge', (_event, keeperId: string, duplicateIds: string[]) =>
      handlers.merge(keeperId, duplicateIds)
    )
    ipcMainHandle(
      'references:fetch-by-identifier',
      (_event, kind: IdentifierKind, identifier: string) =>
        handlers.fetchByIdentifier(kind, identifier)
    )
    ipcMainHandle(
      'references:attach-pdf',
      (_event, referenceId: string, pdfManagedFileId: string | null) =>
        handlers.attachPdf(referenceId, pdfManagedFileId)
    )
    ipcMainHandle('references:detach-pdf', (_event, referenceId: string) =>
      handlers.detachPdf(referenceId)
    )
    ipcMainHandle('references:set-notes', (_event, referenceId: string, notes: string) =>
      handlers.setNotes(referenceId, notes)
    )
    ipcMainHandle(
      'references:set-reading-status',
      (_event, referenceId: string, status: ReferenceReadingStatus) =>
        handlers.setReadingStatus(referenceId, status)
    )
    // v2.6.0 A2 shipped the citation mark to the window and to the application-command group, but never
    // registered it here — `window.api.references.markCited` would have answered "No handler registered".
    // Found by the family-wide wiring check that P12 added (it reported exactly these two channels missing).
    ipcMainHandle('references:mark-cited', (_event, referenceId: string, sessionId?: string) =>
      handlers.markCited(referenceId, sessionId)
    )
    ipcMainHandle('references:clear-cited', (_event, referenceId: string) =>
      handlers.clearCited(referenceId)
    )
    ipcMainHandle(
      'references:import-journal-metrics',
      (_event, input: JournalMetricImportRequest) => handlers.importJournalMetrics(input)
    )
    ipcMainHandle('references:list-journal-metrics', () => handlers.listJournalMetrics())
    ipcMainHandle('references:merge-journals', (_event, input: JournalMergeRequest) =>
      handlers.mergeJournals(input)
    )
    ipcMainHandle('references:remove-journal-alias', (_event, input: JournalAliasUnbindRequest) =>
      handlers.removeJournalAlias(input)
    )
    ipcMainHandle(
      'references:append-journal-metric',
      (_event, input: Parameters<ReferencesHandlers['appendJournalMetric']>[0]) =>
        handlers.appendJournalMetric(input)
    )
    ipcMainHandle('references:list-journal-claims', (_event, journalId: string) =>
      handlers.listJournalClaims(journalId)
    )
    ipcMainHandle('references:list-citation-styles', () => handlers.listCitationStyles())
    ipcMainHandle(
      'references:import-citation-style',
      (_event, input: { fileName: string; xml: string }) => handlers.importCitationStyle(input)
    )
    ipcMainHandle('references:remove-citation-style', (_event, styleId: string) =>
      handlers.removeCitationStyle(styleId)
    )
    ipcMainHandle('references:get-screening', (_event, collectionId: string) =>
      handlers.getScreening(collectionId)
    )
    ipcMainHandle('references:list-screening-rule-revisions', (_event, collectionId: string) =>
      handlers.listScreeningRuleRevisions(collectionId)
    )
    ipcMainHandle(
      'references:append-screening-rule-revision',
      (_event, input: AppendScreeningRuleRevisionInput) =>
        handlers.appendScreeningRuleRevision(input)
    )
    ipcMainHandle('references:start-screening-run', (_event, input: StartScreeningRunInput) =>
      handlers.startScreeningRun(input)
    )
    ipcMainHandle('references:cancel-screening-run', (_event, collectionId: string) =>
      handlers.cancelScreeningRun(collectionId)
    )
    ipcMainHandle('references:set-screening-override', (_event, input: ScreeningOverrideRequest) =>
      handlers.setScreeningOverride(input)
    )
    ipcMainHandle(
      'references:set-screening-overrides',
      (_event, input: ScreeningBatchOverrideRequest) => handlers.setScreeningOverrides(input)
    )
    ipcMainHandle(
      'references:clear-screening-override',
      (_event, collectionId: string, referenceId: string) =>
        handlers.clearScreeningOverride(collectionId, referenceId)
    )
    return scope.complete()
  } catch (error) {
    scope.rollback()
    throw error
  }
}

export { createDefaultReferenceRepository }
export type { AddReferenceResult } from '../../shared/references'
