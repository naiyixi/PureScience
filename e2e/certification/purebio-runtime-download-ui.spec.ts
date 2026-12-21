import { expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { join } from 'node:path'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'

// Real-window acceptance for the downloadable PureBio-agent runtime: the Settings → Agent card's
// "Download runtime" key. The app fetches latest.json + the entry from its channel over real HTTP,
// verifies length + sha256, installs under `<dataRoot>/runtime/purebio/`, and the card's status line
// pins the downloaded version; a restart keeps that state. A refusing channel shows the installer's
// named reason and leaves nothing installed.
//
// The channel is a probe on 127.0.0.1 named through PURESCIENCE_PUREBIO_RUNTIME_BASE_URL (the
// installer's channel override), so the reading does not depend on purescience.work. Run
// `npm run build:e2e` first: the fixture launches the built bundle, not the sources.

const RUNTIME_VERSION = '3.2.1-e2e'
const ENTRY_NAME = 'purebio-agent.cjs'
const ENTRY_SOURCE = [
  "'use strict'",
  "exports.PUREBIO_AGENT_NAME = 'PureBio-agent'",
  "exports.DEFAULT_PUREBIO_SYSTEM_PROMPT = 'e2e fixture prompt'",
  "exports.createPureBioAgent = () => ({ name: 'PureBio-agent', run: async () => undefined })",
  ''
].join('\n')

const SHA256 = createHash('sha256').update(Buffer.from(ENTRY_SOURCE, 'utf8')).digest('hex')
const BYTES = Buffer.byteLength(ENTRY_SOURCE, 'utf8')

type ChannelServer = {
  server: Server
  baseUrl: string
  requests: string[]
  setEntryStatus: (status: number) => void
}

const startChannel = async (): Promise<ChannelServer> => {
  const entry = Buffer.from(ENTRY_SOURCE, 'utf8')
  const manifest = {
    schema: 1,
    name: 'purebio-agent',
    version: RUNTIME_VERSION,
    entry: ENTRY_NAME,
    sha256: SHA256,
    bytes: BYTES,
    exports: ['createPureBioAgent', 'PUREBIO_AGENT_NAME', 'DEFAULT_PUREBIO_SYSTEM_PROMPT'],
    modules: 1
  }
  const requests: string[] = []
  let entryStatus = 200
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? '').split('?')[0]
    requests.push(path)
    if (path === '/latest.json') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(manifest))
      return
    }
    if (path === `/${RUNTIME_VERSION}/${ENTRY_NAME}`) {
      if (entryStatus !== 200) {
        response.writeHead(entryStatus, { 'content-type': 'text/plain' })
        response.end('forced')
        return
      }
      response.writeHead(200, {
        'content-type': 'application/javascript',
        'content-length': String(entry.length)
      })
      response.end(entry)
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain' })
    response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The channel probe did not bind.')
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    setEntryStatus: (status: number) => {
      entryStatus = status
    }
  }
}

let channel: ChannelServer
let restoreEnvironment = (): void => {}

test.beforeAll(async () => {
  channel = await startChannel()
  // Must be in force before the fixture launches the app: the main process reads it when the
  // Settings card asks for an install (see runtime-installer.ts).
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_PUREBIO_RUNTIME_BASE_URL: channel.baseUrl,
    // This spec is about the not-installed state: do not let the fixture seed the bundle it built.
    PURESCIENCE_E2E_NO_PUREBIO_RUNTIME: '1'
  })
})

test.afterAll(async () => {
  restoreEnvironment()
  await new Promise<void>((resolve) => channel.server.close(() => resolve()))
})

const openAgentSettings = async (page: import('@playwright/test').Page): Promise<void> => {
  // The projects home carries the gear icon (aria-label "Settings"); the settings dialog's own
  // navigation lists the Agent page.
  await page.getByRole('button', { name: 'Settings' }).first().click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible({ timeout: 30_000 })
  await settings
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'Agent', exact: true })
    .click()
}

// The app derives its data root from the E2E root as `<E2E root>/<data folder name>` — `PureScience-DEV`
// for the unpackaged E2E lane, `PureScience` for a packaged one. The runtime root hangs off that
// (`<data root>/runtime`), so the reading looks for the folder the app actually wrote.
const runtimeDirCandidates = (storageRoot: string): string[] => [
  join(storageRoot, 'PureScience-DEV', 'runtime', 'purebio'),
  join(storageRoot, 'PureScience', 'runtime', 'purebio'),
  join(storageRoot, 'runtime', 'purebio')
]

const findInstalledMarker = async (
  storageRoot: string
): Promise<{ dir: string; markerPath: string } | undefined> => {
  for (const dir of runtimeDirCandidates(storageRoot)) {
    const markerPath = join(dir, 'installed.json')
    const exists = await stat(markerPath)
      .then(() => true)
      .catch(() => false)
    if (exists) return { dir, markerPath }
  }
  return undefined
}

test.setTimeout(300_000)

