import { expect } from '@playwright/test'
import type { Page } from 'playwright'
import { test } from '../fixtures/electron-app'
import { createProject, sendPrompt } from './helpers'

/**
 * P2 acceptance: a turn from an adapter that never sends `messageId` reaches the transcript as one message.
 *
 * The defect this pins was measured on this machine's real sessions (2026-12-01): one hermes turn stored 226
 * messages with a median of 2 characters, and deepseek-harness stored 1257 messages for a single turn. Both
 * adapters omit `messageId`, which the ACP schema allows; the event layer therefore fell back to the *event*
 * id — unique per streamed chunk — so nothing ever merged. `stream-segments.ts` now keys an assistant segment
 * by turn (and rotates it on a genuinely new tool call), so the same stream lands in one message.
 *
 * Why this spec sets `PURESCIENCE_E2E_OMIT_MESSAGE_ID=1`: the fixture agent sends a `messageId` by default,
 * exactly like claude-code — the one adapter whose transcript was always coherent. That is why no e2e run
 * ever saw the bug. With the opt-in the fixture answers the way hermes and deepseek-harness do, and a
 * paragraph-length reply makes the fragment count observable: 40 chunks are 40 messages before this fix.
 *
 * The reading is taken from the rendered transcript (`[data-message-id]`, the same nodes the scroller keys
 * turns by) rather than from the store, so it describes what a reader sees. The restart pass proves the
 * coalesced message is what got persisted, not a merge that only exists in renderer memory.
 */

const PROJECT_NAME = 'Transcript coalescing project'
const PROMPT = 'Verify the transcript coalescing.'
// Long enough that "median message length ≥ 60 characters" separates one message from 40 fragments.
const REPLY =
  'One agent turn lands in this transcript as a single message: the summary sentence that states the ' +
  'result, the three findings the result rests on, the caveat that limits it, and the next step the ' +
  'reader is expected to take. The adapter streamed those words in fragments of a few characters each; ' +
  'the transcript is what a reader sees, so it keeps one message.'

const STREAM_CHUNKS = '40'
let inheritedStreamChunks: string | undefined
let inheritedOmitMessageId: string | undefined

test.beforeAll(() => {
  inheritedStreamChunks = process.env.PURESCIENCE_E2E_STREAM_CHUNKS
  inheritedOmitMessageId = process.env.PURESCIENCE_E2E_OMIT_MESSAGE_ID
  process.env.PURESCIENCE_E2E_STREAM_CHUNKS ??= STREAM_CHUNKS
  process.env.PURESCIENCE_E2E_OMIT_MESSAGE_ID ??= '1'
})

test.afterAll(() => {
  // `workers: 1` runs files sequentially in one process, so an un-restored variable would decide what the
  // next spec file measures. Hand the next file the environment it would have seen.
  if (inheritedStreamChunks === undefined) delete process.env.PURESCIENCE_E2E_STREAM_CHUNKS
  else process.env.PURESCIENCE_E2E_STREAM_CHUNKS = inheritedStreamChunks
  if (inheritedOmitMessageId === undefined) delete process.env.PURESCIENCE_E2E_OMIT_MESSAGE_ID
  else process.env.PURESCIENCE_E2E_OMIT_MESSAGE_ID = inheritedOmitMessageId
})

type TranscriptReading = {
  /** Trimmed length of every message node the scroller rendered, in reading order. */
  lengths: number[]
  /** Nodes whose own text already contains the whole reply — 1 after coalescing, 0 while fragmented. */
  wholeReplyMessages: number
  /** Nodes carrying a 1–12 character piece of the reply: the shape the defect produced. */
  fragments: number
  medianLength: number
  /** How many `[aria-label="Conversation"]` scrollers and message nodes existed at the sampling instant. */
  regions: number
  nodes: number
}

const readTranscript = async (page: Page): Promise<TranscriptReading> =>
  page.evaluate((reply) => {
    const squashedReply = reply.replace(/\s+/g, ' ').trim()
    const regions = document.querySelectorAll('[aria-label="Conversation"]')
    const region = regions[0]
    const nodes = Array.from((region ?? document.body).querySelectorAll('[data-message-id]'))
    // The scroller marks an outer row and the item inside it with the same id; counting both would report
    // every message twice. Keep the outermost node of each id.
    const outermost = nodes.filter((node) => !node.parentElement?.closest('[data-message-id]'))
    // `textContent`, not `innerText`: scroller items carry `content-visibility: auto`, and an item the
    // reader has not brought into view is skipped for layout — `innerText` on such a subtree is the empty
    // string while the words are in the DOM (the same measurement that made `receiptText` in helpers.ts
    // read `textContent`). Whether the reply is on screen is asserted separately, by the `toBeVisible`
    // check right before each read.
    const texts = outermost.map((node) => (node as HTMLElement).textContent ?? '')
    const lengths = texts.map((text) => text.replace(/\s+/g, ' ').trim().length)
    const wholeReplyMessages = texts.filter((text) =>
      text.replace(/\s+/g, ' ').trim().includes(squashedReply)
    ).length
    const fragments = texts.filter((text) => {
      const squashed = text.replace(/\s+/g, ' ').trim()
      return squashed.length > 0 && squashed.length <= 12 && squashedReply.includes(squashed)
    }).length
    const sorted = [...lengths].sort((left, right) => left - right)
    const middle = Math.floor(sorted.length / 2)
    const medianLength =
      sorted.length === 0
        ? 0
        : sorted.length % 2 === 1
          ? sorted[middle]
          : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
    return {
      lengths,
      wholeReplyMessages,
      fragments,
      medianLength,
      regions: regions.length,
      nodes: nodes.length
    }
  }, REPLY)

