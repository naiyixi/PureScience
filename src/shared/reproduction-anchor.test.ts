import { describe, expect, it } from 'vitest'
import type { ArtifactVersionProvenance } from './artifact-provenance'
import {
  NO_CONTAINER_REPRODUCTION_NOTE,
  buildReproductionAnchor,
  buildSealedReproducibilityRecipe,
  type ReproductionAnchor
} from './reproducibility'
import { buildEnvironmentLock } from './environment-lock'

const containerAnchor: ReproductionAnchor = {
  schemaVersion: 1,
  scope: 'container-image',
  container: { image: 'ghcr.io/example/analysis:1.2', digest: 'sha256:' + 'd'.repeat(64) }
}

const minimalProvenance = (): ArtifactVersionProvenance =>
  ({
    readings: { state: 'unavailable', reason: 'not-recorded' },
    structureObservations: { state: 'unavailable', reason: 'not-recorded' },
    descriptor: {
      id: 'version-1',
      artifactId: 'artifact-1',
      versionId: 'version-1',
      versionNumber: 1,
      checksum: 'a'.repeat(64),
      createdAt: '2026-12-28T00:00:00.000Z',
      state: 'finalized',
      projectName: 'project-1',
      sessionId: 'session-1',
      runId: 'run-1',
      name: 'fig.png',
      size: 8,
      mtimeMs: 1
    },
    contentStatus: { state: 'available' },
    evidence: {
      schema_version: 1,
      artifact_id: 'artifact-1',
      version_id: 'version-1',
      version_number: 1,
      filename: 'fig.png',
      size_bytes: 8,
      checksum: 'a'.repeat(64),
      created_at: '2026-12-28T00:00:00.000Z',
      producer: { state: 'unavailable' },
      environment_status: { state: 'unavailable' },
      inputs: []
    },
    execution: null
  }) as unknown as ArtifactVersionProvenance

describe('reproduction anchor (PB-6)', () => {
  it('records the container image and digest when a container run has one', () => {
    expect(
      buildReproductionAnchor({
        container: {
          image: ' ghcr.io/example/analysis:1.2 ',
          digest: ' sha256:' + 'd'.repeat(64) + ' '
        }
      })
    ).toEqual(containerAnchor)
  })

  it('never claims cross-machine pixel identity when no container digest was recorded', () => {
    const noContainer = buildReproductionAnchor()
    expect(noContainer).toEqual({
      schemaVersion: 1,
      scope: 'same-interpreter-same-dependencies',
      note: NO_CONTAINER_REPRODUCTION_NOTE
    })
    if (noContainer.scope === 'same-interpreter-same-dependencies') {
      expect(noContainer.note).toContain('same interpreter')
      expect(noContainer.note).toContain('NOT claimed')
    }

    const digestless = buildReproductionAnchor({
      container: { image: 'ghcr.io/example/analysis:1.2' }
    })
    expect(digestless.scope).toBe('same-interpreter-same-dependencies')
    if (digestless.scope === 'same-interpreter-same-dependencies') {
      expect(digestless.note).toContain('ghcr.io/example/analysis:1.2')
      expect(digestless.note).toContain('no image digest was recorded')
    }
  })

  it('writes the anchor into the sealed recipe and from there into the environment lock', () => {
    const withContainer = buildSealedReproducibilityRecipe(minimalProvenance(), {
      container: { image: 'ghcr.io/example/analysis:1.2', digest: 'sha256:' + 'd'.repeat(64) }
    })
    expect(withContainer.reproduction).toEqual(containerAnchor)

    const withoutContainer = buildSealedReproducibilityRecipe(minimalProvenance())
    expect(withoutContainer.reproduction?.scope).toBe('same-interpreter-same-dependencies')

    const lock = buildEnvironmentLock(withContainer, '2026-12-28T00:00:00.000Z')
    expect(lock.reproduction).toEqual(containerAnchor)

    const legacy = buildEnvironmentLock({ environment: null }, '2026-12-28T00:00:00.000Z')
    expect(legacy.reproduction).toBeUndefined()
    expect(legacy.gaps).toContain('environment-missing')
  })
})
