import { useState } from 'react'
import { PlayCircle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useLanguage } from '@/i18n'
import type { ReplayVersionResult } from '../../../../shared/artifact-replay'
import type { ArtifactVersionProvenance } from '../../../../shared/artifact-provenance'
import {
  environmentLockFilename,
  serializeEnvironmentLock
} from '../../../../shared/environment-lock'
import type {
  ArtifactReproducibilityReport,
  ReproducibilityFileOutcome
} from '../../../../shared/reproducibility'
import type {
  FileVerdict,
  NotComparableReason,
  ReplayEnvironmentComparison,
  ReplayMode,
  ReplayOrigin,
  ReplayVerdict
} from '../../../../shared/replay-verification'

// `artifacts:replay-version` is the same command the window, the remote task API and the agent all
// call — the task API's own comment says a second replay implementation is not allowed. The GUI was the
// one caller missing, so a version could be replayed from a terminal and from a paired device but not
// from the window it was produced in. This section runs that command and lays the whole result out.
//
// Two rules the shared contract insists on, kept here: the MODE and the VERDICT are separate claims (a
// re-run is evidence about reproducibility, re-reading the record is evidence about integrity — neither
// may be reported as the other), and a named refusal is never dressed up as a verdict.

type Translate = ReturnType<typeof useLanguage>['t']

const MODE_KEYS: Record<ReplayMode, string> = {
  're-run': 'ws.replay.mode.reRun',
  'record-integrity': 'ws.replay.mode.recordIntegrity'
}

const VERDICT_KEYS: Record<ReplayVerdict, string> = {
  reproduced: 'ws.replay.verdict.reproduced',
  intact: 'ws.replay.verdict.intact',
  differs: 'ws.replay.verdict.differs',
  changed: 'ws.replay.verdict.changed',
  unverifiable: 'ws.replay.verdict.unverifiable'
}

const ORIGIN_KEYS: Record<ReplayOrigin, string> = {
  executed: 'ws.replay.origin.executed',
  reconstructed: 'ws.replay.origin.reconstructed'
}

const STOPPED_KEYS: Record<string, string> = {
  'no-recorded-code': 'ws.replay.stopped.noRecordedCode',
  'version-unreadable': 'ws.replay.stopped.versionUnreadable',
  'not-configured': 'ws.replay.stopped.notConfigured'
}

// Every environment outcome gets its OWN sentence: "could not compare" (either digest absent) is not the
// same claim as "the environments differ", and a replay that never ran says nothing about the environment.
const ENVIRONMENT_KEYS: Record<Exclude<ReplayEnvironmentComparison, 'not-run'>, string> = {
  matched: 'ws.replay.environment.matched',
  drifted: 'ws.replay.environment.drifted',
  'not-recorded': 'ws.replay.environment.notRecorded',
  'not-reported': 'ws.replay.environment.notReported'
}

const NOT_COMPARABLE_KEYS: Record<NotComparableReason, string> = {
  'no-digest-recorded': 'ws.replay.reason.noDigestRecorded',
  'size-beyond-comparison-bound': 'ws.replay.reason.sizeBeyondBound',
  'app-version-mismatch': 'ws.replay.reason.appVersionMismatch',
  'unsupported-output-kind': 'ws.replay.reason.unsupportedOutputKind'
}

const verdictTone = (verdict: ReplayVerdict): 'default' | 'secondary' | 'destructive' =>
  verdict === 'reproduced' || verdict === 'intact'
    ? 'default'
    : verdict === 'unverifiable'
      ? 'secondary'
      : 'destructive'

const fileLabel = (file: FileVerdict, t: Translate): string => {
  switch (file.status) {
    case 'match':
      return t('ws.replay.file.match')
    case 'differs':
      return t('ws.replay.file.differs')
        .replace('{byte}', String(file.firstDifferingByte))
        .replace('{original}', String(file.originalBytes))
        .replace('{replay}', String(file.replayBytes))
    case 'missing':
      return t('ws.replay.file.missing')
    case 'extra':
      return t('ws.replay.file.extra')
    default:
      return t(NOT_COMPARABLE_KEYS[file.reason] as Parameters<Translate>[0])
  }
}

