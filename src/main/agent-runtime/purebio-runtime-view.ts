// The two operations the settings window can ask for on the downloadable PureBio-agent runtime: read the
// current state and install the published bundle. Both are thin — the verification logic lives in
// runtime-installer.ts / runtime-bundle.ts; this only maps its results onto the renderer-facing view and
// resolves the runtime root the way the rest of the app does (`<dataRoot>/runtime`).
import { resolveDataRoot } from '../storage-root'
import { getRuntimeRoot } from '../notebook/repository'

import {
  installPureBioRuntime,
  readInstalledPureBioRuntime,
  removePureBioRuntime,
  resolvePureBioRuntimeBaseUrl
} from './runtime-installer'
import type { PureBioRuntimeInstallState } from './runtime-installer'
import type {
  PureBioRuntimeInstallResult,
  PureBioRuntimeRemoveResult,
  PureBioRuntimeView
} from '../../shared/purebio-runtime'

export const toPureBioRuntimeView = (state: PureBioRuntimeInstallState): PureBioRuntimeView => {
  if (state.status === 'installed') {
    return {
      status: 'installed',
      version: state.version,
      sha256: state.sha256,
      installedAt: state.installedAt
    }
  }
  if (state.status === 'invalid') {
    return { status: 'invalid', reason: state.reason, detail: state.detail }
  }
  return { status: 'not-installed' }
}

export const defaultPureBioRuntimeRoot = (): string => getRuntimeRoot(resolveDataRoot())

export const readPureBioRuntimeView = async (
  runtimeRoot: string = defaultPureBioRuntimeRoot()
): Promise<PureBioRuntimeView> =>
  toPureBioRuntimeView(await readInstalledPureBioRuntime(runtimeRoot))

export const installPureBioRuntimeView = async (
  runtimeRoot: string = defaultPureBioRuntimeRoot()
): Promise<PureBioRuntimeInstallResult> => {
  const installed = await installPureBioRuntime({
    runtimeRoot,
    baseUrl: resolvePureBioRuntimeBaseUrl()
  })
  if (!installed.ok) {
    return { ok: false, reason: installed.reason, detail: installed.detail }
  }
  // Re-read rather than trusting the install result so the view always describes what is actually on disk.
  return { ok: true, runtime: await readPureBioRuntimeView(runtimeRoot) }
}

export const uninstallPureBioRuntimeView = async (
  runtimeRoot: string = defaultPureBioRuntimeRoot()
): Promise<PureBioRuntimeRemoveResult> => {
  const removed = await removePureBioRuntime(runtimeRoot)
  if (!removed.ok) {
    return { ok: false, reason: removed.reason, detail: removed.detail }
  }
  // Re-read for the same reason install does: the view describes what is on disk now.
  return { ok: true, view: await readPureBioRuntimeView(runtimeRoot) }
}
