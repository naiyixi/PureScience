import { createHash } from 'node:crypto'

import type { NotebookRunRiskRuleId } from '../../shared/notebook'

// Per-run risk review for notebook cells. Pure: it reads the source text and says what it found, with
// no filesystem, no process and no clock — so the verdict is reproducible from the same cell text, and
// the receipt below can be recomputed by anyone holding the published recipe.
//
// The rules are deliberately NARROW and named. A reviewer must be able to read *which* rule fired and
// *which line* it fired on; a bare "this looks risky" is the failure mode this module exists to avoid.
// Anything a rule cannot decide from the text alone (how large a file will actually become, whether a
// path exists) is NOT guessed at here: those belong to the admission path, which has the real environment.

// The rule ids live in the shared contract (the persisted receipt and the approval card both name
// them), so a second declaration here would be a place for the two to drift apart.
export type RunRiskRuleId = NotebookRunRiskRuleId

export type RunRiskHit = {
  ruleId: RunRiskRuleId
  /** The rule's own version, so a receipt stays recomputable after the rule set grows. */
  ruleVersion: string
  /** 1-based line numbers of the matching lines, in source order. */
  lines: number[]
  /** The matched line texts (trimmed), in the same order as `lines`. */
  excerpts: string[]
}

export type NotebookRunRiskAssessment = {
  /** 'review' when at least one named rule fired; 'allow' when the cell asks for nothing on the list. */
  verdict: 'allow' | 'review'
  hits: RunRiskHit[]
  /** sha256 of the cell source, printed in the receipt next to the verdict. */
  codeHash: string
  /** The rule set's version — a receipt names it, so a recomputation knows which rules were in force. */
  ruleSetVersion: string
}

// v2 adds the two ids the W5 acceptance names and v1 did not carry: reaching the network, and
// evaluating code built at run time. A receipt names this version, so a reader recomputing an older
// receipt knows which rule set was in force rather than assuming today's.
export const NOTEBOOK_RUN_RISK_RULE_SET_VERSION = 'notebook-run-risk:v2'

type RunRiskRule = {
  id: RunRiskRuleId
  version: string
  pattern: RegExp
}

