import { describe, expect, it, vi } from 'vitest'
import {
  runDeliverySelfCheck,
  type DeliverySelfCheckFinding
} from '../../shared/delivery-self-check'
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

// ---- S6.1: bounded self-heal round ---------------------------------------------------------------

// A scripted agent that answers each prompt with the next report in the list (repeating the last one),
// recording every input it was given so the test can read what it was told to fix.
const scriptedAgent = (
  reports: string[],
  toolOutput: string
): { agent: BuiltinTurnAgent; inputs: string[]; tool: TurnEvent[] } => {
  const inputs: string[] = []
  const tool: TurnEvent[] = [
    {
      kind: 'tool-started',
      turn: 1,
      call: { id: 'c1', name: 'read', arguments: { path: 'alpha.txt' } },
      stepCalls: 1
    },
    {
      kind: 'tool-finished',
      turn: 1,
      result: { callId: 'c1', name: 'read', ok: true, text: toolOutput }
    }
  ]
  const agent: BuiltinTurnAgent = {
    async *run(input: string): AsyncGenerator<TurnEvent> {
      inputs.push(input)
      const report = reports[Math.min(inputs.length - 1, reports.length - 1)]!
      yield { kind: 'turn-started', turn: 1, at: 0 }
      yield* tool
      yield { kind: 'text-delta', turn: 1, text: report }
      yield { kind: 'turn-finished', turn: 1, stopReason: 'end', at: 1 }
      yield { kind: 'run-finished', runId: `r-${inputs.length}`, turns: 1, at: 2 }
    }
  }
  return { agent, inputs, tool }
}

describe('builtin turn runner delivery self-heal (S6.1)', () => {
  const check = (
    calls: number[]
  ): ((input: { reportText: string; toolText: string }) => Promise<DeliverySelfCheckFinding[]>) => {
    return async (input) => {
      calls.push(1)
      return await runDeliverySelfCheck({
        reportText: input.reportText,
        toolText: input.toolText,
        pathExists: () => false
      })
    }
  }

  it('gives the agent one bounded extra round and reports the healed pass as clean', async () => {
    const calls: number[] = []
    const { agent, inputs } = scriptedAgent(
      [
        'Result: `results/hits.csv` — PMID: 3026048',
        'Corrected report without the unsupported claim.'
      ],
      'alpha: 12'
    )
    const published: Array<{ kind: string; role?: string; text?: string }> = []
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent,
      publish: (event) => {
        published.push(event as never)
      },
      deliveryCheck: check(calls),
      maxDeliveryHealRounds: 1
    })

    expect(inputs).toHaveLength(2)
    // The heal prompt names both findings and allows the honest way out.
    expect(inputs[1]).toContain('unverified-citation')
    expect(inputs[1]).toContain('PMID 3026048')
    expect(inputs[1]).toContain('missing-artifact')
    expect(inputs[1]).toContain('results/hits.csv')
    expect(inputs[1]).toContain('not reported')
    expect(calls).toHaveLength(2)
    expect(result.deliveryFindings).toBeUndefined()
    expect(result.deliveryHealRounds).toBe(1)
    // Both passes stay in the transcript, and the injected instruction is published as a user message.
    expect(result.text).toContain('Result: `results/hits.csv`')
    expect(result.text).toContain('Corrected report without the unsupported claim.')
    expect(published.some((event) => event.kind === 'message' && event.role === 'user')).toBe(true)
  })

  it('stops after the bound when the repaired pass still fails and keeps its findings', async () => {
    const calls: number[] = []
    const { agent, inputs } = scriptedAgent(
      ['Result `results/hits.csv`, PMID: 3026048'],
      'alpha: 12'
    )
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent,
      publish: () => {},
      deliveryCheck: check(calls),
      maxDeliveryHealRounds: 1
    })

    expect(inputs).toHaveLength(2)
    expect(calls).toHaveLength(2)
    expect(result.deliveryHealRounds).toBe(1)
    expect(result.deliveryFindings).toEqual([
      expect.objectContaining({ kind: 'unverified-citation', key: 'PMID 3026048' }),
      expect.objectContaining({ kind: 'missing-artifact', key: 'results/hits.csv' })
    ])
  })

  it('does not inject a round when the first pass is already clean, and none when disabled', async () => {
    const calls: number[] = []
    const { agent, inputs } = scriptedAgent(['clean report, PMID: 3026048'], 'lookup 3026048')
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent,
      publish: () => {},
      deliveryCheck: check(calls),
      maxDeliveryHealRounds: 1
    })
    expect(inputs).toHaveLength(1)
    expect(result.deliveryHealRounds).toBeUndefined()
    expect(result.deliveryFindings).toBeUndefined()

    const disabled: number[] = []
    const second = scriptedAgent(['Result `results/hits.csv`'], 'x')
    const disabledResult = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent: second.agent,
      publish: () => {},
      deliveryCheck: check(disabled)
    })
    expect(second.inputs).toHaveLength(1)
    expect(disabled).toHaveLength(1)
    expect(disabledResult.deliveryHealRounds).toBeUndefined()
    expect(disabledResult.deliveryFindings).toHaveLength(1)
  })
})

