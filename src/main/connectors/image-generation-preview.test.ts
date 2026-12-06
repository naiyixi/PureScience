import { describe, expect, it } from 'vitest'

import { createImageGenerationHandler } from './image-generation-preview'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const okOutcome = {
  images: [
    { base64: PNG_BASE64, mimeType: 'image/png' },
    { base64: PNG_BASE64, mimeType: 'image/jpeg' }
  ],
  model: 'img-1'
}

type WrittenInput = {
  filename: string
  content: string
  mimeType?: string
  encoding?: 'utf8' | 'base64'
}

type FakeWriter = {
  calls: Array<{ sessionId: string; input: WrittenInput }>
  writeArtifactForCurrentRun: (
    sessionId: string,
    input: WrittenInput
  ) => Promise<{ id: string; name: string; path: string }>
}

// A hand-written fake rather than a mock function: the assertions are about what reached the writer,
// and a recorded array makes that readable without reaching into mock internals.
const makeWriter = (): FakeWriter => {
  const calls: Array<{ sessionId: string; input: WrittenInput }> = []
  return {
    calls,
    writeArtifactForCurrentRun: async (sessionId, input) => {
      calls.push({ sessionId, input })
      return {
        id: `artifact-${input.filename}`,
        name: input.filename,
        path: `/artifacts/${sessionId}/${input.filename}`
      }
    }
  }
}

describe('image generation handler', () => {
  it('writes each image as its own artifact with a base64 encoding flag', async () => {
    const writer = makeWriter()
    const handler = createImageGenerationHandler({
      resolveTarget: async () => ({
        url: 'https://images.example/v1/images/generations',
        key: 'k'
      }),
      writer,
      generate: async () => okOutcome
    })

    const out = (await handler(
      { prompt: 'two cells', filename: 'cells' },
      { sessionId: 's-1' }
    )) as {
      images: Array<{ filename: string }>
    }

    // Two images in one call must not collide on one filename, or the second write would replace the first.
    expect(out.images.map((image) => image.filename)).toEqual(['cells-1.png', 'cells-2.jpg'])
    expect(writer.calls).toHaveLength(2)
    for (const call of writer.calls) {
      expect(call.sessionId).toBe('s-1')
      expect(call.input).toMatchObject({ content: PNG_BASE64, encoding: 'base64' })
    }
    expect(writer.calls[0]?.input.mimeType).toBe('image/png')
    expect(writer.calls[1]?.input.mimeType).toBe('image/jpeg')
  })

  it('keeps the bare name for a single image so a second run versions it', async () => {
    const writer = makeWriter()
    const handler = createImageGenerationHandler({
      resolveTarget: async () => ({ url: 'https://images.example/v1/images/generations' }),
      writer,
      generate: async () => ({ images: [{ base64: PNG_BASE64, mimeType: 'image/png' }] })
    })

    const out = (await handler({ prompt: 'x', filename: 'figure.png' }, { sessionId: 's-1' })) as {
      images: Array<{ filename: string }>
    }

    // The extension the caller wrote is dropped, then the one the bytes actually are is applied.
    expect(out.images[0]?.filename).toBe('figure.png')
  })

  it('derives a safe filename from the prompt when none is given', async () => {
    const writer = makeWriter()
    const handler = createImageGenerationHandler({
      resolveTarget: async () => ({ url: 'https://images.example/v1/images/generations' }),
      writer,
      generate: async () => ({ images: [{ base64: PNG_BASE64, mimeType: 'image/png' }] })
    })

    await handler({ prompt: 'a cell nucleus / with pores!', count: 1 }, { sessionId: 's-1' })
    expect(writer.calls[0]?.input.filename).toBe('a_cell_nucleus_with_pores.png')
  })

  it('refuses without a session or without a configured provider, and writes nothing', async () => {
    const writer = makeWriter()
    const withTarget = createImageGenerationHandler({
      resolveTarget: async () => ({ url: 'https://images.example/v1/images/generations' }),
      writer,
      generate: async () => okOutcome
    })
    const withoutTarget = createImageGenerationHandler({
      resolveTarget: async () => undefined,
      writer,
      generate: async () => okOutcome
    })

    await expect(withTarget({ prompt: 'x' })).rejects.toThrow(/active session/)
    await expect(withTarget({ prompt: 'x' }, { sessionId: 's-1' })).resolves.toBeTruthy()
    writer.calls.length = 0
    await expect(withoutTarget({ prompt: 'x' }, { sessionId: 's-1' })).rejects.toThrow(
      /No image-capable provider/
    )
    expect(writer.calls).toHaveLength(0)
  })
})
