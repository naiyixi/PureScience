// View of the downloadable PureBio-agent runtime as the settings window sees it. No paths, no URLs: the
// renderer gets a status, the pinned version/sha and (when something is wrong) the named reason.
export type PureBioRuntimeStatus = 'not-installed' | 'installed' | 'invalid'

export type PureBioRuntimeView = {
  status: PureBioRuntimeStatus
  version?: string
  sha256?: string
  installedAt?: number
  reason?: string
  detail?: string
}

export type PureBioRuntimeInstallResult =
  { ok: true; runtime: PureBioRuntimeView } | { ok: false; reason: string; detail: string }

export type PureBioRuntimeRemoveResult =
  { ok: true; view: PureBioRuntimeView } | { ok: false; reason: string; detail: string }
