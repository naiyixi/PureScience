import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { strToU8, zipSync } from 'fflate'
import { TOOL_CALL_READINGS_RECIPE } from '../src/shared/tool-call-readings'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createPackageSigner,
  signSessionPackageFiles,
  SIGNATURE_FILE_NAME
} from '../src/main/session-package/signing'
import {
  SESSION_PACKAGE_MANIFEST_PATH,
  type SessionPackageManifest
} from '../src/shared/session-package'

// The verifier is a standalone script on purpose. These tests run it as a reviewer would — a child process,
// pointed at a file — so "works without the app" is checked rather than asserted. One test signs with the
// app's own TypeScript, which is what keeps the script's copy of the payload in step with it.

const run = promisify(execFile)
const TOOL_READINGS_PATH = 'evidence/tool-calls.json'
const verifier = join(process.cwd(), 'scripts/verify-session-package.mjs')

// The verifier signals failure with an exit code, so a failing run rejects. Typed once here rather than
// hand-annotating a catch in every test.
type RunFailure = { code?: number; stdout?: string; stderr?: string }
const expectFailure = (path: string): Promise<RunFailure> =>
  run('node', [verifier, path]).then(
    (): never => {
      throw new Error('verifier exited 0; the test expected a failure')
    },
    (error: RunFailure) => error
  )

let dir = ''

const manifest = (): SessionPackageManifest =>
  ({
    formatVersion: 3,
    mode: 'full',
    exportedAt: '2026-11-29T10:00:00.000Z',
    app: { version: '2.33.12' },
    session: { id: 's1', title: 'EGFR dossier', projectId: 'p1' },
    counts: {
      messages: 1,
      citations: 0,
      reviewFindings: 0,
      verificationRecords: 0,
      files: 2,
      referenceFiles: 0
    },
    entries: [
      { path: 'transcript.jsonl', sha256: '', bytes: 0 },
      { path: 'figures/t790m.png', sha256: '', bytes: 0 }
    ],
    assertion: 'record-integrity'
  }) as unknown as SessionPackageManifest

const buildPackage = (options: {
  sign: boolean
  origin?: { model?: string; planApproval?: 'pending' | 'approved' | 'rejected' }
  /** 放进包里的逐条工具读数；`omitFile` 用来造「清单说有、包里没有」那一种。 */
  toolCalls?: { rows: Record<string, unknown>[]; unnamed?: number; omitFile?: boolean }
  toolReadingsAbsent?: 'no-tool-calls' | 'not-collected'
}): { bytes: Uint8Array; manifest: SessionPackageManifest } => {
  const transcript = strToU8('{"role":"user","text":"hi"}\n')
  const figure = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])

  const base = manifest()
  base.entries = [
    {
      path: 'transcript.jsonl',
      sha256: createHash('sha256').update(transcript).digest('hex'),
      bytes: transcript.length
    },
    {
      path: 'figures/t790m.png',
      sha256: createHash('sha256').update(figure).digest('hex'),
      bytes: figure.length
    }
  ]

  if (options.origin) base.origin = options.origin

  const toolCallBytes =
    options.toolCalls && !options.toolCalls.omitFile
      ? strToU8(
          JSON.stringify({
            recipe: TOOL_CALL_READINGS_RECIPE,
            rows: options.toolCalls.rows,
            unnamed: options.toolCalls.unnamed ?? 0
          })
        )
      : undefined
  if (options.toolCalls || options.toolReadingsAbsent) {
    base.toolReadings = options.toolCalls
      ? {
          recipe: TOOL_CALL_READINGS_RECIPE,
          state: 'included',
          rows: options.toolCalls.rows.length,
          unnamed: options.toolCalls.unnamed ?? 0,
          sha256: toolCallBytes ? createHash('sha256').update(toolCallBytes).digest('hex') : ''
        }
      : options.toolReadingsAbsent === 'no-tool-calls'
        ? { recipe: TOOL_CALL_READINGS_RECIPE, state: 'absent:no-tool-calls', unnamed: 0 }
        : { recipe: TOOL_CALL_READINGS_RECIPE, state: 'absent:not-collected' }
    if (toolCallBytes) {
      base.entries = [
        ...base.entries,
        {
          path: TOOL_READINGS_PATH,
          sha256: createHash('sha256').update(toolCallBytes).digest('hex'),
          bytes: toolCallBytes.length
        }
      ]
    }
  }

  let files = new Map<string, Uint8Array>([
    [SESSION_PACKAGE_MANIFEST_PATH, strToU8(`${JSON.stringify(base, null, 2)}\n`)],
    ['transcript.jsonl', transcript],
    ['figures/t790m.png', figure],
    ...(toolCallBytes ? [[TOOL_READINGS_PATH, toolCallBytes] as const] : [])
  ])

  if (options.sign) {
    files = signSessionPackageFiles(
      files,
      createPackageSigner({ signerName: 'Able', identifier: 'able@lab' })
    ).files
  }

  const archive = zipSync(Object.fromEntries([...files.entries()]))
  return { bytes: archive, manifest: base }
}

