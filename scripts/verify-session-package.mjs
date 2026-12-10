#!/usr/bin/env node
/**
 * Offline verifier for a PureScience session package (.science).
 *
 * Deliberately dependency-free: this file must run on a reviewer's machine with nothing but Node —
 * no node_modules, no PureScience install, no network. That is the whole point of it. If it needed our
 * app to check our app's output, "verifiable" would be a slogan.
 *
 *   node verify-session-package.mjs <package.science> [--json]
 *
 * Exit codes:
 *   0  manifest intact and, when signed, the signature is valid
 *   1  the record does not match its bytes, or the signature does not hold
 *   2  the file is not a readable package (not a zip, no manifest, unparsable)
 *
 * What it does NOT claim: that the results are correct or reproducible. It claims the bytes are the bytes
 * the manifest describes, and — if signed — that the manifest is the one that author signed.
 */

import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

/* eslint-disable @typescript-eslint/explicit-function-return-type --
   This file has to stay plain, un-annotated JavaScript: a reviewer runs it with nothing installed but Node,
   so it cannot require our tsconfig or a build step. Return types are declared in JSDoc above each function. */

const MANIFEST_PATH = 'manifest.json'
// 与 `src/shared/tool-call-readings.ts` 的 `SESSION_PACKAGE_TOOL_READINGS_PATH` 同一路径。这个脚本
// 只许 import node: 内置模块（接收方要在没有任何依赖的机器上跑），所以这里重写一遍常量而不是引 TS。
const TOOL_READINGS_PATH = 'evidence/tool-calls.json'
const SIGNATURE_PATH = 'signature.json'
const SIGNING_DOMAIN = 'purescience/session-package/v1'

export class PackageUnreadable extends Error {}

// ── a minimal ZIP reader ────────────────────────────────────────────────────────────────────────────────
// Only what a package can contain: stored (0) and deflated (8) members, no zip64, no encryption. Anything
// else is named as unsupported rather than guessed at.

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/** @param {Uint8Array} bytes @returns {Map<string, Uint8Array>} Every member, already decompressed. */
const readZip = (bytes) => {
  const buffer = Buffer.from(bytes)
  let eocd = -1
  for (let index = buffer.length - 22; index >= 0 && index >= buffer.length - 66_000; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index
      break
    }
  }
  if (eocd < 0)
    throw new PackageUnreadable('not a zip archive (no end-of-central-directory record)')

  const count = buffer.readUInt16LE(eocd + 10)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  const members = new Map()

  let cursor = directoryOffset
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new PackageUnreadable('central directory is malformed')
    }
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)

    if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new PackageUnreadable(`member "${name}" has a broken local header`)
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const raw = buffer.subarray(dataStart, dataStart + compressedSize)

    if (method === 0) members.set(name, new Uint8Array(raw))
    else if (method === 8) members.set(name, new Uint8Array(inflateRawSync(raw)))
    else
      throw new PackageUnreadable(`member "${name}" uses unsupported compression method ${method}`)

    cursor += 46 + nameLength + extraLength + commentLength
  }

  return members
}

// ── the signed payload ──────────────────────────────────────────────────────────────────────────────────
// Must match src/main/session-package/signing.ts byte for byte. A test signs with the app's own code and
// runs this file, so drift fails loudly instead of rejecting good packages in the field.

/** @param {unknown} value @returns {string} Key-sorted JSON, so signer and verifier agree byte for byte. */
const canonicalJson = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

/** @param {any} manifest @param {any} signature @returns {Buffer} */
const signaturePayload = (manifest, signature) =>
  Buffer.from(
    canonicalJson({
      domain: SIGNING_DOMAIN,
      // The whole manifest: title, counts, usage, readings and notes are things a reader is asked to
      // believe, so they are inside the signature rather than beside it.
      manifest,
      signedAt: signature.signedAt,
      signer: { name: signature.signer.name, identifier: signature.signer.identifier ?? null },
      keyId: signature.keyId
    }),
    'utf8'
  )

/** @param {string} publicKey @returns {string} */
const keyIdFor = (publicKey) =>
  createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32)

/** @param {Uint8Array} bytes @returns {string} */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

// ── what ran ───────────────────────────────────────────────────────────────────────────────────────────
//
// 第 4 问要回答的是「跑了什么」，不是「跑了几次」。所以这里读的是包内 `evidence/tool-calls.json` 的
// **字节**（不是清单的自述），按工具名聚合：次数、结果总字节、最慢一次。工具名与耗时都来自文件本身，
// 任何一项被改动都会让上面第 5 节的摘要先对不上。
//
// 工具名最多列 6 个，其余折成 `+N more`：一页纸不该比被审的东西还长，完整清单就在包里的那份 JSON。

