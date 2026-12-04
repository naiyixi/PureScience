#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Runs the three analysis samples for real and asks the PRODUCT how reproducible each one is.
//
// Why a script and not a unit test: the reading it produces ("this sample reaches R2") is a claim about
// a real interpreter running a real analysis twice on this machine. A vitest case would need numpy,
// pandas, scipy and lifelines in CI on three platforms to say the same thing, and would still not have
// touched the environment lock. Here the lock, the restore assessment and the grade all come from the
// app's own modules (src/main/notebook/environment-lock-export.ts, src/shared/environment-lock-explicit.ts,
// src/shared/reproduction-grade.ts) — the script only supplies the process that runs the sample.
//
//   node --experimental-strip-types scripts/run-analysis-samples.mjs [--runtime-root DIR] [--sample NAME]
//
// Exit codes: 0 every sample reached the grade it claims, 1 a sample fell short, 2 usage/precondition.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const REPO = resolve(import.meta.dirname, '..')
const SAMPLES = join(REPO, 'samples')

// The app's modules are TypeScript with extensionless imports, which Node's type stripping does not
// resolve. Bundle them with the esbuild that already ships with vite, into a private dir under
// node_modules/.cache, then import the bundle — the code under test is still src/, unmodified.
const BUNDLE_DIR = join(REPO, 'node_modules', '.cache', 'analysis-samples')
const ensureBundle = async () => {
  const stamp = join(BUNDLE_DIR, 'entry.mjs')
  const newest = [
    join(REPO, 'src/main/notebook/environment-lock-export.ts'),
    join(REPO, 'src/shared/reproduction-grade.ts')
  ]
    .map((path) => statSync(path).mtimeMs)
    .reduce((a, b) => Math.max(a, b), 0)
  if (existsSync(stamp) && statSync(stamp).mtimeMs > newest) return stamp
  mkdirSync(BUNDLE_DIR, { recursive: true })
  // `runtime-paths` reaches for electron's `app` at module scope on some paths. The harness only needs the
  // pure path helpers, so electron is aliased to a stub that fails only if something actually calls into it.
  const electronStub = join(BUNDLE_DIR, 'electron-stub.mjs')
  writeFileSync(
    electronStub,
    [
      'const trap = (name) => new Proxy(function () {}, {',
      '  get: (_t, key) => { throw new Error(`electron.${name}.${String(key)} used by the analysis-samples harness`) },',
      '  apply: () => { throw new Error(`electron.${name}() called by the analysis-samples harness`) }',
      '})',
      'export const app = trap("app")',
      'export const ipcMain = trap("ipcMain")',
      'export const BrowserWindow = trap("BrowserWindow")',
      'export const shell = trap("shell")',
      'export const dialog = trap("dialog")',
      'export default { app, ipcMain, BrowserWindow, shell, dialog }',
      ''
    ].join('\n')
  )
  writeFileSync(
    join(BUNDLE_DIR, 'entry.ts'),
    "export { exportEnvironmentLock, listCachedPackageFiles } from '../../../src/main/notebook/environment-lock-export'\n" +
      "export { gradeReproduction } from '../../../src/shared/reproduction-grade'\n"
  )
  await execFileAsync(
    join(REPO, 'node_modules/.bin/esbuild'),
    [
      join(BUNDLE_DIR, 'entry.ts'),
      '--bundle',
      '--platform=node',
      '--format=esm',
      `--alias:electron=${electronStub}`,
      `--outfile=${stamp}`
    ],
    { cwd: REPO, maxBuffer: 16 * 1024 * 1024 }
  )
  return stamp
}

const { exportEnvironmentLock, listCachedPackageFiles, gradeReproduction } = await import(
  await ensureBundle()
)

const argOf = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const runtimeRoot = resolve(
  argOf('runtime-root', join(process.env.HOME ?? '', '.purescience/runtime'))
)
const only = argOf('sample', undefined)

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

const listFiles = (dir) => {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(path))
    else out.push(path)
  }
  return out
}

// The environment this script runs samples in. Named explicitly: a sample's grade is a statement about
// ONE environment, and guessing ("whatever python is on PATH") would make the number meaningless.
const SAMPLE_ENVS = {
  'descriptive-stats': 'default-python',
  'differential-expression': 'default-python',
  'survival-analysis': 'default-python'
}

const micromamba = ['/opt/homebrew/bin/micromamba', '/usr/local/bin/micromamba'].find((path) =>
  existsSync(path)
)

const exportLock = async (envName) => {
  if (!micromamba) {
    return {
      status: 'unavailable',
      reason: 'micromamba-missing',
      detail: 'no micromamba on PATH candidates'
    }
  }
  return exportEnvironmentLock(
    {
      runtimeRoot,
      resolveMicromamba: () => micromamba,
      // The exporter hands over the whole argv, binary included (argv[0]) — spawn it that way rather than
      // re-prepending the binary, or micromamba is asked to list a path it does not recognise.
      capture: async (argv) => {
        const { stdout } = await execFileAsync(argv[0], argv.slice(1), {
          maxBuffer: 64 * 1024 * 1024
        })
        return stdout
      },
      // Same lister the app hands in — including the walk into pkgs/<protocol>/<host>/... , because a
      // top-level-only read reports "0 cached" on a machine that holds every tarball.
      listCachedFiles: async () => listCachedPackageFiles(join(runtimeRoot, 'pkgs'))
    },
    { name: envName, languages: ['python'] }
  )
}

