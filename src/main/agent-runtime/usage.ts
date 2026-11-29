// Usage accounting for the built-in runtime.
//
// Two rules: a turn that reports no usage is recorded as "unknown", never as zero (a zero in a cost table
// reads as free); and the ledger keeps per-provider and per-model totals separately, because a session that
// silently switches provider is exactly the case where an aggregate hides what was spent.

export type UsageReport = {
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
}

export type UsageSample = {
  provider: string
  model: string
  turn: number
  at: number
  // Absent when the provider did not report usage — not the same as zero.
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
}

export type UsageSlice = {
  key: string
  turns: number
  reportedTurns: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
}

export type UsageSnapshot = {
  turns: number
  unreportedTurns: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  byProvider: UsageSlice[]
  byModel: UsageSlice[]
}

const addTo = (slices: Map<string, UsageSlice>, key: string, sample: UsageSample): void => {
  const slice = slices.get(key) ?? {
    key,
    turns: 0,
    reportedTurns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0
  }
  slice.turns += 1
  if (sample.inputTokens !== undefined || sample.outputTokens !== undefined)
    slice.reportedTurns += 1
  slice.inputTokens += sample.inputTokens ?? 0
  slice.outputTokens += sample.outputTokens ?? 0
  slice.cachedInputTokens += sample.cachedInputTokens ?? 0
  slices.set(key, slice)
}

export class UsageLedger {
  private readonly samples: UsageSample[] = []

  record(sample: UsageSample): void {
    this.samples.push({ ...sample })
  }

  // Deliberately a snapshot, not a live view: the UI reads it on a tick and must not be able to mutate the
  // ledger through the object it was handed.
  snapshot(): UsageSnapshot {
    const byProvider = new Map<string, UsageSlice>()
    const byModel = new Map<string, UsageSlice>()
    let unreported = 0
    for (const sample of this.samples) {
      addTo(byProvider, sample.provider, sample)
      addTo(byModel, `${sample.provider}/${sample.model}`, sample)
      if (sample.inputTokens === undefined && sample.outputTokens === undefined) unreported += 1
    }

    const fold = (slices: Map<string, UsageSlice>): UsageSlice[] =>
      [...slices.values()]
        .map((slice) => ({ ...slice }))
        .sort(
          (left, right) =>
            right.inputTokens + right.outputTokens - (left.inputTokens + left.outputTokens)
        )

    const totals = fold(byProvider).reduce(
      (accumulator, slice) => ({
        input: accumulator.input + slice.inputTokens,
        output: accumulator.output + slice.outputTokens,
        cached: accumulator.cached + slice.cachedInputTokens
      }),
      { input: 0, output: 0, cached: 0 }
    )

    return {
      turns: this.samples.length,
      unreportedTurns: unreported,
      inputTokens: totals.input,
      outputTokens: totals.output,
      cachedInputTokens: totals.cached,
      byProvider: fold(byProvider),
      byModel: fold(byModel)
    }
  }

  // One line per provider for the status bar: `deepseek/deepseek-v4 12 turns 1.2k in / 3.4k out`.
  summaryLines(): string[] {
    const snapshot = this.snapshot()
    return snapshot.byModel.map(
      (slice) =>
        `${slice.key} ${slice.turns} turn(s) ${formatTokens(slice.inputTokens)} in / ${formatTokens(slice.outputTokens)} out` +
        (slice.reportedTurns < slice.turns
          ? ` (${slice.turns - slice.reportedTurns} unreported)`
          : '')
    )
  }
}

export const formatTokens = (value: number): string =>
  value >= 1_000 ? `${(value / 1_000).toFixed(1)}k` : `${value}`

export const usageFromReport = (
  report: UsageReport
): Pick<UsageSample, 'inputTokens' | 'outputTokens' | 'cachedInputTokens'> => ({
  ...(report.inputTokens === undefined ? {} : { inputTokens: report.inputTokens }),
  ...(report.outputTokens === undefined ? {} : { outputTokens: report.outputTokens }),
  ...(report.cachedInputTokens === undefined ? {} : { cachedInputTokens: report.cachedInputTokens })
})
