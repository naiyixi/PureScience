import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, stat, symlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { expect } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { createProject, receiptText } from './helpers'

// P11-余, on a real window: the three analysis samples run through the app's OWN notebook channel.
//
// The earlier reading (`docs/evidence/2026-12-04-analysis-samples-r2.md`) proved the grading chain, but it
// drove the samples with the environment's own interpreter from a script. The app's notebook never ran
// them, so "a user opens a notebook, binds the sample environment, runs the analysis" had no evidence at
// all. This is that reading:
//
//   1. a real window registers the staged sample environment as a user interpreter, enables it, and binds
//      it to a real session (the same two calls the runtime strip and the pane make);
//   2. each sample's `analysis.py` is executed by the session's python kernel, and the JSON it wrote is
//      read back from disk and compared with the numbers the P11 evidence recorded;
//   3. the descriptive sample is run a second time in the same kernel and the two output files must be
//      byte-identical (the "no random seed, no timestamp" claim, measured on the app's kernel);
//   4. an agent turn then runs the same sample through the notebook MCP tool and attaches its output as an
//      Artifact Version, so the app can be asked to grade that Version — the grade is printed and asserted
//      for internal consistency, never inflated: whatever level the app reports is what goes in the record;
//   5. the session is exported as a full package and read back, so "the case package carries the
//      environment" is measured instead of assumed.
//
// The interpreter is a precondition, not a fixture: a machine without the staged sample environment skips
// with the reason named. Skipping is not passing and the evidence file must say which happened.
test.setTimeout(900_000)

const SAMPLE_PY =
  process.env.PURESCIENCE_E2E_SAMPLE_PY ?? '/tmp/ps-p11/runtime/envs/default-python/bin/python'
const REPO_ROOT = resolve(process.cwd())
const SAMPLES = ['descriptive-stats', 'differential-expression', 'survival-analysis'] as const

const ANALYSIS_PROMPT = 'Run the analysis sample through the notebook.'

type SessionSummary = { id: string; projectId?: string; cwd?: string; title?: string }

type Bridge = {
  api: {
    sessions: {
      loadAll: () => Promise<unknown>
      exportPackage: (request: {
        projectId: string
        sessionId: string
        mode: 'essential' | 'full'
        destinationPath?: string
      }) => Promise<{ ok: true; path: string; bytes: number } | { ok: false; error: string }>
      previewPackage: (request: { packagePath: string }) => Promise<
        | { accepted: false; reason?: string }
        | {
            accepted: true
            described: {
              counts: { messages: number; citations: number; files: number }
              mode: string
              notes: string[]
            }
          }
      >
    }
    runtime: {
      registerInterpreter: (language: 'python', path: string) => Promise<string[]>
      listEnvironments: () => Promise<{
        python: Array<{ envId: string; interpreterPath: string; runnable?: boolean }>
      }>
      setEnvironmentEnabled: (
        language: 'python',
        envId: string,
        enabled: boolean
      ) => Promise<unknown>
    }
    notebook: {
      listRuntimes: (request: {
        projectName?: string
        sessionId: string
        workspaceCwd: string
      }) => Promise<{
        runtimes: Array<{
          language: string
          runtimeId: string
          interpreterPath: string
          runnable?: boolean
        }>
      }>
      bindRuntime: (request: {
        projectName?: string
        sessionId: string
        workspaceCwd: string
        language: 'python'
        runtimeId: string
      }) => Promise<unknown>
      execute: (request: {
        projectName?: string
        sessionId: string
        workspaceCwd: string
        code: string
        language: 'python'
      }) => Promise<{
        status: string
        runId?: string
        text?: { stdout?: string; stderr?: string }
      }>
    }
    artifacts: {
      checkReproduction: (request: {
        projectId: string
        appSessionId: string
        artifactId: string
        versionId: string
        reexecute: boolean
      }) => Promise<{
        grade: { grade: string; reached: string[]; gaps: string[] }
        verdict?: string
        evidenceKind?: string
        counts?: {
          compared: number
          identical: number
          withinTolerance?: number
          mismatched: number
          notCompared?: number
        }
        // The per-file outcomes, printed so the record names the path the replay actually produced instead
        // of leaving "which file was compared" to be inferred from the verdict.
        comparisons?: Array<{ filename: string; path: string; outcome: string; reason?: string }>
        // The grader reads `replay.execution.state` (see shared/reproduction-grade.ts reexecutionOf).
        // Printing `replay.state` — a field that does not exist — is how the `re-execution-failed` gap went
        // unexplainable for a whole round: the log said (none) at every level it checked.
        replay?: {
          state?: string
          refusal?: string
          detail?: string
          execution?: { state?: string; refusal?: string; detail?: string }
        }
        recipe?: { sealed: boolean; unsealedReasons: string[]; caveats?: string[] }
        environmentLock?: { gaps: string[]; environment?: { name?: string } }
      }>
    }
  }
}

