/**
 * Environment lock: the part of a sealed recipe that a *different* machine needs in order to rebuild the
 * environment the numbers came from.
 *
 * Three rules decide everything here:
 *
 * 1. **A lock is a claim about an environment, not a proof of one.** It says "this is what was installed
 *    when the numbers were produced". It cannot say the same packages will install today, so every
 *    restore path has to treat it as an input to a check, never as the check itself.
 * 2. **Incomplete is a state, not a rounding error.** The inventory may have been captured from a cache,
 *    or with an unknown version for some packages, or not at all. Each of those becomes a named gap
 *    instead of being dropped, because "we exported a lock" and "you can restore from it" are different
 *    sentences and only the first one is cheap to say.
 * 3. **Compatibility is judged against a host, explicitly.** Platform, kernel kind and the runtime version
 *    are compared only when both sides recorded them. A missing side is `unknown`, which never counts as a
 *    match — silence is not agreement.
 */
import type { ReproductionAnchor, SealedReproducibilityRecipe } from './reproducibility'

export const ENVIRONMENT_LOCK_SCHEMA_VERSION = 1

/** Why a lock cannot be called complete. Every code is a fact about the capture, not a judgement. */
export type EnvironmentLockGap =
  | 'environment-missing'
  | 'capture-incomplete'
  | 'runtime-version-missing'
  | 'platform-missing'
  | 'architecture-missing'
  | 'no-packages-recorded'
  | 'package-version-missing'

export type EnvironmentLock = {
  schemaVersion: typeof ENVIRONMENT_LOCK_SCHEMA_VERSION
  /** When the lock was written — the capture time of the inventory it carries. */
  createdAt: string
  environment: {
    name: string
    kernelKind: string
    runtimeSource: string
    runtimeVersion?: string
    platform?: string
    architecture?: string
  }
  /** Sorted by name so the same environment serializes to the same bytes. */
  packages: Array<{ name: string; version: string }>
  capture: { status: string; warnings: string[] }
  /**
   * Everything the lock itself is missing. A lock with an empty `gaps` array is complete; any other lock
   * is still exportable, and the gaps travel with it.
   */
  gaps: EnvironmentLockGap[]
  // Carried from the sealed recipe (PB-6): container image digest when one was recorded, otherwise the
  // explicit same-interpreter-same-dependencies note. Absent on locks built before this field existed.
  reproduction?: ReproductionAnchor
}

const PLATFORM_ALIASES: Record<string, string> = {
  darwin: 'macos',
  macos: 'macos',
  win32: 'windows',
  windows: 'windows',
  linux: 'linux'
}

const normalizePlatform = (value: string): string => {
  const key = value.trim().toLowerCase()
  return PLATFORM_ALIASES[key] ?? key
}

