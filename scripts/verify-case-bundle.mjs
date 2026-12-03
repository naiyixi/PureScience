#!/usr/bin/env node
/**
 * Offline verifier for a PureScience case bundle.
 *
 * Deliberately dependency-free: it must run on a reviewer's machine with nothing but Node — no node_modules,
 * no PureScience install, no network. A case bundle is a directory a stranger hands you, so the tool that
 * checks it cannot be one of ours.
 *
 *   node verify-case-bundle.mjs <bundle-dir> [--json | --markdown]
 *
 * A bundle is:
 *   manifest.json    { format, version, name, domain, createdAt, files: [{ name, kind, sizeBytes, sha256 }] }
 *   files/<name>     the bytes the manifest describes
 *   signature.json   optional, Ed25519 over the whole manifest
 *
 * Exit codes:
 *   0  every declared file matches its bytes, and when signed the signature holds
 *   1  the bundle disagrees with itself, or the signature does not hold
 *   2  the thing given is not a readable bundle (no directory, no manifest, unparsable)
 *
 * What it does NOT claim: that the case reproduces, or that its numbers are right. It claims the bytes are
 * the bytes the manifest describes, and — if signed — that the manifest is the one that author signed.
 */

import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/* eslint-disable @typescript-eslint/explicit-function-return-type --
   Plain un-annotated JavaScript: a reviewer runs this with nothing installed but Node, so it cannot require
   our tsconfig or a build step. Return shapes are described in JSDoc above each function. */

const MANIFEST_NAME = 'manifest.json'
const SIGNATURE_NAME = 'signature.json'
const FILES_DIR = 'files'
const SIGNING_DOMAIN = 'purescience/case-bundle/v1'

export class BundleUnreadable extends Error {}

// ── canonical JSON ──────────────────────────────────────────────────────────────────────────────────────
// Byte-for-byte the same rule the app signs with: sorted keys, no insignificant whitespace, `undefined`
// dropped. If these two ever disagree, a valid bundle reports as forged — which the cross-test in
// scripts/verify-case-bundle.test.ts exists to catch.
/** @param {unknown} value @returns {string} */
const canonicalJson = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

/** @param {string} publicKeyBase64 @returns {string} SHA-256 of the DER public key, first 32 hex characters. */
const keyIdFor = (publicKeyBase64) =>
  createHash('sha256').update(Buffer.from(publicKeyBase64, 'base64')).digest('hex').slice(0, 32)

/** @param {string} text @returns {unknown} */
const parseJson = (text, what) => {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new BundleUnreadable(`${what} is not valid JSON: ${error.message}`)
  }
}

/**
 * The exact payload the signer signed: the whole manifest, plus the fields that name who signed and when.
 * `identifier` is normalised to `null` when absent, because JSON has no `undefined`.
 * @param {any} manifest
 * @param {any} signature
 * @returns {Buffer}
 */
const signaturePayload = (manifest, signature) =>
  Buffer.from(
    canonicalJson({
      domain: SIGNING_DOMAIN,
      manifest,
      signedAt: signature.signedAt,
      signer: {
        name: signature.signer?.name,
        identifier: signature.signer?.identifier ?? null
      },
      keyId: signature.keyId
    }),
    'utf8'
  )

/** @param {any} signature @returns {{ status: string, reason?: string, detail?: string } & Record<string, any>} */
const checkSignature = (manifest, signature) => {
  if (
    !signature ||
    typeof signature !== 'object' ||
    signature.formatVersion !== 1 ||
    signature.algorithm !== 'ed25519' ||
    typeof signature.keyId !== 'string' ||
    typeof signature.publicKey !== 'string' ||
    typeof signature.signature !== 'string' ||
    typeof signature.signedAt !== 'string' ||
    typeof signature.signer?.name !== 'string'
  ) {
    return {
      status: 'invalid',
      reason: 'malformed',
      detail: 'signature.json is not a v1 ed25519 signature'
    }
  }

  // The key travels with the document, so the fingerprint is re-derived instead of believed: a signature
  // file whose keyId belongs to a different key is refused by name.
  const derivedKeyId = keyIdFor(signature.publicKey)
  if (derivedKeyId !== signature.keyId) {
    return {
      status: 'invalid',
      reason: 'key-mismatch',
      detail: `keyId ${signature.keyId} does not belong to the key it carries`
    }
  }

  let ok = false
  try {
    ok = verifySignature(
      null,
      signaturePayload(manifest, signature),
      createPublicKey({
        key: Buffer.from(signature.publicKey, 'base64'),
        format: 'der',
        type: 'spki'
      }),
      Buffer.from(signature.signature, 'base64')
    )
  } catch (cause) {
    return { status: 'invalid', reason: 'malformed', detail: cause.message }
  }

  if (!ok) {
    return {
      status: 'invalid',
      reason: 'payload-changed',
      detail: `the manifest is not the document key ${signature.keyId} signed`
    }
  }
  return {
    status: 'valid',
    keyId: signature.keyId,
    signedAt: signature.signedAt,
    signer: signature.signer
  }
}

