// The record sheet: one page that answers six questions about a session — who ran it, when, on which
// model, what it ran, what came out (with hashes), and what a human had to approve.
//
// Three rules, carried over from the package importer because the same failure modes apply:
//   · every value is read from a store on THIS machine, never from the request;
//   · a hash is only printed as confirmed when it was recomputed from the bytes; a store's own claim is
//     labelled as a claim, because a store can be wrong in the same direction as the document it sold;
//   · things the sheet cannot see are NAMED in it, not omitted. There is a closing section for that, and
//     it is not optional — a sheet that only lists what it checked invites the reader to conclude more.
//
// The sheet does not judge the science. It says who did what and leaves the transcript free to disagree.

import type {
  RecordSheetApproval,
  RecordSheetFacts,
  RecordSheetFileFact
} from '../../shared/record-sheet'

const sha256Of = async (bytes: Uint8Array): Promise<string> => {
  const { createHash } = await import('node:crypto')
  return createHash('sha256').update(bytes).digest('hex')
}

export type RecordSheetSession = {
  id: string
  projectId: string
  title?: string
  createdAt: number
  updatedAt: number
  agentFrameworkId?: string
  agentBackendId?: string
  agentModel?: string
  permissionProfile?: string
  conversationGraph?: {
    activities?: readonly RecordSheetActivity[]
    runtimeSegments?: readonly RecordSheetRuntimeSegment[]
    messages?: readonly { role?: string; createdAt?: number }[]
  }
}

export type RecordSheetActivity = {
  kind?: string
  status?: string
  title?: string
  providerToolName?: string
  toolKind?: string
  rawOutput?: unknown
  rawInput?: unknown
  createdAt?: number
  updatedAt?: number
}

export type RecordSheetRuntimeSegment = {
  frameworkId?: string
  backendId?: string
  model?: string
  startedAt?: number
  endedAt?: number
}

export type RecordSheetFile = {
  name: string
  source: string
  checksum?: string
  size: number
  /** How to reach the bytes for a recomputation. Absent means the file is listed but not re-hashed. */
  readBytes?: () => Promise<Uint8Array | undefined>
}

export type RecordSheetPorts = {
  loadSession: (
    projectId: string,
    sessionId: string
  ) => Promise<
    | { status: 'found'; session: RecordSheetSession }
    | { status: 'missing' }
    | { status: 'unreadable' }
  >
  listFiles: (request: {
    projectId: string
    sessionId: string
  }) => Promise<readonly RecordSheetFile[]>
  /** This install's signing identity — the same key that signs packages and case bundles. */
  identity: () => Promise<{ signerName: string; keyId: string }>
  /** The OS account the app is running as. */
  localUser: () => string
  /** Refuse to re-hash anything larger than this; the sheet then says so by name. */
  maxHashBytes?: number
}

export type RecordSheetResult =
  | { status: 'ok'; facts: RecordSheetFacts }
  | { status: 'session-missing' }
  | { status: 'session-unreadable' }

const DEFAULT_MAX_HASH_BYTES = 64 * 1024 * 1024

const isPermissionRefusal = (activity: RecordSheetActivity): boolean =>
  typeof activity.rawOutput === 'string' && activity.rawOutput.startsWith('[permission]')

const describeTool = (activity: RecordSheetActivity): string => {
  const provider = activity.providerToolName ?? activity.toolKind ?? 'tool'
  const title = (activity.title ?? '').trim()
  if (title === '' || title === '[object Object]' || title === provider) return provider
  return `${provider} · ${title}`
}

const failureLine = (activity: RecordSheetActivity): string | undefined => {
  if (activity.status !== 'failed') return undefined
  const output = typeof activity.rawOutput === 'string' ? activity.rawOutput.trim() : ''
  return output === '' ? '(no reason recorded)' : output.split('\n')[0]
}

