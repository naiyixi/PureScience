import { isCancellation, type CancellationToken } from './cancellation'
import { AgentRuntimeError } from './errors'
import type { AgentMessage, CompactionResult, ContextCompactor } from './types'

// Compaction, with a receipt.
//
// Long sessions are not a memory problem first, they are a trust problem: once a transcript is folded, the
// user can no longer see what the model was told. So every fold records which turns went away, how many
// messages each carried, and what the model was given in their place. Nothing is dropped silently.

export type TranscriptRole = 'user' | 'assistant' | 'tool'

export type TranscriptEntry = {
  role: TranscriptRole
  turn: number
  text: string
  // An entry the user pinned — an instruction, a constraint — is never folded away, whatever the budget.
  pinned?: boolean
  toolName?: string
  // The arguments of the call that produced a tool entry, when the adapter could pair it by call id. Used
  // only for the elide marker's "key query arguments" line — never sent to the model as arguments again.
  toolArguments?: Record<string, unknown>
  // True on the synthetic Evidence Ledger entry kept at the head of a compacted transcript (PB-4). The
  // next fold finds it, hands it to the summarizer as `existingLedger` for an incremental merge, and
  // replaces it instead of stacking a second ledger.
  ledger?: boolean
  // Which `AgentMessage` this entry came from. The adapter rebuilds by this id rather than by position:
  // positional rebuilding handed the wrong ids back once anything before them was folded, and rebuilding
  // from the *un-compacted* messages threw elided markers away while the receipt still claimed them.
  messageId?: string
}

export type CompactionPolicy = {
  // Characters, not tokens: the estimate is deterministic and the failure mode (nobody can reproduce why a
  // transcript was folded at 3,999 vs 4,001) disappears.
  maxCharacters: number
  // The most recent turns stay verbatim regardless of size — recency is where the model's working state lives.
  keepTailTurns: number
  // Tool results that can be obtained again by calling the tool again are elided before any turn is folded:
  // losing the file listing is cheap, losing the reason the model chose a design is not. 0 disables eliding.
  elideToolOutputCharacters: number
  // Which tools answer "can this output be obtained again by calling the tool". Default: the four
  // filesystem readers (READ_ONLY_REOBTAINABLE_TOOLS). The runtime overlays ToolSpec.reobtainable, so
  // fetch / read-only knowledge queries / mounted connector reads declare it themselves instead of this
  // file keeping a list that drifts from the registry.
  reobtainable?: (toolName: string) => boolean
  // PB-4: optional async summarizer for turns about to be folded. Present ⇒ folded turns become an
  // Evidence Ledger (four fixed sections, pinned at the transcript head); absent ⇒ the deterministic
  // receipt stays, which is what offline runs and unit tests rely on. It must never be required: an error,
  // a timeout or a reply missing a section degrades to the receipt instead of failing the turn.
  summarizeFolded?: (input: {
    foldedEntries: readonly TranscriptEntry[]
    existingLedger?: string
    token?: CancellationToken
  }) => Promise<string>
  // Hard deadline for summarizeFolded. Default 20 s; the turn continues with the receipt when it passes.
  summarizeTimeoutMs?: number
}

export type FoldedTurn = {
  turn: number
  roles: TranscriptRole[]
  characters: number
  pinned: boolean
}

// Distinct from `CompactionResult` in types.ts, which is the shape `ContextCompactor` returns to the turn
// loop. This one carries the receipt (what was folded, what it cost) that the loop cannot reconstruct.
export type ElidedToolOutput = {
  turn: number
  toolName: string
  characters: number
}

export type TranscriptCompactionResult = {
  status: 'within-budget' | 'compacted'
  entries: TranscriptEntry[]
  folded: FoldedTurn[]
  // Large tool outputs replaced by a marker before any turn was folded, oldest first.
  elided: ElidedToolOutput[]
  summary?: string
  charactersBefore: number
  charactersAfter: number
  // Set when folding everything foldable was still not enough — the caller (and the UI) must know.
  overBudgetAfterCompaction?: boolean
}

// Exported because the turn loop has to measure the same budget the policy enforces: two literals would
// drift, and the failure mode is a transcript compacted at 48,000 by one and 40,000 by the other.
export const DEFAULT_COMPACTION_POLICY: CompactionPolicy = {
  // 48,000 characters (~12k tokens) folded a research transcript three times in seven minutes while the
  // selected model carries a 1M-token window — every fold replaces earlier evidence with a summary the
  // model then has to trust. 240,000 characters (~60k tokens) still fits a 128k-token model, so this is a
  // real safety valve, but it only fires when the transcript genuinely outgrows the window.
  maxCharacters: 240_000,
  keepTailTurns: 4,
  elideToolOutputCharacters: 1_200
}