/** @param {Uint8Array | undefined} bytes @returns {any} */
const summariseToolCalls = (bytes) => {
  if (!bytes) return { state: 'absent' }
  let document
  try {
    document = JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    return { state: 'unreadable', reason: 'not-json' }
  }
  const rows = Array.isArray(document?.rows) ? document.rows : null
  if (!rows) return { state: 'unreadable', reason: 'no-rows' }
  const byTool = new Map()
  for (const row of rows) {
    const tool = typeof row?.tool === 'string' && row.tool.length > 0 ? row.tool : 'unnamed'
    const entry = byTool.get(tool) ?? { tool, calls: 0, bytes: 0, slowestMs: 0 }
    entry.calls += 1
    if (typeof row.resultBytes === 'number' && row.resultBytes > 0) entry.bytes += row.resultBytes
    if (typeof row.durationMs === 'number' && row.durationMs > entry.slowestMs) {
      entry.slowestMs = row.durationMs
    }
    byTool.set(tool, entry)
  }
  const perTool = [...byTool.values()].sort(
    (left, right) => right.calls - left.calls || (left.tool < right.tool ? -1 : 1)
  )
  return {
    state: 'read',
    rows: rows.length,
    unnamed: typeof document.unnamed === 'number' ? document.unnamed : 0,
    perTool
  }
}

/** @param {number} bytes @returns {string} */
const formatBytes = (bytes) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** @param {any} summary @returns {string} */
const describeToolCalls = (summary) => {
  if (summary.state === 'unreadable') return `declared but unreadable (${summary.reason})`
  if (summary.state === 'absent') return 'not collected by this exporter'
  const shown = summary.perTool.slice(0, 6).map((entry) => {
    const parts = [`${entry.calls}\u00d7`]
    const detail = []
    if (entry.bytes > 0) detail.push(`${formatBytes(entry.bytes)} returned`)
    if (entry.slowestMs > 0) detail.push(`slowest ${(entry.slowestMs / 1000).toFixed(1)}s`)
    return `\`${entry.tool}\` ${parts.join('')}${detail.length > 0 ? ` (${detail.join(', ')})` : ''}`
  })
  const more =
    summary.perTool.length > shown.length ? `, +${summary.perTool.length - shown.length} more` : ''
  const unnamed =
    summary.unnamed > 0
      ? `, ${summary.unnamed} unnamed activit${summary.unnamed === 1 ? 'y' : 'ies'}`
      : ''
  const callWord = summary.rows === 1 ? 'tool call' : 'tool calls'
  return `${summary.rows} ${callWord}: ${shown.join('; ')}${more}${unnamed}`
}

// ── verification ───────────────────────────────────────────────────────────────────────────────────────

/** @param {Uint8Array} bytes @returns {{ ok: boolean, manifest: any, checks: any[], failing: any[], unlisted: string[], signature: any }} */
export const verifyPackage = (bytes) => {
  const members = readZip(bytes)
  const manifestBytes = members.get(MANIFEST_PATH)
  if (!manifestBytes) throw new PackageUnreadable(`archive has no ${MANIFEST_PATH}`)

  let manifest
  try {
    manifest = JSON.parse(Buffer.from(manifestBytes).toString('utf8'))
  } catch (error) {
    throw new PackageUnreadable(`${MANIFEST_PATH} is not JSON: ${error.message}`)
  }

  const declared = Array.isArray(manifest.entries) ? manifest.entries : []
  const checks = declared.map((entry) => {
    const carried = members.get(entry.path)
    if (entry.omitted === true) {
      // Declared absent on purpose. If it is here anyway, that is a contradiction, not a bonus.
      return {
        path: entry.path,
        verdict: carried ? 'present-but-declared-omitted' : 'declared-omitted'
      }
    }
    if (!carried) return { path: entry.path, verdict: 'missing' }
    const digest = sha256(carried)
    return {
      path: entry.path,
      verdict: digest === entry.sha256 ? 'intact' : 'changed',
      recorded: entry.sha256,
      actual: digest
    }
  })

  const unlisted = [...members.keys()].filter(
    (name) =>
      name !== MANIFEST_PATH &&
      name !== SIGNATURE_PATH &&
      !declared.some((entry) => entry.path === name)
  )

  let signature = { status: 'unsigned' }
  const signatureBytes = members.get(SIGNATURE_PATH)
  if (signatureBytes) {
    try {
      const parsed = JSON.parse(Buffer.from(signatureBytes).toString('utf8'))
      if (keyIdFor(parsed.publicKey) !== parsed.keyId) {
        signature = {
          status: 'invalid',
          reason: 'key-mismatch',
          detail: 'keyId does not match the public key'
        }
      } else {
        const ok = verifySignature(
          null,
          signaturePayload(manifest, parsed),
          createPublicKey({
            key: Buffer.from(parsed.publicKey, 'base64'),
            format: 'der',
            type: 'spki'
          }),
          Buffer.from(parsed.signature, 'base64')
        )
        signature = ok
          ? {
              status: 'valid',
              signer: parsed.signer,
              signedAt: parsed.signedAt,
              keyId: parsed.keyId
            }
          : {
              status: 'invalid',
              reason: 'payload-changed',
              detail: 'the manifest is not the one that was signed'
            }
      }
    } catch (error) {
      signature = { status: 'invalid', reason: 'malformed', detail: error.message }
    }
  }

  const failing = checks.filter((check) => !['intact', 'declared-omitted'].includes(check.verdict))
  const ok = failing.length === 0 && unlisted.length === 0 && signature.status !== 'invalid'

  // 第 4 问的读数：从包内字节聚合，不采信清单自述。
  const toolSummary = summariseToolCalls(members.get(TOOL_READINGS_PATH))

  return { ok, manifest, checks, failing, unlisted, signature, toolSummary }
}

