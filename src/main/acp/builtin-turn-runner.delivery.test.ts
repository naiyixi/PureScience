import { describe, expect, it, vi } from 'vitest'
import { runDeliverySelfCheck } from '../../shared/delivery-self-check'
import { runBuiltinTurn, type BuiltinTurnAgent } from './builtin-turn-runner'
import type { TurnEvent } from '../agent-runtime/types'

// A scripted built-in turn: prose naming a citation and an artifact, one tool call whose output
// contains neither.
const agentWith = (report: string, toolOutput: string): BuiltinTurnAgent => ({
  async *run(): AsyncGenerator<TurnEvent> {
    yield { kind: 'text-delta', turn: 1, text: report }
    yield {
      kind: 'tool-started',
      turn: 1,
      call: { id: 'c1', name: 'read', arguments: { path: 'alpha.txt' } },
      stepCalls: 1
    }
    yield {
      kind: 'tool-finished',
      turn: 1,
      result: { callId: 'c1', name: 'read', ok: true, text: toolOutput }
    }
    yield { kind: 'turn-finished', turn: 1, stopReason: 'end', at: 1 }
    yield { kind: 'run-finished', runId: 'r1', turns: 1, at: 2 }
  }
})

describe('builtin turn runner delivery self-check (PB-5)', () => {
  it('passes the report text and the turn tool records to the check and returns its findings', async () => {
    const deliveryCheck = vi.fn(
      async (input: { reportText: string; toolText: string }) =>
        await runDeliverySelfCheck({
          reportText: input.reportText,
          toolText: input.toolText,
          pathExists: () => false
        })
    )
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent: agentWith('结果写入 `results/hits.csv`，引用 PMID: 3026048', 'alpha: 12'),
      publish: () => {},
      deliveryCheck
    })

    expect(deliveryCheck).toHaveBeenCalledTimes(1)
    const input = deliveryCheck.mock.calls[0]![0]
    expect(input.reportText).toContain('PMID: 3026048')
    expect(input.toolText).toContain('[call read] {"path":"alpha.txt"}')
    expect(input.toolText).toContain('[result read] alpha: 12')
    expect(result.deliveryFindings).toEqual([
      expect.objectContaining({ kind: 'unverified-citation', key: 'PMID 3026048' }),
      expect.objectContaining({ kind: 'missing-artifact', key: 'results/hits.csv' })
    ])
  })

  it('reports no findings when the citation was in the tool output and the file exists', async () => {
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent: agentWith('引用 PMID: 3026048，已读 `alpha.txt`', 'lookup {"pmid":"3026048"}'),
      publish: () => {},
      deliveryCheck: ({ reportText, toolText }) =>
        runDeliverySelfCheck({
          reportText,
          toolText,
          pathExists: (path) => path === 'alpha.txt'
        })
    })

    expect(result.deliveryFindings).toBeUndefined()
  })

  it('keeps the turn result intact when the check itself throws', async () => {
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent: agentWith('done', 'x'),
      publish: () => {},
      deliveryCheck: async () => {
        throw new Error('boom')
      }
    })
    expect(result.text).toBe('done')
    expect(result.deliveryFindings).toBeUndefined()
  })
})
