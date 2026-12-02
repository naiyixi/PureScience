import { expect } from '@playwright/test'
import { test } from '../fixtures/electron-app'
import { createProject, sendPrompt } from './helpers'

// B1 (v2.1.0): a notebook cell the risk review flags must ASK before it runs, on the same approval card
// the agent's tool calls use, and declining must mean the cell never ran.
//
// How this is driven, and why in that shape: the RUN goes through the app's own preload bridge — the same
// call the notebook pane's run control makes, with `source: 'user'`, which is the origin the review keys
// on. Everything that DECIDES the outcome is the real window: the card is rendered by the real UI and the
// decline is a click on the card's own deny control. The premise the spec asserts instead of assuming is
// that the review ran BEFORE the runtime was provisioned: declining must leave no run record at all, so
// the cell cannot have reached a kernel.
const PROBE_CODE = "import shutil\nshutil.rmtree('probe-dir')"

test('a flagged notebook cell asks on the approval card, and declining means it never ran', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  // configureFakeAgent relaunches the app, so it hands back the NEW page: keeping the old handle here is
  // what made the first version of this spec die with "page, context or browser has been closed".
  page = await app.configureFakeAgent()
  await createProject(page, 'Notebook run risk')
  await sendPrompt(page, 'Create a provenance artifact.', 'Artifact provenance verified', 90_000)

  // A real session, taken from the app's own list — the review keys on the request's origin, and the
  // notebook services resolve a session by its id plus its own cwd.
  const session = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: { sessions: { loadAll: () => Promise<unknown> } }
    }
    const loaded = (await bridge.api.sessions.loadAll()) as
      { sessions?: Array<{ id?: string; cwd?: string }> } | Array<{ id?: string; cwd?: string }>
    const list = Array.isArray(loaded) ? loaded : (loaded.sessions ?? [])
    const found = list.find((entry) => typeof entry.cwd === 'string' && entry.cwd !== '')
    return { id: found?.id ?? '', cwd: found?.cwd ?? '' }
  })
  expect(session.id).not.toBe('')

  // The project name every notebook call must carry: resolved through the app's own reference path (the
  // one the pane uses) instead of this spec inventing one.
  const projectName = await page.evaluate(
    async ({ sessionId, workspaceCwd }) => {
      const bridge = globalThis as unknown as {
        api: {
          notebook: {
            getReference: (
              request: Record<string, unknown>
            ) => Promise<{ projectName?: string } | null>
          }
        }
      }
      const reference = await bridge.api.notebook.getReference({ sessionId, workspaceCwd })
      return reference?.projectName ?? ''
    },
    { sessionId: session.id, workspaceCwd: session.cwd }
  )
  expect(projectName).not.toBe('')

  // Fire the flagged cell. Deliberately not awaited: the point of this spec is what happens while the
  // approval is pending, and the call only settles (by being refused) after the decision.
  await page.evaluate(
    ({ sessionId, workspaceCwd, projectName, code }) => {
      const bridge = globalThis as unknown as {
        api: { notebook: { execute: (request: Record<string, unknown>) => Promise<unknown> } }
      }
      void bridge.api.notebook
        .execute({ sessionId, workspaceCwd, projectName, code, language: 'python', source: 'user' })
        .catch((error: unknown) => {
          console.log(`[b1-risk] execute was refused with: ${String(error)}`)
          return undefined
        })
    },
    { sessionId: session.id, workspaceCwd: session.cwd, projectName, code: PROBE_CODE }
  )

  // The card has to name WHAT fired and WHERE — a sentence like "something is risky" is not reviewable.
  const review = page.getByTestId('notebook-risk-review')
  await expect(review).toBeVisible({ timeout: 60_000 })
  await expect(review).toContainText('deletes files')
  await expect(review).toContainText('fs-delete')
  // Line 2, not 1: the cell starts with an import, and the review points at the line that acts.
  await expect(review).toContainText('line 2')
  await expect(review).toContainText('shutil.rmtree')

  // Decline through the card's own control, as a user would.
  await page.getByTestId('deny-button').click()
  await expect(review).toHaveCount(0, { timeout: 30_000 })

  // Nothing ran: a declined cell leaves NO run record (a half-trusted record of a refused run would be
  // worse than none), which also proves the review preceded provisioning — no kernel was ever started.
  const runs = await page.evaluate(
    async ({ sessionId, workspaceCwd }) => {
      const bridge = globalThis as unknown as {
        api: {
          notebook: {
            state: (
              request: Record<string, unknown>
            ) => Promise<{ runs?: Array<{ script?: string }> }>
          }
        }
      }
      const state = await bridge.api.notebook.state({ sessionId, workspaceCwd })
      return (state.runs ?? []).map((run) => run.script ?? '')
    },
    { sessionId: session.id, workspaceCwd: session.cwd }
  )
  expect(runs.filter((script) => script.includes('rmtree'))).toEqual([])
})

