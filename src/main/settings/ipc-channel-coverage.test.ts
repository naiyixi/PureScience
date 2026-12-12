import { describe, expect, it, vi } from 'vitest'

import { RENDERER_CONTRACT_CATALOG } from '../../shared/renderer-contract-catalog'

// Issue #74 was a channel the renderer called and the main process never registered
// (`settings:detect-codex`), so the click produced "No handler registered for ..." instead of a
// detection result. Unit tests on each side both passed: the renderer's store test mocked the bridge,
// and the main process test listed a handful of channels by hand.
//
// This file is the lock for that whole class: it reads the renderer's channel names from the one
// catalogue the preload map is generated from, reads what the main process actually handed to
// Electron from the one registry, and compares the two lists. A channel added to the catalogue
// without a handler (or a handler left behind after a channel is renamed) fails here by name.
const handlers = new Map<string, (event: unknown, payload: unknown) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => unknown): void => {
      handlers.set(channel, handler)
    }
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

const { registerSettingsIpcHandlers } = await import('./ipc')
const { listRegisteredIpcChannels } = await import('../ipc-handler-registry')

// Registration only stores closures; nothing on the service or the workflows is called while the
// channels are being laid down. A stub that answers every member with another stub is therefore
// enough — and it keeps this test about the list of channels rather than about a service shape that
// drifts every time a command is added.
// The proxy target has to be callable (some members are invoked as functions and others read as
// objects), but its body is never reached: every access returns another stub.
// eslint-disable-next-line @typescript-eslint/no-empty-function
const stubTarget = function stubTarget(): void {}

const stub = (): unknown =>
  new Proxy(stubTarget as unknown as Record<PropertyKey, unknown>, {
    get: (_target, property) => (property === 'then' ? undefined : stub()),
    set: () => true,
    apply: () => undefined
  })

const registeredSettingsChannels = (): readonly string[] => {
  handlers.clear()
  registerSettingsIpcHandlers({
    service: stub() as never,
    workflows: stub() as never
  })
  return listRegisteredIpcChannels().filter((channel) => channel.startsWith('settings:'))
}

const settingsContracts = RENDERER_CONTRACT_CATALOG.filter(
  (contract) => contract.channel !== null && contract.channel.startsWith('settings:')
)
// Lifecycle channels are a pair around a subscription, not an invoke target of their own.
const settingsRequestChannels = [
  ...new Set(
    settingsContracts
      .filter((contract) => contract.kind === 'method')
      .map((contract) => contract.channel as string)
  )
].sort()
const settingsEventChannels = [
  ...new Set(
    settingsContracts
      .filter((contract) => contract.kind === 'event')
      .map((contract) => contract.channel as string)
  )
].sort()

describe('settings IPC registration covers the renderer contract', () => {
  it('reads both sides from a real source rather than a hand-kept list', () => {
    // Guards the guard: if either side ever collapses to an empty list, the comparisons below would
    // pass for the wrong reason.
    expect(settingsRequestChannels.length).toBeGreaterThan(100)
    expect(settingsEventChannels.length).toBeGreaterThan(0)
    expect(registeredSettingsChannels().length).toBeGreaterThan(100)
  })

  it('registers a handler for every settings channel the renderer can call', () => {
    const installed = new Set(registeredSettingsChannels())
    const missing = settingsRequestChannels.filter((channel) => !installed.has(channel))

    expect(missing).toEqual([])
  })

  it('does not register an event channel as an invokable handler', () => {
    const installed = new Set(registeredSettingsChannels())
    const eventsRegisteredAsHandlers = settingsEventChannels.filter((channel) =>
      installed.has(channel)
    )

    expect(eventsRegisteredAsHandlers).toEqual([])
  })

  it('does not leave a settings handler behind after its channel leaves the contract', () => {
    const contractChannels = new Set([...settingsRequestChannels, ...settingsEventChannels])
    const withoutContract = registeredSettingsChannels().filter(
      (channel) => !contractChannels.has(channel)
    )

    expect(withoutContract).toEqual([])
  })
})
