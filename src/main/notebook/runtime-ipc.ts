import { dialog } from 'electron'

import { ipcMainHandle } from '../ipc-handler-registry'

import type { NotebookLanguage } from '../../shared/notebook'
import type { ImportLockRequest, NamedEnvironmentRequest } from '../../shared/notebook-env'
import type { EnvironmentLockExportRequest } from './environment-lock-export'
import type { RuntimePackageMutation, RuntimeSelection } from '../../shared/notebook-runtime'
import { broadcastNotebookEnvProgress } from './env-ipc'
import type { RuntimeSelectionWorkflows } from './runtime-selection-workflows'

export type RuntimeIpcOptions = {
  // Injectable for tests; production defaults to the Electron native open-file dialog.
  showOpenDialog?: () => Promise<string | null>
}

// Registers renderer-callable runtime-selection commands while keeping native host interaction in
// the Electron adapter. Application ordering and state ownership live behind the workflow interface.
const registerRuntimeIpcHandlers = (
  workflows: RuntimeSelectionWorkflows,
  options: RuntimeIpcOptions = {}
): void => {
  ipcMainHandle('runtime:survey', () => workflows.survey())

  ipcMainHandle('runtime:list-environments', () => workflows.listEnvironments())

  ipcMainHandle(
    'runtime:list-packages',
    (_event, request: { language: NotebookLanguage; envId: string }) =>
      workflows.listPackages(request)
  )

  ipcMainHandle('runtime:list-package-counts', (_event, request: { language: NotebookLanguage }) =>
    workflows.listPackageCounts(request)
  )

  // IC13: the Settings "Packages" dialog installs/removes here. The workflow resolves `envId` against
  // live discovery and delegates to the same package service the agent's manage_packages uses, so the
  // window cannot install around the authorization gate — and its named refusals come back as results.
  ipcMainHandle('runtime:manage-packages', (_event, request: RuntimePackageMutation) =>
    workflows.managePackages(request)
  )

  ipcMainHandle(
    'runtime:set-selection',
    (_event, request: { language: NotebookLanguage; selection: RuntimeSelection | null }) =>
      workflows.setSelection(request)
  )

  ipcMainHandle('runtime:get-enablement', (_event, request: { language: NotebookLanguage }) =>
    workflows.getEnablement(request)
  )

  ipcMainHandle(
    'runtime:describe-usage',
    (_event, request: { language: NotebookLanguage; envId: string }) =>
      workflows.describeUsage(request)
  )

  ipcMainHandle(
    'runtime:set-environment-enabled',
    (
      _event,
      request: { language: NotebookLanguage; envId: string; enabled: boolean; force?: boolean }
    ) => workflows.setEnvironmentEnabled(request)
  )

  ipcMainHandle(
    'runtime:set-install-authorized',
    (_event, request: { language: NotebookLanguage; envId: string; authorized: boolean }) =>
      workflows.setInstallAuthorized(request)
  )

  ipcMainHandle('runtime:pick-interpreter', async (): Promise<string | null> => {
    try {
      if (options.showOpenDialog) return await options.showOpenDialog()
      const result = await dialog.showOpenDialog({ properties: ['openFile'] })
      return result.filePaths[0] ?? null
    } catch (err) {
      // Never let a picker failure surface as a raw rejection to the renderer; the choose action
      // becomes a no-op instead.
      console.error('[runtime-ipc] pick-interpreter failed', err)
      return null
    }
  })

  ipcMainHandle(
    'runtime:register-interpreter',
    (_event, request: { language: NotebookLanguage; path: string }) => workflows.register(request)
  )

  ipcMainHandle(
    'runtime:unregister-interpreter',
    (_event, request: { language: NotebookLanguage; path: string }) => workflows.unregister(request)
  )

  // A7 external-lock import. Progress is broadcast on the EXISTING notebook-env:progress event with a
  // distinct `phase` the store routes into its own slot (never the per-language provisioning cards).
  ipcMainHandle('runtime:import-lock', (_event, request: ImportLockRequest) =>
    workflows.importLock(request, (progress) => broadcastNotebookEnvProgress(progress))
  )

  // P8: exporting a lock from the prefix that is installed HERE, and the pre-flight an importer reads
  // before trusting one. Both touch only this machine (the prefix, the shared package cache), and both
  // are the Electron half of commands the router already exposes to the local Web surface — a command
  // group entry alone is not a renderer channel: the panel's `invoke` reaches `ipcMain`, so it needs a
  // handler here or the UI reports "No handler registered" while every inventory test stays green.
  ipcMainHandle('runtime:export-lock', (_event, request: EnvironmentLockExportRequest) =>
    workflows.exportLock(request)
  )

  ipcMainHandle('runtime:assess-lock', (_event, request: { lockText: string }) =>
    workflows.assessLock(request)
  )

  // Audit P0-8: the named environments (the set notebooks select from) and removal of one — the surface
  // an external-lock import used to be a dead end without.
  ipcMainHandle('runtime:manage-named-environments', (_event, request: NamedEnvironmentRequest) =>
    workflows.manageNamedEnvironments(request)
  )
}

export { registerRuntimeIpcHandlers }