// Tools whose output a model can ask for again. Deliberately not "everything": a shell run may have written
// files or hit a flaky network, and `verify` output is evidence of a check that already happened — replaying
// either of those is not the same as replaying a `read`.
// This is the fallback for direct `compactTranscript` callers. The runtime passes `reobtainable` built from
// ToolSpec.reobtainable (which also marks fetch, knowledge reads and mounted connector reads).
export const READ_ONLY_REOBTAINABLE_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'repo_map',
  'search',
  'list'
])

// Evidence Ledger contract (PB-4). The title and the four section headings are fixed because the compactor
// validates them: a summary that lost a section (or never had one) is not merged, it is discarded in favour
// of the deterministic receipt — a partial ledger would claim to be complete.
export const EVIDENCE_LEDGER_TITLE = '# Evidence Ledger · 科研证据账本'
export const EVIDENCE_LEDGER_MAX_CHARS = 8_000
export const EVIDENCE_LEDGER_SECTIONS = [
  '1. 已验证事实与来源锚点（PMID/DOI/端点/数值）',
  '2. 已生成文件与关键分析结果',
  '3. 已排除路径与阴性结论',
  '4. 未完成事项与约束'
] as const
const EVIDENCE_LEDGER_SECTION_KEYWORDS = [
  '已验证事实',
  '已生成文件',
  '已排除',
  '未完成事项'
] as const

// Elide marker keeps enough to decide whether a re-call is needed: which tool, its key query arguments and
// the first 200 characters of the original output.
const ELIDE_PREVIEW_CHARS = 200
const DEFAULT_SUMMARIZE_TIMEOUT_MS = 20_000

const PREFERRED_ARGUMENT_KEYS = [
  'query',
  'q',
  'pattern',
  'path',
  'url',
  'accessions',
  'ids',
  'id',
  'connector',
  'method',
  'journal',
  'year'
]

const summarizeToolArguments = (args: Record<string, unknown> | undefined): string => {
  if (!args) return ''
  const keys = Object.keys(args)
  const ordered = [
    ...PREFERRED_ARGUMENT_KEYS.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !PREFERRED_ARGUMENT_KEYS.includes(key))
  ]
  const parts: string[] = []
  for (const key of ordered) {
    const value = args[key]
    if (value === undefined || value === null) continue
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    if (text === undefined) continue
    parts.push(`${key}=${text.length > 80 ? `${text.slice(0, 80)}…` : text}`)
    if (parts.length >= 4) break
  }
  return parts.join(' ')
}

const describeElidedMarker = (entry: TranscriptEntry): string => {
  const raw = entry.text
  const args = summarizeToolArguments(entry.toolArguments)
  const head =
    `[elided ${entry.toolName} output${args ? ` (${args})` : ''}: ${raw.length} characters removed to stay within budget; ` +
    `call ${entry.toolName} again to see it. Preview: `
  // Preview stays at most 200 characters, and always leaves the marker shorter than what it replaces —
  // an "elision" that is bigger than the original is not a saving.
  const budget = raw.length - head.length - 8
  const previewLength = Math.min(ELIDE_PREVIEW_CHARS, budget)
  if (previewLength < 0) return `${head}…]`
  const preview = raw.replace(/\s+/g, ' ').trim().slice(0, previewLength)
  return `${head}${preview}${raw.length > previewLength ? '…' : ''}]`
}

const isReobtainableTool = (policy: CompactionPolicy, toolName: string): boolean =>
  policy.reobtainable !== undefined
    ? policy.reobtainable(toolName)
    : READ_ONLY_REOBTAINABLE_TOOLS.has(toolName)

const charactersOf = (entries: TranscriptEntry[]): number =>
  entries.reduce((total, entry) => total + entry.text.length, 0)

const groupByTurn = (entries: TranscriptEntry[]): Map<number, TranscriptEntry[]> => {
  const turns = new Map<number, TranscriptEntry[]>()
  for (const entry of entries) {
    const bucket = turns.get(entry.turn)
    if (bucket) bucket.push(entry)
    else turns.set(entry.turn, [entry])
  }
  return turns
}