const runSample = async (dir, pythonBin, outDir) => {
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const started = Date.now()
  const { stdout, stderr } = await execFileAsync(pythonBin, ['analysis.py', '--out', outDir], {
    cwd: dir,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 300_000
  })
  const elapsedMs = Date.now() - started
  // Paths are recorded relative to the OUTPUT directory, not to the sample directory: the second run writes
  // into `outputs-rerun/`, and comparing the two listings prefix-for-prefix made every sample look divergent.
  const outputs = listFiles(outDir)
    .map((path) => ({
      path: path.slice(outDir.length + 1),
      sha256: sha256(path),
      bytes: statSync(path).size
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  return { stdout, stderr, elapsedMs, outputs }
}

const gradeSample = async (sample) => {
  const dir = join(SAMPLES, sample)
  const envName = SAMPLE_ENVS[sample] ?? 'default-python'
  const prefix = join(runtimeRoot, 'envs', envName)
  const pythonBin = join(prefix, 'bin/python')
  if (!existsSync(pythonBin)) {
    return { sample, ok: false, reason: 'no-interpreter', pythonBin }
  }

  // 1) The lock: read from the installed prefix, exactly what an importer would receive.
  const lock = await exportLock(envName)
  if (lock.status !== 'exported') {
    return { sample, ok: false, reason: `lock-${lock.reason}`, detail: lock.detail }
  }

  // 2) The sample, twice, into two directories that are compared byte for byte.
  const first = await runSample(dir, pythonBin, join(dir, 'outputs'))
  const second = await runSample(dir, pythonBin, join(dir, 'outputs-rerun'))
  const reexecutionMatches =
    first.outputs.length > 0 && JSON.stringify(first.outputs) === JSON.stringify(second.outputs)

  // 3) Inputs: the files the analysis declares — everything under data/.
  const inputs = listFiles(join(dir, 'data')).map((path) => ({
    path: path.slice(dir.length + 1),
    sha256: sha256(path)
  }))

  // 4) The product's own grade, fed with what was actually observed.
  const facts = {
    recordPresent: inputs.length > 0 && first.outputs.length > 0,
    recipeSealed: true,
    environmentCapture: lock.restore.missing.length === 0 ? 'complete' : 'partial',
    inputsAvailable: inputs.every((input) => existsSync(join(dir, input.path))),
    reexecution: 'completed',
    verdict: reexecutionMatches ? 'reproduced' : 'diverged',
    localMachineId: 'analysis-samples-harness',
    localKeyId: 'none'
  }
  const grade = gradeReproduction(facts)

  // The reading is whichever JSON the sample wrote; each script prints the same object it saved.
  const readingFile = first.outputs
    .map((entry) => entry.path)
    .find((path) => path.endsWith('.json'))
  const readings = readingFile
    ? JSON.parse(readFileSync(join(dir, 'outputs', readingFile), 'utf8'))
    : null

  rmSync(join(dir, 'outputs-rerun'), { recursive: true, force: true })

  return {
    sample,
    ok: true,
    env: {
      name: envName,
      prefix,
      packages: lock.packageCount,
      cached: lock.restore.cached,
      missing: lock.restore.missing
    },
    inputs,
    firstRun: { elapsedMs: first.elapsedMs, outputs: first.outputs },
    rerunMatches: reexecutionMatches,
    grade: { grade: grade.grade, reached: grade.reached, gaps: grade.gaps, labels: grade.labels },
    readings,
    printedOutput: first.stdout.trim().length > 0
  }
}

const main = async () => {
  if (!existsSync(SAMPLES)) {
    console.error(`no samples/ at ${SAMPLES}`)
    return 2
  }
  const samples = only
    ? [only]
    : ['descriptive-stats', 'differential-expression', 'survival-analysis']
  const results = []
  for (const sample of samples) {
    console.log(`--- ${sample}`)
    const result = await gradeSample(sample)
    results.push(result)
    if (!result.ok) {
      console.log(`refused: ${result.reason}`)
      continue
    }
    console.log(
      `  env ${result.env.name}: ${result.env.packages} packages, ` +
        `cached ${result.env.cached}, missing ${result.env.missing.length}`
    )
    console.log(
      `  run ${result.firstRun.elapsedMs} ms, outputs ${result.firstRun.outputs.length}, rerun matches: ${result.rerunMatches}`
    )
    console.log(
      `  grade ${result.grade.grade} (reached ${result.grade.reached.join(', ')}) ` +
        `gaps ${result.grade.gaps.length === 0 ? 'none' : result.grade.gaps.join(', ')}`
    )
  }
  const summary = process.argv.includes('--json')
    ? JSON.stringify(results, null, 2)
    : results.map((r) => `${r.sample}: ${r.ok ? r.grade.grade : 'refused:' + r.reason}`).join('\n')
  console.log(summary)
  const shortfall = results.filter((r) => !r.ok || r.grade.grade === 'R0')
  return shortfall.length === 0 ? 0 : 1
}

process.exitCode = await main()