test('Download runtime fetches from the channel, verifies the bundle, pins the version across a restart, and Remove returns the card to its download key', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  await openAgentSettings(page)

  const download = page.getByTestId('purebio-runtime-download')
  await expect(download).toBeVisible({ timeout: 30_000 })
  await expect(download).toHaveText('Download runtime')
  const requestsBefore = channel.requests.length
  await download.click()

  const status = page.getByTestId('purebio-runtime-status')
  await expect(status).toBeVisible({ timeout: 90_000 })
  await expect(status).toHaveText(`Runtime v${RUNTIME_VERSION} downloaded`)
  await expect(page.getByTestId('purebio-runtime-download')).toHaveCount(0)
  // Installed users get an update key (the same verified install path) instead of the download key.
  await expect(page.getByTestId('purebio-runtime-update')).toHaveText('Update')

  const fetched = channel.requests.slice(requestsBefore)
  console.log(`[purebio-runtime] channel requests: ${JSON.stringify(fetched)}`)
  expect(fetched).toContain('/latest.json')
  expect(fetched).toContain(`/${RUNTIME_VERSION}/${ENTRY_NAME}`)

  const found = await findInstalledMarker(app.storageRoot)
  if (!found) {
    throw new Error(`No installed.json under ${runtimeDirCandidates(app.storageRoot).join(', ')}`)
  }
  const marker = JSON.parse(await readFile(found.markerPath, 'utf8')) as Record<string, unknown>
  const entryOnDisk = await readFile(join(found.dir, RUNTIME_VERSION, ENTRY_NAME), 'utf8')
  console.log(
    `[purebio-runtime] installed.json: ${JSON.stringify({ version: marker.version, sha256: marker.sha256, bytes: marker.bytes, source: marker.source })}`
  )
  expect(marker).toMatchObject({
    schema: 1,
    version: RUNTIME_VERSION,
    sha256: SHA256,
    bytes: BYTES,
    source: channel.baseUrl
  })
  expect(entryOnDisk).toBe(ENTRY_SOURCE)

  // Restart: the installed state is read back from disk, not remembered in the window.
  page = await app.restart()
  await openAgentSettings(page)
  const statusAfterRestart = page.getByTestId('purebio-runtime-status')
  await expect(statusAfterRestart).toBeVisible({ timeout: 30_000 })
  await expect(statusAfterRestart).toHaveText(`Runtime v${RUNTIME_VERSION} downloaded`)
  await expect(page.getByTestId('purebio-runtime-download')).toHaveCount(0)
  const updateAfterRestart = page.getByTestId('purebio-runtime-update')
  await expect(updateAfterRestart).toHaveText('Update')

  // Update re-reads the channel and re-verifies the bundle through the same installer; on an unchanged
  // channel the pinned version stays the same and no error line appears.
  const requestsBeforeUpdate = channel.requests.length
  await updateAfterRestart.click()
  await expect
    .poll(async () => channel.requests.length, { timeout: 60_000 })
    .toBeGreaterThan(requestsBeforeUpdate)
  await expect(statusAfterRestart).toHaveText(`Runtime v${RUNTIME_VERSION} downloaded`, {
    timeout: 60_000
  })
  await expect(page.getByTestId('purebio-runtime-error')).toHaveCount(0)
  console.log(
    `[purebio-runtime] update requests: ${JSON.stringify(channel.requests.slice(requestsBeforeUpdate))}`
  )

  // Remove: the downloaded tree goes (marker and entry), the card returns to its download key, and a
  // restart reads that from disk rather than from memory — so nothing was "removed" only in the window.
  await page.getByTestId('purebio-runtime-remove').click()
  const downloadAgain = page.getByTestId('purebio-runtime-download')
  await expect(downloadAgain).toBeVisible({ timeout: 30_000 })
  await expect(downloadAgain).toHaveText('Download runtime')
  await expect(page.getByTestId('purebio-runtime-status')).toHaveCount(0)
  expect(await findInstalledMarker(app.storageRoot)).toBeUndefined()

  page = await app.restart()
  await openAgentSettings(page)
  await expect(page.getByTestId('purebio-runtime-download')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('purebio-runtime-status')).toHaveCount(0)
})

test('a refusing channel shows the named reason and leaves nothing installed', async ({ app }) => {
  channel.setEntryStatus(404)
  try {
    const page = await app.completeOnboarding()
    await openAgentSettings(page)

    const download = page.getByTestId('purebio-runtime-download')
    await expect(download).toBeVisible({ timeout: 30_000 })
    await download.click()

    const error = page.getByTestId('purebio-runtime-error')
    await expect(error).toBeVisible({ timeout: 60_000 })
    await expect(error).toHaveText(
      /^Download failed: entry-unreachable: GET purebio-agent\.cjs answered HTTP 404$/
    )
    console.log(`[purebio-runtime] refusal: ${await error.innerText()}`)
    // Still a download key (nothing installed), and no install marker was written.
    await expect(page.getByTestId('purebio-runtime-download')).toBeVisible()
    await expect(page.getByTestId('purebio-runtime-status')).toHaveCount(0)
    const markerExists = (await findInstalledMarker(app.storageRoot)) !== undefined
    expect(markerExists).toBe(false)
  } finally {
    channel.setEntryStatus(200)
  }
})