const describeFolded = (folded: FoldedTurn[]): string => {
  if (folded.length === 0) return ''
  const turns = folded.map((entry) => entry.turn).sort((a, b) => a - b)
  const toolCalls = folded.reduce(
    (total, entry) => total + entry.roles.filter((role) => role === 'tool').length,
    0
  )
  const messages = folded.reduce((total, entry) => total + entry.roles.length, 0)
  return (
    `[folded ${folded.length} earlier turn(s): #${turns[0]}–#${turns[turns.length - 1]}, ` +
    `${messages} message(s)` +
    (toolCalls > 0 ? `, ${toolCalls} tool result(s)` : '') +
    '; kept pinned instructions and the last turns verbatim]'
  )
}

// Folding whole turns rather than individual messages is deliberate: a tool call whose result was removed is
// worse than no call at all, because the model will confidently reason from a result it never saw.
export const compactTranscript = (
  entries: TranscriptEntry[],
  policy: Partial<CompactionPolicy> = {}
): TranscriptCompactionResult => {
  const resolved: CompactionPolicy = { ...DEFAULT_COMPACTION_POLICY, ...policy }
  const charactersBefore = charactersOf(entries)

  if (charactersBefore <= resolved.maxCharacters) {
    return {
      status: 'within-budget',
      entries: [...entries],
      folded: [],
      elided: [],
      charactersBefore,
      charactersAfter: charactersBefore
    }
  }

  const turns = groupByTurn(entries)
  const orderedTurns = [...turns.keys()].sort((a, b) => a - b)
  const tail = new Set(
    orderedTurns.slice(Math.max(orderedTurns.length - resolved.keepTailTurns, 0))
  )

  // First sacrifice: bytes a model can get back by calling the tool again, oldest first, and only outside the
  // verbatim tail — the last turns are where the working state is. Losing a file listing is cheap; losing the
  // reason a design was chosen is not, and folding a turn loses both at once.
  const working = [...entries]
  const elided: ElidedToolOutput[] = []
  const describeElided = (): string => {
    if (elided.length === 0) return ''
    const characters = elided.reduce((total, item) => total + item.characters, 0)
    const tools = [...new Set(elided.map((item) => item.toolName))].join(', ')
    return (
      `[elided ${elided.length} large tool output(s) (${tools}), ${characters} characters; ` +
      'each can be fetched again by calling the tool]'
    )
  }
  const elideAt = (indices: number[]): void => {
    for (const index of indices) {
      if (charactersOf(working) <= resolved.maxCharacters) break
      const entry = working[index]
      const marker = describeElidedMarker(entry)
      if (marker.length >= entry.text.length) continue
      elided.push({
        turn: entry.turn,
        toolName: entry.toolName as string,
        characters: entry.text.length
      })
      working[index] = { ...entry, text: marker }
    }
  }
  const reobtainableIndices = (inScope: (entry: TranscriptEntry) => boolean): number[] =>
    working
      .map((entry, index) => ({ entry, index }))
      .filter(
        ({ entry }) =>
          entry.pinned !== true &&
          inScope(entry) &&
          entry.role === 'tool' &&
          entry.toolName !== undefined &&
          isReobtainableTool(resolved, entry.toolName) &&
          entry.text.length > resolved.elideToolOutputCharacters
      )
      .map(({ index }) => index)
  if (resolved.elideToolOutputCharacters > 0) {
    elideAt(reobtainableIndices((entry) => !tail.has(entry.turn)))
  }

  // Eliding alone is often enough, and it is the better outcome: the conversation keeps its shape and the
  // model keeps every decision it made. Only fold turns when the cheap thing was not enough.
  if (
    elided.length > 0 &&
    charactersOf(working) + describeElided().length <= resolved.maxCharacters
  ) {
    const summary = describeElided()
    return {
      status: 'compacted',
      entries: working,
      folded: [],
      elided,
      summary,
      charactersBefore,
      charactersAfter: charactersOf(working) + summary.length
    }
  }

  const droppable = orderedTurns.filter((turn) => {
    if (tail.has(turn)) return false
    return !(turns.get(turn) ?? []).some((entry) => entry.pinned === true)
  })
  if (droppable.length === 0) {
    // Safety valve measured 2026-12-29 (PB-10): a research turn can hold four connector full texts capped at
    // 80,000 chars each. With keepTailTurns = 4, pinned instructions plus the verbatim tail alone can exceed
    // the 240,000-char budget while nothing outside the tail is foldable; T5 in the PB-10 rerun died here with
    // `transcript exceeds the budget but nothing can be folded` (244,617 chars). Only in this dead-end — not
    // while foldable turns still exist, where the tail stays verbatim and overBudgetAfterCompaction is the
    // contract — give up tail tool bytes the model can re-fetch: older tail turns first, then the newest turn
    // only if it alone still cannot fit.
    if (resolved.elideToolOutputCharacters > 0) {
      const newestTurn = orderedTurns[orderedTurns.length - 1]
      elideAt(reobtainableIndices((entry) => tail.has(entry.turn) && entry.turn !== newestTurn))
      if (charactersOf(working) + describeElided().length > resolved.maxCharacters) {
        elideAt(reobtainableIndices((entry) => entry.turn === newestTurn))
      }
    }
    if (
      elided.length > 0 &&
      charactersOf(working) + describeElided().length <= resolved.maxCharacters
    ) {
      const summary = describeElided()
      return {
        status: 'compacted',
        entries: working,
        folded: [],
        elided,
        summary,
        charactersBefore,
        charactersAfter: charactersOf(working) + summary.length
      }
    }
    throw new AgentRuntimeError(
      'protocol',
      'transcript exceeds the budget but nothing can be folded',
      {
        detail: `pinned instructions and the last ${resolved.keepTailTurns} turn(s) alone hold ${charactersOf(working)} characters; raise the budget or unpin`
      }
    )
  }

  // Fold oldest first, and stop as soon as the remaining transcript fits: folding more than necessary would
  // throw away context the user could have kept. The summary line counts against the budget too — an
  // explanation that overflows the budget is not an explanation.
  const foldedTurns: number[] = []
  let kept = working
  let summary = ''
  for (const turn of droppable) {
    foldedTurns.push(turn)
    const dropped = new Set(foldedTurns)
    kept = working.filter((entry) => !dropped.has(entry.turn))
    summary = [
      describeElided(),
      describeFolded(
        foldedTurns.map((folded) => {
          const bucket = turns.get(folded) ?? []
          return {
            turn: folded,
            roles: bucket.map((entry) => entry.role),
            characters: charactersOf(bucket),
            pinned: false
          }
        })
      )
    ]
      .filter((part) => part !== '')
      .join('\n')
    if (charactersOf(kept) + summary.length <= resolved.maxCharacters) break
  }

  const folded: FoldedTurn[] = foldedTurns.map((turn) => {
    const bucket = turns.get(turn) ?? []
    return {
      turn,
      roles: bucket.map((entry) => entry.role),
      characters: charactersOf(bucket),
      pinned: false
    }
  })

  const summaryEntry: TranscriptEntry = {
    role: 'user',
    turn: Math.min(...foldedTurns),
    text: summary,
    pinned: true
  }

  const compacted = [summaryEntry, ...kept]
  const charactersAfter = charactersOf(compacted)
  return {
    status: 'compacted',
    entries: compacted,
    folded,
    elided,
    summary,
    charactersBefore,
    charactersAfter,
    // Folding everything that may be folded can still not be enough (one huge recent turn). Say so instead of
    // returning an over-budget transcript as if compaction had succeeded.
    ...(charactersAfter > resolved.maxCharacters ? { overBudgetAfterCompaction: true } : {})
  }
}

