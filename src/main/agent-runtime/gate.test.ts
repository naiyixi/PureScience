import { describe, expect, it, vi } from 'vitest'
import {
  createWorkspaceGate,
  type ApprovalRequester,
  type GrantedRoot,
  type PermissionTier
} from './gate'
import { ToolRegistry, type ToolSpec } from './tool-registry'

const root = '/work/project'
const spec: ToolSpec = { name: 'read', description: 'reads', run: async (): Promise<string> => '' }

const gateFor = (
  tier: PermissionTier,
  options: {
    grants?: GrantedRoot[]
    approvals?: ApprovalRequester
    onDecision?: (record: Record<string, unknown>) => void
  } = {}
): ReturnType<typeof createWorkspaceGate> =>
  createWorkspaceGate({
    workspaceRoot: root,
    tier,
    listGrants: async () => options.grants ?? [],
    approvals: options.approvals ?? {
      request: async () => ({ decision: 'deny', reason: 'no approval channel in this test' })
    },
    ...(options.onDecision === undefined ? {} : { onDecision: options.onDecision as never })
  })

const call = (
  name: string,
  arguments_: Record<string, unknown> = { path: 'a.csv' }
): { id: string; name: string; arguments: Record<string, unknown> } => ({
  id: 'c1',
  name,
  arguments: arguments_
})

describe('workspace gate', () => {
  it('refuses a tool that has no capability mapping', async () => {
    const decision = await gateFor('full-access').authorize(call('mystery-tool'), spec)
    expect(decision).toMatchObject({ decision: 'deny' })
    if (decision.decision === 'deny') expect(decision.reason).toContain('no capability mapping')
  })

  it('refuses an absolute path even at full access', async () => {
    const decision = await gateFor('full-access').authorize(
      call('read', { path: '/etc/passwd' }),
      spec
    )
    expect(decision).toMatchObject({ decision: 'deny' })
  })

  it('refuses a path that climbs out of the workspace', async () => {
    const decision = await gateFor('full-access').authorize(
      call('read', { path: '../secret' }),
      spec
    )
    expect(decision).toMatchObject({ decision: 'deny' })
    if (decision.decision === 'deny') expect(decision.reason).toContain('outside the workspace')
  })

  it('allows everything inside the workspace at full access', async () => {
    await expect(
      gateFor('full-access').authorize(call('shell', { command: 'ls' }), spec)
    ).resolves.toEqual({
      decision: 'allow'
    })
  })

  it('allows a read inside a granted folder without asking', async () => {
    const approvals = { request: vi.fn() }
    const decision = await gateFor('ask', {
      grants: [{ rootId: 'r1', rootPath: root }],
      approvals
    }).authorize(call('read'), spec)

    expect(decision).toEqual({ decision: 'allow' })
    expect(approvals.request).not.toHaveBeenCalled()
  })

  it('asks for a write at the asking tier even inside a granted folder', async () => {
    const approvals = { request: vi.fn(async () => ({ decision: 'allow' as const })) }
    const decision = await gateFor('ask', {
      grants: [{ rootId: 'r1', rootPath: root }],
      approvals
    }).authorize(call('write', { path: 'out.txt' }), spec)

    expect(decision).toEqual({ decision: 'allow' })
    expect(approvals.request).toHaveBeenCalledTimes(1)
  })

  it('allows a write inside a granted folder at the auto-edit tier', async () => {
    const approvals = { request: vi.fn() }
    const decision = await gateFor('auto-edit', {
      grants: [{ rootId: 'r1', rootPath: root }],
      approvals
    }).authorize(call('write', { path: 'out.txt' }), spec)

    expect(decision).toEqual({ decision: 'allow' })
    expect(approvals.request).not.toHaveBeenCalled()
  })

  it('never lets a folder grant cover a shell command', async () => {
    const approvals = { request: vi.fn(async () => ({ decision: 'deny' as const })) }
    const decision = await gateFor('auto-edit', {
      grants: [{ rootId: 'r1', rootPath: root }],
      approvals
    }).authorize(call('shell', { command: 'rm -rf build' }), spec)

    expect(approvals.request).toHaveBeenCalledTimes(1)
    expect(decision.decision).toBe('deny')
  })

  it('never lets a folder grant cover a web fetch', async () => {
    const approvals = { request: vi.fn(async () => ({ decision: 'deny' as const })) }
    const decision = await gateFor('auto-edit', {
      grants: [{ rootId: 'r1', rootPath: root }],
      approvals
    }).authorize(call('fetch', { url: 'https://example.org/paper' }), spec)

    expect(approvals.request).toHaveBeenCalledTimes(1)
    expect(approvals.request).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'fetch', capability: 'network' })
    )
    expect(decision.decision).toBe('deny')
  })

  it('does not treat a sibling directory with a shared prefix as granted', async () => {
    const approvals = { request: vi.fn(async () => ({ decision: 'deny' as const })) }
    await gateFor('ask', {
      grants: [{ rootId: 'r1', rootPath: '/work/project-old' }],
      approvals
    }).authorize(call('read'), spec)

    expect(approvals.request).toHaveBeenCalledTimes(1)
  })

  it('carries the denial reason through to the tool result', async () => {
    const decision = await gateFor('ask', {
      approvals: {
        request: async () => ({ decision: 'deny', reason: 'this folder was never granted' })
      }
    }).authorize(call('read'), spec)

    expect(decision).toMatchObject({ decision: 'deny', reason: 'this folder was never granted' })
  })

  it('records where every decision came from', async () => {
    const records: Array<Record<string, unknown>> = []
    const gate = gateFor('ask', {
      grants: [{ rootId: 'r1', rootPath: root }],
      onDecision: (record) => records.push(record)
    })

    await gate.authorize(call('read'), spec)
    await gateFor('ask', {
      approvals: { request: async () => ({ decision: 'deny', reason: 'no' }) }
    }).authorize(call('read'), spec)

    expect(records[0]).toMatchObject({ capability: 'read', decision: 'allow', source: 'grant' })
  })

  it('lets the Plan tools through without drawing a second card for the same question', async () => {
    const approvals = { request: vi.fn(async () => ({ decision: 'allow' as const })) }
    const records: Array<Record<string, unknown>> = []
    const gate = gateFor('ask', { approvals, onDecision: (record) => records.push(record) })

    await expect(gate.authorize(call('generate_plan', {}), spec)).resolves.toEqual({
      decision: 'allow'
    })
    await expect(
      gate.authorize(call('update_step_status', { title: 'x', status: 'in_progress' }), spec)
    ).resolves.toEqual({ decision: 'allow' })

    // The Plan card is the approval; a permission card here would ask in a place the user cannot see
    // the plan it is about.
    expect(approvals.request).not.toHaveBeenCalled()
    expect(records).toEqual([
      expect.objectContaining({ capability: 'plan', decision: 'allow', source: 'tier' }),
      expect.objectContaining({ capability: 'plan', decision: 'allow', source: 'tier' })
    ])
  })

  it('works end to end through the registry: a denied call becomes a result, not an exception', async () => {
    const registry = new ToolRegistry(
      gateFor('ask', {
        approvals: {
          request: async () => ({ decision: 'deny', reason: 'this folder was never granted' })
        }
      })
    )
    registry.register({
      name: 'read',
      description: 'reads',
      requiredArguments: ['path'],
      run: async () => 'contents'
    })

    const result = await registry.dispatch(call('read'), {
      token: { cancelled: false } as never,
      turn: 1
    })

    expect(result.ok).toBe(false)
    expect(result.failure?.kind).toBe('permission')
    expect(result.text).toContain('never granted')
  })
})
