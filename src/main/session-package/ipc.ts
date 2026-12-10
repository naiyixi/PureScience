import { BrowserWindow, dialog } from 'electron'

import type {
  SessionPackageImportPreview,
  SessionPackageImportRecord,
  SessionPackageImportRequest
} from '../../shared/session-package-import'
import { ipcMainHandle } from '../ipc-handler-registry'
import { sessionPackageSavePanelOptions } from '../native-file-dialogs'
import { inspectSessionPackage } from './import'
import type { SessionPackageImportOwner } from './import-owner'
import { createSessionPackageOwner, type SessionPackageOwnerDeps } from './owner'
import { importSessionPackage, type SessionPackageImportDeps } from './import-session'
import { readPackageFile } from './package-bytes'

// The desktop side of the export. The dialog lives here, not in the owner, because only the adapter
// knows which window invoked the channel — and the sheet must belong to that window.
export type SessionPackageIpcDeps = Omit<SessionPackageOwnerDeps, 'showSaveDialog' | 'now'>

const saveDialogOptions = (suggestedFileName: string): Electron.SaveDialogOptions =>
  sessionPackageSavePanelOptions(suggestedFileName)

const registerSessionPackageIpcHandlers = (
  deps: SessionPackageIpcDeps,
  owner = createSessionPackageOwner(deps)
): void => {
  ipcMainHandle('sessions:export-package', (event, request) =>
    owner.exportPackage(request, {
      showSaveDialog: async (suggestedFileName) => {
        const window = BrowserWindow.fromWebContents(event.sender) ?? undefined
        const options = saveDialogOptions(suggestedFileName)
        const result = window
          ? await dialog.showSaveDialog(window, options)
          : await dialog.showSaveDialog(options)
        return result.canceled || !result.filePath ? null : result.filePath
      }
    })
  )
}

export { registerSessionPackageIpcHandlers }

// The import half of the desktop surface. Preview never writes: it reads the archive, reports what it
// holds and what it refuses, and leaves the choice to a second, explicit call.
export type SessionPackageImportIpcDeps = {
  owner: SessionPackageImportOwner
  /** Chooses a package with the OS dialog. Absent where no dialog can exist. */
  showOpenDialog?: (window?: BrowserWindow) => Promise<string | null>
  /**
   * Reads the record beside a session. Deliberately the SAME reader the run guard uses, so the posture
   * the window shows is the posture that is enforced — a second notion of "imported" could disagree
   * with the file that actually refuses execution.
   */
  readImportRecord?: (
    projectId: string,
    sessionId: string
  ) => Promise<SessionPackageImportRecord | undefined>
  /**
   * 告诉所有窗口「多了一条会话」。导入是**写出一条会话**的路径却不经过会话写命令，所以这件事
   * 只能在这里做；注入而不是直接 import，是为了让这条断言在单测里能被看见。
   */
  announceImportedSession?: (landed: {
    sessionId: string
    targetProjectId: string
    event: unknown
  }) => Promise<void>
}

export const registerSessionPackageImportIpcHandlers = (
  deps: SessionPackageImportIpcDeps
): void => {
  ipcMainHandle(
    'sessions:preview-package',
    async (event, request: { packagePath?: string } | undefined) => {
      const window = BrowserWindow.fromWebContents(event.sender) ?? undefined
      let packagePath = request?.packagePath
      if (!packagePath) {
        // `null` means the user closed the picker; that is not a refusal of a package.
        packagePath = (await deps.showOpenDialog?.(window)) ?? undefined
        if (!packagePath) return null
      }
      const bytes = await readPackageFile(packagePath).catch(() => undefined)
      if (!bytes)
        return { accepted: false, reason: 'not-a-package' } satisfies SessionPackageImportPreview
      // 把选中的路径带回去：面板的「导入」按钮要求 `preview.packagePath` 在场才可点，而这个字段
      // 只能由适配器给（读包函数只认字节）。少了它，面板会显示完整的预览却没有任何可点的导入按钮。
      return { ...inspectSessionPackage(bytes), packagePath }
    }
  )

  ipcMainHandle('sessions:import-package', async (event, request: SessionPackageImportRequest) => {
    const result = await importSessionPackage(
      deps.owner.ports(readPackageFile) satisfies SessionPackageImportDeps,
      request
    )
    // 导入写出的是一条**新会话**，但这条路径不经过会话写命令，没有别处会替它发 `session:created`。
    // 不发，侧栏就不会出现刚导入的会话 —— 磁盘上有、界面上没有，用户只能重启才发现它。
    if (result.ok && request?.confirm?.targetProjectId) {
      await deps.announceImportedSession?.({
        sessionId: result.sessionId,
        targetProjectId: request.confirm.targetProjectId,
        event
      })
    }
    return result
  })

  // The posture of an imported session, for the window that opens it. Read-only and non-writing: it
  // reports the record the import already wrote (where the session came from, when it left the other
  // machine, and the refusal it carries). `null` means an ordinary session — the absence of the record
  // IS the answer, so no second flag is invented here.
  ipcMainHandle(
    'sessions:import-posture',
    async (_event, request: { projectId?: string; sessionId?: string } | undefined) => {
      const { projectId, sessionId } = request ?? {}
      if (!projectId || !sessionId || !deps.readImportRecord) return null
      return (await deps.readImportRecord(projectId, sessionId).catch(() => undefined)) ?? null
    }
  )
}
