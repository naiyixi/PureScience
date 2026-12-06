import { describe, expect, it, vi } from 'vitest'

import { createArtifactHandlers } from './ipc'
import { ArtifactRunRegistry } from './run-registry'

// Restore = publish an older Version's text as a NEW Version. These cases pin the three things that make
// that honest: the bytes come from the version that was named, a refusal keeps its reason instead of
// becoming a generic failure, and the write takes the same session lock an edit does.

const request = {
  projectId: 'project-1',
  appSessionId: 'session-1',
  artifactStorageSessionId: 'artifact-session-1',
  versionId: 'version-2'
}

const build = (
  readVersionContentForRestore: ReturnType<typeof vi.fn>,
  writeUserEditedVersion: ReturnType<typeof vi.fn>,
  withSessionMutation?: ReturnType<typeof vi.fn>
): ReturnType<typeof createArtifactHandlers> =>
  createArtifactHandlers({} as never, new ArtifactRunRegistry(), {
    // The restore handler reads through `readVersionContentForRestore`, which is the reader that can
    // hand back binary bytes; the comparison reader still declines them.
    provenance: { readVersionContentForRestore, writeUserEditedVersion } as never,
    ...(withSessionMutation ? { withSessionMutation: withSessionMutation as never } : {})
  })

describe('restoreVersion', () => {
  it('publishes that version’s text as a new version sourced from it', async () => {
    const writeUserEditedVersion = vi.fn().mockResolvedValue({ id: 'version-9' })
    const handlers = build(
      vi.fn().mockResolvedValue({ state: 'read', content: 'the text of version 2' }),
      writeUserEditedVersion
    )

    await expect(handlers.restoreVersion(request)).resolves.toEqual({
      status: 'restored',
      version: { id: 'version-9' }
    })
    expect(writeUserEditedVersion).toHaveBeenCalledWith({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      sourceVersionId: 'version-2',
      content: 'the text of version 2',
      encoding: 'utf8'
    })
  })

  it('restores an image Version by its base64 bytes and keeps its media type', async () => {
    const writeUserEditedVersion = vi.fn().mockResolvedValue({ id: 'version-9' })
    const handlers = build(
      vi.fn().mockResolvedValue({
        state: 'read',
        content: 'iVBORw0KGgo=',
        encoding: 'base64',
        contentType: 'image/png'
      }),
      writeUserEditedVersion
    )

    // Before this, an image Version was refused outright (`not-text`) and rollback existed for text only.
    await expect(handlers.restoreVersion(request)).resolves.toEqual({
      status: 'restored',
      version: { id: 'version-9' }
    })
    expect(writeUserEditedVersion).toHaveBeenCalledWith({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      sourceVersionId: 'version-2',
      content: 'iVBORw0KGgo=',
      encoding: 'base64',
      contentType: 'image/png'
    })
  })

  it('keeps the reason an unreadable version cannot be restored', async () => {
    const writeUserEditedVersion = vi.fn()
    const handlers = build(
      vi.fn().mockResolvedValue({ state: 'skipped', reason: 'not-text' }),
      writeUserEditedVersion
    )

    // "This version is an image" is news a reader can act on; "failed" is not.
    await expect(handlers.restoreVersion(request)).resolves.toEqual({
      status: 'refused',
      reason: 'not-text'
    })
    expect(writeUserEditedVersion).not.toHaveBeenCalled()
  })

  it('takes the session lock, so a restore cannot race an edit', async () => {
    const writeUserEditedVersion = vi.fn().mockResolvedValue({ id: 'version-9' })
    const withSessionMutation = vi.fn(
      async (_projectId: string, _sessionId: string, mutation: () => Promise<unknown>) => mutation()
    )
    const handlers = build(
      vi.fn().mockResolvedValue({ state: 'read', content: 'x' }),
      writeUserEditedVersion,
      withSessionMutation
    )

    await handlers.restoreVersion(request)

    expect(withSessionMutation).toHaveBeenCalledWith(
      'project-1',
      'session-1',
      expect.any(Function),
      'restore-artifact-version'
    )
    expect(writeUserEditedVersion).toHaveBeenCalledOnce()
  })
})
