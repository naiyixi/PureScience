// Turning a checker's output into something a model can act on.
//
// cline feeds IDE diagnostics back after every edit; the effect is not "the model sees more text" but "the
// model sees the same short list a human would". A raw `tsc` run is hundreds of lines of context the model
// then has to parse itself — and paying tokens for the parse it will do anyway is the expensive way round.
//
// So: one line per problem, `path:line message`, deduplicated, capped, and the cap is stated. No file is
// invented: if a checker prints a message without a location, the location stays unknown.

export type Diagnostic = { path?: string; line?: number; message: string }

export type DiagnosticsReport = {
  diagnostics: Diagnostic[]
  total: number
}

const MAX_DIAGNOSTICS = 20

// `src/a.ts(12,5): error TS2322: Type 'x' is not assignable`
const TYPESCRIPT = /^(.+?)\((\d+),(\d+)\):\s+(?:error|warning)\s+(?:TS\d+:\s*)?(.+)$/
// `src/a.ts:12:5 - error TS2322: …`
const TYPESCRIPT_DASH = /^(\S+?):(\d+):(\d+)\s+-\s+(?:error|warning)\s+(?:TS\d+:\s*)?(.+)$/
// `  12:5  error  'x' is assigned a value but never used  no-unused-vars`
const ESLINT_LINE = /^\s+(\d+):(\d+)\s+(?:error|warning)\s+(.+?)(?:\s{2,}\S+)?$/
// `path/to/file.ts: an error message` (a location-less checker, one file at a time)
const FILE_HEADER = /^(\/\S+|\S+\/\S+|\S+\.\w+)$/

const normalize = (message: string): string => message.replace(/\s+/g, ' ').trim()

export const parseDiagnostics = (
  output: string,
  limit: number = MAX_DIAGNOSTICS
): DiagnosticsReport => {
  const diagnostics: Diagnostic[] = []
  const seen = new Set<string>()
  let file: string | undefined

  const add = (diagnostic: Diagnostic): void => {
    const key = `${diagnostic.path ?? ''}:${diagnostic.line ?? ''}:${diagnostic.message}`
    if (seen.has(key)) return
    seen.add(key)
    diagnostics.push(diagnostic)
  }

  for (const raw of output.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.trim() === '') continue

    const typescript = TYPESCRIPT.exec(line) ?? undefined
    if (typescript) {
      add({ path: typescript[1], line: Number(typescript[2]), message: normalize(typescript[4]) })
      continue
    }
    const typescriptDash = TYPESCRIPT_DASH.exec(line)
    if (typescriptDash) {
      add({
        path: typescriptDash[1],
        line: Number(typescriptDash[2]),
        message: normalize(typescriptDash[4])
      })
      continue
    }
    if (!/^\s/.test(line) && FILE_HEADER.test(line)) {
      // eslint's stylish reporter prints the file on its own line and the problems indented under it.
      file = line.trim()
      continue
    }
    const eslint = ESLINT_LINE.exec(line)
    if (eslint) {
      add({ path: file, line: Number(eslint[1]), message: normalize(eslint[3]) })
      continue
    }
    if (/^\s*(error|warning)\b/i.test(line)) {
      add({ path: file, message: normalize(line) })
    }
  }

  return {
    diagnostics: diagnostics.slice(0, Math.max(0, limit)),
    total: diagnostics.length
  }
}

export const formatDiagnostics = (report: DiagnosticsReport): string =>
  report.diagnostics
    .map((diagnostic) => {
      const where = diagnostic.path ?? '(no file)'
      const line = diagnostic.line === undefined ? '' : `:${diagnostic.line}`
      return `${where}${line} ${diagnostic.message}`
    })
    .join('\n')
