// Network egress allowlist: which domains the notebook / repl / shell child processes may reach.
// When the master switch is on, child processes are routed through a local filtering proxy that
// only lets through the enabled scientific domain groups plus any custom domains the user added.
// The default (switch off) leaves the current unrestricted behavior unchanged.

// The 6 built-in scientific domain groups, keyed by stable id. Each group carries the concrete
// domains (host or subdomain suffix) that belong to it; matching is suffix-based so a group like
// genomics also covers eutils.ncbi.nlm.nih.gov when included.
import type { PackageMirror } from './mirror'

export const EGRESS_DOMAIN_GROUPS = [
  {
    id: 'literature',
    label: 'Literature & repositories',
    domains: [
      'arxiv.org',
      'biorxiv.org',
      'europepmc.org',
      'pubmed.ncbi.nlm.nih.gov',
      'eutils.ncbi.nlm.nih.gov',
      'openalex.org',
      'doi.org',
      // The other DOI registration agency: Zenodo, Dryad, figshare and the data journals answer here,
      // and nothing under crossref.org covers them.
      'datacite.org',
      'orcid.org',
      'crossref.org',
      'semanticscholar.org',
      'pubmedcentral.nih.gov'
    ]
  },
  {
    id: 'genomics',
    label: 'Genomics & variant databases',
    domains: [
      'ncbi.nlm.nih.gov',
      'ensembl.org',
      'genome.ucsc.edu',
      'gnomad.broadinstitute.org',
      'gtexportal.org',
      'mygene.info',
      'clinicalgenome.org',
      'clingen.org',
      'ebi.ac.uk',
      'genome.network'
    ]
  },
  {
    id: 'structures',
    label: 'Structures & chemistry',
    domains: [
      'rcsb.org',
      'alphafold.ebi.ac.uk',
      'bindingdb.org',
      'docking.org',
      'chembl.org',
      'rhea-db.org',
      'uniprot.org',
      'pdbj.org',
      'molport.com',
      'zinc15.docking.org'
    ]
  },
  {
    id: 'clinical',
    label: 'Clinical trials & drug data',
    domains: [
      'clinicaltrials.gov',
      'fda.gov',
      'grants.gov',
      'opentargets.org',
      'civicdb.org',
      'drugbank.com',
      'drugcentral.org',
      'pubchem.ncbi.nlm.nih.gov',
      'pharmgkb.org'
    ]
  },
  {
    id: 'bioinformatics',
    label: 'Bioinformatics tools & databases',
    domains: [
      'cellxgene.cziscience.com',
      'jaspar.elixir.no',
      'rfam.org',
      'purl.obolibrary.org',
      'purl.uniprot.org',
      'geneontology.org',
      'reactome.org',
      'string-db.org',
      'biogrid.org',
      'intact.eu',
      'proteomicsdb.org'
    ]
  },
  {
    id: 'repositories',
    label: 'Code & package repositories',
    domains: [
      'github.com',
      'raw.githubusercontent.com',
      'pypi.org',
      'cran.r-project.org',
      'conda.anaconda.org',
      'repo.anaconda.com',
      'r-universe.dev'
    ]
  },
  {
    id: 'web',
    // General web reading: article platforms, search engines and encyclopedias. A notebook that
    // fetches a WeChat article or a search result was stopped by the allowlist and asked for approval
    // per request (measured 2026-12-23: `CONNECT mp.weixin.qq.com` refused, "outside the allowed
    // domains"), which reads as the network being broken rather than as a policy choice.
    label: 'General web & articles',
    domains: [
      'mp.weixin.qq.com',
      'weixin.qq.com',
      'zhihu.com',
      'baidu.com',
      'bing.com',
      'google.com',
      'scholar.google.com',
      'duckduckgo.com',
      'wikipedia.org',
      'cnki.net',
      'wanfangdata.com.cn'
    ]
  }
] as const

export type EgressDomainGroupId = (typeof EGRESS_DOMAIN_GROUPS)[number]['id']

// Persisted egress allowlist settings. `enabled` gates the whole mechanism; disabled groups and
// missing entries fall back to their default (groups default on, so existing behavior stays open
// unless the user explicitly narrows it).
export type EgressSettings = {
  enabled: boolean
  // Group id -> on/off. Absent means on (default-open).
  groups: Partial<Record<EgressDomainGroupId, boolean>>
  // User-added hostnames (suffix-matched, no protocol, no port).
  customDomains: string[]
}

export const DEFAULT_EGRESS_SETTINGS: EgressSettings = {
  enabled: false,
  groups: {},
  customDomains: []
}

// Renderer contract for in-conversation egress approval. The proxy suspends a blocked (non-deny)
// destination until the user decides; the decision settles the exact request that triggered it.
export const EGRESS_APPROVAL_CHANNEL = 'egress:approval-request'

