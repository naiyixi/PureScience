// Refreshes a downloaded PureBio-agent runtime that is too old for the tools this app bridges into it.
//
// Why: the built-in runtime is a separately published bundle (Settings → Agent downloads it from the
// app's own channel). A bundle built before `extraTools` existed ignores the notebook and chemistry
// tool bridges without complaint, so every built-in turn runs with file tools only — measured on the
// shipped app 2026-12-23: `builtin runtime ignored extra tools` on every turn and the channel still
// serving 3.2.1, a bundle that contains no `extraTools` at all. Without this, installing the app update
// leaves an old runtime in place and the notebook stays missing until the user opens Settings.
//
// It never blocks a turn: the caller fires it and forgets. Once per process and version, so a broken
// channel cannot turn every prompt into a download attempt.
import {
  installPureBioRuntime,
  readInstalledPureBioRuntime,
  resolvePureBioRuntimeBaseUrl
} from './runtime-installer'

export type PureBioRuntimeRefreshResult =
  { status: 'updated'; version: string } | { status: 'skipped'; reason: string }

let inFlightRefresh: Promise<PureBioRuntimeRefreshResult> | undefined
let attemptedVersion: string | undefined

export const refreshOutdatedPureBioRuntime = (input: {
  installedVersion: string
  runtimeRoot: string
  baseUrl?: string
}): Promise<PureBioRuntimeRefreshResult> => {
  if (inFlightRefresh) return inFlightRefresh
  if (attemptedVersion === input.installedVersion) {
    return Promise.resolve({ status: 'skipped', reason: 'already-attempted' })
  }
  attemptedVersion = input.installedVersion
  inFlightRefresh = (async () => {
    try {
      const installed = await installPureBioRuntime({
        runtimeRoot: input.runtimeRoot,
        baseUrl: input.baseUrl ?? resolvePureBioRuntimeBaseUrl(),
        installedVersion: input.installedVersion
      })
      if (!installed.ok) {
        return { status: 'skipped', reason: installed.reason }
      }
      const state = await readInstalledPureBioRuntime(input.runtimeRoot)
      if (state.status !== 'installed') {
        return { status: 'skipped', reason: 'unreadable-after-install' }
      }
      if (state.version === input.installedVersion) {
        return { status: 'skipped', reason: 'channel-not-newer' }
      }
      return { status: 'updated', version: state.version }
    } finally {
      inFlightRefresh = undefined
    }
  })()
  return inFlightRefresh
}

// Test seam: forget the once-per-process guard so a test can drive the helper more than once.
export const resetPureBioRuntimeRefreshStateForTests = (): void => {
  inFlightRefresh = undefined
  attemptedVersion = undefined
}
