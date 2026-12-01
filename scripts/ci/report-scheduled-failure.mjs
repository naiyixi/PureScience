/* eslint-disable @typescript-eslint/explicit-function-return-type */

// Opens, refreshes or closes the single tracking issue for the scheduled regression lane.
//
// A daily lane that only turns a badge red gets ignored: nobody is watching the Actions tab at 03:17
// UTC. Routing an unstable-or-failing scheduled run into one deduplicated issue means the signal
// survives in the place the team actually reads, and closing it when the lane goes green keeps the
// issue honest instead of leaving a stale red thread open forever.
//
// Usage (CI):
//   node scripts/ci/report-scheduled-failure.mjs \
//     --lane vitest=${{ needs.vitest_stability.result }} \
//     --lane e2e=${{ needs.e2e_stability.result }} \
//     --event "${{ github.event_name }}" \
//     --run-url "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
//
// The decision is exported (decideScheduledFailureAction) so tests can pin every branch without
// touching the GitHub API.

const DEFAULT_LABEL = 'ci-scheduled-failure'
const ISSUE_TITLE = 'Scheduled regression lane is failing'

// Outcomes that mean "the job produced no reading". `abandoned` is what this repository's runs have
// actually reported for a job that sat in the queue and never received a runner (see issue #77:
// `e2e`: abandoned, `perf_leak`: abandoned, `steps=0`). They still open the issue — silence must not
// be reported as success — but they are not evidence about test stability, and saying so is the
// difference between "a test is flaky" and "nothing ran".
const UNMEASURED_OUTCOMES = new Set(['abandoned', 'cancelled', 'skipped', 'neutral', 'stale'])

/**
 * Splits lane results into the two things a reader has to tell apart.
 * @param {Record<string, string>} lanes
 * @returns {{ failed: [string, string][], unmeasured: [string, string][] }}
 */
export function classifyScheduledLanes(lanes) {
  const failed = []
  const unmeasured = []
  for (const entry of Object.entries(lanes)) {
    const [, outcome] = entry
    if (outcome === 'success') continue
    if (UNMEASURED_OUTCOMES.has(outcome)) unmeasured.push(entry)
    else failed.push(entry)
  }
  return { failed, unmeasured }
}

/**
 * A run that produced no reading at all is worth one automatic retry: the daily lane exists to take a
 * measurement, and a queue that never handed out a runner is not an answer. Bounded on purpose —
 * only the `schedule` event may re-dispatch, so the retry it starts (a `workflow_dispatch` run) cannot
 * re-dispatch itself. A real failure never re-dispatches: that needs a person, not more runner time.
 * @param {{ lanes: Record<string, string>, eventName?: string }} input
 */
export function shouldRedispatch({ lanes, eventName }) {
  const { failed, unmeasured } = classifyScheduledLanes(lanes)
  if (unmeasured.length === 0) return false
  if (failed.length > 0) return false
  return eventName === 'schedule'
}

/**
 * @param {{ lanes: Record<string, string>, openIssues: { number: number }[], runUrl?: string }} input
 * @returns {{ action: 'create' | 'comment' | 'close' | 'none', issueNumber?: number, title?: string, body?: string }}
 */
