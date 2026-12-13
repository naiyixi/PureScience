import { expect } from '@playwright/test'
import type { Page } from 'playwright'

import { test } from '../fixtures/electron-app'

// The Settings runtimes list answers "which one?" with a card. When several installations hold an
// environment with the SAME name, discovery is right to list them all — they are different interpreters —
// but the card title alone (`conda: default-python`) used to name three different things, so the panel
// looked like the same runtime rendered three times and the only way to pick was the truncated path.
//
// This reads the real window on whatever machine runs it: every card's title and the env it stands for.
// Nothing is seeded here on purpose — the subject is what this machine actually has, and the assertion is
// that no two cards answer with the same words.

type CardFacts = {
  section: string
  title: string
  identity: string
  path: string
  setup: boolean
}

const readCards = async (page: Page): Promise<CardFacts[]> =>
  page.evaluate(() => {
    const sections = Array.from(
      document.querySelectorAll('[data-testid^="runtimes-cards-"]')
    ) as HTMLElement[]
    return sections.flatMap((section) =>
      Array.from(section.querySelectorAll('[data-testid="runtime-card"]')).map((card) => {
        const titleEl =
          card.querySelector('[data-testid="runtime-card-title"]') ?? card.querySelector('span')
        const title = (titleEl?.textContent ?? '').trim()
        const identity =
          card.getAttribute('data-runtime-env-id') ??
          (card.querySelector('code')?.textContent ?? '').trim()
        return {
          section: section.getAttribute('data-testid') ?? '',
          title,
          identity,
          path: (card.querySelector('code')?.textContent ?? '').trim(),
          // A setup card stands for "the app-managed env is not installed yet" — there is no environment
          // behind it, so it has no identity to carry. Counted apart, not treated as an anonymous env.
          setup:
            card.getAttribute('data-runtime-card-kind') === 'setup' ||
            (card.querySelector('code') === null && identity.length === 0)
        }
      })
    )
  })

test.setTimeout(240_000)

test('no two runtime cards answer "which one?" with the same words', async ({ app }) => {
  const page = await app.completeOnboarding()

  await page.getByRole('button', { name: 'Settings' }).first().click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'Runtimes' })
    .click()

  // Cards land once discovery finishes (it probes interpreters), so wait for the first one.
  await expect(settings.locator('[data-testid="runtime-card"]').first()).toBeVisible({
    timeout: 120_000
  })
  // Discovery is re-read after the list renders (package counts ride a second sweep) — take the reading
  // only after the card set has stopped changing.
  let cards: CardFacts[] = []
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const next = await readCards(page)
    if (next.length > 0 && next.length === cards.length) break
    cards = next
    await page.waitForTimeout(2_000)
  }
  cards = await readCards(page)

  for (const card of cards) {
    console.log(
      `[card-identity] ${card.section.split('-').pop()} title="${card.title}" id=${card.identity}`
    )
  }

  // The condition this unit is about: how many titles are shared by more than one card.
  const byTitle = new Map<string, CardFacts[]>()
  for (const card of cards) {
    const key = `${card.section}::${card.title}`
    byTitle.set(key, [...(byTitle.get(key) ?? []), card])
  }
  const collisions = [...byTitle.values()].filter((group) => group.length > 1)
  console.log(
    `[card-identity] cards=${cards.length} collisions=${collisions.length} ` +
      `colliding_titles=${JSON.stringify(collisions.map((group) => group[0].title))}`
  )

  // Every card that stands for an environment carries that environment's id, and no two stand for the
  // same one. Setup cards have no environment behind them (the app-managed env is not installed), so
  // they are counted separately — at most one per section, since the section already says which language.
  const envCards = cards.filter((card) => !card.setup)
  const setupCards = cards.filter((card) => card.setup)
  console.log(`[card-identity] env_cards=${envCards.length} setup_cards=${setupCards.length}`)
  expect(envCards.length, 'the machine reports no interpreter at all').toBeGreaterThan(0)
  expect(
    envCards.filter((card) => card.identity.length === 0).map((card) => card.title),
    'every interpreter card must carry the env it stands for'
  ).toEqual([])
  const identities = envCards.map((card) => card.identity)
  expect(new Set(identities).size, 'two cards must not stand for the same env').toBe(
    identities.length
  )
  const setupsPerSection = new Map<string, number>()
  for (const card of setupCards) {
    setupsPerSection.set(card.section, (setupsPerSection.get(card.section) ?? 0) + 1)
  }
  for (const [section, count] of setupsPerSection) {
    expect(count, `more than one setup card in ${section}`).toBe(1)
  }

  // The reading under test: within one language section, no two cards answer with the same words.
  for (const [key, group] of byTitle) {
    expect(group.length, `titles collide: ${group.map((c) => c.path).join(' | ')}`).toBe(1)
    expect(key.length).toBeGreaterThan(0)
  }
})
