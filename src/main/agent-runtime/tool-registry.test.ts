import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry, denyAllGate, type GateDecision, type ToolGate } from './tool-registry'
import { CancellationToken } from './cancellation'
import { AgentRuntimeError } from './errors'

const allowGate: ToolGate = {
  authorize: async (): Promise<GateDecision> => ({ decision: 'allow' })
}

const context = (): { token: CancellationToken; turn: number } => ({
  token: new CancellationToken(),
  turn: 1
})

describe('ToolRegistry', () => {
  it('refuses two tools with the same name', () => {
    const registry = new ToolRegistry(allowGate)
    const spec = { name: 'dup', description: 'x', run: async (): Promise<string> => 'x' }
    registry.register(spec)
    expect(() => registry.register(spec)).toThrow(AgentRuntimeError)
    try {
      registry.register(spec)
    } catch (error) {
      expect(error).toMatchObject({ kind: 'internal' })
      if (error instanceof AgentRuntimeError) {
        expect(error.message).toContain('already registered')
      }
    }
  })

  it('denies by default when no gate is wired', async () => {
    const registry = new ToolRegistry(denyAllGate)
    registry.register({
      name: 'shell',
      description: 'runs a command',
      run: async (): Promise<string> => 'ran'
    })

    const result = await registry.dispatch({ id: 'c1', name: 'shell', arguments: {} }, context())

    expect(result.ok).toBe(false)
    expect(result.failure?.kind).toBe('permission')
    expect(result.text).toContain('no authorization source')
  })

  // H3: a stream cut at max_tokens leaves the partial JSON under `__unparsed_arguments` (openai-sse.ts).
  // The model used to read `missing task_summary; received {__unparsed_arguments}` and re-send the same
  // oversized call (33 blind re-sends in 68 real sessions, 2027-01-02); the failure now says what happened
  // and what to do instead.
  it('names a truncated tool call and tells the model to shorten its text fields', async () => {
    const run = vi.fn(async (): Promise<string> => 'ran')
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'generate_plan',
      description: 'plans',
      requiredArguments: ['task_summary'],
      run
    })

    const result = await registry.dispatch(
      {
        id: 'c1',
        name: 'generate_plan',
        arguments: { __unparsed_arguments: '{"task_summary":"long","phases":[{"name":"a"' }
      },
      context()
    )

    expect(run).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    expect(result.text).toContain('truncated because your output hit max_tokens')
    expect(result.text).toContain('shorten text fields')
    expect(result.text).not.toContain('missing required arguments')
  })

  it('reports missing required arguments without running the tool', async () => {
    const run = vi.fn(async (): Promise<string> => 'ran')
    const registry = new ToolRegistry(allowGate)
    registry.register({ name: 'write', description: 'writes', requiredArguments: ['path'], run })

    const result = await registry.dispatch(
      { id: 'c1', name: 'write', arguments: { body: 'x' } },
      context()
    )

    expect(run).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    expect(result.text).toContain('missing path')
  })

  it('turns a throwing tool into a failed result that names the tool', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'boom',
      description: 'throws',
      run: async () => {
        throw new RangeError('index out of range')
      }
    })

    const result = await registry.dispatch({ id: 'c1', name: 'boom', arguments: {} }, context())

    expect(result.ok).toBe(false)
    expect(result.failure?.kind).toBe('tool')
    expect(result.failure?.name).toContain('RangeError')
  })

  it('times out a hung tool and says how long it waited', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'slow',
      description: 'never finishes',
      defaultTimeoutMs: 10,
      run: () => new Promise<string>(() => undefined)
    })

    const result = await registry.dispatch({ id: 'c1', name: 'slow', arguments: {} }, context())

    expect(result.ok).toBe(false)
    expect(result.failure?.kind).toBe('timeout')
    expect(result.text).toContain('10 ms')
    // Measured 2026-12-29 (PB-15): T10 in pb14-full spent 114.7 s + 120.0 s on two `find /` scans that
    // were killed at the budget with no advice; the timeout text now names the way out.
    expect(result.text).toContain('narrow or split the work instead of re-running the same call')
  })

  it('surfaces a gate that cannot decide as a permission failure, not a crash', async () => {
    const registry = new ToolRegistry({
      authorize: async () => {
        throw new Error('the approval broker is gone')
      }
    })
    registry.register({ name: 'read', description: 'reads', run: async (): Promise<string> => 'x' })

    const result = await registry.dispatch({ id: 'c1', name: 'read', arguments: {} }, context())

    expect(result.ok).toBe(false)
    expect(result.failure?.kind).toBe('permission')
    expect(result.text).toContain('approval broker is gone')
  })

  it('passes structured output through, meta included', async () => {
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'stat',
      description: 'reports a size',
      run: async () => ({ text: '42 bytes', meta: { bytes: 42 } })
    })

    const result = await registry.dispatch({ id: 'c1', name: 'stat', arguments: {} }, context())

    expect(result).toMatchObject({ ok: true, text: '42 bytes', meta: { bytes: 42 } })
  })

  it('keeps the kind and detail of an AgentRuntimeError thrown by a foreign copy of the class', async () => {
    class ForeignRuntimeError extends Error {
      readonly kind = 'tool'
      readonly detail = 'plan command refused: invalid-transition'
      readonly retryable = false
      constructor() {
        super('Invalid Plan step transition: "x" is blocked')
        this.name = 'AgentRuntimeError'
      }
      toShape(): {
        kind: string
        name: string
        message: string
        detail: string
        retryable: boolean
      } {
        return {
          kind: this.kind,
          name: 'AgentRuntimeError',
          message: this.message,
          detail: this.detail,
          retryable: this.retryable
        }
      }
    }
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'plan_step',
      description: 'refuses like the plan seam does',
      run: async () => {
        throw new ForeignRuntimeError()
      }
    })

    const result = await registry.dispatch(
      { id: 'c2', name: 'plan_step', arguments: {} },
      context()
    )

    expect(result.ok).toBe(false)
    expect(result.failure?.kind).toBe('tool')
    expect(result.text).toContain('plan command refused: invalid-transition')
    expect(result.text).not.toContain('failed: AgentRuntimeError')
  })

  it('lists every tool with a JSON schema for its arguments', () => {
    const registry = new ToolRegistry(allowGate)
    registry.register({
      name: 'update_step_status',
      description: 'records a step',
      requiredArguments: ['title', 'status'],
      run: async (): Promise<string> => 'ok'
    })
    registry.register({
      name: 'note',
      description: 'no required arguments',
      run: async (): Promise<string> => 'ok'
    })
    registry.register({
      name: 'bridged',
      description: 'own schema',
      parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
      run: async (): Promise<string> => 'ok'
    })

    const listed = registry.list()

    // Derived: one string property per required argument, so a model no longer has to guess names.
    expect(listed.find((tool) => tool.name === 'update_step_status')?.parameters).toEqual({
      type: 'object',
      properties: { title: { type: 'string' }, status: { type: 'string' } },
      required: ['title', 'status'],
      additionalProperties: true
    })
    // No required arguments still produces a readable object schema, not `undefined`.
    expect(listed.find((tool) => tool.name === 'note')?.parameters).toEqual({
      type: 'object',
      properties: {},
      additionalProperties: true
    })
    // A tool that declares its own schema (a bridged MCP tool) is passed through untouched.
    expect(listed.find((tool) => tool.name === 'bridged')?.parameters).toEqual({
      type: 'object',
      properties: { code: { type: 'string' } },
      required: ['code']
    })
  })
})
