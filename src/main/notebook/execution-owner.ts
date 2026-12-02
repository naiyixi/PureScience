import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type {
  ExecuteNotebookControlRequest,
  ExecuteShellRequest,
  NotebookCell,
  NotebookFileCapture,
  NotebookLanguage,
  NotebookOutput,
  NotebookRunRecord,
  NotebookRunSource,
  NotebookRunStatus,
  NotebookWorkingFile,
  RunNotebookCellRequest
} from '../../shared/notebook'
import { uncapturedReadEvidence } from '../../shared/notebook'
import type { NotebookRunRiskReceipt } from '../../shared/notebook'
import { getAppClaudeConfigDir } from '../settings/provider-env'
import {
  unresolvedExecutionProtectionSnapshot,
  type ExecutionProtectionSnapshot,
  type ExecutionSurface
} from '../../shared/execution-protection'
import { NotebookDataExecutionAdmissionOwner } from './data-execution-admission'
import {
  EnvironmentManifestPublicationError,
  EnvironmentStateTracker,
  type EnvironmentCaptureTarget
} from './environment-state-tracker'
import { detectManagedRuntimeMutation } from './managed-runtime-guard'
import type { NotebookRunRepository } from './repository'
import { NotebookRunTerminalizationOwner } from './run-terminalization'
import { extractVariablesWritten } from '../../shared/run-dependencies'
import type {
  NotebookSessionAggregate,
  NotebookSessionExecutionResult,
  NotebookSessionMcpRpcConnection,
  NotebookSessionResolvedInterpreter,
  NotebookSessionRuntimeBinding
} from './session-aggregate'
import {
  NotebookShellProcessAdapter,
  type NotebookShellProcess,
  type NotebookShellResult
} from './shell-process'
import { startWorkingFileObservation } from './working-file-observer'
import { createLogger } from '../logger'
import { NotebookRunDeclinedError, resolveNotebookRunRiskGate } from './run-risk-receipt'
import { NotebookMemoryPressureError, readNotebookMemoryPressure } from './memory-pressure'
import {
  requiresNotebookMemoryConfirmation,
  type NotebookMemoryReading
} from '../../shared/notebook-memory'

type NotebookControlResult = Pick<
  NotebookSessionExecutionResult,
  | 'status'
  | 'stdout'
  | 'stderr'
  | 'traceback'
  | 'outputs'
  | 'workingFiles'
  | 'fileCapture'
  | 'fileReads'
>

type NotebookControlCompletionInterceptor = {
  intercept<T>(options: {
    context: {
      sessionId: string
      turnId: string
      controlInvocationGeneration: number
      toolInvocationId: string
      originatingTurnId?: string
      originatingUserMessageId?: string
      attachmentIds?: string[]
      artifactIds?: string[]
    }
    execute(): Promise<T>
  }): Promise<{ kind: 'deliver'; result: T } | { kind: 'captured' }>
}

class NotebookControlCompletionCapturedError extends Error {
  constructor() {
    super('Control tool completion was captured for specialist handoff.')
    this.name = 'NotebookControlCompletionCapturedError'
  }
}

type McpRpcConnectionBinding = { sessionId: string; projectId: string }
type McpRpcConnectionResolver = (
  binding: McpRpcConnectionBinding
) => Promise<NotebookSessionMcpRpcConnection>

