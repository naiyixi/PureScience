import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPureBioAgent, DEFAULT_PUREBIO_SYSTEM_PROMPT } from './assemble'
import type { ToolSpec } from './tool-registry'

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

const stub = (name: string): ToolSpec => ({
  name,
  description: `stub ${name}`,
  run: async () => ({ text: 'ok' })
})

describe('PureBio-agent scientific discipline prompt', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ps-purebio-prompt-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const promptFor = async (overrides: Record<string, unknown> = {}): Promise<string> => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return new Response(
        streamOf([sse({ content: 'ok' }), sse({}, { finish_reason: 'stop' }), 'data: [DONE]\n\n']),
        { status: 200 }
      )
    })
    const agent = createPureBioAgent({
      root,
      provider: {
        baseUrl: 'https://vendor.example/v1',
        apiKey: 'test',
        model: 'test-model',
        fetchImpl: fetchImpl as unknown as typeof fetch
      },
      gate: allowAll,
      sandbox: { disabled: true },
      ...overrides
    })
    for await (const _event of agent.run('hi')) {
      // Drain: only the request body matters here.
    }
    const messages = bodies[0]!.messages as Array<{ role: string; content: string }>
    return messages[0]!.content
  }

  it('states the six scientific rules in the default identity', () => {
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('科研协作者')
    for (const phrase of [
      'not reported',
      '待定',
      '冲突证据不取平均',
      'PMID / DOI',
      'synthetic',
      '安全边界'
    ]) {
      expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain(phrase)
    }
    // The code-agent identity wording is gone.
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).not.toContain('代码研究 agent')
  })

  it('adds knowledge and connector lines only when those tools are mounted', async () => {
    const bare = await promptFor()
    expect(bare).not.toContain('knowledge_list_sources')
    expect(bare).not.toContain('discover_scientific_tools')

    const mounted = await promptFor({
      extraTools: [
        stub('notebook_execute'),
        stub('chem_descriptors'),
        stub('knowledge_search'),
        stub('knowledge_list_sources'),
        stub('discover_scientific_tools')
      ]
    })
    expect(mounted).toContain('notebook_execute')
    expect(mounted).toContain('chem_descriptors')
    expect(mounted).toContain('knowledge_list_sources')
    expect(mounted).toContain('discover_scientific_tools')
    expect(mounted).toContain('connector_<connector>_<method>')
  })

  it('appends the specialist layer after the core prompt', async () => {
    const prompt = await promptFor({
      specialistInstructions: '# Specialist — 文献审查员\n先核对 PMID 再给结论。'
    })
    expect(prompt.startsWith(DEFAULT_PUREBIO_SYSTEM_PROMPT)).toBe(true)
    expect(prompt).toContain('# Specialist — 文献审查员')
    expect(prompt.startsWith('# Specialist', prompt.indexOf('# Specialist'))).toBe(true)
    expect(prompt.indexOf('# Specialist')).toBeGreaterThan(prompt.indexOf('不确定就说不确定'))
    // The core rules survive: the specialist layer is additive, not a replacement.
    expect(prompt).toContain('冲突证据不取平均')
  })

  it('keeps a caller-supplied systemPrompt and still appends the specialist layer', async () => {
    const prompt = await promptFor({
      systemPrompt: 'custom base',
      specialistInstructions: 'specialist rules'
    })
    expect(prompt).toBe('custom base\n\nspecialist rules')
  })
})