export type EgressApprovalDecision = 'deny' | 'allow_once' | 'allow_always'

export type EgressApprovalRequest = {
  requestId: string
  host: string
  method: string
  path: string
  expiresInSec: number
}

export type EgressApprovalRespondRequest = {
  requestId: string
  decision: EgressApprovalDecision
}

// Hosts that are never gated: the local machine. A loopback destination is not egress, so gating it
// would only break local tooling while protecting nothing.
export const EGRESS_ALWAYS_ALLOWED_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '::1']

// Model provider endpoints of the built-in agent framework. These are the destinations the app itself is
// configured to talk to on the user's behalf, not agent-initiated browsing, and the agent CLI may contact
// its vendor's canonical host even when a custom base URL is set. Suspending them cost a 60-second stall
// per request before the denial — observed live — with the conversation appearing to hang for no reason.
export const EGRESS_PROVIDER_ENDPOINT_HOSTS: readonly string[] = [
  'api.anthropic.com',
  'api.openai.com',
  'api.x.ai',
  'generativelanguage.googleapis.com'
]

// Renders the effective allowlist from settings: enabled groups' domains + custom domains + the
// always-allowed localhost hosts. Returns undefined when the mechanism is off (callers keep current
// behavior).
/**
 * Hosts a user's own package mirror points at. A mirror is configuration the user typed: with egress
 * enabled, installs through it must not be refused (or prompted for) as if it were an unknown host —
 * while the built-in exfiltration deny list still wins over everything below.
 *
 * Unparseable entries are ignored rather than guessed at, and `caBundle` is a local path, not a host.
 */
export const mirrorEgressHosts = (mirror: PackageMirror | undefined): string[] => {
  if (!mirror) return []
  const hosts: string[] = []
  for (const candidate of [mirror.pypiIndex, mirror.cranMirror, mirror.condaChannel]) {
    const trimmed = candidate?.trim()
    if (!trimmed) continue
    try {
      const host = new URL(trimmed).hostname.trim().toLowerCase()
      if (host) hosts.push(host)
    } catch {
      // Not a URL: a bare conda channel name is not a host we can authorize, so it is left alone.
    }
  }
  return [...new Set(hosts)]
}

export const resolveEgressAllowlist = (
  settings: EgressSettings | undefined,
  mirrorHosts: readonly string[] = []
): string[] | undefined => {
  if (!settings?.enabled) return undefined
  const domains: string[] = [...settings.customDomains, ...mirrorHosts]
  for (const group of EGRESS_DOMAIN_GROUPS) {
    if (settings.groups[group.id] !== false) {
      domains.push(...group.domains)
    }
  }
  return [
    ...new Set(
      [...domains, ...EGRESS_ALWAYS_ALLOWED_HOSTS, ...EGRESS_PROVIDER_ENDPOINT_HOSTS].map(
        (domain) =>
          domain
            .toLowerCase()
            .replace(/^https?:\/\//, '')
            .replace(/\/.*$/, '')
      )
    )
  ]
}

// Strips a port from a host without eating an IPv6 address: `::1` must not become `:`.
const stripPort = (host: string): string => {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(host)
  if (bracketed) return bracketed[1]
  const colons = (host.match(/:/g) ?? []).length
  // One colon is host:port; more than one is an IPv6 literal and carries no port here.
  return colons > 1 ? host : host.replace(/:\d+$/, '')
}

// Matches a host against the allowlist (suffix match on domain labels).
export const isHostAllowed = (host: string, allowlist: string[]): boolean => {
  const normalized = stripPort(host.toLowerCase())
  return allowlist.some((allowed) => normalized === allowed || normalized.endsWith(`.${allowed}`))
}

// Built-in exfiltration deny list: hosts that are NEVER permitted, regardless of the allowlist
// state. These are the canonical external-exfiltration targets — cloud metadata endpoints that
// leak credentials, and well-known paste/exfil services. The deny list is unconditional: it wins
// over any allowlist entry, and it applies even when the egress mechanism is otherwise off.
export const EGRESS_DENY_DOMAINS: readonly string[] = Object.freeze([
  // Cloud instance-metadata endpoints (credential exfiltration).
  '169.254.169.254',
  'metadata.google.internal',
  '169.254.170.2', // AWS ECS container credentials
  '100.100.100.200' // Alibaba Cloud metadata
])

// True when the host is on the built-in deny list (suffix match, case-insensitive).
export const isHostDenied = (host: string): boolean => {
  const normalized = host.toLowerCase().replace(/:\d+$/, '')
  return EGRESS_DENY_DOMAINS.some(
    (denied) => normalized === denied || normalized.endsWith(`.${denied}`)
  )
}
