// Shared parameter tolerance for REST connectors whose `fields`-style selector rejects unknown names.
//
// Measured 2026-12-29 (PB-17, real run T1): a model asked UniProt for `date_entry_modified` /
// `entry_type` it had no way to know, and UniProt answered HTTP 400 for the WHOLE request, so the
// caller burned four round trips before guessing an accepted set. The same shape is shared by every
// field-selecting endpoint (UniProt TSV, ClinicalTrials `fields`, …): a wrong name is a hard error
// rather than a silently missing column.
//
// Two defences live here so each descriptor only supplies its own alias table and error grammar:
//   1. `aliasFieldNames` maps the names a model reaches for first onto the ones the endpoint accepts.
//   2. `withFieldRecovery` runs the request; when the endpoint's error names fields that were actually
//      sent, those fields are dropped and the request is repeated once, reporting what was dropped.
// A failure that names nothing we sent (network, auth, a different 400) is rethrown untouched so the
// caller still sees the real cause.

export type FieldRecoveryRequest<T> = {
  fields: string[]
  request: (fields: string[]) => Promise<T>
  // Returns the field names the endpoint rejected, read out of its error body; [] when the failure is
  // something else (in which case the error is rethrown).
  rejectedFields: (error: unknown) => string[]
}

export type FieldRecoveryOutcome<T> = {
  result: T
  fields: string[]
  dropped: string[]
}

// Trim, map through the alias table (case-insensitive key match), and dedupe while keeping the
// caller's order — the order of `fields` is the column order the caller expects back.
export function aliasFieldNames(
  fields: readonly string[],
  aliases: Readonly<Record<string, string>>
): string[] {
  const out: string[] = []
  for (const raw of fields) {
    const name = raw.trim()
    if (name === '') continue
    const mapped = aliases[name.toLowerCase()] ?? name
    if (!out.includes(mapped)) out.push(mapped)
  }
  return out
}

// Builds the "which names did this error reject" reader from the endpoint's own error grammar, e.g.
// UniProt's `Invalid fields parameter value '<name>'` → capture group 1 is the name.
export function fieldRejectorFromPattern(pattern: RegExp): (error: unknown) => string[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const global = new RegExp(pattern.source, flags)
  return (error: unknown): string[] => {
    const text = error instanceof Error ? error.message : String(error)
    const found: string[] = []
    for (const match of text.matchAll(global)) {
      if (match[1] !== undefined) found.push(match[1])
    }
    return found
  }
}

// Runs `request`, dropping endpoint-named rejected fields and retrying once. Bounded by the fields it
// was given: each retry must remove at least one field, so it can never loop forever. When nothing
// usable is left, the original error is rethrown rather than sending an empty selector.
export async function withFieldRecovery<T>(
  options: FieldRecoveryRequest<T>
): Promise<FieldRecoveryOutcome<T>> {
  const dropped: string[] = []
  // Each retry removes at least one field, so the recursion is bounded by the fields given.
  const attempt = async (fields: string[]): Promise<FieldRecoveryOutcome<T>> => {
    try {
      const result = await options.request(fields)
      return { result, fields, dropped: [...dropped] }
    } catch (error) {
      const rejected = options.rejectedFields(error)
      const remaining = fields.filter((name) => !rejected.includes(name))
      // Only a rejection that names fields we sent, and leaves at least one, is worth a retry.
      if (rejected.length === 0 || remaining.length === fields.length || remaining.length === 0) {
        throw error
      }
      for (const name of fields) if (rejected.includes(name)) dropped.push(name)
      return attempt(remaining)
    }
  }
  return attempt(options.fields)
}
