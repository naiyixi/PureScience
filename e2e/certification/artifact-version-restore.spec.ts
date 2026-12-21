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

test('restores the Version the reader is on and publishes it as a new one', async ({ app }) => {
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
  const [, appSessionId, artifactId] = identity

  // Setup: a second Version, written through the same command the edit dialog calls. Without it there is
  // no earlier version to restore and the button would be exercised against nothing.
  await page.evaluate(
    async ({ projectId, appSessionId, artifactId }) => {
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
      // The source Version comes from the lineage read, not from the receipt: the receipt is the agent's
      // word for what it wrote, and finalization is what makes a Version editable.
      //
      // 轮询到 finalized 再写：lineage 把 `pending` 与 `finalized` 两种版本都列出来，而
      // write-user-edited-version 的源版本查找只认 `state: 'finalized'`。回执出现时版本可能还在
      // pending（Windows 跑道慢，实测 2026-12-19 Nightly 50572675689 因此以
      // `User-edit source Artifact Version not found` 失败），直接拿 versions[0] 会踩上这个窗口。
      let before = (await bridge.api.artifacts.getLineage({
        projectId,
        appSessionId,
        artifactId
      })) as { versions: Array<{ versionId: string; state: string }> }
      const finalizedDeadline = Date.now() + 60_000
      while (
        !before.versions.some((version) => version.state === 'finalized') &&
        Date.now() < finalizedDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        before = (await bridge.api.artifacts.getLineage({
          projectId,
          appSessionId,
          artifactId
        })) as typeof before
      }
      const source = before.versions.find((version) => version.state === 'finalized')
      if (!source) throw new Error('The artifact reported no finalized Version to edit from.')
      await bridge.api.artifacts.writeUserEditedVersion({
        projectId,
        appSessionId,
        artifactStorageSessionId: appSessionId,
        sourceVersionId: source.versionId,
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
    { projectId, appSessionId, artifactId }
  )

  await page
    .getByRole('button', { name: /^Preview generated file provenance-evidence\.txt$/ })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible()

  // The preview opens on the first Version while a newer one already exists — exactly the situation in
  // which "this one, please" is a thing a reader wants. By test id, not by label: the window's language
  // is the reader's.
  // The restore runs over IPC, so the lineage is polled rather than read once: the click returns before
  // the write lands, and a single read would race the very thing under test.
  const readLineage = async (): Promise<Lineage> =>
    (await page.evaluate(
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

  const restore = page.getByTestId('artifact-version-restore')
  await expect(restore).toBeEnabled()
  await restore.click()

  // Three Versions and none removed: the restore ADDED one. Nothing here deletes the second Version.
  await expect.poll(async () => (await readLineage()).versions.length, { timeout: 20_000 }).toBe(3)

  const ordered = [...(await readLineage()).versions].sort(
    (left, right) => left.versionNumber - right.versionNumber
  )
  const [first, second, restored] = ordered
  expect(restored.versionNumber).toBe(3)
  expect(restored.checksum).toBe(first.checksum)
  expect(second.checksum).not.toBe(first.checksum)

  // The window followed the restore: it is looking at the new Version, and the body is the first one's
  // text again — the edit is still in history, not in the way.
  await expect(page.getByTestId('artifact-restore-note')).toHaveCount(0)
  await expect(page.getByTestId('artifact-version-select')).toHaveText('v3')
  await expect(page.getByTestId('preview-card')).toContainText('artifact provenance e2e')

  // 「两个版本可对比」 in the same window: v3 (the restored text) against v2 (the edit).
  await page.getByTestId('artifact-version-compare').click()
  await expect(page.getByText('Compare artifact versions')).toBeVisible()
  // The restored Version's line is the addition; the text the edit replaced is the removal, and the
  // dialog names it — the one thing a reader needs to see before trusting the diff.
  await expect(page.getByTestId('compare-additions')).toContainText('1 lines added')
  await expect(page.getByTestId('compare-deletions')).toContainText('1 lines removed')
  await expect(page.getByText('edited in the window', { exact: true })).toBeVisible()

  console.log(
    `[p13] versions=${ordered.map((version) => version.versionNumber).join(',')} restored=${restored.versionId} checksum=${restored.checksum.slice(0, 12)}`
  )
})

test('restores a Version larger than the old 8 MB ceiling from its stored file', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  const projectId = await createProject(page, 'Restore large artifact version')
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
  const [, appSessionId, artifactId] = identity

  // Setup: a second Version holding 9 MB of text — over the 8 MB ceiling a restore used to have, when the
  // whole content travelled back to main as one string across the window bridge. The edit command has no
  // such ceiling, so it can produce the large Version the restore is being asked to copy.
  const LARGE_BYTES = 9 * 1024 * 1024
  const large = await page.evaluate(
    async ({ projectId, appSessionId, artifactId, largeBytes }) => {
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
      let before = (await bridge.api.artifacts.getLineage({
        projectId,
        appSessionId,
        artifactId
      })) as { versions: Array<{ versionId: string; state: string }> }
      const finalizedDeadline = Date.now() + 60_000
      while (
        !before.versions.some((version) => version.state === 'finalized') &&
        Date.now() < finalizedDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        before = (await bridge.api.artifacts.getLineage({
          projectId,
          appSessionId,
          artifactId
        })) as typeof before
      }
      const source = before.versions.find((version) => version.state === 'finalized')
      if (!source) throw new Error('The artifact reported no finalized Version to edit from.')
      const content = 'A'.repeat(largeBytes)
      const written = (await bridge.api.artifacts.writeUserEditedVersion({
        projectId,
        appSessionId,
        artifactStorageSessionId: appSessionId,
        sourceVersionId: source.versionId,
        content
      })) as { versionId: string }
      const after = (await bridge.api.artifacts.getLineage({
        projectId,
        appSessionId,
        artifactId
      })) as { versions: Array<{ versionId: string; versionNumber: number; checksum: string }> }
      const largeVersion = after.versions.find((version) => version.versionId === written.versionId)
      if (!largeVersion) throw new Error('The large Version is missing from the lineage.')
      return { versionNumber: largeVersion.versionNumber, checksum: largeVersion.checksum }
    },
    { projectId, appSessionId, artifactId, largeBytes: LARGE_BYTES }
  )

  await page
    .getByRole('button', { name: /^Preview generated file provenance-evidence\.txt$/ })
    .first()
    .click()
  await expect(page.getByTestId('preview-card')).toBeVisible()

  // Move the version bar onto the 9 MB Version: the restore publishes the Version the reader is on.
  await page.getByTestId('artifact-version-select').click()
  await page.getByRole('menuitem', { name: new RegExp(`^v${large.versionNumber}\\b`) }).click()
  await expect(page.getByTestId('artifact-version-select')).toHaveText(`v${large.versionNumber}`)

  const restore = page.getByTestId('artifact-version-restore')
  await expect(restore).toBeEnabled()
  await restore.click()

  const readLineage = async (): Promise<Lineage> =>
    (await page.evaluate(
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

  const expectedCount = large.versionNumber + 1
  await expect
    .poll(async () => (await readLineage()).versions.length, { timeout: 30_000 })
    .toBe(expectedCount)

  const ordered = [...(await readLineage()).versions].sort(
    (left, right) => left.versionNumber - right.versionNumber
  )
  const restored = ordered[ordered.length - 1]
  expect(restored.versionNumber).toBe(expectedCount)
  // The restored Version carries the very bytes of the 9 MB Version (the checksum was recomputed from
  // the stored file, not copied from a string that crossed the bridge).
  expect(restored.checksum).toBe(large.checksum)
  await expect(page.getByTestId('artifact-restore-note')).toHaveCount(0)
  await expect(page.getByTestId('artifact-version-select')).toHaveText(`v${expectedCount}`)

  console.log(
    `[p13-large] bytes=${LARGE_BYTES} restored=v${restored.versionNumber} checksum=${restored.checksum.slice(0, 12)}`
  )
})
