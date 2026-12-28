import type { AcpRuntimeEvent, AcpStateSnapshot } from '../../shared/acp'
import { getAcpRuntimeEventImage, MAX_ACP_SESSION_IMAGE_BYTES } from '../../shared/acp'

const MAX_EVENTS = 500

type RuntimeSnapshotFields = Pick<AcpStateSnapshot, 'status' | 'cwd' | 'error' | 'events'>
type RuntimeSnapshotProjection = Omit<AcpStateSnapshot, keyof RuntimeSnapshotFields>
type RuntimeEventInput = Omit<AcpRuntimeEvent, 'id' | 'timestamp'> & Partial<AcpRuntimeEvent>

const cloneEvent = (event: AcpRuntimeEvent): AcpRuntimeEvent => structuredClone(event)

// Streamed terminal output arrives unbounded (`cat` of a big file is one event) and retained events are
// republished to the renderer on every snapshot, so it gets the same treatment as image bytes: keep the
// head, say so, and never let one command decide the size of the whole snapshot.
const TERMINAL_OUTPUT_LIMIT = 16 * 1024
const TERMINAL_OUTPUT_TRUNCATION_MARK = '\n… (terminal output truncated)'
const clampTerminalOutput = (output: string | undefined): string | undefined => {
  if (output === undefined || output.length <= TERMINAL_OUTPUT_LIMIT) return output
  return `${output.slice(0, TERMINAL_OUTPUT_LIMIT)}${TERMINAL_OUTPUT_TRUNCATION_MARK}`
}

// Owns the small, runtime-wide portion of the renderer snapshot. Publishing remains the runtime's
// responsibility: commands mutate synchronously and callers decide when callbacks must observe them.
class AcpRuntimeSnapshotOwner {
  private connectionStatus: AcpStateSnapshot['status'] = 'idle'
  private workingDirectory: string
  private currentError: string | undefined
  private retainedEvents: AcpRuntimeEvent[] = []
  private eventSequence = 0

  constructor(cwd: string) {
    this.workingDirectory = cwd
  }

  get status(): AcpStateSnapshot['status'] {
    return this.connectionStatus
  }

  get cwd(): string {
    return this.workingDirectory
  }

  get error(): string | undefined {
    return this.currentError
  }

  transitionStatus(status: AcpStateSnapshot['status']): void {
    this.connectionStatus = status
  }

  updateCwd(cwd: string): void {
    this.workingDirectory = cwd
  }

  updateError(error: string | undefined): void {
    this.currentError = error
  }

  nextEventId(): string {
    this.eventSequence += 1
    return `acp-event-${this.eventSequence}`
  }

  appendEvent(event: RuntimeEventInput): AcpRuntimeEvent {
    let image = event.image
    let raw = event.raw
    let text = event.text
    if (image && event.sessionId) {
      const retainedBytes = this.retainedEvents
        .filter((candidate) => candidate.sessionId === event.sessionId)
        .reduce(
          (total, candidate) => total + (getAcpRuntimeEventImage(candidate)?.byteLength ?? 0),
          0
        )
      if (retainedBytes + image.byteLength > MAX_ACP_SESSION_IMAGE_BYTES) {
        image = undefined
        raw = undefined
        text = 'Agent image omitted because the session image budget was reached.'
      }
    }

    const runtimeEvent: AcpRuntimeEvent = {
      id: event.id ?? this.nextEventId(),
      timestamp: event.timestamp ?? Date.now(),
      level: event.level ?? 'info',
      kind: event.kind,
      compactionReason: event.compactionReason,
      recoverable: event.recoverable,
      providerError: event.providerError,
      turnUsage: event.turnUsage,
      contextUsage: event.contextUsage,
      terminalContextWindow: event.terminalContextWindow,
      handoffFailure: event.handoffFailure,
      deliveryFindings: event.deliveryFindings,
      sessionId: event.sessionId,
      messageId: event.messageId,
      role: event.role,
      text,
      image,
      title: event.title,
      status: event.status,
      toolCallId: event.toolCallId,
      providerToolName: event.providerToolName,
      toolStepTokens: event.toolStepTokens,
      toolKind: event.toolKind,
      toolContent: event.toolContent,
      toolLocations: event.toolLocations,
      terminalOutput: clampTerminalOutput(event.terminalOutput),
      terminalExitCode: event.terminalExitCode,
      rawInput: event.rawInput,
      rawOutput: event.rawOutput,
      runId: event.runId,
      promptMessageId: event.promptMessageId,
      // 归属：谁实际服务了这一轮。这个对象是逐字段重建的（不是展开），少了这两行，
      // 事件在推送前就被剪掉——实测渲染层读到 frameworkId=undefined，脚注只好写“最近的框架”。
      frameworkId: event.frameworkId,
      backendId: event.backendId,
      artifactSessionId: event.artifactSessionId,
      artifactClaimId: event.artifactClaimId,
      artifacts: event.artifacts,
      planProjection: event.planProjection,
      raw
    }

    this.retainedEvents = [...this.retainedEvents, cloneEvent(runtimeEvent)].slice(-MAX_EVENTS)
    return runtimeEvent
  }

  snapshot(projection: RuntimeSnapshotProjection): AcpStateSnapshot {
    return structuredClone({
      status: this.connectionStatus,
      cwd: this.workingDirectory,
      error: this.currentError,
      events: this.retainedEvents,
      ...projection
    })
  }
}

export { AcpRuntimeSnapshotOwner }
export type { RuntimeEventInput, RuntimeSnapshotFields, RuntimeSnapshotProjection }