type NotebookExecutionOwnerOptions = {
  configRoot: string
  repository: Pick<NotebookRunRepository, 'updateKernelStatus'>
  runTerminalization: NotebookRunTerminalizationOwner
  dataExecutionAdmission: NotebookDataExecutionAdmissionOwner
  // v2.1.0: asks the user before a cell the risk review flagged runs. Wired by the composition root to the
  // same approval card the agent's tool calls use; absent means "no approver" (logged loudly at the gate).
  reviewNotebookRun?: (input: {
    sessionId: string
    code: string
    language: NotebookLanguage
    receipt: NotebookRunRiskReceipt
  }) => Promise<boolean>
  environmentStateTracker: Pick<EnvironmentStateTracker, 'prepareRun' | 'captureCompletedRun'>
  createEnvironmentCaptureTarget: (
    language: NotebookLanguage,
    environment: string,
    binding: NotebookSessionRuntimeBinding | undefined,
    resolvedInterpreter: NotebookSessionResolvedInterpreter | undefined,
    runtimeRoot: string
  ) => EnvironmentCaptureTarget
  persistKernelStatus: (
    session: NotebookSessionAggregate,
    status: 'running' | 'idle',
    processKey: string
  ) => Promise<void>
  getMcpRpcConnectionResolver: () => McpRpcConnectionResolver | undefined
  notifyAvailable: (session: NotebookSessionAggregate, source: NotebookRunSource) => void
  // The protection level each run executes at, captured at run start and persisted with the run.
  // Required rather than optional: a construction that cannot answer this would silently write runs
  // with no protection evidence, which is the gap this feature exists to close.
  resolveExecutionProtection: (surface: ExecutionSurface) => Promise<ExecutionProtectionSnapshot>
  // The machine's memory reading, injected so the acceptance lane can force a pressured reading on a
  // healthy box. Defaults to the platform reader in ./memory-pressure.
  readMemoryPressure?: () => Promise<NotebookMemoryReading>
  platform?: NodeJS.Platform
  shellProcess?: NotebookShellProcess
}

const errorToExecutionResult = (error: unknown, cwd: string): NotebookSessionExecutionResult => {
  const message = error instanceof Error ? error.message : String(error)

  return {
    status: 'failed',
    stdout: '',
    stderr: message,
    traceback: message,
    cwdAfter: cwd,
    outputs: [{ type: 'error', message, traceback: message }]
  }
}

const CANCELLED_MESSAGE =
  'Run cancelled: the runtime was disabled (stop running work) while this cell was executing.'
const cancelledExecutionResult = (cwd: string): NotebookSessionExecutionResult => ({
  ...errorToExecutionResult(new Error(CANCELLED_MESSAGE), cwd),
  status: 'cancelled'
})
class NotebookExecutionOwner {
  private readonly shellProcess: NotebookShellProcess
  private readonly readMemoryPressure: () => Promise<NotebookMemoryReading>
  private controlCompletionInterceptor: NotebookControlCompletionInterceptor | undefined

  constructor(private readonly options: NotebookExecutionOwnerOptions) {
    this.shellProcess = options.shellProcess ?? new NotebookShellProcessAdapter(options.platform)
    this.readMemoryPressure = options.readMemoryPressure ?? (() => readNotebookMemoryPressure())
  }

  // Resolves the protection evidence for one run. A failing resolver must not block the execution the
  // user asked for, but it must not be silent either: the run then records the floor with the reason
  // named, so an unmeasured level can never read as "measured and fine".
  private async executionProtectionEvidence(
    surface: ExecutionSurface
  ): Promise<Pick<NotebookRunRecord, 'executionProtection'>> {
    try {
      return { executionProtection: await this.options.resolveExecutionProtection(surface) }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      console.error(`[notebook] Execution protection could not be resolved: ${detail}`)
      return {
        executionProtection: unresolvedExecutionProtectionSnapshot({
          surface,
          platform: this.options.platform ?? process.platform,
          detail
        })
      }
    }
  }