/**
 * Read the transcript once it is mounted.
 *
 * Measured on this app (2026-12-06, real window): the instant a Recent-sessions row is clicked there is no
 * `[aria-label="Conversation"]` scroller and no `[data-message-id]` node at all, so a read taken right then
 * reports `regions: 0, nodes: 0` and every count as 0 — which the assertion cannot tell apart from "the
 * reply fragmented" or "the reply vanished". The CI macos-arm64 run of this spec failed exactly that way
 * (`wholeReplyMessages` 0 with `fragments` 0) while the same tree passed on the same platform in the
 * neighbouring Nightly. Waiting for the transcript to mount is not a weaker claim: every assertion below is
 * still made on the mounted DOM, and a transcript that never mounts fails on the empty reading with its
 * `regions`/`nodes` printed.
 */
const readMountedTranscript = async (
  page: Page,
  timeoutMs = 30_000
): Promise<TranscriptReading> => {
  const startedAt = Date.now()
  let reading = await readTranscript(page)
  while (reading.nodes === 0 && Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(100)
    reading = await readTranscript(page)
  }
  return reading
}

/**
 * A reading taken while the fixture is still streaming is not a verdict about coalescing.
 *
 * Measured on the Windows lane (Nightly 49080362091, 2026-12-13): the transcript mounts after the first
 * chunks, the read landed at that instant and saw `lengths=53,207 wholeReplyMessages=0 fragments=0`
 * — both attempts, so the run's gate reading was `failed`. The reply is 357 characters; 207 is a
 * prefix of the stream, not a fragmented reply (fragments was 0). The macOS lane reads after the
 * stream has finished and reports one 357-character message, which is why the same tree passed there.
 *
 * So: wait until the turn has settled (one node holds the whole reply), then take the reading. A reply
 * that really fragmented never settles and still fails — on the assertions below, with the reading
 * printed — it just fails after the budget instead of at the first millisecond the DOM existed.
 */
const readSettledTranscript = async (
  page: Page,
  timeoutMs = 60_000
): Promise<TranscriptReading> => {
  const startedAt = Date.now()
  let reading = await readMountedTranscript(page)
  while (reading.wholeReplyMessages === 0 && Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(200)
    reading = await readTranscript(page)
  }
  return reading
}

const describeReading = (label: string, reading: TranscriptReading): string =>
  `[coalescing] ${label} reading=${JSON.stringify(reading)}`

test('one turn from an adapter without messageId is one transcript message, before and after restart', async ({
  app
}) => {
  let page = await app.completeOnboarding()
  page = await app.configureFakeAgent()
  await createProject(page, PROJECT_NAME)

  await sendPrompt(page, PROMPT, 'One agent turn lands in this transcript', 60_000)

  const rendered = await readSettledTranscript(page)
  console.log(describeReading('live', rendered))
  // The failure this replaces: 40 nodes of a few characters each, and no node holding the reply.
  expect(
    rendered.fragments,
    `fragments=${rendered.fragments} lengths=${rendered.lengths.join(',')} nodes=${rendered.nodes}`
  ).toBe(0)
  expect(
    rendered.wholeReplyMessages,
    `nodes=${rendered.nodes} lengths=${rendered.lengths.join(',')}`
  ).toBe(1)
  expect(rendered.medianLength).toBeGreaterThanOrEqual(60)

  // Persisted, not merely merged in memory: the same turn read after a relaunch is still one message.
  page = await app.restart()
  await page
    .getByRole('region', { name: 'Recent sessions' })
    .getByRole('button', { name: PROMPT })
    .click()
  await expect(
    page.getByRole('region', { name: 'Conversation' }).getByText(REPLY, { exact: true })
  ).toBeVisible()

  const restored = await readSettledTranscript(page)
  console.log(describeReading('restored', restored))
  expect(restored.fragments, `nodes=${restored.nodes} lengths=${restored.lengths.join(',')}`).toBe(
    0
  )
  expect(
    restored.wholeReplyMessages,
    `nodes=${restored.nodes} lengths=${restored.lengths.join(',')}`
  ).toBe(1)
  expect(restored.medianLength).toBeGreaterThanOrEqual(60)
})
