import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createCaseBundleSigner } from '../src/main/cases/bundle-signing'
import { exportCaseBundle } from '../src/main/cases/export-bundle'

// The verifier is a standalone script on purpose, so these tests run it the way a reviewer would — a child
// process, pointed at a directory, with no build step and no imports from this repository. The signing side
// uses the app's own TypeScript, which is what keeps the script's copy of the payload in step with it: if the
// two ever drift, a bundle this app signs stops verifying and this file goes red.

const run = promisify(execFile)
const verifier = join(process.cwd(), 'scripts/verify-case-bundle.mjs')

type RunFailure = { code?: number; stdout?: string; stderr?: string }
const runVerifier = (path: string): Promise<{ stdout: string }> => run('node', [verifier, path])
const expectFailure = (path: string): Promise<RunFailure> =>
  run('node', [verifier, path]).then(
    (): never => {
      throw new Error('verifier exited 0; the test expected a failure')
    },
    (error: RunFailure) => error
  )

const privateKeyPem = (): string =>
  generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

let dir = ''

const makeBundle = async (
  options: { sign?: boolean; tamperManifest?: boolean } = {}
): Promise<string> => {
  const sourceDir = join(dir, 'sources')
  await mkdir(sourceDir, { recursive: true })
  await writeFile(join(sourceDir, 'table.csv'), 'gene,log2fc\nTP53,1.2\n', 'utf8')
  await writeFile(join(sourceDir, 'methods.md'), '# Methods\n\nThree donors.\n', 'utf8')

  const result = await exportCaseBundle({
    caseName: 'GPCR 通路',
    domain: 'structure',
    summary: 'a case handed to a stranger',
    destinationDir: join(dir, 'out'),
    createdAt: Date.UTC(2026, 11, 3),
    files: [
      { name: 'table.csv', sourcePath: join(sourceDir, 'table.csv'), kind: 'csv' },
      { name: 'methods.md', sourcePath: join(sourceDir, 'methods.md'), kind: 'md' }
    ],
    ...(options.sign === false
      ? {}
      : {
          signer: createCaseBundleSigner({
            signerName: 'able',
            identifier: 'able@purescience.test',
            privateKeyPem: privateKeyPem()
          })
        })
  })
  if (!result.ok) throw new Error(`export failed: ${result.problem}`)
  if (options.tamperManifest) {
    // A forger rewrites what the manifest says and keeps the checksums self-consistent, which is exactly the
    // shape a hash-only check cannot see.
    const manifestPath = join(result.bundleDir, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.name = 'someone else\u2019s case'
    // The bundle sorts its file list, so the entry is found by name rather than by position.
    const target = manifest.files.find((file: { name: string }) => file.name === 'table.csv')
    target.sha256 = sha256('different bytes')
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }
  return result.bundleDir
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'case-bundle-verifier-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('verify-case-bundle.mjs', () => {
  it('passes a bundle this app signed, and names the signer', async () => {
    const bundle = await makeBundle()
    const { stdout } = await runVerifier(bundle)
    expect(stdout).toContain('signature: valid · able <able@purescience.test>')
    expect(stdout).toContain('files: 2 declared · 0 not matching · 0 unlisted')
    expect(stdout).toContain('verdict: bundle-intact')
  })

  it('catches a manifest rewritten after signing, even though its checksums agree with each other', async () => {
    const bundle = await makeBundle({ tamperManifest: true })
    const failure = await expectFailure(bundle)
    expect(failure.code).toBe(1)
    // Two independent reasons land here, and the report says both: the bytes no longer match, and the
    // signature no longer covers this manifest.
    expect(failure.stdout).toContain('FAIL files/table.csv: changed')
    expect(failure.stdout).toContain('signature: INVALID (payload-changed)')
  })

  it('reports changed bytes by name rather than as a vague checksum failure', async () => {
    const bundle = await makeBundle({ sign: false })
    await writeFile(join(bundle, 'files', 'table.csv'), 'gene,log2fc\nTP53,9.9\n', 'utf8')
    const failure = await expectFailure(bundle)
    expect(failure.code).toBe(1)
    expect(failure.stdout).toContain('FAIL files/table.csv: changed')
    expect(failure.stdout).toContain('verdict: bundle-broken')
  })

  it('calls an unsigned bundle intact and unsigned — not invalid', async () => {
    const bundle = await makeBundle({ sign: false })
    const { stdout } = await runVerifier(bundle)
    expect(stdout).toContain('signature: unsigned')
    expect(stdout).toContain('verdict: bundle-intact')
  })

  it('fails closed when the manifest declares a file without vouching for its bytes', async () => {
    const bundle = await makeBundle({ sign: false })
    const manifestPath = join(bundle, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    delete manifest.files.find((file: { name: string }) => file.name === 'table.csv').sha256
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const failure = await expectFailure(bundle)
    expect(failure.code).toBe(1)
    expect(failure.stdout).toContain('FAIL files/table.csv: no-checksum')
  })

  it('notices a file carried but not declared', async () => {
    const bundle = await makeBundle()
    await writeFile(join(bundle, 'files', 'extra.txt'), 'carried along\n', 'utf8')
    const { stdout } = await runVerifier(bundle)
    expect(stdout).toContain('NOTE files/extra.txt: carried but not in the manifest')
  })

  it('exits 2 for a path that is not a bundle at all, which is a transmission problem not a record problem', async () => {
    const notABundle = join(dir, 'notes.txt')
    await writeFile(notABundle, 'hello\n', 'utf8')
    expect((await expectFailure(notABundle)).code).toBe(2)
    expect((await expectFailure(join(dir, 'nowhere'))).code).toBe(2)
  })

  it('writes a one-pager that ends by saying what it does not claim', async () => {
    const bundle = await makeBundle()
    const { stdout } = await run('node', [verifier, bundle, '--markdown'])
    expect(stdout).toContain('# Case bundle audit — GPCR 通路')
    expect(stdout).toContain('## What this page does not claim')
    expect(stdout).toContain('That the case would **reproduce** on another machine')
  })
})
