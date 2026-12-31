#!/usr/bin/env node
/* eslint-disable @typescript-eslint/explicit-function-return-type */

// Gate: user-visible copy in the renderer must go through the dictionaries, and the Chinese
// dictionary must not leak internal tool identifiers or known machine-translation phrases.
//
// Why it exists (2026-12-31, v3.2.8 S4). A real-window audit of the settings pages found English
// sentences hardcoded in JSX (the data-root warning, the CLI PATH hint, the System/Light/Dark
// theme segments) that stayed English in a Chinese window, and zh.ts strings that exposed an
// internal tool name (`endpoint_register`) or read like a literal translation (`已解析的主题`,
// `未翻译的字符串`). Both classes are invisible to tsc, eslint and the i18n parity tests — they
// only show up when someone opens the window in Chinese. This gate reads the source instead:
//
//   1. Every JSX text node under src/renderer/src (tests and the i18n directory excluded) is
//      parsed with the TypeScript parser and scanned for a run of three or more English words.
//      Whitespace-only nodes, code samples and `{expressions}` are ignored by construction,
//      because only real JsxText nodes are inspected (a regex over `>...<` also matches comments
//      and code, measured at 316 hits on 2026-12-31, almost all of them comments).
//   2. src/renderer/src/i18n/zh.ts is scanned for internal tool identifiers
//      (`endpoint_register`, `notebook_execute`, `mcp__…`) and a small blacklist of phrases that
//      were reported as machine-translated or developer-facing.
//
// Usage: node scripts/check-ui-copy-guard.mjs [--root <repoRoot>]

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(HERE, '..')

/** A run of three or more ASCII words is treated as a sentence, not an identifier. */
const ENGLISH_SENTENCE = /[A-Za-z][A-Za-z'’-]*(?:[\s,.;:!?]+[A-Za-z][A-Za-z'’-]*){2,}/

/** Phrases that are allowed to sit in JSX text: product names and code, never prose. */
const ALLOWED_JSX_SNIPPETS = [
  // Product / platform names that appear alone in a text node.
  /^(PureScience|GitHub|DeepSeek|macOS|Windows|Linux|Dock|The New York Times)$/
]

/** Internal identifiers that must never be shown to a user (zh dictionary scan). */
const ZH_INTERNAL_IDENTIFIER =
  /\b(endpoint_register|notebook_execute|mcp__[a-z_]+|[a-z]+_[a-z]+_[a-z]+)\b/

/** zh.ts phrases reported as machine-translated or developer-facing; each must stay removed. */
const ZH_FORBIDDEN_PHRASES = ['已解析的主题', '未翻译的字符串', '次运行:']

/**
 * Real tool names that a keyed agent instruction has to mention verbatim (ws.planAutoContinue tells the
 * agent to record step status with update_step_status). They are identifiers in an instruction the agent
 * receives, not internal names leaking into a settings page, so they stay.
 */
const ZH_ALLOWED_TOOL_NAMES = new Set(['update_step_status'])

const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', 'i18n'])

const decodeEntities = (text) =>
  text
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')

const collapse = (text) => decodeEntities(text).replace(/\s+/g, ' ').trim()

const walkTsx = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stats = statSync(full)
    if (stats.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue
      walkTsx(full, out)
    } else if (entry.endsWith('.tsx') && !entry.endsWith('.test.tsx')) {
      out.push(full)
    }
  }
  return out
}

/** Returns the JSX text-node violations of one file. */
const scanTsxFile = (path, source) => {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const violations = []
  const visit = (node) => {
    if (ts.isJsxText(node)) {
      const text = collapse(node.text)
      if (text && ENGLISH_SENTENCE.test(text)) {
        if (!ALLOWED_JSX_SNIPPETS.some((pattern) => pattern.test(text))) {
          const { line } = file.getLineAndCharacterOfPosition(node.getStart(file))
          violations.push({ line: line + 1, text: text.slice(0, 140) })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return violations
}

/** zh.ts violations: internal identifiers and the phrase blacklist. */
const scanZhDictionary = (source) => {
  const violations = []
  const lines = source.split('\n')
  let offset = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    // Only inside string literals: skip comment lines.
    if (!line.trimStart().startsWith('//')) {
      const identifier = ZH_INTERNAL_IDENTIFIER.exec(line)
      if (identifier && !ZH_ALLOWED_TOOL_NAMES.has(identifier[1])) {
        violations.push({
          line: index + 1,
          text: `internal identifier "${identifier[1]}": ${line.trim().slice(0, 120)}`
        })
      }
      for (const phrase of ZH_FORBIDDEN_PHRASES) {
        if (line.includes(phrase)) {
          violations.push({
            line: index + 1,
            text: `forbidden phrase "${phrase}": ${line.trim().slice(0, 120)}`
          })
        }
      }
    }
  }
  void offset
  return violations
}

export const scanUiCopy = (root = DEFAULT_ROOT) => {
  const rendererRoot = join(root, 'src/renderer/src')
  const tsxFiles = existsSync(rendererRoot) ? walkTsx(rendererRoot) : []
  const findings = []
  for (const file of tsxFiles.sort()) {
    const source = readFileSync(file, 'utf8')
    for (const violation of scanTsxFile(file, source)) {
      findings.push({ file: relative(root, file), ...violation })
    }
  }
  const zhPath = join(rendererRoot, 'i18n/zh.ts')
  if (existsSync(zhPath)) {
    for (const violation of scanZhDictionary(readFileSync(zhPath, 'utf8'))) {
      findings.push({ file: relative(root, zhPath), ...violation })
    }
  }
  return findings
}

const isMain = () => process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain()) {
  let root = DEFAULT_ROOT
  const args = process.argv.slice(2)
  const rootFlag = args.indexOf('--root')
  if (rootFlag !== -1 && args[rootFlag + 1]) root = resolve(args[rootFlag + 1])

  const findings = scanUiCopy(root)
  if (findings.length === 0) {
    console.log('✓ UI copy guard: 0 hardcoded English JSX sentences, 0 forbidden zh phrases')
    process.exit(0)
  }
  console.log(
    `✗ UI copy guard: ${findings.length} finding(s) — route copy through t() / fix zh.ts:`
  )
  for (const finding of findings) {
    console.log(`  ${finding.file}:${finding.line}  ${finding.text}`)
  }
  process.exit(1)
}