const byName = (a: { name: string }, b: { name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0

/**
 * Builds the lock from a sealed recipe's environment section. A recipe without an environment captured
 * still gets a lock — an empty one that says so — because "no lock" and "a lock that says nothing was
 * captured" are read very differently by whoever receives the record.
 */
export const buildEnvironmentLock = (
  recipe: Pick<SealedReproducibilityRecipe, 'environment' | 'reproduction'>,
  createdAt: string
): EnvironmentLock => {
  const environment = recipe.environment
  if (!environment) {
    return {
      schemaVersion: ENVIRONMENT_LOCK_SCHEMA_VERSION,
      createdAt,
      ...(recipe.reproduction === undefined ? {} : { reproduction: recipe.reproduction }),
      environment: { name: '', kernelKind: '', runtimeSource: '' },
      packages: [],
      capture: { status: 'not-captured', warnings: [] },
      gaps: ['environment-missing']
    }
  }

  const gaps: EnvironmentLockGap[] = []
  if (environment.captureStatus !== 'complete') gaps.push('capture-incomplete')
  if (!environment.runtimeVersion) gaps.push('runtime-version-missing')
  if (!environment.platform) gaps.push('platform-missing')
  if (!environment.architecture) gaps.push('architecture-missing')

  // A package whose version is unknown cannot be installed by version, so the lock records only the ones
  // that can be — and says how many it dropped through the gap below rather than silently shrinking.
  //
  // What counts as a package, though, is not "everything the capture saw": a kernel also reports the
  // MODULES it has loaded (`python-kernel-modules` / `r-session-info`). A module is not an installable
  // unit — it has no version, nobody installed it by name, and no lock can rebuild it. Counting those as
  // "packages with unknown versions" made every session that imported anything end up with
  // `package-version-missing`, which capped the reproduction grade at R0 no matter how good the capture
  // was (measured on the three analysis samples, 2026-12-08). An entry is an installable candidate when it
  // carries a version, or when an installed-inventory scan — not the kernel's module list — reported it.
  const inventoryScanSources: ReadonlySet<string> = new Set([
    'python-importlib-metadata',
    'r-installed-packages'
  ])
  const fromInventoryScan = (entry: (typeof environment.packages)[number]): boolean =>
    (entry.evidenceSources ?? []).some((source) => inventoryScanSources.has(source))
  // Records written before the evidence sources were carried through have no field at all. Absent means
  // "we cannot tell", not "it came from the kernel" — those keep their gap, so the older a record is the
  // more conservative it reads.
  const knowsItsEvidence = (entry: (typeof environment.packages)[number]): boolean =>
    (entry.evidenceSources ?? []).length > 0
  const installable = environment.packages.filter(
    (entry) => Boolean(entry.version) || !knowsItsEvidence(entry) || fromInventoryScan(entry)
  )
  const packages = installable
    .filter((entry): entry is { name: string; version: string; versionStatus: string } =>
      Boolean(entry.version)
    )
    .map((entry) => ({ name: entry.name, version: entry.version }))
    .sort(byName)

  if (packages.length === 0) gaps.push('no-packages-recorded')
  else if (packages.length < installable.length) gaps.push('package-version-missing')

  return {
    schemaVersion: ENVIRONMENT_LOCK_SCHEMA_VERSION,
    createdAt,
    ...(recipe.reproduction === undefined ? {} : { reproduction: recipe.reproduction }),
    environment: {
      name: environment.name,
      kernelKind: environment.kernelKind,
      runtimeSource: environment.runtimeSource,
      ...(environment.runtimeVersion ? { runtimeVersion: environment.runtimeVersion } : {}),
      ...(environment.platform ? { platform: environment.platform } : {}),
      ...(environment.architecture ? { architecture: environment.architecture } : {})
    },
    packages,
    capture: { status: environment.captureStatus, warnings: [...environment.warnings] },
    gaps
  }
}

export type EnvironmentLockIncompatibility =
  'platform-unknown' | 'platform-mismatch' | 'kernel-mismatch' | 'runtime-version-mismatch'

export type EnvironmentLockRestorability =
  | { restorable: true }
  | {
      restorable: false
      /** What this lock cannot promise on its own. Empty means the lock is complete. */
      gaps: EnvironmentLockGap[]
      /** What the *host* cannot satisfy. Empty means the lock and this machine agree. */
      incompatibilities: EnvironmentLockIncompatibility[]
    }

/**
 * Answers "can this machine restore from this lock" — the only question the lock exists to answer.
 *
 * `restorable` is true only when the lock is complete *and* the recorded host facts agree. Anything
 * unknown counts against it: an unrecorded platform cannot be assumed to be this one.
 */
export const assessLockRestorability = (
  lock: EnvironmentLock,
  host: { platform?: string; kernelKind?: string; runtimeVersion?: string }
): EnvironmentLockRestorability => {
  const incompatibilities: EnvironmentLockIncompatibility[] = []

  if (!lock.environment.platform || !host.platform) incompatibilities.push('platform-unknown')
  else if (normalizePlatform(lock.environment.platform) !== normalizePlatform(host.platform))
    incompatibilities.push('platform-mismatch')

  if (host.kernelKind && lock.environment.kernelKind !== host.kernelKind)
    incompatibilities.push('kernel-mismatch')

  if (
    host.runtimeVersion &&
    lock.environment.runtimeVersion &&
    host.runtimeVersion !== lock.environment.runtimeVersion
  )
    incompatibilities.push('runtime-version-mismatch')

  if (lock.gaps.length === 0 && incompatibilities.length === 0) return { restorable: true }
  return { restorable: false, gaps: [...lock.gaps], incompatibilities }
}

/**
 * Deterministic JSON: same lock → same bytes. Keys are written in a fixed order and packages are already
 * sorted, so an exported lock can be compared byte for byte by whoever receives it.
 */
export const serializeEnvironmentLock = (lock: EnvironmentLock): string => {
  const payload = {
    schemaVersion: lock.schemaVersion,
    createdAt: lock.createdAt,
    environment: {
      name: lock.environment.name,
      kernelKind: lock.environment.kernelKind,
      runtimeSource: lock.environment.runtimeSource,
      ...(lock.environment.runtimeVersion
        ? { runtimeVersion: lock.environment.runtimeVersion }
        : {}),
      ...(lock.environment.platform ? { platform: lock.environment.platform } : {}),
      ...(lock.environment.architecture ? { architecture: lock.environment.architecture } : {})
    },
    packages: lock.packages.map((entry) => ({ name: entry.name, version: entry.version })),
    capture: { status: lock.capture.status, warnings: [...lock.capture.warnings] },
    gaps: [...lock.gaps]
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

/** `<artifact>-<environment>.lock.json` — the file name a receiver can read without opening it. */
export const environmentLockFilename = (
  artifactFilename: string,
  environmentName: string
): string => {
  const base = artifactFilename.replace(/\.[^./\\]+$/u, '') || 'artifact'
  const env = environmentName.trim().replace(/[^A-Za-z0-9._-]+/gu, '-') || 'environment'
  return `${base}-${env}.lock.json`
}
