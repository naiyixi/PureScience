import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for P13b: a built-in turn calls `generate_image` and the app stores what the
// vendor returned as an artifact of that turn.
//
// Why this reading exists: P13b's verdict was "the generation side has no reachable path" — the ACP agent
// was handed no connector tools, so nothing could produce an image from a conversation. The tool seam and
// its composition were added since; this spec is the reading that shows the loop in a real window.
//
// The provider is a stub because no vendor emits a fixed tool call on demand. It answers two routes of the
// same base URL, which is what the app resolves:
//   POST /chat/completions    — scripts the model: call `generate_image`, then answer after the tool result
//   POST /images/generations  — returns a tiny PNG per call (a different picture the second time), and
//                               records the prompt it was asked for
//
// Two turns, same filename, so the second image is a version of the first rather than a new name.
//
// Run `npm run build:e2e` first: the fixture launches the built bundle, not the sources. A stale `out/main`
// makes missing wiring and unbuilt code look identical — that cost two red runs before this note existed.

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
// The second turn returns a different picture on purpose: two identical images would only prove the
// dialog opened, not that it read the bytes of each Version.
const PNG_SECOND_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mO4IycHRwzEcQDTIxGB/NE2PAAAAABJRU5ErkJggg=='
const IMAGE_NAME = 'figure'
const PROMPT = 'Draw a clean bar chart of the two groups.'
const FINAL_TEXT = 'The image is attached above.'

type ProbeServer = {
  server: Server
  port: number
  chatRequests: () => Array<{ tools: string[]; lastRole: string }>
  imageRequests: () => Array<Record<string, unknown>>
}

type ChatBody = {
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown }>
}

const startProbe = async (): Promise<ProbeServer> => {
  const chat: Array<{ tools: string[]; lastRole: string }> = []
  const images: Array<Record<string, unknown>> = []
  let freshPrompts = 0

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
        response.end(
          JSON.stringify({
            data: [{ b64_json: images.length === 1 ? PNG_BASE64 : PNG_SECOND_BASE64 }],
            model: 'probe-image'
          })
        )
        return
      }

      if (!request.url?.endsWith('/chat/completions')) {
        response.writeHead(404)
        response.end()
        return
      }

      let parsed: ChatBody
      try {
        parsed = JSON.parse(body) as ChatBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      const messages = parsed.messages ?? []
      const tools = parsed.tools ?? []
      const last = messages[messages.length - 1]
      chat.push({
        tools: tools.map((tool) => tool.function?.name ?? ''),
        lastRole: String(last?.role ?? '')
      })

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      const answer = (text: string): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }
      const callTool = (id: string, name: string, args: Record<string, unknown>): void => {
        frame({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args) }
                  }
                ]
              }
            }
          ]
        })
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }

      // Non-turn requests (titles, summaries) get plain text so the probe cannot be mistaken for a turn.
      if (tools.length === 0) {
        answer('ok')
        return
      }
      // The turn's second request carries the tool result: answer instead of asking for another tool.
      if (last?.role === 'tool') {
        answer(FINAL_TEXT)
        return
      }

      freshPrompts += 1
      callTool(`call-image-${freshPrompts}`, 'generate_image', {
        prompt: PROMPT,
        filename: IMAGE_NAME
      })
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The image probe did not bind.')
  return {
    server,
    port: address.port,
    chatRequests: () => chat,
    imageRequests: () => images
  }
}

test.setTimeout(240_000)

test('a built-in turn generates an image through its own tool, twice under one filename', async ({
  app
}) => {
  const probe = await startProbe()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()

    // The same channel the window uses. `resolveImageGenerationTarget` reads the ACTIVE provider's base
    // URL, so pointing the active provider at the probe is all that makes the image tool registrable.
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
              setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
              setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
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
          model: 'probe-model',
          key: 'probe-key'
        })
        await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'probe-model' })
        await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
        // `generate_image` is a write; this spec is about the image tool, so it grants the profile a reader
        // grants once decided. Asking is covered by `builtin-agent-permission.spec.ts` on the default tier.
        await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
      },
      { baseUrl: `http://127.0.0.1:${probe.port}`, providerName: 'Electron E2E provider' }
    )

    page = await app.restart()
    await createProject(page, 'Built-in image generation')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    const send = async (prompt: string, index: number): Promise<void> => {
      await page.locator('[data-perf="composer-input"]').fill(prompt)
      await page.locator('[data-perf="composer-send"]').first().click()
      await expect(bodies.nth(index)).toContainText(FINAL_TEXT, { timeout: 120_000 })
      await page.waitForTimeout(1_500)
    }

    await send(PROMPT, 0)
    await send(PROMPT, 1)

    // The tool was offered to the model at all — this is the half P13b said was missing.
    const withTools = probe.chatRequests().filter((entry) => entry.tools.length > 0)
    expect(withTools.length).toBeGreaterThanOrEqual(4)
    expect(withTools[0]!.tools).toEqual(expect.arrayContaining(['generate_image', 'write', 'read']))

    // The tool result went back to the model, and it names the artifact rather than bytes.
    const toolRoles = probe.chatRequests().filter((entry) => entry.lastRole === 'tool')
    expect(toolRoles.length).toBeGreaterThanOrEqual(2)

    // The vendor really was called, twice, with the prompt the model chose.
    const requested = probe.imageRequests()
    console.log(
      `[p13b] /images/generations calls=${requested.length} first=${JSON.stringify(requested[0])}`
    )
    expect(requested.length).toBe(2)
    expect(String(requested[0]?.prompt)).toContain('bar chart')
    // Same filename both times: the second is a version of the first, not a second file.
    expect(String(requested[0]?.prompt)).toBe(String(requested[1]?.prompt))

    // N22: the preview panel's version bar can hold two generated images side by side. Until this
    // reading the compare button was hidden for every non-text format, so the dialog's image branch
    // had no reachable entry from the panel.
    await page
      .getByRole('button', { name: /^Preview generated file figure\.png$/ })
      .last()
      .click()
    await expect(page.getByTestId('preview-card')).toBeVisible()
    // The panel renders the picture itself, not a fallback card: a decoded image has a natural width.
    const previewImage = page.locator('[data-testid="preview-card"] img').first()
    await expect(previewImage).toBeVisible()
    await expect
      .poll(async () => previewImage.evaluate((node) => (node as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0)
    // The newest card is Version 2; Compare needs a finalized predecessor to have anything to show.
    await expect(page.getByTestId('artifact-version-select')).toHaveText('v2')

    await page.getByTestId('artifact-version-compare').click()
    await expect(page.getByTestId('compare-image-pair')).toBeVisible()
    await expect(page.getByTestId('compare-image-base')).toHaveAttribute(
      'src',
      `data:image/png;base64,${PNG_BASE64}`
    )
    await expect(page.getByTestId('compare-image-target')).toHaveAttribute(
      'src',
      `data:image/png;base64,${PNG_SECOND_BASE64}`
    )
    await expect(page.getByTestId('compare-image-verdict')).toHaveText(/Different bytes/)
    // A picture must never reach the line diff — every line of a PNG "differs" and says nothing.
    await expect(page.getByTestId('compare-diff')).toHaveCount(0)
    console.log('[n22] preview on v2 -> compare: two images side by side, verdict=different bytes')
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
