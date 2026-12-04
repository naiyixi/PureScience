/**
 * The rebuildable half of an environment lock.
 *
 * A `.lock.json` built by `buildEnvironmentLock` *describes* an environment: names and versions. That is
 * what a reader wants to see and it is not what a machine can install from — a name plus a version can
 * resolve to different bytes tomorrow, and on a machine with no network it resolves to nothing at all.
 *
 * An `@EXPLICIT` lock is the opposite: one line per package, `<url>#<md5>`, every byte named. micromamba
 * installs it without solving anything. `micromamba list --explicit --md5` prints exactly that for a live
 * environment, which is why the app can export one from what it already has installed.
 *
 * The two formats are kept apart on purpose. The descriptive one travels inside a record; the explicit one
 * is the thing a second machine restores from. Both are exported, and neither is passed off as the other.
 */

export type ExplicitLockEntry = {
  /** Where the tarball came from. Carried verbatim so a restore fetches the same artifact. */
  url: string
  /** The tarball's file name — the key the shared package cache stores it under. */
  file: string
  /** Lowercase 32-hex MD5 of the tarball, as the lock line's `#` suffix states it. */
  md5: string
}

export type ExplicitLockParse =
  | { ok: true; entries: ExplicitLockEntry[] }
  | { ok: false; problem: 'empty' | 'malformed'; detail: string }

const MD5 = /^[0-9a-f]{32}$/iu

/**
 * Reads `@EXPLICIT` lines. Malformed input is refused whole rather than partially: an entry whose checksum
 * cannot be read is an entry whose bytes cannot be verified, and "we used it anyway" is the one degradation
 * a lock exists to prevent. Comment lines and the `@EXPLICIT` marker itself are ignored; anything else that
 * is not a URL with an md5 is a refusal that names the line.
 */
export const parseExplicitLock = (text: string): ExplicitLockParse => {
  const entries: ExplicitLockEntry[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line === '@EXPLICIT') continue
    if (!/^https?:\/\//iu.test(line)) {
      return { ok: false, problem: 'malformed', detail: `not a package URL: ${line.slice(0, 120)}` }
    }
    const hashAt = line.lastIndexOf('#')
    const url = hashAt < 0 ? line : line.slice(0, hashAt)
    const md5 = hashAt < 0 ? '' : line.slice(hashAt + 1)
    if (!MD5.test(md5)) {
      return {
        ok: false,
        problem: 'malformed',
        detail: `no 32-hex md5 on this line: ${line.slice(0, 120)}`
      }
    }
    const file = url.slice(url.lastIndexOf('/') + 1)
    if (file === '' || file.includes('?')) {
      return { ok: false, problem: 'malformed', detail: `no file name in: ${url}` }
    }
    entries.push({ url, file, md5: md5.toLowerCase() })
  }
  if (entries.length === 0) {
    return { ok: false, problem: 'empty', detail: 'the lock has no package lines' }
  }
  return { ok: true, entries }
}

export type ExplicitLockRestore = {
  /** How many packages the lock names. */
  total: number
  /** How many of those tarballs this machine already has in its package cache. */
  cached: number
  /**
   * Names of tarballs that are not in the cache. With no network these are precisely what makes the
   * restore impossible, so they are listed rather than counted.
   */
  missing: string[]
  /** True only when every tarball is already here — the one case that needs no network. */
  offlineRestorable: boolean
}

/**
 * Answers "can this machine rebuild that environment without downloading anything".
 *
 * A cached tarball is not re-hashed here: the importer verifies its md5 before seeding, and doing it twice
 * would mean two answers that can disagree. What this reports is presence, and it says presence.
 */
export const assessExplicitLockRestore = (
  entries: readonly ExplicitLockEntry[],
  cachedFiles: ReadonlySet<string>
): ExplicitLockRestore => {
  const missing = entries.filter((entry) => !cachedFiles.has(entry.file)).map((entry) => entry.file)
  return {
    total: entries.length,
    cached: entries.length - missing.length,
    missing,
    offlineRestorable: entries.length > 0 && missing.length === 0
  }
}