// ---- S6.2: chart Visual Critic riding the same loop ---------------------------------------------

describe('builtin turn runner chart visual critic (S6.2)', () => {
  const IMAGE_PATH = '/tmp/scratch/tool-image-0.png'
  const TOOL_TEXT = `[image/png: 128 base64 chars omitted; shown in the notebook preview; saved at ${IMAGE_PATH}]`

  it('reviews a chart the pass saved, feeds a defect back once, and stops when the redraw is clean', async () => {
    const { agent, inputs } = scriptedAgent(
      ['Chart saved.', 'Redrawn chart with the legend fixed.'],
      TOOL_TEXT
    )
    const critiqued: string[] = []
    const published: Array<{ kind: string; role?: string; text?: string }> = []
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'draw it',
      agent,
      publish: (event) => {
        published.push(event as never)
      },
      maxVisionCriticRounds: 1,
      chartCritique: async (imagePath) => {
        critiqued.push(imagePath)
        return critiqued.length === 1
          ? { status: 'defect', issues: ['legend lists 3 series but 2 are plotted'] }
          : { status: 'ok', issues: [] }
      }
    })

    expect(critiqued).toEqual([IMAGE_PATH])
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toContain('legend lists 3 series but 2 are plotted')
    expect(inputs[1]).toContain(IMAGE_PATH)
    expect(result.visionCritique).toEqual({ reviewed: 1, defects: 1, rounds: 1 })
    expect(published.some((event) => event.kind === 'message' && event.role === 'user')).toBe(true)
  })

  it('logs an unavailable review without demanding another pass, and does not review without images', async () => {
    const unavailable = scriptedAgent(['Chart saved.'], TOOL_TEXT)
    const unavailableResult = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'draw it',
      agent: unavailable.agent,
      publish: () => {},
      maxVisionCriticRounds: 1,
      chartCritique: async () => ({ status: 'unavailable', issues: [], detail: 'HTTP 502' })
    })
    expect(unavailable.inputs).toHaveLength(1)
    expect(unavailableResult.visionCritique).toEqual({ reviewed: 1, defects: 0, rounds: 0 })

    const noImages = scriptedAgent(['Just text.'], 'alpha: 12')
    const noImageResult = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent: noImages.agent,
      publish: () => {},
      maxVisionCriticRounds: 1,
      chartCritique: async () => ({ status: 'defect', issues: ['x'] })
    })
    expect(noImages.inputs).toHaveLength(1)
    expect(noImageResult.visionCritique).toBeUndefined()
  })

  // Measured 2027-01-01 on a real chart turn: the model wrote chart.png through the artifact channel,
  // so the tool text carried no `saved at` marker and the critic never fired. The runtime now hands in
  // a lister of artifact images; this asserts that source alone is enough to trigger a review.
  it('reviews a chart that only the artifact channel reported, without a saved-at marker', async () => {
    const ARTIFACT_IMAGE = '/data/artifacts/proj/session-1/.pending/artifact-run-1/chart.png'
    const { agent, inputs } = scriptedAgent(
      ['Chart written to artifacts/chart.png.', 'Fixed the axis labels and redrew.'],
      'artifact_run_finalize: chart.png (image/png, 4211 bytes)'
    )
    const critiqued: string[] = []
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'draw it',
      agent,
      publish: () => {},
      maxVisionCriticRounds: 1,
      listTurnImages: async () => [ARTIFACT_IMAGE],
      chartCritique: async (imagePath) => {
        critiqued.push(imagePath)
        return critiqued.length === 1
          ? { status: 'defect', issues: ['x-axis tick labels overlap'] }
          : { status: 'ok', issues: [] }
      }
    })

    expect(critiqued).toEqual([ARTIFACT_IMAGE])
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toContain('x-axis tick labels overlap')
    expect(result.visionCritique).toEqual({ reviewed: 1, defects: 1, rounds: 1 })
  })
})