/**
 * @param {string} bundleDir
 * @returns {any} Everything the report needs, computed once.
 */
export const verifyBundle = (bundleDir) => {
  if (!existsSync(bundleDir)) throw new BundleUnreadable(`${bundleDir} does not exist`)
  if (!statSync(bundleDir).isDirectory()) {
    throw new BundleUnreadable(
      'a case bundle is a directory (manifest.json + files/), not a single file'
    )
  }

  const manifestPath = join(bundleDir, MANIFEST_NAME)
  if (!existsSync(manifestPath)) throw new BundleUnreadable(`no ${MANIFEST_NAME} in this directory`)
  const manifest = parseJson(readFileSync(manifestPath, 'utf8'), MANIFEST_NAME)
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.files)) {
    throw new BundleUnreadable(`${MANIFEST_NAME} has no files[] list`)
  }

  /** @type {Array<any>} */
  const checks = []
  const declared = new Set()
  for (const entry of manifest.files) {
    const name = typeof entry?.name === 'string' ? entry.name : ''
    const declaredChecksum =
      typeof entry?.sha256 === 'string' ? entry.sha256.toLowerCase() : undefined
    declared.add(name)
    if (name === '') {
      checks.push({
        path: '(unnamed entry)',
        verdict: 'unreadable',
        detail: 'the manifest names a file ""'
      })
      continue
    }
    const filePath = join(bundleDir, FILES_DIR, name)
    if (!existsSync(filePath)) {
      checks.push({ path: `${FILES_DIR}/${name}`, verdict: 'missing', recorded: declaredChecksum })
      continue
    }
    const bytes = readFileSync(filePath)
    const actual = createHash('sha256').update(bytes).digest('hex')
    if (declaredChecksum === undefined) {
      // No declared checksum means nothing can be compared. Fail closed, exactly as an importer does: a
      // bundle that describes a file without vouching for its bytes is not a record of anything.
      checks.push({
        path: `${FILES_DIR}/${name}`,
        verdict: 'no-checksum',
        actual,
        sizeBytes: bytes.length,
        detail: 'the manifest declares no sha256 for this file'
      })
      continue
    }
    checks.push({
      path: `${FILES_DIR}/${name}`,
      verdict: actual === declaredChecksum ? 'intact' : 'changed',
      recorded: declaredChecksum,
      actual,
      sizeBytes: bytes.length,
      ...(typeof entry.sizeBytes === 'number' && entry.sizeBytes !== bytes.length
        ? { sizeMismatch: { recorded: entry.sizeBytes, actual: bytes.length } }
        : {})
    })
  }

  // Files carried but not declared: not tampering, but they are not part of the record either, and a reader
  // has the right to know they came along.
  const filesDir = join(bundleDir, FILES_DIR)
  const unlisted = existsSync(filesDir)
    ? readdirSync(filesDir)
        .filter((name) => !declared.has(name))
        .sort()
    : []

  const signaturePath = join(bundleDir, SIGNATURE_NAME)
  const signature = existsSync(signaturePath)
    ? checkSignature(manifest, parseJson(readFileSync(signaturePath, 'utf8'), SIGNATURE_NAME))
    : { status: 'unsigned' }

  const failing = checks.filter((check) => check.verdict !== 'intact')
  return {
    ok: failing.length === 0 && signature.status !== 'invalid',
    bundle: bundleDir,
    manifest: {
      format: manifest.format,
      version: manifest.version,
      name: manifest.name,
      domain: manifest.domain,
      summary: manifest.summary,
      createdAt: manifest.createdAt
    },
    checks,
    unlisted,
    signature,
    failing
  }
}

