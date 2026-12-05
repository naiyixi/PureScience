import { expect } from '@playwright/test'
import type { Page } from 'playwright'

import { test } from '../fixtures/electron-app'
import { scopeEnvironmentToThisSpec } from '../fixtures/spec-environment'
import { createProject, sendPrompt } from './helpers'

/**
 * P3 acceptance: a tool call that failed before producing anything still names the tool and says why.
 *
 * Measured on this machine's real sessions (2026-12-01): hermes wrote 22 failed tool activities whose
 * reason was an empty string, so the transcript showed a red row with no explanation; the row also read
 * the generic "Tool activity" instead of saying which tool died. Both halves are read here from a real
 * window:
 *
 *   1. the row is identified by the provider's own tool name (`_meta.toolName`), not the generic label;
 *   2. opening the row shows a reason that is non-empty and names the same tool;
 *   3. after a relaunch the same reason is still there — it was persisted, not only held in memory.
 *
 * The fixture's failed call carries an empty title and no output — the shape the two adapters send when a
 * call dies before producing anything. `src/main/acp/runtime-events.ts` fills that gap with "The agent
 * reported this call as failed without any output (<tool>)." and the transcript falls back to the provider
 * tool name for the row. Both are exercised through the packaged app here, not through the unit that
 * computes them.
 */

const PROJECT_NAME = 'Failed tool row'
const PROMPT = 'Run the failing tool fixture.'
const REPLY = 'The failing tool fixture has finished.'
const TOOL_NAME = 'write_file'

// Tool events from another spec's lane would add rows and make "exactly one row" unreadable; pin zero
// here and hand the next file back whatever the lane set.
let restoreEnvironment = (): void => {}

test.beforeAll(() => {
  restoreEnvironment = scopeEnvironmentToThisSpec({
    PURESCIENCE_E2E_FAILED_TOOL: '1',
    PURESCIENCE_E2E_TOOL_EVENTS: '0'
  })
})

test.afterAll(() => {
  restoreEnvironment()
})

test.setTimeout(300_000)

// The newest turn's activity group stays open; an older one folds. Opening the header when no row is on
// screen keeps this spec independent of which rule is in force.
const revealToolRows = async (page: Page): Promise<void> => {
  if ((await page.locator('[data-testid="tool-chip"]').count()) > 0) return

  const header = page.locator('[data-testid="tool-group-header"]').first()
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}

type FailedRowReading = {
  /** Text on the row itself — what a reader sees without opening anything. */
  row: string
  /** Text of the opened detail panel, empty when the row could not be opened. */
  panel: string
  /** Rendered nodes whose whole text is the generic label. Must be 0. */
  genericLabels: number
}

const readFailedRow = async (page: Page): Promise<FailedRowReading> => {
  await revealToolRows(page)
  const chips = page.locator('[data-testid="tool-chip"]')
  await expect(chips).toHaveCount(1, { timeout: 30_000 })

  const row = ((await chips.first().innerText()) ?? '').replace(/\s+/g, ' ').trim()

  // Only an expandable row can carry the reason; the older shape was a dead-end chip.
  const canExpand = await chips.first().evaluate((node) => node.getAttribute('aria-expanded'))
  let panel = ''
  if (canExpand !== null) {
    await chips.first().click()
    const region = page.locator('[data-testid="tool-details"]').first()
    await expect(region).toBeVisible()
    panel = ((await region.innerText()) ?? '').replace(/\s+/g, ' ').trim()
  }

  const genericLabels = await page.evaluate(
    () =>
      Array.from(
        document.querySelectorAll('[data-testid="tool-chip"], [data-testid="tool-group-header"]')
      ).filter((node) => (node.textContent ?? '').trim() === 'Tool activity').length
  )

  return { row, panel, genericLabels }
}

test('a failed call with no output names the tool and states why it failed', async ({ app }) => {
  await app.completeOnboarding()
  let page = await app.configureFakeAgent()
  await createProject(page, PROJECT_NAME)

  await sendPrompt(page, PROMPT, REPLY)
  // Activities arrive per event; let the transcript settle before reading it.
  await page.waitForTimeout(1_500)

  const live = await readFailedRow(page)
  console.log(`[p3] failed tool row: ${live.row}`)
  console.log(`[p3] failed tool row output: ${live.panel}`)

  // 1: the row is identified by the provider's own tool name, never only the generic label.
  expect(live.row).not.toBe('Tool activity')
  expect(live.row).toContain(TOOL_NAME)
  expect(live.genericLabels).toBe(0)

  // 2: the reason is on screen once the row is opened, and it names the same tool.
  expect(live.panel.length).toBeGreaterThan(0)
  expect(live.panel).toContain('failed without any output')
  expect(live.panel).toContain(TOOL_NAME)

  // 3: persisted — the same row and the same reason survive a relaunch.
  page = await app.restart()
  await page
    .getByRole('region', { name: 'Recent sessions' })
    .getByRole('button', { name: PROMPT })
    .click()
  await expect(
    page.getByRole('region', { name: 'Conversation' }).getByText(REPLY, { exact: true })
  ).toBeVisible()
  await page.waitForTimeout(1_000)

  const restored = await readFailedRow(page)
  console.log(`[p3] after relaunch row: ${restored.row}`)
  console.log(`[p3] after relaunch output: ${restored.panel}`)

  expect(restored.row).toContain(TOOL_NAME)
  expect(restored.genericLabels).toBe(0)
  expect(restored.panel).toContain('failed without any output')
  expect(restored.panel).toContain(TOOL_NAME)
})
