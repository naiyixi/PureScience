import { useCallback, useEffect, useState } from 'react'

import type {
  PureBioRuntimeInstallResult,
  PureBioRuntimeRemoveResult,
  PureBioRuntimeView
} from '../../../../shared/purebio-runtime'

// The settings window's view of the downloadable PureBio-agent runtime: what is installed (status + pinned
// version/sha, no paths) and the one action that fetches the published bundle. The install itself runs in
// main (download → sha256 → atomic move); this hook only holds the state the button renders.
export type PureBioRuntimeControlState = {
  // null while the first read has not answered (or when the bridge has no such method, e.g. a test window).
  view: PureBioRuntimeView | null
  installing: boolean
  removing: boolean
  // `kind` says which key failed, so the line under the buttons can name the right action.
  error: { reason: string; detail: string; kind?: 'install' | 'remove' } | null
}

export type UsePureBioRuntime = PureBioRuntimeControlState & {
  install: () => Promise<void>
  remove: () => Promise<void>
  refresh: () => Promise<void>
}

const errorDetail = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const usePureBioRuntime = (): UsePureBioRuntime => {
  const [view, setView] = useState<PureBioRuntimeView | null>(null)
  const [installing, setInstalling] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<PureBioRuntimeControlState['error']>(null)

  // Read this while rendering: the bridge is absent in web mode and in most test windows, and resolving
  // that here keeps the effect free of a synchronous setState.
  const read =
    typeof window.api?.settings?.getPurebioRuntime === 'function'
      ? window.api.settings.getPurebioRuntime
      : undefined

  useEffect(() => {
    if (!read) return
    let active = true
    void Promise.resolve(read())
      .then((result) => {
        if (active) setView(result)
      })
      .catch((failure: unknown) => {
        if (active)
          setError({ reason: 'ipc-failed', detail: errorDetail(failure), kind: 'install' })
      })
    return () => {
      active = false
    }
  }, [read])

  const refresh = useCallback(async (): Promise<void> => {
    const api = window.api?.settings
    if (typeof api?.getPurebioRuntime !== 'function') return
    try {
      setView(await api.getPurebioRuntime())
    } catch (failure) {
      setError({ reason: 'ipc-failed', detail: errorDetail(failure), kind: 'install' })
    }
  }, [])

  const install = useCallback(async (): Promise<void> => {
    const api = window.api?.settings
    if (typeof api?.installPurebioRuntime !== 'function' || installing || removing) return
    setInstalling(true)
    setError(null)
    try {
      const result: PureBioRuntimeInstallResult = await api.installPurebioRuntime()
      if (result.ok) {
        setView(result.runtime)
      } else {
        setError({ reason: result.reason, detail: result.detail, kind: 'install' })
      }
    } catch (failure) {
      setError({ reason: 'ipc-failed', detail: errorDetail(failure), kind: 'install' })
    } finally {
      setInstalling(false)
    }
  }, [installing, removing])

  const remove = useCallback(async (): Promise<void> => {
    const api = window.api?.settings
    if (typeof api?.uninstallPurebioRuntime !== 'function' || installing || removing) return
    setRemoving(true)
    setError(null)
    try {
      const result: PureBioRuntimeRemoveResult = await api.uninstallPurebioRuntime()
      if (result.ok) {
        setView(result.view)
      } else {
        setError({ reason: result.reason, detail: result.detail, kind: 'remove' })
      }
    } catch (failure) {
      setError({ reason: 'ipc-failed', detail: errorDetail(failure), kind: 'remove' })
    } finally {
      setRemoving(false)
    }
  }, [installing, removing])

  return { view, installing, removing, error, install, remove, refresh }
}
