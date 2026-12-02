// Seeds the ISOLATED instance with the curated python pack so an e2e lane can run a real kernel with
// no downloads and without touching this machine's own runtime.
//
// This is the three-step recipe IC15 (kernel-controls.spec.ts) proved: hard-link the pack's archive
// files into the instance's micromamba cache, then run `micromamba create --offline` from the pack's
// own @EXPLICIT lock into the instance's `envs/default-python`, then write the readiness marker the
// app's gate reads. Extracted here verbatim when the figure lane (#80) needed the same steps — two
// copies of a path layout is how a lane keeps passing after the layout moved.
import { execFileSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The developer/runner machine's real runtime tree — read-only for these lanes. */
export const REAL_RUNTIME_ROOT = join(homedir(), '.purescience', 'runtime')

/** The app's own subdir mapping (Windows has no lane here; see the caller's skip). */
export const PACK_SUBDIR = process.platform === 'darwin' ? 'osx-arm64' : 'linux-64'
export const PACK_DIR = join(REAL_RUNTIME_ROOT, 'packs', '1', PACK_SUBDIR, 'python-3.12')
export const PACK_LOCK = join(PACK_DIR, 'python-3.12.lock')
export const MANAGED_ENV = 'default-python'

/** Where a launched instance keeps its data (the app derives its runtime root from this). */
export const instanceDataRoot = (storageRoot: string): string =>
  join(storageRoot, 'PureScience-DEV')

export const micromambaBin = (): string =>
  join(REAL_RUNTIME_ROOT, 'micromamba', 'bin', 'micromamba')

/** The one environment value a seeded lane must scope to itself (the app's provisioner reads it). */
export const micromambaSeedEnv = (): Record<string, string> => ({
  PURESCIENCE_MICROMAMBA_BIN: micromambaBin()
})

/** True when this machine carries the curated pack at all (otherwise the lane has nothing to seed). */
export const hasCuratedPack = (): boolean => existsSync(PACK_LOCK)

/**
 * Hard-links every archive the lock names from the machine's pack into the instance's cache. Returns
 * how many were linked — a zero here means the lock and the pack disagree, which the caller logs.
 */
export const seedInstanceCache = (storageRoot: string, lockText: string): number => {
  const cache = join(instanceDataRoot(storageRoot), 'runtime', 'pkgs')
  mkdirSync(cache, { recursive: true })
  let seeded = 0
  for (const raw of lockText.split('\n')) {
    const line = raw.trim()
    if (!/^https?:\/\//.test(line)) continue
    const url = line.split('#')[0]
    const file = url.slice(url.lastIndexOf('/') + 1)
    linkSync(join(PACK_DIR, file), join(cache, file))
    seeded += 1
  }
  return seeded
}

/** Builds `envs/default-python` offline from the pack and writes the readiness marker. */
export const createManagedEnv = (storageRoot: string, lockPath: string): string => {
  const runtimeRoot = join(instanceDataRoot(storageRoot), 'runtime')
  const prefix = join(runtimeRoot, 'envs', MANAGED_ENV)
  execFileSync(
    micromambaBin(),
    [
      'create',
      '--yes',
      '--offline',
      '--no-rc',
      '-r',
      runtimeRoot,
      '-p',
      prefix,
      '--file',
      lockPath
    ],
    { stdio: 'pipe' }
  )
  writeFileSync(
    join(runtimeRoot, '.env-ready'),
    JSON.stringify({ defaultEnvVersion: 1, preparedAt: new Date().toISOString() })
  )
  return prefix
}
