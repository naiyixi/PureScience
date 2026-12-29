// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Project } from '../../../../shared/projects'
import { createInitialProjectState, useProjectStore } from '@/stores/project-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { createInitialSessionState, useSessionStore } from '@/stores/session-store'
import { createInitialSettingsState, useSettingsStore } from '@/stores/settings-store'
import { HomePage } from './HomePage'

vi.mock('@/components/UpdateCapsule', () => ({ UpdateCapsule: () => null }))

let container: HTMLDivElement
let root: Root

const project = (id: string, name: string, description: string, updatedAt: number): Project => ({
  id,
  name,
  description,
  caseTitle: '',
  caseSummary: '',
  isExample: false,
  createdAt: 1,
  updatedAt
})

// Zeta is the most recently active, then Beta, then alpha: the default (activity) order is
// deliberately NOT the alphabetical one, so an order assertion can tell the two apart.
const projects: Project[] = [
  project('p-zeta', 'Zeta bench', '', 30),
  project('p-beta', 'Beta analysis', 'Docking study', 20),
  project('p-alpha', 'alpha notes', 'Reading list', 10)
]

// React listens for the native setter, so assigning `value` directly is swallowed: the value has
// to go through the prototype's setter and then the event React subscribes to.
const setValue = async (
  element: HTMLInputElement | HTMLSelectElement | null,
  value: string
): Promise<void> => {
  if (!element) throw new Error('control not found')
  const prototype =
    element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
    )
  })
}

const rowNames = (): string[] =>
  Array.from(container.querySelectorAll('[data-testid="home-project-name"]')).map(
    (node) => node.textContent ?? ''
  )

const queryBox = (): HTMLInputElement | null =>
  container.querySelector<HTMLInputElement>('input[type="search"][aria-label="Filter projects…"]')

const sortBox = (): HTMLSelectElement | null =>
  container.querySelector<HTMLSelectElement>('[data-testid="home-projects-sort"]')

const renderHome = async (): Promise<void> => {
  await act(async () => root.render(<HomePage canDeleteProjects hasCompleteSessionCatalog />))
}

describe('HomePage project list filter and sort', () => {
  beforeEach(() => {
    useProjectStore.setState({
      ...createInitialProjectState(),
      projects,
      isLoaded: true
    } as never)
    useNavigationStore.setState({ pendingProjectCreation: false })
    useSessionStore.setState(createInitialSessionState())
    useSettingsStore.setState(createInitialSettingsState())
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })

  it('keeps the activity order and shows the narrowing controls by default', async () => {
    await renderHome()

    expect(rowNames()).toEqual(['Zeta bench', 'Beta analysis', 'alpha notes'])
    expect(container.querySelector('[data-testid="home-projects-toolbar"]')).not.toBeNull()
    expect(sortBox()?.value).toBe('activity')
    // The controls exist for the list below them; an empty list does not paint a useless filter.
    expect(container.querySelector('[data-testid="home-projects-no-match"]')).toBeNull()
  })

  it('narrows rows by name as the user types and restores the full list on clear', async () => {
    await renderHome()

    await setValue(queryBox(), 'ALPHA')
    expect(rowNames()).toEqual(['alpha notes'])

    await setValue(queryBox(), '')
    expect(rowNames()).toEqual(['Zeta bench', 'Beta analysis', 'alpha notes'])
  })

  it('matches the description as well as the name', async () => {
    await renderHome()

    await setValue(queryBox(), 'docking')
    expect(rowNames()).toEqual(['Beta analysis'])
  })

  it('states the query when nothing matches instead of showing an empty card', async () => {
    await renderHome()

    await setValue(queryBox(), 'zzz')
    expect(rowNames()).toEqual([])
    const empty = container.querySelector('[data-testid="home-projects-no-match"]')
    expect(empty?.textContent).toBe('No projects match “zzz”.')
    expect(container.querySelector('[data-testid="home-projects-no-match"]')?.nodeType).toBe(1)
  })

  it('orders by name both ways, case-insensitively, and returns to the activity order', async () => {
    await renderHome()

    await setValue(sortBox(), 'name-asc')
    // Case-insensitive: "alpha notes" sorts before "Beta analysis" even though 'a' > 'B' in code units.
    expect(rowNames()).toEqual(['alpha notes', 'Beta analysis', 'Zeta bench'])

    await setValue(sortBox(), 'name-desc')
    expect(rowNames()).toEqual(['Zeta bench', 'Beta analysis', 'alpha notes'])

    await setValue(sortBox(), 'activity')
    expect(rowNames()).toEqual(['Zeta bench', 'Beta analysis', 'alpha notes'])
  })

  it('filters and sorts together', async () => {
    await renderHome()

    await setValue(queryBox(), 'a') // every fixture name or description holds an "a"
    await setValue(sortBox(), 'name-asc')
    expect(rowNames()).toEqual(['alpha notes', 'Beta analysis', 'Zeta bench'])
  })
})
