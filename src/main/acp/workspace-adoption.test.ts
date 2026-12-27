import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { adoptWorkspaceOutputsForTurn } from './workspace-adoption'
import type { ArtifactTurnOwner } from './artifact-turn-owner'

const created: string[] = []

const makeTurnOwner = (): { turns: ArtifactTurnOwner; written: string[] } => {
  const written: string[] = []
  const turns = {
    listTurnOwnedFiles: async (): Promise<
      Array<{ name: string; size: number; checksum?: string }>
    > => [],
    writeForActiveTurn: async (_sessionId: string, input: { filename: string }) => {
      written.push(input.filename)
      return {
        id: `artifact-${input.filename}`,
        kind: 'managed-file',
        path: `/tmp/${input.filename}`,
        name: input.filename,
        mimeType: 'text/csv',
        size: 1,
        mtimeMs: 0
      }
    }
  } as unknown as ArtifactTurnOwner
  return { turns, written }
}

const tempWorkspace = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'ps-adopt-'))
  created.push(dir)
  return dir
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('adoptWorkspaceOutputsForTurn', () => {
  it('adopts files a built-in turn wrote past the workspace, in the notebook data dir', async () => {
    const workspace = await tempWorkspace()
    const notebookData = await tempWorkspace()
    await mkdir(join(notebookData, 'data'), { recursive: true })
    await writeFile(join(notebookData, 'data', 'interface_contacts.csv'), 'a,b\n1,2\n')
    const since = Date.now() - 1_000
    const { turns, written } = makeTurnOwner()

    const result = await adoptWorkspaceOutputsForTurn({
      turns,
      sessionId: 'session-1',
      cwd: workspace,
      sinceMs: since,
      alsoRoots: [notebookData]
    })

    expect(result.adopted).toBe(1)
    expect(written).toEqual(['data__interface_contacts.csv'])
  })

  it('does not adopt the same content twice when it is in both roots', async () => {
    const workspace = await tempWorkspace()
    const notebookData = await tempWorkspace()
    await writeFile(join(workspace, 'report.md'), '# same\n')
    await writeFile(join(notebookData, 'report.md'), '# same\n')
    const { turns, written } = makeTurnOwner()

    const result = await adoptWorkspaceOutputsForTurn({
      turns,
      sessionId: 'session-1',
      cwd: workspace,
      sinceMs: Date.now() - 1_000,
      alsoRoots: [notebookData]
    })

    expect(result.adopted).toBe(1)
    expect(written).toHaveLength(1)
  })

  it('ignores a missing extra root instead of failing the turn', async () => {
    const workspace = await tempWorkspace()
    await writeFile(join(workspace, 'a.csv'), 'x\n')
    const { turns, written } = makeTurnOwner()

    const result = await adoptWorkspaceOutputsForTurn({
      turns,
      sessionId: 'session-1',
      cwd: workspace,
      sinceMs: Date.now() - 1_000,
      alsoRoots: [join(workspace, 'does-not-exist')]
    })

    expect(result.adopted).toBe(1)
    expect(written).toEqual(['a.csv'])
  })
})
