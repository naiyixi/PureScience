// Reviewer-side wiring of the deterministic pre-delivery self-check (PB-5).
//
// The reviewer prompt is built from the same turn snapshot the reviewer's MCP tools read; this module
// computes the zero-LLM findings from that snapshot (report text = the audited turn's agent message(s),
// tool corpus = the session's persisted tool activities) and renders them as a prompt section so the
// reviewer checks those citations / files first.

import { existsSync } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import {
  runDeliverySelfCheck,
  type DeliverySelfCheckFinding
} from '../../shared/delivery-self-check'
import type { ReviewScopeSnapshotBlock } from '../../shared/reviewer'
import type { PersistedChatSession } from '../../shared/session-persistence'

const safeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

// Every tool argument / result recorded in the session, flattened to text. `session.activities` is the
// active-branch view; the conversation graph is the durable authority and carries the same rows.
export const collectSessionToolText = (session: PersistedChatSession): string => {
  const activities = session.activities ?? session.conversationGraph?.activities ?? []
  const parts: string[] = []
  for (const activity of activities) {
    const rawInput =
      activity.rawInput === undefined
        ? ''
        : typeof activity.rawInput === 'string'
          ? activity.rawInput
          : safeJson(activity.rawInput)
    const rawOutput =
      activity.rawOutput === undefined
        ? ''
        : typeof activity.rawOutput === 'string'
          ? activity.rawOutput
          : safeJson(activity.rawOutput)
    const terminalOutput = activity.terminalOutput ?? ''
    const combined = [rawInput, rawOutput, terminalOutput].filter((part) => part !== '').join('\n')
    if (combined !== '') parts.push(combined)
  }
  return parts.join('\n')
}

export const computeDeliveryPreChecks = async (input: {
  session: PersistedChatSession
  scopeSnapshot: readonly ReviewScopeSnapshotBlock[]
  projectId: string
  sessionId: string
  artifactStorageRoot: string
}): Promise<DeliverySelfCheckFinding[]> => {
  const reportText = input.scopeSnapshot
    .filter(
      (block) =>
        block.kind === 'message' &&
        (block.payload.role === 'agent' || block.payload.role === 'assistant')
    )
    .map((block) => (typeof block.payload.content === 'string' ? block.payload.content : ''))
    .join('\n')
  if (reportText.trim() === '') return []
  const toolText = collectSessionToolText(input.session)
  const cwd = input.session.cwd ?? process.cwd()
  const dataDir = join(
    input.artifactStorageRoot,
    'notebooks',
    input.projectId,
    input.sessionId,
    'data'
  )
  return runDeliverySelfCheck({
    reportText,
    toolText,
    pathExists: (candidate) => {
      const absolute = isAbsolute(candidate) ? candidate : resolve(cwd, candidate)
      if (existsSync(absolute)) return true
      return existsSync(join(dataDir, candidate)) || existsSync(join(dataDir, basename(candidate)))
    }
  })
}

export const formatDeliveryPreChecksPrompt = (
  findings: readonly DeliverySelfCheckFinding[]
): string[] => {
  if (findings.length === 0) return []
  return [
    '',
    'DETERMINISTIC PRE-CHECKS (zero-LLM, computed from the report text and the session tool records before review).',
    'Check each of these first and cite the record that proves or disproves it:',
    ...findings.map((finding) => `- [${finding.kind}] ${finding.detail}`)
  ]
}
