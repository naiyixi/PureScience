// Which card is which, when the label alone cannot say.
//
// Discovery labels a conda-style interpreter by the env NAME alone (`conda: default-python`), and that name
// is only unique inside one installation. A machine with more than one conda root — the common case once an
// app copy is installed twice, or when a user keeps both miniconda3 and anaconda3 envs — really does hold
// several environments called `default-python`, all runnable, all legitimately listed. The list is right and
// must not be collapsed: they are different interpreters, in different prefixes, with different packages.
// What is wrong is the TITLE: it answers "which one?" with the same words three times, so the user picks a
// card by the truncated path underneath it.
//
// So: a label that is already unique is returned untouched (no churn for the ordinary machine), and only
// the colliding ones gain the installation they belong to. The owner is the segment the user names the thing
// by — `PureScience` for `<user>/PureScience/runtime/envs/default-python`, `miniconda3` for
// `/opt/miniconda3/envs/research` — and the full root is used instead when short names would still collide,
// so the title is never ambiguous even in that corner.

export type IdentifiedInterpreter = {
  readonly envId: string
  readonly label: string
  readonly interpreterPath: string
}

// Unix keeps the interpreter in `<prefix>/bin/`, Windows in the prefix itself — and R ships as `R`/`Rscript`
// beside python. Only a recognised interpreter file is stripped, so a path handed in for another reason
// keeps its own tail.
const INTERPRETER_FILE = /[/\\](python[\d.]*w?|R|Rscript)(\.exe)?$/i
const BIN_DIR = /[/\\]bin$/i
const ENV_DIR_TAIL = /[/\\]envs[/\\][^/\\]+$/

const segments = (path: string): string[] => path.split(/[/\\]+/).filter((part) => part.length > 0)

const basename = (path: string): string => {
  const parts = segments(path)
  return parts.length > 0 ? parts[parts.length - 1] : path
}

const dirname = (path: string): string => {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : path
}

// `<prefix>/bin/python3.12` or `<prefix>\python.exe` → `<prefix>`; a path that does not end in a known
// interpreter file is left alone.
const prefixOf = (interpreterPath: string): string => {
  const withoutFile = interpreterPath.replace(INTERPRETER_FILE, '')
  // Only strip `/bin` when the interpreter tail was actually removed, so an unrelated path stays intact.
  return withoutFile === interpreterPath ? interpreterPath : withoutFile.replace(BIN_DIR, '')
}

/**
 * The installation that owns this interpreter's env prefix — everything before `/envs/<name>`.
 * Undefined when the path does not sit in an `envs/` directory (a system interpreter has no owner to name).
 */
export const envRootOf = (interpreterPath: string): string | undefined => {
  const prefix = prefixOf(interpreterPath)
  if (!ENV_DIR_TAIL.test(prefix)) return undefined
  return prefix.replace(ENV_DIR_TAIL, '')
}

/**
 * The short name a user would use for that root: the app-data folder for `<…>/<App>/runtime`, the conda
 * root's own directory name for `<conda root>/envs/<name>`.
 */
export const envOwnerOf = (interpreterPath: string): string | undefined => {
  const root = envRootOf(interpreterPath)
  if (root === undefined) return undefined
  const last = basename(root)
  // The app's runtime root is `<data folder>/runtime`; the folder name is what tells two copies apart.
  return last === 'runtime' ? basename(dirname(root)) : last
}

/**
 * Visible title per env id. Unique labels pass through unchanged; every member of a colliding group is
 * qualified with its owner, and with the full root if short names would still be ambiguous.
 */
export const disambiguatedTitles = (
  envs: readonly IdentifiedInterpreter[]
): Map<string, string> => {
  const byLabel = new Map<string, IdentifiedInterpreter[]>()
  for (const env of envs) {
    const group = byLabel.get(env.label)
    if (group === undefined) byLabel.set(env.label, [env])
    else group.push(env)
  }

  const titles = new Map<string, string>()
  for (const [label, group] of byLabel) {
    if (group.length === 1) {
      titles.set(group[0].envId, label)
      continue
    }
    const qualified = group.map((env) => {
      const owner = envOwnerOf(env.interpreterPath)
      return { env, title: owner === undefined ? label : `${label} · ${owner}` }
    })
    const shortNamesCollide =
      new Set(qualified.map((entry) => entry.title)).size !== qualified.length
    for (const { env, title } of qualified) {
      const root = envRootOf(env.interpreterPath)
      titles.set(env.envId, !shortNamesCollide || root === undefined ? title : `${label} · ${root}`)
    }
  }
  return titles
}
