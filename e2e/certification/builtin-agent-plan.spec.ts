import { expect } from '@playwright/test'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import { test } from '../fixtures/electron-app'
import { createProject } from './helpers'

// Real-window acceptance for the built-in runtime's Session Plan round (N8, #31/#32).
//
// What unit coverage could not say: that a built-in turn offers the Plan tools at all, that the plan the
// model proposes reaches the Plan card in the window, and that a click on that card really decides the
// call the turn is parked on — so the same turn continues (or stops) with the verdict it was given.
//
// The provider is a stub because no vendor emits a fixed plan on demand; everything between the request
// and the rendered card is the app's own code — the tool registry, the Plan service, the durable record,
// the projection event and the renderer surface.
//
//   1. `generate_plan` is in the tool list the app offers the model (read from the request body).
//   2. The call really parks: the card is on screen with the plan's own summary and counts, and the
//      provider has received no further request while it waits.
//   3. Approve resumes the SAME turn: the tool result the model receives names the approval and the
//      revision, and the model's next call (`update_step_status`) is accepted — which the plan service
//      only does for an interaction bound to the approved Plan Artifact Version.
//   4. Reject ends it: the model is told the plan was rejected and that nothing may run, and no step call
//      is ever offered afterwards.
//   5. A typed reply is feedback (the model may revise) or — when the human's own words are a verdict — a
//      decision the model records with `generate_plan { decision }` alone, without proposing another plan.
//   6. The plan runs to the end: three completed records in a row, each naming its own step, and the
//      durable plan reaches `completed` — at which point the running chip is gone and the plan is still
//      reachable through the composer's own "View plan" entry, where every step reads as completed.

const TASK_SUMMARY = 'Chart the treated-versus-control difference from the workspace table'
const FIRST_STEP = 'Load the table and count rows per arm'
const SECOND_STEP = 'Compute the difference in means'
const THIRD_STEP = 'Draft the two-paragraph result'
const STEP_TITLES = [FIRST_STEP, SECOND_STEP, THIRD_STEP] as const
const FINAL_APPROVED = 'The plan was approved, and the first step is recorded.'
const FINAL_COMPLETED = 'All three steps are recorded as complete, so the plan is finished.'
const FINAL_REJECTED = 'The plan was rejected, so nothing ran.'
const REVISED_SUMMARY = 'Chart the difference and check it against the arms’ medians'
const SECOND_REVISED = 'Chart the difference, note the medians, and file the write-up on its own'
const FEEDBACK = 'Split the third step into write-up and a median check.'
const SECOND_FEEDBACK = 'Also put the medians beside each arm instead of a footnote.'
const VERDICT = 'Yes, that plan is right — go ahead.'
const FINAL_REVISED = 'The revised plan was approved after your note.'
const FINAL_SECOND_REVISED = 'The second revision was approved, so the plan may run.'
const FINAL_BLOCKED = 'The plan stopped on a blocked step, so nothing else ran.'
const FINAL_SKIPPED = 'One step was skipped, and the plan is finished.'
const PROMPT = 'Plan a three-step analysis of the workspace table, then start it.'
const COMPLETE_PROMPT = 'Plan the three-step analysis and carry every step through to the end.'
const REJECT_PROMPT = 'Propose a plan for the analysis; I want to review it first.'
// After a rejection the human's next message is a new instruction in a new turn; the plan that comes out
// of it is a second proposal, not a revision of the rejected one.
const REJECT_FOLLOW_UP_PROMPT = 'Drop the last step — just compare the two arms.'
const AFTER_REJECT_SUMMARY = 'Compare the two arms and leave the write-up for later'

// The plan the stub proposes. Byte-for-byte the shape `createPlanDocumentV1` validates, so a rejection
// here would be the tool refusing bad content rather than a probe sending nonsense.
const PLAN_CONTENT = {
  task_summary: TASK_SUMMARY,
  phases: [
    {
      name: 'Analysis',
      delegations: [
        {
          name: 'Main track',
          steps: [
            { title: FIRST_STEP, description: 'Read the CSV and group the arms.' },
            { title: SECOND_STEP, description: 'Subtract the means and keep the arithmetic.' },
            { title: THIRD_STEP, description: 'Write the two paragraphs into the workspace.' }
          ]
        }
      ]
    }
  ],
  desired_outputs: ['A short written result backed by the table'],
  feasibility: {
    confidence: 'high',
    rationale: 'The table is in the workspace and needs no network.'
  }
} as const

type ProbeBody = {
  stream?: boolean
  tools?: Array<{ type?: string; function?: { name?: string } }>
  messages?: Array<{ role?: string; content?: unknown; tool_call_id?: string }>
}

type ProbeTurn = {
  tools: string[]
  toolResults: Array<{ id: string; text: string }>
}

type PlanProbe = {
  server: Server
  port: number
  turns: () => ProbeTurn[]
  toolCalls: () => string[]
  // The `block` behaviour parks between the blocked record and the repeat that must not change anything,
  // so the spec can read the durable revision before that repeat happens.
  release: () => void
}

