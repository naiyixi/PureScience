import { describe, expect, it } from 'vitest'
import { createScopedWorkspaceGate, shouldUseBuiltinRuntime } from './builtin-runtime-routing'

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
        frameworkId: 'hermes',
        sessionKey: 'session-a'
      })
    ).toBe(false)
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

  // `generate_image` names no path but writes an artifact version: it has to be classified as a write, and
  // the gate has to allow it (the artifact writer, not the folder, is where it lands).
  it('classifies the image tool as a write, not as an unclassified tool', async () => {
    await expect(decide('generate_image', { prompt: 'a cell diagram' })).resolves.toEqual({
      decision: 'allow'
    })
  })
})