/** @returns {void} */

/**
 * One page a reviewer can keep next to a citation.
 *
 * The last section matters more than the first two: a report that only lists what passed invites the reader to
 * conclude more than was checked. So the page ends by naming what it does not establish — the analysis was not
 * re-run, and a valid signature is not a claim that the work is right.
 *
 * @param {any} report @param {{ path: string, now?: Date }} context @returns {string}
 */
export const renderAudit = (report, context) => {
  const now = (context.now ?? new Date()).toISOString()
  const manifest = report.manifest
  const signed =
    report.signature.status === 'valid'
      ? `${report.signature.signer.name}${report.signature.signer.identifier ? ` <${report.signature.signer.identifier}>` : ''}`
      : report.signature.status === 'invalid'
        ? 'signature does not hold'
        : 'not signed'

  const lines = []
  lines.push(`# Record audit — ${manifest.session?.title ?? 'untitled session'}`)
  lines.push('')
  lines.push(`Package: \`${context.path}\``)
  lines.push(
    `Exported by PureScience ${manifest.app?.version ?? 'unknown'} at ${manifest.exportedAt ?? 'unknown'}.`
  )
  lines.push(`Audited ${now}.`)
  lines.push('')
  lines.push('## Verdict')
  lines.push('')
  lines.push(
    `- Record vs bytes: **${report.failing.length === 0 ? 'intact' : 'broken'}** — ${report.checks.length} files declared, ${report.failing.length} changed, ${report.unlisted.length} unlisted.`
  )
  lines.push(
    `- Authorship: **${report.signature.status}** — ${signed}${report.signature.status === 'valid' ? `, signed ${report.signature.signedAt} (key ${report.signature.keyId})` : ''}.`
  )
  lines.push('')
  // The six questions a reader actually asks of a record, answered one line each. Anything the package does
  // not carry is spelled `not recorded` rather than left blank: a blank reads as "fine", and "we did not
  // record it" is the opposite claim. `origin` is optional — packages written before it existed have no such
  // section, and those two lines then say so instead of inventing a model or an approval.
  const origin = manifest.origin ?? {}
  const model = typeof origin.model === 'string' && origin.model ? origin.model : 'not recorded'
  const approval =
    origin.planApproval === 'approved' ||
    origin.planApproval === 'rejected' ||
    origin.planApproval === 'pending'
      ? origin.planApproval
      : 'not recorded'
  // Notebook 风险回执：一条运行一行摘要（判定 + 规则版本 + 代码摘要前 12 位 + 命中条数），
  // 证据原文不随包走，所以这里也不假装能核对原文。
  const notebookRisk = Array.isArray(manifest.approvals?.notebookRisk)
    ? manifest.approvals.notebookRisk
    : []
  const notebookLine =
    notebookRisk.length === 0
      ? 'not carried by this package'
      : notebookRisk
          .map(
            (row) =>
              `\`${row.runId}\`: ${row.verdict} (rules ${row.ruleSetVersion}, code ${String(row.codeHash).slice(0, 12)}…, ${row.hitCount} hit(s))`
          )
          .join('; ')
  // 优先用包里真读出来的聚合；读不出来才退回清单的自述，并把两种缺席分开说。
  const toolRows =
    report.toolSummary?.state === 'read'
      ? describeToolCalls(report.toolSummary)
      : manifest.toolReadings && manifest.toolReadings.state === 'absent:no-tool-calls'
        ? 'no tool calls in this session'
        : manifest.toolReadings && manifest.toolReadings.state === 'absent:not-collected'
          ? 'not collected by this exporter'
          : manifest.toolReadings && manifest.toolReadings.state === 'included'
            ? 'declared but unreadable (file-missing)'
            : 'not recorded'
  lines.push('## The six questions')
  lines.push('')
  lines.push(
    `1. **Who** — ${signed}; session \`${manifest.session?.id ?? 'unknown'}\` in project \`${manifest.session?.projectId ?? 'unknown'}\`.`
  )
  lines.push(`2. **When** — exported ${manifest.exportedAt ?? 'unknown'}, audited ${now}.`)
  lines.push(`3. **Which model** — ${model}.`)
  lines.push(`4. **What ran** — ${manifest.counts?.messages ?? 0} messages carried, ${toolRows}.`)
  lines.push(
    `5. **Production hashes** — ${report.checks.length} files declared below, each with the digest the manifest names.`
  )
  lines.push(
    `6. **Approvals** — plan approval: ${approval}; tool-permission decisions are not carried by this package; Notebook run-risk receipts: ${notebookLine}.`
  )
  lines.push('')
  lines.push('## What was checked')
  lines.push('')
  lines.push('| File | Bytes as declared | Result |')
  lines.push('| --- | --- | --- |')
  for (const check of report.checks) {
    lines.push(
      `| \`${check.path}\` | ${check.recorded ? `\`${check.recorded.slice(0, 12)}…\`` : '—'} | ${check.verdict} |`
    )
  }
  lines.push('')
  lines.push('## What this page does not claim')
  lines.push('')
  lines.push('- That the analysis, figures or conclusions are **correct**.')
  lines.push(
    '- That the run would **reproduce**. This is a record-integrity check: the files are the ones the'
  )
  lines.push('  manifest describes, not a second execution of the work.')
  lines.push(
    report.signature.status === 'unsigned'
      ? '- Who wrote it. The package carries no signature, so authorship is unverified rather than wrong.'
      : '- That the signer is trustworthy, only that the record is the one they signed.'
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
    process.stderr.write(
      'usage: node verify-session-package.mjs <package.science> [--json | --markdown]\n'
    )
    process.exit(2)
  }

  let report
  try {
    report = verifyPackage(readFileSync(path))
  } catch (error) {
    const unreadable = error instanceof PackageUnreadable || error?.code === 'ENOENT'
    process.stderr.write(`${unreadable ? 'unreadable' : 'error'}: ${error.message}\n`)
    process.exit(2)
  }

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else if (markdown) {
    process.stdout.write(renderAudit(report, { path }))
  } else {
    const lines = []
    lines.push(`package: ${path}`)
    lines.push(
      `app: ${report.manifest.app?.version ?? 'unknown'} · exported ${report.manifest.exportedAt ?? 'unknown'}`
    )
    lines.push(
      `entries: ${report.checks.length} declared · ${report.failing.length} failing · ${report.unlisted.length} unlisted`
    )
    for (const check of report.failing) lines.push(`  FAIL ${check.path}: ${check.verdict}`)
    for (const name of report.unlisted)
      lines.push(`  NOTE ${name}: carried but not in the manifest`)
    if (report.signature.status === 'unsigned') lines.push('signature: unsigned')
    if (report.signature.status === 'valid') {
      lines.push(
        `signature: valid · ${report.signature.signer.name}${report.signature.signer.identifier ? ` <${report.signature.signer.identifier}>` : ''} · ${report.signature.signedAt}`
      )
    }
    if (report.signature.status === 'invalid') {
      lines.push(`signature: INVALID (${report.signature.reason}) — ${report.signature.detail}`)
    }
    lines.push(report.ok ? 'verdict: record-intact' : 'verdict: record-broken')
    process.stdout.write(`${lines.join('\n')}\n`)
  }

  process.exit(report.ok ? 0 : 1)
}

// Importable as a module (the CLI does exactly that, so there is one implementation), runnable as a script.
const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) main()
