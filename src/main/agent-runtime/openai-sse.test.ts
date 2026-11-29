import { describe, expect, it } from 'vitest'
import { OpenAiStreamAssembler, SseDecoder } from './openai-sse'

// `accept` takes the payload after the `data:` prefix — that is what SseDecoder hands over. Passing whole
// frames here would test a decoder that already has its own cases.
const frame = (delta: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ choices: [{ delta, ...extra }] })

describe('SseDecoder', () => {
  it('keeps a frame that arrives split across chunks', () => {
    const decoder = new SseDecoder()
    expect(decoder.push('data: {"a":')).toEqual([])
    expect(decoder.push('1}\n\n')).toEqual(['{"a":1}'])
  })

  it('ignores comments, blank separators and CRLF endings', () => {
    const decoder = new SseDecoder()
    expect(decoder.push(': keep-alive\r\n\r\ndata: x\r\n\r\n')).toEqual(['x'])
  })

  it('returns several frames from one chunk, in order', () => {
    const decoder = new SseDecoder()
    expect(decoder.push('data: 1\ndata: 2\ndata: 3\n')).toEqual(['1', '2', '3'])
  })
})

describe('OpenAiStreamAssembler', () => {
  it('passes text through and finishes on [DONE]', () => {
    const assembler = new OpenAiStreamAssembler()
    expect(assembler.accept(frame({ content: 'hel' })).deltas).toEqual([
      { kind: 'text', text: 'hel' }
    ])
    expect(assembler.accept(frame({ content: 'lo' })).deltas).toEqual([
      { kind: 'text', text: 'lo' }
    ])
    expect(assembler.accept('[DONE]').deltas.at(-1)).toMatchObject({
      kind: 'done',
      stopReason: 'end'
    })
  })

  it('assembles a tool call whose arguments arrive in pieces', () => {
    const assembler = new OpenAiStreamAssembler()
    assembler.accept(
      frame({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{"pa' } }] })
    )
    assembler.accept(frame({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.csv"}' } }] }))

    const final = assembler.accept(frame({}, { finish_reason: 'tool_calls' }))

    expect(final.deltas).toEqual([
      { kind: 'tool-call', call: { id: 'c1', name: 'read', arguments: { path: 'a.csv' } } },
      { kind: 'done', stopReason: 'tool-calls' }
    ])
  })

  it('emits each tool call once, even when [DONE] follows finish_reason', () => {
    const assembler = new OpenAiStreamAssembler()
    assembler.accept(
      frame({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'read', arguments: '{}' } }] })
    )
    const first = assembler.accept(frame({}, { finish_reason: 'tool_calls' }))
    const second = assembler.accept('[DONE]')

    expect(first.deltas.filter((delta) => delta.kind === 'tool-call')).toHaveLength(1)
    expect(second.deltas.filter((delta) => delta.kind === 'tool-call')).toHaveLength(0)
  })

  it('reports an unparsable frame instead of throwing, and counts it', () => {
    const assembler = new OpenAiStreamAssembler()
    const translation = assembler.accept('<html>502 Bad Gateway</html>')
    expect(translation.deltas).toEqual([])
    expect(translation.malformed?.reason).toBeTruthy()
    expect(assembler.malformed).toBe(1)
  })

  it('keeps the raw argument text when the JSON is broken, so the call is still attributable', () => {
    const assembler = new OpenAiStreamAssembler()
    assembler.accept(
      frame({
        tool_calls: [{ index: 0, id: 'c1', function: { name: 'write', arguments: '{"path":' } }]
      })
    )
    const final = assembler.accept(frame({}, { finish_reason: 'tool_calls' }))

    expect(final.deltas[0]).toMatchObject({
      kind: 'tool-call',
      call: { arguments: { __unparsed_arguments: '{"path":' } }
    })
  })

  it('maps length and unknown finish reasons without pretending they are a clean stop', () => {
    const assembler = new OpenAiStreamAssembler()
    assembler.accept(frame({ content: 'x' }))
    expect(assembler.accept(frame({}, { finish_reason: 'length' })).deltas.at(-1)).toMatchObject({
      stopReason: 'length'
    })

    const another = new OpenAiStreamAssembler()
    another.accept(frame({ content: 'y' }))
    expect(
      another.accept(frame({}, { finish_reason: 'content_filter' })).deltas.at(-1)
    ).toMatchObject({
      stopReason: 'unknown'
    })
  })
})
