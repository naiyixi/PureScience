import type { ManagedFile } from '@prisma/client'
import { describe, expect, it } from 'vitest'

import { toProjectFileItem } from './query-support'

// The file library reads `ManagedFile`, not `ArtifactFile`, so the label a reader sees only exists if this
// projection carries it. Each case below is one direction of that seam; the last one is the guard that keeps
// a future column value from leaking into the UI as an unknown badge.
const row = (writeKind: string | null): ManagedFile =>
  ({
    seq: 1,
    source: 'artifact',
    sourceFileId: 'artifact-1',
    sourceVersionId: 'version-1',
    checksum: null,
    projectId: 'default',
    sessionId: 'session-1',
    messageId: null,
    displayName: 'RESULTS.csv',
    storageKey: 'artifacts/default/session-1/.provenance/RESULTS.csv/content',
    mimeType: 'text/csv',
    writeKind,
    sizeBytes: BigInt(12),
    mtimeMs: BigInt(1),
    sortAtMs: BigInt(1),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    deletedAt: null,
    deleteOperationId: null
  }) as unknown as ManagedFile

describe('toProjectFileItem write kind', () => {
  it('carries workspace-adopted through so the library can label a reconciled file', () => {
    expect(toProjectFileItem(row('workspace-adopted'), '/data').writeKind).toBe('workspace-adopted')
  })

  it('carries plan too — the projection labels what it was told, it does not decide', () => {
    expect(toProjectFileItem(row('plan'), '/data').writeKind).toBe('plan')
  })

  it('leaves an ordinary write unlabelled instead of defaulting to one', () => {
    // The absence has to survive as an absent key: `writeKind: undefined` shown as a badge would mark every
    // ordinary file, which is the failure this whole column exists to prevent.
    expect('writeKind' in toProjectFileItem(row(null), '/data')).toBe(false)
  })

  it('drops an unknown value rather than rendering it verbatim', () => {
    expect('writeKind' in toProjectFileItem(row('something-else'), '/data')).toBe(false)
  })
})