export const collectRecordSheet = async (
  request: { projectId: string; sessionId: string },
  ports: RecordSheetPorts
): Promise<RecordSheetResult> => {
  const loaded = await ports.loadSession(request.projectId, request.sessionId)
  if (loaded.status !== 'found') {
    return {
      status: loaded.status === 'missing' ? 'session-missing' : 'session-unreadable'
    }
  }
  const session = loaded.session
  const graph = session.conversationGraph ?? {}
  const activities = graph.activities ?? []
  const segments = graph.runtimeSegments ?? []
  const maxHashBytes = ports.maxHashBytes ?? DEFAULT_MAX_HASH_BYTES

  // Which model: one line per runtime segment, because a session can be resumed on a different one and the
  // sheet must not flatten that into a single answer that was true for only part of the work.
  // The runtime that OWNS the session is the session document's answer; a segment's `frameworkId` is what
  // the ACP provider reported about itself, which for the built-in runtime is the provider it calls, not
  // the runtime that ran the turn. Print the owner, and name the provider separately when they differ —
  // the real-machine reading of `78e6c731` is what showed the two being conflated.
  const models = segments
    .map((segment) => {
      const reported = segment.frameworkId
      const owner = session.agentFrameworkId ?? reported ?? 'unknown'
      return {
        frameworkId: owner,
        backendId: segment.backendId ?? session.agentBackendId ?? 'unknown',
        model: segment.model ?? session.agentModel ?? 'unknown',
        ...(reported === undefined || reported === owner ? {} : { reportedFrameworkId: reported }),
        ...(segment.startedAt === undefined ? {} : { startedAt: segment.startedAt }),
        ...(segment.endedAt === undefined ? {} : { endedAt: segment.endedAt })
      }
    })
    .filter(
      (segment, index, all) =>
        all.findIndex(
          (other) =>
            other.frameworkId === segment.frameworkId &&
            other.backendId === segment.backendId &&
            other.model === segment.model
        ) === index
    )

  // Grouped by provider, with the tool names that provider actually ran. `toolKind` is a coarse category
  // ('other' for every built-in tool in the real corpus); the name a reader recognises is `title`.
  const byTool = new Map<string, { completed: number; failed: number; names: Set<string> }>()
  for (const activity of activities) {
    if ((activity.kind ?? 'tool') !== 'tool') continue
    const name = activity.providerToolName ?? activity.toolKind ?? 'tool'
    const row = byTool.get(name) ?? { completed: 0, failed: 0, names: new Set<string>() }
    const tool = (activity.title ?? '').trim()
    if (tool !== '' && tool !== '[object Object]') row.names.add(tool)
    if (activity.status === 'failed') row.failed += 1
    else if (activity.status === 'completed') row.completed += 1
    byTool.set(name, row)
  }

  const failures = activities
    .filter((activity) => (activity.kind ?? 'tool') === 'tool')
    .map((activity) => {
      const reason = failureLine(activity)
      return reason === undefined ? undefined : { tool: describeTool(activity), reason }
    })
    .filter((row): row is { tool: string; reason: string } => row !== undefined)

  // Approvals: the profile the session ran under, plus every refusal the gate actually issued. A refusal is
  // the only proof in this data that a boundary was enforced at runtime rather than merely configured.
  const approvals: RecordSheetApproval[] = []
  if (session.permissionProfile !== undefined) {
    approvals.push({ kind: 'profile', detail: session.permissionProfile })
  }
  for (const activity of activities) {
    if (!isPermissionRefusal(activity)) continue
    approvals.push({
      kind: 'refusal',
      detail: `${describeTool(activity)}: ${String(activity.rawOutput).trim()}`
    })
  }

  const identity = await ports.identity()
  const files: RecordSheetFileFact[] = []
  for (const file of await ports.listFiles(request)) {
    const recorded = file.checksum?.startsWith('sha256:') ? file.checksum.slice(7) : file.checksum
    if (file.readBytes === undefined) {
      files.push({
        name: file.name,
        source: file.source,
        size: file.size,
        ...(recorded === undefined ? {} : { recorded }),
        state: recorded === undefined ? 'unrecorded' : 'recorded-only'
      })
      continue
    }
    if (file.size > maxHashBytes) {
      files.push({
        name: file.name,
        source: file.source,
        size: file.size,
        ...(recorded === undefined ? {} : { recorded }),
        state: 'too-large'
      })
      continue
    }
    let bytes: Uint8Array | undefined
    try {
      bytes = await file.readBytes()
    } catch {
      bytes = undefined
    }
    if (bytes === undefined) {
      files.push({
        name: file.name,
        source: file.source,
        size: file.size,
        ...(recorded === undefined ? {} : { recorded }),
        state: 'unreadable'
      })
      continue
    }
    const actual = await sha256Of(bytes)
    files.push({
      name: file.name,
      source: file.source,
      size: file.size,
      ...(recorded === undefined ? {} : { recorded }),
      actual,
      state: recorded === undefined ? 'recomputed' : recorded === actual ? 'confirmed' : 'mismatch'
    })
  }

  const messageTimes = (graph.messages ?? [])
    .map((message) => message.createdAt)
    .filter((value): value is number => typeof value === 'number')
  const activityTimes = activities
    .map((activity) => activity.updatedAt ?? activity.createdAt)
    .filter((value): value is number => typeof value === 'number')
  const stamps = [
    ...messageTimes,
    ...activityTimes,
    ...segments.flatMap((s) => [s.startedAt, s.endedAt])
  ].filter((value): value is number => typeof value === 'number')

  const facts: RecordSheetFacts = {
    session: {
      id: session.id,
      projectId: session.projectId,
      ...(session.title === undefined ? {} : { title: session.title }),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt
    },
    who: {
      localUser: ports.localUser(),
      signerName: identity.signerName,
      keyId: identity.keyId,
      ...(session.agentFrameworkId === undefined ? {} : { frameworkId: session.agentFrameworkId }),
      ...(session.agentBackendId === undefined ? {} : { backendId: session.agentBackendId })
    },
    when: {
      sessionCreatedAt: session.createdAt,
      sessionUpdatedAt: session.updatedAt,
      ...(stamps.length === 0 ? {} : { firstActivityAt: Math.min(...stamps) }),
      ...(stamps.length === 0 ? {} : { lastActivityAt: Math.max(...stamps) }),
      messageCount: (graph.messages ?? []).length
    },
    models,
    work: {
      toolCalls: activities.filter((activity) => (activity.kind ?? 'tool') === 'tool').length,
      byTool: [...byTool.entries()].map(([tool, counts]) => ({
        tool,
        completed: counts.completed,
        failed: counts.failed,
        names: [...counts.names].sort()
      })),
      failures
    },
    files,
    approvals,
    // Named rather than omitted: these are the questions this sheet was NOT built to answer.
    notClaimed: [
      'the-analysis-is-correct',
      'the-experiment-reproduces',
      'the-signer-can-be-trusted',
      'the-transcript-is-complete'
    ]
  }

  return { status: 'ok', facts }
}