export function decideScheduledFailureAction({ lanes, openIssues, runUrl }) {
  const { failed, unmeasured } = classifyScheduledLanes(lanes)

  if (failed.length + unmeasured.length > 0) {
    const summary = [...failed, ...unmeasured]
      .map(([lane, outcome]) => `- \`${lane}\`: **${outcome}**`)
      .join('\n')
    const lines = [
      `The scheduled regression lane reported ${failed.length + unmeasured.length} unhealthy job${
        failed.length + unmeasured.length === 1 ? '' : 's'
      }:`,
      '',
      summary,
      '',
      `Run: ${runUrl ?? '(run url unavailable)'}`
    ]

    if (unmeasured.length > 0) {
      lines.push(
        '',
        '**Read the outcomes separately.** `failure` and `timed_out` are readings about the suite.',
        `${unmeasured.map(([lane]) => `\`${lane}\``).join(', ')} produced no reading at all: a job that`,
        'never got a runner is reported as `abandoned`/`cancelled`, which is an infrastructure outcome,',
        'not a stability finding. This lane re-dispatches itself once from the schedule trigger for exactly',
        'that case; if this run was itself a re-dispatch, no further retry will happen and the next',
        'scheduled run is the next reading.'
      )
    }

    if (failed.length > 0) {
      lines.push(
        '',
        'Reproduce locally with the same strictness the lane uses:',
        '',
        '```bash',
        'npm test -- --retry=1 --reporter=default --reporter=./scripts/ci/flaky-tests-reporter.mjs',
        'node scripts/ci/check-flaky-tests.mjs flaky-tests.json',
        'npm run build:e2e && npm run test:e2e:journey -- --fail-on-flaky-tests',
        '```',
        '',
        'A test that passes only after a retry is reported here on purpose: the retry is what keeps',
        'ordinary CI green, so this lane is the only place the instability is visible.'
      )
    }

    const body = lines.join('\n')

    if (openIssues.length > 0) {
      return { action: 'comment', issueNumber: openIssues[0].number, body }
    }

    return { action: 'create', title: ISSUE_TITLE, body }
  }

  if (openIssues.length > 0) {
    return {
      action: 'close',
      issueNumber: openIssues[0].number,
      body: `Back to green: every scheduled lane job succeeded.\n\nRun: ${runUrl ?? '(run url unavailable)'}`
    }
  }

  return { action: 'none' }
}

/** @returns {Record<string, string>} */
export function parseLaneArguments(argv) {
  const lanes = {}
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--lane') continue
    const value = argv[index + 1] ?? ''
    const separator = value.indexOf('=')
    if (separator <= 0) continue
    lanes[value.slice(0, separator)] = value.slice(separator + 1)
    index += 1
  }
  return lanes
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`

if (isMain) {
  const { appendFileSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')

  const argv = process.argv.slice(2)
  const labelIndex = argv.indexOf('--label')
  const label = labelIndex >= 0 ? (argv[labelIndex + 1] ?? DEFAULT_LABEL) : DEFAULT_LABEL
  const runUrlIndex = argv.indexOf('--run-url')
  const runUrl = runUrlIndex >= 0 ? argv[runUrlIndex + 1] : undefined
  const eventIndex = argv.indexOf('--event')
  const eventName = eventIndex >= 0 ? (argv[eventIndex + 1] ?? 'unknown') : 'unknown'
  const lanes = parseLaneArguments(argv)

  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' })
  const openIssues = JSON.parse(
    gh([
      'issue',
      'list',
      '--label',
      label,
      '--state',
      'open',
      '--json',
      'number,title',
      '--limit',
      '5'
    ])
  )

  const decision = decideScheduledFailureAction({ lanes, openIssues, runUrl, eventName })
  console.log(`[scheduled-regression] lanes=${JSON.stringify(lanes)} action=${decision.action}`)

  if (decision.action === 'create') {
    gh(['issue', 'create', '--title', decision.title, '--body', decision.body, '--label', label])
  } else if (decision.action === 'comment') {
    gh(['issue', 'comment', String(decision.issueNumber), '--body', decision.body])
  } else if (decision.action === 'close') {
    gh(['issue', 'comment', String(decision.issueNumber), '--body', decision.body])
    gh(['issue', 'close', String(decision.issueNumber)])
  }

  // The step below reads this to decide whether to ask for one more run. Written even when it is
  // `false`, so a missing output can never be read as "maybe".
  const redispatch = shouldRedispatch({ lanes, eventName })
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `redispatch=${redispatch}\n`)
  }
  console.log(`[scheduled-regression] redispatch=${redispatch} event=${eventName}`)
}
