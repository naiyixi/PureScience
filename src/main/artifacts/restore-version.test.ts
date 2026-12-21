import { describe, expect, it, vi } from 'vitest'

import { createArtifactHandlers } from './ipc'
import { ArtifactRunRegistry } from './run-registry'

// Restore = publish an older Version's stored content as a NEW Version. These cases pin the things that
// make that honest: the bytes come from the version that was named (copied inside main, not carried
// through the window bridge), a refusal keeps its reason instead of becoming a generic failure, and the
// write takes the same session lock an edit does.

const request = {
  projectId: 'project-1',
  appSessionId: 'session-1',
  artifactStorageSessionId: 'artifact-session-1',
  versionId: 'version-2'
}

const build = (
  writeUserEditedVersionFromStoredContent: ReturnType<typeof vi.fn>,
  withSessionMutation?: ReturnType<typeof vi.fn>
): ReturnType<typeof createArtifactHandlers> =>
  createArtifactHandlers({} as never, new ArtifactRunRegistry(), {
    provenance: { writeUserEditedVersionFromStoredContent } as never,
    ...(withSessionMutation ? { withSessionMutation: withSessionMutation as never } : {})
  })

describe('restoreVersion', () => {
  it('publishes the named version’s stored content as a new version sourced from it', async () => {
    const write = vi.fn().mockResolvedValue({ state: 'written', version: { id: 'version-9' } })
    const handlers = build(write)

    await expect(handlers.restoreVersion(request)).resolves.toEqual({
      status: 'restored',
      version: { id: 'version-9' }
    })
    expect(write).toHaveBeenCalledWith({
      projectId: 'project-1',
      appSessionId: 'session-1',
      artifactStorageSessionId: 'artifact-session-1',
      sourceVersionId: 'version-2'
    })
  })

  it('keeps the reason a version cannot be restored instead of flattening it into a failure', async () => {
    const write = vi.fn().mockResolvedValue({ state: 'refused', reason: 'unavailable' })
    const handlers = build(write)

    // "That version is gone" is news a reader can act on; "failed" is not.
    await expect(handlers.restoreVersion(request)).resolves.toEqual({
      status: 'refused',
      reason: 'unavailable'
    })
  })

  it('takes the session lock, so a restore cannot race an edit', async () => {
    const write = vi.fn().mockResolvedValue({ state: 'written', version: { id: 'version-9' } })
    const withSessionMutation = vi.fn(
      async (_projectId: string, _sessionId: string, mutation: () => Promise<unknown>) => mutation()
    )
    const handlers = build(write, withSessionMutation)

    await handlers.restoreVersion(request)

    expect(withSessionMutation).toHaveBeenCalledWith(
      'project-1',
      'session-1',
      expect.any(Function),
      'restore-artifact-version'
    )
    expect(write).toHaveBeenCalledOnce()
  })
})
