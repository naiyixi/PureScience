// Chooses the PureBio-agent runtime a turn uses: the downloaded bundle installed under the runtime root.
//
// The implementation is no longer compiled into the app bundle — `assemble.ts` is only the source that
// `scripts/build-purebio-runtime.mjs` bundles for download. A missing, tampered or unloadable install is
// therefore a named refusal (`not-installed`, the verifier's reason, or the loader's), never a silent
// fallback to another copy: the card in Settings → Agent shows the download key for exactly this state.
//
// The composition root calls this per turn (one agent per prompt), so installing a bundle or removing one
// changes the next turn without a restart.
import { readInstalledPureBioRuntime } from './runtime-installer'
import { loadPureBioRuntimeBundle, type PureBioRuntimeFactory } from './runtime-bundle'

export type ResolvedPureBioRuntime = {
  version: string
  sha256: string
  createPureBioAgent: PureBioRuntimeFactory
}

export type PureBioRuntimeResolution = {
  runtime: ResolvedPureBioRuntime
}

export type PureBioRuntimeResolutionFailure = { ok: false; reason: string; detail: string }

export const resolvePureBioRuntime = async (
  runtimeRoot: string
): Promise<PureBioRuntimeResolution | PureBioRuntimeResolutionFailure> => {
  const state = await readInstalledPureBioRuntime(runtimeRoot)
  if (state.status === 'not-installed') {
    return {
      ok: false,
      reason: 'not-installed',
      detail: 'no PureBio-agent runtime bundle is installed'
    }
  }
  if (state.status === 'invalid') {
    return { ok: false, reason: state.reason, detail: state.detail }
  }
  const loaded = await loadPureBioRuntimeBundle(state.directory)
  if (!loaded.ok) return { ok: false, reason: loaded.reason, detail: loaded.detail }
  return {
    runtime: {
      version: loaded.runtime.version,
      sha256: loaded.runtime.sha256,
      createPureBioAgent: loaded.runtime.createPureBioAgent
    }
  }
}
