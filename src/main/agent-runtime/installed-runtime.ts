// Chooses which PureBio-agent runtime a turn uses: the downloaded bundle when one is installed and verifies,
// otherwise the implementation compiled into the app.
//
// The composition root calls this per turn (one agent per prompt), so installing a bundle or removing one
// changes the next turn without a restart. A downloaded install that fails verification is *not* silently
// treated as "no download": the returned `downloaded` block carries the reason so the caller can log it, and
// only the explicit `fallbackToBundled` (default true while the bundled copy is still shipped) decides whether
// the turn proceeds on the in-app copy.
import { createPureBioAgent as createBundledPureBioAgent } from './assemble'
import { readInstalledPureBioRuntime } from './runtime-installer'
import { loadPureBioRuntimeBundle, type PureBioRuntimeFactory } from './runtime-bundle'

export type PureBioRuntimeSource = 'downloaded' | 'bundled'

export type ResolvedPureBioRuntime = {
  source: PureBioRuntimeSource
  createPureBioAgent: PureBioRuntimeFactory
  version?: string
  sha256?: string
}

export type PureBioRuntimeResolution = {
  runtime: ResolvedPureBioRuntime
  // Present when an installed download exists but could not be used; the caller logs it and knows which copy ran.
  downloadedProblem?: { reason: string; detail: string }
}

export type ResolvePureBioRuntimeOptions = {
  /** When true (default) a missing/broken download falls back to the bundled copy instead of failing the turn. */
  fallbackToBundled?: boolean
}

export const resolvePureBioRuntime = async (
  runtimeRoot: string,
  options: ResolvePureBioRuntimeOptions = {}
): Promise<PureBioRuntimeResolution | { ok: false; reason: string; detail: string }> => {
  const fallbackToBundled = options.fallbackToBundled !== false
  const state = await readInstalledPureBioRuntime(runtimeRoot)

  const bundled = (problem?: { reason: string; detail: string }): PureBioRuntimeResolution => ({
    runtime: { source: 'bundled', createPureBioAgent: createBundledPureBioAgent },
    ...(problem === undefined ? {} : { downloadedProblem: problem })
  })

  if (state.status === 'not-installed') {
    return fallbackToBundled
      ? bundled()
      : { ok: false, reason: 'not-installed', detail: 'no PureBio runtime bundle is installed' }
  }
  if (state.status === 'invalid') {
    const problem = { reason: state.reason, detail: state.detail }
    return fallbackToBundled ? bundled(problem) : { ok: false, ...problem }
  }

  const loaded = await loadPureBioRuntimeBundle(state.directory)
  if (!loaded.ok) {
    const problem = { reason: loaded.reason, detail: loaded.detail }
    return fallbackToBundled ? bundled(problem) : { ok: false, ...problem }
  }
  return {
    runtime: {
      source: 'downloaded',
      createPureBioAgent: loaded.runtime.createPureBioAgent,
      version: loaded.runtime.version,
      sha256: loaded.runtime.sha256
    }
  }
}