// One stub per test. It proposes the plan on the first agent request and then answers whatever the app
// sends back, keyed on the tool result text — which is the sentence the model actually reads, so the
// reading is about that sentence and not about an internal code path.
const startPlanProvider = async (
  behaviour: {
    onFeedback?: 'revise' | 'decide'
    afterApproval?: 'first-step' | 'all-steps' | 'block' | 'skip-second'
    afterRejection?: 'revise-next-turn'
  } = {}
): Promise<PlanProbe> => {
  const turns: ProbeTurn[] = []
  const toolCalls: string[] = []
  let releaseParked: (() => void) | undefined
  const parked = new Promise<void>((resolve) => {
    releaseParked = resolve
  })
  // How many plans this probe has proposed. The approval comes back as a tool message with no
  // `tool_call_id` at all (the app composes it), so no branch here can be keyed on the call id.
  let planCalls = 0
  // How many steps this probe has had recorded as completed — the probe's own count of what it asked
  // for, which is what the next step is keyed on (same reason as `planCalls`).
  let completedSteps = 0
  // One skipped step is part of the `skip-second` walk; the first completion is followed by it, the
  // second completion ends the plan.
  let skippedSteps = 0
  // After the last completion the probe records the same terminal status once more: the service answers
  // `changed: false`, and the sentence must not claim a new record.
  let repeatedTerminal = false

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.endsWith('/chat/completions')) {
      response.writeHead(404)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let parsed: ProbeBody
      try {
        parsed = JSON.parse(raw) as ProbeBody
      } catch {
        response.writeHead(400)
        response.end()
        return
      }
      const messages = parsed.messages ?? []
      const tools = parsed.tools ?? []
      const last = messages[messages.length - 1]

      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive'
      })
      const frame = (payload: unknown): void => {
        response.write(`data: ${JSON.stringify(payload)}\n\n`)
      }
      const answer = (text: string): void => {
        frame({ choices: [{ delta: { content: text } }] })
        frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }
      const callTool = (id: string, name: string, args: Record<string, unknown>): void => {
        toolCalls.push(name)
        frame({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args) }
                  }
                ]
              }
            }
          ]
        })
        frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
        response.write('data: [DONE]\n\n')
        response.end()
      }

      // Title/summary requests carry no tool list; answering them with text keeps this probe from being
      // mistaken for a turn (the app issues them on the same provider).
      if (tools.length === 0) {
        answer('ok')
        return
      }

      const toolResult =
        last?.role === 'tool' && typeof last.content === 'string'
          ? { id: '', text: last.content }
          : undefined
      turns.push({
        tools: tools.map((tool) => tool.function?.name ?? ''),
        toolResults:
          last?.role === 'tool' ? [{ id: last.tool_call_id ?? '', text: String(last.content) }] : []
      })

      if (toolResult) {
        if (/approved the plan/i.test(toolResult.text)) {
          // Keyed on how many plans this probe has proposed, not on a running approval count: in the
          // feedback path nobody approves the first plan, so the first approval anyone gives is the
          // *revised* plan's — counting approvals would run a step there and the third case would read
          // the wrong final sentence.
          // Only the first plan executes here; the revised one ends with text, so the third case can
          // assert a second approval without a step call blurring it.
          console.log(
            `[builtin-plan] approval arrived for plan #${planCalls} (tool call id: ${toolResult.id})`
          )
          if (behaviour.afterRejection === 'revise-next-turn') {
            // The plan proposed after the rejection is a second proposal; approving it must still start its
            // first step — that step call is what says the approval landed on the new plan, not on the
            // rejected one.
            callTool('call-step-1', 'update_step_status', {
              title: FIRST_STEP,
              status: 'in_progress'
            })
            return
          }
          if (planCalls === 1) {
            // `all-steps` walks the plan to its end: the first record is already a completion, and each
            // completion unblocks the next step (the service enforces that order, so a probe that jumped
            // ahead would get a refusal instead of a count).
            // `block` starts the first step only to block it: `blocked` is only reachable from
            // `in_progress` in the service's transition table.
            callTool('call-step-1', 'update_step_status', {
              title: FIRST_STEP,
              status:
                behaviour.afterApproval === 'all-steps' || behaviour.afterApproval === 'skip-second'
                  ? 'completed'
                  : 'in_progress'
            })
            return
          }
          // A second revised proposal is its own branch: the sentence has to say which revision the
          // approval applied to, and that number is the service's, not the probe's.
          answer(planCalls >= 3 ? FINAL_SECOND_REVISED : FINAL_REVISED)
          return
        }
        if (behaviour.afterApproval === 'block') {
          // The whole blocked tail, driven off the sentences the model received:
          //   blocked record → try to move the blocked step anyway (the service must refuse and say why)
          //   refusal → try to start the next step (the service must name the unfinished prerequisite)
          //   refusal → repeat the blocked record (must be a no-op, not a claim of a new record)
          if (/Recorded "in_progress"/i.test(toolResult.text)) {
            callTool('call-step-block', 'update_step_status', {
              title: FIRST_STEP,
              status: 'blocked',
              notes: 'Arm B has no rows in the table.'
            })
            return
          }
          if (/Recorded "blocked"/i.test(toolResult.text)) {
            console.log(
              '[builtin-plan] blocked record parked; the spec reads the record before the repeat'
            )
            void parked.then(() => {
              callTool('call-step-move-blocked', 'update_step_status', {
                title: FIRST_STEP,
                status: 'completed'
              })
            })
            return
          }
          if (/is blocked; the plan needs an explicit continuation/i.test(toolResult.text)) {
            callTool('call-step-start-after-block', 'update_step_status', {
              title: SECOND_STEP,
              status: 'in_progress'
            })
            return
          }
          if (/dependencies are not satisfied/i.test(toolResult.text)) {
            callTool('call-step-repeat-blocked', 'update_step_status', {
              title: FIRST_STEP,
              status: 'blocked'
            })
            return
          }
          if (/Nothing changed/i.test(toolResult.text)) {
            answer(FINAL_BLOCKED)
            return
          }
        }
        if (behaviour.afterApproval === 'skip-second') {
          if (/Recorded "completed"/i.test(toolResult.text) && skippedSteps === 0) {
            skippedSteps += 1
            callTool('call-step-skip', 'update_step_status', {
              title: SECOND_STEP,
              status: 'skipped'
            })
            return
          }
          if (/Recorded "skipped"/i.test(toolResult.text)) {
            callTool('call-step-last', 'update_step_status', {
              title: THIRD_STEP,
              status: 'completed'
            })
            return
          }
          if (/Recorded "completed"/i.test(toolResult.text)) {
            answer(FINAL_SKIPPED)
            return
          }
        }
        if (/Recorded "completed"/i.test(toolResult.text)) {
          completedSteps += 1
          if (completedSteps < STEP_TITLES.length) {
            callTool(`call-step-${completedSteps + 1}`, 'update_step_status', {
              title: STEP_TITLES[completedSteps],
              status: 'completed'
            })
            return
          }
          if (!repeatedTerminal) {
            // The plan is terminal. Recording the same status again is legal and is a no-op; the reading
            // is the sentence the model gets for it (and, in the spec, that the revision did not move).
            repeatedTerminal = true
            callTool('call-step-repeat', 'update_step_status', {
              title: THIRD_STEP,
              status: 'completed'
            })
            return
          }
          answer(FINAL_COMPLETED)
          return
        }
        if (/Recorded "in_progress"/i.test(toolResult.text)) {
          answer(FINAL_APPROVED)
          return
        }
        if (/rejected the plan/i.test(toolResult.text)) {
          answer(FINAL_REJECTED)
          return
        }
        if (/feedback, not a decision/i.test(toolResult.text)) {
          // A typed reply is feedback, not a verdict: the honest next move is a revised proposal, which is
          // what this branch makes the model do — so the reading covers the whole loop, not just the sentence.
          // A second reply in the same turn revises again (the "two revisions in a row" path): each revision
          // is a new plan call with a different summary, so the window has to show the newest one.
          if (behaviour.onFeedback === 'decide') {
            toolCalls.push('generate_plan:decision')
            frame({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call-decision-1',
                        type: 'function',
                        function: {
                          name: 'generate_plan',
                          arguments: JSON.stringify({ decision: 'approved' })
                        }
                      }
                    ]
                  }
                }
              ]
            })
            frame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
            response.write('data: [DONE]\n\n')
            response.end()
            return
          }
          planCalls += 1
          callTool(`call-plan-${planCalls}`, 'generate_plan', {
            ...PLAN_CONTENT,
            task_summary: planCalls >= 3 ? SECOND_REVISED : REVISED_SUMMARY
          })
          return
        }
        if (/Nothing changed/i.test(toolResult.text)) {
          // The repeat of a terminal status landed in a plan that was already finished: that is the end
          // of the `all-steps` walk (the `block` walk answers its own copy of this sentence above).
          answer(FINAL_COMPLETED)
          return
        }
        console.log(`[builtin-plan] unmatched tool result: ${toolResult.text.slice(0, 300)}`)
        answer('ok')
        return
      }

      // A follow-up turn after a rejection: the human's message says what to change, so the model proposes
      // a new plan. It is a second proposal in a new turn, not a revision of the rejected one.
      if (
        behaviour.afterRejection === 'revise-next-turn' &&
        raw.includes(REJECT_FOLLOW_UP_PROMPT)
      ) {
        planCalls += 1
        callTool(`call-plan-${planCalls}`, 'generate_plan', {
          ...PLAN_CONTENT,
          task_summary: AFTER_REJECT_SUMMARY
        })
        return
      }
      // Any other request the app makes after the rejection (the runtime asks again before the turn really
      // ends) gets text, not a second plan: proposing here would park a call the human never saw.
      if (behaviour.afterRejection === 'revise-next-turn' && planCalls >= 1) {
        console.log(
          '[builtin-plan] request after the rejection without a new instruction; answering text'
        )
        answer('Nothing to add until you say what to change.')
        return
      }

      planCalls += 1
      callTool('call-plan-1', 'generate_plan', PLAN_CONTENT)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The plan probe did not bind.')
  return {
    server,
    port: address.port,
    turns: () => turns,
    toolCalls: () => toolCalls,
    release: () => releaseParked?.()
  }
}

