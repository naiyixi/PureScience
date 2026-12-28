import { describe, expect, it } from 'vitest'

import type { AcpContextUsage, AcpRuntimeEvent } from '../../shared/acp'
import type { ActivePlanProjection } from '../../shared/session-plan/contract'
import { AcpRuntimeSnapshotOwner } from './runtime-snapshot-owner'

const planProjection: ActivePlanProjection = {
  artifactId: 'artifact-1',
  artifactVersionId: 'version-1',
  artifactChecksum: 'a'.repeat(64),
  revision: 1,
  approval: 'pending',
  lifecycle: 'awaiting_approval',
  requiresExplicitContinuation: false,
  document: {
    schema_version: 1,
    task_summary: 'Review the proposed changes',
    phases: [],
    desired_outputs: [],
    feasibility: { confidence: 'high', rationale: 'The task is ready.' }
  },
  stepStatuses: {},
  stepStates: {},
  counts: { phases: 0, delegations: 0, steps: 0, completed: 0, inProgress: 0 }
}

// Every field the event type declares, spelled out. `Required<…>` is the point: adding a field to
// `AcpRuntimeEvent` makes this sample fail to compile, so the guard cannot silently fall behind the type
// the way the hand-copied literal in `appendEvent` did (five fields — terminalOutput, terminalExitCode,
// contextUsage, terminalContextWindow, handoffFailure — were being dropped before this test existed).
const fullEventSample: Required<AcpRuntimeEvent> = {
  id: 'acp-event-1',
  timestamp: 1_700_000_000_000,
  kind: 'tool',
  level: 'info',
  contextUsage: { used: 1200, size: 200_000 } as AcpContextUsage,
  turnUsage: { inputTokens: 10, cacheTokens: 0, outputTokens: 5 },
  terminalContextWindow: {
    termination: { kind: 'stop', stopReason: 'end_turn' },
    contextWindow: { used: 1200, size: 200_000 },
    source: 'provider-update'
  },
  compactionReason: 'manual',
  recoverable: 'context-overflow',
  deliveryFindings: [{ kind: 'missing-artifact', key: 'results/hits.csv', detail: 'missing' }],
  handoffFailure: {
    targetName: 'codex',
    generation: 2,
    failedPhase: 'continuation-startup',
    retryable: true
  },
  planProjection,
  providerError: false,
  sessionId: 'session-1',
  messageId: 'message-1',
  role: 'assistant',
  text: 'streaming text',
  image: { mimeType: 'image/png', data: 'AAAA', byteLength: 3 },
  title: 'Tool call',
  status: 'completed',
  toolCallId: 'tool-1',
  providerToolName: 'shell',
  toolStepTokens: { inputTokens: 12, outputTokens: 3, stepCalls: 1 },
  toolKind: 'execute' as NonNullable<AcpRuntimeEvent['toolKind']>,
  toolContent: [{ type: 'content', content: { type: 'text', text: 'ls' } }],
  toolLocations: [{ path: '/workspace/a.txt' }],
  rawInput: { command: 'ls' },
  rawOutput: { stdout: 'a.txt' },
  terminalOutput: 'a.txt',
  terminalExitCode: 0,
  runId: 'run-1',
  promptMessageId: 'prompt-1',
  frameworkId: 'builtin',
  backendId: 'builtin',
  artifactSessionId: 'session-1',
  artifactClaimId: 'claim-1',
  artifacts: [],
  raw: { anything: true }
}

describe('AcpRuntimeSnapshotOwner', () => {
  it('keeps a huge terminal output from deciding the size of every snapshot', () => {
    const owner = new AcpRuntimeSnapshotOwner('/workspace')
    const published = owner.appendEvent({
      kind: 'tool',
      level: 'info',
      terminalOutput: 'x'.repeat(64 * 1024),
      terminalExitCode: 2
    })

    expect(published.terminalOutput?.length).toBeLessThan(17 * 1024)
    expect(published.terminalOutput).toContain('terminal output truncated')
    // The exit code is what a failure is read from; truncating output must not take it with it.
    expect(published.terminalExitCode).toBe(2)
  })

  it('publishes every field of the event type, not the ones it happens to remember', () => {
    const owner = new AcpRuntimeSnapshotOwner('/workspace')
    const published = owner.appendEvent(fullEventSample)

    for (const key of Object.keys(fullEventSample) as (keyof AcpRuntimeEvent)[]) {
      expect(published[key], `appendEvent dropped ${String(key)}`).toEqual(fullEventSample[key])
    }
  })

  it('carries the runtime identity of a stop event to the renderer', () => {
    // 这个 owner 是逐字段重建事件（不是展开入参）。内置运行时的 stop 明明写着 frameworkId/backendId，
    // 少登记一行就会在推送前被剪掉：实测渲染层读到 undefined，用量脚注于是把这一轮记成别的框架。
    const owner = new AcpRuntimeSnapshotOwner('/workspace')

    const event = owner.appendEvent({
      kind: 'stop',
      level: 'info',
      sessionId: 'session-1',
      text: 'end_turn',
      frameworkId: 'builtin',
      backendId: 'builtin'
    })

    expect(event.frameworkId).toBe('builtin')
    expect(event.backendId).toBe('builtin')
  })

  it('retains a Plan projection in the renderer-visible event snapshot', () => {
    const owner = new AcpRuntimeSnapshotOwner('/workspace')

    owner.appendEvent({
      kind: 'plan',
      level: 'info',
      sessionId: 'session-1',
      title: 'Session Plan updated',
      planProjection
    })

    const snapshot = owner.snapshot({
      sessionIds: ['session-1'],
      pendingPermissions: [],
      permissionProfiles: {},
      permissionGrants: {},
      contextUsageBySession: {},
      promptInFlight: true,
      promptInFlightSessionIds: ['session-1']
    })

    expect(snapshot.events).toEqual([
      expect.objectContaining({
        kind: 'plan',
        sessionId: 'session-1',
        planProjection
      })
    ])
  })
})
