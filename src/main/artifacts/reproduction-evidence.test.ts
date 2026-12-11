import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { ReproducibilityFileComparison } from '../../shared/reproducibility'
import { readReproductionEvidenceOutputs, storeReproductionEvidence } from './reproduction-evidence'

const roots: string[] = []
const makeRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'ps-repro-evidence-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const comparison = (
  overrides: Partial<ReproducibilityFileComparison> &
    Pick<ReproducibilityFileComparison, 'filename'>
): ReproducibilityFileComparison => ({
  path: `/rerun/${overrides.filename}`,
  outcome: 'identical',
  ...overrides
})

const sha = (contents: string): string =>
  createHash('sha256').update(Buffer.from(contents)).digest('hex')

describe('reproduction evidence', () => {
  it('keeps the files a check observed, with a record naming the verdict', async () => {
    const dataRoot = await makeRoot()
    const directory = join(dataRoot, 'rerun')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'a.csv'), '1\n2\n')
    await writeFile(join(directory, 'b.csv'), '3\n4\n')

    const result = await storeReproductionEvidence({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1',
      versionId: 'ver-1',
      checkedAt: '2026-12-11T00:00:00.000Z',
      verdict: 'not-reproduced',
      directory,
      comparisons: [
        comparison({
          filename: 'b.csv',
          outcome: 'content-mismatch',
          reproducedSha256: sha('3\n4\n'),
          reproducedSizeBytes: 4
        }),
        comparison({
          filename: 'a.csv',
          outcome: 'identical',
          reproducedSha256: sha('1\n2\n'),
          reproducedSizeBytes: 4
        })
      ]
    })

    expect(result.stored.map((file) => file.filename)).toEqual(['a.csv', 'b.csv'])
    expect(result.skipped).toEqual([])

    const outputs = await readReproductionEvidenceOutputs({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1'
    })
    expect(outputs.map((file) => file.path)).toEqual([
      'reproduction/ver-1/a.csv',
      'reproduction/ver-1/b.csv',
      'reproduction/ver-1/check.json'
    ])
    expect(Buffer.from(outputs[0]!.contents).toString('utf8')).toBe('1\n2\n')

    const record = JSON.parse(Buffer.from(outputs[2]!.contents).toString('utf8')) as {
      verdict: string
      checkedAt: string
      files: Array<{ filename: string; outcome: string }>
    }
    expect(record.verdict).toBe('not-reproduced')
    expect(record.checkedAt).toBe('2026-12-11T00:00:00.000Z')
    expect(record.files.map((file) => [file.filename, file.outcome])).toEqual([
      ['a.csv', 'identical'],
      ['b.csv', 'content-mismatch']
    ])
  })

  it('never keeps a file the observer did not hash, a traversal name, or a file that is gone', async () => {
    const dataRoot = await makeRoot()
    const directory = join(dataRoot, 'rerun')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'kept.txt'), 'kept')
    // `../escape.txt` is never a candidate even though it exists: package names are zip paths.
    await writeFile(join(dataRoot, 'escape.txt'), 'escape')

    const result = await storeReproductionEvidence({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1',
      versionId: 'ver-1',
      checkedAt: '2026-12-11T00:00:00.000Z',
      verdict: 'not-reproduced',
      directory,
      comparisons: [
        comparison({ filename: 'unread.txt', reproducedSha256: sha('x') }),
        comparison({ filename: '../escape.txt', reproducedSha256: sha('escape') }),
        comparison({ filename: 'kept.txt', reproducedSha256: sha('kept'), reproducedSizeBytes: 4 })
      ]
    })

    expect(result.stored.map((file) => file.filename)).toEqual(['kept.txt'])
    expect(result.skipped).toEqual([{ filename: 'unread.txt', reason: 'unreadable' }])
    const outputs = await readReproductionEvidenceOutputs({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1'
    })
    expect(outputs.map((file) => file.path)).toEqual([
      'reproduction/ver-1/check.json',
      'reproduction/ver-1/kept.txt'
    ])
  })

  it('skips a file past the comparison bound instead of carrying it', async () => {
    const dataRoot = await makeRoot()
    const directory = join(dataRoot, 'rerun')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'big.bin'), 'small on disk, reported huge')

    const result = await storeReproductionEvidence({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1',
      versionId: 'ver-1',
      checkedAt: '2026-12-11T00:00:00.000Z',
      verdict: 'not-reproduced',
      directory,
      comparisons: [
        comparison({
          filename: 'big.bin',
          reproducedSha256: sha('small on disk, reported huge'),
          reproducedSizeBytes: 64 * 1024 * 1024 + 1
        })
      ]
    })

    expect(result.stored).toEqual([])
    expect(result.skipped).toEqual([{ filename: 'big.bin', reason: 'too-large' }])
    // Nothing kept ⇒ nothing to carry; the package keeps saying the outputs are unavailable.
    expect(
      await readReproductionEvidenceOutputs({ dataRoot, projectId: 'proj-1', sessionId: 'sess-1' })
    ).toEqual([])
  })

  it('replaces the previous generation when the same version is checked again', async () => {
    const dataRoot = await makeRoot()
    const directory = join(dataRoot, 'rerun')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'old.csv'), 'old')
    const base = {
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1',
      versionId: 'ver-1',
      verdict: 'not-reproduced' as const,
      directory
    }

    await storeReproductionEvidence({
      ...base,
      checkedAt: '2026-12-11T00:00:00.000Z',
      comparisons: [comparison({ filename: 'old.csv', reproducedSha256: sha('old') })]
    })
    await rm(join(directory, 'old.csv'))
    await writeFile(join(directory, 'new.csv'), 'new')
    await storeReproductionEvidence({
      ...base,
      checkedAt: '2026-12-11T01:00:00.000Z',
      comparisons: [comparison({ filename: 'new.csv', reproducedSha256: sha('new') })]
    })

    const outputs = await readReproductionEvidenceOutputs({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1'
    })
    expect(outputs.map((file) => file.path)).toEqual([
      'reproduction/ver-1/check.json',
      'reproduction/ver-1/new.csv'
    ])
    const record = JSON.parse(Buffer.from(outputs[0]!.contents).toString('utf8')) as {
      checkedAt: string
    }
    expect(record.checkedAt).toBe('2026-12-11T01:00:00.000Z')
    expect(await readFile(join(directory, 'new.csv'), 'utf8')).toBe('new')
  })

  it('stops at the carry budget and names the files it left out', async () => {
    const dataRoot = await makeRoot()
    const directory = join(dataRoot, 'rerun')
    await mkdir(directory, { recursive: true })
    const names = ['a.csv', 'b.csv', 'c.csv', 'd.csv', 'e.csv']
    for (const name of names) await writeFile(join(directory, name), name)
    const reported = 60 * 1024 * 1024

    const result = await storeReproductionEvidence({
      dataRoot,
      projectId: 'proj-1',
      sessionId: 'sess-1',
      versionId: 'ver-1',
      checkedAt: '2026-12-11T00:00:00.000Z',
      verdict: 'not-reproduced',
      directory,
      // The budget is a test seam here; production keeps the 256 MB default.
      maxTotalBytes: 12,
      comparisons: names.map((name) =>
        comparison({ filename: name, reproducedSha256: sha(name), reproducedSizeBytes: reported })
      )
    })

    // Each file is 5 bytes: two fit inside 12, and the rest are named instead of silently dropped.
    expect(result.stored.map((file) => file.filename)).toEqual(['a.csv', 'b.csv'])
    expect(result.skipped).toEqual([
      { filename: 'c.csv', reason: 'over-budget' },
      { filename: 'd.csv', reason: 'over-budget' },
      { filename: 'e.csv', reason: 'over-budget' }
    ])
  })

  it('answers an empty list for a session that was never checked', async () => {
    const dataRoot = await makeRoot()
    expect(
      await readReproductionEvidenceOutputs({ dataRoot, projectId: 'proj-1', sessionId: 'sess-1' })
    ).toEqual([])
  })
})
