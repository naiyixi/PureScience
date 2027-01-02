import { describe, expect, it, vi } from 'vitest'
import {
  createScopedWorkspaceGate,
  permissionTierFor,
  shouldUseBuiltinRuntime,
  type ScopedWorkspaceGateOptions
} from './builtin-runtime-routing'
import type { ApprovalRequester } from '../agent-runtime/gate'

// Two properties decide whether a user's existing sessions change at all:
//  * the switch being off is a hard "no" for every backend and every session;
//  * an unsupported backend is never rerouted, whatever the percentage says.

describe('shouldUseBuiltinRuntime', () => {
  it('answers no for every session when the switch is off', () => {
    for (const frameworkId of ['claude-code', 'codex', 'opencode', 'hermes']) {
      expect(
        shouldUseBuiltinRuntime({
          preference: { enabled: false, percent: 100 },
          frameworkId,
          sessionKey: 'session-a'
        })
      ).toBe(false)
    }
  })

  it('routes an eligible backend at 100%', () => {
    expect(
      shouldUseBuiltinRuntime({
        preference: { enabled: true, percent: 100 },
        frameworkId: 'claude-code',
        sessionKey: 'session-a'
      })
    ).toBe(true)
  })

  it('never routes a backend the built-in runtime cannot serve', () => {
    expect(
      shouldUseBuiltinRuntime({
        preference: { enabled: true, percent: 100 },
        frameworkId: 'deepseek-harness',
        sessionKey: 'session-a'
      })
    ).toBe(false)
  })

  it('routes a Hermes session at 100% since PB-7 (Hermes is an eligible backend now)', () => {
    expect(
      shouldUseBuiltinRuntime({
        preference: { enabled: true, percent: 100 },
        frameworkId: 'hermes',
        sessionKey: 'session-a'
      })
    ).toBe(true)
  })

  it('honours a session that was created on the built-in runtime', () => {
    // Explicit choice, not a sample: it holds even with the switch off and the percentage at zero, because
    // the user picked this runtime for this session and the record says so.
    for (const preference of [
      { enabled: true, percent: 0 },
      { enabled: false, percent: 0 }
    ]) {
      expect(
        shouldUseBuiltinRuntime({ preference, frameworkId: 'builtin', sessionKey: 'session-a' })
      ).toBe(true)
    }
  })

  it('routes nobody at 0%', () => {
    expect(
      shouldUseBuiltinRuntime({
        preference: { enabled: true, percent: 0 },
        frameworkId: 'claude-code',
        sessionKey: 'session-a'
      })
    ).toBe(false)
  })
})

describe('createScopedWorkspaceGate', () => {
  const root = '/work/project'
  const gate = createScopedWorkspaceGate(root)
  const spec = { name: 'read', description: 'read' } as unknown as Parameters<
    typeof gate.authorize
  >[1]

  const decide = (name: string, args: Record<string, unknown>): ReturnType<typeof gate.authorize> =>
    gate.authorize({ id: 'c1', name, arguments: args }, spec)

  it('allows a path inside the folder', async () => {
    await expect(decide('read', { path: 'src/a.ts' })).resolves.toEqual({ decision: 'allow' })
    await expect(decide('read', { path: '/work/project/src/a.ts' })).resolves.toEqual({
      decision: 'allow'
    })
  })

  it('refuses a path that climbs out of the folder', async () => {
    await expect(decide('read', { path: '../secrets.txt' })).resolves.toMatchObject({
      decision: 'deny'
    })
    await expect(decide('write', { path: '/etc/hosts' })).resolves.toMatchObject({
      decision: 'deny'
    })
  })

  it('allows a tool that has no single path to scope', async () => {
    await expect(decide('shell', { command: 'npm test' })).resolves.toEqual({ decision: 'allow' })
    await expect(decide('list', {})).resolves.toEqual({ decision: 'allow' })
  })

  // The scoped gate is the one production builds. A tool nobody classified must not slip through just
  // because it takes no `path` argument — that is the shape of every future tool.
  it('refuses a tool that has no capability mapping', async () => {
    await expect(decide('mystery-tool', {})).resolves.toMatchObject({ decision: 'deny' })
    await expect(decide('mystery-tool', { path: 'src/a.ts' })).resolves.toMatchObject({
      decision: 'deny'
    })
  })

  // The connector tools are mounted at runtime by discover_scientific_tools and cannot be listed in a
  // static table; capabilityForTool maps their prefix to `read`. Indexing the static table here refused
  // every connector call in production (81 hard failures + 52 downstream in 68 real sessions, 2027-01-02).
  it('authorizes the connector tools mounted by discover_scientific_tools', async () => {
    await expect(decide('connector_pubmed_search_articles', { query: 'EGFR' })).resolves.toEqual({
      decision: 'allow'
    })
    await expect(
      decide('connector_structures_pdb_get_structures', { pdbIds: ['4HJO'] })
    ).resolves.toEqual({ decision: 'allow' })
    await expect(
      decide('connector_chembl_search_molecules', { query: 'erlotinib' })
    ).resolves.toEqual({ decision: 'allow' })
  })

  // `generate_image` names no path but writes an artifact version: it has to be classified as a write, and
  // the gate has to allow it (the artifact writer, not the folder, is where it lands).
  it('classifies the image tool as a write, not as an unclassified tool', async () => {
    await expect(decide('generate_image', { prompt: 'a cell diagram' })).resolves.toEqual({
      decision: 'allow'
    })
  })
})