// Point the active provider at the probe and put new sessions on the built-in runtime, through the app's
// own settings channel. `full` profile: this spec is about the Plan card, not about the permission card
// (which has its own spec), and a second card would only obscure which surface was answered.
const configureBuiltinProvider = async (
  page: import('playwright').Page,
  baseUrl: string
): Promise<void> => {
  await page.evaluate(
    async ({ url, providerName }) => {
      const bridge = globalThis as unknown as {
        api: {
          settings: {
            getSettings: () => Promise<{ providers?: Array<{ id: string; name: string }> }>
            upsertProvider: (request: unknown) => Promise<{ providers: Array<{ id: string }> }>
            setActiveProvider: (request: { id: string; model: string }) => Promise<unknown>
            setBuiltinAgent: (request: { enabled: boolean; percent: number }) => Promise<unknown>
            setDefaultPermissionProfile: (request: { profile: string }) => Promise<unknown>
          }
        }
      }
      const settings = await bridge.api.settings.getSettings()
      const existing = (settings.providers ?? []).find((item) => item.name === providerName)
      if (!existing) throw new Error('The E2E provider is not in the settings view.')
      await bridge.api.settings.upsertProvider({
        id: existing.id,
        type: 'custom',
        name: providerName,
        apiEndpoints: ['openai'],
        baseUrl: url,
        model: 'probe-model',
        key: 'probe-key'
      })
      await bridge.api.settings.setActiveProvider({ id: existing.id, model: 'probe-model' })
      await bridge.api.settings.setBuiltinAgent({ enabled: true, percent: 100 })
      await bridge.api.settings.setDefaultPermissionProfile({ profile: 'full' })
    },
    { url: baseUrl, providerName: 'Electron E2E provider' }
  )
}

const firstTurnWithTool = (probe: PlanProbe, tool: string): ProbeTurn | undefined =>
  probe.turns().find((turn) => turn.tools.includes(tool))

const toolResultFor = (probe: PlanProbe, callId: string): string => {
  for (const turn of probe.turns()) {
    const hit = turn.toolResults.find((result) => result.id === callId)
    if (hit) return hit.text
  }
  return ''
}

// The sentence the model last received that matches `pattern`. Used where the app composes the tool
// message itself and therefore carries no call id — the text is the reading, the id is not.
const lastToolResultMatching = (probe: PlanProbe, pattern: RegExp): string => {
  let found = ''
  for (const turn of probe.turns()) {
    for (const result of turn.toolResults) {
      if (pattern.test(result.text)) found = result.text
    }
  }
  return found
}

type PlanRead = {
  found: boolean
  lifecycle?: string
  approval?: string
  revision?: number
  completed?: number
  steps?: number
  requiresExplicitContinuation?: boolean
  states?: Record<string, { status?: string }>
}

