import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

import { REQUIRED_PUBLISHED } from './verify-published-assets.mjs'

type Step = {
  name?: string
  if?: string
  run?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
  'continue-on-error'?: boolean
}

type Workflow = {
  jobs?: Record<string, { steps?: Step[] }>
}

const release = load(
  readFileSync(join(process.cwd(), '.github/workflows/release.yml'), 'utf8')
) as Workflow

const publishSteps = (): Step[] => release.jobs?.publish?.steps ?? []

const stepIndex = (predicate: (step: Step) => boolean): number =>
  publishSteps().findIndex(predicate)

// Minimal glob matcher for the upload list: `artifacts/*-mac.yml` must count as promising
// `latest-mac.yml`. Anything fancier belongs in the upload list's own workflow, not here.
const uploadPatterns = (): string[] => {
  const upload = publishSteps().find((step) =>
    step.uses?.startsWith('softprops/action-gh-release@')
  )
  const files = String(upload?.with?.files ?? '')
  return files
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => line.replace(/^artifacts\//, ''))
}

const promises = (name: string): boolean =>
  uploadPatterns().some((pattern) =>
    new RegExp(
      `^${pattern
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')}$`
    ).test(name)
  )

describe('Release workflow', () => {
  it('treats the parallel upload as best-effort and gates on the verification step', () => {
    // Same measured failure class as nightly 47551863483: one error is reported for the whole parallel
    // batch, so a green job can still mean a page short one asset. On a stable release that asset is what
    // users download, so the upload must not be the gate.
    const upload = stepIndex(
      (step) => step.uses?.startsWith('softprops/action-gh-release@') === true
    )
    expect(upload).toBeGreaterThanOrEqual(0)
    expect(publishSteps()[upload]?.['continue-on-error']).toBe(true)

    const verify = stepIndex((step) => step.run?.includes('verify-published-assets.mjs') === true)
    expect(verify, 'the publish job must verify the release against its receipt').toBeGreaterThan(
      upload
    )
    expect(publishSteps()[verify]?.if).toBe('always()')
    expect(publishSteps()[verify]?.run).toContain('--require-published')
    expect(publishSteps()[verify]?.run).toContain('--directory artifacts')
    expect(publishSteps()[verify]?.run).toContain('--tag "$RELEASE_TAG"')
  })

  it('only demands files the upload list actually promises', () => {
    // House rule: a gate may only demand a literal its producer writes. If the upload list stops
    // promising a feed, the gate must stop demanding it in the same change.
    for (const name of REQUIRED_PUBLISHED) {
      expect(promises(name), `${name} is demanded but not in the upload list`).toBe(true)
    }
  })

  it('passes the release tag it was started for, not the ref it ran from', () => {
    // A manual publish names an existing tag; a tag run publishes the tag it was pushed for. Using
    // github.ref_name alone would verify (and repair) the wrong page on a dispatch.
    const verify = publishSteps().find((step) => step.run?.includes('verify-published-assets.mjs'))
    expect(verify?.env?.RELEASE_TAG).toBe('${{ inputs.release_tag || github.ref_name }}')
  })
})