/** @param {any} report @param {{ now: string }} context @returns {string} */
const renderAudit = (report, context) => {
  const signed =
    report.signature.status === 'valid'
      ? `${report.signature.signer.name}${report.signature.signer.identifier ? ` <${report.signature.signer.identifier}>` : ''}`
      : report.signature.status === 'invalid'
        ? 'signature does not hold'
        : 'not signed'
  const intact = report.failing.length === 0
  const lines = []
  lines.push(`# Case bundle audit — ${report.manifest.name ?? 'untitled case'}`)
  lines.push('')
  lines.push(`Bundle: \`${report.bundle}\``)
  lines.push(
    `Case: ${report.manifest.name ?? 'unknown'} · domain ${report.manifest.domain ?? 'unknown'}`
  )
  lines.push(`Audited ${context.now}.`)
  lines.push('')
  lines.push('## Verdict')
  lines.push('')
  lines.push(
    `- Record vs bytes: **${intact ? 'intact' : 'broken'}** — ${report.checks.length} files declared, ${report.failing.length} not matching, ${report.unlisted.length} unlisted.`
  )
  lines.push(
    `- Authorship: **${report.signature.status}** — ${signed}${report.signature.status === 'valid' ? `, signed ${report.signature.signedAt} (key ${report.signature.keyId})` : ''}.`
  )
  lines.push('')
  lines.push('## What was checked')
  lines.push('')
  lines.push('| File | Bytes as declared | Result |')
  lines.push('| --- | --- | --- |')
  for (const check of report.checks) {
    const recorded = check.recorded ? `\`${check.recorded.slice(0, 12)}…\`` : '—'
    lines.push(`| \`${check.path}\` | ${recorded} | ${check.verdict} |`)
  }
  lines.push('')
  lines.push('## What this page does not claim')
  lines.push('')
  lines.push('- That the analysis, figures or conclusions are **correct**.')
  lines.push(
    '- That the case would **reproduce** on another machine. This is a record-integrity check: the files are'
  )
  lines.push('  the ones the manifest describes, not a second execution of the work.')
  lines.push(
    report.signature.status === 'unsigned'
      ? '- Who assembled it. The bundle carries no signature, so authorship is unverified rather than wrong.'
      : '- That the signer is trustworthy, only that the bundle is the one they signed.'
  )
  lines.push('')
  return `${lines.join('\n')}\n`
}

/** @returns {void} */
const main = () => {
  const args = process.argv.slice(2)
  const json = args.includes('--json')
  const markdown = args.includes('--markdown')
  const path = args.find((argument) => !argument.startsWith('--'))
  if (!path) {
    process.stderr.write('usage: node verify-case-bundle.mjs <bundle-dir> [--json | --markdown]\n')
    process.exit(2)
  }

  let report
  try {
    report = verifyBundle(path)
  } catch (error) {
    const unreadable = error instanceof BundleUnreadable || error?.code === 'ENOENT'
    process.stderr.write(`${unreadable ? 'unreadable' : 'error'}: ${error.message}\n`)
    process.exit(2)
  }

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else if (markdown) {
    process.stdout.write(renderAudit(report, { now: new Date().toISOString() }))
  } else {
    const lines = []
    lines.push(`bundle: ${path}`)
    lines.push(
      `case: ${report.manifest.name ?? 'unknown'} · domain ${report.manifest.domain ?? 'unknown'}`
    )
    lines.push(
      `files: ${report.checks.length} declared · ${report.failing.length} not matching · ${report.unlisted.length} unlisted`
    )
    for (const check of report.failing) lines.push(`  FAIL ${check.path}: ${check.verdict}`)
    for (const name of report.unlisted)
      lines.push(`  NOTE ${FILES_DIR}/${name}: carried but not in the manifest`)
    if (report.signature.status === 'unsigned') lines.push('signature: unsigned')
    if (report.signature.status === 'valid') {
      lines.push(
        `signature: valid · ${report.signature.signer.name}${report.signature.signer.identifier ? ` <${report.signature.signer.identifier}>` : ''} · ${report.signature.signedAt}`
      )
    }
    if (report.signature.status === 'invalid') {
      lines.push(`signature: INVALID (${report.signature.reason}) — ${report.signature.detail}`)
    }
    lines.push(report.ok ? 'verdict: bundle-intact' : 'verdict: bundle-broken')
    process.stdout.write(`${lines.join('\n')}\n`)
  }

  process.exit(report.ok ? 0 : 1)
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) main()
