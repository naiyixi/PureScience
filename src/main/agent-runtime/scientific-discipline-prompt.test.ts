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

  it('bounds shell search scope before a filesystem-wide scan burns the tool budget', () => {
    // Measured 2026-12-29 (PB-15): T10 in pb14-full ran two `find /` scans (114.7 s and 120.0 s, the
    // second killed at the shell budget) looking for a file that a plain `ls` of the given directory
    // would have answered. The prompt now names the scope rule.
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('不要 `find /`')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('120 秒')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('-maxdepth')
  })

  // Measured 2026-12-29 (PB-18): in two full runs the T6 answer listed its anchors as bare hosts
  // (`api.github.com/search/repositories?q=...`, "据 PubMed") with no scheme, so nothing in it was
  // clickable and the citation check found zero links while the answer itself was sourced.
  it('asks for a full https URL whenever a web source is cited', () => {
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('网页来源写以 https:// 开头的完整 URL')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('以 `https://` 开头')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('只写站点名（「据 PubMed」）读者都点不开')
  })

  it('bounds web retrieval and routes network access through fetch', () => {
    // Measured 2026-12-29 (PB-9): T6 spent 80 turns / 21 min / 4.3M input tokens probing ten search
    // engines and driving shell curl/python around the 4k fetch cap instead of answering. The prompt now
    // states an explicit fetch budget, a fail-twice-then-switch rule, an early-stop rule, and that web
    // fetches go through `fetch` (the seam that honours the app's egress policy).
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('同一问题 `fetch` 不超过 12 次')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('连败 2 次就换路')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('证据够回答就停')
    expect(DEFAULT_PUREBIO_SYSTEM_PROMPT).toContain('联网只走 `fetch`')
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