// The tier is the half of N8 that was missing on this path: before it, `ask` behaved like `full-access` for
// every built-in turn, because the production gate only fenced paths. These cases pin the behaviour a user
// would notice — a write or a command parks on a card, a read does not, and a path outside the folder is
// refused without ever asking.
describe('createScopedWorkspaceGate — the session tier', () => {
  const root = '/work/project'
  const spec = { name: 'read', description: 'read' } as unknown as Parameters<
    ReturnType<typeof createScopedWorkspaceGate>['authorize']
  >[1]

  const gateFor = (
    options: ScopedWorkspaceGateOptions,
    answer: 'allow' | 'deny' = 'allow'
  ): {
    gate: ReturnType<typeof createScopedWorkspaceGate>
    requests: ApprovalRequester['request']
  } => {
    const requests = vi.fn(async () => ({ decision: answer }) as const)
    return {
      gate: createScopedWorkspaceGate(root, { ...options, approvals: { request: requests } }),
      requests
    }
  }

  it('maps the app’s profile ids onto the runtime’s tiers, and an unknown id onto the narrow end', () => {
    expect(permissionTierFor('full')).toBe('full-access')
    expect(permissionTierFor('auto')).toBe('auto-edit')
    expect(permissionTierFor('ask')).toBe('ask')
    expect(permissionTierFor(undefined)).toBe('ask')
  })

  it('asks before a write at `ask`, and refuses when the answer is no', async () => {
    const { gate, requests } = gateFor({ tier: 'ask' }, 'deny')
    const decision = await gate.authorize(
      { id: 'c1', name: 'write', arguments: { path: 'a.csv' } },
      spec
    )
    expect(requests).toHaveBeenCalledTimes(1)
    expect(requests).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'write', capability: 'write', path: 'a.csv' })
    )
    expect(decision).toMatchObject({ decision: 'deny' })
  })

  it('does not ask for a read the folder already covers', async () => {
    const { gate, requests } = gateFor({ tier: 'ask' })
    await expect(
      gate.authorize({ id: 'c1', name: 'read', arguments: { path: 'a.csv' } }, spec)
    ).resolves.toEqual({ decision: 'allow' })
    expect(requests).not.toHaveBeenCalled()
  })

  it('lets `auto-edit` write without asking, but still asks before a command', async () => {
    const write = gateFor({ tier: 'auto-edit' })
    await expect(
      write.gate.authorize({ id: 'c1', name: 'write', arguments: { path: 'a.csv' } }, spec)
    ).resolves.toEqual({ decision: 'allow' })
    expect(write.requests).not.toHaveBeenCalled()

    const shell = gateFor({ tier: 'auto-edit' })
    await shell.gate.authorize({ id: 'c2', name: 'shell', arguments: { command: 'ls' } }, spec)
    expect(shell.requests).toHaveBeenCalledTimes(1)
    expect(shell.requests).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'shell', capability: 'execute' })
    )
  })

  it('never asks at full access — the tier is the licence', async () => {
    const { gate, requests } = gateFor({ tier: 'full-access' })
    await expect(
      gate.authorize({ id: 'c1', name: 'shell', arguments: { command: 'ls' } }, spec)
    ).resolves.toEqual({ decision: 'allow' })
    await expect(
      gate.authorize({ id: 'c2', name: 'write', arguments: { path: '/work/project/a.csv' } }, spec)
    ).resolves.toEqual({ decision: 'allow' })
    expect(requests).not.toHaveBeenCalled()
  })

  it('refuses a path outside the folder without asking, whatever the tier', async () => {
    const { gate, requests } = gateFor({ tier: 'ask' })
    await expect(
      gate.authorize({ id: 'c1', name: 'write', arguments: { path: '../outside.csv' } }, spec)
    ).resolves.toMatchObject({ decision: 'deny' })
    expect(requests).not.toHaveBeenCalled()
  })

  it('refuses an unclassified tool without asking — silence is not consent either', async () => {
    const { gate, requests } = gateFor({ tier: 'ask' })
    await expect(
      gate.authorize({ id: 'c1', name: 'mystery-tool', arguments: {} }, spec)
    ).resolves.toMatchObject({ decision: 'deny' })
    expect(requests).not.toHaveBeenCalled()
  })
})
