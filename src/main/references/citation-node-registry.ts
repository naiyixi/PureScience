import type { CitationCandidate } from '../../shared/references-citation-discovery'

// The handles a citation walk is allowed to expand from.
//
// Why a registry and not a parameter: `discoverCitations` deliberately takes identity (project + record +
// direction) and resolves the DOI from the store, so the surface cannot name a query target — otherwise a
// compromised renderer would be borrowing this process's outbound access to walk anything it liked. A
// citation GRAPH needs the opposite: the reader clicks a node that is not in the library yet and expects it
// to become the centre.
//
// The compromise is this registry. A walk records the candidates it actually returned, and an expansion can
// only start from one of those handles — the surface can re-centre the picture, but it can never name a DOI
// this process has not already seen. Entries are per project, bounded, oldest-first evicted, and in memory
// only: reopening the app means walking again, which is honest — a node map is not a stored claim.

export type CitationNode = {
  openAlexId: string
  doi: string
  title: string
  year?: number
  sourceUrl: string
}

/** Enough for several walks deep, small enough that a runaway walk cannot accumulate forever. */
export const CITATION_NODE_LIMIT_PER_PROJECT = 500

export class CitationNodeRegistry {
  private readonly byProject = new Map<string, Map<string, CitationNode>>()

  constructor(private readonly limitPerProject: number = CITATION_NODE_LIMIT_PER_PROJECT) {}

  /** Records what a walk returned. Candidates without a DOI are skipped: there is nothing to query next. */
  remember(projectId: string, candidates: readonly CitationCandidate[]): void {
    let nodes = this.byProject.get(projectId)
    if (!nodes) {
      nodes = new Map()
      this.byProject.set(projectId, nodes)
    }
    for (const candidate of candidates) {
      if (!candidate.doi) continue
      // Re-inserting moves the entry to the end, so eviction really is oldest-first.
      nodes.delete(candidate.openAlexId)
      nodes.set(candidate.openAlexId, {
        openAlexId: candidate.openAlexId,
        doi: candidate.doi,
        title: candidate.title,
        ...(candidate.year === undefined ? {} : { year: candidate.year }),
        sourceUrl: candidate.sourceUrl
      })
    }
    while (nodes.size > this.limitPerProject) {
      const oldest = nodes.keys().next()
      if (oldest.done) break
      nodes.delete(oldest.value)
    }
  }

  get(projectId: string, openAlexId: string): CitationNode | undefined {
    return this.byProject.get(projectId)?.get(openAlexId)
  }

  size(projectId: string): number {
    return this.byProject.get(projectId)?.size ?? 0
  }
}
