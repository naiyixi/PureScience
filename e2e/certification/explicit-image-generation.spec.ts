import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject, receiptText, sendPrompt } from './helpers'

// Real-window acceptance for the explicit "Generate image" entry (N22 / P13): a reader opens the
// composer's + menu, fills prompt/filename in the dialog, and the image the provider returned lands
// as an Artifact Version of the active session — no agent turn involved.
//
// The provider is a probe on 127.0.0.1 that answers POST /images/generations with one tiny PNG and
// records the bodies it was asked for. The active provider (configured by the fake-agent fixture) is
// repointed at the probe through the same settings bridge the Settings window uses, because
// `resolveImageGenerationTarget` reads the active provider's base URL.
//
// Run `npm run build:e2e` first: the fixture launches the built bundle, not the sources.

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PROMPT = 'Draw a red circle on a white background.'
const FILENAME = 'thumb'

type ProbeServer = {
  server: Server
  port: number
  imageRequests: () => Array<Record<string, unknown>>
}

const startProbe = async (): Promise<ProbeServer> => {
  const images: Array<Record<string, unknown>> = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      if (request.url?.endsWith('/images/generations')) {
        try {
          images.push(JSON.parse(body) as Record<string, unknown>)
        } catch {
          images.push({})
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: [{ b64_json: PNG_BASE64 }], model: 'probe-image' }))
        return
      }
      response.writeHead(404)
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The image probe did not bind.')
  return { server, port: address.port, imageRequests: () => images }
}

test.setTimeout(240_000)

test('the + menu Generate image dialog generates through the provider and stores a Version', async ({
  app
}) => {
  const probe = await startProbe()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    const projectId = await createProject(page, 'Explicit image generation')

    // A session has to exist: the setup turn creates one through the fake agent and the receipt names
    // its id. Nothing about the image path runs through this agent.
    await sendPrompt(
      page,
      'Create a provenance artifact.',
      'Artifact provenance verified for session',
      90_000
    )
    const receipt = await receiptText(page.getByText(/^Artifact provenance verified for session /))
    const identity = receipt.match(
      /^Artifact provenance verified for session ([^,]+), artifact ([^,]+), version ([^.]+)\.$/
    )
    if (!identity) throw new Error(`Invalid Artifact receipt: ${receipt}`)
    const [, appSessionId] = identity

    // Point the active provider at the probe: `resolveImageGenerationTarget` reads it live.
    await page.evaluate(
      async ({ baseUrl, providerName }) => {
        const bridge = globalThis as unknown as {
          api: {
            settings: {
              getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
              upsertProvider: (request: unknown) => Promise<{
                providers: Array<{ id: string; name: string }>
              }>
              setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
            }
          }
        }
        const settings = await bridge.api.settings.getSettings()
        const existing = (settings.providers ?? []).find((item) => item.name === providerName)
        if (!existing) throw new Error('The E2E provider is not in the settings view.')
        await bridge.api.settings.upsertProvider({
          id: existing.id,
          type: 'custom',
          name: providerName,
          apiEndpoints: ['openai'],
          baseUrl,
          model: 'e2e-model',
          key: 'e2e-key'
        })
        await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'e2e-model' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    const openDialog = async (): Promise<void> => {
      await page.locator('[data-testid="composer-plus-trigger"]').click()
      await page.locator('[data-testid="menu-generate-image"]').click()
      await expect(page.getByTestId('generate-image-dialog')).toBeVisible()
    }

    const generate = async (prompt: string, filename: string): Promise<void> => {
      await openDialog()
      await page.getByTestId('generate-image-prompt').fill(prompt)
      await page.getByTestId('generate-image-filename').fill(filename)
      await page.getByTestId('generate-image-submit').click()
      await expect(page.getByTestId('generate-image-success')).toContainText(filename, {
        timeout: 90_000
      })
      await expect(page.getByTestId('generate-image-dialog')).toHaveCount(0)
    }

    // First generation: one request, one Version, the file shows up in the Files panel.
    await generate(PROMPT, FILENAME)
    const first = probe.imageRequests()
    console.log(
      `[p13-explicit] /images/generations calls=${first.length} first=${JSON.stringify(first[0])}`
    )
    expect(first.length).toBe(1)
    expect(String(first[0]?.prompt)).toContain('red circle')
    expect(String(first[0]?.response_format)).toBe('b64_json')

    // The Files pane is a sidebar row; opening it is what makes the new file visible to a reader.
    await page.getByRole('button', { name: 'Files', exact: true }).click()
    await expect(page.locator('[data-testid="files-view"]')).toBeVisible()
    await expect(
      page.locator('[data-testid="files-view"]').getByText(`${FILENAME}.png`).first()
    ).toBeVisible({ timeout: 30_000 })

    const listed = await page.evaluate(
      async ({ projectId, sessionId, name }) => {
        const bridge = globalThis as unknown as {
          api: {
            projectFiles: {
              listFiles: (request: {
                projectId: string
                collection: { kind: 'sessionArtifacts'; sessionId: string }
                limit?: number
              }) => Promise<{
                items: Array<{
                  name: string
                  source: string
                  sourceFileId: string
                  sourceVersionId?: string
                  messageId?: string
                  mimeType?: string
                }>
              }>
            }
          }
        }
        const page = await bridge.api.projectFiles.listFiles({
          projectId,
          collection: { kind: 'sessionArtifacts', sessionId },
          limit: 50
        })
        return page.items
          .filter((file) => file.name === name)
          .map((file) => ({
            name: file.name,
            source: file.source,
            artifactId: file.sourceFileId,
            versionId: file.sourceVersionId ?? null,
            messageId: file.messageId ?? null,
            mimeType: file.mimeType ?? null
          }))
      },
      { projectId, sessionId: appSessionId, name: `${FILENAME}.png` }
    )
    console.log(`[p13-explicit] listed=${JSON.stringify(listed)}`)
    expect(listed.length).toBe(1)
    expect(listed[0]!.source).toBe('artifact')
    expect(listed[0]!.mimeType).toBe('image/png')
    // A standalone Version: it belongs to the session's Files list without pretending a message owned it.
    expect(listed[0]!.messageId).toBeNull()

    // Second generation under the same filename: another provider call, same artifact, Version 2.
    await generate(PROMPT, FILENAME)
    expect(probe.imageRequests().length).toBe(2)
    const second = await page.evaluate(
      async ({ projectId, sessionId, artifactId }) => {
        const bridge = globalThis as unknown as {
          api: {
            artifacts: {
              getLineage: (request: {
                projectId: string
                appSessionId: string
                artifactId: string
              }) => Promise<{ versions: Array<{ versionNumber: number; state: string }> }>
            }
          }
        }
        const lineage = await bridge.api.artifacts.getLineage({
          projectId,
          appSessionId: sessionId,
          artifactId
        })
        return lineage.versions.map((version) => ({
          versionNumber: version.versionNumber,
          state: version.state
        }))
      },
      {
        projectId,
        sessionId: appSessionId,
        artifactId: listed[0]!.artifactId
      }
    )
    console.log(`[p13-explicit] lineage=${JSON.stringify(second)}`)
    expect(second.length).toBe(2)
    expect(second.every((version) => version.state === 'finalized')).toBe(true)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
