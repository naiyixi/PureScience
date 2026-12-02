import type {
  AcpCreateSessionResponse,
  AcpPromptRequest,
  AcpResumeSessionRequest,
  AcpSetPermissionProfileRequest
} from '../../shared/acp'
import { toAgentFrameworkId } from '../../shared/settings'
import type { TaskNotificationService } from '../notifications/task-notifications'
import type { TaskAgentPort, TaskAgentPromptRequest, TaskAgentSession } from '../tasks/task-runner'
import type { AcpCreateSessionWorkflow } from './create-session-workflow'

type AcpTaskAgentRuntime = {
  getSnapshot(): { sessionIds: string[] }
  resumeSession(request: AcpResumeSessionRequest): Promise<AcpCreateSessionResponse>
  setPermissionProfile(request: AcpSetPermissionProfileRequest): Promise<unknown>
  sendPrompt(request: AcpPromptRequest): Promise<unknown>
}

// Tasks resume ACP sessions only; a session that ran on the built-in runtime has no provider session to
// hand back, so the id is narrowed at this seam instead of leaking `builtin` into task bookkeeping.
const toTaskAgentSession = (response: AcpCreateSessionResponse): TaskAgentSession => ({
  ...response,
  frameworkId: toAgentFrameworkId(response.frameworkId)
})

type TaskPromptNotifications = Pick<TaskNotificationService, 'trackPrompt' | 'untrackPrompt'>

type SessionArchiveAvailability = {
  withSessionAvailable<Result>(
    projectId: string,
    sessionId: string,
    operation: () => Promise<Result>
  ): Promise<Result>
}

const toAcpPromptRequest = (request: TaskAgentPromptRequest): AcpPromptRequest => ({
  sessionId: request.sessionId,
  text: request.text,
  provenanceContext: { promptMessageId: request.promptMessageId },
  ...(request.skillIds?.length ? { forcedSkillIds: request.skillIds } : {}),
  ...(request.historyPreamble ? { historyPreamble: request.historyPreamble } : {}),
  ...(request.contextReset ? { contextReset: true } : {}),
  ...(request.resumeFallback ? { resumeFallback: request.resumeFallback } : {})
})

// Adapts the provider-neutral Task seam to the existing ACP owner without exposing the coordinator,
// renderer commands, Specialist controls, or Compute management to Task automation.
const createAcpTaskAgentPort = (
  runtime: AcpTaskAgentRuntime,
  createSessionWorkflow: AcpCreateSessionWorkflow,
  notifications?: TaskPromptNotifications,
  archiveAvailability?: SessionArchiveAvailability
): TaskAgentPort => ({
  withSessionAvailable: (projectId, sessionId, operation) =>
    archiveAvailability
      ? archiveAvailability.withSessionAvailable(projectId, sessionId, operation)
      : operation(),
  listAttachedSessionIds: async () => [...runtime.getSnapshot().sessionIds],
  createSession: (request) =>
    createSessionWorkflow
      .create({
        projectName: request.projectId,
        permissionProfile: request.permissionProfile,
        ...(request.modelId ? { modelId: request.modelId } : {})
      })
      .then(toTaskAgentSession),
  resumeSession: (request) =>
    runtime
      .resumeSession({
        sessionId: request.sessionId,
        cwd: request.cwd,
        projectName: request.projectId,
        permissionProfile: request.permissionProfile,
        previousFrameworkId: request.previousFrameworkId,
        previousBackendId: request.previousBackendId
      })
      .then(toTaskAgentSession),
  setPermissionProfile: (sessionId, profile) =>
    runtime.setPermissionProfile({ sessionId, profile }).then(() => undefined),
  prompt: async (request) => {
    const acpRequest = toAcpPromptRequest(request)
    const tracked = notifications?.trackPrompt(acpRequest)
    try {
      await runtime.sendPrompt(acpRequest)
    } catch (error) {
      if (tracked) notifications?.untrackPrompt(acpRequest.sessionId, tracked)
      throw error
    }
  }
})

export { createAcpTaskAgentPort }
