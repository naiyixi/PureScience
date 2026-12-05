import { expect } from '@playwright/test'
import { test } from '../fixtures/electron-app'
import { createProject, receiptText, sendPrompt } from './helpers'

// P13 acceptance: 「以这一版为准」 is driven from the version bar in a real window.
//
// Setup is allowed to use the bridge (a second Version has to exist before there is anything to go back
// to, and the edit dialog is covered by its own spec). Everything under test — finding the button,
// clicking it, and what the window shows afterwards — goes through the UI, because the claim is that a
// reader can restore an older version of an artifact, not that a handler returns an object.

test.setTimeout(300_000)

type LineageVersion = { versionId: string; versionNumber: number; checksum: string; state: string }
type Lineage = { versions: LineageVersion[] }

test('restores an older Version from the version bar and publishes it as a new one', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  const projectId = await createProject(page, 'Restore artifact version')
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
  const [, appSessionId, artifactId, firstVersionId] = identity

  // Setup: a second Version, written through the same command the edit dialog calls. Without it there is
  // no earlier version to restore and the button would be exercised against nothing.
  await page.evaluate(
    async ({ projectId, appSessionId, artifactId, firstVersionId }) => {
      const bridge = globalThis as unknown as {
        api: {
          artifacts: {
            writeUserEditedVersion: (request: {
              projectId: string
              appSessionId: string
              artifactStorageSessionId: string
              sourceVersionId: string
              content: string
            }) => Promise<unknown>
            getLineage: (request: {
              projectId: string
              appSessionId: string
              artifactId: string
            }) => Promise<unknown>
          }
        }
      }
      await bridge.api.artifacts.writeUserEditedVersion({
        projectId,
        appSessionId,
        artifactStorageSessionId: appSessionId,
        sourceVersionId: firstVersionId,
        content: 'edited in the window'
      })
      const lineage = (await bridge.api.artifacts.getLineage({
        projectId,
        appSessionId,
        artifactId
      })) as { versions: Array<{ versionNumber: number }> }
      if (lineage.versions.length !== 2) {
        throw new Error(`Expected two Versions before restoring, saw ${lineage.versions.length}.`)
      }
    },
    { projectId, appSessionId, artifactId, firstVersionId }
  )

  await page
    .getByRole('button', { name: /^Preview generated file provenance-evidence\.txt$/ })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible()

  // The newest Version is selected on open; step back to the first one, which is what a reader restoring
  // an earlier version would do.
  await page.getByRole('button', { name: 'Previous Artifact version' }).click()
  const restore = page.getByTestId('artifact-version-restore')
  await expect(restore).toBeEnabled()
  await restore.click()

  // No refusal note, and the preview now shows the restored text: the first version's body, not the edit.
  await expect(page.getByTestId('artifact-restore-note')).toHaveCount(0)
  await expect(page.getByTestId('preview-card')).toContainText('artifact provenance e2e')

  const lineage = (await page.evaluate(
    async ({ projectId, appSessionId, artifactId }) => {
      const bridge = globalThis as unknown as {
        api: {
          artifacts: {
            getLineage: (request: {
              projectId: string
              appSessionId: string
              artifactId: string
            }) => Promise<unknown>
          }
        }
      }
      return bridge.api.artifacts.getLineage({ projectId, appSessionId, artifactId })
    },
    { projectId, appSessionId, artifactId }
  )) as Lineage

  // Three Versions and none removed: the restore ADDED one. Its bytes are the first Version's bytes.
  expect(lineage.versions).toHaveLength(3)
  const ordered = [...lineage.versions].sort(
    (left, right) => left.versionNumber - right.versionNumber
  )
  const [first, , restored] = ordered
  expect(restored.versionNumber).toBe(3)
  expect(restored.checksum).toBe(first.checksum)

  console.log(
    `[p13] versions=${ordered.map((version) => version.versionNumber).join(',')} restored=${restored.versionId} checksum=${restored.checksum.slice(0, 12)}`
  )
})