const sampleScript = (): string =>
  [
    'import os, runpy, sys',
    `base = ${JSON.stringify('__BASE__')}.replace('__BASE__', os.getcwd())`,
    'os.chdir(base)',
    "sys.argv = ['analysis.py']",
    "runpy.run_path(os.path.join(base, 'analysis.py'), run_name='__main__')"
  ].join('\n')

const cellFor = (cwd: string, name: string): string =>
  sampleScript().replace(
    '__BASE__',
    join(cwd, 'samples', name).replaceAll('\\', '\\\\').replaceAll("'", "\\'")
  )

test('the analysis samples run through the app’s own notebook channel, and the package carries them', async ({
  app
}) => {
  test.skip(!existsSync(SAMPLE_PY), `staged sample environment missing at ${SAMPLE_PY}`)

  // The replay resolves its interpreter from the app's OWN runtime root
  // (`resolveReplayInterpreter` → `runtimeRoot(storageRoot)`), not from the binding below. Binding the kernel
  // to an interpreter outside that root therefore leaves the replay measuring an empty environment: that is
  // where `No module named 'pandas'` came from, while pandas is plainly installed in the env the kernel used.
  // Seed the app's root with the same env so kernel and replay share one interpreter — otherwise this lane
  // can never judge a reproduction grade, only the harness.

  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()

  // Seeded AFTER onboarding: provisioning owns `runtime/envs`, so a link placed before it is simply
  // replaced by the environment it installs — which is what happened on the first attempt.
  // Two roots are in play: the kernel's notebook directory lives under `<storage>/PureScience-DEV`, and the
  // replay resolves its interpreter from the data root it is handed, not from the storage root. Seeding
  // only the storage root left the replay on its own thin env — `No module named 'pandas'` twice over.
  // Both are seeded here so the reading stops depending on which root a code path happens to read.
  const seedSource = dirname(dirname(SAMPLE_PY))
  for (const root of [app.storageRoot, join(app.storageRoot, 'PureScience-DEV')]) {
    const seededEnv = join(root, 'runtime', 'envs', 'default-python')
    await mkdir(dirname(seededEnv), { recursive: true })
    await rm(seededEnv, { recursive: true, force: true })
    await symlink(seedSource, seededEnv, 'dir')
    console.log(`[samples] replay env seeded: ${seededEnv} -> ${seedSource}`)
  }
  const projectId = await createProject(page, 'Analysis samples in the notebook')

  // A session exists only once a turn does, and the runtime has to be bound before the turn that runs the
  // sample. So the first turn is a plain one; the binding and the notebook work happen in that session.
  await page.getByRole('textbox', { name: 'Ask anything' }).fill('Start the analysis workspace.')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText(/^Deterministic reply: /).first()).toBeVisible({ timeout: 120_000 })

  const session = await page.evaluate(async (): Promise<SessionSummary | undefined> => {
    const { api } = globalThis as unknown as Bridge
    const raw = await api.sessions.loadAll()
    const sessions = (
      Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
    ) as SessionSummary[]
    return sessions[sessions.length - 1]
  })
  expect(session?.id).toBeTruthy()
  if (!session?.id) return
  const sessionId = session.id
  // The notebook's own data root is where the observer watches, and it is not the project workspace the
  // session row names. Ask the kernel where it is instead of deriving the path: a probe cell prints its
  // cwd, and the sample is staged there so the run can be seen writing its output.
  const kernelCwd = await page.evaluate(
    async ({ projectName, sessionId: id, cwd }) => {
      const { api } = globalThis as unknown as Bridge
      const probe = await api.notebook.execute({
        projectName,
        sessionId: id,
        workspaceCwd: cwd,
        code: 'import os\nprint(os.getcwd())',
        language: 'python'
      })
      const lines = (probe.text?.stdout ?? '').trim().split('\n')
      return lines[lines.length - 1] ?? ''
    },
    {
      projectName: projectId,
      sessionId,
      cwd: session.cwd ?? join(app.storageRoot, 'analysis-workspace')
    }
  )
  expect(kernelCwd, 'the kernel reported its own cwd').toBeTruthy()
  console.log(`[samples] kernel cwd ${kernelCwd}`)

  // 1. Bind the staged sample environment the way the runtime strip does: register → enable → bind.
  const bound = await page.evaluate(
    async ({ interpreter, projectName, sessionId: id, cwd }) => {
      const { api } = globalThis as unknown as Bridge
      const registered = await api.runtime.registerInterpreter('python', interpreter)
      const environments = await api.runtime.listEnvironments()
      const entry = environments.python.find(
        (candidate) => candidate.interpreterPath === interpreter
      )
      if (!entry) {
        return {
          registered,
          missing: `the sample interpreter was not discovered after registering it (${interpreter})`
        }
      }
      await api.runtime.setEnvironmentEnabled('python', entry.envId, true)
      const listed = await api.notebook.listRuntimes({
        projectName,
        sessionId: id,
        workspaceCwd: cwd
      })
      const runtime = listed.runtimes.find(
        (candidate) => candidate.interpreterPath === interpreter && candidate.runnable !== false
      )
      if (!runtime) {
        return {
          registered,
          missing: 'the enabled sample interpreter did not appear as a bindable notebook runtime'
        }
      }
      await api.notebook.bindRuntime({
        projectName,
        sessionId: id,
        workspaceCwd: cwd,
        language: 'python',
        runtimeId: runtime.runtimeId
      })
      return { registered, runtimeId: runtime.runtimeId, interpreterPath: runtime.interpreterPath }
    },
    { interpreter: SAMPLE_PY, projectName: projectId, sessionId, cwd: kernelCwd }
  )
  test.skip(bound.missing !== undefined, bound.missing ?? 'sample runtime could not be bound')
  console.log(`[samples] bound runtime ${bound.runtimeId} (${bound.interpreterPath})`)

  // 2. Stage the repo's samples inside the session workspace — the kernel's cwd resolution is the app's,
  //    not a path this spec invents per cell.
  for (const name of SAMPLES) {
    await cp(join(REPO_ROOT, 'samples', name), join(kernelCwd, 'samples', name), {
      recursive: true
    })
  }

  const runSample = async (name: string): Promise<string> => {
    const execution = await page.evaluate(
      async ({ projectName, sessionId: id, cwd, code }) => {
        const { api } = globalThis as unknown as Bridge
        return api.notebook.execute({
          projectName,
          sessionId: id,
          workspaceCwd: cwd,
          code,
          language: 'python'
        })
      },
      { projectName: projectId, sessionId, cwd: kernelCwd, code: cellFor(kernelCwd, name) }
    )
    expect(execution.status, `${name}: kernel run status`).toBe('completed')
    return join(kernelCwd, 'samples', name, 'outputs')
  }

  const readJson = async (path: string): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>

  // 3. The three samples, on the app's kernel, compared with the numbers the P11 evidence recorded.
  const descriptiveOut = await runSample('descriptive-stats')
  const descriptive = await readJson(join(descriptiveOut, 'descriptive.json'))
  const setosa = (descriptive.per_group as Record<string, Record<string, Record<string, number>>>)
    .setosa!.petal_length!
  const dataset = descriptive.dataset as { rows: number; groups: Record<string, number> }
  expect(dataset.rows).toBe(150)
  expect(dataset.groups).toEqual({ setosa: 50, versicolor: 50, virginica: 50 })
  expect(setosa.mean).toBeCloseTo(1.462, 3)
  expect(setosa.sd).toBeCloseTo(0.1737, 4)
  expect(setosa.median).toBeCloseTo(1.5, 4)
  console.log(
    `[samples] descriptive: rows=${dataset.rows}, setosa petal mean=${setosa.mean}, ` +
      `sd=${setosa.sd}, n=${setosa.n}`
  )

  const differentialOut = await runSample('differential-expression')
  const differential = await readJson(join(differentialOut, 'differential.json'))
  const significant = differential.significant_at_q_0_05 as number
  const top = (differential.top as Array<{ feature: string; log2_ratio: number }>)[0]!
  expect(significant).toBe(27)
  expect(top.feature).toBe('worst perimeter')
  expect(top.log2_ratio).toBeCloseTo(0.7003, 4)
  console.log(
    `[samples] differential-expression: significant=${significant}/30, top=${top.feature} ` +
      `log2=${top.log2_ratio}`
  )

  const survivalOut = await runSample('survival-analysis')
  const survival = await readJson(join(survivalOut, 'survival.json'))
  const logrank = survival.logrank as { test_statistic: number; p: number }
  const cox = survival.cox as { n: number; c_index: number }
  expect(logrank.test_statistic).toBeCloseTo(10.3267, 4)
  expect(logrank.p).toBeCloseTo(0.00131, 5)
  expect(cox.c_index).toBeCloseTo(0.6371, 4)
  console.log(
    `[samples] survival-analysis: logrank chi2=${logrank.test_statistic}, p=${logrank.p}, ` +
      `cox c-index=${cox.c_index} (n=${cox.n})`
  )

  // 4. The determinism claim, measured on the app's kernel: a second run in the same session must write
  //    the same bytes.
  const firstBytes = await readFile(join(descriptiveOut, 'descriptive.json'))
  await runSample('descriptive-stats')
  const secondBytes = await readFile(join(descriptiveOut, 'descriptive.json'))
  expect(secondBytes.equals(firstBytes)).toBe(true)
  console.log(`[samples] descriptive re-run byte-identical: ${firstBytes.length} bytes`)

  // 5. An agent turn runs the same sample through the notebook MCP tool and attaches the output as an
  //    Artifact Version with its producing run, so the Version carries a recipe the app can grade.
  await page.getByRole('textbox', { name: 'Ask anything' }).fill(ANALYSIS_PROMPT)
  await page.getByRole('button', { name: 'Send message' }).click()
  const reply = page.getByText(/^Analysis sample ready for session /)
  const fixtureFailure = page.getByText(/^E2E fixture failure:/)
  await expect(reply.or(fixtureFailure).first()).toBeVisible({ timeout: 300_000 })
  if (await fixtureFailure.first().isVisible())
    throw new Error(await fixtureFailure.first().innerText())
  const receipt = await receiptText(reply)
  const identity = receipt.match(
    /^Analysis sample ready for session ([^,]+), artifact ([^,]+), version ([^,]+), run (.+)\.$/
  )
  if (!identity) throw new Error(`Invalid analysis sample receipt: ${receipt}`)

  const report = await page.evaluate(
    async (request) => {
      const { api } = globalThis as unknown as Bridge
      return api.artifacts.checkReproduction(request)
    },
    {
      projectId,
      appSessionId: identity[1]!,
      artifactId: identity[2]!,
      versionId: identity[3]!,
      reexecute: true
    }
  )
  // The reading is printed in full: the grade, what stopped it, and — when the app refused to replay —
  // the refusal's own name and sentence. Nothing here is normalised into a pass.
  console.log(
    `[samples] grade=${report.grade.grade} reached=${report.grade.reached.join(',')} ` +
      `gaps=${report.grade.gaps.join(',')} verdict=${report.verdict ?? '(none)'} ` +
      `evidence=${report.evidenceKind ?? '(none)'}`
  )
  if (report.replay) {
    const execution = report.replay.execution
    console.log(
      `[samples] replay execution.state=${execution?.state ?? '(none)'} ` +
        `refusal=${execution?.refusal ?? '(none)'} detail=${execution?.detail ?? '(none)'}`
    )
  }
  // What stopped the recipe from being sealed, and what the exported lock is missing: printed verbatim so
  // the record names the gap instead of asking the reader to infer it from the level.
  console.log(
    `[samples] recipe sealed=${report.recipe?.sealed ?? '(unknown)'} ` +
      `unsealed=${(report.recipe?.unsealedReasons ?? []).join(',') || '(none)'} ` +
      `caveats=${(report.recipe?.caveats ?? []).join(',') || '(none)'}`
  )
  // The regression this spec was written for: the artifact's producer run is only identifiable when the
  // observer recorded the files the cell wrote. A directory-coalesced watcher event used to lose them, and
  // the recipe came back with exactly this reason — so it is asserted instead of only printed.
  expect(report.recipe?.unsealedReasons ?? [], 'the producer run is identifiable').not.toContain(
    'producer-run-unidentified'
  )
  console.log(
    `[samples] lock env=${report.environmentLock?.environment?.name ?? '(none)'} ` +
      `gaps=${(report.environmentLock?.gaps ?? []).join(',') || '(none)'}`
  )
  // The level is asserted, and asserted upward. This reading used to stop at R1 because the replay looked
  // for `descriptive.json` only at the top of its working directory while the sample writes
  // `outputs/descriptive.json` — a "file missing" claim about a file that existed. With that fixed the
  // re-run's output is found and compared, so anything below R2 is a regression, not an acceptable reading.
  if (report.counts) {
    console.log(
      `[samples] counts compared=${report.counts.compared} identical=${report.counts.identical} ` +
        `withinTolerance=${report.counts.withinTolerance ?? 0} mismatched=${report.counts.mismatched} ` +
        `notCompared=${report.counts.notCompared ?? 0}`
    )
  }
  for (const comparison of report.comparisons ?? []) {
    console.log(
      `[samples] compare ${comparison.filename} @ ${comparison.path} -> ${comparison.outcome}` +
        (comparison.reason ? ` (${comparison.reason})` : '')
    )
  }
  expect(
    report.grade.grade,
    `reached ${report.grade.reached.join(',')} gaps=${report.grade.gaps.join(',')}`
  ).toBe('R2')
  expect(report.grade.reached).toEqual(['R0', 'R1', 'R2'])
  expect(report.grade.gaps).toEqual(['no-third-party-attestation'])
  // The compared path is the one the sample actually wrote: a flattened `descriptive.json` would mean the
  // report lost where the file was found (the defect this covers). The replay stages the sample under its
  // own directory, so the honest path is `<sample>/outputs/descriptive.json`.
  const comparedPaths = (report.comparisons ?? []).map((comparison) => comparison.path)
  expect(comparedPaths.some((path) => path.endsWith('/outputs/descriptive.json'))).toBe(true)
  expect(comparedPaths).not.toContain('descriptive.json')

  // 6. The case package: exported by the app, read back by the app, then opened here so "carries the
  //    environment" is a fact about the archive instead of a claim.
  const destination = join(app.storageRoot, 'analysis-sample.science')
  const exported = await page.evaluate(
    async ({ projectId: owner, sessionId: id, destinationPath }) => {
      const { api } = globalThis as unknown as Bridge
      return api.sessions.exportPackage({
        projectId: owner,
        sessionId: id,
        mode: 'full',
        destinationPath
      })
    },
    { projectId, sessionId, destinationPath: destination }
  )
  expect(exported.ok).toBe(true)
  if (!exported.ok) return
  expect(existsSync(destination)).toBe(true)
  expect((await stat(destination)).size).toBe(exported.bytes)
  expect((await readFile(destination)).subarray(0, 2).toString('latin1')).toBe('PK')

  const preview = await page.evaluate(async (packagePath) => {
    const { api } = globalThis as unknown as Bridge
    return api.sessions.previewPackage({ packagePath })
  }, destination)
  expect(preview.accepted).toBe(true)
  if (!preview.accepted) return
  const notes = preview.described.notes
  console.log(
    `[samples] package: ${exported.bytes} bytes, mode=${preview.described.mode}, ` +
      `messages=${preview.described.counts.messages}, files=${preview.described.counts.files}, ` +
      `notes=${notes.join(',') || '(none)'}`
  )
  expect(preview.described.mode).toBe('full')
  expect(preview.described.counts.messages).toBeGreaterThanOrEqual(2)
  // One file is the artifact version this turn attached. The sample outputs the kernel wrote are workspace
  // files, not project files, so they are not expected in the archive — three was my wrong guess, and the
  // package was right.
  expect(preview.described.counts.files).toBeGreaterThanOrEqual(1)
  // "Carries the environment" is measured rather than assumed. Until 2026-12-08 the exporter had no
  // producer for the lock, so every full package said `environment-lock-unavailable`; the port now reads
  // the session's own lock off its most recent artifact Version. A session that ran an artifact with a
  // captured environment must therefore carry it — the archive entry itself is the assertion.
  const environmentCarried = !notes.includes('environment-lock-unavailable')
  console.log(`[samples] package carries environment.json: ${environmentCarried}`)
  expect(notes).not.toContain('environment-lock-unavailable')
  expect(environmentCarried).toBe(true)
  // The archive's own central directory: the entry name is written there verbatim, so this reads the file
  // that was actually written rather than the note that described it.
  const archiveBytes = await readFile(destination)
  expect(archiveBytes.includes(Buffer.from('environment.json'))).toBe(true)
})
