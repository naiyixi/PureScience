/** The four fields a verdict needs; `Reference` (shared/references) satisfies it structurally, so callers
 *  pass records as read and tests build only what they assert. */
export type CitationLibraryRecord = {
  citationKey: string
  id: string
  title: string
  year?: number | undefined
  venue?: string | undefined
}

// Draft citation placeholders (`{{cite:key}}`) are the one token a document skeleton leaves for its
// author: the key names a library record, the record carries the real citation. Nothing in the app read
// that token before this module, so a placeholder that lost its key — or a key the project's library
// never had — stayed invisible until a reader happened to notice, while the draft still looked complete.
//
// This module is pure and offline: it parses the document and compares it with records the caller has
// already read. Reading the library is the caller's job, so opening a draft costs no IPC by itself.

export type DraftCitationMalformed = {
  reason: 'empty-key'
  raw: string
  line: number
}

export type DraftCitationKey = {
  key: string
  count: number
  /** 1-based line numbers, in reading order, one entry per occurrence. */
  lines: number[]
}

export type DraftCitationScan = {
  occurrences: number
  keys: DraftCitationKey[]
  malformed: DraftCitationMalformed[]
}

export type DraftCitationVerdict = DraftCitationKey & {
  /** The library record this key names, or undefined when the library has no such key. */
  reference: { id: string; title: string; year?: number; venue?: string } | undefined
}

export type DraftCitationReport = {
  occurrences: number
  linked: DraftCitationVerdict[]
  unlinked: DraftCitationVerdict[]
  malformed: DraftCitationMalformed[]
}

/** `{{cite:key}}`; the key itself must be non-empty and free of whitespace and braces (the same shape
 *  `resources/skills/zh-clinical-documents/scripts/render_template.py --check` enforces). */
const PLACEHOLDER = /\{\{cite:([^{}]*)\}\}/g
const WELL_FORMED_KEY = /^[^\s{}]+$/

export const scanDraftCitations = (content: string): DraftCitationScan => {
  const byKey = new Map<string, DraftCitationKey>()
  const malformed: DraftCitationMalformed[] = []
  let occurrences = 0

  const lines = content.split('\n')
  lines.forEach((text, index) => {
    const line = index + 1
    for (const match of text.matchAll(PLACEHOLDER)) {
      const raw = match[0]
      const key = match[1].trim()
      if (!WELL_FORMED_KEY.test(key)) {
        // Kept rather than dropped: an empty or half-written key is the shape that silently becomes
        // "no citation needed" when nobody is counting malformed placeholders.
        malformed.push({ reason: 'empty-key', raw, line })
        continue
      }
      occurrences += 1
      const existing = byKey.get(key)
      if (existing === undefined) {
        byKey.set(key, { key, count: 1, lines: [line] })
      } else {
        existing.count += 1
        existing.lines.push(line)
      }
    }
  })

  return { occurrences, keys: [...byKey.values()], malformed }
}

export const judgeDraftCitations = (
  scan: DraftCitationScan,
  references: readonly CitationLibraryRecord[]
): DraftCitationReport => {
  // `citationKey` is unique within a project (see the Reference model), so the first record wins and
  // there is no ambiguity to report.
  const byCitationKey = new Map(references.map((reference) => [reference.citationKey, reference]))
  const linked: DraftCitationVerdict[] = []
  const unlinked: DraftCitationVerdict[] = []

  for (const entry of scan.keys) {
    const reference = byCitationKey.get(entry.key)
    const verdict: DraftCitationVerdict = {
      ...entry,
      reference:
        reference === undefined
          ? undefined
          : {
              id: reference.id,
              title: reference.title,
              year: reference.year,
              venue: reference.venue
            }
    }
    if (verdict.reference === undefined) unlinked.push(verdict)
    else linked.push(verdict)
  }

  return { occurrences: scan.occurrences, linked, unlinked, malformed: scan.malformed }
}