  setControlCompletionInterceptor(
    interceptor: NotebookControlCompletionInterceptor | undefined
  ): void {
    this.controlCompletionInterceptor = interceptor
  }
  async executeDataCell(
    session: NotebookSessionAggregate,
    request: RunNotebookCellRequest
  ): Promise<NotebookRunRecord> {
    const cell = session.cellView(request.cellId)
    if (session.isCellReceiving(cell.id)) {
      throw new Error(`Notebook cell is still receiving code: ${cell.id}`)
    }
    const route = this.options.dataExecutionAdmission.route(session, cell.language)
    return session.enqueueExecution(route.processKey, () =>
      this.executeDataCellExclusive(session, cell, request)
    )
  }
  private async executeDataCellExclusive(
    session: NotebookSessionAggregate,
    cell: Readonly<NotebookCell>,
    request: RunNotebookCellRequest
  ): Promise<NotebookRunRecord> {
    this.options.notifyAvailable(session, request.source ?? 'agent')
    const { runId } = this.options.runTerminalization.allocateRunIdentity()
    const startedAt = Date.now()
    const executionCount = session.nextExecutionCount()
    const cwdBefore = session.cwd
    // v2.1.0: the app's own run path asks before a reviewed cell runs. Keyed off the request's origin on
    // purpose — the agent's path is gated by the ACP permission broker (the same receipt rides its
    // request), and asking again here would put two cards on one decision. Runs BEFORE admission: a
    // declined cell must not provision a runtime or touch the kernel.
    if (request.source === 'user') {
      const { gate, receipt } = await resolveNotebookRunRiskGate({
        code: cell.code,
        sessionId: session.sessionId,
        language: cell.language,
        reviewer: this.options.reviewNotebookRun
      })
      if (gate === 'unreviewed') {
        // Loud, never silent: a reviewed run must not slip through just because no approver was wired.
        createLogger('notebook').warn(
          'notebook run risk review has no approver; running without asking',
          {
            sessionId: session.sessionId,
            runId,
            ruleIds: receipt.hits.map((hit) => hit.ruleId)
          }
        )
      }
      if (gate === 'decline') {
        throw new NotebookRunDeclinedError(receipt.hits.map((hit) => hit.ruleId))
      }
    }
    // The machine's memory is asked about before admission as well: provisioning a runtime or starting a
    // kernel on a box the OS already reports as pressured is the way a 3 GB cell turns into a killed
    // kernel with no explanation. Only the window's own runs are gated — an agent run has no human to
    // ask, and the reading rides its session for the operator instead of silently refusing it.
    if (request.source === 'user' && request.memoryPressureAcknowledged !== true) {
      const reading = await this.readMemoryPressure()
      if (requiresNotebookMemoryConfirmation(reading)) {
        createLogger('notebook').warn(
          'notebook run refused until the window confirms memory pressure',
          {
            sessionId: session.sessionId,
            runId,
            level: reading.level,
            signal: reading.signal
          }
        )
        throw new NotebookMemoryPressureError({
          level: reading.level === 'critical' ? 'critical' : 'warn',
          reading
        })
      }
    }
    const admission = await this.options.dataExecutionAdmission.admit(session, cell)
    const { environment, processKey } = admission.route
    const { binding, resolvedInterpreter } = admission
    session.markCellRunning(cell.id, runId, executionCount)
    const runningRun: NotebookRunRecord = {
      runId,
      cellId: cell.id,
      source: request.source ?? 'agent',
      inputKind: request.inputKind ?? 'cell',
      kernelKind: cell.language,
      script: cell.code,
      variablesWritten: extractVariablesWritten(cell.code),
      status: 'running',
      startedAt,
      cwdBefore,
      executionCount,
      environment,
      ...request.provenanceContext,
      ...(await this.executionProtectionEvidence('notebook')),
      text: { stdout: '', stderr: '', traceback: '', plain: [] },
      outputs: [],
      artifacts: [],
      workingFiles: [],
      inputFiles: request.provenanceContext ? (request.registeredInputFiles ?? []) : []
    }
    if (!existsSync(cwdBefore)) {
      console.error(
        `[notebook] Session cwd is missing before execution, the kernel may run in an unexpected directory: ${cwdBefore}`
      )
    }
    const kernelMarkedRunning = admission.rejection === undefined
    if (kernelMarkedRunning) {
      session.clearKernelTerminated(processKey)
      await this.options.persistKernelStatus(session, 'running', processKey)
    }
    let executedOnLiveKernel = true
    let reachedExecutor = false
    const { run } = await this.options.runTerminalization.run({
      session,
      runningRun,
      invoke: () =>
        this.options.dataExecutionAdmission.runShared(admission, async (rejection) => {
          if (rejection !== undefined) {
            executedOnLiveKernel = false
            return errorToExecutionResult(rejection, cwdBefore)
          }
          const target = this.options.createEnvironmentCaptureTarget(
            cell.language,
            environment,
            binding,
            resolvedInterpreter,
            session.runtimeRoot
          )
          let environmentRunStart
          try {
            environmentRunStart = await this.options.environmentStateTracker.prepareRun(target)
          } catch (error) {
            executedOnLiveKernel = false
            return errorToExecutionResult(error, cwdBefore)
          }
          reachedExecutor = true
          const result = await session
            .execute({
              code: cell.code,
              cwd: cwdBefore,
              language: cell.language,
              environment,
              notebookSessionRoot: session.notebookSessionRoot,
              dataRoot: session.dataRoot,
              runtimeRoot: session.runtimeRoot,
              protectedDirs: [getAppClaudeConfigDir(this.options.configRoot)],
              timeoutMs: request.timeoutMs,
              resolvedInterpreter,
              inputRunLeaseId: request.inputRunLeaseId
            })
            .catch((error: unknown) => {
              executedOnLiveKernel = false
              return session.consumeForceStopped(processKey)
                ? cancelledExecutionResult(cwdBefore)
                : errorToExecutionResult(error, cwdBefore)
            })
          if (result.status !== 'completed') return result
          try {
            const capture = await this.options.environmentStateTracker.captureCompletedRun(
              target,
              result.environmentOverlay,
              environmentRunStart
            )
            return {
              ...result,
              environmentCapture: {
                state: capture.manifest.captureStatus === 'complete' ? 'available' : 'partial',
                manifestChecksum: capture.checksum,
                manifestFingerprint: capture.environmentDigest,
                ...(capture.manifest.warnings?.length
                  ? { warnings: [...capture.manifest.warnings] }
                  : {})
              },
              environmentManifest: capture.manifest,
              environmentManifestChecksum: capture.checksum,
              environmentManifestFingerprint: capture.environmentDigest
            }
          } catch (error) {
            return {
              ...result,
              environmentCapture: {
                state: 'unavailable',
                reason:
                  error instanceof EnvironmentManifestPublicationError
                    ? 'environment-manifest-publication-failed'
                    : 'environment-capture-failed'
              }
            }
          }
        }),
      postCommit: (result) => {
        session.completeCellRun(cell.id, result.status, result.cwdAfter ?? cwdBefore)
      }
    })
    if (
      !session.isKernelTerminated(processKey) &&
      (executedOnLiveKernel || (kernelMarkedRunning && !reachedExecutor))
    ) {
      await this.options.persistKernelStatus(session, 'idle', processKey)
    }
    return run
  }
  async executeControl(
    session: NotebookSessionAggregate,
    request: ExecuteNotebookControlRequest
  ): Promise<NotebookControlResult> {
    const { runId: controlInvocationId, sequence: controlInvocationGeneration } =
      this.options.runTerminalization.allocateRunIdentity()
    const rawRun = session.enqueueControl(() =>
      this.executeControlExclusive(
        session,
        request,
        controlInvocationId,
        controlInvocationGeneration
      )
    )

    // The completion gate deliberately stays outside enqueueControl: an approved continuation may
    // re-enter this same Session and must not deadlock behind the old invocation's handoff.
    const interceptor = this.controlCompletionInterceptor
    if (!interceptor) return rawRun

    const outcome = await interceptor.intercept({
      context: {
        sessionId: session.sessionId,
        turnId: controlInvocationId,
        toolInvocationId: controlInvocationId,
        controlInvocationGeneration,
        ...(request.provenanceContext
          ? {
              originatingTurnId: request.provenanceContext.promptMessageId,
              originatingUserMessageId: request.provenanceContext.promptMessageId
            }
          : {}),
        attachmentIds:
          request.registeredInputFiles
            ?.filter((input) => input.sourceKind === 'upload-version')
            .map((input) => input.sourceFileId) ?? [],
        artifactIds:
          request.registeredInputFiles
            ?.filter((input) => input.sourceKind === 'artifact-version')
            .map((input) => input.sourceFileId) ?? []
      },
      execute: () => rawRun
    })
    if (outcome.kind === 'captured') throw new NotebookControlCompletionCapturedError()
    return outcome.result
  }

