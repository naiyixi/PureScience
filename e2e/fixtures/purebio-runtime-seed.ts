import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

// PureBio-agent is a downloadable runtime (Settings → Agent → "Download runtime"): the app no longer
// carries an in-process copy to fall back on. Certification specs that exercise built-in turns therefore
// start from the state a reader is in after pressing that key: the bundle produced by
// `npm run build:purebio-runtime` (run as part of `build:e2e`) staged under the launch's data root with
// an `installed.json` marker pinning version + sha256 + bytes, exactly as the installer would leave it.
//
// A spec that needs the not-installed state opts out with PURESCIENCE_E2E_NO_PUREBIO_RUNTIME=1
// (see purebio-runtime-download-ui.spec.ts).

export const PUREBIO_RUNTIME_SEED_SKIP_ENV = 'PURESCIENCE_E2E_NO_PUREBIO_RUNTIME'

const BUNDLE_DIR = resolve(process.cwd(), 'out', 'purebio-agent')
const ENTRY_NAME = 'purebio-agent.cjs'
const PUBLISHED_SOURCE = 'https://purescience.work/download/purebio-agent'

type BundleManifest = {
  version?: unknown
  sha256?: unknown
  bytes?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Seeds `<storageRoot>/<data folder>/runtime/purebio/` the way installPureBioRuntime leaves it. Returns the
// installed directory, or undefined when the spec opted out.
export const seedPureBioRuntime = async (
  storageRoot: string,
  packaged: boolean
): Promise<string | undefined> => {
  if (process.env[PUREBIO_RUNTIME_SEED_SKIP_ENV] === '1') return undefined

  let manifestText: string
  try {
    manifestText = await readFile(join(BUNDLE_DIR, 'manifest.json'), 'utf8')
  } catch {
    throw new Error(
      `The PureBio-agent runtime bundle is missing at ${BUNDLE_DIR} — run \`npm run build:purebio-runtime\` (build:e2e does it) before launching the E2E app.`
    )
  }
  const parsed: unknown = JSON.parse(manifestText)
  if (
    !isRecord(parsed) ||
    typeof parsed.version !== 'string' ||
    typeof parsed.sha256 !== 'string' ||
    typeof parsed.bytes !== 'number'
  ) {
    throw new Error(`The PureBio-agent bundle manifest at ${BUNDLE_DIR} is malformed.`)
  }
  const manifest = parsed as BundleManifest & { version: string; sha256: string; bytes: number }
  const entry = await readFile(join(BUNDLE_DIR, ENTRY_NAME))
  const actualSha256 = createHash('sha256').update(entry).digest('hex')
  if (entry.length !== manifest.bytes || actualSha256 !== manifest.sha256) {
    throw new Error(
      `The PureBio-agent bundle at ${BUNDLE_DIR} does not match its manifest — rebuild it with \`npm run build:purebio-runtime\`.`
    )
  }

  const dataFolder = packaged ? 'PureScience' : 'PureScience-DEV'
  const installDir = join(storageRoot, dataFolder, 'runtime', 'purebio')
  const versionDir = join(installDir, manifest.version)
  await mkdir(versionDir, { recursive: true })
  await writeFile(join(versionDir, ENTRY_NAME), entry)
  await writeFile(join(versionDir, 'manifest.json'), manifestText, 'utf8')
  await writeFile(
    join(installDir, 'installed.json'),
    `${JSON.stringify(
      {
        schema: 1,
        version: manifest.version,
        sha256: manifest.sha256,
        bytes: manifest.bytes,
        installedAt: Date.now(),
        source: PUBLISHED_SOURCE
      },
      null,
      2
    )}\n`,
    'utf8'
  )
  return versionDir
}