// ---- H2: the bridge outlives every pass of the turn ---------------------------------------------

describe('builtin turn runner bridge lifecycle (H2)', () => {
  it('keeps a token-checking notebook bridge alive for the S6.1 heal pass, writes the missing file there, and closes once', async () => {
    // Production closed the notebook bridge in the finally of the FIRST agent.run, so the heal pass met
    // `Invalid notebook RPC token` and could never produce the missing artifact (49 hard failures — 18
    // invalid tokens + 26 timeouts, 2027-01-02). This models the bridge with one rule: it answers a
    // notebook_execute call only while it has not been closed.
    const bridge = { open: true, closes: 0 }
    const notebookExecute = (): string => {
      if (!bridge.open) throw new Error('Invalid notebook RPC token')
      return 'notebook_execute ok: wrote results/hits.csv'
    }
    const passes: Array<{ pass: number; bridgeOpen: boolean }> = []
    const written = new Set<string>()
    const agent: BuiltinTurnAgent = {
      async *run(): AsyncGenerator<TurnEvent> {
        const pass = passes.length + 1
        passes.push({ pass, bridgeOpen: bridge.open })
        // Pass 1 reports the result without writing the file (the missing artifact the check catches);
        // only the heal pass goes back to the notebook bridge to produce it.
        if (pass > 1) {
          try {
            const result = notebookExecute()
            written.add('results/hits.csv')
            yield {
              kind: 'tool-started',
              turn: 1,
              call: {
                id: `call-${pass}`,
                name: 'notebook_execute',
                arguments: { code: 'to_csv()' }
              },
              stepCalls: 1
            }
            yield {
              kind: 'tool-finished',
              turn: 1,
              result: { callId: `call-${pass}`, name: 'notebook_execute', ok: true, text: result }
            }
          } catch (error) {
            yield {
              kind: 'tool-started',
              turn: 1,
              call: {
                id: `call-${pass}`,
                name: 'notebook_execute',
                arguments: { code: 'to_csv()' }
              },
              stepCalls: 1
            }
            yield {
              kind: 'tool-finished',
              turn: 1,
              result: {
                callId: `call-${pass}`,
                name: 'notebook_execute',
                ok: false,
                text: error instanceof Error ? error.message : String(error)
              }
            }
          }
        }
        yield { kind: 'text-delta', turn: 1, text: 'Results in `results/hits.csv`' }
      },
      close: async () => {
        bridge.open = false
        bridge.closes += 1
      }
    }
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent,
      publish: () => {},
      deliveryCheck: async ({ reportText, toolText }) =>
        await runDeliverySelfCheck({
          reportText,
          toolText,
          pathExists: (path) => written.has(path)
        }),
      maxDeliveryHealRounds: 1
    })

    // Pass 1 found the artifact missing; pass 2 started with the bridge still open, wrote it, and the
    // check cleared. The close ran exactly once, after the heal pass.
    expect(passes).toEqual([
      { pass: 1, bridgeOpen: true },
      { pass: 2, bridgeOpen: true }
    ])
    expect(result.deliveryHealRounds).toBe(1)
    expect(result.deliveryFindings).toBeUndefined()
    expect(bridge.closes).toBe(1)
    expect(bridge.open).toBe(false)
  })

  it('still closes the agent once when a pass throws', async () => {
    const closes: number[] = []
    const agent: BuiltinTurnAgent = {
      // eslint-disable-next-line require-yield
      async *run(): AsyncGenerator<TurnEvent> {
        throw new Error('bridge exploded')
      },
      close: async () => {
        closes.push(1)
      }
    }
    const result = await runBuiltinTurn({
      sessionId: 'session-1',
      promptText: 'go',
      agent,
      publish: () => {}
    })

    expect(closes).toHaveLength(1)
    expect(result.failure).toContain('bridge exploded')
  })
})