// The durable plan, read through the app's own bridge (`api.acp.getPlanProjection`) — the same call the
// window makes before it paints a Plan surface, so these numbers come from the record rather than from a
// string on screen. A session is resolved by project because `createProject` hands back the project id.
const readPlanProjection = async (
  page: import('playwright').Page,
  projectId: string
): Promise<PlanRead> =>
  page.evaluate(async (owner) => {
    const { api } = globalThis as unknown as {
      api: {
        sessions: { loadAll: () => Promise<unknown> }
        acp: {
          getPlanProjection: (projectId: string, sessionId: string) => Promise<unknown>
        }
      }
    }
    const raw = await api.sessions.loadAll()
    const sessions = (
      Array.isArray(raw) ? raw : ((raw as { sessions?: unknown[] }).sessions ?? [])
    ) as Array<{ id: string; projectId?: string }>
    const session = sessions.find((candidate) => candidate.projectId === owner)
    if (!session) return { found: false as const }
    const plan = (await api.acp.getPlanProjection(owner, session.id)) as {
      lifecycle?: string
      approval?: string
      revision?: number
      requiresExplicitContinuation?: boolean
      counts?: { completed?: number; steps?: number }
      stepStates?: Record<string, { status?: string }>
    } | null
    if (!plan) return { found: true as const, lifecycle: 'none' }
    return {
      found: true as const,
      lifecycle: plan.lifecycle,
      approval: plan.approval,
      revision: plan.revision,
      completed: plan.counts?.completed,
      steps: plan.counts?.steps,
      requiresExplicitContinuation: plan.requiresExplicitContinuation,
      states: plan.stepStates
    }
  }, projectId)

test.setTimeout(420_000)