const writePackage = async (bytes: Uint8Array, name = 'pkg.science'): Promise<string> => {
  const path = join(dir, name)
  await writeFile(path, bytes)
  return path
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ps-verify-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('standalone package verifier', () => {
  it('verifies a package signed by the app, with no app present', async () => {
    const { bytes } = buildPackage({ sign: true })
    const path = await writePackage(bytes)

    const { stdout } = await run('node', [verifier, path])

    expect(stdout).toContain('verdict: record-intact')
    expect(stdout).toContain('signature: valid · Able <able@lab>')
    expect(stdout).toContain('0 failing')
  })

  it('reports an unsigned package as unsigned, not as broken', async () => {
    const { bytes } = buildPackage({ sign: false })
    const path = await writePackage(bytes)

    const { stdout } = await run('node', [verifier, path])

    expect(stdout).toContain('signature: unsigned')
    expect(stdout).toContain('verdict: record-intact')
  })

  it('fails and names the file when a single byte is changed', async () => {
    const { bytes } = buildPackage({ sign: true })
    // Rebuild the archive with one byte of the transcript flipped.
    const { unzipSync } = await import('fflate')
    const members = unzipSync(bytes)
    const tampered = new Uint8Array(members['transcript.jsonl'])
    tampered[5] = tampered[5] ^ 0x01
    members['transcript.jsonl'] = tampered
    const path = await writePackage(zipSync(members), 'tampered.science')

    const failure = await expectFailure(path)

    expect(failure.code).toBe(1)
    expect(failure.stdout).toContain('FAIL transcript.jsonl: changed')
    expect(failure.stdout).toContain('verdict: record-broken')
  })

  it('fails when the manifest itself is edited to match a tampered file', async () => {
    const { bytes } = buildPackage({ sign: true })
    const { unzipSync, strFromU8 } = await import('fflate')
    const members = unzipSync(bytes)
    const edited = JSON.parse(strFromU8(members[SESSION_PACKAGE_MANIFEST_PATH]))
    edited.entries[0].sha256 = 'f'.repeat(64)
    members[SESSION_PACKAGE_MANIFEST_PATH] = strToU8(JSON.stringify(edited, null, 2))
    const path = await writePackage(zipSync(members), 'resigned.science')

    const failure = await expectFailure(path)

    // Hashes now agree with each other, so only the signature can catch this — and it does.
    expect(failure.code).toBe(1)
    expect(failure.stdout).toContain('signature: INVALID (payload-changed)')
  })

  it('exits 2 on a file that is not a package', async () => {
    const path = await writePackage(strToU8('definitely not a zip'), 'junk.science')

    const failure = await expectFailure(path)

    expect(failure.code).toBe(2)
    expect(failure.stderr).toContain('not a zip archive')
  })

  it('notes a carried file the manifest never declared', async () => {
    const { bytes } = buildPackage({ sign: true })
    const { unzipSync } = await import('fflate')
    const members = unzipSync(bytes)
    members['extra.bin'] = new Uint8Array([1, 2, 3])
    const path = await writePackage(zipSync(members), 'extra.science')

    const failure = await expectFailure(path)

    expect(failure.stdout).toContain('NOTE extra.bin: carried but not in the manifest')
    expect(failure.code).toBe(1)
  })

  it('writes an audit page that ends by naming what it does not claim', async () => {
    const { bytes } = buildPackage({ sign: true })
    const path = await writePackage(bytes)

    const { stdout } = await run('node', [verifier, path, '--markdown'])

    expect(stdout).toContain('# Record audit')
    expect(stdout).toContain('Record vs bytes: **intact**')
    expect(stdout).toContain('Authorship: **valid** — Able <able@lab>')
    // 报告最容易犯的错是让人以为"验过了 = 结果对"。这一页必须自己说清边界。
    expect(stdout).toContain('That the run would **reproduce**')
    expect(stdout).toContain('not a second execution')
    expect(stdout).toContain('That the analysis, figures or conclusions are **correct**')
  })

  it('answers the six questions, including the model and the plan approval', async () => {
    const { bytes } = buildPackage({
      sign: true,
      origin: { model: 'claude-sonnet-4.5', planApproval: 'approved' }
    })
    const path = await writePackage(bytes)

    const { stdout } = await run('node', [verifier, path, '--markdown'])

    // P6: 一页纸要能回答六件事。前四项原先就有，模型与审批是本轮补的 —— 它们来自会话文档，
    // 不是从消息里再猜一遍。
    expect(stdout).toContain('## The six questions')
    expect(stdout).toContain('1. **Who** — Able <able@lab>; session `s1` in project `p1`.')
    expect(stdout).toContain('2. **When** — exported 2026-11-29T10:00:00.000Z')
    expect(stdout).toContain('3. **Which model** — claude-sonnet-4.5.')
    expect(stdout).toContain('4. **What ran** — 1 messages carried, not recorded.')
    expect(stdout).toContain('5. **Production hashes** — 2 files declared below')
    expect(stdout).toContain('6. **Approvals** — plan approval: approved;')
  })

  it('says a fact was not recorded instead of leaving the line blank', async () => {
    // 老包没有 `origin` 段。空白会被读成"没问题"，"我们没记"是相反的结论，必须写出来。
    const { bytes } = buildPackage({ sign: false })
    const path = await writePackage(bytes)

    const { stdout } = await run('node', [verifier, path, '--markdown'])

    expect(stdout).toContain('3. **Which model** — not recorded.')
    expect(stdout).toContain('6. **Approvals** — plan approval: not recorded;')
    expect(stdout).toContain('not carried by this package')
  })

  it('names the signature file it writes so the reader knows what to look for', () => {
    expect(SIGNATURE_FILE_NAME).toBe('signature.json')
  })
})

describe('the audit page says what ran, not just how many', () => {
  const audit = async (options: Parameters<typeof buildPackage>[0]): Promise<string> => {
    const { bytes } = buildPackage({ ...options, sign: true })
    const path = await writePackage(bytes)
    const { stdout } = await run('node', [verifier, path, '--markdown'])
    return stdout
  }

  it('names each tool with its call count, returned bytes and slowest call', async () => {
    const page = await audit({
      sign: true,
      toolCalls: {
        rows: [
          { turnId: 't1', tool: 'web_search', durationMs: 1900, resultBytes: 800_000 },
          { turnId: 't2', tool: 'web_search', durationMs: 400, resultBytes: 400_000 },
          { turnId: 't3', tool: 'bash', durationMs: 250, resultBytes: 1200 }
        ]
      }
    })
    expect(page).toContain('4. **What ran**')
    expect(page).toContain('3 tool calls')
    // 次数 × 工具名，以及每条工具自己的汇总 —— 这正是「跑了什么」比「跑了 3 次」多出来的信息。
    expect(page).toMatch(/`web_search` 2× \(1\.1 MB returned, slowest 1\.9s\)/)
    expect(page).toMatch(/`bash` 1× \(1 KB returned, slowest 0\.3s\)/)
  })

  it('folds the tail into "+N more" instead of printing an endless list', async () => {
    const tools = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const page = await audit({
      sign: true,
      toolCalls: { rows: tools.map((tool, index) => ({ turnId: `t${index}`, tool })) }
    })
    expect(page).toContain('8 tool calls')
    expect(page).toContain('+2 more')
  })

  it('keeps the three absences apart, and never turns a missing file into "no tool calls"', async () => {
    const declaredButMissing = await audit({
      sign: true,
      toolCalls: { rows: [{ turnId: 't1', tool: 'bash' }], omitFile: true }
    })
    expect(declaredButMissing).toContain('declared but unreadable (file-missing)')
    expect(declaredButMissing).not.toContain('no tool calls in this session')

    const empty = await audit({ sign: true, toolReadingsAbsent: 'no-tool-calls' })
    expect(empty).toContain('no tool calls in this session')

    const notCollected = await audit({ sign: true, toolReadingsAbsent: 'not-collected' })
    expect(notCollected).toContain('not collected by this exporter')
  })
})