// Each pattern is line-anchored on purpose: a hit reports the line a reader can look at.
const RUN_RISK_RULES: readonly RunRiskRule[] = [
  {
    id: 'fs-delete',
    version: 'v1',
    pattern:
      /(?:\b(?:os\.remove|os\.unlink|os\.rmdir|os\.removedirs|shutil\.rmtree|Path\([^)]*\)\s*\.\s*unlink|\.unlink\(|\.rmdir\(|fs\.unlinkSync|fs\.rmSync|unlink\()|!rm\s|!\S*\s+[^\n]*\brm\s+-[a-zA-Z]*[rf]|!find\s[^\n]*\s-delete\b|!shred\s)/
  },
  {
    id: 'fs-overwrite',
    version: 'v1',
    pattern:
      /(?:\bopen\([^\n)]*,\s*['"][wax]b?\+?['"]|\.write_text\(|\.write_bytes\(|\.to_csv\((?![^\n]*mode\s*=\s*['"]a)|\.to_excel\((?![^\n]*mode\s*=\s*['"]a)|\.savefig\(|\bnp\.save\(|\bpickle\.dump\(|!>\s|!>>\s|\bwriteFileSync\()/
  },
  {
    id: 'shell-exec',
    version: 'v1',
    pattern:
      /(?:\bsubprocess\.(?:run|call|check_call|check_output|Popen)\(|\bos\.system\(|\bos\.popen\(|!sudo\s|!curl\s[^\n]*\|\s*(?:sh|bash)\b|\bchild_process\.exec(?:Sync)?\()/
  },
  {
    id: 'large-allocation',
    version: 'v1',
    pattern: /\b(?:np\.(?:zeros|ones|empty|full)\(|torch\.(?:zeros|ones|empty)\()/
  },
  {
    // Outbound traffic is the one effect a reader cannot see in the outputs: it leaves the machine and
    // writes nothing locally. Named narrowly at the CALL, so `import requests` alone stays quiet — an
    // import is not a request, and firing on it would train the reader to ignore the card.
    id: 'network-access',
    version: 'v1',
    pattern:
      /(?:\b(?:requests|httpx)\.(?:get|post|put|patch|delete|head|request|stream)\(|\burllib\.request\.(?:urlopen|Request|build_opener)\(|\burlopen\(|\bhttp\.client\.[A-Z]|\bsocket\.(?:socket|create_connection)\(|\baiohttp\.ClientSession\(|\bsmtplib\.SMTP|\bftplib\.FTP|\bparamiko\.Transport|!\s*(?:curl|wget)\s|!\s*git\s+clone\b)/
  },
  {
    // Code assembled at run time cannot be read by a person before it runs — that is the whole point of
    // naming it. `(?<![\w.])` keeps `df.eval(...)` (a pandas expression evaluator, not a Python eval)
    // out of the hit list; a dot-qualified `something.eval(` is not what this rule is about.
    id: 'dynamic-eval',
    version: 'v1',
    pattern:
      /(?<![\w.])(?:eval|exec|compile|__import__)\(|\bimportlib\.import_module\(|\bglobals\(\)\[/
  }
]

// A cell that allocates more than this many elements in one call is called out: the number is a floor,
// not a prediction (the rule reports the line; it does not claim to know the final size). A shape the
// line does not spell out in integers — `np.zeros(shape)` — is NOT treated as large: an unreadable size
// is not evidence of a big one, and firing there would train the reader to ignore the rule.
const LARGE_ALLOCATION_ELEMENTS = 100_000_000

const shapeElements = (line: string): number | undefined => {
  // Reads the call's own first balanced parenthesis group. A single `\(([^)]*)\)` is not enough:
  // numpy shapes are written `np.zeros((20000, 20000))`, where the first `)` closes the tuple and the
  // outer one closes the call — a naive slice truncated it to `(20000` and the rule stayed silent on
  // the very allocation it exists to catch (caught by this module's own test).
  const open = line.indexOf('(')
  if (open === -1) return undefined
  let depth = 0
  let close = -1
  for (let index = open; index < line.length; index += 1) {
    if (line[index] === '(') depth += 1
    else if (line[index] === ')') {
      depth -= 1
      if (depth === 0) {
        close = index
        break
      }
    }
  }
  if (close === -1) return undefined
  const numbers = line.slice(open + 1, close).match(/\d+/g)
  if (!numbers || numbers.length === 0) return undefined
  return numbers.reduce((total, raw) => total * Number(raw), 1)
}

/**
 * Names what a cell asks for, rule by rule, with the lines to look at. `large-allocation` only fires
 * when the call's own shape tuple multiplies past the floor — the rule reads what the line says rather
 * than guessing what a variable holds.
 */
export const evaluateNotebookRunRisk = (source: string): NotebookRunRiskAssessment => {
  const lines = source.split('\n')
  const hits: RunRiskHit[] = []

  for (const rule of RUN_RISK_RULES) {
    const matchedLines: number[] = []
    const excerpts: string[] = []

    lines.forEach((line, index) => {
      const isMatch =
        rule.id === 'large-allocation'
          ? rule.pattern.test(line) && (shapeElements(line) ?? 0) >= LARGE_ALLOCATION_ELEMENTS
          : rule.pattern.test(line)
      if (!isMatch) return
      matchedLines.push(index + 1)
      excerpts.push(line.trim())
    })

    if (matchedLines.length > 0) {
      hits.push({ ruleId: rule.id, ruleVersion: rule.version, lines: matchedLines, excerpts })
    }
  }

  return {
    verdict: hits.length > 0 ? 'review' : 'allow',
    hits,
    codeHash: createHash('sha256').update(source, 'utf8').digest('hex'),
    ruleSetVersion: NOTEBOOK_RUN_RISK_RULE_SET_VERSION
  }
}

/** The recipe a third party recomputes a receipt with. Printed beside the verdict, not retyped. */
export const NOTEBOOK_RUN_RISK_RECIPE = `sha256(utf8 cell source) + rule set ${NOTEBOOK_RUN_RISK_RULE_SET_VERSION} (rules: ${RUN_RISK_RULES.map((rule) => rule.id).join(', ')})`
