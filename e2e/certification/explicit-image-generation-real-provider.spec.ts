import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject, receiptText, sendPrompt } from './helpers'

// The same explicit "Generate image" entry, driven once against a REAL image service (N22).
//
// Skipped unless an image-capable provider is configured for the run:
//   PURESCIENCE_REAL_IMAGE_KEY      the provider key (never written to the repo or printed)
//   PURESCIENCE_REAL_IMAGE_BASE_URL default https://open.bigmodel.cn/api/paas/v4 (Zhipu)
//   PURESCIENCE_REAL_IMAGE_MODEL    default cogview-3-flash
// The reading this spec produces is recorded in docs/evidence; CI has no key and skips it.
//
// Run `npm run build:e2e` first.

const KEY = process.env.PURESCIENCE_REAL_IMAGE_KEY
const BASE_URL =
  (process.env.PURESCIENCE_REAL_IMAGE_BASE_URL ?? '').trim() ||
  'https://open.bigmodel.cn/api/paas/v4'
const MODEL = (process.env.PURESCIENCE_REAL_IMAGE_MODEL ?? '').trim() || 'cogview-3-flash'
const PROMPT = 'a small red circle centered on a white background, flat vector style'
const FILENAME = 'zhipu_probe'

test.skip(!KEY, 'PURESCIENCE_REAL_IMAGE_KEY is not set — the real-provider reading needs a key')

test.setTimeout(300_000)

test('the Generate image dialog answers from a real image service and stores the image', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  const projectId = await createProject(page, 'Real image provider')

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

  // The real provider takes the active-provider slot; the fake agent keeps answering the setup turn.
  const providerId = await page.evaluate(
    async ({ baseUrl, key }) => {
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
      const existing = (settings.providers ?? []).find(
        (item) => item.name === 'Electron E2E provider'
      )
      if (!existing) throw new Error('The E2E provider is not in the settings view.')
      await bridge.api.settings.upsertProvider({
        id: existing.id,
        type: 'custom',
        name: 'Electron E2E provider',
        apiEndpoints: ['openai'],
        baseUrl,
        model: 'e2e-model',
        key
      })
      await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'e2e-model' })
      return existing.id
    },
    { baseUrl: BASE_URL, key: KEY! }
  )
  console.log(`[p13-real] provider=${providerId} base=${BASE_URL} model=${MODEL}`)

  await page.locator('[data-testid="composer-plus-trigger"]').click()
  await page.locator('[data-testid="menu-generate-image"]').click()
  await expect(page.getByTestId('generate-image-dialog')).toBeVisible()
  await page.getByTestId('generate-image-prompt').fill(PROMPT)
  await page.getByTestId('generate-image-filename').fill(FILENAME)
  await page.getByTestId('generate-image-model').fill(MODEL)
  const startedAt = Date.now()
  await page.getByTestId('generate-image-submit').click()
  const success = page.getByTestId('generate-image-success')
  await expect(success).toBeVisible({ timeout: 150_000 })
  const text = (await success.textContent()) ?? ''
  const elapsed = Date.now() - startedAt
  console.log(`[p13-real] success="${text.trim()}" elapsedMs=${elapsed}`)

  // Zhipu labels the download image/png while the bytes are JPEG: the saved extension follows the
  // bytes the app sniffed, so the artifact is .jpg.
  const listed = await page.evaluate(
    async ({ projectId, sessionId }) => {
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
                mimeType?: string
                size: number
                messageId?: string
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
        .filter((file) => file.source === 'artifact')
        .map((file) => ({
          name: file.name,
          mimeType: file.mimeType ?? null,
          size: file.size,
          artifactId: file.sourceFileId,
          versionId: file.sourceVersionId ?? null,
          messageId: file.messageId ?? null
        }))
    },
    { projectId, sessionId: appSessionId }
  )
  console.log(`[p13-real] artifacts=${JSON.stringify(listed)}`)
  const generated = listed.find((file) => file.name.startsWith(FILENAME))
  expect(generated, 'the real provider image is listed in the session files').toBeTruthy()
  expect(generated!.mimeType).toBe('image/jpeg')
  expect(generated!.name).toBe(`${FILENAME}.jpg`)
  // A real generation is a real image, not a 1×1 stub.
  expect(generated!.size).toBeGreaterThan(5_000)
})
