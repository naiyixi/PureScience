import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

import { REQUIRED_PUBLISHED } from './verify-published-assets.mjs'

type Step = {
  name?: string
  id?: string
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

  it('gates a release on the known-limitations review for that exact version', () => {
    // Issue #66: the page and the CHANGELOG must say the same thing about what is not done, and every
    // open limitation must have been looked at for this version. The check is a script, so the wiring
    // is what this case pins: it runs in preflight (before any build), on the tag being released, and
    // it never falls back to a branch name.
    const steps = release.jobs?.['release-preflight']?.steps ?? []
    const gate = steps.find((step) => step.run?.includes('known-limitations.mjs') === true)
    expect(gate, 'the known-limitations gate must run in preflight').toBeDefined()
    expect(gate?.run).toContain('node scripts/ci/known-limitations.mjs --version "$version"')
    expect(gate?.run).toContain('version="${{ inputs.release_tag }}"')
    expect(gate?.run).toContain('version="$GITHUB_REF_NAME"')
    expect(String(gate?.if)).toContain("startsWith(github.ref, 'refs/tags/')")
    expect(String(gate?.if)).toContain("inputs.release_tag != ''")
    // A gate that would run on a branch dispatch could never pass (no tag, no version).
    expect(String(gate?.if)).not.toMatch(/^\s*always\(\)/)
    // And it must not be satisfied by the default branch, which is what it replaced.
    expect(String(gate?.run)).not.toMatch(/--version\s+(main|master)\b/)
  })

  it('names a commit in the release record instead of the default branch', () => {
    // Measured 2026-12-07: v3.0.0 and v3.1.1 both record `target_commitish=main` although their tags
    // are different commits (c1dade302 / fbf0d79e9). The default branch moves, so the record cannot say
    // what shipped. The field must come from the resolver step, and that step must read the tag's own
    // commit (falling back to the built commit only when the release has to create the tag).
    const upload = publishSteps().find((step) =>
      step.uses?.startsWith('softprops/action-gh-release@')
    )
    expect(upload?.with?.target_commitish).toBe('${{ steps.release-commit.outputs.sha }}')
    expect(String(upload?.with?.target_commitish)).not.toMatch(
      /ref_name|inputs\.release_tag|^main$/
    )

    const resolver = stepIndex(
      (step) => step.run?.includes('release-record-commit.mjs resolve') === true
    )
    expect(resolver, 'the resolver must run').toBeGreaterThanOrEqual(0)
    expect(resolver, 'the resolver must run before the upload names the commit').toBeLessThan(
      stepIndex((step) => step.uses?.startsWith('softprops/action-gh-release@') === true)
    )
    const resolveStep = publishSteps()[resolver]
    expect(resolveStep?.id).toBe('release-commit')
    expect(resolveStep?.env?.GH_TOKEN).toBe('${{ github.token }}')
    expect(resolveStep?.env?.RELEASE_TAG).toBe('${{ inputs.release_tag || github.ref_name }}')
    expect(resolveStep?.run).toContain('--head "$GITHUB_SHA"')
  })

  it('reads the record back after the page is complete and fails on a ref name', () => {
    const disclosure = stepIndex(
      (step) => step.run?.includes('mac-signing-status.mjs disclose') === true
    )
    const judge = stepIndex(
      (step) => step.run?.includes('release-record-commit.mjs verify') === true
    )
    expect(judge, 'the record gate must run').toBeGreaterThanOrEqual(0)
    expect(judge, 'the page must be written (notes + signing) before it is judged').toBeGreaterThan(
      disclosure
    )
    const judgeStep = publishSteps()[judge]
    expect(judgeStep?.if).toBe('always()')
    expect(judgeStep?.run).toContain('--tag "$RELEASE_TAG"')
    expect(judgeStep?.env?.RELEASE_TAG).toBe('${{ inputs.release_tag || github.ref_name }}')
  })
})