// 结局词在 i18n 里按「结局代码」命名，界面不翻译第二遍。
const outcomeKey = (outcome: ReproducibilityFileOutcome): string =>
  outcome === 'within-tolerance'
    ? 'within'
    : outcome === 'content-mismatch'
      ? 'content'
      : outcome === 'size-mismatch'
        ? 'size'
        : outcome === 'not-compared'
          ? 'notCompared'
          : 'identical'

// 只有「一致」是静默的；其它三种都带颜色 —— 容差内是提醒，不是通过。
const outcomeTone = (outcome: ReproducibilityFileOutcome): string =>
  outcome === 'identical'
    ? 'text-muted-foreground'
    : outcome === 'within-tolerance'
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-destructive'

type ArtifactReplaySectionProps = {
  projectId: string
  appSessionId: string
  artifactId: string
  versionId: string
  /**
   * 上一次落盘的定级（`reproduction-grade.json`，由面板的 provenance 读回）。它**不是**这一次的检查：
   * 只在本次还没检查时显示，并明确标出它是存下来的结论与检查时刻。
   */
  savedGrade?: ArtifactVersionProvenance['reproduction']
}

// 比对声明：模式与容忍度都是**人做的决定**，所以它们从这里的控件进来，而不是由应用猜一个默认值。
// 「没声明」是一个真实状态（逐字节比对），「数值但没给容忍度」是另一个（检查会把它报成未比对）——
// 界面不把这两种揉成一个。
type ComparisonMode = 'none' | 'text' | 'numeric'

const parseToleranceInput = (value: string): number | undefined => {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN
}