test('a built-in turn proposes a plan, and the card’s Approve decides the call it is parked on', async ({
  app
}) => {
  const probe = await startPlanProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    await createProject(page, 'Built-in plan round')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    // --- the tool is offered, and the plan reaches the window's own card -----------------------------
    const card = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })

    const offered = firstTurnWithTool(probe, 'generate_plan')
    expect(offered, 'the built-in turn must offer generate_plan').toBeTruthy()
    console.log(`[builtin-plan] tools offered: ${(offered?.tools ?? []).join(', ')}`)
    expect(offered?.tools).toEqual(
      expect.arrayContaining(['generate_plan', 'update_step_status', 'read', 'write'])
    )

    const cardText = ((await card.innerText()) ?? '').replace(/\s+/g, ' ')
    console.log(`[builtin-plan] card on screen: ${cardText.slice(0, 240)}`)
    // The counts are computed from the document the model sent, so they prove the card is showing this
    // plan and not a placeholder.
    expect(cardText).toContain('1 phase')
    expect(cardText).toContain('3 steps')
    expect(cardText).toContain('high')

    // The call is parked: nothing has come back to the model while the card waits. A tool that returned
    // early would have produced a second request by now.
    await page.waitForTimeout(3_000)
    expect(probe.turns().length).toBe(1)

    // --- Approve decides the parked call, and the same turn continues --------------------------------
    const approve = card.getByRole('button', { name: 'Approve', exact: true })
    await expect(approve).toBeVisible()
    await approve.click()

    await expect(bodies.nth(0)).toContainText(FINAL_APPROVED, { timeout: 180_000 })

    const approvedResult = toolResultFor(probe, 'call-plan-1')
    console.log(`[builtin-plan] approved result to the model: ${approvedResult.slice(0, 240)}`)
    expect(approvedResult).toMatch(/approved/i)
    // The revision is the plan service's own number — a stub cannot produce it. It is 2 here, not 1:
    // generation created revision 1 and the decision itself is the second revision of the plan artifact.
    expect(approvedResult).toMatch(/revision 2/)

    // The step call was accepted by the plan service, which only accepts it for an interaction bound to
    // the approved Plan Artifact Version — so this is the reading that the approval really bound the turn.
    expect(probe.toolCalls()).toContain('update_step_status')
    const stepResult = toolResultFor(probe, 'call-step-1')
    console.log(`[builtin-plan] step result to the model: ${stepResult.slice(0, 200)}`)
    expect(stepResult).toContain('Recorded "in_progress"')
    expect(stepResult).toContain(FIRST_STEP)
    // The counts come from the durable projection: three steps, none completed yet, one now running.
    expect(stepResult).toContain('0 of 3 steps are complete')

    // The card is resolved and the transcript keeps a running plan chip instead of the approval surface.
    const chip = page.getByRole('button', { name: /Open plan, step 0 of 3/ })
    await expect(chip).toBeVisible({ timeout: 30_000 })
    console.log('[builtin-plan] plan chip visible after approval')
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a rejected plan stops the turn: the model is told nothing may run', async ({ app }) => {
  const probe = await startPlanProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    await createProject(page, 'Built-in plan rejection')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(REJECT_PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const card = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })
    const dismiss = card.getByRole('button', { name: 'Dismiss', exact: true })
    await expect(dismiss).toBeVisible()
    await dismiss.click()

    await expect(bodies.nth(0)).toContainText(FINAL_REJECTED, { timeout: 180_000 })

    const rejectedResult = toolResultFor(probe, 'call-plan-1')
    console.log(`[builtin-plan] rejected result to the model: ${rejectedResult.slice(0, 240)}`)
    expect(rejectedResult).toMatch(/rejected/i)
    // Nothing was executed: no step call was ever offered after the rejection.
    expect(probe.toolCalls()).not.toContain('update_step_status')
    expect(probe.toolCalls().filter((name) => name === 'generate_plan')).toHaveLength(1)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a typed reply is routed as feedback, and the model can propose a revised plan from it', async ({
  app
}) => {
  const probe = await startPlanProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    await createProject(page, 'Built-in plan feedback')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const firstCard = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(firstCard).toBeVisible({ timeout: 180_000 })

    // Type into the card rather than pressing a verdict button: this is the path that had unit coverage
    // only, and it goes through `respond({feedback})` — a different service method from approve/reject.
    const response = firstCard.locator('textarea')
    await expect(response).toBeVisible()
    await response.fill(FEEDBACK)
    await firstCard.getByRole('button', { name: 'Send', exact: true }).click()

    // The model is told what it is: a reply, not a decision — and that it may not run anything yet.
    const card = page
      .locator('article')
      .filter({ has: page.getByText(REVISED_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })
    const feedbackResult = toolResultFor(probe, 'call-plan-1')
    console.log(`[builtin-plan] feedback routed to the model: ${feedbackResult.slice(0, 260)}`)
    expect(feedbackResult).toContain(FEEDBACK)
    expect(feedbackResult).toMatch(/feedback, not a decision/i)
    expect(feedbackResult).toContain('generate_plan')

    // The revised proposal is a new revision of the plan artifact, and it carries the new summary.
    const revisedCardText = ((await card.innerText()) ?? '').replace(/\s+/g, ' ')
    console.log(`[builtin-plan] revised card: ${revisedCardText.slice(0, 200)}`)
    expect(revisedCardText).toContain(REVISED_SUMMARY)
    expect(revisedCardText).toContain('3 steps')

    await card.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(bodies.nth(0)).toContainText(FINAL_REVISED, { timeout: 180_000 })
    const approvedAgain = toolResultFor(probe, 'call-plan-2')
    console.log(`[builtin-plan] second approval: ${approvedAgain.slice(0, 200)}`)
    expect(approvedAgain).toMatch(/approved/i)
    // Revision 3 is the service's own count across this loop: generation 1, the typed reply's decision 2,
    // the revised generation 3 — so the click approved the revised artifact version, not the first plan.
    expect(approvedAgain).toMatch(/revision 3/)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a typed verdict is recorded as a decision, and no second plan is proposed', async ({
  app
}) => {
  const probe = await startPlanProvider({ onFeedback: 'decide' })
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    await createProject(page, 'Built-in plan typed verdict')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const card = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })

    // The human says yes in their own words. The app routes any typed reply as feedback (the same
    // sentence as the third case), and the model is licensed to record it as a verdict with
    // `generate_plan { decision }` alone — the branch that had unit coverage only.
    const response = card.locator('textarea')
    await expect(response).toBeVisible()
    await response.fill(VERDICT)
    await card.getByRole('button', { name: 'Send', exact: true }).click()

    await expect(bodies.nth(0)).toContainText(FINAL_APPROVED, { timeout: 180_000 })

    const decided = lastToolResultMatching(probe, /approved the plan/i)
    console.log(`[builtin-plan] verdict recorded: ${decided.slice(0, 220)}`)
    expect(decided).toMatch(/approved the plan/i)
    // The model recorded the verdict on the plan already on the table instead of proposing another one:
    // `generate_plan` fired once with content, and once with a decision and no content.
    expect(probe.toolCalls().filter((name) => name === 'generate_plan')).toHaveLength(1)
    expect(probe.toolCalls()).toContain('generate_plan:decision')

    // The recorded verdict unblocked the turn: the step call was accepted, and the card resolved.
    const stepResult = lastToolResultMatching(probe, /Recorded "in_progress"/i)
    console.log(`[builtin-plan] step after the recorded verdict: ${stepResult.slice(0, 160)}`)
    expect(stepResult).toContain(FIRST_STEP)
    const chip = page.getByRole('button', { name: /Open plan, step 0 of 3/ })
    await expect(chip).toBeVisible({ timeout: 30_000 })
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a plan run to its end is recorded as completed, and the finished plan keeps its steps readable', async ({
  app
}) => {
  const probe = await startPlanProvider({ afterApproval: 'all-steps' })
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    const projectId = await createProject(page, 'Built-in plan completion')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(COMPLETE_PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const card = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })
    await card.getByRole('button', { name: 'Approve', exact: true }).click()

    await expect(bodies.nth(0)).toContainText(FINAL_COMPLETED, { timeout: 240_000 })

    // --- the model's own view: three records, each naming its step, with the count climbing -----------
    // Plus one repeat of a terminal status, which the service answers without changing anything.
    expect(probe.toolCalls().filter((name) => name === 'update_step_status')).toHaveLength(4)
    const repeatResult = lastToolResultMatching(probe, /Nothing changed/i)
    console.log(`[builtin-plan] repeat after the plan finished: ${repeatResult.slice(0, 200)}`)
    expect(repeatResult).toContain(`step "${THIRD_STEP}" is already completed`)
    expect(repeatResult).toContain('3 of 3 steps are complete')
    const counted = STEP_TITLES.map((title) => {
      const result = lastToolResultMatching(probe, new RegExp(`for step "${title}"`))
      console.log(`[builtin-plan] record for "${title}": ${result.slice(0, 200)}`)
      return result
    })
    for (const [index, result] of counted.entries()) {
      expect(result).toContain('Recorded "completed"')
      expect(result).toContain(`${index + 1} of 3 steps are complete`)
    }

    // --- the durable plan, read through the app's own bridge ------------------------------------------
    let planRead: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          planRead = await readPlanProjection(page, projectId)
          return planRead.lifecycle
        },
        { timeout: 60_000 }
      )
      .toBe('completed')
    console.log(
      `[builtin-plan] durable plan: lifecycle=${planRead.lifecycle} ` +
        `${planRead.completed}/${planRead.steps} complete`
    )
    expect(planRead.completed).toBe(3)
    expect(planRead.steps).toBe(3)
    expect(planRead.states?.[SECOND_STEP]?.status).toBe('completed')

    // --- the window: a finished plan leaves no running chip ------------------------------------------
    // The chip is for approved/running/interrupted plans only; a terminal plan drops it so the transcript
    // does not keep advertising work that is done.
    await expect(page.getByRole('button', { name: /Open plan, step/ })).toHaveCount(0)

    // --- and the plan is still reachable, through the composer's own entry ----------------------------
    await page.locator('[data-testid="composer-plus-trigger"]').click()
    const viewPlan = page.locator('[data-testid="menu-view-plan"]')
    await expect(viewPlan).toBeVisible({ timeout: 30_000 })
    console.log(`[builtin-plan] view-plan entry: ${((await viewPlan.innerText()) ?? '').trim()}`)
    expect(await viewPlan.innerText()).toContain('3/3')
    await viewPlan.click()

    // The preview renders each step from the same durable projection, so a step left unrecorded would
    // still read "not started" here — these three labels are the window's reading of the finish.
    for (const title of STEP_TITLES) {
      await expect(page.locator(`[aria-label="${title} status: completed"]`)).toBeVisible({
        timeout: 60_000
      })
    }

    // A turn that ran to its end releases its prompt interaction before the window is told about it, so the
    // composer must be usable again. This is the send-path half of the same guard the rejection path carries.
    await page.keyboard.press('Escape')
    await page.locator('[data-perf="composer-input"]').fill('probe')
    await expect(page.locator('[data-perf="composer-send"]').first()).toBeEnabled({
      timeout: 20_000
    })
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('two revisions in a row: the second one replaces the card, and its revision number matches the record', async ({
  app
}) => {
  const probe = await startPlanProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    const projectId = await createProject(page, 'Built-in plan second revision')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const firstCard = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(firstCard).toBeVisible({ timeout: 180_000 })
    await firstCard.locator('textarea').fill(FEEDBACK)
    await firstCard.getByRole('button', { name: 'Send', exact: true }).click()

    // First revision replaces the card.
    const revisedCard = page
      .locator('article')
      .filter({ has: page.getByText(REVISED_SUMMARY, { exact: true }) })
      .first()
    await expect(revisedCard).toBeVisible({ timeout: 180_000 })

    // A second note in the same turn: the gateway must keep the loop open, and the model answers with a
    // third plan — each revision is a real plan call, not the same proposal relabelled.
    await revisedCard.locator('textarea').fill(SECOND_FEEDBACK)
    await revisedCard.getByRole('button', { name: 'Send', exact: true }).click()

    const secondCard = page
      .locator('article')
      .filter({ has: page.getByText(SECOND_REVISED, { exact: true }) })
      .first()
    await expect(secondCard).toBeVisible({ timeout: 180_000 })
    const secondCardText = ((await secondCard.innerText()) ?? '').replace(/\s+/g, ' ')
    console.log(`[builtin-plan] second revision on screen: ${secondCardText.slice(0, 200)}`)
    expect(secondCardText).toContain('3 steps')

    expect(probe.toolCalls().filter((name) => name === 'generate_plan')).toHaveLength(3)

    await secondCard.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(bodies.nth(0)).toContainText(FINAL_SECOND_REVISED, { timeout: 180_000 })

    // The sentence names a revision; the record owns that number. Asserting the two agree is the point —
    // a stub could write any number here, and only the service knows which artifact version was approved.
    const approval = lastToolResultMatching(probe, /approved the plan \(revision \d+\)/i)
    console.log(`[builtin-plan] approval of the second revision: ${approval.slice(0, 220)}`)
    const spokenRevision = Number(/revision (\d+)/.exec(approval)?.[1])
    expect(Number.isFinite(spokenRevision)).toBe(true)

    let planRead: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          planRead = await readPlanProjection(page, projectId)
          return planRead.revision
        },
        { timeout: 60_000 }
      )
      .toBe(spokenRevision)
    console.log(
      `[builtin-plan] record after the second revision: revision=${planRead.revision} ` +
        `lifecycle=${planRead.lifecycle} ${planRead.completed}/${planRead.steps} complete`
    )
    expect(planRead.lifecycle).toBe('approved')
    expect(planRead.completed).toBe(0)
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a blocked step stops the plan, and repeating its record changes nothing', async ({ app }) => {
  const probe = await startPlanProvider({ afterApproval: 'block' })
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    const projectId = await createProject(page, 'Built-in plan blocked step')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(COMPLETE_PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const card = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })
    await card.getByRole('button', { name: 'Approve', exact: true }).click()

    // The turn is parked between the blocked record and the repeat on purpose: the revision has to be
    // read before the repeat, otherwise "the repeat did not bump it" cannot be said.
    await expect
      .poll(async () => lastToolResultMatching(probe, /Recorded "blocked"/i), { timeout: 120_000 })
      .not.toBe('')
    let atBlock: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          atBlock = await readPlanProjection(page, projectId)
          return atBlock.lifecycle
        },
        { timeout: 60_000 }
      )
      .toBe('blocked')
    console.log(
      `[builtin-plan] at the block: lifecycle=${atBlock.lifecycle} revision=${atBlock.revision} ` +
        `completed=${atBlock.completed}/${atBlock.steps}`
    )
    const revisionAtBlock = atBlock.revision
    expect(atBlock.completed).toBe(0)
    expect(atBlock.states?.[FIRST_STEP]?.status).toBe('blocked')
    probe.release()

    await expect(bodies.nth(0)).toContainText(FINAL_BLOCKED, { timeout: 180_000 })

    // --- what the model read, in the order the service said it --------------------------------------
    const blockedRecord = lastToolResultMatching(probe, /Recorded "blocked"/i)
    console.log(`[builtin-plan] blocked record: ${blockedRecord.slice(0, 220)}`)
    expect(blockedRecord).toContain(FIRST_STEP)
    // A blocked step is not a completed one: the count does not include it.
    expect(blockedRecord).toContain('0 of 3 steps are complete')

    // Moving a blocked step is refused, and the refusal names the thing that is missing (a human's
    // explicit continuation) instead of just saying the transition was invalid.
    const refusedMove = lastToolResultMatching(
      probe,
      /is blocked; the plan needs an explicit continuation/i
    )
    console.log(`[builtin-plan] refusal when moving the blocked step: ${refusedMove.slice(0, 260)}`)
    expect(refusedMove).toContain(FIRST_STEP)
    expect(refusedMove).toContain('authorized by the user')
    expect(refusedMove).toContain('invalid-transition')

    // Starting the next step is refused too, and that refusal names the unfinished prerequisite.
    const refusedStart = lastToolResultMatching(probe, /dependencies are not satisfied/i)
    console.log(`[builtin-plan] refusal when starting the next step: ${refusedStart.slice(0, 260)}`)
    expect(refusedStart).toContain('earlier steps in this delegation are not finished')
    expect(refusedStart).toContain(FIRST_STEP)

    // Repeating a terminal status is legal, is a no-op, and says so — it must not read as a new record.
    const repeat = lastToolResultMatching(probe, /Nothing changed/i)
    console.log(`[builtin-plan] repeat of the blocked record: ${repeat.slice(0, 220)}`)
    expect(repeat).toContain(`step "${FIRST_STEP}" is already blocked`)
    expect(repeat).not.toContain('Recorded')

    // --- the durable record: blocked, not complete, and the repeat did not move the revision --------
    let finalRead: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          finalRead = await readPlanProjection(page, projectId)
          return finalRead.lifecycle
        },
        { timeout: 60_000 }
      )
      .toBe('blocked')
    console.log(
      `[builtin-plan] durable plan after the block: lifecycle=${finalRead.lifecycle} ` +
        `revision=${finalRead.revision} ${finalRead.completed}/${finalRead.steps} complete ` +
        `requiresExplicitContinuation=${finalRead.requiresExplicitContinuation}`
    )
    expect(finalRead.revision).toBe(revisionAtBlock)
    expect(finalRead.completed).toBe(0)
    // A blocked plan is a terminal outcome: the steps the block left behind are `not_run`, so there is
    // nothing the runtime may continue implicitly — a further step needs a new plan, not a continuation.
    expect(finalRead.requiresExplicitContinuation).toBe(false)
    expect(finalRead.states?.[FIRST_STEP]?.status).toBe('blocked')
    expect(finalRead.states?.[SECOND_STEP]?.status).toBe('not_run')

    // --- the window: a terminal plan leaves no running chip, and the blocked step is legible ---------
    await expect(page.getByRole('button', { name: /Open plan, step/ })).toHaveCount(0)
    await page.locator('[data-testid="composer-plus-trigger"]').click()
    const viewPlan = page.locator('[data-testid="menu-view-plan"]')
    await expect(viewPlan).toBeVisible({ timeout: 30_000 })
    console.log(
      `[builtin-plan] view-plan entry after the block: ${((await viewPlan.innerText()) ?? '').trim()}`
    )
    expect(await viewPlan.innerText()).toContain('0/3')
    await viewPlan.click()

    await expect(page.locator(`[aria-label="${FIRST_STEP} status: blocked"]`)).toBeVisible({
      timeout: 60_000
    })
    // The note the model wrote with the blocked record is on the card, not only in the record.
    await expect(page.getByText('Arm B has no rows in the table.')).toBeVisible()
    // Steps the block made unreachable read as "not run" — the window's own word for a step that was
    // never allowed to start, which is not the same claim as "not started".
    await expect(page.locator(`[aria-label="${SECOND_STEP} status: not run"]`)).toBeVisible()
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a skipped step counts as finished and is labelled as skipped', async ({ app }) => {
  const probe = await startPlanProvider({ afterApproval: 'skip-second' })
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    const projectId = await createProject(page, 'Built-in plan skipped step')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(COMPLETE_PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const card = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(card).toBeVisible({ timeout: 180_000 })
    await card.getByRole('button', { name: 'Approve', exact: true }).click()

    await expect(bodies.nth(0)).toContainText(FINAL_SKIPPED, { timeout: 240_000 })

    const skippedRecord = lastToolResultMatching(probe, /Recorded "skipped"/i)
    console.log(`[builtin-plan] skipped record: ${skippedRecord.slice(0, 220)}`)
    expect(skippedRecord).toContain(SECOND_STEP)
    // `skipped` counts as finished, so the count moves even though nothing was computed.
    expect(skippedRecord).toContain('2 of 3 steps are complete')

    let planRead: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          planRead = await readPlanProjection(page, projectId)
          return planRead.lifecycle
        },
        { timeout: 60_000 }
      )
      .toBe('completed')
    console.log(
      `[builtin-plan] durable plan after the skip: lifecycle=${planRead.lifecycle} ` +
        `${planRead.completed}/${planRead.steps} complete`
    )
    expect(planRead.completed).toBe(3)
    expect(planRead.states?.[SECOND_STEP]?.status).toBe('skipped')

    // The window labels it as skipped — not as completed, which would be a false claim about the work.
    await page.locator('[data-testid="composer-plus-trigger"]').click()
    const viewPlan = page.locator('[data-testid="menu-view-plan"]')
    await expect(viewPlan).toBeVisible({ timeout: 30_000 })
    expect(await viewPlan.innerText()).toContain('3/3')
    await viewPlan.click()
    await expect(page.locator(`[aria-label="${SECOND_STEP} status: skipped"]`)).toBeVisible({
      timeout: 60_000
    })
    await expect(page.locator(`[aria-label="${FIRST_STEP} status: completed"]`)).toBeVisible()
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a revised plan can still be rejected: nothing runs, and the record says rejected', async ({
  app
}) => {
  const probe = await startPlanProvider()
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    const projectId = await createProject(page, 'Built-in plan revision rejected')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const firstCard = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(firstCard).toBeVisible({ timeout: 180_000 })
    await firstCard.locator('textarea').fill(FEEDBACK)
    await firstCard.getByRole('button', { name: 'Send', exact: true }).click()

    // The revised plan is the one on the table now, and it is a NEW parked call (call-plan-2): the first
    // one was already answered with feedback, so rejecting this one has to decide the second proposal.
    const revisedCard = page
      .locator('article')
      .filter({ has: page.getByText(REVISED_SUMMARY, { exact: true }) })
      .first()
    await expect(revisedCard).toBeVisible({ timeout: 180_000 })
    const dismiss = revisedCard.getByRole('button', { name: 'Dismiss', exact: true })
    await expect(dismiss).toBeVisible()
    await dismiss.click()

    await expect(bodies.nth(0)).toContainText(FINAL_REJECTED, { timeout: 180_000 })

    const rejectedRevised = toolResultFor(probe, 'call-plan-2')
    console.log(`[builtin-plan] revised plan rejected: ${rejectedRevised.slice(0, 240)}`)
    expect(rejectedRevised).toMatch(/rejected/i)
    expect(rejectedRevised).toContain('Do not execute it')
    // A rejection after a revision is still a rejection: no step call was ever offered.
    expect(probe.toolCalls()).not.toContain('update_step_status')
    expect(probe.toolCalls().filter((name) => name === 'generate_plan')).toHaveLength(2)

    // --- the durable record owns the verdict, not the card ------------------------------------------
    let planRead: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          planRead = await readPlanProjection(page, projectId)
          return planRead.approval
        },
        { timeout: 60_000 }
      )
      .toBe('rejected')
    console.log(
      `[builtin-plan] durable plan after the revised rejection: approval=${planRead.approval} ` +
        `lifecycle=${planRead.lifecycle} ${planRead.completed}/${planRead.steps} complete`
    )
    expect(planRead.lifecycle).toBe('rejected')
    expect(planRead.completed).toBe(0)

    // A rejected plan is terminal: no running chip, and the composer keeps the plan readable.
    await expect(page.getByRole('button', { name: /Open plan, step/ })).toHaveCount(0)
    await expect(revisedCard.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
    // Rejecting the revised plan ends that turn; the composer must be usable again (the turn's prompt
    // interaction is released, and the release has to reach this window as a published snapshot).
    await page.locator('[data-perf="composer-input"]').fill('probe')
    await expect(page.locator('[data-perf="composer-send"]').first()).toBeEnabled({
      timeout: 20_000
    })
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})