// The two effects a reader cannot see in the outputs — outbound traffic, and code built at run time —
// are the ones the W5 acceptance names explicitly. This case drives a cell that does both and asserts
// the card names each rule (in words, with its machine id) before anything runs.
const EFFECTS_PROBE = [
  'import requests',
  "requests.get('https://example.org/probe')",
  "exec('total = 1 + 1')"
].join('\n')

test('a cell that reaches the network and evaluates a string asks for both, by name', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, 'Notebook run risk effects')
  await sendPrompt(page, 'Create a provenance artifact.', 'Artifact provenance verified', 90_000)

  const { sessionId, workspaceCwd } = await page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: { sessions: { loadAll: () => Promise<unknown> } }
    }
    const loaded = (await bridge.api.sessions.loadAll()) as
      { sessions?: Array<{ id?: string; cwd?: string }> } | Array<{ id?: string; cwd?: string }>
    const list = Array.isArray(loaded) ? loaded : (loaded.sessions ?? [])
    const found = list.find((entry) => typeof entry.cwd === 'string' && entry.cwd !== '')
    return { sessionId: found?.id ?? '', workspaceCwd: found?.cwd ?? '' }
  })
  expect(sessionId).not.toBe('')

  const projectName = await page.evaluate(
    async ({ sessionId: id, workspaceCwd: cwd }) => {
      const bridge = globalThis as unknown as {
        api: {
          notebook: {
            getReference: (
              request: Record<string, unknown>
            ) => Promise<{ projectName?: string } | null>
          }
        }
      }
      const reference = await bridge.api.notebook.getReference({ sessionId: id, workspaceCwd: cwd })
      return reference?.projectName ?? ''
    },
    { sessionId, workspaceCwd }
  )
  expect(projectName).not.toBe('')

  await page.evaluate(
    ({ sessionId: id, workspaceCwd: cwd, projectName: name, code }) => {
      const bridge = globalThis as unknown as {
        api: { notebook: { execute: (request: Record<string, unknown>) => Promise<unknown> } }
      }
      void bridge.api.notebook
        .execute({
          sessionId: id,
          workspaceCwd: cwd,
          projectName: name,
          code,
          language: 'python',
          source: 'user'
        })
        .catch((error: unknown) => {
          console.log(`[b1-risk-effects] execute was refused with: ${String(error)}`)
          return undefined
        })
    },
    { sessionId, workspaceCwd, projectName, code: EFFECTS_PROBE }
  )

  const review = page.getByTestId('notebook-risk-review')
  await expect(review).toBeVisible({ timeout: 60_000 })
  await expect(review).toContainText('2 rules fired')
  await expect(review).toContainText('reaches the network')
  await expect(review).toContainText('network-access')
  await expect(review).toContainText('evaluates code built from a string')
  await expect(review).toContainText('dynamic-eval')
  // The line each rule fired on, not just the rule: an import is line 1 and asks for nothing.
  await expect(review).toContainText('requests.get')
  await expect(review).toContainText("exec('total = 1 + 1')")

  await page.getByTestId('deny-button').click()
  await expect(review).toHaveCount(0, { timeout: 30_000 })

  const runs = await page.evaluate(
    async ({ sessionId: id, workspaceCwd: cwd }) => {
      const bridge = globalThis as unknown as {
        api: {
          notebook: {
            state: (
              request: Record<string, unknown>
            ) => Promise<{ runs?: Array<{ script?: string }> }>
          }
        }
      }
      const state = await bridge.api.notebook.state({ sessionId: id, workspaceCwd: cwd })
      return (state.runs ?? []).map((run) => run.script ?? '')
    },
    { sessionId, workspaceCwd }
  )
  // Declined ⇒ nothing ran, and no half-trusted record of a refused run exists.
  expect(runs.filter((script) => script.includes('example.org'))).toEqual([])
})