// Same heuristic the usage ledger uses, exported once so the two cannot drift apart.
export const estimateCharacters = (text: string): number => text.length

// Raised internally when summarizeFolded exceeds its deadline; converted to a receipt fallback, never
// propagated as a turn failure.
class LedgerSummarizeTimeoutError extends Error {}

const withSummarizeDeadline = <T>(
  work: Promise<T>,
  timeoutMs: number,
  token?: CancellationToken
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      token?.signal.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void =>
      finish(() =>
        reject(new AgentRuntimeError('cancel', 'cancelled while summarizing folded turns'))
      )
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(new LedgerSummarizeTimeoutError(`summarizeFolded exceeded ${timeoutMs} ms`))
        ),
      timeoutMs
    )
    token?.signal.addEventListener('abort', onAbort, { once: true })
    if (token?.cancelled) {
      onAbort()
      return
    }
    work.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    )
  })

const hasAllLedgerSections = (text: string): boolean =>
  EVIDENCE_LEDGER_SECTION_KEYWORDS.every((keyword) => text.includes(keyword))

const capLedger = (text: string): string => {
  const trimmed = text.trim()
  if (trimmed.length <= EVIDENCE_LEDGER_MAX_CHARS) return trimmed
  return `${trimmed.slice(0, EVIDENCE_LEDGER_MAX_CHARS - 24)}\n…[ledger truncated]`
}