test('a rejected plan is replaced in the next turn, and the replacement is what approval starts', async ({
  app
}) => {
  const probe = await startPlanProvider({ afterRejection: 'revise-next-turn' })
  try {
    let page = await app.completeOnboarding()
    page = await app.configureFakeAgent()
    await configureBuiltinProvider(page, `http://127.0.0.1:${probe.port}`)
    page = await app.restart()
    const projectId = await createProject(page, 'Built-in plan rejected then replaced')
    await page.bringToFront()

    const bodies = page.locator('[data-slot="assistant-message-body"]')
    await page.locator('[data-perf="composer-input"]').fill(REJECT_PROMPT)
    await page.locator('[data-perf="composer-send"]').first().click()

    const firstCard = page
      .locator('article')
      .filter({ has: page.getByText(TASK_SUMMARY, { exact: true }) })
      .first()
    await expect(firstCard).toBeVisible({ timeout: 180_000 })
    await firstCard.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await expect(bodies.nth(0)).toContainText(FINAL_REJECTED, { timeout: 180_000 })

    // The rejected plan is terminal and nothing ran.
    let afterReject: PlanRead = { found: false }
    await expect
      .poll(
        async () => {
          afterReject = await readPlanProjection(page, projectId)
          return afterReject.approval
        },
        { timeout: 60_000 }
      )
      .toBe('rejected')
    console.log(
      `[builtin-plan] after the rejection: approval=${afterReject.approval} ` +
        `lifecycle=${afterReject.lifecycle} revision=${afterReject.revision} ` +
        `${afterReject.completed}/${afterReject.steps}`
    )
    expect(probe.toolCalls()).not.toContain('update_step_status')
    console.log(`[builtin-plan] turns after the rejection: ${probe.turns().length}`)

    // --- the next turn: a new instruction, and a plan that is a second proposal ----------------------
    // The composer unlocks only once the turn that carried the rejection has really ended. That turn holds
    // a prompt interaction lease which the runtime releases in its `finally`; the release reaches this window
    // only as a published snapshot, and a release that was never published left the send control disabled
    // for the rest of the session's life (measured 2026-12-14). Waiting for the control here guards that —
    // but only after typing: `canSendMessage` also requires a non-empty draft (`!docIsEmpty(draftDoc)`), so
    // an empty composer disables Send whatever the turn state is. Typing first turns this into a read of
    // the lock, not of the draft.
    const send = page.locator('[data-perf="composer-send"]').first()
    const composer = page.locator('[data-perf="composer-input"]')
    await composer.fill(REJECT_FOLLOW_UP_PROMPT)
    await expect(send).toBeEnabled({ timeout: 60_000 })
    await send.click()

    const replacementCard = page
      .locator('article')
      .filter({ has: page.getByText(AFTER_REJECT_SUMMARY, { exact: true }) })
      .first()
    await expect(replacementCard).toBeVisible({ timeout: 180_000 })
    expect(probe.toolCalls().filter((name) => name === 'generate_plan')).toHaveLength(2)

    await replacementCard.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(bodies.last()).toContainText(FINAL_APPROVED, { timeout: 180_000 })

    // The approval landed on the replacement: the first step of the *new* plan was accepted, which the
    // service only does for an interaction bound to that plan's approved version.
    const approved = lastToolResultMatching(probe, /approved the plan/i)
    console.log(`[builtin-plan] replacement approved: ${approved.slice(0, 200)}`)
    expect(approved).toMatch(/approved the plan/i)
    expect(lastToolResultMatching(probe, /Recorded "in_progress"/i)).toContain(
      `Recorded "in_progress" for step "${FIRST_STEP}"`
    )

    let afterApproval: PlanRead = { found: false }
    // Poll on BOTH fields: `approved` lands while the turn that recorded step 1 is still finishing, and
    // read before it settles the projection still says `in_progress` (measured on the Windows lane
    // 2026-12-29: the approval poll resolved and the lifecycle assertion read in_progress). Wait for the
    // settled pair, then keep the lifecycle assertion below — it is the claim that the turn is over.
    await expect
      .poll(
        async () => {
          afterApproval = await readPlanProjection(page, projectId)
          return `${afterApproval.approval}/${afterApproval.lifecycle}`
        },
        { timeout: 60_000 }
      )
      .toBe('approved/interrupted')
    console.log(
      `[builtin-plan] durable plan after the replacement was approved: approval=${afterApproval.approval} ` +
        `lifecycle=${afterApproval.lifecycle} revision=${afterApproval.revision} ` +
        `${afterApproval.completed}/${afterApproval.steps}`
    )
    // The replacement was approved and its first step recorded in progress; the turn that recorded it is
    // over, so the projection reads `interrupted` — the app's own reading of "approved, unfinished, no live
    // turn". `in_progress` here would mean a turn is still running.
    expect(afterApproval.lifecycle).toBe('interrupted')
    expect(afterApproval.completed).toBe(0)
    // A replacement in a later turn is a new version of the plan, so the revision moved past the rejected one.
    expect(afterApproval.revision).toBeGreaterThan(afterReject.revision ?? 0)

    await expect(page.getByRole('button', { name: 'Open plan, step 0 of 3' })).toBeVisible()
  } finally {
    await new Promise<void>((resolve) => probe.server.close(() => resolve()))
  }
})
