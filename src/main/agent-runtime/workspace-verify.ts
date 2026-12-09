// Where the built-in agent's `verify` command comes from.
//
// `verify` is only honest when the workspace says how it checks itself: a tool that guesses is a tool that
// reports "all clear" for a project it never ran (the note on `verifyCommand` in tools.ts). So the oracle
// is a declaration the workspace carries, and this module reads exactly that one file:
//
//   <root>/.purescience/verify.json     { "command": "npm run check" }
//
// Three states, and they are not the same thing:
//  * `declared`  — a command the tool will actually run;
//  * `absent`    — nothing declared; `verify` stays unconfigured and says so;
//  * `invalid`   — a declaration exists but cannot be used (bad JSON, empty command). This is a defect the
//                  user can fix in one line, so it travels back with the reason instead of being dropped —
//                  "silently treated as absent" is how a check quietly stops happening.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Path of the declaration, relative to the workspace root. Named in errors so the reader can fix it. */
export const VERIFY_DECLARATION_PATH = '.purescience/verify.json'

// A command line, not a file: long enough for any real check, short enough that a mangled file cannot
// become a megabyte of shell text in the transcript.
const MAX_COMMAND_LENGTH = 500

export type VerifyCommandResolution =
  | { readonly kind: 'declared'; readonly command: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid'; readonly problem: string }

const invalid = (problem: string): VerifyCommandResolution => ({ kind: 'invalid', problem })

const parseDeclaration = (raw: string): VerifyCommandResolution => {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return invalid(`${VERIFY_DECLARATION_PATH} is not valid JSON (${(error as Error).message})`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return invalid(`${VERIFY_DECLARATION_PATH} must be a JSON object with a "command" string`)
  }
  const command = (parsed as { command?: unknown }).command
  if (typeof command !== 'string') {
    return invalid(`${VERIFY_DECLARATION_PATH} has no "command" string`)
  }
  const trimmed = command.trim()
  if (trimmed === '') {
    return invalid(`${VERIFY_DECLARATION_PATH} declares an empty command`)
  }
  if (trimmed.length > MAX_COMMAND_LENGTH) {
    return invalid(
      `${VERIFY_DECLARATION_PATH} declares a command longer than ${MAX_COMMAND_LENGTH} characters`
    )
  }
  if (trimmed.includes('\u0000')) {
    return invalid(`${VERIFY_DECLARATION_PATH} declares a command containing a NUL byte`)
  }
  return { kind: 'declared', command: trimmed }
}

/**
 * Reads the workspace's check-command declaration.
 *
 * Never throws: a missing file is `absent`, and every read/parse failure is `invalid` with the reason. The
 * caller decides what to do with that — a turn must not die because a declaration is malformed.
 */
export const resolveVerifyCommand = async (root: string): Promise<VerifyCommandResolution> => {
  let raw: string
  try {
    raw = await readFile(join(root, VERIFY_DECLARATION_PATH), 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { kind: 'absent' }
    return invalid(`${VERIFY_DECLARATION_PATH} could not be read (${(error as Error).message})`)
  }
  return parseDeclaration(raw)
}