export type TranscriptCompactionAsyncResult = TranscriptCompactionResult & {
  // Set only when a summarizer was configured and did not produce a usable ledger; the entries are then
  // exactly what compactTranscript returned (the deterministic receipt).
  ledgerFallback?: 'summarizer-failed' | 'summarizer-timeout' | 'sections-missing'
}

// The async fork of compactTranscript (PB-4). Deterministic first: exactly the sync result is computed, so
// elision and which turns fold are unchanged. Only when turns actually fold and the host configured
// summarizeFolded does it call out for an Evidence Ledger; that ledger becomes the pinned summary entry at
// the head (replacing any earlier ledger after merging), and any failure/timeout/missing-section reply
// returns the sync result unchanged plus a ledgerFallback reason.
export const compactTranscriptAsync = async (
  entries: TranscriptEntry[],
  policy: Partial<CompactionPolicy> = {},
  options: { token?: CancellationToken } = {}
): Promise<TranscriptCompactionAsyncResult> => {
  const synchronously = compactTranscript(entries, policy)
  if (synchronously.status !== 'compacted' || synchronously.folded.length === 0)
    return synchronously
  const summarize = policy.summarizeFolded
  if (summarize === undefined) return synchronously

  const resolved: CompactionPolicy = { ...DEFAULT_COMPACTION_POLICY, ...policy }
  const foldedTurns = new Set(synchronously.folded.map((folded) => folded.turn))
  const foldedEntries = entries.filter((entry) => foldedTurns.has(entry.turn))
  const existingLedger = entries.find(
    (entry) => entry.ledger === true || entry.text.startsWith(EVIDENCE_LEDGER_TITLE)
  )?.text
  const timeoutMs = policy.summarizeTimeoutMs ?? DEFAULT_SUMMARIZE_TIMEOUT_MS

  let ledgerText: string
  try {
    ledgerText = await withSummarizeDeadline(
      summarize({
        foldedEntries,
        ...(existingLedger === undefined ? {} : { existingLedger }),
        ...(options.token === undefined ? {} : { token: options.token })
      }),
      timeoutMs,
      options.token
    )
  } catch (error) {
    if (isCancellation(error)) throw error
    return {
      ...synchronously,
      ledgerFallback:
        error instanceof LedgerSummarizeTimeoutError ? 'summarizer-timeout' : 'summarizer-failed'
    }
  }
  if (ledgerText.trim() === '' || !hasAllLedgerSections(ledgerText)) {
    return { ...synchronously, ledgerFallback: 'sections-missing' }
  }

  const titled = ledgerText.trim().startsWith(EVIDENCE_LEDGER_TITLE)
    ? ledgerText
    : `${EVIDENCE_LEDGER_TITLE}\n${ledgerText}`
  const capped = capLedger(titled)
  const ledgerEntry: TranscriptEntry = {
    role: 'user',
    turn: Math.min(...synchronously.folded.map((folded) => folded.turn)),
    text: capped,
    pinned: true,
    ledger: true
  }
  // The previous ledger was handed to the summarizer for merging; keeping it beside the new one would
  // duplicate every fact it still holds.
  const others = synchronously.entries
    .slice(1)
    .filter((entry) => entry.ledger !== true && !entry.text.startsWith(EVIDENCE_LEDGER_TITLE))
  const compacted = [ledgerEntry, ...others]
  const charactersAfter = charactersOf(compacted)
  const { overBudgetAfterCompaction: _stale, ...rest } = synchronously
  return {
    ...rest,
    entries: compacted,
    summary: capped,
    charactersAfter,
    ...(charactersAfter > resolved.maxCharacters ? { overBudgetAfterCompaction: true } : {})
  }
}

// Adapter that lets the turn loop use this module through the interface it already speaks.
//
// Turn numbers are derived by counting assistant messages, which is what a turn is in a transcript: one model
// reply and the tool results that answer it. The summary comes back as a `system` message so the model can tell
// an explanation of earlier context from something the user actually said.
// Identity of the source message, carried on the entry itself. Message ids come from the caller's history
// as well as from us and are not guaranteed unique (measured 2026-12-29, PB-16: the app handed back 48
// messages carrying 4 distinct ids, and an id-keyed lookup then paired every rebuilt entry with the last
// message of that id). A symbol survives the object spread the compactor uses when it rewrites an entry's
// text, so the rebuild reads the exact message an entry came from — no id involved.
const SOURCE_MESSAGE: unique symbol = Symbol('compaction.sourceMessage')

