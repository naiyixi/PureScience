import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

type Workflow = {
  concurrency?: { 'cancel-in-progress'?: boolean; group?: string }
  on?: {
    push?: { branches?: string[]; 'paths-ignore'?: string[] }
    schedule?: unknown
    workflow_dispatch?: unknown
  }
  jobs?: Record<
    string,
    { steps?: Step[]; concurrency?: { group?: string; 'cancel-in-progress'?: boolean } }
  >
}

type Step = {
  name?: string
  id?: string
  if?: string
  run?: string
  uses?: string
  with?: Record<string, unknown>
  'continue-on-error'?: boolean
}

const nightly = load(
  readFileSync(join(process.cwd(), '.github/workflows/nightly.yml'), 'utf8')
) as Workflow

const publishSteps = (): Step[] => nightly.jobs?.publish?.steps ?? []

const stepIndex = (predicate: (step: Step) => boolean): number =>
  publishSteps().findIndex(predicate)

describe('Nightly workflow', () => {
  it('keeps a dispatched verification from being cancelled by a later push', () => {
    // A push superseding another push is right: a stale nightly is not worth finishing. A DISPATCH is a
    // different intent — "verify this head and let it finish" — and it is the only determinate way to get a
    // clean verdict before a release decision when work is still being pushed. Sharing the push's group
    // would make that request cancellable by the very pushes it is meant to be independent of.
    expect(nightly.concurrency?.group).toContain('github.event_name')
    // Cost stays bounded in the other direction: pushes still cut each other short.
    expect(nightly.concurrency?.['cancel-in-progress']).toBe(true)
  })

  it('stays runnable on demand', () => {
    expect(nightly.on).toHaveProperty('workflow_dispatch')
  })

  it('still skips docs-only pushes', () => {
    expect(nightly.on?.push?.branches).toContain('main')
    expect(nightly.on?.push?.['paths-ignore']).toContain('**/*.md')
  })

  it('treats the upload as best-effort and checks the release against its receipt instead', () => {
    // The upload action reports one error for a parallel batch: on 47551863483 (2026-12-05) it failed
    // with `other side closed` while eight of nine files uploaded, leaving a SHA256SUMS.txt naming a
    // .deb that was not on the release. A red job is recoverable; a receipt that names a missing file
    // is not. So the upload must not be the gate, and the verification step must run even when it fails.
    const publish = stepIndex(
      (step) => step.uses?.startsWith('softprops/action-gh-release@') === true
    )
    expect(publish).toBeGreaterThanOrEqual(0)
    expect(publishSteps()[publish]?.['continue-on-error']).toBe(true)

    const verify = stepIndex((step) => step.run?.includes('verify-published-assets.mjs') === true)
    expect(verify, 'the publish job must verify the release against its receipt').toBeGreaterThan(
      publish
    )
    expect(publishSteps()[verify]?.if).toBe('always()')
    expect(publishSteps()[verify]?.run).toContain('--tag nightly')
    expect(publishSteps()[verify]?.run).toContain('--directory artifacts')
  })

  it('never deletes the previous page before the new one is verified', () => {
    // Measured on run 47666194124 (2026-12-06): delete-then-create answered the create with
    // `403 Resource not accessible by integration`, and testers were left with no nightly at all.
    // So the delete is gone: `ensure` only creates when absent, and the tag/notes/assets move in
    // `finalize`, which sits after the receipt gate and is skipped when the upload or gate failed.
    const steps = publishSteps()
    const deleting = steps.filter((step) => (step.run ?? '').includes('release delete'))
    expect(deleting, 'the publish job must not delete the previous nightly release').toEqual([])

    const ensure = stepIndex(
      (step) => (step.run ?? '').includes('nightly-release.mjs ensure') === true
    )
    const publish = stepIndex(
      (step) => step.uses?.startsWith('softprops/action-gh-release@') === true
    )
    const verify = stepIndex(
      (step) => (step.run ?? '').includes('verify-published-assets.mjs') === true
    )
    const finalize = stepIndex(
      (step) => (step.run ?? '').includes('nightly-release.mjs finalize') === true
    )

    expect(ensure, 'the release must exist before the upload runs').toBeGreaterThanOrEqual(0)
    expect(ensure).toBeLessThan(publish)
    expect(finalize, 'the tag must move only after the receipt gate').toBeGreaterThan(verify)
    expect(steps[finalize]?.if).toBeUndefined()
    expect(steps[finalize]?.run).toContain('--target "$GITHUB_SHA"')

    // One writer for the page body: two of them let the page name a commit the tag does not point
    // at when an upload fails halfway. `target_commitish` must stay, though — without it the action
    // looked the release up as `refs/heads/main` and its update was refused (run 47691641685).
    expect(steps[publish]?.with?.body).toBeUndefined()
    expect(steps[publish]?.with?.target_commitish).toBe('${{ github.sha }}')
  })

  it('lets only one publish write the rolling release at a time', () => {
    // Two pushes can finish building together; both would upload installers into the same release
    // and each would prune the other's as stale. Serialized, never cancelled mid-upload.
    expect(nightly.jobs?.publish?.concurrency?.group).toBe('nightly-publish')
    expect(nightly.jobs?.publish?.concurrency?.['cancel-in-progress']).toBe(false)
  })
})