  private async executeControlExclusive(
    session: NotebookSessionAggregate,
    request: ExecuteNotebookControlRequest,
    runId: string,
    controlInvocationGeneration: number
  ): Promise<NotebookControlResult> {
    this.options.notifyAvailable(session, 'agent')
    const runningRun: NotebookRunRecord = {
      runId,
      cellId: `repl-${runId}`,
      source: 'agent',
      inputKind: 'cell',
      kernelKind: 'repl',
      script: request.code,
      variablesWritten: extractVariablesWritten(request.code),
      status: 'running',
      startedAt: Date.now(),
      cwdBefore: session.cwd,
      ...request.provenanceContext,
      // The control-plane repl kernel is a local process spawned through the same wrapper as the
      // terminal, so it reports the terminal surface rather than inventing a fifth one.
      ...(await this.executionProtectionEvidence('shell')),
      text: { stdout: '', stderr: '', traceback: '', plain: [] },
      outputs: [],
      artifacts: [],
      workingFiles: [],
      inputFiles: request.provenanceContext ? (request.registeredInputFiles ?? []) : []
    }

    // The Session Aggregate caches the capability for its lifetime. One invocation lease then wraps
    // exactly the raw control dispatch and is released before completion interception begins.
    const mcpRpc = await session.resolveMcpRpcConnection(this.options.getMcpRpcConnectionResolver())
    const blockedMutation = detectManagedRuntimeMutation({
      source: request.code,
      surface: 'repl',
      runtimeRoot: session.runtimeRoot,
      cwd: session.cwd
    })
    if (!blockedMutation) {
      session.clearKernelTerminated('repl')
      await this.persistReplStatus(session, 'running')
    }

    let executedOnLiveKernel = !blockedMutation
    const { result } = await this.options.runTerminalization.run({
      session,
      runningRun,
      invoke: () =>
        (blockedMutation
          ? Promise.resolve(
              errorToExecutionResult(
                new Error(`MANAGED_RUNTIME_MUTATION_BLOCKED: ${blockedMutation.message}`),
                session.cwd
              )
            )
          : (() => {
              const releaseControlInvocation = mcpRpc?.beginControlInvocation?.({
                turnId: runId,
                controlInvocationGeneration,
                toolInvocationId: runId
              })
              return session
                .execute({
                  code: request.code,
                  kind: 'repl',
                  cwd: session.cwd,
                  notebookSessionRoot: session.notebookSessionRoot,
                  dataRoot: session.dataRoot,
                  runtimeRoot: session.runtimeRoot,
                  protectedDirs: [getAppClaudeConfigDir(this.options.configRoot)],
                  timeoutMs: request.timeoutMs,
                  mcpRpcEndpoint: mcpRpc?.endpoint,
                  mcpRpcSocketPath: mcpRpc?.socketPath,
                  mcpRpcToken: mcpRpc?.token,
                  sessionId: session.sessionId,
                  projectName: session.projectName,
                  inputRunLeaseId: request.inputRunLeaseId,
                  controlInvocationId: runId
                })
                .finally(() => releaseControlInvocation?.())
            })()
        ).catch((error: unknown) => {
          executedOnLiveKernel = false
          return errorToExecutionResult(error, session.cwd)
        })
    })

    if (executedOnLiveKernel && !session.isKernelTerminated('repl')) {
      await this.persistReplStatus(session, 'idle')
    }

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      traceback: result.traceback,
      outputs: result.outputs,
      workingFiles: result.workingFiles,
      fileCapture: result.fileCapture
    }
  }

  async executeShell(
    session: NotebookSessionAggregate,
    request: ExecuteShellRequest
  ): Promise<NotebookShellResult & { runId: string }> {
    const { runId } = this.options.runTerminalization.allocateRunIdentity()
    const runningRun: NotebookRunRecord = {
      runId,
      cellId: `bash-${runId}`,
      source: 'agent',
      inputKind: 'cell',
      kernelKind: 'bash',
      script: request.command,
      variablesWritten: extractVariablesWritten(request.command),
      status: 'running',
      startedAt: Date.now(),
      cwdBefore: session.cwd,
      ...request.provenanceContext,
      ...(await this.executionProtectionEvidence('shell')),
      text: { stdout: '', stderr: '', traceback: '', plain: [] },
      outputs: [],
      artifacts: [],
      workingFiles: [],
      inputFiles: request.provenanceContext ? (request.registeredInputFiles ?? []) : []
    }

    // No per-Session queue; the repository serializes only the durable run writes.
    const { result } = await this.options.runTerminalization.run({
      session,
      runningRun,
      invoke: async () => {
        // workspaceCwd is what makes a before hash possible at all: the observer hashes the session workspace
        // at run start, so a file changed in this run can name the bytes it changed FROM.
        const workingFileObservation = await startWorkingFileObservation({
          dataRoot: session.dataRoot,
          notebookSessionRoot: session.notebookSessionRoot,
          workspaceCwd: session.cwd
        })
        let workingFiles: NotebookWorkingFile[] = []
        let fileCapture: NotebookFileCapture | undefined
        const blockedMutation = detectManagedRuntimeMutation({
          source: request.command,
          surface: this.options.platform === 'win32' ? 'powershell' : 'bash',
          runtimeRoot: session.runtimeRoot,
          cwd: session.cwd
        })
        const shellResult = await (
          blockedMutation
            ? Promise.resolve<NotebookShellResult>({
                stdout: '',
                stderr: `MANAGED_RUNTIME_MUTATION_BLOCKED: ${blockedMutation.message}`,
                exitCode: 1
              })
            : this.shellProcess.execute({
                command: request.command,
                cwd: session.cwd,
                handoffDir: join(session.notebookSessionRoot, 'handoff'),
                runtimeRoot: session.runtimeRoot,
                timeoutMs: request.timeoutMs
              })
        ).finally(async () => {
          const observation = await workingFileObservation.finish()
          workingFiles = observation.files
          fileCapture = observation.capture
        })
        const status: NotebookRunStatus =
          shellResult.exitCode === 0
            ? 'completed'
            : shellResult.exitCode === null
              ? 'timeout'
              : 'failed'
        const outputs: NotebookOutput[] = [
          ...(shellResult.stdout
            ? [{ type: 'stream' as const, name: 'stdout' as const, text: shellResult.stdout }]
            : []),
          ...(shellResult.stderr
            ? [{ type: 'stream' as const, name: 'stderr' as const, text: shellResult.stderr }]
            : [])
        ]

        return {
          status,
          stdout: shellResult.stdout,
          stderr: shellResult.stderr,
          traceback: '',
          cwdAfter: session.cwd,
          outputs,
          workingFiles,
          fileCapture,
          // A shell run has no interpreter hook to report reads: named, so the empty list it produces
          // is never mistaken for "this run read nothing".
          fileReads: uncapturedReadEvidence('kernel-language-unsupported'),
          exitCode: shellResult.exitCode
        }
      }
    })

    // The run identity is allocated above and recorded in run.json; it comes back with the result because a
    // shell run can produce the file a notebook cell could not, and sealing that file as an artifact needs the
    // run it came from. Without it, a Bash-produced figure could never carry a producerRunId.
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, runId }
  }

  private async persistReplStatus(
    session: NotebookSessionAggregate,
    status: 'running' | 'idle'
  ): Promise<void> {
    session.setKernelStatus('repl', status)
    try {
      await this.options.repository.updateKernelStatus({
        projectName: session.projectName,
        sessionId: session.sessionId,
        status
      })
    } catch {
      // Best effort: status persistence must not replace an execution result.
    }
  }
}

export { NotebookControlCompletionCapturedError, NotebookExecutionOwner }
export type { NotebookControlCompletionInterceptor, NotebookControlResult }