type SourcedEntry = TranscriptEntry & { [SOURCE_MESSAGE]?: AgentMessage }

export const createTranscriptCompactor = (
  policy: Partial<CompactionPolicy> = {}
): ContextCompactor => ({
  async compact(messages: AgentMessage[]): Promise<CompactionResult> {
    let turn = 0
    // Tool results answer a call by id; the assistant message that proposed the call is where the
    // arguments still live (the tool message only carries the output). Paired once so an elide marker
    // can name the query that produced the elided text.
    const callArguments = new Map<string, Record<string, unknown>>()
    for (const message of messages) {
      // First call wins: with a duplicated id the earlier proposal is the one the earlier result answers.
      for (const call of message.toolCalls ?? [])
        if (!callArguments.has(call.id)) callArguments.set(call.id, call.arguments)
    }
    // Each entry keeps the message it came from: rebuilding by position was how the first version of this
    // adapter handed back the wrong ids and timestamps once something before them was folded.
    const pairs = messages.map((message) => {
      if (message.role === 'assistant') turn += 1
      const role: TranscriptRole = message.role === 'system' ? 'user' : message.role
      const entry: SourcedEntry = {
        role,
        // Standing instructions sit before turn 1 on purpose: sharing turn 1 with the first request would make
        // that whole exchange unfoldable just because one line in it is pinned.
        turn: message.role === 'system' ? 0 : Math.max(turn, 1),
        text: message.text,
        messageId: message.id,
        ...(message.role === 'system' ? { pinned: true } : {}),
        ...(message.role === 'tool'
          ? {
              toolName: message.toolName ?? 'tool',
              ...(callArguments.get(message.toolCallId ?? '') === undefined
                ? {}
                : { toolArguments: callArguments.get(message.toolCallId ?? '') })
            }
          : {})
      }
      entry[SOURCE_MESSAGE] = message
      return { entry, message }
    })

    const result = await compactTranscriptAsync(
      pairs.map((pair) => pair.entry),
      policy
    )
    if (result.status === 'within-budget') {
      return { messages: [...messages], compacted: false }
    }

    const foldedTurns = new Set(result.folded.map((folded) => folded.turn))
    // Rebuild from what the compactor returned, matched back to its source message by id. Rebuilding from
    // the un-compacted list (what this did first) kept the transcript over budget while the receipt said
    // the tool output had been elided — the request sent the bytes the summary claimed to have removed.
    // Message ids come from the caller's history as well as from us, so they are not guaranteed unique:
    // the app used to hand back ids that restarted every turn (measured 2026-12-29, PB-16: 48 messages,
    // 4 distinct ids), and a plain id-keyed map then paired every rebuilt entry with the last message of
    // that id — twelve assistant messages all left the window carrying the last call's arguments. Queue by
    // order of appearance instead: entries come back in the order they went in, so consuming in order is
    // the correct source even when ids repeat.
    const sourceById = new Map<string, AgentMessage[]>()
    for (const pair of pairs) {
      const id = pair.entry.messageId
      if (id === undefined) continue
      const bucket = sourceById.get(id)
      if (bucket) bucket.push(pair.message)
      else sourceById.set(id, [pair.message])
    }
    const rebuilt: AgentMessage[] = []
    for (const entry of result.entries) {
      // The synthetic summary entry has no source message; it becomes the system line below.
      if (entry.messageId === undefined) continue
      const source =
        (entry as SourcedEntry)[SOURCE_MESSAGE] ?? sourceById.get(entry.messageId)?.shift()
      // A tool message whose turn was folded but which is pinned would survive here; anything else that
      // lost its source is not reconstructed from a guess.
      if (!source) continue
      rebuilt.push({ ...source, text: entry.text })
    }

    const summaryMessage: AgentMessage = {
      id: `${rebuilt[0]?.id ?? 'compacted'}-summary`,
      role: 'system',
      text: result.summary ?? '',
      createdAt: rebuilt[0]?.createdAt ?? 0
    }

    return {
      messages: [summaryMessage, ...rebuilt],
      compacted: true,
      reason: result.summary ?? `folded ${foldedTurns.size} turn(s)`
    }
  }
})
