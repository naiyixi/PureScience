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
const RE_OBTAINABLE_TOOLS = new Set(['read', 'repo_map', 'search', 'list'])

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
  if (resolved.elideToolOutputCharacters > 0) {
    const candidates = working
      .map((entry, index) => ({ entry, index }))
      .filter(
        ({ entry }) =>
          entry.pinned !== true &&
          !tail.has(entry.turn) &&
          entry.role === 'tool' &&
          entry.toolName !== undefined &&
          RE_OBTAINABLE_TOOLS.has(entry.toolName) &&
          entry.text.length > resolved.elideToolOutputCharacters
      )
    for (const { index } of candidates) {
      if (charactersOf(working) <= resolved.maxCharacters) break
      const entry = working[index]
      const marker =
        `[elided ${entry.toolName} output: ${entry.text.length} characters removed to stay within budget; ` +
        `call ${entry.toolName} again to see it]`
      if (marker.length >= entry.text.length) continue
      elided.push({
        turn: entry.turn,
        toolName: entry.toolName as string,
        characters: entry.text.length
      })
      working[index] = { ...entry, text: marker }
    }
  }

  const describeElided = (): string => {
    if (elided.length === 0) return ''
    const characters = elided.reduce((total, item) => total + item.characters, 0)
    const tools = [...new Set(elided.map((item) => item.toolName))].join(', ')
    return (
      `[elided ${elided.length} large tool output(s) (${tools}), ${characters} characters; ` +
      'each can be fetched again by calling the tool]'
    )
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

// Adapter that lets the turn loop use this module through the interface it already speaks.
//
// Turn numbers are derived by counting assistant messages, which is what a turn is in a transcript: one model
// reply and the tool results that answer it. The summary comes back as a `system` message so the model can tell
// an explanation of earlier context from something the user actually said.
export const createTranscriptCompactor = (
  policy: Partial<CompactionPolicy> = {}
): ContextCompactor => ({
  async compact(messages: AgentMessage[]): Promise<CompactionResult> {
    let turn = 0
    // Each entry keeps the message it came from: rebuilding by position was how the first version of this
    // adapter handed back the wrong ids and timestamps once something before them was folded.
    const pairs = messages.map((message) => {
      if (message.role === 'assistant') turn += 1
      const role: TranscriptRole = message.role === 'system' ? 'user' : message.role
      const entry: TranscriptEntry = {
        role,
        // Standing instructions sit before turn 1 on purpose: sharing turn 1 with the first request would make
        // that whole exchange unfoldable just because one line in it is pinned.
        turn: message.role === 'system' ? 0 : Math.max(turn, 1),
        text: message.text,
        messageId: message.id,
        ...(message.role === 'system' ? { pinned: true } : {}),
        ...(message.role === 'tool' ? { toolName: message.toolName ?? 'tool' } : {})
      }
      return { entry, message }
    })

    const result = compactTranscript(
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
    const sourceById = new Map(pairs.map((pair) => [pair.entry.messageId as string, pair.message]))
    const rebuilt: AgentMessage[] = []
    for (const entry of result.entries) {
      // The synthetic summary entry has no source message; it becomes the system line below.
      if (entry.messageId === undefined) continue
      const source = sourceById.get(entry.messageId)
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
