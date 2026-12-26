import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { load } from 'js-yaml'
import { describe, expect, it } from 'vitest'

import { WINDOWS_TEST_SHARD_COUNT } from './ci/windows-test-sequencer'

type WorkflowStep = {
  'continue-on-error'?: boolean
  env?: Record<string, string>
  id?: string
  if?: string
  name?: string
  run?: string
  'timeout-minutes'?: number
  uses?: string
  with?: Record<string, unknown>
}

type WorkflowJob = {
  'continue-on-error'?: boolean
  env?: Record<string, string>
  if?: string
  name?: string
  needs?: string | string[]
  outputs?: Record<string, string>
  permissions?: Record<string, string>
  'runs-on'?: string
  steps?: WorkflowStep[]
  strategy?: { matrix?: Record<string, unknown> }
  'timeout-minutes'?: number
  uses?: string
  with?: Record<string, unknown>
}

type Workflow = {
  jobs: Record<string, WorkflowJob>
  on?: {
    push?: { branches?: string[]; tags?: string[] }
    workflow_call?: unknown
    workflow_dispatch?: unknown
  }
}

const readWorkflow = (name: string): Workflow =>
  load(readFileSync(join(process.cwd(), '.github', 'workflows', name), 'utf8')) as Workflow

const findStep = (job: WorkflowJob, name: string): WorkflowStep => {
  const step = job.steps?.find((candidate) => candidate.name === name)
  if (!step) throw new Error(`Missing workflow step: ${name}`)
  return step
}

