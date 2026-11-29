import { describe, expect, it } from 'vitest'
import { AgentRuntimeError, asRuntimeError, describeFailure, redactSecrets } from './errors'

describe('failure vocabulary', () => {
  it('keeps the concrete error name and message instead of collapsing to a category', () => {
    const shape = describeFailure(new TypeError('cannot read properties of undefined'))
    expect(shape.kind).toBe('internal')
    expect(shape.name).toBe('TypeError')
    expect(shape.message).toContain('cannot read properties')
  })

  it('redacts credentials that providers echo back in error bodies', () => {
    const detail = redactSecrets(
      '401 invalid api key sk-abcdef1234567890abcdef and token AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    )
    expect(detail).not.toContain('sk-abcdef1234567890abcdef')
    expect(detail).not.toContain('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
    expect(detail).toContain('401 invalid api key')
  })

  it('keeps request ids readable — a UUID is not a secret', () => {
    const requestId = '0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(redactSecrets(`request ${requestId} was rejected`)).toContain(requestId)
  })

  it('redacts at construction, so a detail can never travel while still holding a secret', () => {
    const error = new AgentRuntimeError('provider', 'auth failed', {
      detail: 'bearer sk-liveSECRET123456789'
    })
    expect(error.detail).not.toContain('sk-liveSECRET123456789')
    expect(error.toShape().detail).not.toContain('sk-liveSECRET123456789')
  })

  it('wraps a thrown string rather than assuming every throw is an Error', () => {
    expect(describeFailure('socket closed')).toMatchObject({
      kind: 'internal',
      name: 'ThrownString'
    })
  })

  it('keeps the underlying cause name when wrapping', () => {
    const wrapped = asRuntimeError('tool', new SyntaxError('bad json'), 'tool "parse"')
    expect(wrapped.message).toContain('SyntaxError')
    expect(wrapped.kind).toBe('tool')
  })

  it('carries retryability so a caller does not have to guess', () => {
    const timeout = new AgentRuntimeError('timeout', 'slow', { retryable: true })
    expect(timeout.toShape().retryable).toBe(true)
    expect(new AgentRuntimeError('permission', 'denied').toShape().retryable).toBe(false)
  })
})
