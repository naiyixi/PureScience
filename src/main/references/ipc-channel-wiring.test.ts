import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { RENDERER_CONTRACT_CATALOG } from '../../shared/renderer-contract-catalog'

// Every references channel the desktop surface can call must actually be installed.
//
// Why this exists: `references:expand-citation-node` was added to the catalog, the command group and the
// preload surface, and every unit test passed — then the real window answered "No handler registered for
// 'references:expand-citation-node'" the first time the button was clicked. Three surfaces agreed with each
// other and none of them was the ipcMain registry. This pins the fourth one, cheaply, for the whole family
// instead of for the one channel that happened to be missing.
const source = readFileSync(new URL('./ipc.ts', import.meta.url), 'utf8')

const desktopReferencesChannels = (): string[] =>
  RENDERER_CONTRACT_CATALOG.flatMap(({ channel, kind, surfaceInstallation }) =>
    channel !== null &&
    kind === 'method' &&
    channel.startsWith('references:') &&
    surfaceInstallation.electron !== 'unavailable'
      ? [channel]
      : []
  )

describe('references IPC channel wiring', () => {
  it('installs an ipcMain handler for every desktop-visible references channel', () => {
    const channels = desktopReferencesChannels()
    expect(channels.length).toBeGreaterThan(20)

    const missing = channels.filter((channel) => !source.includes(`'${channel}'`))
    expect(missing).toEqual([])
  })

  it('names the citation graph’s expansion explicitly, so the check above cannot pass by coincidence', () => {
    expect(desktopReferencesChannels()).toContain('references:expand-citation-node')
    expect(source).toContain("'references:expand-citation-node'")
  })
})
