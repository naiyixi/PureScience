import { useCallback, useEffect, useState } from 'react'

import type {
  PureBioRuntimeInstallResult,
  PureBioRuntimeView
} from '../../../../shared/purebio-runtime'

// The settings window's view of the downloadable PureBio-agent runtime: what is installed (status + pinned
// version/sha, no paths) and the one action that fetches the published bundle. The install itself runs in
// main (download → sha256 → atomic move); this hook only holds the state the button renders.
export type PureBioRuntimeControlState = {
  // null while the first read has not answered (or when the bridge has no such method, e.g. a test window).
  view: PureBioRuntimeView | null
  installing: boolean
  error: { reason: string; detail: string } | null
}

export type UsePureBioRuntime = PureBioRuntimeControlState & {
  install: () => Promise<void>
  refresh: () => Promise<void>
}

const errorDetail = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const usePureBioRuntime = (): UsePureBioRuntime => {
  const [view, setView] = useState<PureBioRuntimeView | null>(null)
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState<{ reason: string; detail: string } | null>(null)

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
        if (active) setError({ reason: 'ipc-failed', detail: errorDetail(failure) })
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
      setError({ reason: 'ipc-failed', detail: errorDetail(failure) })
    }
  }, [])

  const install = useCallback(async (): Promise<void> => {
    const api = window.api?.settings
    if (typeof api?.installPurebioRuntime !== 'function' || installing) return
    setInstalling(true)
    setError(null)
    try {
      const result: PureBioRuntimeInstallResult = await api.installPurebioRuntime()
      if (result.ok) {
        setView(result.runtime)
      } else {
        setError({ reason: result.reason, detail: result.detail })
      }
    } catch (failure) {
      setError({ reason: 'ipc-failed', detail: errorDetail(failure) })
    } finally {
      setInstalling(false)
    }
  }, [installing])

  return { view, installing, error, install, refresh }
}
