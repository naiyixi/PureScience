import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPureBioAgent, PUREBIO_AGENT_NAME } from './assemble'
import { CancellationToken } from './cancellation'
import { CheckpointStore } from './checkpoints'
import { capabilityForTool } from './gate'
import type { TurnEvent } from './types'

// What assembly owes the caller:
//  * one named agent (`PureBio-agent`) whose tool list is not an accident of a call site;
//  * a refusal when no gate is available, because the alternative is an agent that allows everything;
//  * a working real-filesystem adapter — the kind of bug that only shows up when the tools actually run
//    (`import { promises } from 'node:fs/promises'` is undefined under CJS, and a fake fs never notices);
//  * the system prompt reaching the provider, not just living in this file.

const sse = (delta: unknown, extra: Record<string, unknown> = {}): string =>
  `data: ${JSON.stringify({ choices: [{ delta, ...extra }] })}\n\n`

const streamOf = (chunks: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    }
  })
}

const allowAll = { authorize: async () => ({ decision: 'allow' as const }) }

describe('createPureBioAgent', () => {
  let root = ''

  const SAMPLE = [
    'export const answer = 42',
    'export function twice(value: number): number {',
    '  return value * 2',
    '}',
    ''
  ].join('\n')

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-purebio-'))
    await writeFile(join(root, 'sample.ts'), SAMPLE, 'utf8')
    await writeFile(join(root, 'notes.md'), '# notes\n', 'utf8')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const build = (overrides: Record<string, unknown> = {}): ReturnType<typeof createPureBioAgent> =>
    createPureBioAgent({
      root,
      provider: { baseUrl: 'https://vendor.example/v1', apiKey: 'test', model: 'test-model' },
      gate: allowAll,
      sandbox: { disabled: true },
      ...overrides
    })

  it('is named PureBio-agent and exposes the whole tool set', () => {
    const agent = build()
    expect(agent.name).toBe(PUREBIO_AGENT_NAME)
    expect(
      agent.registry
        .list()
        .map((tool) => tool.name)
        .sort()
    ).toEqual(['edit', 'list', 'read', 'repo_map', 'search', 'shell', 'undo', 'write'].sort())
  })

  // Drift guard: adding a tool is a one-line change in tools.ts, and the capability table is what the gates
  // read. A tool with no row would be refused by name (tier gate) or, before this guard existed, allowed by
  // the scoped gate whenever it took no `path`. This walks the assembled tool list, every optional seam on,
  // so the next tool cannot be registered without a classification.
  it('classifies every tool it can register in the capability table', () => {
    const agent = build({
      fetchUrl: async (url: string) => ({
        url,
        status: 200,
        contentType: 'text/plain',
        bytes: 0,
        text: ''
      }),
      generateImage: async () => ({ images: [] })
    })
    const names = agent.tools.map((tool) => tool.name).sort()
    const unclassified = names.filter((name) => capabilityForTool(name) === undefined)
    expect(unclassified).toEqual([])
    // The seams being on is the point: with them off the image and fetch tools are simply not registered.
    expect(names).toContain('generate_image')
    expect(names).toContain('fetch')
  })

  it('refuses to build without a gate or an approval requester', () => {
    expect(() =>
      createPureBioAgent({
        root,
        provider: { baseUrl: 'https://vendor.example/v1', apiKey: 'test', model: 'test-model' }
      })
    ).toThrow(/was not given a gate/i)
  })

  it('reads the real filesystem through its default adapter', async () => {
    const agent = build()
    const context = { token: { cancelled: false } as never, turn: 1 }

    const listed = await agent.tools.find((tool) => tool.name === 'list')!.run({}, context)
    const listText = typeof listed === 'string' ? listed : listed.text
    expect(listText).toContain('sample.ts')
    // The row has to carry the real byte count. It used to carry 0 for every file: the default adapter
    // read directory entries without stat-ing them, and only a real-filesystem test can see that.
    expect(listText.split('\n')).toContain(`sample.ts\t${Buffer.byteLength(SAMPLE, 'utf8')}`)

    const mapped = await agent.tools
      .find((tool) => tool.name === 'repo_map')!
      .run({ query: 'twice' }, context)
    const mapText = typeof mapped === 'string' ? mapped : mapped.text
    expect(mapText).toContain('sample.ts')
    expect(mapText).toContain('twice')

    const read = await agent.tools
      .find((tool) => tool.name === 'read')!
      .run({ path: 'sample.ts' }, context)
    const readText = typeof read === 'string' ? read : read.text
    expect(readText).toContain('export const answer = 42')
  })

  it('sends the system prompt and the tool list to the provider', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return new Response(
        streamOf([sse({ content: 'ok' }), sse({}, { finish_reason: 'stop' }), 'data: [DONE]\n\n']),
        { status: 200 }
      )
    })

    const agent = build({
      provider: {
        baseUrl: 'https://vendor.example/v1',
        apiKey: 'test',
        model: 'test-model',
        fetchImpl: fetchImpl as unknown as typeof fetch
      }
    })

    const events: TurnEvent[] = []
    for await (const event of agent.run('打个招呼')) events.push(event)

    expect(events.some((event) => event.kind === 'run-finished')).toBe(true)
    const sent = bodies[0]!
    const messages = sent.messages as Array<{ role: string; content: string }>
    expect(messages[0]!.role).toBe('system')
    expect(messages[0]!.content).toContain('PureBio-agent')
    // The wire format nests the name; asserting on the serialized payload keeps this test honest about what
    // actually left the process.
    expect(JSON.stringify(sent.tools)).toContain('"shell"')
    // H5 (2027-01-02): this workspace declared no check command, so no `verify` tool travels and the
    // prompt does not point the model at one — 16 recorded calls in 68 real sessions hit
    // "verify is not configured for this workspace" while the default prompt still told the model to use it.
    expect(JSON.stringify(sent.tools)).not.toContain('"verify"')
    expect(messages[0]!.content).not.toContain('`verify`')
  })

  it('registers verify and names it in the prompt when the workspace declares a check command', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return new Response(
        streamOf([sse({ content: 'ok' }), sse({}, { finish_reason: 'stop' }), 'data: [DONE]\n\n']),
        { status: 200 }
      )
    })
    const agent = build({
      verifyCommand: 'npm run -s check',
      provider: {
        baseUrl: 'https://vendor.example/v1',
        apiKey: 'test',
        model: 'test-model',
        fetchImpl: fetchImpl as unknown as typeof fetch
      }
    })

    for await (const _event of agent.run('打个招呼')) {
      // drain
    }

    const sent = bodies[0]!
    const messages = sent.messages as Array<{ role: string; content: string }>
    expect(JSON.stringify(sent.tools)).toContain('"verify"')
    expect(messages[0]!.content).toContain('`verify`')
  })

  it('tells the model to plan first only when the Plan tools exist', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return new Response(
        streamOf([sse({ content: 'ok' }), sse({}, { finish_reason: 'stop' }), 'data: [DONE]\n\n']),
        { status: 200 }
      )
    })
    const provider = {
      baseUrl: 'https://vendor.example/v1',
      apiKey: 'test',
      model: 'test-model',
      fetchImpl: fetchImpl as unknown as typeof fetch
    }
    const plan = {
      propose: async () => ({ text: 'awaiting', approval: 'pending' as const }),
      decide: async () => ({ text: 'awaiting', approval: 'pending' as const }),
      updateStep: async () => ({ text: 'recorded', approval: 'pending' as const })
    }

    const withPlan = createPureBioAgent({
      root,
      provider,
      gate: allowAll,
      sandbox: { disabled: true },
      plan
    })
    for await (const _event of withPlan.run('做个分析')) {
      // Drain: what matters is the request the provider received.
    }

    const withoutPlan = createPureBioAgent({
      root,
      provider,
      gate: allowAll,
      sandbox: { disabled: true }
    })
    for await (const _event of withoutPlan.run('打个招呼')) {
      // Drain, same reason.
    }

    const promptOf = (index: number): string => {
      const messages = bodies[index]!.messages as Array<{ role: string; content: string }>
      return messages[0]!.content
    }
    expect(promptOf(0)).toContain('generate_plan')
    // The policy travels with the tools: naming a tool the agent does not have would cost a turn on a wall.
    expect(promptOf(1)).not.toContain('generate_plan')
  })

  it('lets a stop reach the provider stream through run(), not just the loop', async () => {
    // The provider adapter aborts its request on the token; the loop turns that into a `cancelled` event.
    // If assembly replaced the caller's token, this test would hang instead of ending as cancelled.
    const encoder = new TextEncoder()
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(sse({ content: 'partial' })))
          init.signal?.addEventListener('abort', () => {
            try {
              controller.error(new DOMException('The operation was aborted.', 'AbortError'))
            } catch {
              // Already closed: the abort raced the stream's own end.
            }
          })
        }
      })
      return new Response(body, { status: 200 })
    })

    const agent = build({
      provider: {
        baseUrl: 'https://vendor.example/v1',
        apiKey: 'test',
        model: 'test-model',
        fetchImpl: fetchImpl as unknown as typeof fetch
      }
    })
    const token = new CancellationToken()
    const events: TurnEvent[] = []
    const run = (async () => {
      for await (const event of agent.run('go', { token })) events.push(event)
    })()

    await vi.waitFor(() => expect(events.some((event) => event.kind === 'text-delta')).toBe(true))
    token.cancel('stop pressed in a test')
    await run

    expect(events.at(-1)).toMatchObject({ kind: 'cancelled' })
    expect(events.filter((event) => event.kind === 'failure')).toHaveLength(0)
  })

  it('gives search a working default backend instead of a tool that always fails', async () => {
    const agent = build()
    const context = { token: { cancelled: false } as never, turn: 1 }

    const found = await agent.tools
      .find((tool) => tool.name === 'search')!
      .run({ pattern: 'twice' }, context)
    const text = typeof found === 'string' ? found : found.text
    expect(text).toContain('sample.ts')
    expect(text).toContain('twice')

    await expect(
      agent.tools.find((tool) => tool.name === 'search')!.run({ pattern: '(' }, context)
    ).rejects.toThrow(/not a valid regular expression/i)
  })

  it('does not read a file past the search size budget through the default adapter', async () => {
    // The budget is compared against the size the directory entry reports. While that was hardcoded to 0,
    // this guard could not trip and every oversized file was read whole. 250 KB is over the 200 KB budget.
    const huge = 'a'.repeat(250_000) + 'needle'
    await writeFile(join(root, 'huge.txt'), huge, 'utf8')

    const agent = build()
    const context = { token: { cancelled: false } as never, turn: 1 }
    const found = await agent.tools
      .find((tool) => tool.name === 'search')!
      .run({ pattern: 'needle' }, context)
    const text = typeof found === 'string' ? found : found.text
    expect(text).not.toContain('huge.txt')
    expect(text).toMatch(/no matches/i)
  })

  it('carries a checkpoint store across turns, so undo can restore an earlier turn’s write', async () => {
    const store = new CheckpointStore()
    const context = { token: { cancelled: false } as never, turn: 1 }

    // Turn 1 writes a file through one agent, then that agent is dropped — the composition root builds one
    // per turn.
    const first = build({ checkpoints: store })
    const wrote = await first.tools
      .find((tool) => tool.name === 'write')!
      .run({ path: 'carried.txt', content: 'one\n' }, context)
    expect(typeof wrote === 'string' ? wrote : wrote.text).toContain('wrote 4 bytes')

    // Turn 2 is a different agent; with a store created per agent it answered "nothing to undo" — the tool
    // looked broken while the record it needed had been dropped with the previous agent.
    const second = build({ checkpoints: store })
    const undone = await second.tools.find((tool) => tool.name === 'undo')!.run({}, context)
    const undoneText = typeof undone === 'string' ? undone : undone.text
    expect(undoneText).toContain('undid 1 change(s)')
    expect(undoneText).toContain('carried.txt — removed')
    await expect(readFile(join(root, 'carried.txt'), 'utf8')).rejects.toThrow(/ENOENT/)

    // The same second turn with a fresh store cannot see it, which is the shape of the defect this fixes.
    const isolated = build()
    const nothing = await isolated.tools.find((tool) => tool.name === 'undo')!.run({}, context)
    expect(typeof nothing === 'string' ? nothing : nothing.text).toBe('nothing to undo')
  })

  it('says which fence is in place, including when there is none', () => {
    expect(build().sandbox.kind).toBe('none')
    const fenced = createPureBioAgent({
      root,
      provider: { baseUrl: 'https://vendor.example/v1', apiKey: 'test', model: 'test-model' },
      gate: allowAll
    })
    // Platform-blind on purpose is what broke this on Windows CI: the third case is real (no fence there),
    // and a test that assumed "not macOS means bubblewrap" reported a failure the product did not have.
    expect(['seatbelt', 'bubblewrap', 'none']).toContain(fenced.sandbox.kind)
    if (process.platform === 'darwin') expect(fenced.sandbox.kind).toBe('seatbelt')
    else if (process.platform === 'linux') expect(fenced.sandbox.kind).toBe('bubblewrap')
    else expect(fenced.sandbox.description).toContain('no process sandbox')
    expect(fenced.sandbox.description.length).toBeGreaterThan(10)
  })
})
