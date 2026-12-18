#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain Node ESM build script run by hand
   (and by the release prep), not bundled or type-checked; each helper's shape is in its JSDoc. */
// Bundles the PureBio-agent runtime (`src/main/agent-runtime/assemble.ts` and everything it imports) into one
// self-contained CommonJS file plus a manifest that pins its bytes.
//
// Why: the runtime is going to ship as a downloadable component instead of being compiled into the main
// process. The manifest is what an installer can verify after a download — sha256 over the exact bytes that
// get loaded — and the loader (`src/main/agent-runtime/runtime-bundle.ts`) is the only code that checks it.
//
// Usage: node scripts/build-purebio-runtime.mjs [--out-dir <dir>] [--quiet]
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT_DIR = join(ROOT, 'out', 'purebio-agent')
const ENTRY_NAME = 'purebio-agent.cjs'
const MANIFEST_NAME = 'manifest.json'
const SCHEMA = 1
const BUNDLE_NAME = 'purebio-agent'
const REQUIRED_EXPORTS = ['createPureBioAgent', 'PUREBIO_AGENT_NAME', 'DEFAULT_PUREBIO_SYSTEM_PROMPT']

/** Parses `--out-dir <dir>` / `--quiet` from argv. */
const parseArgs = (argv) => {
  const options = { outDir: DEFAULT_OUT_DIR, quiet: false }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-dir') {
      options.outDir = resolve(argv[i + 1] ?? '')
      i += 1
    } else if (argv[i] === '--quiet') {
      options.quiet = true
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`)
    }
  }
  return options
}

/** Hex sha256 of a byte buffer. */
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')

const main = async () => {
  const options = parseArgs(process.argv.slice(2))
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
  const version = typeof pkg.version === 'string' ? pkg.version : '0.0.0'

  await rm(options.outDir, { recursive: true, force: true })
  await mkdir(options.outDir, { recursive: true })
  const outfile = join(options.outDir, ENTRY_NAME)

  const result = await build({
    entryPoints: [join(ROOT, 'src', 'main', 'agent-runtime', 'assemble.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    legalComments: 'none',
    metafile: true,
    logLevel: 'silent'
  })

  const bytes = await readFile(outfile)
  const manifest = {
    schema: SCHEMA,
    name: BUNDLE_NAME,
    version,
    entry: ENTRY_NAME,
    sha256: sha256Hex(bytes),
    bytes: bytes.length,
    exports: REQUIRED_EXPORTS,
    modules: Object.keys(result.metafile?.inputs ?? {}).length
  }
  await writeFile(join(options.outDir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  if (!options.quiet) {
    console.log(`[purebio-runtime] ${BUNDLE_NAME} v${version} → ${outfile}`)
    console.log(
      `[purebio-runtime] ${bytes.length} B · ${manifest.modules} modules · sha256 ${manifest.sha256}`
    )
    console.log(`[purebio-runtime] manifest: ${join(options.outDir, MANIFEST_NAME)}`)
  }
}

await main()
