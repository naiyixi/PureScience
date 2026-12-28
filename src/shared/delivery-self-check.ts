// Deterministic, zero-LLM pre-delivery self-check (PB-5).
//
// Two things a research report can get wrong that no model call is needed to notice:
//  1. It names a PMID / DOI that never appeared in any tool record of this session — an unverified
//     citation that the reviewer should check first.
//  2. It claims a file was produced whose path does not exist in the workspace or the session's notebook
//     data directory.
//
// Pure functions only: the caller supplies the report text, whatever tool text it recorded, and a path
// existence probe. Both the built-in turn runner (at delivery time) and the reviewer (when building its
// prompt) call this with their own view of the same facts, so there is one definition of "unverified".

export type DeliverySelfCheckKind = 'unverified-citation' | 'missing-artifact'

export type DeliverySelfCheckFinding = {
  kind: DeliverySelfCheckKind
  // The value that triggered the finding: `PMID 3026048`, `DOI 10.1038/...`, or the claimed path.
  key: string
  // One sentence a reviewer (or a log reader) can act on.
  detail: string
}

export type CitedIdentifiers = {
  pmids: string[]
  dois: string[]
}

const PMID_PATTERN = /\bPMID\s*[:：#]?\s*(\d{4,9})\b/gi
const DOI_PATTERN = /\bDOI\s*[:：]?\s*(10\.\d{4,9}\/[^\s`"'<>)\]},;，。；、]+)/gi

const trimIdentifier = (value: string): string => value.replace(/[.,;：，。；、)\]}>"'`]+$/g, '')

export const extractCitedIdentifiers = (text: string): CitedIdentifiers => {
  const pmids = new Set<string>()
  const dois = new Set<string>()
  for (const match of text.matchAll(PMID_PATTERN)) {
    if (match[1]) pmids.add(match[1])
  }
  for (const match of text.matchAll(DOI_PATTERN)) {
    if (match[1]) dois.add(trimIdentifier(match[1]))
  }
  return { pmids: [...pmids], dois: [...dois] }
}

// Extensions that name a produced artifact or a code/notebook source — the things a report claims to have
// written. Narrow on purpose: a report about prose rarely mentions `notes.md` unless it wrote one.
const ARTIFACT_EXTENSIONS = [
  'csv',
  'tsv',
  'xlsx',
  'xls',
  'json',
  'md',
  'png',
  'svg',
  'jpg',
  'jpeg',
  'pdf',
  'ipynb',
  'html',
  'py',
  'r',
  'txt',
  'docx',
  'pptx'
]

const ARTIFACT_PATTERN = new RegExp(`^[\\w./~-]+\\.(${ARTIFACT_EXTENSIONS.join('|')})$`, 'i')

const stripEdgeCharacters = (value: string): string =>
  value
    .replace(/^[（(「『“‘"'`]+/, '')
    .replace(/[，。；、：:）)】」』”"'`]+$/, '')
    .replace(/^\.\//, '')

export const extractClaimedPaths = (text: string): string[] => {
  const found = new Set<string>()
  const candidates: string[] = []
  // URLs are masked first: splitting on ':' below would otherwise turn https://host/a.csv into //host/a.csv.
  const withoutUrls = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)）]+/gi, ' ')
  for (const match of withoutUrls.matchAll(/`([^`\n]{1,200})`/g)) {
    if (match[1]) candidates.push(match[1].trim())
  }
  for (const token of withoutUrls.split(/[\s，。；、：:）)（(]+/)) candidates.push(token)
  for (const raw of candidates) {
    const token = stripEdgeCharacters(raw.trim())
    if (token === '' || token.length > 160) continue
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token) || token.startsWith('//')) continue
    if (!ARTIFACT_PATTERN.test(token)) continue
    // A bare name like "e.g" or a version number never reaches here (the extension whitelist rejects it).
    found.add(token)
  }
  return [...found]
}

export type DeliverySelfCheckInput = {
  reportText: string
  // Every tool argument / result of the session, concatenated. The citation check is "did this identifier
  // ever appear in something a tool returned", not "is the citation real" — the reviewer verifies that.
  toolText: string
  // Resolves a claimed path against the workspace and the notebook data directory. Returning false for a
  // path that exists on a different machine but not here is the point.
  pathExists: (path: string) => Promise<boolean> | boolean
}

export const runDeliverySelfCheck = async (
  input: DeliverySelfCheckInput
): Promise<DeliverySelfCheckFinding[]> => {
  const findings: DeliverySelfCheckFinding[] = []
  const { pmids, dois } = extractCitedIdentifiers(input.reportText)
  const corpus = input.toolText.toLowerCase()
  for (const pmid of pmids) {
    if (new RegExp(`\\b${pmid}\\b`).test(input.toolText)) continue
    findings.push({
      kind: 'unverified-citation',
      key: `PMID ${pmid}`,
      detail: `PMID ${pmid} is cited in the report but never appeared in any tool record of this session`
    })
  }
  for (const doi of dois) {
    if (corpus.includes(doi.toLowerCase())) continue
    findings.push({
      kind: 'unverified-citation',
      key: `DOI ${doi}`,
      detail: `DOI ${doi} is cited in the report but never appeared in any tool record of this session`
    })
  }
  for (const path of extractClaimedPaths(input.reportText)) {
    if (await input.pathExists(path)) continue
    findings.push({
      kind: 'missing-artifact',
      key: path,
      detail: `the report names ${path}, but no such file exists in the workspace or the session's notebook data directory`
    })
  }
  return findings
}

export const formatDeliverySelfCheckLine = (finding: DeliverySelfCheckFinding): string =>
  `[${finding.kind}] ${finding.detail}`