describe('post-merge Windows validation', () => {
  it('runs the complete Windows suite independently after changes land on main', () => {
    const build = readWorkflow('build.yml')
    const workflow = readWorkflow('windows-full-test.yml')
    const job = workflow.jobs.windows_full_test

    expect(build.jobs.windows_full_test).toBeUndefined()
    expect(workflow.on?.push).toMatchObject({ branches: ['main'] })
    expect(workflow.on).not.toHaveProperty('workflow_call')
    expect(job).toMatchObject({
      'runs-on': 'windows-latest'
    })
    expect(job['continue-on-error']).toBeUndefined()
    // The shard matrix is derived from the sequencer's own constant: module-aware sharding fails
    // closed (it refuses any other count), so a workflow that drifted from the sequencer would
    // otherwise be discovered only on a Windows runner, after a full checkout and install.
    expect(job.strategy?.matrix?.shard).toEqual(
      Array.from({ length: WINDOWS_TEST_SHARD_COUNT }, (_, index) => index + 1)
    )
    expect(job.env?.VITEST_WINDOWS_FULL_TEST).toBe('1')
    expect(findStep(job, 'Test complete suite shard').run).toBe(
      `npm test -- --shard=\${{ matrix.shard }}/${WINDOWS_TEST_SHARD_COUNT} --maxWorkers=1 --testTimeout=120000 --hookTimeout=120000 --reporter=default --reporter=github-actions`
    )
  })

  it('hard-gates every packaged Windows build on a fresh install/start/uninstall smoke', () => {
    const job = readWorkflow('build.yml').jobs.build
    const buildIndex = job.steps?.findIndex(({ name }) => name === 'Build & package') ?? -1
    const smokeIndex =
      job.steps?.findIndex(({ name }) => name === 'Smoke test Windows installer') ?? -1
    const uploadIndex = job.steps?.findIndex(({ name }) => name === 'Upload build artifacts') ?? -1
    const smoke = findStep(job, 'Smoke test Windows installer')

    expect(smoke.if).toBe("${{ matrix.platform == 'win' && !inputs.skip_verify }}")
    expect(smoke.run).toBe('node scripts/windows-installer-smoke.mjs --installer-dir dist')
    expect(smoke['timeout-minutes']).toBe(10)
    expect(buildIndex).toBeGreaterThan(-1)
    expect(smokeIndex).toBeGreaterThan(buildIndex)
    expect(uploadIndex).toBeGreaterThan(smokeIndex)
  })

  it('keeps Windows packaging unsigned until signing credentials are available', () => {
    const build = readWorkflow('build.yml')
    const job = build.jobs.build
    const names = job.steps?.map(({ name }) => name) ?? []
    const prepareMacSigning = findStep(job, 'Prepare macOS signing keychain')
    const packageStep = findStep(job, 'Build & package')
    const cleanupMacSigning = findStep(job, 'Clean up macOS signing keychain')

    expect(names).not.toContain('Require Windows signing credentials')
    expect(names).not.toContain('Verify Windows Authenticode signature')
    expect(prepareMacSigning).toMatchObject({
      id: 'mac_signing',
      if: "${{ matrix.platform == 'mac' && !inputs.nightly }}"
    })
    expect(prepareMacSigning.run).toContain('security create-keychain -p "$keychain_password"')
    expect(prepareMacSigning.run).toContain('security list-keychains -d user > "$keychain_list"')
    expect(prepareMacSigning.run).toContain(
      'security list-keychains -d user -s "$keychain" "${user_keychains[@]}"'
    )
    expect(prepareMacSigning.run).toContain('-P "${MAC_CSC_KEY_PASSWORD:-}"')
    expect(prepareMacSigning.run).toContain('-k "$keychain_password"')
    expect(prepareMacSigning.run).toContain("grep -q 'Developer ID Application:'")
    expect(packageStep.env).toEqual({
      CSC_KEYCHAIN: '${{ steps.mac_signing.outputs.keychain }}',
      // Baked into the main bundle: the packaged app reads it to decide whether it may update in place.
      PURESCIENCE_MAC_TEAM_ID: '${{ vars.PURESCIENCE_MAC_TEAM_ID }}'
    })
    expect(packageStep.run).toContain(
      'if [ "${{ steps.mac_signing.outputs.enabled }}" = "true" ]; then'
    )
    expect(cleanupMacSigning).toMatchObject({
      if: "${{ always() && steps.mac_signing.outputs.keychain != '' }}",
      env: {
        MAC_SIGNING_CERTIFICATE: '${{ steps.mac_signing.outputs.certificate }}',
        MAC_SIGNING_KEYCHAIN: '${{ steps.mac_signing.outputs.keychain }}',
        MAC_SIGNING_KEYCHAIN_LIST: '${{ steps.mac_signing.outputs.keychain_list }}'
      }
    })
    expect(cleanupMacSigning.run).toContain(
      'security list-keychains -d user -s "${user_keychains[@]}"'
    )
    expect(cleanupMacSigning.run).toContain('security delete-keychain "$MAC_SIGNING_KEYCHAIN"')
    expect(cleanupMacSigning.run).toContain(
      'rm -f "$MAC_SIGNING_CERTIFICATE" "$MAC_SIGNING_KEYCHAIN_LIST"'
    )
    expect(packageStep.run).toContain('unsigned_args=(-c.dmg.sign=false)')
    expect(packageStep.run).not.toContain('publisherName')
  })

  it('runs one canonical packaged P0 and visual gate plus native package smoke on every target', () => {
    const setup = readWorkflow('build.yml').jobs.setup.steps?.find(({ id }) => id === 'set')
    // Fail by name if the step is gone or renamed, instead of the TypeError that reading through an
    // absent step would produce (which reads like a broken test rather than a changed workflow).
    if (!setup) throw new Error("build.yml's setup job has no step with id 'set'")
    const job = readWorkflow('build.yml').jobs.build
    const names = job.steps?.map(({ name }) => name) ?? []
    const packaged = findStep(job, 'Resolve packaged Electron executable')
    const p0 = findStep(job, 'Run P0 Electron certification')
    const visual = findStep(job, 'Run desktop visual regression')
    const a11y = findStep(job, 'Run desktop accessibility checks')
    const macos = findStep(job, 'Smoke test macOS packages')
    const linux = findStep(job, 'Smoke test Linux packages')
    const evidence = findStep(job, 'Record platform certification evidence')
    const notarize = readWorkflow('notarize-mac.yml').jobs.notarize
    const notarizeDryRun = readWorkflow('notarize-dryrun.yml').jobs.notarize
    const finalMacos = findStep(notarize, 'Smoke test final macOS packages')
    const refreshedMacosEvidence = findStep(notarize, 'Refresh macOS certification evidence')

    expect(setup.run).toContain('"name":"macos-arm64","os":"macos-26"')
    expect(setup.run).toContain('"name":"macos-x64","os":"macos-26-intel"')
    expect(job.env?.MACOSX_DEPLOYMENT_TARGET).toBe(
      "${{ matrix.platform == 'mac' && '12.0' || '' }}"
    )
    expect(packaged.id).toBe('packaged_app')
    expect(packaged.run).toContain('PureScience.app/Contents/MacOS/PureScience')
    expect(packaged.run).toContain('win-unpacked/purescience.exe')
    expect(packaged.run).toContain('linux-unpacked/purescience')
    expect(p0.env?.PURESCIENCE_E2E_EXECUTABLE).toBe('${{ steps.packaged_app.outputs.executable }}')
    expect(visual.env?.PURESCIENCE_E2E_EXECUTABLE).toBe(
      '${{ steps.packaged_app.outputs.executable }}'
    )
    expect(p0.if).toContain("matrix.name == 'macos-arm64'")
    // Windows runs the same portable journeys: the lane gates nothing there, but a Windows-only red
    // has to be visible in the record instead of hiding behind "not applicable".
    expect(p0.if).toContain("matrix.name == 'windows-x64'")
    expect(visual.if).toContain("matrix.name == 'macos-arm64'")
    expect(p0.run).toContain('npm run test:e2e:p0')
    // Same trap as the visual lane: `continue-on-error` flattens the outcome, so the exit code is the
    // reading the certification step must use.
    expect(p0.run).toContain('$RUNNER_TEMP/p0-exit-code')
    expect(p0.run).toContain('exit "$rc"')
    // P0 starts one app per spec and each one used to transfer the same ~100 MB runtime pack, which is how
    // a slow transfer became a notebook timeout. The prewarm step fills a machine cache; the P0 env has to
    // read THAT directory or the transfer merely happens twice.
    const prewarm = findStep(job, 'Prewarm the managed runtime pack')
    expect(prewarm.run).toContain('scripts/ci/prewarm-runtime-pack.mjs')
    expect(prewarm['timeout-minutes']).toBe(30)
    expect(prewarm.env?.PURESCIENCE_RUNTIME_PACK_CACHE).toBe(
      '${{ runner.temp }}/purescience-runtime-pack-cache'
    )
    expect(p0.env?.PURESCIENCE_RUNTIME_PACK_CACHE).toBe(
      prewarm.env?.PURESCIENCE_RUNTIME_PACK_CACHE
    )
    expect(prewarm.if).toBe(p0.if)
    // The visual step is `continue-on-error`, so its own outcome cannot say whether the comparison
    // passed. It writes the exit code down for the certification step, and that capture is part of the
    // contract this test pins — not an implementation detail.
    expect(visual.run).toContain('npm run test:e2e:visual')
    expect(visual.run).toContain('$RUNNER_TEMP/visual-regression-exit-code')
    expect(visual.run).toContain('exit "$rc"')
    // The accessibility gate exists on main as well as on pull requests: it reads the same packaged
    // app, and its exit code is what the enforcement step below decides on.
    expect(a11y.id).toBe('a11y')
    expect(a11y.env?.PURESCIENCE_E2E_EXECUTABLE).toBe(
      '${{ steps.packaged_app.outputs.executable }}'
    )
    expect(a11y.if).toContain("matrix.name == 'macos-arm64'")
    expect(a11y.run).toContain('npm run test:e2e:accessibility')
    expect(a11y.run).toContain('$RUNNER_TEMP/accessibility-exit-code')
    expect(a11y.run).toContain('exit "$rc"')
    // The certification step must read that exit code through the tested mapping, not by re-deriving a
    // status from `steps.visual.outcome` — under `continue-on-error` that outcome cannot tell a disagreement
    // from a pass.
    expect(evidence.run).toContain('scripts/ci/visual-regression-status.mjs')
    expect(macos.if).toBe("${{ matrix.platform == 'mac' && !inputs.skip_verify }}")
    expect(macos.run).toBe(
      'node scripts/macos-package-smoke.mjs --artifact-dir dist ' +
        '--signature-reading "$RUNNER_TEMP/purescience-mac-signature.json"'
    )
    expect(linux.run).toContain('scripts/linux-package-smoke.mjs')
    expect(evidence.run).toContain('package_smoke=passed')
    expect(evidence.run).toContain('electron_p0=not-applicable')
    // The P0 reading, like the visual one, comes from the tested mapping rather than from an outcome.
    expect(evidence.run).toContain('scripts/ci/lane-status.mjs')
    expect(evidence.run).toContain('visual_regression=not-applicable')
    expect(evidence.run).toContain('--electron-p0 "$electron_p0"')
    expect(evidence.run).toContain('--visual-regression "$visual_regression"')
    expect(finalMacos.run).toBe(
      'node scripts/macos-package-smoke.mjs --artifact-dir mac --gatekeeper ' +
        '--signature-reading "$RUNNER_TEMP/purescience-mac-signature.json"'
    )
    expect(notarize['runs-on']).toBe('${{ matrix.os }}')
    expect(notarize.strategy?.matrix).toEqual({
      include: [
        { arch: 'arm64', os: 'macos-15' },
        { arch: 'x64', os: 'macos-15-intel' }
      ]
    })
    expect(refreshedMacosEvidence.run).toContain('--package-smoke passed')
    // The two lane readings come from the build job's own record, not from a literal: a hardcoded
    // `passed` here rewrote a measured arm64 visual `failed` into a pass in the published record.
    const priorReadings = findStep(notarize, 'Read prior lane readings')
    expect(priorReadings.run).toContain('certification-macos-${{ matrix.arch }}.json')
    expect(priorReadings.run).toContain('echo "electron_p0=')
    expect(priorReadings.run).toContain('echo "visual_regression=')
    expect(refreshedMacosEvidence.run).toContain(
      '--electron-p0 "${{ steps.prior.outputs.electron_p0 }}"'
    )
    expect(refreshedMacosEvidence.run).toContain(
      '--visual-regression "${{ steps.prior.outputs.visual_regression }}"'
    )
    expect(refreshedMacosEvidence.run).not.toContain("&& 'passed'")
    expect(refreshedMacosEvidence.if).toContain('inputs.certified_build')
    expect(notarizeDryRun.with?.certified_build).toBe(false)
    expect(names.indexOf('Record platform certification evidence')).toBeGreaterThan(
      names.indexOf('Smoke test macOS packages')
    )
    expect(names.indexOf('Record platform certification evidence')).toBeGreaterThan(
      names.indexOf('Smoke test Linux packages')
    )
    expect(names.indexOf('Upload build artifacts')).toBeGreaterThan(
      names.indexOf('Record platform certification evidence')
    )
    expect(notarize.steps?.indexOf(refreshedMacosEvidence)).toBeGreaterThan(
      notarize.steps?.indexOf(finalMacos) ?? -1
    )
  })

  it('never lets a skipped macOS notarization read as a signed or notarized mac build', () => {
    const build = readWorkflow('build.yml').jobs.build
    const notarizeWorkflow = readWorkflow('notarize-mac.yml')
    const notarize = notarizeWorkflow.jobs.notarize
    const credentials = notarizeWorkflow.jobs.credentials
    const signatureGate = findStep(build, 'Enforce the macOS Developer ID signature gate')
    const evidence = findStep(build, 'Record platform certification evidence')
    const notarizeGate = findStep(
      notarize,
      'Verify Apple credentials (every step below is skipped without them)'
    )
    const stapledGate = findStep(
      notarize,
      'Enforce the Developer ID signature on the stapled mac assets'
    )
    const refreshed = findStep(notarize, 'Refresh macOS certification evidence')
    const disclose = findStep(
      readWorkflow('release.yml').jobs.publish,
      'Disclose the macOS signing state on the release page'
    )

    // The verdict is resolved first, and the notarize job's NAME states what it is doing: without
    // credentials the check list itself says the mac assets stay unsigned (issue #19).
    expect(credentials.name).toBe('Resolve Apple notarization credentials')
    expect(credentials.outputs?.enabled).toBe('${{ steps.resolve.outputs.enabled }}')
    expect(notarize.needs).toBe('credentials')
    expect(notarize.name).toContain("needs.credentials.outputs.enabled == 'true'")
    expect(notarize.name).toContain(
      'SKIPPED — UNSIGNED macOS assets, not notarized (no Apple credentials):'
    )

    // The skip is a warning annotation plus a step-summary block naming what did NOT happen, not a
    // quiet one-line notice that still leaves the job looking like a real notarization.
    expect(notarizeGate.run).toContain('::warning::')
    expect(notarizeGate.run).toContain('GITHUB_STEP_SUMMARY')
    expect(notarizeGate.run).toContain('in-place auto-update on macOS')

    // The measured signing state travels with the evidence on both writers, so nothing downstream has
    // to infer it from a job result.
    expect(evidence.run).toContain('--mac-signing-credentials')
    expect(evidence.run).toContain('--mac-signature-reading')
    expect(refreshed.run).toContain('--mac-signing-credentials present')
    expect(refreshed.run).toContain('--mac-signature-reading')

    // Fail-closed where credentials exist: an unsigned bundle fails, on the build and on the stapled
    // artifacts. Neither gate is continue-on-error.
    expect(signatureGate.run).toContain('mac-signing-status.mjs verify')
    expect(signatureGate.run).toContain("steps.mac_signing.outputs.enabled == 'true'")
    expect(signatureGate['continue-on-error']).toBeUndefined()
    expect(stapledGate.run).toContain('--credentials present')
    expect(stapledGate['continue-on-error']).toBeUndefined()

    // ...and the page says what the record says, in the job that just wrote it.
    expect(disclose.run).toContain('mac-signing-status.mjs disclose')
    expect(disclose.run).toContain('--record artifacts/RELEASE-CERTIFICATION.json')
    expect(disclose['continue-on-error']).toBeUndefined()
  })

  it('uploads built packages before enforcing collected certification outcomes', () => {
    const job = readWorkflow('build.yml').jobs.build
    const names = job.steps?.map(({ name }) => name) ?? []
    const packaged = findStep(job, 'Build & package')
    const p0 = findStep(job, 'Run P0 Electron certification')
    const visual = findStep(job, 'Run desktop visual regression')
    const a11y = findStep(job, 'Run desktop accessibility checks')
    const macos = findStep(job, 'Smoke test macOS packages')
    const windows = findStep(job, 'Smoke test Windows installer')
    const linux = findStep(job, 'Smoke test Linux packages')
    const evidence = findStep(job, 'Record platform certification evidence')
    const upload = findStep(job, 'Upload build artifacts')
    const enforce = findStep(job, 'Enforce platform certification')

    expect(packaged.id).toBe('package')
    for (const step of [p0, visual, a11y, macos, windows, linux]) {
      expect(step.id).toBeDefined()
      expect(step['continue-on-error']).toBe(true)
    }
    expect(evidence.if).toContain("steps.p0.outcome == 'success'")
    expect(evidence.if).toContain("matrix.name != 'macos-arm64'")
    expect(evidence.if).toContain("steps.p0.outcome == 'skipped'")
    // Visual regression is informational (env-sensitive on CI runners): the evidence step must not
    // gate on its outcome — it records passed/not-applicable inside the step instead.
    expect(evidence.if).not.toContain('steps.visual.outcome')
    expect(upload.if).toBe("${{ always() && steps.package.outcome == 'success' }}")
    expect(enforce.if).toBe('${{ !inputs.skip_verify && always() }}')
    expect(enforce.env).toMatchObject({
      MATRIX_NAME: '${{ matrix.name }}',
      P0_OUTCOME: '${{ steps.p0.outcome }}',
      VISUAL_OUTCOME: '${{ steps.visual.outcome }}',
      A11Y_OUTCOME: '${{ steps.a11y.outcome }}'
    })
    expect(enforce.run).toContain('if [[ "$MATRIX_NAME" == "macos-arm64" ]]')
    expect(enforce.run).toContain('check a11y "$A11Y_OUTCOME"')
    expect(enforce.run).toContain('exit "$failed"')
    expect(names.indexOf('Upload build artifacts')).toBeLessThan(
      names.indexOf('Enforce platform certification')
    )
  })

  it('builds every platform without repeating the verified typecheck', () => {
    const workflow = readWorkflow('build.yml')
    const verifyTypecheck = findStep(workflow.jobs.verify, 'Typecheck')
    const build = findStep(workflow.jobs.build, 'Build & package')
    const commands = build.run?.split('\n').map((line) => line.trim()) ?? []

    expect(verifyTypecheck.run).toBe('npm run typecheck')
    expect(commands).toContain('npm run build:e2e')
    expect(commands).toContain('npm run build:web')
    expect(commands).not.toContain('npm run build')
    expect(commands.some((command) => command.startsWith('npm run typecheck'))).toBe(false)
  })

  it('keeps the nightly version a valid semver prerelease', () => {
    const workflow = readWorkflow('build.yml')
    const build = findStep(workflow.jobs.build, 'Build & package')
    const versionFlag =
      build.run
        ?.split('\n')
        .map((line) => line.trim())
        .find((line) => line.includes('extraMetadata.version')) ?? ''

    // A prerelease identifier made only of digits must not carry a leading zero, so an all-digit short
    // SHA (`1.61.0-nightly.0469190`) is not valid semver: electron-updater rejects the packaged app
    // version and the installer smoke times out waiting for the web service. The letter prefix keeps the
    // identifier alphanumeric, which the spec always allows.
    expect(versionFlag).toContain('-nightly.g${GITHUB_SHA::7}')
    expect(versionFlag).not.toMatch(/-nightly\.\$\{GITHUB_SHA/)
  })

  it('records unsigned Windows update diagnostics without blocking publishing', () => {
    const release = readWorkflow('release.yml')
    const upgrade = release.jobs['windows-upgrade-smoke']

    expect(upgrade['runs-on']).toBe('windows-latest')
    // The drill upgrades to *this* release's version, so the Release has to exist before it starts:
    // it waits for both the built installers and the publish job. The ordering removes a race — the
    // drill's own timeout against the updated version predates it and is documented as
    // timing-sensitive on hosted runners.
    expect(upgrade.needs).toEqual(['build', 'publish'])
    expect(upgrade['continue-on-error']).toBe(true)
    expect(upgrade['timeout-minutes']).toBe(40)
    expect(findStep(upgrade, 'Setup Node')).toMatchObject({
      uses: 'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
      with: { 'node-version': 22 }
    })
    expect(findStep(upgrade, 'Install dependencies').run).toBe(
      'npm ci --ignore-scripts --no-audit --no-fund'
    )
    expect(findStep(upgrade, 'Download current Windows installer').uses).toBe(
      'actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c'
    )
    const previous = findStep(upgrade, 'Download previous stable Windows installer')
    // The exclusion below drops "the version being published" from the stable list. It has to name the
    // published TAG, not the ref the run started from: a dispatch that publishes an existing tag carries
    // `github.ref_name` = `main`, so a ref-based exclusion matches nothing, the first entry left is the
    // Release this very run just created, and the certification then fails with
    // `Updater certification needs two versions` — a red that reads like a product defect while the
    // drill's own install / rollback / restart steps passed (measured on the v2.21.0 publish).
    // The exclusion now names a RESOLVED tag, because `release_tag || github.ref_name` has a third shape
    // the comment above did not cover: a dispatch with no tag at all (build-only, used to take a
    // certification reading without publishing). There `github.ref_name` is `main`, the exclusion matches
    // nothing, and the drill compares the new build against a copy of itself — measured on run
    // 44891067647, where that showed up as `Updater certification needs two versions`.
    expect(previous.env?.CURRENT_TAG).toBe('${{ steps.version.outputs.tag }}')
    const version = upgrade.steps?.find((candidate) => candidate.id === 'version')
    expect(version?.run).toContain('RELEASE_TAG')
    expect(version?.run).toContain('tag=$tag')
    expect(version?.run).toContain('package.json')
    expect(previous.run).toContain('gh release download')
    expect(previous.run).toContain('*-win-x64-setup.exe.blockmap')
    expect(previous.run).not.toContain('Get-AuthenticodeSignature')
    expect(previous.run).toContain("$_.tagName -like 'v*'")
    expect(previous.run).toContain('$_.tagName -ne $env:CURRENT_TAG')
    // When the drill does go red, the log has to say which two versions it compared: without this line
    // "the updater broke" and "the wrong two versions were fetched" print the same sentence.
    expect(previous.run).toContain('previous stable = $tag; publishing = $env:CURRENT_TAG')
    expect(findStep(upgrade, 'Certify Windows electron-updater differential update')).toMatchObject(
      {
        id: 'updater',
        if: "steps.previous.outputs.available == 'true'",
        'continue-on-error': true,
        run: expect.stringContaining('windows-updater-certification.log')
      }
    )
    expect(
      findStep(upgrade, 'Drill Windows silent upgrade, process lock, rollback, and restart').run
    ).toContain('--previous-installer-dir previous')
    expect(
      findStep(upgrade, 'Drill Windows silent upgrade, process lock, rollback, and restart')
    ).toMatchObject({ id: 'installer', 'continue-on-error': true })
    expect(release.jobs['windows-full-test']).toBeUndefined()
    // publish waits for the stapled mac re-emit: depending on build alone lets it attach the
    // signed-but-unstapled dmg/zip before notarize-mac finishes.
    expect(release.jobs.publish.needs).toEqual(['build', 'notarize-mac'])
    expect(
      findStep(release.jobs.publish, 'Aggregate release certification evidence').run
    ).not.toContain('--require-signed-windows')
    expect(
      findStep(release.jobs.publish, 'Aggregate release certification evidence').run
    ).not.toContain('--require-windows-update')
    expect(
      findStep(release.jobs.publish, 'Aggregate release certification evidence').run
    ).not.toContain('--windows-full-suite')
    expect(findStep(upgrade, 'Record Windows update-drill evidence').run).toContain(
      'write-windows-update'
    )
    expect(findStep(upgrade, 'Record Windows update-drill evidence').run).toContain(
      '--updater-observation'
    )
    expect(findStep(upgrade, 'Record Windows update-drill evidence').run).toContain(
      "elseif ($passed) { 'passed' } else { 'failed' }"
    )
    expect(findStep(upgrade, 'Upload Windows update-drill evidence')).toMatchObject({
      if: 'always()',
      with: expect.objectContaining({
        path: expect.stringContaining('windows-*-certification.log')
      })
    })
    expect(findStep(upgrade, 'Report Windows update-drill outcome').run).toBe('exit 1')
    expect(release.jobs.mirror).toBeUndefined()
  })

  it('validates stable desktop tags on main before starting platform builds', () => {
    const release = readWorkflow('release.yml')
    const preflight = release.jobs['release-preflight']
    const checkout = findStep(preflight, 'Checkout')
    const validateTag = findStep(preflight, 'Validate desktop release tag')
    const verifyMain = findStep(preflight, 'Verify release commit is on main')
    const stableTagCondition = "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/')"

    expect(preflight).toMatchObject({
      permissions: { contents: 'read' },
      'runs-on': 'ubuntu-latest'
    })
    expect(checkout).toMatchObject({
      uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      with: { 'fetch-depth': 0 }
    })
    expect(validateTag.if).toBe(stableTagCondition)
    expect(validateTag.run).toContain("require('./package.json').version")
    expect(validateTag.run).toContain('$GITHUB_REF_NAME')
    expect(verifyMain).toMatchObject({
      if: stableTagCondition,
      run: 'git merge-base --is-ancestor "$GITHUB_SHA" origin/main'
    })
    expect(release.jobs.build.needs).toBe('release-preflight')
    expect(release.jobs.build.with?.require_windows_signing).toBeUndefined()
    // Notarization follows the TAG, not the event that started the run. v2.33.0 was published from a
    // dispatch ON the tag (`--ref v2.33.0 -f release_tag=v2.33.0`) and shipped mac assets that were signed
    // but never stapled: the record stayed honest (`macSignature: signed`, no notarization claimed) while the
    // dmg/zip users got were worse than the previous release's. Both events now notarize; a dispatch on a
    // branch still skips, because there would be no tag to notarize against.
    expect(release.jobs['notarize-mac'].if).toContain("startsWith(github.ref, 'refs/tags/')")
    expect(release.jobs['notarize-mac'].if).toContain("github.event_name == 'push'")
    expect(release.jobs['notarize-mac'].if).toContain("github.event_name == 'workflow_dispatch'")
    // The drill must not become unreachable again. It still certifies the published path on a stable tag push
    // (and still only after publish succeeded), and it is additionally dispatchable on demand so that a red
    // drill can be read without cutting a release — five releases of red went unnoticed precisely because the
    // only way to run it was to publish first (issue #14).
    expect(release.jobs['windows-upgrade-smoke'].if).toContain(stableTagCondition)
    expect(release.jobs['windows-upgrade-smoke'].if).toContain('needs.publish.result')
    expect(release.jobs['windows-upgrade-smoke'].if).toContain(
      "github.event_name == 'workflow_dispatch'"
    )
    // The gate is event-based *and* dependency-based now: a dispatch that names a release_tag still
    // publishes, but only after build succeeded and notarize-mac succeeded or no-opped (skipped);
    // a real notarization failure blocks the release rather than shipping unstapled mac assets.
    expect(release.jobs.publish.if).toBe(
      "always() && (needs.build.result == 'success') && " +
        "(needs.notarize-mac.result == 'success' || needs.notarize-mac.result == 'skipped') && " +
        "((github.event_name == 'push' && startsWith(github.ref, 'refs/tags/')) || " +
        "(github.event_name == 'workflow_dispatch' && inputs.release_tag != ''))"
    )
  })

  it('locks mirror dependencies and completes local transforms before configuring credentials', () => {
    const workflow = readWorkflow('mirror-to-website.yml')
    const mirror = workflow.jobs.mirror
    const stepNames = mirror.steps?.map(({ name }) => name) ?? []
    const install = findStep(mirror, 'Install manifest dependencies')
    const configureIndex = stepNames.indexOf('Configure AWS credentials')

    expect(workflow.on).toEqual({
      workflow_dispatch: {
        inputs: {
          tag: {
            description: 'Release tag to mirror (e.g. v0.1.2)',
            required: true
          }
        }
      }
    })
    expect(install.run).toBe(
      'npm ci --ignore-scripts --omit=dev --omit=optional --no-audit --no-fund'
    )
    expect(mirror.steps?.filter(({ run }) => run?.includes('npm install'))).toEqual([])
    expect(configureIndex).toBeGreaterThan(stepNames.indexOf('Install manifest dependencies'))
    expect(configureIndex).toBeGreaterThan(
      stepNames.indexOf('Collect historical Windows blockmaps')
    )
    expect(configureIndex).toBeGreaterThan(stepNames.indexOf('Generate version.json'))
    expect(configureIndex).toBeGreaterThan(stepNames.indexOf('Rewrite update feed paths'))
    expect(configureIndex).toBeGreaterThan(
      stepNames.indexOf('Inject release notes into update feeds')
    )
    expect(stepNames.indexOf('Sync installers to versioned path')).toBeGreaterThan(configureIndex)
    expect(stepNames.indexOf('Backfill historical Windows blockmaps')).toBeGreaterThan(
      configureIndex
    )
    expect(stepNames.indexOf('Upload version.json')).toBeGreaterThan(configureIndex)
    expect(stepNames.indexOf('Upload update feed to channel root')).toBeGreaterThan(configureIndex)
    const historical = findStep(mirror, 'Collect historical Windows blockmaps')
    expect(historical.run).toContain('gh api --paginate')
    expect(historical.run).toContain('> "$blockmap_index"')
    expect(historical.run).toContain('done < "$blockmap_index"')
    expect(historical.run).not.toContain('done < <(')
    expect(historical.run).toContain('application/octet-stream')
    expect(historical.run).toContain('historical-blockmaps/$version/$name')
    expect(historical.run).toContain('gzip -t "$target"')
    const backfill = findStep(mirror, 'Backfill historical Windows blockmaps')
    expect(backfill.run).toContain('releases/$version/$(basename "$blockmap")')
  })

  it('pins external actions in every changed release workflow', () => {
    for (const workflowName of ['release.yml', 'mirror-to-website.yml']) {
      const workflow = readWorkflow(workflowName)
      const references = Object.values(workflow.jobs).flatMap((job) =>
        (job.steps ?? []).flatMap(({ uses }) => (uses?.startsWith('./') || !uses ? [] : [uses]))
      )

      expect(references.length).toBeGreaterThan(0)
      expect(references.every((reference) => /@[0-9a-f]{40}$/i.test(reference))).toBe(true)
    }
  })
})

describe('updater certification script', () => {
  it('reads the same pending-install marker the app writes', () => {
    // The drill accepts the marker instead of the driver's `close` event when a hand-over detaches into the
    // installer. A copied file name would silently stop matching and turn a real hand-over into a timeout.
    const script = readFileSync(join(__dirname, 'windows-updater-certification.mjs'), 'utf8')
    const maintenance = readFileSync(
      join(__dirname, '..', 'src', 'main', 'update', 'cache-maintenance.ts'),
      'utf8'
    )
    const marker = /export const INSTALL_MARKER_FILE = '([^']+)'/.exec(maintenance)?.[1]
    expect(marker).toBeTruthy()
    expect(script).toContain(`const INSTALL_MARKER_NAME = '${marker}'`)
  })
})