const ArtifactReplaySection = ({
  projectId,
  appSessionId,
  artifactId,
  versionId,
  savedGrade
}: ArtifactReplaySectionProps): React.JSX.Element => {
  const { t } = useLanguage()
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ReplayVersionResult | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const [report, setReport] = useState<ArtifactReproducibilityReport | undefined>(undefined)
  const [grading, setGrading] = useState(false)
  const [comparisonMode, setComparisonMode] = useState<ComparisonMode>('none')
  const [relativeTolerance, setRelativeTolerance] = useState('')
  const [absoluteTolerance, setAbsoluteTolerance] = useState('')
  const [producedDirectory, setProducedDirectory] = useState<string | undefined>(undefined)

  const runReplay = async (): Promise<void> => {
    setRunning(true)
    setFailure(undefined)
    try {
      const next = await window.api.artifacts.replayVersion({
        projectId,
        appSessionId,
        artifactId,
        versionId
      })
      setResult(next)
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t('ws.replay.failed'))
    } finally {
      setRunning(false)
    }
  }

  // 定级要走产品自己的检查（含隔离重跑），不是从这里根据「我们看到的结果」猜一个级别：
  // 级别由 checkReproduction 从事实推出来，窗口只负责把级别与缺口原样显示出来。
  // 声明与产出目录是这次检查的两个输入：都为空时就是「重跑一遍再比」（原来的行为）。
  const runGrade = async (): Promise<void> => {
    setGrading(true)
    setFailure(undefined)
    try {
      let declaredComparison:
        { mode: 'text' | 'numeric'; tolerance?: { relative: number; absolute: number } } | undefined
      if (comparisonMode === 'text') {
        declaredComparison = { mode: 'text' }
      } else if (comparisonMode === 'numeric') {
        const relative = parseToleranceInput(relativeTolerance)
        const absolute = parseToleranceInput(absoluteTolerance)
        if (Number.isNaN(relative) || Number.isNaN(absolute)) {
          // 打错的小数不能变成「没声明」：那会把一次输入错误读成一次「未比对」。
          setFailure(t('ws.grade.comparison.invalid'))
          return
        }
        declaredComparison =
          relative === undefined && absolute === undefined
            ? { mode: 'numeric' }
            : { mode: 'numeric', tolerance: { relative: relative ?? 0, absolute: absolute ?? 0 } }
      }

      const next = await window.api.artifacts.checkReproduction({
        projectId,
        appSessionId,
        artifactId,
        versionId,
        // 选了产出目录就比那一批文件；没选就让应用自己重跑。
        ...(producedDirectory === undefined
          ? { reexecute: true }
          : { reexecute: false, reproducedDirectory: producedDirectory }),
        ...(declaredComparison === undefined ? {} : { declaredComparison })
      })
      setReport(next)
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t('ws.grade.failed'))
    } finally {
      setGrading(false)
    }
  }

  const chooseProducedDirectory = async (): Promise<void> => {
    setFailure(undefined)
    try {
      const picked = await window.api.storage.pickDirectory()
      if (picked !== null) setProducedDirectory(picked)
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t('ws.grade.comparison.directoryFailed'))
    }
  }

  // 保存 lock：内容就是检查返回的那一份，字节由 serializeEnvironmentLock 固定下来 ——
  // 窗口不参与「哪些字段算数」的决定，否则同一份记录在两台机器上会导出两种 lock。
  const saveLock = async (): Promise<void> => {
    if (!report) return
    setFailure(undefined)
    try {
      const bytes = new TextEncoder().encode(serializeEnvironmentLock(report.environmentLock))
      const outcome = await window.api.saveBlobFile({
        suggestedName: environmentLockFilename(
          report.recipe.identity.filename,
          report.environmentLock.environment.name
        ),
        mimeType: 'application/json',
        data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      })
      if (!outcome.saved) setFailure(t('ws.grade.lock.notSaved'))
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t('ws.grade.lock.notSaved'))
    }
  }

  return (
    <div className="space-y-3" data-testid="artifact-replay">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="artifact-replay-run"
          disabled={running}
          onClick={() => void runReplay()}
        >
          <PlayCircle aria-hidden="true" />
          {running ? t('ws.replay.running') : t('ws.replay.run')}
        </Button>
        <span className="text-xs text-muted-foreground">{t('ws.replay.hint')}</span>
      </div>

      {/* 比对声明：模式是人选的，容忍度是人填的。没有默认值 —— 默认值会悄悄变成结论。 */}
      <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="artifact-comparison">
        <span className="text-muted-foreground">{t('ws.grade.comparison.title')}</span>
        <div
          role="radiogroup"
          aria-label={t('ws.grade.comparison.title')}
          className="flex flex-wrap gap-1"
        >
          {(['none', 'text', 'numeric'] as const).map((mode) => (
            <Button
              key={mode}
              type="button"
              size="sm"
              variant={comparisonMode === mode ? 'secondary' : 'ghost'}
              aria-pressed={comparisonMode === mode}
              data-testid={`artifact-comparison-mode-${mode}`}
              onClick={() => setComparisonMode(mode)}
            >
              {t(`ws.grade.comparison.mode.${mode}` as Parameters<Translate>[0])}
            </Button>
          ))}
        </div>
        {comparisonMode === 'numeric' ? (
          <>
            <label className="flex items-center gap-1 text-muted-foreground">
              {t('ws.grade.comparison.relative')}
              <input
                data-testid="artifact-comparison-relative"
                inputMode="decimal"
                className="h-7 w-24 rounded-md border border-border bg-card px-2 font-mono text-xs text-foreground"
                value={relativeTolerance}
                onChange={(event) => setRelativeTolerance(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-1 text-muted-foreground">
              {t('ws.grade.comparison.absolute')}
              <input
                data-testid="artifact-comparison-absolute"
                inputMode="decimal"
                className="h-7 w-24 rounded-md border border-border bg-card px-2 font-mono text-xs text-foreground"
                value={absoluteTolerance}
                onChange={(event) => setAbsoluteTolerance(event.target.value)}
              />
            </label>
          </>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="artifact-comparison-directory"
          onClick={() => void chooseProducedDirectory()}
        >
          {t('ws.grade.comparison.directory')}
        </Button>
      </div>
      {comparisonMode === 'numeric' &&
      relativeTolerance.trim() === '' &&
      absoluteTolerance.trim() === '' ? (
        <p data-testid="artifact-comparison-hint" className="text-xs text-muted-foreground">
          {t('ws.grade.comparison.hint')}
        </p>
      ) : null}
      {producedDirectory !== undefined ? (
        <p
          data-testid="artifact-comparison-directory-hint"
          className="text-xs text-muted-foreground"
        >
          {t('ws.grade.comparison.directoryPicked', {
            name: producedDirectory.split(/[\\/]/u).filter(Boolean).at(-1) ?? producedDirectory
          })}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2" data-testid="artifact-grade">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="artifact-grade-run"
          disabled={grading}
          onClick={() => void runGrade()}
        >
          {grading ? t('ws.grade.checking') : t('ws.grade.check')}
        </Button>
        {/* 重开面板时读回的那一次：级别与缺口照抄存下来的记录，并写明检查时刻 ——
            不冒充本次检查（本次检查一跑，下面那一块就取代它）。 */}
        {report === undefined && savedGrade?.state === 'available' ? (
          <>
            <Badge
              variant={
                savedGrade.grade === 'R2' || savedGrade.grade === 'R3' ? 'default' : 'secondary'
              }
              data-testid="artifact-grade-saved-badge"
            >
              {t(`ws.grade.level.${savedGrade.grade}` as Parameters<Translate>[0])}
            </Badge>
            {savedGrade.gaps.length > 0 ? (
              <ul
                data-testid="artifact-grade-saved-gaps"
                className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"
              >
                {savedGrade.gaps.map((gap) => (
                  <li key={gap}>{t(`ws.grade.gap.${gap}` as Parameters<Translate>[0])}</li>
                ))}
              </ul>
            ) : null}
            <span data-testid="artifact-grade-saved-at" className="text-xs text-muted-foreground">
              {t('ws.grade.savedAt', { when: savedGrade.checkedAt })}
            </span>
            {/* 更早的检查留着：级别、缺口、检查时刻三样一起出现 —— 单列一个级别会像奖章。 */}
            {savedGrade.history.length > 0 ? (
              <div
                data-testid="artifact-grade-saved-history"
                className="w-full space-y-1 text-xs text-muted-foreground"
              >
                <p>{t('ws.grade.history.title', { count: savedGrade.history.length })}</p>
                <ul className="space-y-1">
                  {savedGrade.history.map((entry, index) => (
                    <li
                      key={`${entry.checkedAt}-${index}`}
                      data-testid="artifact-grade-saved-history-entry"
                      className="flex flex-wrap items-center gap-x-2"
                    >
                      <span>{t(`ws.grade.level.${entry.grade}` as Parameters<Translate>[0])}</span>
                      {entry.gaps.length > 0 ? (
                        <span>
                          {entry.gaps
                            .map((gap) => t(`ws.grade.gap.${gap}` as Parameters<Translate>[0]))
                            .join(' · ')}
                        </span>
                      ) : null}
                      <span>{t('ws.grade.savedAt', { when: entry.checkedAt })}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
        {report !== undefined ? (
          <>
            <Badge
              variant={
                report.grade.grade === 'R2' || report.grade.grade === 'R3' ? 'default' : 'secondary'
              }
              data-testid="artifact-grade-badge"
            >
              {t(`ws.grade.level.${report.grade.grade}` as Parameters<Translate>[0])}
            </Badge>
            {/* 缺口只照抄检查给出的代码，界面不自己编句子：级别与它没证明的部分必须一起出现。 */}
            {report.grade.gaps.length > 0 ? (
              <ul
                data-testid="artifact-grade-gaps"
                className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground"
              >
                {report.grade.gaps.map((gap) => (
                  <li key={gap}>{t(`ws.grade.gap.${gap}` as Parameters<Translate>[0])}</li>
                ))}
              </ul>
            ) : null}
            {/* 环境 lock 与级别并列出现：级别说"能不能重建"，lock 是重建所需的那份事实。 */}
            <span data-testid="artifact-grade-lock" className="text-xs text-muted-foreground">
              {report.environmentLock.gaps.length === 0
                ? t('ws.grade.lock.complete')
                : t('ws.grade.lock.gaps', {
                    count: report.environmentLock.gaps.length
                  })}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="artifact-grade-lock-save"
              onClick={() => void saveLock()}
            >
              {t('ws.grade.lock.save')}
            </Button>
            {/* 逐文件比对：这是用户唯一能看到「差在容差内」与偏差大小的地方。
                结局词照抄检查给的代码，界面不自己编级别，也不把容差内说成一致。 */}
            {report.comparisons.length > 0 ? (
              <div data-testid="artifact-grade-files" className="flex w-full flex-col gap-1">
                <span className="text-xs text-muted-foreground">{t('ws.grade.files.files')}</span>
                <ul className="flex flex-col gap-1 text-xs">
                  {report.comparisons.map((comparison) => (
                    <li
                      key={`${comparison.filename}:${comparison.outcome}`}
                      data-testid="artifact-grade-file"
                      data-outcome={comparison.outcome}
                      className="flex flex-wrap items-baseline gap-x-2"
                    >
                      <span className="font-mono">{comparison.filename}</span>
                      <span className={outcomeTone(comparison.outcome)}>
                        {t(
                          `ws.grade.files.${outcomeKey(comparison.outcome)}` as Parameters<Translate>[0]
                        )}
                      </span>
                      {comparison.comparison?.maxDeviation !== undefined ? (
                        <span className="text-muted-foreground">
                          {t('ws.grade.files.deviation', {
                            index: comparison.comparison.maxDeviation.index,
                            expected: comparison.comparison.maxDeviation.expected,
                            observed: comparison.comparison.maxDeviation.observed
                          })}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {failure !== undefined ? (
        <p role="alert" data-testid="artifact-replay-failure" className="text-xs text-destructive">
          {failure}
        </p>
      ) : null}

      {result?.stopped !== undefined ? (
        <p data-testid="artifact-replay-stopped" className="text-xs text-muted-foreground">
          {t(
            (STOPPED_KEYS[result.stopped] ??
              'ws.replay.stopped.unknown') as Parameters<Translate>[0]
          )}
        </p>
      ) : null}

      {result !== undefined && result.stopped === undefined ? (
        <div className="space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2" data-testid="artifact-replay-verdict">
            <Badge variant={verdictTone(result.report.verdict)}>
              {t(VERDICT_KEYS[result.report.verdict] as Parameters<Translate>[0])}
            </Badge>
            <span className="text-muted-foreground">
              {t(MODE_KEYS[result.report.mode] as Parameters<Translate>[0])}
            </span>
            <span className="text-muted-foreground">
              {t(ORIGIN_KEYS[result.report.origin] as Parameters<Translate>[0])}
            </span>
          </div>

          {result.environment !== 'not-run' ? (
            <p data-testid="artifact-replay-environment" className="text-muted-foreground">
              {t(ENVIRONMENT_KEYS[result.environment] as Parameters<Translate>[0])}
              {result.environmentManifestChecksum !== undefined
                ? ` · ${t('ws.replay.manifestChecksum').replace(
                    '{checksum}',
                    result.environmentManifestChecksum
                  )}`
                : ''}
            </p>
          ) : null}

          <p data-testid="artifact-replay-execution" className="text-muted-foreground">
            {'skipped' in result.execution
              ? t('ws.replay.execution.skipped')
              : `${t('ws.replay.execution.summary')
                  .replace('{via}', result.execution.via)
                  .replace('{exitCode}', String(result.execution.exitCode ?? '—'))
                  .replace('{durationMs}', String(result.execution.durationMs))}${
                  result.execution.timedOut ? ` · ${t('ws.replay.execution.timedOut')}` : ''
                }`}
          </p>

          {result.report.reasons.length > 0 ? (
            <div data-testid="artifact-replay-reasons">
              <p className="font-medium">{t('ws.replay.reasons')}</p>
              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                {result.report.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div data-testid="artifact-replay-files">
            <p className="font-medium">{t('ws.replay.files')}</p>
            {result.report.files.length === 0 ? (
              <p className="mt-0.5 text-muted-foreground">{t('ws.replay.filesEmpty')}</p>
            ) : (
              <ul className="mt-0.5 space-y-0.5">
                {result.report.files.map((file) => (
                  <li key={file.path} className="flex flex-wrap items-baseline gap-2">
                    <span className="font-mono break-all">{file.path}</span>
                    <span className="text-muted-foreground">{fileLabel(file, t)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export { ArtifactReplaySection }
