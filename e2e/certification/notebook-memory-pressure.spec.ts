import { readFileSync } from 'node:fs'

import { expect, type Page } from '@playwright/test'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV } from '../../src/main/notebook/memory-pressure'
import { createProject, sendPrompt } from './helpers'
import {
  PACK_LOCK,
  createManagedEnv,
  hasCuratedPack,
  micromambaSeedEnv,
  seedInstanceCache
} from './managed-runtime-seed'

// N27 / W5 — the notebook's memory admission, read off a real window.
//
// The 12-02 audit called this feature present and a 12-03 recheck found it absent: `runtime-binding.ts`
// admits writes, not memory, and the notebook run path had no memory reading at all. What exists now is a
// level read from the platform (macOS: `kern.memorystatus_vm_pressure_level`; Linux: `MemAvailable`), a
// refusal in main for the user's own runs, and this dialog — the two honest answers being "run anyway"
// (the same run re-sent with `memoryPressureAcknowledged`) and "cancel" (nothing was provisioned).
//
// The lane cannot make a healthy box be out of memory, so it forces the READING through a named test
// seam (`PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE=warn`) scoped to this file. That is a controlled
// seam, not evidence of a real low-memory machine: what it proves is the path from main's refusal to the
// dialog to the acknowledged retry. The platform readers themselves are covered by
// `src/main/notebook/memory-pressure.test.ts` with injected readings.
//
// The kernel is real: the curated pack is hard-linked into the isolated instance and built offline, so
// the acknowledged retry genuinely executes and the run record is the app's own.

const CODE = 'memory_pressure_probe = 41 + 1'

let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    ...micromambaSeedEnv(),
    [NOTEBOOK_MEMORY_PRESSURE_OVERRIDE_ENV]: 'warn'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

test.setTimeout(900_000)

type RunView = { script: string; status: string }

const readRuns = async (page: Page): Promise<RunView[] | null> =>
  page.evaluate(async () => {
    const bridge = globalThis as unknown as {
      api: {
        notebook: {
          state: (request: Record<string, unknown>) => Promise<{
            runs?: Array<{ script?: string; status?: string }>
          }>
          getReference: (
            request: Record<string, unknown>
          ) => Promise<{ projectName?: string } | null>
        }
        sessions: { loadAll: () => Promise<unknown> }
      }
    }
    const loaded = (await bridge.api.sessions.loadAll()) as
      { sessions?: Array<{ id?: string; cwd?: string }> } | Array<{ id?: string; cwd?: string }>
    const list = Array.isArray(loaded) ? loaded : (loaded.sessions ?? [])
    const found = list.find((entry) => typeof entry.cwd === 'string' && entry.cwd !== '')
    if (!found?.id || !found.cwd) return null
    const reference = await bridge.api.notebook.getReference({
      sessionId: found.id,
      workspaceCwd: found.cwd
    })
    const projectName = reference?.projectName ?? ''
    if (!projectName) return null
    const state = await bridge.api.notebook.state({
      sessionId: found.id,
      workspaceCwd: found.cwd,
      projectName
    })
    return (state.runs ?? []).map((run) => ({
      script: run.script ?? '',
      status: run.status ?? ''
    }))
  })

test('a pressured notebook run waits for the reader, and runs the same cell when they say go', async ({
  app
}) => {
  test.skip(!hasCuratedPack(), 'no curated pack on this machine')

  let page = await app.completeOnboarding()
  seedInstanceCache(app.storageRoot, readFileSync(PACK_LOCK, 'utf8'))
  createManagedEnv(app.storageRoot, PACK_LOCK)
  page = await app.configureFakeAgent()

  await createProject(page, 'Notebook memory pressure')
  await sendPrompt(page, 'Run a python cell.', 'Python cell ran.', 180_000)

  await expect(page.getByTestId('kernel-notebook-pane')).toBeAttached({ timeout: 60_000 })
  await page.getByTestId('workspace-preview-toggle').click()
  await expect(page.getByTestId('kernel-notebook-pane')).toBeVisible({ timeout: 30_000 })

  const terminal = page.getByTestId('kernel-terminal-input')
  await expect(terminal).toBeEnabled({ timeout: 120_000 })
  const dialog = page.getByTestId('notebook-memory-pressure-dialog')

  // First ask: the run is refused in main, and the window says so instead of leaving a click that
  // appears to do nothing.
  await terminal.fill(CODE)
  await terminal.press('Enter')
  await expect(dialog).toBeVisible({ timeout: 60_000 })
  console.log(`[n27] dialog says: ${JSON.stringify(await dialog.innerText())}`)

  // Cancel: nothing ran. The assertion is on THIS cell's script, because the fixture's own agent run
  // is already in the history and "no runs at all" would be a claim about the fixture.
  await page.getByTestId('notebook-memory-pressure-cancel').click()
  await expect(dialog).toHaveCount(0, { timeout: 30_000 })
  const afterCancel = await readRuns(page)
  expect(afterCancel).not.toBeNull()
  expect((afterCancel ?? []).filter((run) => run.script.trim() === CODE)).toEqual([])
  console.log('[n27] cancel: the cell was never sent to the kernel')

  // Second ask, this time "run anyway": the same cell is re-sent with the acknowledgement and really
  // executes — the reading is the app's own run record, not the disappearance of a dialog.
  await terminal.fill(CODE)
  await terminal.press('Enter')
  await expect(dialog).toBeVisible({ timeout: 60_000 })
  await page.getByTestId('notebook-memory-pressure-run-anyway').click()
  await expect(dialog).toHaveCount(0, { timeout: 30_000 })

  await expect
    .poll(
      async () => {
        const runs = await readRuns(page)
        const mine = (runs ?? []).filter((run) => run.script.trim() === CODE)
        return mine.map((run) => run.status).join(',')
      },
      { timeout: 180_000, intervals: [1_000, 2_000, 5_000] }
    )
    .toBe('completed')

  // A confirmed run is a run, not a refusal echoed into the strip.
  const strip = page.getByTestId('kernel-terminal')
  await expect(strip).not.toContainText('NOTEBOOK_MEMORY_PRESSURE')
  console.log('[n27] confirm: the same cell ran and completed')
})
